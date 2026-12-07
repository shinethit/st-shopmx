'use client';

// Cloud sync engine (v2.5, sections 4-5). ONE serializer, ONE
// deserializer, ONE outbox pusher, ONE listener set. Dexie stays the
// primary store; Firestore is a mirror. Staff-level permissions are
// NOT enforced server-side in this phase (one Firebase identity per
// shop); the rules enforce shop isolation only. See the honesty note
// printed by the fix script and design section 4.6.
import { db, syncHookState, newSyncUid, type User, type AppSettings } from '@/lib/db';
import { getFirestoreDb, isFirebaseConfigured } from '@/lib/firebase';
import { derivePinHash, newPinSalt, staffDocId, PIN_ITERATIONS, PIN_KDF } from '@/lib/pin';

// Business tables synced to Firestore (collection name = table name).
// 'users' syncs to the 'staff' collection; 'settings' syncs to the
// single document meta/settings. authSessions and syncLogs never sync.
export const SYNC_TABLES: string[] = [
  'products', 'sales', 'customers', 'vouchers', 'expenses', 'credits',
  'creditPayments', 'priceLogs', 'suppliers', 'purchaseOrders',
  'cashSessions', 'assets', 'assetRepairs', 'diningTables', 'quotations',
  'feePlans', 'students', 'feeBills', 'feePayments', 'courses',
  'courseBatches', 'enrollments', 'stockTakes', 'stockTakeLines',
];
export const STAFF_COLLECTION = 'staff';

// Base64 photo bytes stripped on upload (section 4.3). The URL sibling
// fields travel; the bytes stay local as the offline fallback.
const BASE64_FIELDS: Record<string, string[]> = {
  products: ['imageBase64'],
  assets: ['imageBase64'],
  vouchers: ['photoBase64'],
  settings: ['shopLogo', 'kpayQrImage'],
};

function stripForUpload(table: string, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const drop = new Set<string>(BASE64_FIELDS[table] || []);
  for (const key of Object.keys(row)) {
    if (key === 'id') continue;
    if (key === 'synced') continue;
    if (drop.has(key)) continue;
    if (table === 'users' && key === 'pin') continue;
    const v = row[key];
    if (v === undefined) continue;
    out[key] = v;
  }
  return out;
}

type UidMaps = Record<string, Map<string, string>>;

async function buildUidMaps(): Promise<UidMaps> {
  const maps: UidMaps = {};
  const tables = ['products', 'customers', 'suppliers', 'feeBills', 'enrollments', 'courseBatches', 'courses', 'students', 'credits', 'assets', 'diningTables', 'feePlans', 'sales', 'stockTakes'];
  for (const t of tables) {
    const m = new Map<string, string>();
    try {
      const rows = await (db as unknown as Record<string, { toArray: () => Promise<Array<Record<string, unknown>>> }>)[t].toArray();
      for (const r of rows) {
        const key = r.id;
        const uid = r.uid;
        if ((typeof key === 'string' || typeof key === 'number') && typeof uid === 'string' && uid) {
          m.set(String(key), uid);
        }
      }
    } catch { /* table unreadable: FKs fall back to verbatim */ }
    maps[t] = m;
  }
  return maps;
}

function fkToUid(maps: UidMaps, table: string, localKey: unknown): string | null {
  if (localKey == null) return null;
  const s = String(localKey);
  if (s.indexOf('svc_') === 0 || s === 'manual' || s.slice(-6) === '_batch') return s;
  const mapped = maps[table] ? maps[table].get(s) : undefined;
  return mapped || s;
}

// ONE serializer (section 4.4). Every Firestore write goes through
// here. Returns null when the row has no sync identity (it must first
// be backfilled with a uid by the Dexie hooks).
export async function serializeRow(table: string, row: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const clean = stripForUpload(table, row);
  const uid = typeof row.uid === 'string' && row.uid ? row.uid : (table === 'settings' ? 'settings' : null);
  if (!uid) return null;
  clean.uid = uid;
  if (typeof clean.updatedAt !== 'number') clean.updatedAt = Date.now();
  const maps = await buildUidMaps();
  if (table === 'sales' || table === 'quotations' || table === 'vouchers') {
    const items = clean.items;
    if (Array.isArray(items)) {
      clean.items = items.map((it) => {
        if (typeof it !== 'object' || it === null) return it;
        const copy = { ...(it as Record<string, unknown>) };
        if (copy.productId != null) copy.productUid = fkToUid(maps, 'products', copy.productId);
        return copy;
      });
    }
  }
  // tableUid / planUid / saleUid (section 4.4): numeric row keys only.
  // They never carry the svc_/manual/_batch sentinels, so no sentinel
  // handling is added for them; fkToUid is reused for the uid lookup
  // exactly as for every other FK, and its sentinel branch is
  // unreachable for these numeric values.
  if (table === 'sales' && clean.customerId != null) {
    clean.customerUid = fkToUid(maps, 'customers', clean.customerId);
  }
  if (table === 'sales' && clean.tableId != null) {
    clean.tableUid = fkToUid(maps, 'diningTables', clean.tableId);
  }
  if (table === 'quotations') {
    delete clean.customerId;
    if (clean.tableId != null) {
      clean.tableUid = fkToUid(maps, 'diningTables', clean.tableId);
    }
  }
  if (table === 'credits' && clean.customerId != null) {
    clean.customerUid = fkToUid(maps, 'customers', clean.customerId);
  }
  if (table === 'creditPayments' && clean.creditId != null) {
    clean.creditUid = fkToUid(maps, 'credits', clean.creditId);
  }
  if (table === 'priceLogs' && clean.productId != null) {
    clean.productUid = fkToUid(maps, 'products', clean.productId);
  }
  if (table === 'priceLogs' && clean.saleId != null) {
    clean.saleUid = fkToUid(maps, 'sales', clean.saleId);
  }
  if (table === 'purchaseOrders') {
    if (clean.supplierId != null) clean.supplierUid = fkToUid(maps, 'suppliers', clean.supplierId);
    const items = clean.items;
    if (Array.isArray(items)) {
      clean.items = items.map((it) => {
        if (typeof it !== 'object' || it === null) return it;
        const copy = { ...(it as Record<string, unknown>) };
        if (copy.productId != null) copy.productUid = fkToUid(maps, 'products', copy.productId);
        return copy;
      });
    }
  }
  if (table === 'feeBills' && clean.studentId != null) {
    clean.studentUid = fkToUid(maps, 'students', clean.studentId);
  }
  if (table === 'feeBills' && clean.planId != null) {
    clean.planUid = fkToUid(maps, 'feePlans', clean.planId);
  }
  if (table === 'feePayments') {
    if (clean.billId != null) clean.billUid = fkToUid(maps, 'feeBills', clean.billId);
    if (clean.enrollmentId != null) clean.enrollmentUid = fkToUid(maps, 'enrollments', clean.enrollmentId);
  }
  if (table === 'enrollments') {
    if (clean.batchId != null) clean.batchUid = fkToUid(maps, 'courseBatches', clean.batchId);
    if (clean.studentId != null) clean.studentUid = fkToUid(maps, 'students', clean.studentId);
  }
  if (table === 'courseBatches' && clean.courseId != null) {
    clean.courseUid = fkToUid(maps, 'courses', clean.courseId);
  }
  if (table === 'assetRepairs' && clean.assetId != null) {
    clean.assetUid = fkToUid(maps, 'assets', clean.assetId);
  }
  if (table === 'stockTakeLines') {
    // countedQty: null serializes as explicit null — stripForUpload
    // drops only undefined, so the uncounted distinction survives.
    if (clean.takeId != null) clean.takeUid = fkToUid(maps, 'stockTakes', clean.takeId);
    if (clean.productId != null) clean.productUid = fkToUid(maps, 'products', clean.productId);
    // Local FKs stay OUT of the payload (quotations precedent:
    // the *Uid fields above are the sync identity).
    delete clean.takeId;
    delete clean.productId;
  }
  return clean;
}

