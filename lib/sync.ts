'use client';

// Cloud sync engine (phase 2 Supabase adapter; serializer core from
// v2.5 sections 4-5 unchanged). ONE serializer, ONE deserializer,
// ONE outbox pusher, ONE pull loop. Dexie stays the primary store;
// Supabase shop_documents (JSONB) is the mirror, written only via
// the sync_push RPC under the staff session so RLS/permission
// checks are server-enforced. Staff lives in staff_profiles and is
// managed through Edge Functions, never as a synced document.
import { db, syncHookState, newSyncUid, type User, type AppSettings } from '@/lib/db';
import { getOwnerClient, getStaffClient, invokeEdgeFunction, isSupabaseConfigured } from '@/lib/supabase';
import { derivePinHash, newPinSalt, PIN_ITERATIONS, PIN_KDF } from '@/lib/pin';

// Business tables synced to shop_documents (collection = table
// name). 'settings' syncs as the single uid 'settings' document.
// authSessions and syncLogs never sync; staff is staff_profiles.
export const SYNC_TABLES: string[] = [
  'products', 'sales', 'customers', 'vouchers', 'expenses', 'credits',
  'creditPayments', 'priceLogs', 'suppliers', 'purchaseOrders',
  'cashSessions', 'assets', 'assetRepairs', 'diningTables', 'quotations',
  'feePlans', 'students', 'feeBills', 'feePayments', 'courses',
  'courseBatches', 'enrollments', 'stockTakes', 'stockTakeLines',
  'cashMovements', 'stockLogs',
];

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
  const tables = ['products', 'customers', 'suppliers', 'feeBills', 'enrollments', 'courseBatches', 'courses', 'students', 'credits', 'assets', 'diningTables', 'feePlans', 'sales', 'stockTakes', 'cashSessions'];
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

