# Supabase migration (route B) — design + phase 1

Status: **phase 2 done 2026-12-17** (user approved shared stack +
`shopmx` schema). Deployed on corpus: migration applied under schema
`shopmx` (public = ngwesaryin, untouched), PostgREST exposure
`PGRST_DB_SCHEMAS=public,graphql_public,shopmx` via `.env` +
`ALTER ROLE authenticator` + `NOTIFY pgrst` reload — **no container
restart** (rest/auth/db stayed up). Edge Functions `staff-login` +
`staff-admin` deployed to `/opt/supabase/volumes/functions/`.
App adapter done in clone (Firebase deps removed, Dexie/UI unchanged,
backup import added); **not pushed, no PR, no Vercel deploy** — Vercel
env `NEXT_PUBLIC_SUPABASE_URL=https://db4me.cc.cd` +
`NEXT_PUBLIC_SUPABASE_ANON_KEY` still to set at cutover.
Verified: local migration tests 21/21, tsc/build exit 0, lint
50 errors/43 warnings (baseline unchanged), corpus E2E test shop:
signup → create_shop → staff-admin create admin/cashier → 5 wrong PIN
→ 423 locked → unlock → staff-login session+claims → cashier
sync_push sales inserted / products forbidden → tombstone → pull.
Test shop/staff/auth users cleaned (shopmx tables 0 rows).
Rollback: `ALTER ROLE authenticator SET
pgrst.db_schemas='public,graphql_public'; NOTIFY pgrst,'reload
config'; NOTIFY pgrst,'reload schema'; DROP SCHEMA shopmx CASCADE;`
(only while no real data), restore `/opt/supabase/.env` backup,
remove `volumes/functions/{staff-login,staff-admin,_shared}`,
redeploy previous app build. ngwesaryin untouched throughout.
Target: **self-hosted Supabase on the user's corpus machine** (final
user decision 2026-12-17; hosted Supabase.com rejected — free-tier
pause after ~1 week inactivity is unacceptable, load will not be
large). Standard Postgres/RLS/Auth only, portable either way. Current Firebase system is **not in use** (one test shop
account); clean cutover, no dual-run, no live-shop lockout risk.
Production Firebase/Vercel untouched by this work.

Supersedes the Firebase-side options in
`docs/staff-auth-server-enforcement.md` (kept for history; its phase-1
`firestore.rules` hardening stays as interim protection if Firebase is
ever used again).

## Why

One Firebase identity per shop means staff permissions are client-side
only, PIN hashes are readable by any shop device, no attribution, no
tombstone. Route B fixes HANDOFF priorities 1–3 together: server-enforced
staff authorisation, tombstone + sync conflict handling, backup import.

## Target architecture

```
Next.js PWA (Vercel) ── Dexie/IndexedDB (offline primary, unchanged)
        │  sync adapter (phase 2, replaces Firestore paths in lib/sync.ts)
        ▼
Corpus Supabase (self-hosted)
  Auth        shop owner (real email) + one Auth user per staff
              (synthetic email, session issued by staff-login function)
  Edge Fns    staff-login (PIN verify -> session), staff-admin
              (create/update/deactivate staff, set PIN, set claims)
  Postgres    shops, staff_profiles, staff_secrets, shop_documents
              (JSONB), audit_log + RLS + sync_push/sync_pull RPCs
  Storage     later, optional (photos currently Cloudinary URLs)
```

### Staff identity: username + 8-digit PIN (UX unchanged)

Recommended: **PIN-verify Edge Function**, not PIN-as-password.

1. Shop sign-in once per device (owner email/password) binds the device
   to a shop, as today. Staff list is then readable (RLS: own shop).
2. Staff picks username, enters PIN. Client calls `staff-login`
   Edge Function `{shop_id, username, pin}`.
3. Function (service_role key, server-side only) calls
   `verify_staff_pin()` — bcrypt hash in `staff_secrets` (no RLS policy,
   unreadable by anon/authenticated), 5 failures → 5-minute lockout,
   enforced server-side.
4. On success the function mints a session for that staff member's Auth
   user (Admin API `generateLink` magiclink → client `verifyOtp`), with
   `app_metadata` claims `{shop_id, staff_id, role, permissions[]}` set
   by `staff-admin` at create/update time. RLS reads claims only.
5. Offline: Dexie PIN mirror still unlocks the app locally (hash set on
   the device at PIN creation/login, never synced down from server).
   Queued writes push when back online under the staff session;
   if the session expired offline, re-enter PIN to refresh.

Rejected: synthetic email + PIN as Supabase password. 8-digit PIN =
10^8 space as an online password, guessing limited only by Auth rate
limits, no lockout hook, PIN change = password sync. Edge Function
costs one small function and removes all three problems.

Permission/role changes take effect on next token refresh or staff
re-login (claims are in the JWT). Deactivation: `staff-admin` sets
`active=false` and bans the Auth user — immediate.

### Schema: generic JSONB documents, not 26 normalized tables

`shop_documents(shop_id, collection, uid, data jsonb, updated_at_ms,
deleted_at, created_by, updated_by, seq)` — collection is the Dexie
table name. Rationale: Dexie rows are schemaless with nested items
(sale items, recipe lines, modifiers); the existing
`serializeRow`/`deserializeRow` in `lib/sync.ts` already produce exactly
this payload. Normalizing 26 collections now would be a rewrite of
every screen's data shape for reporting benefits nobody has asked for.
Normalized reporting views/tables can be added later over the JSONB
(e.g. sales totals) without touching sync.

