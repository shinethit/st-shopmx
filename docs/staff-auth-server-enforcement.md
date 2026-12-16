# Staff authorisation — server enforcement design

> **Superseded 2026-12-17 by route B** (full migration to self-hosted corpus
> Supabase.com): see `docs/supabase-migration.md`. User decided no
> Blaze and the current Firebase system is not in use, so the
> Firebase-side options below are history. The phase-1
> `firestore.rules` hardening remains as interim protection only.

Status: design only. Phase 1 (rules hardening, same branch) is
implemented in `firestore.rules`; nothing here is deployed.
Production Firebase/Vercel untouched.

## Problem

One Firebase Auth identity per shop (`request.auth.uid` = shop id).
Staff authenticate locally: username + 8-digit PIN verified against
the Dexie mirror (`lib/sync.ts` `verifyStaffPin`, PBKDF2-HMAC-SHA-256
100k, `lib/pin.ts`). Roles `admin|manager|cashier` and 9 permissions
(`pos`, `view_reports`, `edit_inventory`, `manage_users`,
`view_costs`, `apply_discount`, `delete_sales`, `manage_credits`,
`manage_expenses`) are checked only in the client
(e.g. `components/Sidebar.tsx` `canSee`).

Consequences today, for anyone holding a signed-in shop session
(any counter device, or the shop email/password):

1. Read/write/delete every business doc, staff doc, settings.
2. Read every staff PIN salt+hash (`staff/*`) and crack offline —
   8-digit PIN space is 10^8; PBKDF2-100k slows but does not stop
   a targeted crack, and PINs are often dates/repeats.
3. Promote self to admin, reset another staff PIN, delete the
   last admin (guards in `updateStaffMember`/`deleteStaffMember`
   are client-side only).
4. Forge/delete sales, credits, expenses with no audit identity —
   writes carry no staff attribution server-side.

Cross-shop isolation is sound (uid == shopId, deny-by-default) and
phase 1 keeps it while adding collection allowlist + payload shape
validation. Phase 1 cannot fix 1–4: rules see one identity.

## Options

### A. Per-staff Firebase Auth accounts

Each staff member gets a real Firebase Auth user (email/password or
email-link), linked to shop via a membership doc
`shops/{shopId}/members/{uid}` or custom claims set by an admin
flow. Rules check membership + role/permissions from claims or
`get()` on the membership doc.

- Pros: no server code; rules-native; per-staff revocation.
- Cons: staff need emails (many Myanmar shop staff may not have /
  share one); account provisioning UX heavy; offline PIN login
  breaks unless kept as a local-only fallback (then offline writes
  queue under shop identity again); password resets per staff;
  existing shops must migrate every staff member.
- Verdict: clean identity, worst fit for current staff UX.

### B. PIN-verify Cloud Function → custom token with claims (recommended)

Keep shop sign-in + staff PIN UX exactly as-is. Add one callable
Cloud Function `staffLogin(shopId, staffId, pin)`:

1. Client already signed in as shop (proves shop session) — or,
   stronger, function requires shop auth and checks
   `request.auth.uid == shopId`.
2. Function (Admin SDK) reads `shops/{shopId}/staff/{staffId}`,
   verifies PIN against stored PBKDF2 hash server-side, enforces
   lockout server-side (attempt counter in a server-only doc),
   checks `active`.
3. Returns a Firebase custom token for a per-staff uid
   (`staff:{shopId}:{staffId}`) with claims
   `{ shopId, staffId, role, permissions }`.
4. Client `signInWithCustomToken`, then sync runs as staff
   identity. Rules enforce claims per collection/operation.
5. Shop owner identity remains for provisioning/recovery; admin
   staff claim `role:'admin'` manages staff docs.

PIN hashes move to a server-only location
(`shops/{shopId}/staffSecrets/{staffId}`, rules: no client access)
so hashes are no longer readable by any shop device. Staff profile
docs keep username/role/permissions/active only.

- Pros: UX unchanged (username + 8-digit PIN, no staff email);
  real server enforcement + attribution; lockout server-side;
  hashes unreadable; revocation = disable staff / claims refresh
  (token TTL 1h; force refresh on permission change).
- Cons: Cloud Functions require Blaze plan (pay-as-you-go; this
  workload is tiny but a billing account/card is required);
  PIN verification online-only for token minting (see offline);
  custom-token uid namespace must be managed.
- Offline: Dexie mirror PIN check stays for local unlock and
  offline work; writes queue in outbox. On reconnect, client
  re-mints staff token (PIN re-entry or short-lived refresh
  design — decision below) before pushing. Until then queued
  writes are local-only, which matches today's offline model.
  Risk: a revoked staff member's queued offline writes push after
  revocation if token minting does not recheck `active` — it does
  recheck, so they never push. Local data on that device remains
  readable; device wipe on staff removal stays an ops procedure.

