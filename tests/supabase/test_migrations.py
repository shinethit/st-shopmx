#!/usr/bin/env python3
"""Local migration/RLS tests against embedded Postgres (pgserver).

Stubs the Supabase auth schema (auth.users, auth.jwt(), roles
anon/authenticated/service_role) then applies supabase/migrations/*.sql
and exercises RLS, sync_push LWW/tombstone, and PIN verify/lockout.

Requires: pip install pgserver psycopg2-binary
Run:      python3 tests/supabase/test_migrations.py
"""
import glob, json, os, sys, tempfile

sys.path.insert(0, "/tmp/pylibs")  # local dev convenience; harmless if absent
import pgserver, psycopg2, psycopg2.extras

ROOT = os.path.join(os.path.dirname(__file__), "..", "..")
SHOP = "11111111-1111-1111-1111-111111111111"
SHOP2 = "22222222-2222-2222-2222-222222222222"
ADMIN = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
CASHIER = "cccccccc-cccc-cccc-cccc-cccccccccccc"
AUTH_ADMIN = "a0000000-0000-0000-0000-000000000001"
AUTH_CASHIER = "c0000000-0000-0000-0000-000000000001"
AUTH_OWNER = "d0000000-0000-0000-0000-000000000001"
AUTH_OTHER = "e0000000-0000-0000-0000-000000000001"

STUB = """
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key);
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true),'')::jsonb,
                  '{}'::jsonb) $$;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub','')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on all functions in schema auth
  to anon, authenticated, service_role;
-- pgserver's Postgres build has no pgcrypto; stub crypt/gen_salt in
-- the extensions schema for local tests only (corpus Supabase ships
-- real pgcrypto in extensions).
create schema extensions;
create or replace function extensions.gen_salt(text, int) returns text
  language sql as $$ select 'stub' $$;
create or replace function extensions.crypt(text, text) returns text
  language sql as $$ select 'stub$' || md5($1) $$;
grant usage on schema extensions to anon, authenticated, service_role;
grant execute on all functions in schema extensions
  to anon, authenticated, service_role;
"""

def claims(shop, staff, role, perms):
    return json.dumps({"sub": AUTH_ADMIN, "app_metadata": {
        "shop_id": shop, "staff_id": staff, "role": role,
        "permissions": perms}})

def as_user(cur, claim_json):
    cur.execute("reset role")
    cur.execute("set role authenticated")
    cur.execute("select set_config('request.jwt.claims', %s, false)",
                (claim_json,))

