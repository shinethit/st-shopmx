'use client';

// Auth provider (v2.5, sections 3.1-3.4, 7.1-7.3 as amended by
// DQ-8: sign-in is MANDATORY). Two levels: (1) the shop signs in
// with email + password (Firebase Auth, email/password ONLY — no
// Google anywhere); (2) a staff member is picked and verifies an
// 8-digit PIN against the Dexie staff mirror. The Dexie session row
// keeps ONLY staffId + shopUid + loginAt; username, role and
// permissions are derived LIVE from the mirror row on every render,
// so a permission edit or deactivation takes effect immediately and
// a deleted staff member's live session ends at once. A
// never-signed-in device sees ONLY the shop entry screen: no shop
// data, no old PIN login, no bypass. Offline, a bound device is
// admitted to the staff picker from the cached shop identity and the
// PIN check against the mirror; shop screens open only after a PIN
// verifies. The provisional owner identity exists ONLY for a
// signed-in shop before the first staff doc exists.
import React, { useState, useEffect, useCallback, createContext, useContext, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type AuthSession, type User, getActiveSession, saveStaffSession, clearStaffSessions, saveSettings, getSettings } from '@/lib/db';
import { isFirebaseConfigured } from '@/lib/firebase';

export interface ShopIdentity {
  uid: string;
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

interface CachedIdentity { uid: string; email: string; }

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
  const code = (typeof err === 'object' && err !== null && 'code' in err) ? String((err as { code: unknown }).code) : '';
  if (code === 'auth/invalid-credential' || code === 'auth/user-not-found' || code === 'auth/wrong-password' || code === 'auth/invalid-email') {
    return 'Email သို့မဟုတ် Password မမှန်ပါ။';
  }
  if (code === 'auth/too-many-requests') return 'အကြိမ်များစွာ ကြိုးစားထားသည် — ခဏနေ၍ ပြန်ကြိုးစားပါ။';
  if (code === 'auth/network-request-failed') return 'အင်တာနက် မရှိပါ — ချိတ်ဆက်၍ ပြန်ကြိုးစားပါ။';
  if (code === 'auth/email-already-in-use') return 'ထို Email ဖြင့် အကောင့် ရှိနေပြီးဖြစ်သည်။';
  if (code === 'auth/weak-password') return 'Password အနည်းဆုံး ၈ လုံး ဖြစ်ရမည်။';
  if (err instanceof Error && err.message) return err.message;
  return 'ဝင်ရောက်၍ မရပါ — ပြန်ကြိုးစားပါ။';
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [sessionRow, setSessionRow] = useState<AuthSession | null | undefined>(undefined);
  const [shop, setShop] = useState<ShopIdentity | null>(null);
  const [shopState, setShopState] = useState<ShopState>('loading');
  const [shopDocState, setShopDocState] = useState<'unknown' | 'exists' | 'missing'>('unknown');
  const [switchNeeded, setSwitchNeeded] = useState<{ fromUid: string; toUid: string } | null>(null);
  const [pendingUser, setPendingUser] = useState<{ uid: string; email: string | null; emailVerified: boolean } | null>(null);
  const [uploadStateValue, setUploadStateValue] = useState<UploadState>('unknown');
  const [staffPulled, setStaffPulled] = useState(false);
  const [staffSnapshotReceived, setStaffSnapshotReceived] = useState(false);
  const [switchEmails, setSwitchEmails] = useState<{ fromEmail: string; toEmail: string } | null>(null);
  const [showBinding, setShowBinding] = useState(false);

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

