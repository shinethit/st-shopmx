-- st-shopmx route B: shared corpus Supabase, dedicated `shopmx` schema
-- (public schema belongs to ngwesaryin — never touched here).
-- Generic JSONB document store mirroring Dexie/Firestore collections,
-- with per-staff identity, RLS by permission, tombstones, attribution.
-- Writes to shop_documents go through sync_push() only (LWW + tombstone
-- enforced server-side); direct INSERT/UPDATE/DELETE are not granted.
-- PostgREST exposure: PGRST_DB_SCHEMAS must include shopmx and clients
-- send Accept-Profile/Content-Profile: shopmx.

create schema if not exists shopmx;
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- shops
create table shopmx.shops (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 200),
  owner_auth_user_id uuid references auth.users(id) on delete restrict,
  plan text not null default 'free' check (plan in ('free','pro')),
  created_at timestamptz not null default now()
);
-- One shop per owner account; create_shop() is idempotent on this.
create unique index shops_owner_unique on shopmx.shops (owner_auth_user_id)
  where owner_auth_user_id is not null;

-- ------------------------------------------------------- staff identity
-- One row per staff member. auth_user_id is the Supabase Auth user the
-- staff-login Edge Function issues a session for (synthetic email,
-- never used by the staff member directly).
create table shopmx.staff_profiles (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shopmx.shops(id) on delete cascade,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  username text not null check (char_length(username) between 1 and 64),
  role text not null check (role in ('admin','manager','cashier')),
  permissions text[] not null default '{}'
    check (permissions <@ array['pos','view_reports','edit_inventory',
      'manage_users','view_costs','apply_discount','delete_sales',
      'manage_credits','manage_expenses']),
  active boolean not null default true,
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (shop_id, username)
);

