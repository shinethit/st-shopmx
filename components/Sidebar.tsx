'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboard, ShoppingCart, Package, BarChart3,
  Settings, Database, Users, DollarSign,
  LogOut, X, BookOpen, RotateCcw, FileText,
  Truck, Wallet, Hammer, GraduationCap, ClipboardList,
} from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type ShopModules } from '@/lib/db';
import { photoSrc } from '@/lib/cloudinary';

const NAV = [
  {
    section: 'ပင်မ',
    items: [
      { name_my: 'ပင်မ Dashboard', href: '/', icon: LayoutDashboard, shortcut: null },
      { name_my: 'POS · အရောင်း', href: '/pos', icon: ShoppingCart, shortcut: 'F1' },
      { name_my: 'ဈေးနှုန်းစာရင်း', href: '/quotations', icon: FileText, shortcut: null, perm: 'pos' },
      { name_my: 'အသုံးပြုပုံ လမ်းညွှန်', href: '/guide', icon: BookOpen, shortcut: null },
    ],
  },
  {
    section: 'ပစ္စည်း',
    items: [
      { name_my: 'ပစ္စည်းစာရင်း', href: '/inventory', icon: Package, shortcut: 'F2' },
      { name_my: 'ပစ္စည်းအဝင် ဘောက်ချာ', href: '/vouchers', icon: Database, shortcut: null, perm: 'edit_inventory' },
      { name_my: 'ပြန်အမ်းခြင်း', href: '/returns', icon: RotateCcw, shortcut: 'F7', perm: 'pos' },
      { name_my: 'ဆိုင်ပစ္စည်းများ', href: '/assets', icon: Hammer, shortcut: null, perm: 'edit_inventory' },
      { name_my: 'Supplier / ကုန်ပေးသူ', href: '/suppliers', icon: Truck, shortcut: null, perm: 'edit_inventory' },
      { name_my: 'စတော့ကောက်', href: '/stock-takes', icon: ClipboardList, shortcut: null, perm: 'edit_inventory', module: 'stocktake' },
    ],
  },
  {
    section: 'ငွေကြေး',
    items: [
      { name_my: 'Cash Session', href: '/cash', icon: Wallet, shortcut: null, perm: 'view_reports' },
      { name_my: 'အကြွေးများ', href: '/credits', icon: BookOpen, shortcut: 'F4', perm: 'manage_credits' },
      { name_my: 'အသုံးစရိတ်', href: '/expenses', icon: DollarSign, shortcut: 'F6', perm: 'manage_expenses' },
      { name_my: 'လခ · ကျောင်းလခ', href: '/fees', icon: BookOpen, shortcut: null, perm: 'manage_credits', module: 'fees' },
    ],
  },
  {
    section: 'ဝယ်သူ',
    items: [
      { name_my: 'ဝယ်သူများ', href: '/customers', icon: Users, shortcut: 'F5', perm: 'pos' },
    ],
  },
  {
    section: 'ကျောင်း',
    items: [
      { name_my: 'သင်တန်း', href: '/courses', icon: GraduationCap, shortcut: null, perm: 'pos', module: 'courses' },
    ],
  },
  {
    section: 'အစီရင်ခံစာ',
    items: [
      { name_my: 'ခွဲခြမ်းစိတ်ဖြာ', href: '/analysis', icon: BarChart3, shortcut: 'F3' },
    ],
  },
  {
    section: 'စနစ်',
    items: [
      { name_my: 'ဆက်တင်', href: '/settings', icon: Settings, shortcut: 'F8' },
    ],
  },
];