def main():
    srv = pgserver.get_server(tempfile.mkdtemp(prefix="shopmx-pg-"))
    conn = psycopg2.connect(srv.get_uri())
    conn.autocommit = True
    cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    cur.execute(STUB)
    for f in sorted(glob.glob(os.path.join(ROOT, "supabase/migrations/*.sql"))):
        sql = open(f).read().replace(
            "create extension if not exists pgcrypto with schema extensions;",
            "-- pgcrypto stubbed in STUB for local pgserver")
        cur.execute(sql)
        print("applied", os.path.basename(f))

    # seed (as superuser)
    cur.execute("insert into auth.users values (%s),(%s)",
                (AUTH_ADMIN, AUTH_CASHIER))
    cur.execute("insert into shopmx.shops(id,name) values (%s,'S1'),(%s,'S2')",
                (SHOP, SHOP2))
    cur.execute("""insert into shopmx.staff_profiles
        (id,shop_id,auth_user_id,username,role,permissions) values
        (%s,%s,%s,'admin','admin','{}'),
        (%s,%s,%s,'cashier1','cashier',ARRAY['pos'])""",
                (ADMIN, SHOP, AUTH_ADMIN, CASHIER, SHOP, AUTH_CASHIER))
    cur.execute("select shopmx.set_staff_pin(%s,'12345678')", (CASHIER,))

    ok = []
    def check(name, cond):
        ok.append(cond); print(("ok  " if cond else "FAIL"), name)

    admin = claims(SHOP, ADMIN, "admin", [])
    cashier = claims(SHOP, CASHIER, "cashier", ["pos"])

    # admin pushes a product + a sale
    as_user(cur, admin)
    cur.execute("select shopmx.sync_push(%s::jsonb) as r", (json.dumps([
        {"collection": "products", "uid": "p1",
         "data": {"name": "Tea", "stock": 5}, "updated_at_ms": 1000},
        {"collection": "sales", "uid": "s1",
         "data": {"total": 500}, "updated_at_ms": 1000},
        {"collection": "cashMovements", "uid": "cm1",
         "data": {"amount": 500}, "updated_at_ms": 1000},
    ]),))
    r = cur.fetchone()["r"]
    check("admin push inserted x3",
          [x["status"] for x in r] == ["inserted"] * 3)

    # cashier: pos write ok, products write forbidden, expenses read denied
    as_user(cur, cashier)
    cur.execute("select shopmx.sync_push(%s::jsonb) as r", (json.dumps([
        {"collection": "sales", "uid": "s2",
         "data": {"total": 300}, "updated_at_ms": 2000},
        {"collection": "products", "uid": "p1",
         "data": {"name": "Hacked"}, "updated_at_ms": 2000},
    ]),))
    r = cur.fetchone()["r"]
    check("cashier sale inserted, product forbidden",
          r[0]["status"] == "inserted" and r[1]["status"] == "forbidden")
    cur.execute("select count(*) c from shopmx.shop_documents")
    check("cashier sees own shop docs", cur.fetchone()["c"] == 4)
    try:
        cur.execute("select * from shopmx.staff_secrets")
        check("staff_secrets unreadable", False)
    except psycopg2.Error:
        conn.rollback(); check("staff_secrets unreadable", True)
    try:
        cur.execute("""insert into shopmx.shop_documents
            (shop_id,collection,uid,data,updated_at_ms)
            values (%s,'sales','x','{}',1)""", (SHOP,))
        check("direct insert denied", False)
    except psycopg2.Error:
        conn.rollback(); check("direct insert denied", True)

    # cross-shop isolation
    as_user(cur, claims(SHOP2, ADMIN, "admin", []))
    cur.execute("select count(*) c from shopmx.shop_documents")
    check("cross-shop sees 0 docs", cur.fetchone()["c"] == 0)

    # tombstone + stale edit cannot resurrect; newer edit can (explicit)
    as_user(cur, admin)
    cur.execute("select shopmx.sync_push(%s::jsonb) as r", (json.dumps([
        {"collection": "products", "uid": "p1", "data": {},
         "updated_at_ms": 3000, "deleted": True}]),))
    check("tombstone updated", cur.fetchone()["r"][0]["status"] == "updated")
    cur.execute("select shopmx.sync_push(%s::jsonb) as r", (json.dumps([
        {"collection": "products", "uid": "p1",
         "data": {"name": "Zombie"}, "updated_at_ms": 2500}]),))
    check("stale edit rejected (no resurrect)",
          cur.fetchone()["r"][0]["status"] == "stale")
    cur.execute("""select deleted_at is not null d
                   from shopmx.shop_documents where uid='p1'""")
    check("tombstone retained", cur.fetchone()["d"] is True)

    # future timestamp poison rejected
    import time
    future = int(time.time() * 1000) + 30 * 86400000
    cur.execute("select shopmx.sync_push(%s::jsonb) as r", (json.dumps([
        {"collection": "sales", "uid": "s9", "data": {},
         "updated_at_ms": future}]),))
    check("future LWW poison rejected",
          cur.fetchone()["r"][0]["status"] == "future_timestamp")

    # PIN verify + lockout (service_role path; here superuser)
    cur.execute("reset role")
    cur.execute("select * from shopmx.verify_staff_pin(%s,'cashier1','00000000')",
                (SHOP,))
    check("wrong PIN -> auth_user_id null",
          cur.fetchone()["auth_user_id"] is None)
    for _ in range(4):
        cur.execute(
            "select * from shopmx.verify_staff_pin(%s,'cashier1','00000000')",
            (SHOP,)); row = cur.fetchone()
    check("5 failures -> locked", row["locked_until"] is not None)
    cur.execute("select * from shopmx.verify_staff_pin(%s,'cashier1','12345678')",
                (SHOP,))
    row = cur.fetchone()
    check("correct PIN while locked -> still locked, no session",
          row["locked_until"] is not None)
    cur.execute("""update shopmx.staff_secrets
                   set locked_until = now() - interval '1 minute'""")
    cur.execute("select * from shopmx.verify_staff_pin(%s,'cashier1','12345678')",
                (SHOP,))
    row = cur.fetchone()
    check("correct PIN after lock expiry -> auth user returned",
          str(row["auth_user_id"]) == AUTH_CASHIER)

    # owner: create_shop + idempotent + pre-login picker reads
    cur.execute("insert into auth.users values (%s),(%s)",
                (AUTH_OWNER, AUTH_OTHER))
    owner = json.dumps({"sub": AUTH_OWNER, "app_metadata": {}})
    as_user(cur, owner)
    cur.execute("select * from shopmx.create_shop('Owner Shop')")
    row = cur.fetchone()
    check("create_shop sets owner_auth_user_id=auth.uid()",
          str(row["owner_auth_user_id"]) == AUTH_OWNER)
    owner_shop = str(row["id"])
    cur.execute("select * from shopmx.create_shop('Renamed?')")
    row = cur.fetchone()
    check("create_shop idempotent (same shop returned)",
          str(row["id"]) == owner_shop and row["name"] == "Owner Shop")
    cur.execute("reset role")
    cur.execute("""insert into shopmx.staff_profiles
        (shop_id,username,role,permissions)
        values (%s,'boss','admin','{}')""", (owner_shop,))
    as_user(cur, owner)
    cur.execute("select count(*) c from shopmx.shops")
    check("owner selects own shop only", cur.fetchone()["c"] == 1)
    cur.execute("select username from shopmx.staff_profiles")
    rows = cur.fetchall()
    check("owner selects own shop staff (picker)",
          [r["username"] for r in rows] == ["boss"])
    as_user(cur, json.dumps({"sub": AUTH_OTHER, "app_metadata": {}}))
    cur.execute("select count(*) c from shopmx.shops")
    c1 = cur.fetchone()["c"]
    cur.execute("select count(*) c from shopmx.staff_profiles")
    check("non-owner sees no shop/staff",
          c1 == 0 and cur.fetchone()["c"] == 0)
    cur.execute("reset role"); cur.execute("set role anon")
    try:
        cur.execute("select count(*) c from shopmx.shops")
        check("anon has no table access", False)
    except psycopg2.Error:
        conn.rollback(); check("anon has no table access", True)
    cur.execute("reset role")

    # audit attribution
    cur.execute("select count(*) c from shopmx.audit_log where staff_id=%s",
                (CASHIER,))
    check("audit log has cashier attribution", cur.fetchone()["c"] >= 1)

    print(f"\n{sum(ok)}/{len(ok)} checks passed")
    sys.exit(0 if all(ok) else 1)

if __name__ == "__main__":
    main()