-- PIN hashes: never readable by anon/authenticated. Only the
-- service_role (Edge Function) via verify_staff_pin() touches this.
create table shopmx.staff_secrets (
  staff_id uuid primary key references shopmx.staff_profiles(id) on delete cascade,
  pin_hash text not null,               -- pgcrypto bcrypt: crypt(pin, gen_salt('bf',12))
  failed_attempts int not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------- documents
-- collection = Dexie table name. 24 legacy SYNC_TABLES + cashMovements
-- + stockLogs (previously local-only) + settings (single doc uid='settings').
create table shopmx.shop_documents (
  shop_id uuid not null references shopmx.shops(id) on delete cascade,
  collection text not null check (collection in (
    'products','sales','customers','vouchers','expenses','credits',
    'creditPayments','priceLogs','suppliers','purchaseOrders',
    'cashSessions','assets','assetRepairs','diningTables','quotations',
    'feePlans','students','feeBills','feePayments','courses',
    'courseBatches','enrollments','stockTakes','stockTakeLines',
    'cashMovements','stockLogs','settings')),
  uid text not null check (char_length(uid) between 1 and 200),
  data jsonb not null default '{}'::jsonb check (pg_column_size(data) <= 262144),
  updated_at_ms bigint not null check (updated_at_ms > 0),
  deleted_at timestamptz,               -- tombstone; hard delete is denied
  created_by uuid references shopmx.staff_profiles(id),
  updated_by uuid references shopmx.staff_profiles(id),
  seq bigint generated always as identity,
  primary key (shop_id, collection, uid)
);
create index shop_documents_pull_idx
  on shopmx.shop_documents (shop_id, seq);
create index shop_documents_collection_idx
  on shopmx.shop_documents (shop_id, collection, updated_at_ms);

create table shopmx.audit_log (
  id bigint generated always as identity primary key,
  shop_id uuid not null,
  staff_id uuid,
  collection text not null,
  uid text not null,
  op text not null check (op in ('insert','update','tombstone')),
  at timestamptz not null default now()
);
create index audit_log_shop_idx on shopmx.audit_log (shop_id, at desc);

-- ------------------------------------------------------------ JWT helpers
-- Claims live in app_metadata, set by the staff-admin Edge Function:
-- { shop_id, staff_id, role, permissions[] }. Permission changes take
-- effect on next token refresh / staff re-login.
create or replace function shopmx.current_shop_id() returns uuid
language sql stable set search_path = shopmx, extensions as $$
  select nullif(auth.jwt() -> 'app_metadata' ->> 'shop_id','')::uuid
$$;
create or replace function shopmx.current_staff_id() returns uuid
language sql stable set search_path = shopmx, extensions as $$
  select nullif(auth.jwt() -> 'app_metadata' ->> 'staff_id','')::uuid
$$;
create or replace function shopmx.has_permission(p text) returns boolean
language sql stable set search_path = shopmx, extensions as $$
  select coalesce(
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    or (auth.jwt() -> 'app_metadata' -> 'permissions') ? p, false)
$$;

-- Permission required to WRITE a collection. Reads: any active staff of
-- the shop, except expenses/credits need their manage permission and
-- cost-bearing collections are still readable (field-level redaction of
-- product cost is not possible in a JSONB doc; see design doc).
create or replace function shopmx.write_permission(c text) returns text
language sql immutable set search_path = shopmx, extensions as $$
  select case c
    when 'products' then 'edit_inventory'
    when 'stockTakes' then 'edit_inventory'
    when 'stockTakeLines' then 'edit_inventory'
    when 'stockLogs' then 'edit_inventory'
    when 'vouchers' then 'edit_inventory'
    when 'purchaseOrders' then 'edit_inventory'
    when 'suppliers' then 'edit_inventory'
    when 'priceLogs' then 'edit_inventory'
    when 'sales' then 'pos'
    when 'customers' then 'pos'
    when 'quotations' then 'pos'
    when 'diningTables' then 'pos'
    when 'cashSessions' then 'pos'
    when 'cashMovements' then 'pos'
    when 'expenses' then 'manage_expenses'
    when 'credits' then 'manage_credits'
    when 'creditPayments' then 'manage_credits'
    when 'feePlans' then 'manage_expenses'
    when 'students' then 'manage_expenses'
    when 'feeBills' then 'manage_expenses'
    when 'feePayments' then 'manage_expenses'
    when 'courses' then 'manage_expenses'
    when 'courseBatches' then 'manage_expenses'
    when 'enrollments' then 'manage_expenses'
    when 'assets' then 'manage_expenses'
    when 'assetRepairs' then 'manage_expenses'
    when 'settings' then 'manage_users'
  end
$$;

-- ------------------------------------------------------------------- RLS
alter table shopmx.shops enable row level security;
alter table shopmx.staff_profiles enable row level security;
alter table shopmx.staff_secrets enable row level security;
alter table shopmx.shop_documents enable row level security;
alter table shopmx.audit_log enable row level security;

create policy shops_select_own on shopmx.shops
  for select to authenticated using (id = shopmx.current_shop_id());
-- Owner (pre-staff-login, no shop claims yet) reads own shop row.
create policy shops_select_owner on shopmx.shops
  for select to authenticated using (owner_auth_user_id = auth.uid());

create policy staff_profiles_select_own_shop on shopmx.staff_profiles
  for select to authenticated using (shop_id = shopmx.current_shop_id());
-- Owner reads own shop's staff list for the staff picker before login.
create policy staff_profiles_select_owner_shop on shopmx.staff_profiles
  for select to authenticated using (exists (
    select 1 from shopmx.shops s
    where s.id = staff_profiles.shop_id
      and s.owner_auth_user_id = auth.uid()));
-- staff_profiles writes: Edge Function (service_role) only. No policy =
-- denied for authenticated. Same for staff_secrets (no policy at all).

create policy documents_select on shopmx.shop_documents
  for select to authenticated using (
    shop_id = shopmx.current_shop_id()
    and (collection not in ('expenses')
         or shopmx.has_permission('manage_expenses'))
    and (collection not in ('credits','creditPayments')
         or shopmx.has_permission('manage_credits'))
  );
-- No insert/update/delete policies: writes only via sync_push().

create policy audit_select_admin on shopmx.audit_log
  for select to authenticated using (
    shop_id = shopmx.current_shop_id()
    and shopmx.has_permission('manage_users'));

grant usage on schema shopmx to anon, authenticated, service_role;
grant select on shopmx.shops, shopmx.staff_profiles,
  shopmx.shop_documents, shopmx.audit_log to authenticated;
revoke all on all tables in schema shopmx from anon;
revoke all on shopmx.staff_secrets from anon, authenticated;
-- Helpers used inside RLS policies / sync_pull (invoker) need execute.
revoke all on function shopmx.current_shop_id(),
  shopmx.current_staff_id(), shopmx.has_permission(text),
  shopmx.write_permission(text) from public, anon;
grant execute on function shopmx.current_shop_id(),
  shopmx.has_permission(text) to authenticated;

-- ------------------------------------------------------------ create_shop
-- Owner self-service: authenticated user creates their (one) shop.
-- Idempotent-ish: if the owner already has a shop, return it unchanged.
create or replace function shopmx.create_shop(p_name text)
returns shopmx.shops
language plpgsql security definer set search_path = shopmx, extensions as $$
declare v_owner uuid := auth.uid(); v_row shopmx.shops%rowtype;
begin
  if v_owner is null then
    raise exception 'not authenticated';
  end if;
  insert into shopmx.shops (name, owner_auth_user_id)
  values (p_name, v_owner)
  on conflict (owner_auth_user_id) where owner_auth_user_id is not null
  do nothing
  returning * into v_row;
  if v_row.id is null then
    select * into v_row from shopmx.shops
      where owner_auth_user_id = v_owner;
  end if;
  return v_row;
end $$;
revoke all on function shopmx.create_shop(text) from public, anon;
grant execute on function shopmx.create_shop(text) to authenticated;

-- -------------------------------------------------------------- sync_push
-- Batch upsert with server-enforced last-write-wins + tombstones.
-- Input: [{collection, uid, data, updated_at_ms, deleted:bool}]
-- Returns per-row outcome. updated_at_ms more than 7 days in the
-- future is rejected (LWW poison guard, same as rules hardening).
create or replace function shopmx.sync_push(rows jsonb)
returns jsonb language plpgsql security definer set search_path = shopmx, extensions as $$
declare
  v_shop uuid := shopmx.current_shop_id();
  v_staff uuid := shopmx.current_staff_id();
  r jsonb; v_existing shopmx.shop_documents%rowtype;
  v_out jsonb := '[]'::jsonb; v_status text;
begin
  if v_shop is null or v_staff is null then
    raise exception 'not a staff session';
  end if;
  if jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) > 500 then
    raise exception 'rows must be an array of at most 500';
  end if;
  for r in select * from jsonb_array_elements(rows) loop
    v_status := 'rejected';
    if not shopmx.has_permission(shopmx.write_permission(r->>'collection')) then
      v_status := 'forbidden';
    elsif (r->>'updated_at_ms')::bigint >
          (extract(epoch from now()) * 1000)::bigint + 7*86400000 then
      v_status := 'future_timestamp';
    else
      select * into v_existing from shopmx.shop_documents
        where shop_id = v_shop and collection = r->>'collection'
          and uid = r->>'uid';
      if not found then
        insert into shopmx.shop_documents
          (shop_id, collection, uid, data, updated_at_ms, deleted_at,
           created_by, updated_by)
        values (v_shop, r->>'collection', r->>'uid',
          coalesce(r->'data','{}'::jsonb), (r->>'updated_at_ms')::bigint,
          case when coalesce((r->>'deleted')::boolean,false) then now() end,
          v_staff, v_staff);
        v_status := 'inserted';
        insert into shopmx.audit_log(shop_id, staff_id, collection, uid, op)
          values (v_shop, v_staff, r->>'collection', r->>'uid',
            case when coalesce((r->>'deleted')::boolean,false)
                 then 'tombstone' else 'insert' end);
      elsif (r->>'updated_at_ms')::bigint > v_existing.updated_at_ms then
        -- Tombstone wins ties by the > check: an edit stamped before
        -- the delete cannot resurrect the row.
        update shopmx.shop_documents set
          data = coalesce(r->'data','{}'::jsonb),
          updated_at_ms = (r->>'updated_at_ms')::bigint,
          deleted_at = case when coalesce((r->>'deleted')::boolean,false)
                            then now() else null end,
          updated_by = v_staff
        where shop_id = v_shop and collection = r->>'collection'
          and uid = r->>'uid';
        v_status := 'updated';
        insert into shopmx.audit_log(shop_id, staff_id, collection, uid, op)
          values (v_shop, v_staff, r->>'collection', r->>'uid',
            case when coalesce((r->>'deleted')::boolean,false)
                 then 'tombstone' else 'update' end);
      else
        v_status := 'stale';
      end if;
    end if;
    v_out := v_out || jsonb_build_object(
      'collection', r->>'collection', 'uid', r->>'uid', 'status', v_status);
  end loop;
  return v_out;