// ONE deserializer (section 5.5). uid-FKs resolve to local keys via
// per-batch preloaded maps; an unresolved FK keeps the uid-FK, sets
// the local FK to null, and keeps snapshot names — never a crash.
// Resolved keys keep their RAW runtime type (section 4.3): local
// writers store Dexie numeric row keys (every FK writer in the tree
// stores row.id / an add() result, or a cast of a numeric id — no
// writer stores String(id)), so a numeric key resolves back to a
// number. Stringifying here would detach strict-=== joins and
// .where().equals() lookups that compare against numeric ids.
async function buildReverseMaps(): Promise<Record<string, Map<string, string | number>>> {
  const maps: Record<string, Map<string, string | number>> = {};
  const tables = ['products', 'customers', 'suppliers', 'feeBills', 'enrollments', 'courseBatches', 'courses', 'students', 'credits', 'assets', 'diningTables', 'feePlans', 'sales', 'stockTakes'];
  for (const t of tables) {
    const m = new Map<string, string | number>();
    try {
      const rows = await (db as unknown as Record<string, { toArray: () => Promise<Array<Record<string, unknown>>> }>)[t].toArray();
      for (const r of rows) {
        if (typeof r.uid === 'string' && r.uid && (typeof r.id === 'string' || typeof r.id === 'number')) {
          m.set(r.uid, r.id);
        }
      }
    } catch { /* unresolved FKs stay null */ }
    maps[t] = m;
  }
  return maps;
}

function uidToKey(maps: Record<string, Map<string, string | number>>, table: string, uid: unknown): string | number | null {
  if (typeof uid !== 'string' || !uid) return null;
  if (uid.indexOf('svc_') === 0 || uid === 'manual' || uid.slice(-6) === '_batch') return uid;
  return maps[table] ? maps[table].get(uid) || null : null;
}

export async function deserializeRow(
  table: string,
  data: Record<string, unknown>,
  maps: Record<string, Map<string, string | number>>
): Promise<Record<string, unknown> | null> {
  const uid = typeof data.uid === 'string' && data.uid ? data.uid : (table === 'settings' ? 'settings' : null);
  if (!uid) return null;
  const row: Record<string, unknown> = {};
  for (const key of Object.keys(data)) {
    if (key === 'id') continue;
    row[key] = data[key];
  }
  row.uid = uid;
  if (table === 'sales' || table === 'quotations' || table === 'vouchers') {
    const items = row.items;
    if (Array.isArray(items)) {
      row.items = items.map((it) => {
        if (typeof it !== 'object' || it === null) return it;
        const copy = { ...(it as Record<string, unknown>) };
        if (copy.productUid != null) {
          const resolved = uidToKey(maps, 'products', copy.productUid);
          copy.productId = resolved != null ? resolved : null;
        }
        return copy;
      });
    }
  }
  if (table === 'sales' && row.customerUid != null) {
    row.customerId = uidToKey(maps, 'customers', row.customerUid);
  }
  if (table === 'sales' && row.tableUid != null) {
    row.tableId = uidToKey(maps, 'diningTables', row.tableUid);
  }
  if (table === 'quotations' && row.tableUid != null) {
    row.tableId = uidToKey(maps, 'diningTables', row.tableUid);
  }
  if (table === 'credits' && row.customerUid != null) {
    row.customerId = uidToKey(maps, 'customers', row.customerUid);
  }
  if (table === 'creditPayments' && row.creditUid != null) {
    row.creditId = uidToKey(maps, 'credits', row.creditUid);
  }
  if (table === 'priceLogs' && row.productUid != null) {
    row.productId = uidToKey(maps, 'products', row.productUid);
  }
  if (table === 'priceLogs' && row.saleUid != null) {
    row.saleId = uidToKey(maps, 'sales', row.saleUid);
  }
  if (table === 'purchaseOrders') {
    if (row.supplierUid != null) row.supplierId = uidToKey(maps, 'suppliers', row.supplierUid);
    const items = row.items;
    if (Array.isArray(items)) {
      row.items = items.map((it) => {
        if (typeof it !== 'object' || it === null) return it;
        const copy = { ...(it as Record<string, unknown>) };
        if (copy.productUid != null) {
          const resolved = uidToKey(maps, 'products', copy.productUid);
          copy.productId = resolved != null ? resolved : null;
        }
        return copy;
      });
    }
  }
  if (table === 'feeBills' && row.studentUid != null) {
    row.studentId = uidToKey(maps, 'students', row.studentUid);
  }
  if (table === 'feeBills' && row.planUid != null) {
    row.planId = uidToKey(maps, 'feePlans', row.planUid);
  }
  if (table === 'feePayments') {
    if (row.billUid != null) row.billId = uidToKey(maps, 'feeBills', row.billUid);
    if (row.enrollmentUid != null) row.enrollmentId = uidToKey(maps, 'enrollments', row.enrollmentUid);
  }
  if (table === 'enrollments') {
    if (row.batchUid != null) row.batchId = uidToKey(maps, 'courseBatches', row.batchUid);
    if (row.studentUid != null) row.studentId = uidToKey(maps, 'students', row.studentUid);
  }
  if (table === 'courseBatches' && row.courseUid != null) {
    row.courseId = uidToKey(maps, 'courses', row.courseUid);
  }
  if (table === 'assetRepairs' && row.assetUid != null) {
    row.assetId = uidToKey(maps, 'assets', row.assetUid);
  }
  if (table === 'stockTakeLines') {
    // Mirror of the serialize branch: an unresolved FK resolves
    // to null per the existing rule, *Uid kept. A line whose take
    // has not downloaded yet stays orphaned until it arrives.
    if (row.takeUid != null) row.takeId = uidToKey(maps, 'stockTakes', row.takeUid);
    if (row.productUid != null) row.productId = uidToKey(maps, 'products', row.productUid);
  }
  if (table === 'users') {
    if (typeof row.pin !== 'undefined') delete row.pin;
    // Dead pre-2.5 ['all'] value (section 3.9): maps to the full
    // 9-key permission list at import, never stored as 'all'.
    if (Array.isArray(row.permissions) && (row.permissions as unknown[]).indexOf('all') !== -1) {
      row.permissions = ['pos', 'view_reports', 'edit_inventory', 'manage_users', 'view_costs', 'apply_discount', 'delete_sales', 'manage_credits', 'manage_expenses'];
    }
  }
  return row;
}