### C. API gateway (own backend in front of Firestore)

All sync traffic goes through a server (e.g. Vercel functions /
small VPS) that verifies shop session + staff PIN, enforces
permissions, writes with Admin SDK; rules deny all client access.

- Pros: full control, audit log, no Blaze requirement if hosted
  elsewhere.
- Cons: biggest build: reimplement listener realtime sync or poll;
  latency; hosting/ops; offline queue semantics rework; single
  point of failure for every shop.
- Verdict: overkill for current scale.

## Recommendation: B, phased

Phase 1 (done, this branch): rules hardening under shop identity.
Phase 2: Cloud Function + claims + staffSecrets split, rules v3
below, dual-accept window for old clients.
Phase 3: remove shop-identity write access to business/staff
collections (owner identity keeps shop doc + recovery), rotate
shop passwords guidance, delete stale test shop account.

## Rules sketch (phase 2)

```text
function staff() { return request.auth.token; }
function inShop(shopId) {
  return request.auth != null && (
    request.auth.uid == shopId                 // owner (phase 2 only)
    || staff().shopId == shopId);              // staff token
}
function has(perm) {
  return staff().role == 'admin' || perm in staff().permissions;
}
// staff profile: readable in-shop; writable only manage_users;
// staffSecrets: no client read/write at all.
// sales/vouchers/quotations create+update: has('pos');
//   delete: has('delete_sales').
// products/suppliers/purchaseOrders/stockTakes(+Lines):
//   write has('edit_inventory'); read in-shop (cost fields are
//   the view_costs problem — see below).
// expenses write: has('manage_expenses').
// credits/creditPayments write: has('manage_credits').
// customers write: has('pos') or has('manage_credits').
// meta/settings write: role == 'admin'.
// reports are reads: view_reports cannot be enforced while
//   cashiers need sales/products reads for POS; enforce by
//   collection subsets, accept residual read exposure, or split
//   cost/report fields into admin-only docs (phase 3 decision).
```

Known hard cases:

- `view_costs`: product docs mix sell price + cost. Rules cannot
  redact fields. Options: split `products/{id}` (sell) and
  `productCosts/{id}` (admin/manager read), or accept exposure.
  Split touches serializer/deserializer — separate migration.
- `apply_discount`: discount is a field inside sale doc; rules can
  check `request.resource.data.discount == 0 || has('apply_discount')`
  if the field name/shape is stable — verify against Sale payload
  before writing the rule.
- Last-admin protection: enforce in the staff-management callable
  (transaction counting active admins), not rules.
- Attribution: stamp `staffId` claim into writes via rules check
  `request.resource.data.updatedBy == staff().staffId` after
  serializer adds the field (dual-accept while old clients live).

## Migration plan (no lockout)

1. Deploy phase 1 rules; watch `permission-denied` sync errors
   (SyncPill `error` state) for a release cycle.
2. Ship client that: still works fully under shop identity;
   opportunistically calls `staffLogin` after PIN entry and
   stores staff token; pushes outbox under staff identity when
   available, shop identity otherwise.
3. Backfill `staffSecrets` from existing staff docs via one-off
   Admin SDK script per shop (or lazily in `staffLogin` on first
   success: copy hash to secrets, then delete hash fields from
   profile doc). Lazy path avoids touching every shop upfront.
4. Rules v3 dual-accept: owner identity OR staff claims, with
   per-permission checks applied to staff tokens; owner path
   unchanged so old clients keep syncing.
5. After adoption threshold (all active shops on new client),
   rules v4: business/staff writes require staff claims; owner
   identity read-only + shop doc + staff recovery via callable.
6. Rollback at each step = redeploy previous rules file (keep
   versions in repo); client falls back to shop identity push.
   Dexie data is never migrated destructively; PINs unchanged,
   so staff are never locked out by the auth change itself.

## Effort estimate

- Phase 1 rules + tests + this doc: done in this branch.
- Phase 2: Cloud Function (PIN verify, lockout, mint) ~1 day;
  client token flow + outbox identity switch ~1–2 days; rules v3
  + emulator tests ~1 day; lazy secret migration + admin
  last-admin callable ~0.5 day. Total ~4–5 dev-days + staged
  rollout monitoring.
- Phase 3 (owner write removal, cost split if chosen): ~2–3 days.

## Decisions needed from user

1. Blaze plan: Cloud Functions need a Firebase billing account.
   Acceptable? If not, option A (per-staff email accounts) or C
   (own gateway) must be chosen instead.
2. Offline token refresh: re-enter PIN on reconnect, or cache a
   refresh credential on device (convenience vs stolen-device
   risk)?
3. `view_costs` / `view_reports` read exposure: accept, or fund
   the product-cost doc split?
4. Staff token TTL / revocation lag tolerance (default 1h).
5. Who holds shop owner email/password per shop after phase 3
   (recovery identity) — owner only, never counter devices?
