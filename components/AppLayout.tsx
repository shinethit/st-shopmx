'use client';

import React, { useState, useEffect } from 'react';
import { migrateLegacyDatabase } from '@/lib/migrate-db';
import { ensureModulesInitialized } from '@/lib/modules';
import { usePathname } from 'next/navigation';
import { Sidebar } from './Sidebar';
import { useAuth, AuthProvider } from '@/hooks/use-auth';
import { GateFlow } from './ShopGate';
import { SyncPill, UploadBanner } from './SyncPill';
import { useDarkMode } from '@/hooks/use-dark-mode';
import { useKeyboardShortcuts, SHORTCUTS } from '@/hooks/use-keyboard-shortcuts';
import { useLiveQuery } from 'dexie-react-hooks';
import dynamic from 'next/dynamic';
const PWAManifest = dynamic(() => import('@/components/PWAManifest'), { ssr: false });
import { db } from '@/lib/db';
import { Moon, Sun, Keyboard, X } from 'lucide-react';

function ShortcutHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative rounded-2xl p-6 shadow-2xl w-72 z-10"
        style={{ backgroundColor: 'var(--card)', border: '1px solid var(--gold-border)' }}>
        <div className="flex justify-between items-center mb-5">
          <h2 className="font-display italic text-lg" style={{ color: 'var(--gold)' }}>
            Keyboard Shortcuts
          </h2>
          <button onClick={onClose}
            className="p-1.5 rounded-full opacity-40 hover:opacity-70 transition-opacity"
            style={{ color: 'var(--ink)' }}>
            <X size={16} />
          </button>
        </div>
        <div className="deco-line mb-4" />
        <div className="space-y-2">
          {SHORTCUTS.map(s => (
            <div key={s.key} className="flex items-center justify-between">
              <span className="text-xs font-bold" style={{ color: 'var(--ink2)' }}>{s.label}</span>
              <kbd className="kbd">{s.key}</kbd>
            </div>
          ))}
        </div>
        <p className="text-[9px] font-bold mt-4 text-center uppercase tracking-widest"
          style={{ color: 'var(--ink-light)' }}>
          Input box ထဲ ရိုက်နေချိန် မအလုပ်လုပ်ပါ
        </p>
      </div>
    </div>
  );
}