// Terminal states (section 5.4): once entered, never exited by a
// remote write. The incoming row keeps its other fields; only the
// status is held at the terminal value.
const TERMINAL_STATUS: Record<string, string[]> = {
  credits: ['paid'],
  quotations: ['converted', 'cancelled'],
  feeBills: ['paid'],
  enrollments: ['completed', 'cancelled'],
  purchaseOrders: ['received', 'cancelled'],
  stockTakes: ['completed'],
};

function clampCounters(table: string, row: Record<string, unknown>): void {
  if (table !== 'credits' && table !== 'feeBills' && table !== 'enrollments') return;
  const total = row.total;
  const paid = row.paidAmount;
  if (typeof total === 'number' && typeof paid === 'number' && paid > total) {
    row.paidAmount = total;
  }
  if (typeof total === 'number' && typeof row.paidAmount === 'number' && row.paidAmount >= total) {
    const terminal = TERMINAL_STATUS[table] || [];
    if (typeof row.status === 'string' && terminal.indexOf(row.status) === -1) {
      row.status = 'paid';
    }
  }
}

const PHOTO_TABLES: Record<string, { url: string; bytes: string }> = {
  products: { url: 'imageUrl', bytes: 'imageBase64' },
  assets: { url: 'imageUrl', bytes: 'imageBase64' },
  vouchers: { url: 'photoUrl', bytes: 'photoBase64' },
};

async function readRowByUid(table: string, uid: string): Promise<Record<string, unknown> | null> {
  try {
    if (table === 'settings') {
      const s = await db.settings.toCollection().first();
      return s ? (s as unknown as Record<string, unknown>) : null;
    }
    if (table === 'users') {
      const byStaff = await db.users.where('staffId').equals(uid).first().catch(() => undefined);
      if (byStaff) return byStaff as unknown as Record<string, unknown>;
      const all = await db.users.toArray();
      const found = all.find(u => u.uid === uid || u.staffId === uid);
      return found ? (found as unknown as Record<string, unknown>) : null;
    }
    const t = (db as unknown as Record<string, { toArray: () => Promise<Array<Record<string, unknown>>> }>)[table];
    if (!t) return null;
    const rows = await t.toArray();
    const found = rows.find(r => r.uid === uid);
    return found || null;
  } catch {
    return null;
  }
}

async function writeSuppressed(table: string, row: Record<string, unknown>, existingKey: unknown): Promise<void> {
  syncHookState.suppressed = true;
  try {
    if (table === 'settings') {
      const existing = await db.settings.toCollection().first();
      if (existing?.id) await db.settings.update(existing.id, row as unknown as Partial<AppSettings>);
      else await db.settings.add({ ...(row as unknown as AppSettings) });
      return;
    }
    if (table === 'users') {
      const key = existingKey as number | undefined;
      if (key != null) await db.users.update(key, row as unknown as Partial<User>);
      else await db.users.add(row as unknown as User);
      return;
    }
    const t = (db as unknown as Record<string, {
      update: (k: unknown, v: Record<string, unknown>) => Promise<number>;
      add: (v: Record<string, unknown>) => Promise<unknown>;
    }>)[table];
    if (!t) return;
    if (existingKey != null) await t.update(existingKey, row);
    else await t.add(row);
  } finally {
    syncHookState.suppressed = false;
  }
}

function settingsMerge(local: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...incoming };
  const localModules = local.modules;
  const incomingModules = incoming.modules;
  if (typeof localModules === 'object' && localModules !== null && typeof incomingModules === 'object' && incomingModules !== null) {
    const m: Record<string, unknown> = { ...(incomingModules as Record<string, unknown>) };
    for (const key of Object.keys(localModules as Record<string, unknown>)) {
      m[key] = (localModules as Record<string, unknown>)[key];
    }
    merged.modules = m;
  }
  const urlPairs: Array<[string, string]> = [['shopLogoUrl', 'shopLogo'], ['kpayQrImageUrl', 'kpayQrImage']];
  for (const [urlKey, bytesKey] of urlPairs) {
    if (local[urlKey] && local[urlKey] === incoming[urlKey]) {
      merged[bytesKey] = local[bytesKey];
    } else {
      merged[bytesKey] = undefined;
    }
  }
  return merged;
}

