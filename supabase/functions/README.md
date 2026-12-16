# shopmx Edge Functions

`staff-login` (PIN → session) and `staff-admin` (staff CRUD / PIN admin)
for the corpus self-hosted Supabase. No external deps: plain `fetch` to
PostgREST + GoTrue, shared code in `_shared/shopmx.ts`.

## Deploy (corpus, manual — not automated yet)

edge-runtime serves one directory per function from the functions volume.
Copy this whole `functions/` tree so paths land as:

```
/opt/supabase/volumes/functions/_shared/shopmx.ts
/opt/supabase/volumes/functions/staff-login/index.ts
/opt/supabase/volumes/functions/staff-admin/index.ts
```

`VERIFY_JWT=false` on the edge-runtime: both functions do their own auth
(staff-login via PIN RPC, staff-admin via `GET /auth/v1/user` + DB check).
Restart/recreate the functions container after copying.

## Env (provided by edge-runtime, do not hardcode)

| Name | Value shape |
|---|---|
| `SUPABASE_URL` | internal gateway, e.g. `http://api-gw:8000` |
| `SUPABASE_ANON_KEY` | anon key (verifyOtp, caller lookup) |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role key (REST/RPC/Admin API) |
| `SUPABASE_PUBLIC_URL` | public URL (unused by these functions) |

Schema `shopmx` must be in PostgREST `db-schemas`; functions send
`Accept-Profile`/`Content-Profile: shopmx` on every REST/RPC call.

Staff Auth users get synthetic email `staff-<staff_id>@shopmx.invalid`
and `app_metadata` claims `{app:'shopmx', shop_id, staff_id, role,
permissions}` — RLS reads claims only; staff-login re-syncs drifted
claims before minting a session.

## API

Base: `https://<public-host>/functions/v1` (Kong route). All POST, JSON,
CORS `*`. PINs are exactly 8 digits. Roles: `admin|manager|cashier`.
Permissions: `pos, view_reports, edit_inventory, manage_users, view_costs,
apply_discount, delete_sales, manage_credits, manage_expenses`.

### staff-login (no auth header)

```bash
curl -s -X POST "$BASE/staff-login" -H 'Content-Type: application/json' \
  -d '{"shop_id":"<shop-uuid>","username":"cashier1","pin":"12345678"}'
# 200 {"access_token":"…","refresh_token":"…","expires_in":3600,
#      "staff":{"id":"…","username":"cashier1","role":"cashier","permissions":["pos"]}}
# 401 {"error":"invalid"}   wrong PIN / unknown / inactive
# 423 {"error":"locked","locked_until":"<timestamptz>"}  5 fails → 5 min
```

### staff-admin (Bearer owner or admin/manage_users staff token)

```bash
AUTH="Authorization: Bearer <access-token>"

# create → 201 {"staff":{…}}   (409 username_taken)
curl -s -X POST "$BASE/staff-admin" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"action":"create","shop_id":"<shop-uuid>","username":"cashier2",
       "pin":"12345678","role":"cashier","permissions":["pos"]}'

# update (any subset; pin = admin PIN reset; active:false = deactivate+ban)
curl -s -X POST "$BASE/staff-admin" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"action":"update","shop_id":"<shop-uuid>","staff_id":"<staff-uuid>",
       "role":"manager","permissions":["pos","view_reports"]}'

# delete = deactivate + ban, profile kept (409 last_admin if sole admin)
curl -s -X POST "$BASE/staff-admin" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"action":"delete","shop_id":"<shop-uuid>","staff_id":"<staff-uuid>"}'

# unlock a PIN-locked staff member
curl -s -X POST "$BASE/staff-admin" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"action":"unlock","shop_id":"<shop-uuid>","staff_id":"<staff-uuid>"}'

# change own PIN (caller must be that staff member)
curl -s -X POST "$BASE/staff-admin" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"action":"change_own_pin","shop_id":"<shop-uuid>","staff_id":"<own-staff-uuid>",
       "current_pin":"12345678","pin":"87654321"}'
```

Errors: `400 bad_request`, `401 unauthorized|invalid`, `403 forbidden`,
`404 shop_not_found|staff_not_found`, `409 username_taken|last_admin|no_pin`,
`423 locked`, `500 server`. PINs/tokens are never logged.