  const handleSignedIn = useCallback(async (user: { uid: string; email: string | null; emailVerified: boolean }) => {
    const uid = user.uid;
    const email = user.email || '';
    let boundUid = '';
    try {
      const s = await db.settings.toCollection().first();
      boundUid = s?.cloudShopId || '';
    } catch { /* ignore */ }
    const identity: ShopIdentity = { uid, email, emailVerified: user.emailVerified, shopName: email.split('@')[0] || '' };
    setShop(identity);
    setShopState('signed-in');
    if (boundUid && boundUid !== uid) {
      setPendingUser({ uid, email: user.email, emailVerified: user.emailVerified });
      setSwitchNeeded({ fromUid: boundUid, toUid: uid });
      // D4: the switch screen shows emails, never raw UIDs. The cached
      // identity still holds the OLD shop here (it is overwritten
      // below, after this branch), so it is the bound shop's email.
      const cachedForSwitch = readCachedIdentity();
      setSwitchEmails({ fromEmail: cachedForSwitch?.email || '', toEmail: email });
      setShopDocState('unknown');
      return;
    }
    setPendingUser(null);
    setSwitchNeeded(null);
    setSwitchEmails(null);
    writeCachedIdentity({ uid, email });
    try { await saveSettings({ cloudShopId: uid }); } catch { /* binding marker is best-effort; the gate re-checks */ }
    try {
      const syncMod = await import('@/lib/sync');
      await syncMod.startSync(uid);
      await syncMod.waitForInitialPull(20000);
      setStaffSnapshotReceived(syncMod.isStaffSnapshotReceived());
    } catch { /* sync starts again on next trigger */ }
    setStaffPulled(true);
    if (boundUid === uid) {
      setShopDocState('exists');
    } else {
      try {
        const syncMod = await import('@/lib/sync');
        const probe = await syncMod.probeShopHasData(uid);
        setShopDocState(probe.hasShopDoc ? 'exists' : 'missing');
        if (!probe.hasStaff) writeFreshShop(uid, true);
      } catch {
        setShopDocState('unknown');
      }
    }
    setUploadStateValue(readUploadState(uid));
    try {
      const cm = await import('@/lib/cloudinary');
      void cm.startPhotoMigrationIfNeeded(uid);
    } catch { /* migration retries from Settings */ }
  }, []);