// Applies one collection snapshot (or one settings doc) to Dexie.
// LWW by updatedAt (ties dropped); terminal states held; counters
// clamped; photo bytes re-attached only when the URL matches.
export async function applyRemoteBatch(
  table: string,
  docs: Array<{ id: string; data: Record<string, unknown> }>
): Promise<void> {
  const maps = await buildReverseMaps();
  for (const doc of docs) {
    let row: Record<string, unknown> | null;
    try {
      row = await deserializeRow(table, doc.data, maps);
    } catch {
      continue;
    }
    if (!row) continue;
    const uid = String(row.uid);
    const existing = await readRowByUid(table, uid);
    const incomingUpdatedAt = typeof row.updatedAt === 'number' ? row.updatedAt : 0;
    if (existing) {
      const existingUpdatedAt = typeof existing.updatedAt === 'number' ? existing.updatedAt : 0;
      if (incomingUpdatedAt <= existingUpdatedAt) continue;
      const terminal = TERMINAL_STATUS[table] || [];
      if (typeof existing.status === 'string' && terminal.indexOf(existing.status) !== -1 && row.status !== existing.status) {
        row.status = existing.status;
      }
      clampCounters(table, row);
      const photo = PHOTO_TABLES[table];
      if (photo) {
        if (existing[photo.url] && existing[photo.url] === row[photo.url]) {
          row[photo.bytes] = existing[photo.bytes];
        } else {
          row[photo.bytes] = undefined;
        }
      }
      if (table === 'settings') {
        row = settingsMerge(existing, row);
      }
      if (table === 'users') {
        row.staffId = uid;
      }
      await writeSuppressed(table, row, existing.id);
    } else {
      clampCounters(table, row);
      if (table === 'users') row.staffId = uid;
      if (table === 'settings') {
        const local = await readRowByUid('settings', 'settings');
        if (local) row = settingsMerge(local, row);
      }
      await writeSuppressed(table, row, null);
    }
  }
}

// Remote deletions: a uid present locally but absent from a full
// snapshot is deleted ONLY when the initial pull is done, the shop is
// bound, and the row has no pending outbox entry (an un-uploaded row
// is never wiped by a snapshot). Settings docs are never deleted.
// v3.2 (Bug 2): while the shop's first Cloud upload is still pending
// ('pending' or 'later'), NO snapshot may delete local rows — a
// stale/empty snapshot arriving before the upload lands would wipe
// un-uploaded local data. The state is read live from localStorage
// (the same key use-auth writes: 'st-pos:upload-state:' + shop uid),
// so 'done' unblocks automatically with no wiring. 'unknown' is NOT
// blocked: the pending-queue guard below still applies to it.
export async function applyRemoteRemovals(
  table: string,
  remoteUids: Set<string>,
  canRemove: boolean
): Promise<void> {
  if (!canRemove || table === 'settings') return;
  try {
    const shopUid = getCurrentShopUid();
    if (shopUid && typeof localStorage !== 'undefined') {
      const upState = localStorage.getItem('st-pos:upload-state:' + shopUid);
      if (upState === 'pending' || upState === 'later') return;
    }
  } catch { /* fall through to the pending-queue guard */ }
  try {
    if (table === 'users') {
      const all = await db.users.toArray();
      const pending = new Set((await db.syncQueue.where('table').equals('users').toArray()).map(e => e.uid));
      for (const u of all) {
        const uid = u.staffId || u.uid;
        if (!uid || remoteUids.has(uid) || pending.has(uid)) continue;
        if (u.id != null) await db.users.delete(u.id);
      }
      return;
    }
    const t = (db as unknown as Record<string, { toArray: () => Promise<Array<Record<string, unknown>>>; delete: (k: unknown) => Promise<void> }>)[table];
    if (!t) return;
    const pending = new Set((await db.syncQueue.where('table').equals(table).toArray()).map(e => e.uid));
    const rows = await t.toArray();
    for (const r of rows) {
      const uid = r.uid;
      if (typeof uid !== 'string' || !uid || remoteUids.has(uid) || pending.has(uid)) continue;
      syncHookState.suppressed = true;
      try { await t.delete(r.id); } finally { syncHookState.suppressed = false; }
    }
  } catch { /* removals are best-effort */ }
}

// ── Sync state (for the pill) ───────────────────────────────────
export type SyncStatus = 'synced' | 'syncing' | 'offline' | 'error' | 'local-only' | 'not-signed-in';
export interface SyncStateInfo {
  status: SyncStatus;
  pendingCount: number;
  lastError: string | null;
  lastSyncAt: number | null;
}
let syncState: SyncStateInfo = { status: 'not-signed-in', pendingCount: 0, lastError: null, lastSyncAt: null };
const syncStateListeners = new Set<() => void>();
export function getSyncState(): SyncStateInfo { return syncState; }
export function subscribeSyncState(cb: () => void): () => void {
  syncStateListeners.add(cb);
  return () => { syncStateListeners.delete(cb); };
}
function emitSyncState(): void {
  for (const cb of syncStateListeners) cb();
}
let pushing = false;
export async function refreshSyncState(): Promise<void> {
  let pendingCount = 0;
  try { pendingCount = await db.syncQueue.count(); } catch { pendingCount = 0; }
  let status: SyncStatus;
  if (!currentShopUid) status = 'not-signed-in';
  else if (!isFirebaseConfigured()) status = 'local-only';
  else if (syncState.lastError === 'permission-denied') status = 'error';
  else if (typeof navigator !== 'undefined' && !navigator.onLine) status = 'offline';
  else if (pushing || pendingCount > 0) status = 'syncing';
  else status = 'synced';
  syncState = { status, pendingCount, lastError: syncState.lastError, lastSyncAt: syncState.lastSyncAt };
  emitSyncState();
}

// ── Outbox pusher ───────────────────────────────────────────────
function docPath(table: string, shopUid: string, uid: string): string[] {
  if (table === 'settings') return ['shops', shopUid, 'meta', 'settings'];
  if (table === 'users') return ['shops', shopUid, STAFF_COLLECTION, uid];
  return ['shops', shopUid, table, uid];
}

async function deleteQueueFor(table: string, uid: string): Promise<void> {
  const entries = await db.syncQueue.where('table').equals(table).toArray();
  const ids = entries.filter(e => e.uid === uid).map(e => e.id).filter((id): id is number => typeof id === 'number');
  if (ids.length > 0) await db.syncQueue.bulkDelete(ids);
}

function backoffMs(attempts: number): number {
  return Math.min(60000, 1000 * Math.pow(2, Math.max(0, attempts)));
}

function firestoreErrorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return String(err);
}