// ONE serializer (section 4.4). Every cloud write goes through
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
  if (table === 'cashMovements') {
    if (clean.sessionId != null) clean.sessionUid = fkToUid(maps, 'cashSessions', clean.sessionId);
    if (clean.saleId != null) clean.saleUid = fkToUid(maps, 'sales', clean.saleId);
    if (clean.creditId != null) clean.creditUid = fkToUid(maps, 'credits', clean.creditId);
  }
  if (table === 'stockLogs' && clean.productId != null) {
    clean.productUid = fkToUid(maps, 'products', clean.productId);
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
  const tables = ['products', 'customers', 'suppliers', 'feeBills', 'enrollments', 'courseBatches', 'courses', 'students', 'credits', 'assets', 'diningTables', 'feePlans', 'sales', 'stockTakes', 'cashSessions'];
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
  if (table === 'cashMovements') {
    if (row.sessionUid != null) row.sessionId = uidToKey(maps, 'cashSessions', row.sessionUid);
    if (row.saleUid != null) {
      const resolved = uidToKey(maps, 'sales', row.saleUid);
      row.saleId = resolved != null ? String(resolved) : row.saleUid;
    }
    if (row.creditUid != null) {
      const resolved = uidToKey(maps, 'credits', row.creditUid);
      row.creditId = resolved != null ? String(resolved) : row.creditUid;
    }
  }
  if (table === 'stockLogs' && row.productUid != null) {
    const resolved = uidToKey(maps, 'products', row.productUid);
    row.productId = resolved != null ? String(resolved) : row.productUid;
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
  else if (!isSupabaseConfigured()) status = 'local-only';
  else if (syncState.lastError === 'permission-denied' || syncState.lastError === 'forbidden') status = 'error';
  else if (typeof navigator !== 'undefined' && !navigator.onLine) status = 'offline';
  else if (pushing || pendingCount > 0) status = 'syncing';
  else status = 'synced';
  syncState = { status, pendingCount, lastError: syncState.lastError, lastSyncAt: syncState.lastSyncAt };
  emitSyncState();
}

// ── Outbox pusher ───────────────────────────────────────────────
// Writes go through the sync_push RPC under the STAFF session (RLS
// claims carry shop/staff/permissions). Without a staff session —
// provisional owner, staff picker, offline-cached before PIN — the
// queue simply waits; the next staff login drains it.
async function deleteQueueFor(table: string, uid: string): Promise<void> {
  const entries = await db.syncQueue.where('table').equals(table).toArray();
  const ids = entries.filter(e => e.uid === uid).map(e => e.id).filter((id): id is number => typeof id === 'number');
  if (ids.length > 0) await db.syncQueue.bulkDelete(ids);
}

function backoffMs(attempts: number): number {
  return Math.min(60000, 1000 * Math.pow(2, Math.max(0, attempts)));
}

async function staffAccessToken(): Promise<string | null> {
  try {
    const client = getStaffClient();
    if (!client) return null;
    const { data } = await client.auth.getSession();
    return data.session?.access_token || null;
  } catch { return null; }
}

async function ownerAccessToken(): Promise<string | null> {
  try {
    const client = getOwnerClient();
    if (!client) return null;
    const { data } = await client.auth.getSession();
    return data.session?.access_token || null;
  } catch { return null; }
}

// staff-admin accepts an owner-or-admin Bearer token: prefer the
// acting staff admin's session, fall back to the owner (provisional
// first-staff creation has no staff session yet).
async function adminAccessToken(): Promise<string | null> {
  return (await staffAccessToken()) || (await ownerAccessToken());
}

interface PushRow {
  collection: string;
  uid: string;
  data: Record<string, unknown>;
  updated_at_ms: number;
  deleted: boolean;
}

export async function pushOutbox(): Promise<void> {
  if (pushing) return;
  const shopUid = currentShopUid;
  if (!shopUid || !isSupabaseConfigured()) { await refreshSyncState(); return; }
  pushing = true;
  await refreshSyncState();
  try {
    const client = getStaffClient();
    if (!client) return;
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData.session) return;
    const entries = await db.syncQueue.orderBy('createdAt').toArray();
    const byKey = new Map<string, typeof entries[number]>();
    for (const e of entries) byKey.set(e.table + '|' + e.uid, e);
    const coalesced = Array.from(byKey.values()).sort((a, b) => a.createdAt - b.createdAt);
    // Staff rows are server-owned (staff_profiles + Edge Functions);
    // legacy 'users' queue entries are dropped, never pushed.
    for (const entry of coalesced) {
      if (entry.table === 'users') await deleteQueueFor(entry.table, entry.uid);
    }
    const due = coalesced.filter(e => e.table !== 'users' && !(e.nextRetryAt && e.nextRetryAt > Date.now()));
    const built: Array<{ entry: typeof due[number]; row: PushRow }> = [];
    for (const entry of due) {
      if (entry.op === 'delete') {
        built.push({ entry, row: { collection: entry.table, uid: entry.uid, data: {}, updated_at_ms: Date.now(), deleted: true } });
        continue;
      }
      const row = await readRowByUid(entry.table, entry.uid);
      if (!row) { await deleteQueueFor(entry.table, entry.uid); continue; }
      if (entry.table === 'products' && typeof entry.delta === 'number' && typeof entry.baseStock === 'number') {
        // Stock-delta guard (section 5.4): if the server stock moved
        // away from the base this delta was computed from, park the
        // entry instead of blindly overwriting (STALE_BASE).
        try {
          const { data: remote } = await client.from('shop_documents')
            .select('data').eq('shop_id', shopUid).eq('collection', 'products').eq('uid', entry.uid).maybeSingle();
          const remoteStock = remote && typeof remote.data === 'object' && remote.data !== null
            ? (remote.data as Record<string, unknown>).stock : undefined;
          if (typeof remoteStock === 'number' && remoteStock !== entry.baseStock) {
            if (entry.id != null) {
              await db.syncQueue.update(entry.id, { lastError: 'STALE_BASE', nextRetryAt: Number.MAX_SAFE_INTEGER });
            }
            continue;
          }
        } catch { /* guard is best-effort; the push still proceeds */ }
      }
      const payload = await serializeRow(entry.table, row);
      if (!payload) { await deleteQueueFor(entry.table, entry.uid); continue; }
      // A future-stamped row (clock skew) would be rejected by the
      // server's LWW-poison guard; clamp the copy being sent. The
      // local row keeps its stamp and the echo is LWW-skipped.
      const now = Date.now();
      if (typeof payload.updatedAt === 'number' && payload.updatedAt > now) payload.updatedAt = now;
      built.push({
        entry,
        row: {
          collection: entry.table,
          uid: entry.uid,
          data: payload,
          updated_at_ms: typeof payload.updatedAt === 'number' ? payload.updatedAt : now,
          deleted: false,
        },
      });
    }
    for (let i = 0; i < built.length; i += 500) {
      const chunk = built.slice(i, i + 500);
      const { data, error } = await client.rpc('sync_push', { rows: chunk.map(b => b.row) });
      if (error) {
        syncState = { ...syncState, lastError: error.message || 'sync_push failed' };
        break;
      }
      const results = new Map<string, string>();
      if (Array.isArray(data)) {
        for (const r of data as Array<Record<string, unknown>>) {
          if (typeof r.collection === 'string' && typeof r.uid === 'string' && typeof r.status === 'string') {
            results.set(r.collection + '|' + r.uid, r.status);
          }
        }
      }
      for (const { entry } of chunk) {
        const status = results.get(entry.table + '|' + entry.uid);
        if (status === 'inserted' || status === 'updated' || status === 'stale') {
          await deleteQueueFor(entry.table, entry.uid);
          syncState = { ...syncState, lastSyncAt: Date.now() };
        } else if (status) {
          // forbidden / future_timestamp / rejected: keep queued
          // with backoff; a permission change or clock fix unblocks.
          if (entry.id != null) {
            await db.syncQueue.update(entry.id, {
              attempts: entry.attempts + 1,
              lastError: status,
              nextRetryAt: Date.now() + backoffMs(entry.attempts),
            }).catch(() => undefined);
          }
          if (status === 'forbidden') syncState = { ...syncState, lastError: 'forbidden' };
        }
        // No status row: leave queued for the next trigger.
      }
    }
  } catch {
    // Network failure: the outbox stays queued; the next trigger retries.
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

// ── Pull + lifecycle ────────────────────────────────────────────
// Polling sync_pull (30s + online + foreground + trigger) replaces
// the Firestore listeners. Cursor = shop_documents.seq, stored per
// shop. Tombstones delete locally unless the row has a pending
// outbox entry (an un-uploaded edit is never wiped by a pull).
let currentShopUid: string | null = null;
let syncStarted = false;
let initialPullDone = false;
// First staff snapshot (B2): the staff list is unknown until the
// first staff_profiles pull succeeds. EXCEPTION: when startSync runs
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
let pollTimer: ReturnType<typeof setInterval> | null = null;
let onlineHandler: (() => void) | null = null;
let offlineHandler: (() => void) | null = null;
let visibilityHandler: (() => void) | null = null;
let pulling = false;

export function getCurrentShopUid(): string | null { return currentShopUid; }
export function isInitialPullDone(): boolean { return initialPullDone; }

function readCursor(shopUid: string): number {
  try {
    const v = Number(window.localStorage.getItem('st-pos:sync-cursor:' + shopUid) || '0');
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch { return 0; }
}

function writeCursor(shopUid: string, seq: number): void {
  try { window.localStorage.setItem('st-pos:sync-cursor:' + shopUid, String(seq)); } catch { /* ignore */ }
}

// Dependency-first apply order so uid-FKs resolve within one pull
// (products/customers/... before the sales that reference them).
const PULL_APPLY_ORDER: string[] = [
  'settings', 'products', 'customers', 'suppliers', 'diningTables',
  'feePlans', 'courses', 'courseBatches', 'students', 'enrollments',
  'credits', 'assets', 'stockTakes', 'cashSessions', 'sales',
];

async function deleteLocalTombstone(table: string, uid: string): Promise<void> {
  if (table === 'settings') return;
  const pending = (await db.syncQueue.where('table').equals(table).toArray()).some(e => e.uid === uid);
  if (pending) return;
  const existing = await readRowByUid(table, uid);
  if (!existing || existing.id == null) return;
  const t = (db as unknown as Record<string, { delete: (k: unknown) => Promise<void> }>)[table];
  if (!t) return;
  syncHookState.suppressed = true;
  try { await t.delete(existing.id); } finally { syncHookState.suppressed = false; }
}

interface PullRow {
  collection: string;
  uid: string;
  data: Record<string, unknown> | null;
  updated_at_ms?: number;
  deleted_at?: string | number | null;
  seq: number;
}

export async function pullOnce(): Promise<boolean> {
  const shopUid = currentShopUid;
  if (pulling || !shopUid || !isSupabaseConfigured()) return false;
  const client = getStaffClient();
  if (!client) return false;
  pulling = true;
  try {
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData.session) return false;
    let cursor = readCursor(shopUid);
    const latest = new Map<string, PullRow>();
    for (;;) {
      const { data, error } = await client.rpc('sync_pull', { after_seq: cursor, max_rows: 500 });
      if (error) {
        syncState = { ...syncState, lastError: error.message || 'sync_pull failed' };
        return false;
      }
      const rows = (Array.isArray(data) ? data : []) as PullRow[];
      if (rows.length === 0) break;
      for (const r of rows) {
        if (typeof r.seq === 'number' && r.seq > cursor) cursor = r.seq;
        if (typeof r.collection === 'string' && typeof r.uid === 'string') {
          latest.set(r.collection + '|' + r.uid, r);
        }
      }
      if (rows.length < 500) break;
    }
    const byCollection = new Map<string, PullRow[]>();
    for (const r of latest.values()) {
      const list = byCollection.get(r.collection) || [];
      list.push(r);
      byCollection.set(r.collection, list);
    }
    const tables = [
      ...PULL_APPLY_ORDER.filter(t => byCollection.has(t)),
      ...Array.from(byCollection.keys()).filter(t => PULL_APPLY_ORDER.indexOf(t) === -1),
    ];
    for (const table of tables) {
      if (table !== 'settings' && SYNC_TABLES.indexOf(table) === -1) continue;
      const rows = byCollection.get(table) || [];
      const docs = rows
        .filter(r => !r.deleted_at)
        .map(r => {
          const data: Record<string, unknown> = { ...(r.data || {}) };
          if (typeof data.uid !== 'string' || !data.uid) data.uid = r.uid;
          if (typeof data.updatedAt !== 'number' && typeof r.updated_at_ms === 'number') {
            data.updatedAt = r.updated_at_ms;
          }
          return { id: r.uid, data };
        });
      if (docs.length > 0) await applyRemoteBatch(table, docs);
      for (const r of rows) {
        if (r.deleted_at) await deleteLocalTombstone(table, r.uid);
      }
    }
    writeCursor(shopUid, cursor);
    syncState = { ...syncState, lastSyncAt: Date.now(), lastError: null };
    return true;
  } catch {
    return false;
  } finally {
    pulling = false;
    await refreshSyncState();
  }
}

function parseTimestampMs(v: unknown): number | null {
  if (typeof v === 'number' && v > 0) return v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return null;
}

// Staff mirror refresh from staff_profiles (owner session before
// staff login, staff session after). PIN hash/salt and the local
// lock are device-local and preserved across refreshes; the server
// never sends a PIN hash. Mirror rows absent from the server list
// are deleted (deactivated-then-removed staff, legacy rows).
export async function pullStaffProfiles(): Promise<boolean> {
  const shopUid = currentShopUid;
  if (!shopUid || !isSupabaseConfigured()) return false;
  try {
    let client = getOwnerClient();
    if (client) {
      const { data } = await client.auth.getSession();
      if (!data.session) client = getStaffClient();
    } else {
      client = getStaffClient();
    }
    if (!client) return false;
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData.session) return false;
    const { data, error } = await client.from('staff_profiles').select('*').eq('shop_id', shopUid);
    if (error || !Array.isArray(data)) return false;
    const existing = await db.users.toArray();
    const byStaffId = new Map<string, User>();
    for (const u of existing) {
      const key = u.staffId || u.uid;
      if (key) byStaffId.set(key, u);
    }
    const remoteIds = new Set<string>();
    for (const raw of data as Array<Record<string, unknown>>) {
      const staffId = typeof raw.id === 'string' ? raw.id
        : typeof raw.staff_id === 'string' ? raw.staff_id : null;
      if (!staffId || typeof raw.username !== 'string') continue;
      remoteIds.add(staffId);
      const prev = byStaffId.get(staffId);
      const row: User = {
        staffId,
        uid: staffId,
        username: raw.username,
        role: (raw.role === 'admin' || raw.role === 'manager' ? raw.role : 'cashier') as User['role'],
        permissions: Array.isArray(raw.permissions) ? raw.permissions.filter((p): p is string => typeof p === 'string') : [],
        active: raw.active !== false,
        pinSalt: prev?.pinSalt,
        pinHash: prev?.pinHash,
        pinKdf: prev?.pinKdf,
        pinIterations: prev?.pinIterations,
        lockedUntil: prev?.lockedUntil,
        lastLoginAt: prev?.lastLoginAt,
        createdAt: parseTimestampMs(raw.created_at) || prev?.createdAt || Date.now(),
        updatedAt: parseTimestampMs(raw.updated_at) || prev?.updatedAt || Date.now(),
      };
      if (prev && prev.id != null) await db.users.update(prev.id, row as unknown as Partial<User>);
      else await db.users.add(row);
    }
    for (const u of existing) {
      const key = u.staffId || u.uid;
      if (key && !remoteIds.has(key) && u.id != null) await db.users.delete(u.id);
    }
    markStaffSnapshotReceived();
    return true;
  } catch {
    return false;
  }
}

async function syncCycle(): Promise<void> {
  await pullStaffProfiles();
  await pushOutbox();
  await pullOnce();
}

export async function startSync(shopUid: string, opts?: { localMirrorAuthoritative?: boolean }): Promise<void> {
  const alreadyForShop = syncStarted && currentShopUid === shopUid;
  currentShopUid = shopUid;
  if (alreadyForShop && initialPullPromise) return;
  syncStarted = true;
  // Cached-offline rule (see the flag comment above): a bound device's
  // Dexie mirror is authoritative immediately, so the staff snapshot
  // is treated as received; a fresh sign-in waits for the first staff
  // pull instead (pullStaffProfiles marks it, above).
  staffSnapshotReceived = opts?.localMirrorAuthoritative === true;
  initialPullDone = false;
  initialPullPromise = (async () => {
    try { await syncCycle(); } catch { /* poll retries */ }
    initialPullDone = true;
    await refreshSyncState();
  })();
  if (typeof window !== 'undefined') {
    if (!onlineHandler) {
      onlineHandler = () => { void syncCycle(); };
      offlineHandler = () => { void refreshSyncState(); };
      visibilityHandler = () => { if (document.visibilityState === 'visible') void syncCycle(); };
      window.addEventListener('online', onlineHandler);
      window.addEventListener('offline', offlineHandler);
      document.addEventListener('visibilitychange', visibilityHandler);
    }
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        if (typeof navigator !== 'undefined' && !navigator.onLine) return;
        void syncCycle();
      }, 30000);
    }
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
  if (typeof window !== 'undefined') {
    if (onlineHandler) window.removeEventListener('online', onlineHandler);
    if (offlineHandler) window.removeEventListener('offline', offlineHandler);
    if (visibilityHandler) document.removeEventListener('visibilitychange', visibilityHandler);
  }
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  onlineHandler = null;
  offlineHandler = null;
  visibilityHandler = null;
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
  triggerTimer = setTimeout(() => { void pushOutbox().then(() => pullOnce()); }, 500);
}