export function Sidebar({ onClose }: { onClose?: () => void }) {
  const pathname = usePathname();
  const { session, logout, switchStaff } = useAuth();
  const isAdmin = session?.role === 'admin';
  const sessionPerms: string[] = session?.permissions ?? [];
  const canSee = (perm: string | null) => !perm || isAdmin || sessionPerms.includes(perm);

  // Load shop settings for branding
  const settings = useLiveQuery(() => db.settings.toCollection().first());
  const moduleOn = (module?: keyof ShopModules) => !module || settings?.modules?.[module] === true;

  const shopName = settings?.shopName;
  const shopLogo = settings?.shopLogo;
  const logoSrc = photoSrc(settings?.shopLogoUrl, shopLogo);
  const shopCategory = (settings as (typeof settings & { shopCategory?: string }) | undefined)?.shopCategory;

  return (
    <aside style={{ backgroundColor: 'var(--sidebar-bg)', borderRight: '1px solid var(--sidebar-border)' }}
      className="w-64 h-full flex flex-col">

      {/* ── System branding ── */}
      <div className="px-4 pt-4 pb-0">
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            {/* ST diamond logo */}
            <div className="relative w-6 h-6 flex items-center justify-center shrink-0">
              <div className="absolute inset-0 rotate-45 rounded-sm"
                style={{ background: 'linear-gradient(135deg, var(--gold), var(--purple))', opacity: 0.9 }} />
              <span className="relative text-white font-black text-[9px] z-10 leading-none">ST</span>
            </div>
            <div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg" style={{ background: "linear-gradient(135deg, rgba(107,33,168,0.85), rgba(88,28,135,0.9))", border: "1px solid rgba(197,168,112,0.3)", boxShadow: "0 1px 4px rgba(0,0,0,0.3)" }}><span className="text-[8px] font-black uppercase tracking-[0.15em] leading-none" style={{ color: "rgba(212,180,120,0.95)", letterSpacing: "0.12em" }}>Shine Thit</span><span className="w-px h-2.5 opacity-30" style={{ background: "rgba(212,180,120,0.6)" }} /><span className="text-[7px] font-bold uppercase tracking-widest leading-none" style={{ color: "rgba(212,180,120,0.7)" }}>Shop Mgmt</span></div>
            </div>
          </div>
          {onClose && (
            <button onClick={onClose} aria-label="ပိတ်မည်" className="lg:hidden p-1 rounded-lg hover:bg-white/5 flex flex-col items-center gap-0.5 shrink-0">
              <X size={14} style={{ color: 'rgba(242,237,216,0.4)' }} />
              <span className="text-[9px] font-bold leading-none" style={{ color: 'rgba(242,237,216,0.4)' }}>ပိတ်မည်</span>
            </button>
          )}
        </div>
        {/* Gold deco line */}
        <div className="deco-line mt-2" />
      </div>

      {/* ── Shop branding (if set in settings) ── */}
      {shopName && shopName !== 'My Shop' && (
        <div className="mx-3 mt-3 px-3 py-2.5 rounded-xl flex items-center gap-3"
          style={{ background: 'rgba(197,162,74,0.07)', border: '1px solid rgba(197,162,74,0.14)' }}>
          {logoSrc ? (
            <div className="w-9 h-9 rounded-lg overflow-hidden shrink-0 border"
              style={{ borderColor: 'var(--gold-border)' }}>
              <img src={logoSrc} alt={shopName} data-fallback={shopLogo || ''} onError={e => { const t = e.currentTarget; const fb = t.getAttribute('data-fallback'); if (fb && t.src !== fb) t.src = fb; }} className="w-full h-full object-cover" />
            </div>
          ) : (
            <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 font-black text-sm"
              style={{ background: 'linear-gradient(135deg, var(--gold-dim), var(--purple-dim))', color: 'var(--gold)', border: '1px solid var(--gold-border)' }}>
              {shopName[0]?.toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <div className="text-xs font-black truncate leading-tight"
              style={{ color: 'var(--gold-light)' }}>{shopName}</div>
            {shopCategory && (
              <div className="text-[8px] font-bold truncate"
                style={{ color: 'rgba(197,162,74,0.45)' }}>{shopCategory}</div>
            )}
            <div className="mt-1"><div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg" style={{ background: "linear-gradient(135deg, rgba(107,33,168,0.85), rgba(88,28,135,0.9))", border: "1px solid rgba(197,168,112,0.3)", boxShadow: "0 1px 4px rgba(0,0,0,0.3)" }}><span className="text-[8px] font-black uppercase tracking-[0.15em] leading-none" style={{ color: "rgba(212,180,120,0.95)", letterSpacing: "0.12em" }}>Shine Thit</span><span className="w-px h-2.5 opacity-30" style={{ background: "rgba(212,180,120,0.6)" }} /><span className="text-[7px] font-bold uppercase tracking-widest leading-none" style={{ color: "rgba(212,180,120,0.7)" }}>Shop Mgmt</span></div></div>
          </div>
        </div>
      )}

      {/* ── Nav ── */}
      <nav className="flex-1 overflow-y-auto px-3 pb-2 mt-1">
        {NAV.map(group => {
          const visibleItems = group.items.filter(item => canSee((item as { perm?: string | null }).perm ?? null) && moduleOn((item as { module?: keyof ShopModules }).module));
          if (visibleItems.length === 0) return null;
          return (
          <div key={group.section}>
            <div className="sidebar-section-label">{group.section}</div>
            {visibleItems.map(item => {
              const isActive = pathname === item.href;
              return (
                <Link key={item.href} href={item.href} onClick={onClose}
                  className={`sidebar-nav-item ${isActive ? 'active' : ''}`}>
                  <item.icon size={15} className="nav-icon shrink-0" />
                  <span className="flex-1 truncate">{item.name_my}</span>
                  {item.shortcut && <span className="kbd shrink-0">{item.shortcut}</span>}
                </Link>
              );
            })}
          </div>
          );
        })}
      </nav>

      {/* ── Footer ── */}
      <div className="px-3 pb-4 space-y-2">
        <div className="deco-line mb-2" />

        {/* User */}
        {session && (
          <div className="flex items-center gap-2 px-2 py-2 rounded-xl"
            style={{ background: 'rgba(197,162,74,0.06)', border: '1px solid rgba(197,162,74,0.12)' }}>
            <div className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 font-black text-xs"
              style={{ background: 'linear-gradient(135deg, var(--gold), var(--purple))', color: 'white' }}>
              {session.username[0]?.toUpperCase()}
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-xs font-black truncate" style={{ color: 'var(--gold-light)' }}>
                {session.username}
              </div>
              <div className="text-[8px] font-bold capitalize" style={{ color: 'rgba(197,162,74,0.4)' }}>
                {session.role}
              </div>
            </div>
            <button onClick={switchStaff} title="ဝန်ထမ်းပြောင်းမည်"
              className="p-1.5 rounded-lg transition-colors hover:bg-white/5 group shrink-0 flex items-center gap-1">
              <Users size={13} className="group-hover:text-amber-300"
                style={{ color: 'rgba(242,237,216,0.3)' }} />
              <span className="text-[9px] font-black" style={{ color: 'rgba(242,237,216,0.5)' }}>ဝန်ထမ်းပြောင်း</span>
            </button>
            <button onClick={logout} title="ထွက်မည်"
              className="p-1.5 rounded-lg transition-colors hover:bg-red-500/10 group shrink-0 flex items-center gap-1">
              <LogOut size={13} className="group-hover:text-red-400"
                style={{ color: 'rgba(242,237,216,0.3)' }} />
              <span className="text-[9px] font-black" style={{ color: 'rgba(242,237,216,0.5)' }}>ထွက်မည်</span>
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