export async function pushOutbox(): Promise<void> {
  if (pushing) return;
  const shopUid = currentShopUid;
  if (!shopUid || !isFirebaseConfigured()) { await refreshSyncState(); return; }
  pushing = true;
  await refreshSyncState();
  try {
    const firestore = await getFirestoreDb();
    const { doc, setDoc, deleteDoc, getDoc } = await import('firebase/firestore');
    const entries = await db.syncQueue.orderBy('createdAt').toArray();
    const byKey = new Map<string, typeof entries[number]>();
    for (const e of entries) byKey.set(e.table + '|' + e.uid, e);
    const coalesced = Array.from(byKey.values()).sort((a, b) => a.createdAt - b.createdAt);
    for (const entry of coalesced) {
      if (entry.nextRetryAt && entry.nextRetryAt > Date.now()) continue;
      const ref = doc(firestore, ...(docPath(entry.table, shopUid, entry.uid) as [string, ...string[]]));
      try {
        if (entry.op === 'delete') {
          await deleteDoc(ref);
        } else {
          const row = await readRowByUid(entry.table, entry.uid);
          if (!row) { await deleteQueueFor(entry.table, entry.uid); continue; }
          if (entry.table === 'users' && typeof entry.baseUpdatedAt === 'number') {
            const remote = await getDoc(ref);
            if (remote.exists()) {
              const remoteUpdatedAt = (remote.data() as Record<string, unknown>).updatedAt;
              if (typeof remoteUpdatedAt === 'number' && remoteUpdatedAt > entry.baseUpdatedAt) {
                await deleteQueueFor(entry.table, entry.uid);
                continue;
              }
            }
          }
          if (entry.table === 'products' && typeof entry.delta === 'number' && typeof entry.baseStock === 'number') {
            const remote = await getDoc(ref);
            if (remote.exists()) {
              const remoteStock = (remote.data() as Record<string, unknown>).stock;
              if (typeof remoteStock === 'number' && remoteStock !== entry.baseStock) {
                if (entry.id != null) {
                  await db.syncQueue.update(entry.id, { lastError: 'STALE_BASE', nextRetryAt: Number.MAX_SAFE_INTEGER });
                }
                continue;
              }
            }
          }
          const payload = await serializeRow(entry.table, row);
          if (!payload) { await deleteQueueFor(entry.table, entry.uid); continue; }
          await setDoc(ref, payload);
        }
        await deleteQueueFor(entry.table, entry.uid);
        syncState = { ...syncState, lastSyncAt: Date.now() };
      } catch (err) {
        const code = firestoreErrorCode(err);
        if (entry.id != null) {
          await db.syncQueue.update(entry.id, {
            attempts: entry.attempts + 1,
            lastError: code,
            nextRetryAt: Date.now() + backoffMs(entry.attempts),
          }).catch(() => undefined);
        }
        if (code === 'permission-denied') {
          syncState = { ...syncState, lastError: 'permission-denied' };
        }
      }
    }
  } catch {
    // getFirestoreDb failure (e.g. no network at import time): the
    // outbox stays queued; the next trigger retries.
  } finally {
    pushing = false;
    await refreshSyncState();
  }
}

// Stock-delta recording (section 5.4): merges the delta into the
// pending queue entry for the product so the pusher can detect a
// moved base stock instead of blindly overwriting it.
export async function recordStockDelta(productKey: string, delta: number, baseStock: number): Promise<void> {
  try {
    const key = /^\d+$/.test(productKey) ? Number(productKey) : productKey;
    const row = await db.products.get(key);
    const uid = row?.uid;
    if (!uid) return;
    const entries = await db.syncQueue.where('table').equals('products').toArray();
    const existing = entries.filter(e => e.uid === uid).sort((a, b) => b.createdAt - a.createdAt)[0];
    if (existing && existing.id != null && existing.op === 'upsert') {
      await db.syncQueue.update(existing.id, {
        delta: (existing.delta || 0) + delta,
        baseStock: existing.baseStock != null ? existing.baseStock : baseStock,
      });
    } else {
      await db.syncQueue.add({ table: 'products', uid, op: 'upsert', createdAt: Date.now(), attempts: 0, delta, baseStock });
    }
  } catch { /* delta bookkeeping never fails a stock write */ }
}

// ── Listeners + lifecycle ───────────────────────────────────────
let currentShopUid: string | null = null;
let syncStarted = false;
let initialPullDone = false;
// First staff snapshot (B2): the staff list is unknown until the staff
// listener's first snapshot arrives. EXCEPTION: when startSync runs
// from the cached-offline path the device is already bound
// (cloudShopId set) and the Dexie staff mirror is authoritative
// immediately, so the flag starts true in that case — see the
// localMirrorAuthoritative option on startSync. The flag is reset by
// stopSync. Subscribers are notified when it flips to true so the
// gate can re-render out of its loading state.
let staffSnapshotReceived = false;
const staffSnapshotListeners = new Set<() => void>();
export function isStaffSnapshotReceived(): boolean { return staffSnapshotReceived; }
export function subscribeStaffSnapshot(cb: () => void): () => void {
  staffSnapshotListeners.add(cb);
  return () => { staffSnapshotListeners.delete(cb); };
}
function markStaffSnapshotReceived(): void {
  if (staffSnapshotReceived) return;
  staffSnapshotReceived = true;
  for (const cb of staffSnapshotListeners) cb();
}
let initialPullPromise: Promise<void> | null = null;
const listenerUnsubscribes: Array<() => void> = [];
let onlineHandler: (() => void) | null = null;
let offlineHandler: (() => void) | null = null;

export function getCurrentShopUid(): string | null { return currentShopUid; }
export function isInitialPullDone(): boolean { return initialPullDone; }

function stopListeners(): void {
  for (const unsub of listenerUnsubscribes) {
    try { unsub(); } catch { /* ignore */ }
  }
  listenerUnsubscribes.length = 0;
}