// Staff writes no longer queue (Edge Functions are the write path).
// Kept as a no-op so any stale caller cannot reintroduce a 'users'
// outbox entry; pushOutbox drops such entries on sight.
export async function enqueueStaffWrite(_uid: string, _op: 'upsert' | 'delete', _baseUpdatedAt?: number): Promise<void> {
  return;
}

// ── Binding + migration upload (section 5.6) ────────────────────
// Resolve the owner's shop, creating it on first sign-up via the
// create_shop RPC. Idempotent: an owner who already has a shop gets
// that shop back (orphan-account recovery / binding retry), never a
// second shop. Throws on server/network error so callers can show it.
export async function ensureShopDoc(shopName: string): Promise<{ id: string; name: string } | null> {
  if (!isSupabaseConfigured()) return null;
  const client = getOwnerClient();
  if (!client) return null;
  const { data: shops, error: selectError } = await client.from('shops').select('*').limit(1);
  if (selectError) throw new Error(selectError.message || 'shop lookup failed');
  const existing = Array.isArray(shops) && shops.length > 0 ? shops[0] as Record<string, unknown> : null;
  if (existing && typeof existing.id === 'string') {
    const name = typeof existing.name === 'string' ? existing.name
      : typeof existing.shop_name === 'string' ? existing.shop_name : shopName;
    return { id: existing.id, name };
  }
  const { data, error } = await client.rpc('create_shop', { p_name: shopName });
  if (error) throw new Error(error.message || 'create_shop failed');
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  if (!row || typeof row.id !== 'string') throw new Error('create_shop returned no shop');
  const name = typeof row.name === 'string' ? row.name
    : typeof row.shop_name === 'string' ? row.shop_name : shopName;
  return { id: row.id, name };
}

