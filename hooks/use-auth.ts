'use client';

// Auth provider (phase 2 Supabase adapter; flow from v2.5 sections
// 3.1-3.4, 7.1-7.3 as amended by DQ-8: sign-in is MANDATORY). Two
// levels: (1) the shop owner signs in with email + password
// (Supabase Auth, email/password ONLY — no Google anywhere) and the
// device binds to the owner's shop_id; (2) a staff member is picked
// and verifies an 8-digit PIN — online against the staff-login Edge
// Function (which mints the staff session sync runs under), offline
// against the device-local PIN hash in the Dexie mirror. The Dexie
// session row keeps ONLY staffId + shopUid (shop_id) + loginAt;
// username, role and permissions are derived LIVE from the mirror
// row on every render, so a permission edit or deactivation takes
// effect immediately and a deleted staff member's live session ends
// at once. A never-signed-in device sees ONLY the shop entry
// screen. Offline, a bound device is admitted to the staff picker
// from the cached shop identity and the PIN check against the
// mirror; shop screens open only after a PIN verifies. The
// provisional owner identity exists ONLY for a signed-in shop
// before the first staff profile exists.
import React, { useState, useEffect, useCallback, useRef, createContext, useContext, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type AuthSession, type User, getActiveSession, saveStaffSession, clearStaffSessions, saveSettings, getSettings } from '@/lib/db';
import { getOwnerClient, getStaffClient, isSupabaseConfigured } from '@/lib/supabase';

export interface ShopIdentity {
  uid: string; // shop_id (uuid), not the owner auth user id
  email: string;
  emailVerified: boolean;
  shopName: string;
}

export interface StaffIdentity {
  staffId: string;
  userId: number;
  username: string;
  role: 'admin' | 'cashier' | 'manager';
  permissions: string[];
  loginAt: number;
  shopUid: string;
  provisional: boolean;
}

export type ShopState = 'loading' | 'signed-in' | 'cached-offline' | 'signed-out';
export type UploadState = 'unknown' | 'pending' | 'done' | 'later';

export interface AuthContextValue {
  session: StaffIdentity | null | undefined;
  isLoading: boolean;
  shop: ShopIdentity | null;
  shopState: ShopState;
  shopDocState: 'unknown' | 'exists' | 'missing';
  switchNeeded: { fromUid: string; toUid: string } | null;
  uploadState: UploadState;
  staffPulled: boolean;
  staffSnapshotReceived: boolean;
  switchEmails: { fromEmail: string; toEmail: string } | null;
  showBinding: boolean;
  setShowBinding: (v: boolean) => void;
  staffList: User[];
  signInShop: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  signUpShop: (email: string, password: string, shopName: string) => Promise<{ ok: boolean; error?: string }>;
  sendResetEmail: (email: string) => Promise<{ ok: boolean; error?: string }>;
  sendVerificationEmail: () => Promise<{ ok: boolean; error?: string }>;
  selectStaff: (staffId: string, pin: string) => Promise<{ ok: boolean; lockedUntil?: number; failures?: number; error?: string }>;
  selectProvisional: () => Promise<void>;
  switchStaff: () => Promise<void>;
  logout: () => Promise<void>;
  signOutShop: () => Promise<void>;
  refreshShop: () => Promise<void>;
  setUploadState: (s: UploadState) => void;
  triggerUpload: () => Promise<{ ok: boolean; error?: string }>;
  confirmShopSwitch: () => Promise<void>;
  cancelShopSwitch: () => Promise<void>;
}

const ALL_PERMISSIONS = ['pos', 'view_reports', 'edit_inventory', 'manage_users', 'view_costs', 'apply_discount', 'delete_sales', 'manage_credits', 'manage_expenses'];
const CACHED_IDENTITY_KEY = 'st-pos:shop-identity';
const FRESH_SHOP_PREFIX = 'st-pos:fresh-shop:';
const UPLOAD_STATE_PREFIX = 'st-pos:upload-state:';
const NOT_CONFIGURED = 'Cloud ဆက်တင် မပြီးသေးပါ — env vars များ ထည့်ပြီးမှ ပြန်စမ်းပါ။';

interface CachedIdentity { uid: string; email: string; }
interface OwnerUser { id: string; email: string | null; emailVerified: boolean; }