function AppLayoutInner({ children }: { children: React.ReactNode }) {
  const { session, isLoading } = useAuth();
  const settings = useLiveQuery(() => db.settings.toCollection().first());
  const shopName = settings?.shopName || 'My Shop';
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const { isDark, toggle: toggleDark } = useDarkMode();
  const pathname = usePathname();

  // ── Route → Permission map ────────────────────────────────
  const ROUTE_PERMS: Record<string, string> = {
    '/inventory': 'edit_inventory',
    '/vouchers':  'edit_inventory',
    '/assets':    'edit_inventory',
    '/suppliers': 'edit_inventory',
    '/stock-takes': 'edit_inventory',
    '/analysis':  'view_reports',
    '/credits':   'manage_credits',
    '/expenses':  'manage_expenses',
    '/customers': 'pos',
    '/returns':   'pos',
    '/quotations':'pos',
    '/fees':      'manage_credits',
    '/courses':   'pos',
    '/cash':      'view_reports',
    '/settings':  'manage_users',
  };
  // Use role for admin check; load full permissions from DB
  const isAdmin = session?.role === 'admin';
  // Permissions come LIVE from the derived session (section 3.4):
  // the mirror row is the source of truth, never a snapshot.
  const sessionPerms: string[] = session?.permissions ?? [];
  const requiredPerm = ROUTE_PERMS[pathname ?? ''];
  const hasAccess = !requiredPerm || isAdmin || sessionPerms.includes(requiredPerm);

  useKeyboardShortcuts({ toggleDark });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center"
        style={{ backgroundColor: 'var(--sidebar-bg)' }}>
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 rounded-full animate-spin"
            style={{ borderColor: 'var(--gold-dim)', borderTopColor: 'var(--gold)' }} />
          <p className="text-xs font-bold uppercase tracking-widest"
            style={{ color: 'rgba(197,162,74,0.5)' }}>Loading...</p>
        </div>
      </div>
    );
  }

  if (!session) return <GateFlow />;

  if (!hasAccess) {
    return (
      <div className="min-h-screen flex items-center justify-center flex-col gap-4"
        style={{ backgroundColor: 'var(--bg)' }}>
        <div className="text-6xl">🔒</div>
        <div className="font-bold text-lg" style={{ color: 'var(--ink)' }}>ဝင်ခွင့်မရှိပါ</div>
        <div className="text-sm opacity-50" style={{ color: 'var(--ink)' }}>ဤ page ကို ကြည့်ရှုခွင့် မရှိသေးပါ</div>
        <a href="/" className="mt-2 px-4 py-2 rounded-xl font-bold text-sm"
          style={{ background: 'var(--gold)', color: '#1a0a00' }}>Dashboard သို့ ပြန်သွားမည်</a>
      </div>
    );
  }

  return (
    <div className="flex h-screen overflow-hidden" style={{ backgroundColor: 'var(--bg)' }}>
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div className="fixed inset-0 bg-black/60 z-20 lg:hidden backdrop-blur-sm"
          onClick={() => setSidebarOpen(false)} />
      )}

      {/* Sidebar */}
      <div className={`
        fixed lg:relative inset-y-0 left-0 z-30 w-64
        transform transition-transform duration-200 ease-out
        ${sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
      `}>
        <Sidebar onClose={() => setSidebarOpen(false)} />
      </div>

      {/* Main content */}
      <main className="flex-1 overflow-y-auto min-w-0" style={{ backgroundColor: 'var(--bg)' }}>
        {/* Mobile top bar */}
        <UploadBanner />
        <div className="lg:hidden sticky top-0 z-10 px-4 py-3 flex items-center justify-between"
          style={{ backgroundColor: 'var(--bg)', borderBottom: '1px solid var(--line)' }}>
          <div className="flex items-center gap-3">
            <button onClick={() => setSidebarOpen(true)}
              className="st-hamburger p-2 rounded-xl transition-colors"
              style={{ color: 'var(--ink2)' }}>
              <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="3" y1="6" x2="17" y2="6"/>
                <line x1="3" y1="12" x2="17" y2="12"/>
                <line x1="3" y1="18" x2="17" y2="18"/>
              </svg>
            </button>
            <div>
              <span className="font-display italic text-lg font-black" style={{ color: 'var(--gold)' }}>
                {shopName}
              </span>
              <div className="hidden sm:block mt-0.5"><div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg" style={{ background: "linear-gradient(135deg, rgba(107,33,168,0.85), rgba(88,28,135,0.9))", border: "1px solid rgba(197,168,112,0.3)", boxShadow: "0 1px 4px rgba(0,0,0,0.3)" }}><span className="text-[8px] font-black uppercase tracking-[0.15em] leading-none" style={{ color: "rgba(212,180,120,0.95)", letterSpacing: "0.12em" }}>Shine Thit</span><span className="w-px h-2.5 opacity-30" style={{ background: "rgba(212,180,120,0.6)" }} /><span className="text-[7px] font-bold uppercase tracking-widest leading-none" style={{ color: "rgba(212,180,120,0.7)" }}>Shop Mgmt</span></div></div>
            </div>
          </div>
          <SyncPill />
          <button onClick={toggleDark}
            className="p-2 rounded-xl transition-colors"
            style={{ color: 'var(--ink-light)' }}>
            {/* v2.5: SyncPill added above this toggle */}
            {isDark ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </div>

        {/* Desktop controls — top right */}
        <div className="hidden lg:flex fixed top-4 right-6 z-10 items-center gap-1">
          <SyncPill />
          <button onClick={() => setShortcutHelpOpen(true)} title="Keyboard Shortcuts (F1–F8)"
            className="p-2 rounded-xl transition-colors hover:bg-black/5"
            style={{ color: 'var(--ink-light)' }}>
            <Keyboard size={14} />
          </button>
          <button onClick={toggleDark} title={isDark ? 'Light Mode' : 'Dark Mode (Ctrl+D)'}
            className="p-2 rounded-xl transition-colors hover:bg-black/5"
            style={{ color: 'var(--ink-light)' }}>
            {isDark ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>

        <div className="p-4 md:p-6 lg:p-8">
          {children}
        </div>
      </main>

      <ShortcutHelp open={shortcutHelpOpen} onClose={() => setShortcutHelpOpen(false)} />
    </div>
  );
}

// One-time database move (v2.1): the Dexie database was renamed.
// migrateLegacyDatabase copies pre-2.1 data into the new database
// and resolves only after the copy is verified (or after a safe
// skip/failure — the app always boots). It runs here, before
// AuthProvider, PWAManifest or AppLayoutInner mount, because every
// database query in the app lives below this component: AuthProvider
// touches the database in an effect, PWAManifest in a live query,
// and AppLayoutInner in live queries. No db.* query can run before
// this gate resolves, so the copy never runs inside a Dexie
// version-upgrade transaction and never races a live query.
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const [dbReady, setDbReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await migrateLegacyDatabase();
      } catch (err) {
        console.warn('Migration failed:', err);
      }
      // v2.5 auth upgrade (section 3.8): clears legacy local users /
      // authSessions rows behind a marker, AFTER the legacy migration
      // (which may still copy them) and BEFORE module detection and
      // before any gate renders.
      try {
        const syncMod = await import('@/lib/sync');
        await syncMod.runFirebaseAuthUpgrade();
      } catch (err) {
        console.warn('Auth upgrade clear failed (will retry next launch):', err);
      }
      // One-time module auto-detection for existing shops. Runs at
      // the same gate as the migration, before first render, and
      // never throws: on failure the shop boots Core-only and the
      // detection retries on the next launch.
      await ensureModulesInitialized();
      if (!cancelled) setDbReady(true);
    })();
    return () => { cancelled = true; };
  }, []);
  if (!dbReady) {
    return (
      <div className="min-h-screen flex items-center justify-center"
        style={{ backgroundColor: 'var(--sidebar-bg)' }}>
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 rounded-full animate-spin"
            style={{ borderColor: 'var(--gold-dim)', borderTopColor: 'var(--gold)' }} />
          <p className="text-xs font-bold uppercase tracking-widest"
            style={{ color: 'rgba(197,162,74,0.5)' }}>Loading...</p>
        </div>
      </div>
    );
  }
  return (
    <AuthProvider>
      <PWAManifest />
      <AppLayoutInner>{children}</AppLayoutInner>
    </AuthProvider>
  );
}