export async function probeShopHasData(shopUid: string): Promise<{ hasShopDoc: boolean; hasStaff: boolean; hasBusinessData: boolean }> {
  const result = { hasShopDoc: false, hasStaff: false, hasBusinessData: false };
  if (!isSupabaseConfigured()) return result;
  try {
    // Owner reads shops + staff_profiles; shop_documents needs the
    // staff session, so business-data probing is best-effort.
    let client = getOwnerClient();
    if (client) {
      const { data } = await client.auth.getSession();
      if (!data.session) client = getStaffClient();
    } else {
      client = getStaffClient();
    }
    if (client) {
      const { data: shops } = await client.from('shops').select('*').eq('id', shopUid).limit(1);
      result.hasShopDoc = Array.isArray(shops) && shops.length > 0;
      const { data: staff } = await client.from('staff_profiles').select('*').eq('shop_id', shopUid).limit(1);
      result.hasStaff = Array.isArray(staff) && staff.length > 0;
    }
    const staffClient = getStaffClient();
    if (staffClient) {
      const { data: sessionData } = await staffClient.auth.getSession();
      if (sessionData.session) {
        const { data: docs } = await staffClient.from('shop_documents').select('uid').eq('shop_id', shopUid).limit(1);
        result.hasBusinessData = Array.isArray(docs) && docs.length > 0;
      }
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

// Full local wipe for a shop switch (section 5.6): all business
// tables + settings + staff mirror + outbox + sessions + sync logs
// + pull cursors (a stale cursor would skip the re-download).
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
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.indexOf('st-pos:sync-cursor:') === 0) keys.push(k);
    }
    for (const k of keys) window.localStorage.removeItem(k);
  } catch { /* ignore */ }
}

// One-time Supabase cutover upgrade: clears the legacy Firebase-era
// staff mirror, sessions, cached shop identity and cloud binding
// behind a marker, so a device bound to a Firebase shop re-binds to
// its Supabase shop_id (business tables are kept for the binding
// upload). Never throws; a failure leaves the marker unset so the
// next launch retries.
const UPGRADE_MARKER = 'st-pos:supabase-auth-migrated-v1';
export async function runSupabaseAuthUpgrade(): Promise<void> {
  try {
    if (typeof window === 'undefined') return;
    if (window.localStorage.getItem(UPGRADE_MARKER)) return;
    syncHookState.suppressed = true;
    try {
      await db.users.clear();
      await db.authSessions.clear();
      const settings = await db.settings.toCollection().first();
      if (settings?.id && settings.cloudShopId) {
        await db.settings.update(settings.id, { cloudShopId: '' });
      }
    } finally {
      syncHookState.suppressed = false;
    }
    window.localStorage.removeItem('st-pos:shop-identity');
    window.localStorage.setItem(UPGRADE_MARKER, '1');
  } catch { /* retry next launch */ }
}