async function startListeners(shopUid: string): Promise<void> {
  stopListeners();
  if (!isFirebaseConfigured()) return;
  const firestore = await getFirestoreDb();
  const { collection, doc, onSnapshot } = await import('firebase/firestore');
  const applyCollection = (table: string, remoteTable: string) => {
    const unsub = onSnapshot(
      collection(firestore, 'shops', shopUid, remoteTable),
      async (snap) => {
        try {
          // The staff listener's first snapshot is what proves the
          // cloud staff list has arrived (B2); later snapshots keep
          // the flag true via the idempotent marker above.
          if (table === 'users') markStaffSnapshotReceived();
          const docs = snap.docs.map(d => ({ id: d.id, data: d.data() as Record<string, unknown> }));
          await applyRemoteBatch(table, docs);
          const remoteUids = new Set(docs.map(d => d.id));
          await applyRemoteRemovals(table, remoteUids, initialPullDone);
        } catch { /* listener errors surface via the error callback */ }
      },
      () => {
        syncState = { ...syncState, lastError: 'listener-error' };
        void refreshSyncState();
      }
    );
    listenerUnsubscribes.push(unsub);
  };
  for (const table of SYNC_TABLES) applyCollection(table, table);
  applyCollection('users', STAFF_COLLECTION);
  const settingsUnsub = onSnapshot(
    doc(firestore, 'shops', shopUid, 'meta', 'settings'),
    async (snap) => {
      try {
        if (!snap.exists()) return;
        await applyRemoteBatch('settings', [{ id: 'settings', data: snap.data() as Record<string, unknown> }]);
      } catch { /* ignored */ }
    },
    () => {
      syncState = { ...syncState, lastError: 'listener-error' };
      void refreshSyncState();
    }
  );
  listenerUnsubscribes.push(settingsUnsub);
}

export async function startSync(shopUid: string, opts?: { localMirrorAuthoritative?: boolean }): Promise<void> {
  const alreadyForShop = syncStarted && currentShopUid === shopUid;
  currentShopUid = shopUid;
  if (alreadyForShop && initialPullPromise) return;
  syncStarted = true;
  // Cached-offline rule (see the flag comment above): a bound device's
  // Dexie mirror is authoritative immediately, so the staff snapshot
  // is treated as received; a fresh sign-in waits for the first staff
  // snapshot instead (the listener marks it, above).
  staffSnapshotReceived = opts?.localMirrorAuthoritative === true;
  initialPullDone = false;
  initialPullPromise = (async () => {
    try {
      await pushOutbox();
      await startListeners(shopUid);
    } catch { /* listeners retry on next trigger */ }
    initialPullDone = true;
    await refreshSyncState();
  })();
  if (typeof window !== 'undefined' && !onlineHandler) {
    onlineHandler = () => { void pushOutbox(); };
    offlineHandler = () => { void refreshSyncState(); };
    window.addEventListener('online', onlineHandler);
    window.addEventListener('offline', offlineHandler);
  }
}

export async function waitForInitialPull(timeoutMs: number): Promise<boolean> {
  if (initialPullDone) return true;
  if (!initialPullPromise) return false;
  const timeout = new Promise<boolean>(resolve => setTimeout(() => resolve(initialPullDone), timeoutMs));
  const done = initialPullPromise.then(() => true).catch(() => false);
  return Promise.race([done, timeout]);
}

export function stopSync(): void {
  stopListeners();
  if (typeof window !== 'undefined') {
    if (onlineHandler) window.removeEventListener('online', onlineHandler);
    if (offlineHandler) window.removeEventListener('offline', offlineHandler);
  }
  onlineHandler = null;
  offlineHandler = null;
  currentShopUid = null;
  syncStarted = false;
  initialPullDone = false;
  staffSnapshotReceived = false;
  initialPullPromise = null;
  syncState = { status: 'not-signed-in', pendingCount: 0, lastError: null, lastSyncAt: null };
  emitSyncState();
}

let triggerTimer: ReturnType<typeof setTimeout> | null = null;
export function triggerSync(): void {
  if (triggerTimer) clearTimeout(triggerTimer);
  triggerTimer = setTimeout(() => { void pushOutbox(); }, 500);
}

// Explicit queue entry for staff writes (the staff mirror is NOT in
// SYNC_HOOK_TABLES; the one optimistic path below enqueues here).
export async function enqueueStaffWrite(uid: string, op: 'upsert' | 'delete', baseUpdatedAt?: number): Promise<void> {
  await db.syncQueue.add({ table: 'users', uid, op, createdAt: Date.now(), attempts: 0, baseUpdatedAt });
  triggerSync();
}