  const resolveInitialShop = useCallback(async () => {
    if (!isFirebaseConfigured()) {
      setShopState('signed-out');
      return;
    }
    try {
      const fb = await import('@/lib/firebase');
      const auth = await fb.getFirebaseAuth();
      const authMod = await import('firebase/auth');
      try {
        await Promise.race([
          ((authMod as unknown as { authStateReady?: (auth: unknown) => Promise<unknown> }).authStateReady?.(auth) ?? Promise.resolve()),
          new Promise(resolve => setTimeout(resolve, 8000)),
        ]);
      } catch { /* timeout: fall through to the cached-identity check */ }
      const user = auth.currentUser;
      if (user) {
        await handleSignedIn({ uid: user.uid, email: user.email, emailVerified: user.emailVerified });
        return;
      }
      const cached = readCachedIdentity();
      if (cached && (await isBoundUid(cached.uid))) {
        setShop({ uid: cached.uid, email: cached.email, emailVerified: false, shopName: cached.email.split('@')[0] || '' });
        setShopState('cached-offline');
        setShopDocState('exists');
        // B1: start sync on the cached-offline path too, with the
        // mirror-authoritative flag (B2) — without this, currentShopUid
        // stays null, the outbox never drains, staff operations refuse,
        // and no online/offline listeners are installed. The call
        // no-ops offline and drains on reconnect.
        try {
          const syncMod = await import('@/lib/sync');
          await syncMod.startSync(cached.uid, { localMirrorAuthoritative: true });
          setStaffSnapshotReceived(syncMod.isStaffSnapshotReceived());
        } catch { /* sync starts again on next trigger */ }
        setStaffPulled(true);
        setUploadStateValue(readUploadState(cached.uid));
        return;
      }
      setShopState('signed-out');
    } catch {
      const cached = readCachedIdentity();
      if (cached) {
        const bound = await isBoundUid(cached.uid).catch(() => false);
        if (bound) {
          setShop({ uid: cached.uid, email: cached.email, emailVerified: false, shopName: cached.email.split('@')[0] || '' });
          setShopState('cached-offline');
          setShopDocState('exists');
          // B1: start sync on the cached-offline path too (same reason
          // as the branch above: currentShopUid, outbox, listeners).
          try {
            const syncMod = await import('@/lib/sync');
            await syncMod.startSync(cached.uid, { localMirrorAuthoritative: true });
            setStaffSnapshotReceived(syncMod.isStaffSnapshotReceived());
          } catch { /* sync starts again on next trigger */ }
          setStaffPulled(true);
          setUploadStateValue(readUploadState(cached.uid));
          return;
        }
      }
      setShopState('signed-out');
    }
  }, [handleSignedIn]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    void (async () => {
      await resolveInitialShop();
      if (cancelled) return;
      if (!isFirebaseConfigured()) return;
      try {
        const fb = await import('@/lib/firebase');
        const auth = await fb.getFirebaseAuth();
        const authMod = await import('firebase/auth');
        unsubscribe = authMod.onAuthStateChanged(auth, (u) => {
          void (async () => {
            if (cancelled) return;
            if (u) {
              await handleSignedIn({ uid: u.uid, email: u.email, emailVerified: u.emailVerified });
            } else if (typeof navigator !== 'undefined' && navigator.onLine) {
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
      } catch { /* listener is best-effort */ }
    })();
    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [resolveInitialShop, handleSignedIn]);

  const signInShop = useCallback(async (email: string, password: string) => {
    try {
      if (!isFirebaseConfigured()) return { ok: false, error: 'Firebase is not configured on this device yet.' };
      const fb = await import('@/lib/firebase');
      const auth = await fb.getFirebaseAuth();
      const authMod = await import('firebase/auth');
      const cred = await authMod.signInWithEmailAndPassword(auth, email.trim(), password);
      await handleSignedIn({ uid: cred.user.uid, email: cred.user.email, emailVerified: cred.user.emailVerified });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: friendlyAuthError(err) };
    }
  }, [handleSignedIn]);

  const signUpShop = useCallback(async (email: string, password: string, shopName: string) => {
    try {
      if (!isFirebaseConfigured()) return { ok: false, error: 'Firebase is not configured on this device yet.' };
      // B7: shop name is required — no signup attempt without it.
      if (!shopName.trim()) return { ok: false, error: 'ဆိုင်အမည် ဖြည့်ပါ' };
      const fb = await import('@/lib/firebase');
      const auth = await fb.getFirebaseAuth();
      const authMod = await import('firebase/auth');
      const cred = await authMod.createUserWithEmailAndPassword(auth, email.trim(), password);
      try { await authMod.sendEmailVerification(cred.user); } catch { /* reminder is dismissible; verification is not required */ }
      try {
        const syncMod = await import('@/lib/sync');
        await syncMod.ensureShopDoc(cred.user.uid, shopName.trim() || email.trim(), email.trim());
      } catch { /* shop doc is created again on first sync */ }
      await handleSignedIn({ uid: cred.user.uid, email: cred.user.email, emailVerified: cred.user.emailVerified });
      try {
        const local = await getSettings();
        if (local.shopName === 'My Shop') await saveSettings({ shopName: shopName.trim() });
      } catch { /* best-effort: the sidebar falls back to the email/shop name */ }
      writeFreshShop(cred.user.uid, true);
      writeUploadState(cred.user.uid, 'pending');
      setUploadStateValue('pending');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: friendlyAuthError(err) };
    }
  }, [handleSignedIn]);

  const sendResetEmail = useCallback(async (email: string) => {
    try {
      if (!isFirebaseConfigured()) return { ok: false, error: 'Firebase is not configured on this device yet.' };
      const fb = await import('@/lib/firebase');
      const auth = await fb.getFirebaseAuth();
      const authMod = await import('firebase/auth');
      await authMod.sendPasswordResetEmail(auth, email.trim());
      return { ok: true };
    } catch (err) {
      return { ok: false, error: friendlyAuthError(err) };
    }
  }, []);

  const sendVerificationEmail = useCallback(async () => {
    try {
      const fb = await import('@/lib/firebase');
      const auth = await fb.getFirebaseAuth();
      const authMod = await import('firebase/auth');
      const user = auth.currentUser;
      if (!user) return { ok: false, error: 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ' };
      await authMod.sendEmailVerification(user);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: friendlyAuthError(err) };
    }
  }, []);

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

  const switchStaff = useCallback(async () => {
    await clearStaffSessions();
    setSessionRow(null);
  }, []);

  const logout = useCallback(async () => {
    await clearStaffSessions();
    setSessionRow(null);
  }, []);

  const signOutShop = useCallback(async () => {
    await clearStaffSessions();
    setSessionRow(null);
    try {
      const syncMod = await import('@/lib/sync');
      syncMod.stopSync();
    } catch { /* ignore */ }
    try {
      const fb = await import('@/lib/firebase');
      const auth = await fb.getFirebaseAuth();
      const authMod = await import('firebase/auth');
      await authMod.signOut(auth);
    } catch { /* local state below still clears */ }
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
    // message, instead of refusing before any attempt is made.
    if (!shop || (shopState !== 'signed-in' && shopState !== 'cached-offline')) return { ok: false, error: 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ' };
    try {
      const syncMod = await import('@/lib/sync');
      await syncMod.ensureShopDoc(shop.uid, shop.shopName || shop.email, shop.email);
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
    clearCachedIdentity();
    setSessionRow(null);
    setSwitchNeeded(null);
    setSwitchEmails(null);
    setStaffSnapshotReceived(false);
    setPendingUser(null);
    setStaffPulled(false);
    await handleSignedIn({ uid: pending.uid, email: pending.email, emailVerified: pending.emailVerified });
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