// ── Staff operations: server-enforced via Edge Functions ────────
// Staff admin is ONLINE-ONLY now (the server owns staff_profiles +
// PIN secrets; there is no offline optimistic path). Every op calls
// staff-admin with an owner-or-admin token, then refreshes the Dexie
// mirror. The device-local PIN hash is stored at create / PIN reset
// / first online login so offline PIN unlock keeps working; the
// server never sends a hash down.
import { verifyPin } from '@/lib/pin';

const OFFLINE_STAFF_ERROR = 'အင်တာနက် မရှိပါ — ဝန်ထမ်းစီမံမှုအတွက် အင်တာနက် လိုအပ်သည်။';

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

function isOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine;
}

// status 0 = never reached the server (offline / no token / network).
async function callStaffAdmin(body: Record<string, unknown>): Promise<{ status: number; data: unknown }> {
  const shopUid = requireShopUid();
  if (!shopUid || !isSupabaseConfigured() || !isOnline()) return { status: 0, data: null };
  const token = await adminAccessToken();
  if (!token) return { status: 0, data: null };
  try {
    return await invokeEdgeFunction('staff-admin', { shop_id: shopUid, ...body }, token);
  } catch {
    return { status: 0, data: null };
  }
}

const EDGE_ERROR_MY: Record<string, string> = {
  username_taken: 'ထိုအမည်ဖြင့် ဝန်ထမ်း ရှိနေပြီးဖြစ်သည်',
  last_admin: 'နောက်ဆုံး Admin ကို ပြောင်း/ဖျက်၍ မရပါ',
  forbidden: 'ဤလုပ်ဆောင်မှုအတွက် ခွင့်ပြုချက် မရှိပါ',
  unauthorized: 'ပြန်ဝင်ပြီးမှ ကြိုးစားပါ။',
  staff_not_found: 'ဝန်ထမ်း မတွေ့ပါ',
  shop_not_found: 'ဆိုင် မတွေ့ပါ',
  no_pin: 'ထိုဝန်ထမ်းအတွက် PIN မရှိသေးပါ',
  invalid: 'PIN မမှန်ပါ',
  locked: 'သော့ခတ်ထားသည် — Master Admin မှ သော့ဖွင့်နိုင်သည်။',
};

function edgeErrorMessage(status: number, data: unknown, fallback: string): string {
  if (status === 0) return OFFLINE_STAFF_ERROR;
  if (typeof data === 'object' && data !== null) {
    const code = (data as Record<string, unknown>).error || (data as Record<string, unknown>).message;
    if (typeof code === 'string' && EDGE_ERROR_MY[code]) return EDGE_ERROR_MY[code];
  }
  return fallback;
}

function extractStaffId(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  if (typeof d.id === 'string') return d.id;
  if (typeof d.staff_id === 'string') return d.staff_id;
  if (typeof d.staff === 'object' && d.staff !== null) {
    const s = d.staff as Record<string, unknown>;
    if (typeof s.id === 'string') return s.id;
    if (typeof s.staff_id === 'string') return s.staff_id;
  }
  return null;
}

async function storeLocalPinHash(rowId: number | string, pin: string): Promise<void> {
  const salt = newPinSalt();
  await db.users.update(rowId, {
    pinSalt: salt,
    pinHash: await derivePinHash(pin, salt),
    pinKdf: PIN_KDF,
    pinIterations: PIN_ITERATIONS,
    lockedUntil: undefined,
  });
}

async function usernameClash(username: string, exceptId?: number | string): Promise<boolean> {
  const all = await db.users.toArray();
  return all.some(u => u.id !== exceptId && u.username.trim().toLowerCase() === username.toLowerCase());
}

async function otherActiveAdmins(exceptId: number | string): Promise<number> {
  const admins = await db.users.where('role').equals('admin').toArray();
  return admins.filter(a => a.id !== exceptId && a.active).length;
}

export async function createStaffMember(input: {
  username: string; pin: string; role: User['role']; permissions: string[];
}): Promise<{ ok: boolean; error?: string; staffId?: string }> {
  const shopUid = requireShopUid();
  if (!shopUid) return { ok: false, error: 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ' };
  const username = input.username.trim();
  if (!username) return { ok: false, error: 'အသုံးပြုသူအမည် ဖြည့်ပါ' };
  if (!isEightDigitPin(input.pin)) return { ok: false, error: 'PIN ၈ လုံး တိတိ ဖြစ်ရမည်' };
  if (await usernameClash(username)) return { ok: false, error: 'ထိုအမည်ဖြင့် ဝန်ထမ်း ရှိနေပြီးဖြစ်သည်' };
  const res = await callStaffAdmin({
    action: 'create', username, pin: input.pin, role: input.role, permissions: input.permissions,
  });
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, error: edgeErrorMessage(res.status, res.data, 'ဝန်ထမ်း ထည့်၍ မရပါ — ပြန်ကြိုးစားပါ။') };
  }
  let staffId = extractStaffId(res.data);
  if (!staffId) {
    await pullStaffProfiles();
    const found = (await db.users.toArray()).find(u => u.username.trim().toLowerCase() === username.toLowerCase());
    staffId = found?.staffId || null;
  }
  if (!staffId) return { ok: false, error: 'ဝန်ထမ်း ထည့်ပြီးပါပြီ — စာမျက်နှာ ပြန်ဖွင့်၍ စစ်ဆေးပါ။' };
  const now = Date.now();
  const existing = await db.users.where('staffId').equals(staffId).first().catch(() => undefined);
  if (existing && existing.id != null) {
    await db.users.update(existing.id, {
      username, role: input.role, permissions: input.permissions, active: true, updatedAt: now,
    });
    await storeLocalPinHash(existing.id, input.pin);
  } else {
    const salt = newPinSalt();
    await db.users.add({
      staffId, username, role: input.role, permissions: input.permissions,
      pinSalt: salt, pinHash: await derivePinHash(input.pin, salt),
      pinKdf: PIN_KDF, pinIterations: PIN_ITERATIONS,
      active: true, createdAt: now, updatedAt: now, uid: staffId,
    });
  }
  await pullStaffProfiles();
  return { ok: true, staffId };
}