end $$;
revoke all on function shopmx.sync_push(jsonb) from public, anon;
grant execute on function shopmx.sync_push(jsonb) to authenticated;

-- Pull: rows (incl. tombstones) after a seq cursor. RLS on the table
-- still applies to the caller's direct SELECT; this RPC is a
-- convenience wrapper with the same shop scoping.
create or replace function shopmx.sync_pull(after_seq bigint default 0,
                                            max_rows int default 1000)
returns setof shopmx.shop_documents
language sql stable security invoker set search_path = shopmx, extensions as $$
  select * from shopmx.shop_documents
  where shop_id = shopmx.current_shop_id() and seq > after_seq
  order by seq limit least(max_rows, 5000)
$$;
revoke all on function shopmx.sync_pull(bigint,int) from public, anon;
grant execute on function shopmx.sync_pull(bigint,int) to authenticated;

-- ------------------------------------------------------------- PIN verify
-- Called ONLY by the staff-login Edge Function with service_role.
-- 5 failures -> 5 minute lockout (matches current client behaviour).
create or replace function shopmx.verify_staff_pin(
  p_shop_id uuid, p_username text, p_pin text)
returns table (staff_id uuid, auth_user_id uuid, role text,
               permissions text[], locked_until timestamptz)
language plpgsql security definer set search_path = shopmx, extensions as $$
declare v shopmx.staff_profiles%rowtype; s shopmx.staff_secrets%rowtype;
begin
  select * into v from shopmx.staff_profiles
    where shop_id = p_shop_id and username = p_username and active;
  if not found then return; end if;
  select * into s from shopmx.staff_secrets where staff_secrets.staff_id = v.id;
  if not found then return; end if;
  if s.locked_until is not null and s.locked_until > now() then
    return query select v.id, v.auth_user_id, v.role, v.permissions,
                        s.locked_until;
    return;
  end if;
  if s.pin_hash = crypt(p_pin, s.pin_hash) then
    update shopmx.staff_secrets
      set failed_attempts = 0, locked_until = null, updated_at = now()
      where staff_secrets.staff_id = v.id;
    update shopmx.staff_profiles set last_login_at = now() where id = v.id;
    return query select v.id, v.auth_user_id, v.role, v.permissions,
                        null::timestamptz;
  else
    update shopmx.staff_secrets set
      failed_attempts = failed_attempts + 1,
      locked_until = case when failed_attempts + 1 >= 5
                          then now() + interval '5 minutes' end,
      updated_at = now()
      where staff_secrets.staff_id = v.id
      returning staff_secrets.locked_until into s.locked_until;
    return query select v.id, null::uuid, v.role, v.permissions,
                        s.locked_until;
  end if;
end $$;
revoke all on function shopmx.verify_staff_pin(uuid,text,text)
  from public, anon, authenticated;
grant execute on function shopmx.verify_staff_pin(uuid,text,text)
  to service_role;

-- Set/reset PIN hash. Edge Function (service_role) only; the caller
-- (staff-admin function) checks manage_users / self before calling.
create or replace function shopmx.set_staff_pin(p_staff_id uuid, p_pin text)
returns void language sql security definer set search_path = shopmx, extensions as $$
  insert into shopmx.staff_secrets (staff_id, pin_hash)
  values (p_staff_id, crypt(p_pin, gen_salt('bf', 12)))
  on conflict (staff_id) do update
    set pin_hash = excluded.pin_hash, failed_attempts = 0,
        locked_until = null, updated_at = now()
$$;
revoke all on function shopmx.set_staff_pin(uuid,text)
  from public, anon, authenticated;
grant execute on function shopmx.set_staff_pin(uuid,text) to service_role;

-- service_role (Edge Functions, server-side only): full access.
grant all on all tables in schema shopmx to service_role;
grant all on all sequences in schema shopmx to service_role;
grant all on all functions in schema shopmx to service_role;