// ── Binding + migration upload (section 5.6) ────────────────────
export async function ensureShopDoc(shopUid: string, shopName: string, email: string): Promise<void> {
  if (!isFirebaseConfigured()) return;
  const firestore = await getFirestoreDb();
  const { doc, getDoc, setDoc, serverTimestamp } = await import('firebase/firestore');
  const ref = doc(firestore, 'shops', shopUid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    // Full shop-doc shape (sections 3.1/4.2): ownerUid, email and the
    // inert plan marker, with server timestamps. A separate
    // settings-doc seeding write is intentionally NOT done here:
    // settings arrive through the normal settings sync.
    await setDoc(ref, { ownerUid: shopUid, shopName, email, plan: 'free', createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  }
}

export async function probeShopHasData(shopUid: string): Promise<{ hasShopDoc: boolean; hasStaff: boolean; hasBusinessData: boolean }> {
  const result = { hasShopDoc: false, hasStaff: false, hasBusinessData: false };
  if (!isFirebaseConfigured()) return result;
  try {
    const firestore = await getFirestoreDb();
    const { doc, getDoc, collection, getDocs, limit, query } = await import('firebase/firestore');
    const shopSnap = await getDoc(doc(firestore, 'shops', shopUid));
    result.hasShopDoc = shopSnap.exists();
    const staffSnap = await getDocs(query(collection(firestore, 'shops', shopUid, STAFF_COLLECTION), limit(1)));
    result.hasStaff = !staffSnap.empty;
    for (const table of SYNC_TABLES) {
      const snap = await getDocs(query(collection(firestore, 'shops', shopUid, table), limit(1)));
      if (!snap.empty) { result.hasBusinessData = true; break; }
    }
  } catch { /* probe failure reads as empty; the binding screen retries */ }
  return result;
}

export async function countLocalRows(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of SYNC_TABLES) {
    try {
      const t = (db as unknown as Record<string, { count: () => Promise<number> }>)[table];
      counts[table] = t ? await t.count() : 0;
    } catch { counts[table] = 0; }
  }
  try { counts.settings = await db.settings.count(); } catch { counts.settings = 0; }
  return counts;
}

// Resumable upload of local rows: uid/updatedAt backfill in row order,
// settings last, staff excluded (fresh start). Progress callback
// receives (done, total). A row already carrying a uid keeps it.
export async function uploadLocalData(
  shopUid: string,
  onProgress?: (done: number, total: number) => void
): Promise<{ uploaded: number; total: number }> {
  let total = 0;
  let done = 0;
  const counts = await countLocalRows();
  for (const table of SYNC_TABLES) total += counts[table] || 0;
  total += counts.settings || 0;
  const report = () => { if (onProgress) onProgress(done, total); };
  for (const table of SYNC_TABLES) {
    const t = (db as unknown as Record<string, { toArray: () => Promise<Array<Record<string, unknown>>>; update: (k: unknown, v: Record<string, unknown>) => Promise<number> }>)[table];
    if (!t) continue;
    const rows = await t.toArray();
    for (const row of rows) {
      if (!row.uid) {
        const uid = newSyncUid();
        row.uid = uid;
        if (row.id != null) await t.update(row.id, { uid }).catch(() => undefined);
      }
      if (typeof row.updatedAt !== 'number') {
        row.updatedAt = Date.now();
        if (row.id != null) await t.update(row.id, { updatedAt: row.updatedAt }).catch(() => undefined);
      }
      await db.syncQueue.add({ table, uid: String(row.uid), op: 'upsert', createdAt: Date.now(), attempts: 0 });
      done += 1;
      report();
    }
  }
  const settingsRow = await db.settings.toCollection().first();
  if (settingsRow) {
    const now = Date.now();
    await db.settings.update(settingsRow.id!, { uid: 'settings', updatedAt: now, cloudShopId: shopUid });
    await db.syncQueue.add({ table: 'settings', uid: 'settings', op: 'upsert', createdAt: Date.now(), attempts: 0 });
    done += 1;
    report();
  }
  await pushOutbox();
  return { uploaded: done, total };
}

// Full local wipe for a shop switch (section 5.6): all 24 business
// tables + settings + staff mirror + outbox + sessions + sync logs.
export async function wipeForShopSwitch(): Promise<void> {
  const tables = [...SYNC_TABLES, 'settings', 'users', 'syncQueue', 'authSessions', 'syncLogs'];
  syncHookState.suppressed = true;
  try {
    for (const table of tables) {
      try {
        const t = (db as unknown as Record<string, { clear: () => Promise<void> }>)[table];
        if (t) await t.clear();
      } catch { /* continue wiping the rest */ }
    }
  } finally {
    syncHookState.suppressed = false;
  }
}

// One-time v2.5 auth upgrade (section 3.8): clears legacy local users
// and authSessions rows behind a marker. Never throws; a failure
// leaves the marker unset so the next launch retries.
const UPGRADE_MARKER = 'st-pos:firebase-auth-migrated-v1';
export async function runFirebaseAuthUpgrade(): Promise<void> {
  try {
    if (typeof window === 'undefined') return;
    if (window.localStorage.getItem(UPGRADE_MARKER)) return;
    syncHookState.suppressed = true;
    try {
      await db.users.clear();
      await db.authSessions.clear();
    } finally {
      syncHookState.suppressed = false;
    }
    window.localStorage.setItem(UPGRADE_MARKER, '1');
  } catch { /* retry next launch */ }
}

// ── Staff operations: the ONE optimistic staff-write path ───────
// (DQ-5 amended: staff admin works OFFLINE. Every op writes the
// Dexie mirror immediately and enqueues through the one serializer;
// the pusher converges by updatedAt/LWW. No UI writes db.users.)
import { verifyPin } from '@/lib/pin';

function isEightDigitPin(pin: string): boolean {
  if (pin.length !== 8) return false;
  for (let i = 0; i < pin.length; i++) {
    const c = pin.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

function requireShopUid(): string | null {
  return currentShopUid;
}

export async function createStaffMember(input: {
  username: string; pin: string; role: User['role']; permissions: string[];
}): Promise<{ ok: boolean; error?: string; staffId?: string }> {
  const shopUid = requireShopUid();
  if (!shopUid) return { ok: false, error: 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ' };
  const username = input.username.trim();
  if (!username) return { ok: false, error: 'အသုံးပြုသူအမည် ဖြည့်ပါ' };
  if (!isEightDigitPin(input.pin)) return { ok: false, error: 'PIN ၈ လုံး တိတိ ဖြစ်ရမည်' };
  const clash = await db.users.where('username').equalsIgnoreCase(username).first().catch(() => undefined);
  if (!clash) {
    const all = await db.users.toArray();
    if (all.some(u => u.username.trim().toLowerCase() === username.toLowerCase())) {
      return { ok: false, error: 'ထိုအမည်ဖြင့် ဝန်ထမ်း ရှိနေပြီးဖြစ်သည်' };
    }
  } else {
    return { ok: false, error: 'ထိုအမည်ဖြင့် ဝန်ထမ်း ရှိနေပြီးဖြစ်သည်' };
  }
  const id = staffDocId(username);
  const salt = newPinSalt();
  const hash = await derivePinHash(input.pin, salt);
  const now = Date.now();
  await db.users.add({
    staffId: id, username, role: input.role, permissions: input.permissions,
    pinSalt: salt, pinHash: hash, pinKdf: PIN_KDF, pinIterations: PIN_ITERATIONS,
    active: true, createdAt: now, updatedAt: now, uid: id,
  });
  await enqueueStaffWrite(id, 'upsert', now);
  return { ok: true, staffId: id };
}

export async function updateStaffMember(
  id: number | string,
  patch: { username?: string; role?: User['role']; permissions?: string[]; pin?: string; active?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const shopUid = requireShopUid();
  if (!shopUid) return { ok: false, error: 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ' };
  const row = await db.users.get(id);
  if (!row) return { ok: false, error: 'ဝန်ထမ်း မတွေ့ပါ' };
  const updates: Partial<User> = {};
  if (patch.username != null) {
    const username = patch.username.trim();
    if (!username) return { ok: false, error: 'အသုံးပြုသူအမည် ဖြည့်ပါ' };
    const all = await db.users.toArray();
    if (all.some(u => u.id !== id && u.username.trim().toLowerCase() === username.toLowerCase())) {
      return { ok: false, error: 'ထိုအမည်ဖြင့် ဝန်ထမ်း ရှိနေပြီးဖြစ်သည်' };
    }
    updates.username = username;
  }
  if (patch.role != null) {
    // Last-admin demotion guard (same rule as delete/deactivate): an
    // admin may be demoted only while another active admin exists.
    // Without it the isAdmin-gated Users section becomes unreachable
    // by anyone after the only admin is demoted to cashier/manager.
    if (patch.role !== row.role && row.role === 'admin' && patch.role !== 'admin') {
      const admins = await db.users.where('role').equals('admin').toArray();
      const otherActiveAdmins = admins.filter(a => a.id !== id && a.active);
      if (otherActiveAdmins.length === 0) return { ok: false, error: 'နောက်ဆုံး Admin ၏ အခန်းကဏ္ဍကို ပြောင်း၍ မရပါ' };
    }
    updates.role = patch.role;
  }
  if (patch.permissions != null) updates.permissions = patch.permissions;
  if (patch.active != null) {
    if (patch.active === false && row.role === 'admin') {
      const admins = await db.users.where('role').equals('admin').toArray();
      const otherActiveAdmins = admins.filter(a => a.id !== id && a.active);
      if (otherActiveAdmins.length === 0) return { ok: false, error: 'နောက်ဆုံး Admin ကို ပိတ်သိမ်း၍ မရပါ' };
    }
    updates.active = patch.active;
  }
  if (patch.pin != null && patch.pin !== '') {
    if (!isEightDigitPin(patch.pin)) return { ok: false, error: 'PIN ၈ လုံး တိတိ ဖြစ်ရမည်' };
    const salt = newPinSalt();
    updates.pinSalt = salt;
    updates.pinHash = await derivePinHash(patch.pin, salt);
    updates.pinKdf = PIN_KDF;
    updates.pinIterations = PIN_ITERATIONS;
    updates.lockedUntil = undefined;
  }
  const baseUpdatedAt = row.updatedAt || 0;
  updates.updatedAt = Date.now();
  await db.users.update(id, updates);
  const staffId = row.staffId || row.uid || staffDocId(row.username);
  await enqueueStaffWrite(staffId, 'upsert', baseUpdatedAt);
  return { ok: true };
}

export async function deleteStaffMember(id: number | string): Promise<{ ok: boolean; error?: string }> {
  const shopUid = requireShopUid();
  if (!shopUid) return { ok: false, error: 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ' };
  const row = await db.users.get(id);
  if (!row) return { ok: false, error: 'ဝန်ထမ်း မတွေ့ပါ' };
  if (row.role === 'admin') {
    const admins = await db.users.where('role').equals('admin').toArray();
    const otherActiveAdmins = admins.filter(a => a.id !== id && a.active);
    if (otherActiveAdmins.length === 0) return { ok: false, error: 'နောက်ဆုံး Admin ကို ဖျက်၍ မရပါ' };
  }
  const staffId = row.staffId || row.uid || staffDocId(row.username);
  await db.users.delete(id);
  await enqueueStaffWrite(staffId, 'delete');
  return { ok: true };
}

export async function unlockStaffMember(id: number | string): Promise<{ ok: boolean }> {
  const row = await db.users.get(id);
  if (!row) return { ok: false };
  const baseUpdatedAt = row.updatedAt || 0;
  await db.users.update(id, { lockedUntil: undefined, updatedAt: Date.now() });
  const staffId = row.staffId || row.uid || staffDocId(row.username);
  await enqueueStaffWrite(staffId, 'upsert', baseUpdatedAt);
  return { ok: true };
}

export async function setStaffLock(staffId: string, lockedUntil: number): Promise<void> {
  const row = await db.users.where('staffId').equals(staffId).first().catch(() => undefined);
  if (!row || row.id == null) return;
  const baseUpdatedAt = row.updatedAt || 0;
  await db.users.update(row.id, { lockedUntil, updatedAt: Date.now() });
  await enqueueStaffWrite(staffId, 'upsert', baseUpdatedAt);
}

export async function changeOwnPin(
  staffId: string, currentPin: string, newPin: string
): Promise<{ ok: boolean; lockedUntil?: number }> {
  const row = await db.users.where('staffId').equals(staffId).first().catch(() => undefined);
  if (!row || row.id == null || !row.active) return { ok: false };
  const now = Date.now();
  if (row.lockedUntil && row.lockedUntil > now) return { ok: false, lockedUntil: row.lockedUntil };
  const currentOk = await verifyPin(currentPin, row.pinSalt, row.pinHash);
  if (!currentOk) return { ok: false };
  if (!isEightDigitPin(newPin)) return { ok: false };
  const salt = newPinSalt();
  const baseUpdatedAt = row.updatedAt || 0;
  await db.users.update(row.id, {
    pinSalt: salt, pinHash: await derivePinHash(newPin, salt),
    pinKdf: PIN_KDF, pinIterations: PIN_ITERATIONS,
    lockedUntil: undefined, updatedAt: now,
  });
  await enqueueStaffWrite(staffId, 'upsert', baseUpdatedAt);
  return { ok: true };
}

// Mirror-only login stamp: no queue entry, no upload.
export async function recordStaffLogin(staffId: string): Promise<void> {
  try {
    const row = await db.users.where('staffId').equals(staffId).first().catch(() => undefined);
    if (row && row.id != null) await db.users.update(row.id, { lastLoginAt: Date.now() });
  } catch { /* never fails a login */ }
}

// PIN verification with lockout (section 3.7): 5 failures -> 5
// minutes. Failure counting is per-device (localStorage); the lock
// itself lives on the mirror row and the staff doc.
export async function verifyStaffPin(
  staffId: string, pin: string
): Promise<{ ok: boolean; lockedUntil?: number; failures?: number }> {
  const row = await db.users.where('staffId').equals(staffId).first().catch(() => undefined);
  if (!row || !row.active) return { ok: false };
  const now = Date.now();
  if (row.lockedUntil && row.lockedUntil > now) return { ok: false, lockedUntil: row.lockedUntil };
  const ok = await verifyPin(pin, row.pinSalt, row.pinHash);
  const failKey = 'st-pos:pin-fails:' + staffId;
  if (ok) {
    try { window.localStorage.removeItem(failKey); } catch { /* ignore */ }
    await recordStaffLogin(staffId);
    return { ok: true };
  }
  let failures = 0;
  try {
    failures = parseInt(window.localStorage.getItem(failKey) || '0', 10) || 0;
    failures += 1;
    window.localStorage.setItem(failKey, String(failures));
  } catch { failures = 1; }
  if (failures >= 5) {
    const lockedUntil = now + 5 * 60 * 1000;
    await setStaffLock(staffId, lockedUntil);
    try { window.localStorage.removeItem(failKey); } catch { /* ignore */ }
    return { ok: false, lockedUntil, failures };
  }
  return { ok: false, failures };
}