export async function updateStaffMember(
  id: number | string,
  patch: { username?: string; role?: User['role']; permissions?: string[]; pin?: string; active?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const shopUid = requireShopUid();
  if (!shopUid) return { ok: false, error: 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ' };
  const row = await db.users.get(id);
  if (!row || !row.staffId) return { ok: false, error: 'ဝန်ထမ်း မတွေ့ပါ' };
  const body: Record<string, unknown> = { action: 'update', staff_id: row.staffId };
  const updates: Partial<User> = {};
  if (patch.username != null) {
    const username = patch.username.trim();
    if (!username) return { ok: false, error: 'အသုံးပြုသူအမည် ဖြည့်ပါ' };
    if (await usernameClash(username, id)) return { ok: false, error: 'ထိုအမည်ဖြင့် ဝန်ထမ်း ရှိနေပြီးဖြစ်သည်' };
    body.username = username;
    updates.username = username;
  }
  if (patch.role != null) {
    // Last-admin demotion guard (same rule as delete/deactivate).
    if (patch.role !== row.role && row.role === 'admin' && patch.role !== 'admin') {
      if ((await otherActiveAdmins(id)) === 0) return { ok: false, error: 'နောက်ဆုံး Admin ၏ အခန်းကဏ္ဍကို ပြောင်း၍ မရပါ' };
    }
    body.role = patch.role;
    updates.role = patch.role;
  }
  if (patch.permissions != null) { body.permissions = patch.permissions; updates.permissions = patch.permissions; }
  if (patch.active != null) {
    if (patch.active === false && row.role === 'admin') {
      if ((await otherActiveAdmins(id)) === 0) return { ok: false, error: 'နောက်ဆုံး Admin ကို ပိတ်သိမ်း၍ မရပါ' };
    }
    body.active = patch.active;
    updates.active = patch.active;
  }
  const newPin = patch.pin != null && patch.pin !== '' ? patch.pin : null;
  if (newPin && !isEightDigitPin(newPin)) return { ok: false, error: 'PIN ၈ လုံး တိတိ ဖြစ်ရမည်' };
  if (newPin) body.pin = newPin;
  const res = await callStaffAdmin(body);
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, error: edgeErrorMessage(res.status, res.data, 'သိမ်းဆည်း၍ မရပါ — ပြန်ကြိုးစားပါ။') };
  }
  updates.updatedAt = Date.now();
  await db.users.update(id, updates);
  if (newPin) await storeLocalPinHash(id, newPin);
  await pullStaffProfiles();
  return { ok: true };
}

export async function deleteStaffMember(id: number | string): Promise<{ ok: boolean; error?: string }> {
  const shopUid = requireShopUid();
  if (!shopUid) return { ok: false, error: 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ' };
  const row = await db.users.get(id);
  if (!row || !row.staffId) return { ok: false, error: 'ဝန်ထမ်း မတွေ့ပါ' };
  if (row.role === 'admin') {
    if ((await otherActiveAdmins(id)) === 0) return { ok: false, error: 'နောက်ဆုံး Admin ကို ဖျက်၍ မရပါ' };
  }
  const res = await callStaffAdmin({ action: 'delete', staff_id: row.staffId });
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, error: edgeErrorMessage(res.status, res.data, 'ဖျက်၍ မရပါ — ပြန်ကြိုးစားပါ။') };
  }
  await db.users.delete(id);
  await pullStaffProfiles();
  return { ok: true };
}

export async function unlockStaffMember(id: number | string): Promise<{ ok: boolean; error?: string }> {
  const row = await db.users.get(id);
  if (!row || !row.staffId) return { ok: false, error: 'ဝန်ထမ်း မတွေ့ပါ' };
  const res = await callStaffAdmin({ action: 'unlock', staff_id: row.staffId });
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, error: edgeErrorMessage(res.status, res.data, 'သော့ဖွင့်၍ မရပါ — ပြန်ကြိုးစားပါ။') };
  }
  await db.users.update(id, { lockedUntil: undefined, updatedAt: Date.now() });
  try { window.localStorage.removeItem('st-pos:pin-fails:' + row.staffId); } catch { /* ignore */ }
  return { ok: true };
}

// Local lock stamp only (offline failure counting). The server lock
// is set by staff-login itself; nothing is queued or uploaded.
export async function setStaffLock(staffId: string, lockedUntil: number): Promise<void> {
  const row = await db.users.where('staffId').equals(staffId).first().catch(() => undefined);
  if (!row || row.id == null) return;
  await db.users.update(row.id, { lockedUntil, updatedAt: Date.now() });
}

function parseLockedUntil(v: unknown): number | undefined {
  const t = parseTimestampMs(v);
  return t == null ? undefined : t;
}