Collections: the 24 legacy `SYNC_TABLES` + `cashMovements` +
`stockLogs` (previously local-only — now synced, HANDOFF priority 6)
+ `settings` (single doc, uid `settings`). Staff is a real table
(`staff_profiles`), not a document. Payload cap 256 KB/doc (base64
photo fields already stripped by `stripForUpload`; URLs travel).

### Sync semantics (server-enforced)

- Writes only via `sync_push(rows jsonb)` (≤500/batch, security
  definer): checks JWT shop/staff, per-collection write permission,
  rejects `updated_at_ms` >7 days in the future (LWW poison), applies
  last-write-wins by `updated_at_ms`, tombstone on `deleted:true`.
  A stale edit stamped before a delete cannot resurrect the row —
  the delete-then-edit bug is fixed server-side. Direct
  INSERT/UPDATE/DELETE on `shop_documents` are not granted.
- Pull via `sync_pull(after_seq)` cursor over identity `seq`
  (includes tombstones), RLS-scoped. Polling on reconnect/foreground
  first; Realtime subscription is a phase-2 option, not required.
- Every accepted write records `created_by`/`updated_by` staff id and
  an `audit_log` row (admin/`manage_users` readable).
- Stock delta path (`recordStockDelta`) maps to a `sync_push` of the
  product row in phase 2; cross-device oversell guard (priority 5)
  remains a separate design — server-side stock reservation RPC is
  possible later precisely because writes now pass through Postgres.

### RLS by permission

Claims helpers `current_shop_id()`, `current_staff_id()`,
`has_permission(p)` (admin role passes all). `write_permission(c)`
maps collection → permission (products/stock/vouchers/PO →
`edit_inventory`; sales/customers/quotations/cash → `pos`;
expenses/fees/courses/assets → `manage_expenses`; credits →
`manage_credits`; settings → `manage_users`). Reads: own shop only;
`expenses` needs `manage_expenses`, `credits`/`creditPayments` need
`manage_credits`. Known limit: `view_costs` cannot redact
`products.data.cost` inside a JSONB doc — cashier devices can read
cost if they query the API directly. Options if user wants it closed:
split cost into a separate `productCosts` collection gated by
`view_costs`, or a redacting view/RPC for product pull. Decision below.

### Backup export/import (priority 3)

Export stays client-side JSON (all Dexie tables + manifest with
counts/checksum). Import (phase 2): admin-only, validate manifest +
per-collection counts, then `sync_push` in batches with fresh
`updated_at_ms` only after explicit "replace shop data" confirmation;
tombstone everything not in the backup in the same operation.
Transactional replace RPC is possible; batch push + tombstone sweep
is the minimum-code version.

## Corpus deployment shape (to confirm by read-only inspection)

Corpus already runs a self-hosted Supabase stack for ngwesaryin
(ES256 asymmetric auth + JWKS). st-shopmx must not disturb it.
Options, in order of isolation:

1. **Second Supabase stack** (own docker compose project, Postgres,
   Auth, PostgREST, Kong port, own subdomain + Caddy route): full
   isolation of users/data/keys; cost is RAM/disk for another
   Postgres+services on an 11 GiB box that also runs OpenViking,
   shining-stars, ngwesaryin. Preferred if headroom allows.
2. **Same stack, separate schema** (`shopmx` schema added to
   PostgREST `db-schemas`, shared Auth with `app_metadata.app`
   claim, RLS isolation): lightest, but Auth users/keys are shared
   with ngwesaryin — a leaked service_role key or auth bug crosses
   apps. Interim only.

Read-only corpus inspection (containers, versions, RAM headroom,
ports, domains) is still pending: Tailscale SSH requires an
additional user check, so it could not complete in this phase.
No corpus change is made without user approval after design.

Self-hosted operations owned by us: Postgres backup (pg_dump cron
on corpus + off-box copy), stack upgrades, disk monitoring.
No pause/inactivity risk, no project-count limit.

## Cutover plan (system unused → clean)

1. Corpus inspection + choose stack shape above (user approval);
   provision stack/schema, subdomain, anon + service_role keys into
   Vercel env + Edge Function secrets — never in repo/chat.
2. Apply `supabase/migrations/` via psql/Supabase CLI against corpus.
3. Deploy Edge Functions `staff-login`, `staff-admin` (phase 2 code).
4. Phase 2 app work: sync adapter + auth flow swap in
   `lib/sync.ts`/`hooks/use-auth.ts`, remove Firebase deps.
5. Seed: owner signs up, creates shop + first admin staff, optional
   backup import of any local Dexie data worth keeping. Firebase test
   shop data is discarded.
6. Verify on Vercel preview, then production env swap.
Rollback: keep Firebase env/config in git history; since no live
shops, rollback = redeploy previous build. Data entered post-cutover
exports via backup JSON before any rollback.

## Phases + effort

- Phase 1 (done, local): schema/RLS/RPC migration, seed, local
  Postgres tests 15/15, this design.
- Phase 2: Edge Functions (staff-login/admin) + app sync/auth adapter
  + backup import. ~4–6 dev-days.
- Phase 3: pg_dump backup automation + off-box copy, retention purge,
  Realtime pull (optional), cost-split if decided. ~1–2 dev-days.

## Decisions needed from user

1. Corpus stack shape (second stack vs shared schema) after
   read-only inspection; Tailscale SSH check approval needed first.
2. `view_costs`: accept API-level cost readability, or split
   `productCosts` collection (extra sync complexity)?
3. Backup destination for pg_dump off-box copy (Google Drive vs
   other) and retention period?
4. Shop owner signup: public self-signup (as today) or invite-only
   while unused? Public signup needs abuse controls on shop creation.