function readCachedIdentity(): CachedIdentity | null {
  try {
    const raw = window.localStorage.getItem(CACHED_IDENTITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedIdentity;
    if (parsed && typeof parsed.uid === 'string' && parsed.uid) return parsed;
    return null;
  } catch {
    return null;
  }
}

function writeCachedIdentity(identity: CachedIdentity): void {
  try { window.localStorage.setItem(CACHED_IDENTITY_KEY, JSON.stringify(identity)); } catch { /* ignore */ }
}

function clearCachedIdentity(): void {
  try { window.localStorage.removeItem(CACHED_IDENTITY_KEY); } catch { /* ignore */ }
}

function readUploadState(uid: string): UploadState {
  try {
    const v = window.localStorage.getItem(UPLOAD_STATE_PREFIX + uid);
    if (v === 'pending' || v === 'done' || v === 'later') return v;
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

function writeUploadState(uid: string, state: UploadState): void {
  try { window.localStorage.setItem(UPLOAD_STATE_PREFIX + uid, state); } catch { /* ignore */ }
}

function writeFreshShop(uid: string, fresh: boolean): void {
  try {
    if (fresh) window.localStorage.setItem(FRESH_SHOP_PREFIX + uid, '1');
    else window.localStorage.removeItem(FRESH_SHOP_PREFIX + uid);
  } catch { /* ignore */ }
}

async function isBoundUid(uid: string): Promise<boolean> {
  try {
    const s = await db.settings.toCollection().first();
    return s?.cloudShopId === uid;
  } catch {
    return false;
  }
}

function friendlyAuthError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err || '');
  const m = message.toLowerCase();
  if (m.indexOf('invalid login credentials') !== -1 || m.indexOf('invalid email') !== -1) {
    return 'Email သို့မဟုတ် Password မမှန်ပါ။';
  }
  if (m.indexOf('email not confirmed') !== -1) return 'Email အတည်ပြုခြင်း မပြီးသေးပါ — Email ထဲက လင့်ခ်ကို နှိပ်ပါ။';
  if (m.indexOf('already registered') !== -1 || m.indexOf('already been registered') !== -1) {
    return 'ထို Email ဖြင့် အကောင့် ရှိနေပြီးဖြစ်သည်။';
  }
  if (m.indexOf('password should be at least') !== -1 || m.indexOf('weak password') !== -1) {
    return 'Password အနည်းဆုံး ၈ လုံး ဖြစ်ရမည်။';
  }
  if (m.indexOf('rate limit') !== -1 || m.indexOf('too many') !== -1) {
    return 'အကြိမ်များစွာ ကြိုးစားထားသည် — ခဏနေ၍ ပြန်ကြိုးစားပါ။';
  }
  if (m.indexOf('fetch') !== -1 || m.indexOf('network') !== -1) {
    return 'အင်တာနက် မရှိပါ — ချိတ်ဆက်၍ ပြန်ကြိုးစားပါ။';
  }
  if (message) return message;
  return 'ဝင်ရောက်၍ မရပါ — ပြန်ကြိုးစားပါ။';
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [sessionRow, setSessionRow] = useState<AuthSession | null | undefined>(undefined);
  const [shop, setShop] = useState<ShopIdentity | null>(null);
  const [shopState, setShopState] = useState<ShopState>('loading');
  const [shopDocState, setShopDocState] = useState<'unknown' | 'exists' | 'missing'>('unknown');
  const [switchNeeded, setSwitchNeeded] = useState<{ fromUid: string; toUid: string } | null>(null);
  const [pendingUser, setPendingUser] = useState<OwnerUser | null>(null);
  const [uploadStateValue, setUploadStateValue] = useState<UploadState>('unknown');
  const [staffPulled, setStaffPulled] = useState(false);
  const [staffSnapshotReceived, setStaffSnapshotReceived] = useState(false);
  const [switchEmails, setSwitchEmails] = useState<{ fromEmail: string; toEmail: string } | null>(null);
  const [showBinding, setShowBinding] = useState(false);
  // Owner id already fully handled (sign-in call + auth listener both
  // fire); reset on sign-out / shop switch so the next sign-in runs.
  const handledOwnerRef = useRef<string | null>(null);
  // Shop name from an in-flight sign-up, so the auth listener racing
  // ahead of signUpShop still creates the shop with the right name.
  const pendingShopNameRef = useRef<string | null>(null);

  const settingsRow = useLiveQuery(() => db.settings.toCollection().first());
  const staffListLive = useLiveQuery(() => db.users.toArray());
  const staffList = staffListLive ?? [];
  const mirrorRow = useLiveQuery(
    async () => {
      if (!sessionRow || sessionRow.staffId === '__owner__') return undefined;
      return db.users.where('staffId').equals(sessionRow.staffId).first()
        .then(found => found ?? db.users.toArray().then(all => all.find(u => u.staffId === sessionRow.staffId || u.uid === sessionRow.staffId)))
        .catch(() => undefined);
    },
    [sessionRow ? sessionRow.staffId : null]
  );

  useEffect(() => {
    getActiveSession().then(s => setSessionRow(s ?? null)).catch(() => setSessionRow(null));
  }, []);

  // B2: keep the gate's staff-snapshot flag reactive. The subscription
  // reads the current flag on subscribe, so a flag already set by the
  // cached-offline startSync is picked up even if it flipped first.
  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let cancelled = false;
    void (async () => {
      try {
        const syncMod = await import('@/lib/sync');
        if (cancelled) return;
        setStaffSnapshotReceived(syncMod.isStaffSnapshotReceived());
        unsubscribe = syncMod.subscribeStaffSnapshot(() => setStaffSnapshotReceived(true));
      } catch { /* the gate falls back to staffPulled behaviour */ }
    })();
    return () => { cancelled = true; if (unsubscribe) unsubscribe(); };
  }, []);

  const enterCachedOffline = useCallback(async (cached: CachedIdentity) => {
    setShop({ uid: cached.uid, email: cached.email, emailVerified: false, shopName: cached.email.split('@')[0] || '' });
    setShopState('cached-offline');
    setShopDocState('exists');
    // B1: start sync on the cached-offline path too, with the
    // mirror-authoritative flag (B2) — without this, currentShopUid
    // stays null, the outbox never drains, staff operations refuse,
    // and no poll/online listeners are installed. The cycle no-ops
    // offline and drains on reconnect (after staff PIN login mints
    // the staff session).
    try {
      const syncMod = await import('@/lib/sync');
      await syncMod.startSync(cached.uid, { localMirrorAuthoritative: true });
      setStaffSnapshotReceived(syncMod.isStaffSnapshotReceived());
    } catch { /* sync starts again on next trigger */ }
    setStaffPulled(true);
    setUploadStateValue(readUploadState(cached.uid));
  }, []);

  // Resolves (or creates) the owner's shop and binds the device to
  // its shop_id. Returns the shop_id, or null when resolution failed
  // (offline with no usable cache, or a shop switch is pending).
  const handleSignedIn = useCallback(async (user: OwnerUser, opts?: { shopName?: string }): Promise<string | null> => {
    if (handledOwnerRef.current === user.id) return null;
    const email = user.email || '';
    let boundUid = '';
    try {
      const s = await db.settings.toCollection().first();
      boundUid = s?.cloudShopId || '';
    } catch { /* ignore */ }
    let resolved: { id: string; name: string } | null = null;
    try {
      const syncMod = await import('@/lib/sync');
      const hint = opts?.shopName || pendingShopNameRef.current || email.split('@')[0] || 'My Shop';
      resolved = await syncMod.ensureShopDoc(hint);
    } catch { resolved = null; }
    pendingShopNameRef.current = null;
    if (!resolved) {
      // Shop lookup needs the network. A bound device with a cached
      // identity for this owner keeps working offline; anything else
      // goes back to the entry screen.
      const cached = readCachedIdentity();
      if (cached && cached.email === email && (await isBoundUid(cached.uid))) {
        await enterCachedOffline(cached);
      } else {
        setShopState('signed-out');
      }
      return null;
    }
    const shopId = resolved.id;
    handledOwnerRef.current = user.id;
    const identity: ShopIdentity = { uid: shopId, email, emailVerified: user.emailVerified, shopName: resolved.name };
    setShop(identity);
    setShopState('signed-in');
    if (boundUid && boundUid !== shopId) {
      setPendingUser(user);
      setSwitchNeeded({ fromUid: boundUid, toUid: shopId });
      // D4: the switch screen shows emails, never raw UIDs. The cached
      // identity still holds the OLD shop here (it is overwritten
      // below, after this branch), so it is the bound shop's email.
      const cachedForSwitch = readCachedIdentity();
      setSwitchEmails({ fromEmail: cachedForSwitch?.email || '', toEmail: email });
      setShopDocState('unknown');
      return null;
    }
    setPendingUser(null);
    setSwitchNeeded(null);
    setSwitchEmails(null);
    writeCachedIdentity({ uid: shopId, email });
    try { await saveSettings({ cloudShopId: shopId }); } catch { /* binding marker is best-effort; the gate re-checks */ }
    try {
      const syncMod = await import('@/lib/sync');
      await syncMod.startSync(shopId);
      await syncMod.waitForInitialPull(20000);
      setStaffSnapshotReceived(syncMod.isStaffSnapshotReceived());
    } catch { /* sync starts again on next trigger */ }
    setStaffPulled(true);
    if (boundUid === shopId) {
      setShopDocState('exists');
    } else {
      try {
        const syncMod = await import('@/lib/sync');
        const probe = await syncMod.probeShopHasData(shopId);
        setShopDocState(probe.hasShopDoc ? 'exists' : 'missing');
        if (!probe.hasStaff) writeFreshShop(shopId, true);
      } catch {
        setShopDocState('unknown');
      }
    }
    setUploadStateValue(readUploadState(shopId));
    try {
      const cm = await import('@/lib/cloudinary');
      void cm.startPhotoMigrationIfNeeded(shopId);
    } catch { /* migration retries from Settings */ }
    return shopId;
  }, [enterCachedOffline]);

  const resolveInitialShop = useCallback(async () => {
    if (!isSupabaseConfigured()) {
      setShopState('signed-out');
      return;
    }
    try {
      const client = getOwnerClient();
      const { data } = client ? await client.auth.getSession() : { data: { session: null } };
      const user = data.session?.user;
      if (user) {
        await handleSignedIn({
          id: user.id,
          email: user.email ?? null,
          emailVerified: Boolean(user.email_confirmed_at),
        });
        return;
      }
      const cached = readCachedIdentity();
      if (cached && (await isBoundUid(cached.uid))) {
        await enterCachedOffline(cached);
        return;
      }
      setShopState('signed-out');
    } catch {
      const cached = readCachedIdentity();
      if (cached && (await isBoundUid(cached.uid).catch(() => false))) {
        await enterCachedOffline(cached);
        return;
      }
      setShopState('signed-out');
    }
  }, [handleSignedIn, enterCachedOffline]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    void (async () => {
      await resolveInitialShop();
      if (cancelled || !isSupabaseConfigured()) return;
      const client = getOwnerClient();
      if (!client) return;
      const { data } = client.auth.onAuthStateChange((event, session) => {
        void (async () => {
          if (cancelled) return;
          if ((event === 'SIGNED_IN' || event === 'PASSWORD_RECOVERY') && session?.user) {
            // TODO: PASSWORD_RECOVERY lands signed-in; a set-new-
            // password screen does not exist yet.
            await handleSignedIn({
              id: session.user.id,
              email: session.user.email ?? null,
              emailVerified: Boolean(session.user.email_confirmed_at),
            });
          } else if (event === 'SIGNED_OUT' && typeof navigator !== 'undefined' && navigator.onLine) {
            handledOwnerRef.current = null;
            await clearStaffSessions();
            clearCachedIdentity();
            setShop(null);
            setShopState('signed-out');
            setSessionRow(null);
            setShopDocState('unknown');
            setSwitchNeeded(null);
            setSwitchEmails(null);
          }
        })();
      });
      unsubscribe = () => data.subscription.unsubscribe();
    })();
    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [resolveInitialShop, handleSignedIn]);

  const signInShop = useCallback(async (email: string, password: string) => {
    try {
      if (!isSupabaseConfigured()) return { ok: false, error: NOT_CONFIGURED };
      const client = getOwnerClient();
      if (!client) return { ok: false, error: NOT_CONFIGURED };
      const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
      if (error || !data.user) return { ok: false, error: friendlyAuthError(error) };
      await handleSignedIn({
        id: data.user.id,
        email: data.user.email ?? null,
        emailVerified: Boolean(data.user.email_confirmed_at),
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: friendlyAuthError(err) };
    }
  }, [handleSignedIn]);

  const signUpShop = useCallback(async (email: string, password: string, shopName: string) => {
    try {
      if (!isSupabaseConfigured()) return { ok: false, error: NOT_CONFIGURED };
      // B7: shop name is required — no signup attempt without it.
      if (!shopName.trim()) return { ok: false, error: 'ဆိုင်အမည် ဖြည့်ပါ' };
      const client = getOwnerClient();
      if (!client) return { ok: false, error: NOT_CONFIGURED };
      pendingShopNameRef.current = shopName.trim();
      const { data, error } = await client.auth.signUp({ email: email.trim(), password });
      if (error) {
        pendingShopNameRef.current = null;
        return { ok: false, error: friendlyAuthError(error) };
      }
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        pendingShopNameRef.current = null;
        return { ok: false, error: 'ထို Email ဖြင့် အကောင့် ရှိနေပြီးဖြစ်သည်။' };
      }
      if (!data.session || !data.user) {
        // Server autoconfirm is expected on; without a session the
        // owner must confirm by email before the shop can be created.
        pendingShopNameRef.current = null;
        return { ok: false, error: 'Email အတည်ပြုရန် လိုအပ်သည် — Email ထဲက လင့်ခ်ကို နှိပ်ပြီးမှ ဝင်ပါ။' };
      }
      const shopId = await handleSignedIn({
        id: data.user.id,
        email: data.user.email ?? null,
        emailVerified: Boolean(data.user.email_confirmed_at),
      }, { shopName: shopName.trim() });
      try {
        const local = await getSettings();
        if (local.shopName === 'My Shop') await saveSettings({ shopName: shopName.trim() });
      } catch { /* best-effort: the sidebar falls back to the email/shop name */ }
      if (shopId) {
        writeFreshShop(shopId, true);
        writeUploadState(shopId, 'pending');
        setUploadStateValue('pending');
      }
      return { ok: true };
    } catch (err) {
      pendingShopNameRef.current = null;
      return { ok: false, error: friendlyAuthError(err) };
    }
  }, [handleSignedIn]);

  const sendResetEmail = useCallback(async (email: string) => {
    try {
      if (!isSupabaseConfigured()) return { ok: false, error: NOT_CONFIGURED };
      const client = getOwnerClient();
      if (!client) return { ok: false, error: NOT_CONFIGURED };
      const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
      });
      if (error) return { ok: false, error: friendlyAuthError(error) };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: friendlyAuthError(err) };
    }
  }, []);

  const sendVerificationEmail = useCallback(async () => {
    try {
      const client = getOwnerClient();
      if (!client) return { ok: false, error: NOT_CONFIGURED };
      const { data } = await client.auth.getUser();
      const email = data.user?.email || shop?.email;
      if (!email) return { ok: false, error: 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ' };
      const { error } = await client.auth.resend({ type: 'signup', email });
      if (error) return { ok: false, error: friendlyAuthError(error) };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: friendlyAuthError(err) };
    }
  }, [shop]);

  const selectStaff = useCallback(async (staffId: string, pin: string) => {
    if (!shop) return { ok: false, error: 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ' };
    try {
      const syncMod = await import('@/lib/sync');
      const res = await syncMod.verifyStaffPin(staffId, pin);
      if (!res.ok) {
        if (res.lockedUntil) return { ok: false, lockedUntil: res.lockedUntil, failures: res.failures };
        return { ok: false, failures: res.failures, error: 'PIN မမှန်ပါ' };
      }
      const row = await saveStaffSession(staffId, shop.uid);
      setSessionRow(row);
      return { ok: true };
    } catch {
      return { ok: false, error: 'PIN စစ်ဆေး၍ မရပါ — ပြန်ကြိုးစားပါ။' };
    }
  }, [shop]);

  const selectProvisional = useCallback(async () => {
    if (!shop) return;
    // B2: the provisional owner identity is unreachable while a staff
    // download may still be pending — it exists only when the staff
    // list is known empty (snapshot received, or the bound offline
    // mirror is authoritative).
    if (staffList.length > 0) return;
    if (shopState !== 'cached-offline' && !staffSnapshotReceived) return;
    const row = await saveStaffSession('__owner__', shop.uid);
    setSessionRow(row);
  }, [shop, staffList, shopState, staffSnapshotReceived]);

  const endStaffSession = useCallback(async () => {
    await clearStaffSessions();
    setSessionRow(null);
    // The staff sync session ends with the staff session; queued
    // writes wait for the next staff login instead of pushing under
    // the previous member's identity.
    try { await getStaffClient()?.auth.signOut(); } catch { /* local state already cleared */ }
  }, []);

  const switchStaff = useCallback(async () => {
    await endStaffSession();
  }, [endStaffSession]);

  const logout = useCallback(async () => {
    await endStaffSession();
  }, [endStaffSession]);

  const signOutShop = useCallback(async () => {
    await clearStaffSessions();
    setSessionRow(null);
    try {
      const syncMod = await import('@/lib/sync');
      syncMod.stopSync();
    } catch { /* ignore */ }
    try { await getStaffClient()?.auth.signOut(); } catch { /* local state below still clears */ }
    try { await getOwnerClient()?.auth.signOut(); } catch { /* local state below still clears */ }
    handledOwnerRef.current = null;
    clearCachedIdentity();
    setShop(null);
    setShopState('signed-out');
    setShopDocState('unknown');
    setSwitchNeeded(null);
    setSwitchEmails(null);
    setStaffSnapshotReceived(false);
    setPendingUser(null);
    setStaffPulled(false);
    setUploadStateValue('unknown');
  }, []);

  const refreshShop = useCallback(async () => {
    await resolveInitialShop();
  }, [resolveInitialShop]);

  const setUploadState = useCallback((s: UploadState) => {
    if (shop) writeUploadState(shop.uid, s);
    setUploadStateValue(s);
  }, [shop]);

  const triggerUpload = useCallback(async () => {
    // B1: allowed in 'cached-offline' as well as 'signed-in'. Offline
    // it fails gracefully through the catch below, with an error
    // message, instead of refusing before any attempt is made. The
    // queued rows push once a staff session exists.
    if (!shop || (shopState !== 'signed-in' && shopState !== 'cached-offline')) return { ok: false, error: 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ' };
    try {
      const syncMod = await import('@/lib/sync');
      await syncMod.ensureShopDoc(shop.shopName || shop.email);
      await syncMod.uploadLocalData(shop.uid);
      writeUploadState(shop.uid, 'done');
      setUploadStateValue('done');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Upload လုပ်၍ မရပါ' };
    }
  }, [shop, shopState]);

  const confirmShopSwitch = useCallback(async () => {
    const pending = pendingUser;
    if (!pending) return;
    try {
      const syncMod = await import('@/lib/sync');
      syncMod.stopSync();
      await syncMod.wipeForShopSwitch();
    } catch { /* wipe is best-effort; the gate re-checks */ }
    try { await getStaffClient()?.auth.signOut(); } catch { /* ignore */ }
    clearCachedIdentity();
    handledOwnerRef.current = null;
    setSessionRow(null);
    setSwitchNeeded(null);
    setSwitchEmails(null);
    setStaffSnapshotReceived(false);
    setPendingUser(null);
    setStaffPulled(false);
    await handleSignedIn(pending);
  }, [pendingUser, handleSignedIn]);

  const cancelShopSwitch = useCallback(async () => {
    await signOutShop();
  }, [signOutShop]);

  let session: StaffIdentity | null | undefined;
  if (sessionRow === undefined) {
    session = undefined;
  } else if (sessionRow === null) {
    session = null;
  } else if (sessionRow.staffId === '__owner__') {
    const name = settingsRow?.shopName || shop?.shopName || (shop?.email ? shop.email.split('@')[0] : '') || 'Shop Owner';
    session = {
      staffId: '__owner__',
      userId: 0,
      username: name,
      role: 'admin',
      permissions: [...ALL_PERMISSIONS],
      loginAt: sessionRow.loginAt,
      shopUid: sessionRow.shopUid,
      provisional: true,
    };
  } else if (mirrorRow && mirrorRow.active) {
    session = {
      staffId: mirrorRow.staffId || sessionRow.staffId,
      userId: typeof mirrorRow.id === 'number' ? mirrorRow.id : 0,
      username: mirrorRow.username,
      role: mirrorRow.role,
      permissions: mirrorRow.permissions || [],
      loginAt: sessionRow.loginAt,
      shopUid: sessionRow.shopUid,
      provisional: false,
    };
  } else {
    session = null;
  }

  const value: AuthContextValue = {
    session,
    isLoading: shopState === 'loading' || sessionRow === undefined,
    shop,
    shopState,
    shopDocState,
    switchNeeded,
    uploadState: uploadStateValue,
    staffPulled,
    staffSnapshotReceived,
    switchEmails,
    showBinding,
    setShowBinding,
    staffList,
    signInShop,
    signUpShop,
    sendResetEmail,
    sendVerificationEmail,
    selectStaff,
    selectProvisional,
    switchStaff,
    logout,
    signOutShop,
    refreshShop,
    setUploadState,
    triggerUpload,
    confirmShopSwitch,
    cancelShopSwitch,
  };

  return React.createElement(AuthContext.Provider, { value }, children);
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