export async function changeOwnPin(
  staffId: string, currentPin: string, newPin: string
): Promise<{ ok: boolean; lockedUntil?: number; error?: string }> {
  const row = await db.users.where('staffId').equals(staffId).first().catch(() => undefined);
  if (!row || row.id == null || !row.active) return { ok: false };
  if (!isEightDigitPin(newPin)) return { ok: false, error: 'PIN ၈ လုံး တိတိ ဖြစ်ရမည်' };
  const shopUid = requireShopUid();
  if (!shopUid || !isSupabaseConfigured() || !isOnline()) return { ok: false, error: OFFLINE_STAFF_ERROR };
  const token = await staffAccessToken();
  if (!token) return { ok: false, error: 'ဝန်ထမ်းအဖြစ် ပြန်ဝင်ပြီးမှ PIN ပြောင်းပါ။' };
  let res: { status: number; data: unknown };
  try {
    res = await invokeEdgeFunction('staff-admin', {
      action: 'change_own_pin', shop_id: shopUid, staff_id: staffId,
      current_pin: currentPin, pin: newPin,
    }, token);
  } catch {
    return { ok: false, error: OFFLINE_STAFF_ERROR };
  }
  if (res.status === 423) {
    const lockedUntil = parseLockedUntil((res.data as Record<string, unknown> | null)?.locked_until);
    if (lockedUntil) await setStaffLock(staffId, lockedUntil);
    return { ok: false, lockedUntil };
  }
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, error: edgeErrorMessage(res.status, res.data, 'လက်ရှိ PIN မမှန်ပါ') };
  }
  await storeLocalPinHash(row.id, newPin);
  return { ok: true };
}

// Mirror-only login stamp: no queue entry, no upload.
export async function recordStaffLogin(staffId: string): Promise<void> {
  try {
    const row = await db.users.where('staffId').equals(staffId).first().catch(() => undefined);
    if (row && row.id != null) await db.users.update(row.id, { lastLoginAt: Date.now() });
  } catch { /* never fails a login */ }
}

async function countPinFailure(staffId: string): Promise<{ lockedUntil?: number; failures: number }> {
  const failKey = 'st-pos:pin-fails:' + staffId;
  let failures = 0;
  try {
    failures = parseInt(window.localStorage.getItem(failKey) || '0', 10) || 0;
    failures += 1;
    window.localStorage.setItem(failKey, String(failures));
  } catch { failures = 1; }
  if (failures >= 5) {
    const lockedUntil = Date.now() + 5 * 60 * 1000;
    await setStaffLock(staffId, lockedUntil);
    try { window.localStorage.removeItem(failKey); } catch { /* ignore */ }
    return { lockedUntil, failures };
  }
  return { failures };
}

// PIN verification. ONLINE: staff-login Edge Function is the
// authority (server bcrypt + lockout); success mints the staff
// session and stores the device-local PIN hash for offline unlock.
// A 401 never falls back to the local hash (the PIN may have been
// changed on another device). OFFLINE / network failure: local hash
// verify + local failure counting (5 -> 5-minute lock), as before.
export async function verifyStaffPin(
  staffId: string, pin: string
): Promise<{ ok: boolean; lockedUntil?: number; failures?: number }> {
  const row = await db.users.where('staffId').equals(staffId).first().catch(() => undefined);
  if (!row || row.id == null || !row.active) return { ok: false };
  const shopUid = requireShopUid();
  if (shopUid && isSupabaseConfigured() && isOnline()) {
    try {
      const res = await invokeEdgeFunction('staff-login', {
        shop_id: shopUid, username: row.username, pin,
      });
      if (res.status === 200) {
        const data = res.data as {
          access_token?: string; refresh_token?: string;
          staff?: { id?: string; username?: string; role?: string; permissions?: string[] };
        };
        const client = getStaffClient();
        if (client && data.access_token && data.refresh_token) {
          await client.auth.setSession({
            access_token: data.access_token, refresh_token: data.refresh_token,
          }).catch(() => undefined);
        }
        const staff = data.staff || {};
        await db.users.update(row.id, {
          username: typeof staff.username === 'string' ? staff.username : row.username,
          role: (staff.role === 'admin' || staff.role === 'manager' || staff.role === 'cashier'
            ? staff.role : row.role) as User['role'],
          permissions: Array.isArray(staff.permissions) ? staff.permissions : row.permissions,
          active: true,
          lockedUntil: undefined,
          updatedAt: Date.now(),
        });
        await storeLocalPinHash(row.id, pin);
        try { window.localStorage.removeItem('st-pos:pin-fails:' + staffId); } catch { /* ignore */ }
        await recordStaffLogin(staffId);
        triggerSync();
        return { ok: true };
      }
      if (res.status === 423) {
        const lockedUntil = parseLockedUntil((res.data as Record<string, unknown> | null)?.locked_until)
          || Date.now() + 5 * 60 * 1000;
        await setStaffLock(staffId, lockedUntil);
        return { ok: false, lockedUntil };
      }
      if (res.status === 401) {
        const counted = await countPinFailure(staffId);
        return { ok: false, lockedUntil: counted.lockedUntil, failures: counted.failures };
      }
      // Other statuses (server error): fall through to local verify.
    } catch {
      // Network failure: fall through to local verify.
    }
  }
  const now = Date.now();
  if (row.lockedUntil && row.lockedUntil > now) return { ok: false, lockedUntil: row.lockedUntil };
  const ok = await verifyPin(pin, row.pinSalt, row.pinHash);
  if (ok) {
    try { window.localStorage.removeItem('st-pos:pin-fails:' + staffId); } catch { /* ignore */ }
    await recordStaffLogin(staffId);
    return { ok: true };
  }
  const counted = await countPinFailure(staffId);
  return { ok: false, lockedUntil: counted.lockedUntil, failures: counted.failures };
}

// ── Backup import (admin-only in the UI; server re-checks) ──────
// Validates the export manifest ({version, tables, counts?}),
// replaces local sync tables, enqueues fresh-updatedAt upserts for
// every backup row and delete tombstones for everything present
// locally or on the server but absent from the backup. users /
// authSessions / syncQueue / syncLogs are never imported.
export function validateBackup(data: unknown): {
  ok: boolean; error?: string; counts?: Record<string, number>; total?: number;
} {
  if (typeof data !== 'object' || data === null) return { ok: false, error: 'Backup ဖိုင် ပုံစံ မမှန်ပါ။' };
  const d = data as Record<string, unknown>;
  if (typeof d.version !== 'string' || !d.version) return { ok: false, error: 'Backup version မတွေ့ပါ။' };
  if (typeof d.tables !== 'object' || d.tables === null) return { ok: false, error: 'Backup tables မတွေ့ပါ။' };
  const tables = d.tables as Record<string, unknown>;
  const counts: Record<string, number> = {};
  let total = 0;
  for (const name of Object.keys(tables)) {
    const rows = tables[name];
    if (!Array.isArray(rows)) return { ok: false, error: 'Backup table "' + name + '" ပုံစံ မမှန်ပါ။' };
    for (const r of rows) {
      if (typeof r !== 'object' || r === null || Array.isArray(r)) {
        return { ok: false, error: 'Backup table "' + name + '" တွင် မှတ်တမ်း ပုံစံ မမှန်ပါ။' };
      }
    }
    const uids = new Set<string>();
    for (const r of rows as Array<Record<string, unknown>>) {
      if (typeof r.uid === 'string' && r.uid) {
        if (uids.has(r.uid)) return { ok: false, error: 'Backup table "' + name + '" တွင် uid ထပ်နေသည်။' };
        uids.add(r.uid);
      }
    }
    counts[name] = rows.length;
    total += rows.length;
  }
  if (typeof d.counts === 'object' && d.counts !== null) {
    const declared = d.counts as Record<string, unknown>;
    for (const name of Object.keys(declared)) {
      if (declared[name] !== (counts[name] || 0)) {
        return { ok: false, error: 'Backup counts မကိုက်ညီပါ (' + name + ')။' };
      }
    }
  }
  return { ok: true, counts, total };
}

export async function importBackup(data: unknown): Promise<{
  ok: boolean; error?: string; imported?: number; tombstoned?: number; pending?: number;
}> {
  const valid = validateBackup(data);
  if (!valid.ok) return { ok: false, error: valid.error };
  const tables = (data as { tables: Record<string, Array<Record<string, unknown>>> }).tables;
  const now = Date.now();
  const prepared = new Map<string, Array<Record<string, unknown>>>();
  const backupUids = new Map<string, Set<string>>();
  let imported = 0;
  for (const table of SYNC_TABLES) {
    const rows = (tables[table] || []).map(r => ({
      ...r,
      uid: typeof r.uid === 'string' && r.uid ? r.uid : newSyncUid(),
      updatedAt: now,
    }));
    prepared.set(table, rows);
    backupUids.set(table, new Set(rows.map(r => String(r.uid))));
    imported += rows.length;
  }
  const settingsRows = tables.settings || [];
  const existingSettings = await db.settings.toCollection().first();
  const preparedSettings = settingsRows.length > 0 ? {
    ...settingsRows[0],
    id: existingSettings?.id,
    uid: 'settings',
    cloudShopId: currentShopUid || existingSettings?.cloudShopId || '',
    updatedAt: now,
  } : null;

  // Existing uids: local rows + (with a staff session) the full
  // server list. Absent-from-backup uids get tombstones.
  const tombstones = new Map<string, Set<string>>();
  const addTombstoneCandidates = (table: string, uids: Iterable<string>) => {
    const keep = backupUids.get(table) || new Set<string>();
    const set = tombstones.get(table) || new Set<string>();
    for (const uid of uids) if (uid && !keep.has(uid)) set.add(uid);
    tombstones.set(table, set);
  };
  for (const table of SYNC_TABLES) {
    try {
      const t = (db as unknown as Record<string, { toArray: () => Promise<Array<Record<string, unknown>>> }>)[table];
      const rows = t ? await t.toArray() : [];
      addTombstoneCandidates(table, rows.map(r => (typeof r.uid === 'string' ? r.uid : '')));
    } catch { /* local sweep is best-effort */ }
  }
  const client = getStaffClient();
  if (client && currentShopUid && isSupabaseConfigured() && isOnline()) {
    try {
      const { data: sessionData } = await client.auth.getSession();
      if (sessionData.session) {
        let afterSeq = 0;
        for (;;) {
          const { data: page, error } = await client.rpc('sync_pull', { after_seq: afterSeq, max_rows: 500 });
          if (error || !Array.isArray(page) || page.length === 0) break;
          for (const r of page as PullRow[]) {
            if (typeof r.seq === 'number' && r.seq > afterSeq) afterSeq = r.seq;
            if (!r.deleted_at && SYNC_TABLES.indexOf(r.collection) !== -1) {
              addTombstoneCandidates(r.collection, [r.uid]);
            }
          }
          if (page.length < 500) break;
        }
      }
    } catch { /* server sweep is best-effort; local sweep already ran */ }
  }

  syncHookState.suppressed = true;
  try {
    await db.syncQueue.clear();
    for (const table of SYNC_TABLES) {
      const t = (db as unknown as Record<string, {
        clear: () => Promise<void>;
        bulkAdd: (rows: Array<Record<string, unknown>>) => Promise<unknown>;
      }>)[table];
      if (!t) continue;
      await t.clear();
      const rows = prepared.get(table) || [];
      if (rows.length > 0) await t.bulkAdd(rows);
    }
    if (preparedSettings) {
      await db.settings.clear();
      await db.settings.add(preparedSettings as unknown as AppSettings);
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Backup သွင်း၍ မရပါ။' };
  } finally {
    syncHookState.suppressed = false;
  }

  let tombstoned = 0;
  for (const [table, uids] of Array.from(tombstones.entries())) {
    for (const uid of Array.from(uids)) {
      await db.syncQueue.add({ table, uid, op: 'delete', createdAt: now, attempts: 0 });
      tombstoned += 1;
    }
  }
  for (const table of SYNC_TABLES) {
    for (const row of prepared.get(table) || []) {
      await db.syncQueue.add({ table, uid: String(row.uid), op: 'upsert', createdAt: now + 1, attempts: 0 });
    }
  }
  if (preparedSettings) {
    await db.syncQueue.add({ table: 'settings', uid: 'settings', op: 'upsert', createdAt: now + 1, attempts: 0 });
  }
  await pushOutbox();
  let pending = 0;
  try { pending = await db.syncQueue.count(); } catch { pending = 0; }
  return { ok: true, imported, tombstoned, pending };
}
