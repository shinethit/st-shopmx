'use client';

import React, { useMemo, useState, useEffect } from 'react';
import { db } from '@/lib/db';
import { formatQty, formatLevels } from '@/lib/stock';
import { DEFAULT_MODULES } from '@/lib/modules';
import { useLiveQuery } from 'dexie-react-hooks';
import { History, ChevronRight,
  Package, Clock,
} from 'lucide-react';
import { differenceInDays } from 'date-fns';
import {
  AreaChart, Area, XAxis, YAxis, Tooltip,
  ResponsiveContainer, BarChart, Bar, Cell,
} from 'recharts';
import { format, startOfDay, subDays, startOfMonth } from 'date-fns';
import Link from 'next/link';

const LOW_STOCK_THRESHOLD = 10;
const CRITICAL_STOCK_THRESHOLD = 3;

const WEEKDAYS_MY = ['တနင်္ဂနွေ', 'တနင်္လာ', 'အင်္ဂါ', 'ဗုဒ္ဓဟူး', 'ကြာသပတေး', 'သောကြာ', 'စနေ'];

export default function Dashboard() {
  const sevenDaysAgo = useMemo(() => subDays(startOfDay(new Date()), 6).getTime(), []);
  const monthStart = useMemo(() => startOfMonth(new Date()).getTime(), []);

  const sales = useLiveQuery(() =>
    db.sales.where('createdAt').aboveOrEqual(sevenDaysAgo).toArray()
  , [sevenDaysAgo]);

  const recentSales = useLiveQuery(() =>
    db.sales.orderBy('createdAt').reverse().limit(8).toArray()
  );

  const products = useLiveQuery(() => db.products.toArray());
  const customers = useLiveQuery(() => db.customers.toArray());
  const openCredits = useLiveQuery(() =>
    db.credits.filter(c => c.status === 'open' || c.status === 'partial').toArray()
  );

  // ── Stats ──────────────────────────────────────────────────────
  const { today, last7Days, todaySales, totalRevenue, yesterdayRevenue } = useMemo(() => {
    const now = new Date();
    const today = startOfDay(now);
    const yesterday = subDays(today, 1);

    const last7Days = Array.from({ length: 7 }, (_, i) => {
      const date = subDays(now, 6 - i);
      const dayStart = startOfDay(date).getTime();
      const dayEnd = dayStart + 86400000;
      const daySales = (sales || []).filter(s =>
        s.createdAt >= dayStart && s.createdAt < dayEnd &&
        !(s as { isReturn?: boolean }).isReturn
      );
      return {
        name: WEEKDAYS_MY[date.getDay()],
        sales: daySales.reduce((sum, s) => sum + s.total, 0),
        count: daySales.length,
      };
    });

    const todaySales = (sales || []).filter(s =>
      s.createdAt >= today.getTime() && !(s as { isReturn?: boolean }).isReturn
    );
    const yesterdaySales = (sales || []).filter(s =>
      s.createdAt >= yesterday.getTime() && s.createdAt < today.getTime() &&
      !(s as { isReturn?: boolean }).isReturn
    );

    return {
      today,
      last7Days,
      todaySales,
      totalRevenue: todaySales.reduce((s, sale) => s + sale.total, 0),
      yesterdayRevenue: yesterdaySales.reduce((s, sale) => s + sale.total, 0),
    };
  }, [sales]);

  const revTrend = yesterdayRevenue > 0
    ? Math.round(((totalRevenue - yesterdayRevenue) / yesterdayRevenue) * 100)
    : 0;

  // ── Stock alerts ───────────────────────────────────────────────
  const stockAlerts = useMemo(() => ({
    critical: (products || []).filter(p => !p.isService && p.stock > 0 && p.stock <= CRITICAL_STOCK_THRESHOLD),
    low: (products || []).filter(p => !p.isService && p.stock > CRITICAL_STOCK_THRESHOLD && p.stock < LOW_STOCK_THRESHOLD),
    outOfStock: (products || []).filter(p => !p.isService && p.stock === 0),
  }), [products]);

  const totalAlerts = stockAlerts.critical.length + stockAlerts.low.length + stockAlerts.outOfStock.length;
  // Dead stock — last sale date per product
  const deadStock = useMemo(() => {
    const prods = products || [];
    const now = Date.now();
    return {
      d60:  prods.filter(p => p.stock > 0 && !recentSales?.some(s => s.items.some(i => String(i.productId) === String(p.id))) && differenceInDays(now, p.updatedAt) >= 60),
      d120: prods.filter(p => p.stock > 0 && !recentSales?.some(s => s.items.some(i => String(i.productId) === String(p.id))) && differenceInDays(now, p.updatedAt) >= 120),
      d240: prods.filter(p => p.stock > 0 && !recentSales?.some(s => s.items.some(i => String(i.productId) === String(p.id))) && differenceInDays(now, p.updatedAt) >= 240),
    };
  }, [products, recentSales]);

  // Expiry alerts
  const expiryAlerts = useMemo(() => {
    return (products || []).filter(p => {
      if (!p.expiryDate) return false;
      const days = differenceInDays(new Date(p.expiryDate), new Date());
      return days <= 30;
    }).sort((a, b) => (a.expiryDate ?? 0) - (b.expiryDate ?? 0));
  }, [products]);

  const inventoryValue = useMemo(() => {
    const prods = (products || []).filter(p => !p.isService);
    const costValue  = prods.reduce((s, p) => s + (p.stock * (p.cost || 0)), 0);
    const sellValue  = prods.reduce((s, p) => s + (p.stock * (p.price || 0)), 0);
    const unrealizedProfit = sellValue - costValue;
    return { costValue, sellValue, unrealizedProfit, count: prods.length };
  }, [products]);

  const pendingCreditTotal = useMemo(() =>
    (openCredits || []).reduce((s, c) => s + (c.total - c.paidAmount), 0), [openCredits]);

  const settings = useLiveQuery(() => db.settings.toCollection().first());
  const modules = settings?.modules ?? DEFAULT_MODULES;
  const [guideCardDismissed, setGuideCardDismissed] = useState(() => { try { return localStorage.getItem('st-pos:guide-card-dismissed') === '1'; } catch { return false; } });
  useEffect(() => {
    if ((products?.length ?? 0) > 0) {
      try { localStorage.removeItem('st-pos:guide-card-dismissed'); } catch { /* private mode */ }
      setGuideCardDismissed(false);
    }
  }, [products?.length]);
  const dismissGuideCard = () => { try { localStorage.setItem('st-pos:guide-card-dismissed', '1'); } catch { /* private mode */ } setGuideCardDismissed(true); };

  // Top sellers (7 days): aggregate the already-loaded 7-day sales
  // with the same return exclusion as last7Days; names from products.
  const topSellers = useMemo(() => {
    const byId = new Map<string, { productId: string; qty: number }>();
    for (const sale of sales || []) {
      if ((sale as { isReturn?: boolean }).isReturn) continue;
      for (const item of sale.items || []) {
        const entry = byId.get(item.productId) ?? { productId: item.productId, qty: 0 };
        entry.qty += item.quantity;
        byId.set(item.productId, entry);
      }
    }
    return [...byId.values()]
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 3)
      .map(e => ({
        productId: e.productId,
        qty: e.qty,
        name: (products || []).find(p => String(p.id) === String(e.productId))?.name || e.productId || 'ပစ္စည်း',
      }));
  }, [sales, products]);

  const stats = [
    {
      name: 'ယနေ့ ရောင်းငွေ',
      value: `${totalRevenue.toLocaleString()}`,
      unit: 'Ks',
      trend: revTrend !== 0 ? `${revTrend > 0 ? '+' : ''}${revTrend}%` : '—',
      trendUp: revTrend >= 0,
      href: '/analysis',
    },
    {
      name: 'ယနေ့ ကြိမ်ရေ',
      value: todaySales.length,
      unit: 'ကြိမ်',
      trend: `${last7Days[last7Days.length - 2]?.count ?? 0} မနေ့က`,
      trendUp: todaySales.length >= (last7Days[last7Days.length - 2]?.count ?? 0),
      href: '/analysis',
    },
    {
      name: 'Inventory တန်ဖိုး',
      value: inventoryValue.costValue.toLocaleString(),
      unit: 'Ks',
      trend: `ရောင်းရလျှင် +${inventoryValue.unrealizedProfit.toLocaleString()} မြတ်`,
      trendUp: inventoryValue.unrealizedProfit >= 0,
      href: '/inventory',
    },
    {
      name: 'ဝယ်သူ',
      value: customers?.length || 0,
      unit: 'ဦး',
      trend: 'စုစုပေါင်း',
      trendUp: true,
      href: '/customers',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex justify-between items-end">
        <div>
          <p className="text-[9px] font-black uppercase tracking-widest mb-1" style={{ color: 'var(--gold)' }}>
            SHINE THIT SHOP MANAGEMENT
          </p>
          <h1 className="font-display font-black text-3xl md:text-5xl mb-1 md:mb-2" style={{ color: 'var(--ink)' }}>
            Dashboard
          </h1>
          <p className="opacity-40 text-[9px] font-black uppercase tracking-widest text-[#8B6B4F]">
            {format(new Date(), 'EEEE, dd MMMM yyyy')}
          </p>
        </div>
      </div>

      {/* Stat Strip */}
      <div className="dashboard-stat-strip rounded-2xl md:rounded-3xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="grid grid-cols-2 md:grid-cols-4">
          {stats.map((stat, i) => (
            <Link key={stat.name} href={stat.href}
              className={`block p-4 md:p-5 min-w-0 ${i === 0 ? 'border-r border-b md:border-b-0' : i === 1 ? 'border-b md:border-r md:border-b-0' : i === 2 ? 'border-r' : ''}`}
              style={{ borderColor: 'var(--line)' }}>
              <div className="text-[9px] uppercase font-black tracking-widest mb-1 truncate" style={{ color: 'var(--ink2)' }}>
                {stat.name}
              </div>
              <div className="font-black text-2xl md:text-3xl truncate" style={{ color: 'var(--ink)' }}>
                {stat.value}
                <span className="text-[10px] font-black ml-1" style={{ color: 'var(--ink2)' }}>{stat.unit}</span>
              </div>
              <div className={`text-[10px] font-bold mt-1 ${stat.trendUp ? 'text-emerald-600' : 'text-red-600'}`}>
                {stat.trend !== '—' ? `${stat.trendUp ? '▲' : '▼'} ${stat.trend}` : stat.trend}
              </div>
            </Link>
          ))}
        </div>
      </div>

      {/* Alerts */}
      <div className="rounded-2xl md:rounded-3xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="px-4 md:px-5 py-3 md:py-4 border-b flex items-center justify-between" style={{ borderColor: 'var(--line)' }}>
          <div className="flex items-center gap-2">
            <Package size={16} style={{ color: 'var(--gold)' }} />
            <h3 className="font-display italic text-lg" style={{ color: 'var(--ink)' }}>
              သတိပေးချက်များ
              <span className="ml-2 inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full bg-red-500 text-white text-[9px] font-black">{totalAlerts}</span>
            </h3>
          </div>
        </div>
        <div>
          {stockAlerts.outOfStock.length > 0 && (
            <Link href="/inventory" className="flex items-center gap-3 px-4 md:px-5 py-3 border-b" style={{ borderColor: 'var(--line)' }}>
              <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" />
              <div className="flex-1 min-w-0">
                <span className="text-xs font-black" style={{ color: 'var(--ink)' }}>ပစ္စည်း {stockAlerts.outOfStock.length} မျိုး ကုန်ဆုံးနေသည် — </span>
                <span className="text-xs truncate" style={{ color: 'var(--ink2)' }}>
                  {stockAlerts.outOfStock.slice(0, 3).map(p => p.name).join(', ')}
                  {stockAlerts.outOfStock.length > 3 ? ` နှင့် ${stockAlerts.outOfStock.length - 3} ခု` : ''}
                </span>
              </div>
              <ChevronRight size={14} className="shrink-0" style={{ color: 'var(--ink-light)' }} />
            </Link>
          )}
          {stockAlerts.critical.length > 0 && (
            <Link href="/inventory" className="flex items-center gap-3 px-4 md:px-5 py-3 border-b" style={{ borderColor: 'var(--line)' }}>
              <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
              <div className="flex-1 min-w-0">
                <span className="text-xs font-black" style={{ color: 'var(--ink)' }}>Critical stock ({`≤${CRITICAL_STOCK_THRESHOLD}`}) — {stockAlerts.critical.length} မျိုး — </span>
                <span className="text-xs truncate" style={{ color: 'var(--ink2)' }}>
                  {stockAlerts.critical.map(p => `${p.name} (${modules.units ? formatLevels(p.stock, p.unitLevels, p.unit, false) : formatQty(p.stock)})`).slice(0, 3).join(', ')}
                </span>
              </div>
              <ChevronRight size={14} className="shrink-0" style={{ color: 'var(--ink-light)' }} />
            </Link>
          )}
          {stockAlerts.low.length > 0 && (
            <Link href="/inventory" className="flex items-center gap-3 px-4 md:px-5 py-3 border-b" style={{ borderColor: 'var(--line)' }}>
              <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <span className="text-xs font-black" style={{ color: 'var(--ink)' }}>Low stock {`(<${LOW_STOCK_THRESHOLD})`} — {stockAlerts.low.length} မျိုး — </span>
                <span className="text-xs truncate" style={{ color: 'var(--ink2)' }}>
                  {stockAlerts.low.map(p => `${p.name} (${modules.units ? formatLevels(p.stock, p.unitLevels, p.unit, false) : formatQty(p.stock)})`).slice(0, 3).join(', ')}
                </span>
              </div>
              <ChevronRight size={14} className="shrink-0" style={{ color: 'var(--ink-light)' }} />
            </Link>
          )}
          {pendingCreditTotal > 0 && (
            <Link href="/credits" className="flex items-center gap-3 px-4 md:px-5 py-3 border-b" style={{ borderColor: 'var(--line)' }}>
              <span className="w-2 h-2 rounded-full bg-purple-500 shrink-0" />
              <div className="flex-1 min-w-0">
                <span className="text-xs font-black" style={{ color: 'var(--ink)' }}>
                  ကြွေး ကောက်ရဦးမည် — {(openCredits || []).length} ဦး — {pendingCreditTotal.toLocaleString()} Ks
                </span>
              </div>
              <ChevronRight size={14} className="shrink-0" style={{ color: 'var(--ink-light)' }} />
            </Link>
          )}
          {modules.expiry && expiryAlerts.length > 0 && (
            <div>
              <div className="flex items-center gap-3 px-4 md:px-5 py-3 border-b" style={{ borderColor: 'var(--line)' }}>
                <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" />
                <span className="text-xs font-black" style={{ color: 'var(--ink)' }}>သက်တမ်းကုန်တော့မည် ({expiryAlerts.length} မျိုး)</span>
              </div>
              <div>
                {expiryAlerts.slice(0, 5).map(p => {
                  const days = differenceInDays(new Date(p.expiryDate!), new Date());
                  const expired = days < 0;
                  return (
                    <div key={p.id} className="flex items-center justify-between px-4 md:px-5 py-2.5 border-b" style={{ borderColor: 'var(--line)' }}>
                      <div className="min-w-0">
                        <span className="text-sm font-bold" style={{ color: 'var(--ink)' }}>{p.name}</span>
                        <span className="text-[9px] font-mono ml-2" style={{ color: 'var(--ink-light)' }}>stock: {modules.units ? formatLevels(p.stock, p.unitLevels, p.unit, false) : formatQty(p.stock)}</span>
                      </div>
                      <span className={`text-[9px] font-black px-2 py-0.5 rounded-full shrink-0 ${expired ? 'bg-red-100 text-red-700' : days <= 7 ? 'bg-red-50 text-red-600' : days <= 14 ? 'bg-orange-50 text-orange-600' : 'bg-amber-50 text-amber-600'}`}>
                        {expired ? `${Math.abs(days)}ရက် ကျော်ပြီ` : days === 0 ? 'ယနေ့ ကုန်မည်' : `${days}ရက် ကျန်`}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {stockAlerts.outOfStock.length === 0 && stockAlerts.critical.length === 0 && stockAlerts.low.length === 0 && pendingCreditTotal === 0 && (!modules.expiry || expiryAlerts.length === 0) && (
            <div className="px-4 md:px-5 py-3 text-xs font-bold" style={{ color: 'var(--ink2)' }}>သတိပေးချက် မရှိပါ — အဆင်ပြေ</div>
          )}
        </div>
      </div>

      {/* Dead Stock */}
      {deadStock.d60.length > 0 && (
        <div className="rounded-2xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
          <div className="flex items-center gap-2 px-4 py-3 border-b" style={{ background: 'var(--card2)', borderColor: 'var(--line)' }}>
            <Clock size={15} style={{ color: 'var(--gold)' }} className="shrink-0" />
            <span className="text-xs font-black uppercase tracking-widest" style={{ color: 'var(--gold)' }}>Dead Stock — မရောင်းရသေးသော ပစ္စည်းများ</span>
          </div>
          <div className="grid grid-cols-3 divide-x" style={{ borderColor: 'var(--line)' }}>
            {[
              { label: '60+ ရက် (အားလုံး)', count: deadStock.d60.length, items: deadStock.d60, color: 'text-amber-600', bg: 'bg-amber-50' },
              { label: '120+ ရက် (60+ ထဲမှ)', count: deadStock.d120.length, items: deadStock.d120, color: 'text-orange-600', bg: 'bg-orange-50' },
              { label: '240+ ရက် (120+ ထဲမှ)', count: deadStock.d240.length, items: deadStock.d240, color: 'text-red-600', bg: 'bg-red-50' },
            ].map(tier => (
              <div key={tier.label} className="p-4">
                <div className={`text-[9px] font-black uppercase tracking-widest mb-1 ${tier.color}`}>{tier.label}</div>
                <div className={`font-mono font-black text-2xl mb-2 ${tier.color}`}>{tier.count}</div>
                <div className="space-y-0.5">
                  {tier.items.slice(0, 3).map(p => (
                    <div key={p.id} className="text-[9px] font-bold truncate" style={{ color: 'var(--ink2)' }}>{p.name}</div>
                  ))}
                  {tier.items.length > 3 && (
                    <div className="text-[8px] font-bold" style={{ color: 'var(--ink-light)' }}>+{tier.items.length - 3} မျိုး</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Top Sellers */}
      <div className="rounded-2xl md:rounded-3xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="px-5 py-4 border-b" style={{ borderColor: 'var(--line)' }}>
          <h3 className="font-display italic text-lg" style={{ color: 'var(--ink)' }}>အရောင်းရဆုံး (၇ ရက်)</h3>
        </div>
        <div className="px-5 py-4 space-y-3">
          {topSellers.length === 0 ? (
            <div className="py-6 text-center text-sm font-bold" style={{ color: 'var(--ink2)' }}>ရောင်းချမှု မရှိသေးပါ</div>
          ) : (
            topSellers.map(item => (
              <div key={item.productId} className="min-w-0">
                <div className="flex items-center justify-between gap-3 mb-1">
                  <span className="text-sm font-bold truncate" style={{ color: 'var(--ink)' }}>{item.name}</span>
                  <span className="font-mono font-black text-sm shrink-0" style={{ color: 'var(--ink)' }}>{formatQty(item.qty)}</span>
                </div>
                <div className="h-2 rounded-full overflow-hidden" style={{ background: 'var(--gold-dim)' }}>
                  <div className="h-full rounded-full" style={{ width: `${(item.qty / (topSellers[0]?.qty || 1)) * 100}%`, background: 'var(--gold)' }} />
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Getting started (F10/H6) — only while the catalog is empty */}
      {(products?.length === 0 && !guideCardDismissed) && (
        <div className="rounded-2xl md:rounded-3xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
          <div className="px-5 py-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <h3 className="font-display italic text-lg" style={{ color: 'var(--ink)' }}>စတင်ရန် — ပထမဆုံး ပစ္စည်း ထည့်ပါ</h3>
              <button onClick={dismissGuideCard} className="p-1 rounded-full hover:opacity-70 shrink-0" aria-label="ပိတ်မည်" style={{ color: 'var(--ink)' }}>✕</button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/inventory" className="px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>ပထမဆုံး ပစ္စည်း ထည့်ပါ →</Link>
              <Link href="/vouchers" className="px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>ပစ္စည်းအဝင် ဘောက်ချာ ထည့်ပါ →</Link>
              <Link href="/guide" className="px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>အသုံးပြုပုံ လမ်းညွှန် ဖတ်မည် →</Link>
            </div>
          </div>
        </div>
      )}

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Link href="/analysis" className="min-w-0 p-5 rounded-2xl md:rounded-3xl border shadow-sm block" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
          <div className="flex items-center justify-between mb-5">
            <h3 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>ရောင်းအား (၇ ရက်)</h3>
            <div className="text-[9px] font-black uppercase tracking-widest opacity-30">Ks</div>
          </div>
          {last7Days.every(d => d.sales === 0) ? (
            <div className="h-52 flex items-center justify-center text-sm font-bold" style={{ color: 'var(--ink2)' }}>ရောင်းချမှု မရှိသေးပါ</div>
          ) : (
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={last7Days}>
                <defs>
                  <linearGradient id="colorSales" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--gold)" stopOpacity={0.25} />
                    <stop offset="95%" stopColor="var(--gold)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 9, fontWeight: 900, fill: 'var(--ink2)' }} />
                <YAxis hide />
                <Tooltip
                  contentStyle={{ backgroundColor: '#2C2420', border: 'none', borderRadius: '12px', color: '#FDFCF8', fontSize: 11 }}
                  formatter={(v) => [`${Number(v).toLocaleString()} Ks`, 'ရောင်းငွေ']} />
                <Area type="monotone" dataKey="sales" stroke="var(--gold)" strokeWidth={2.5} fillOpacity={1} fill="url(#colorSales)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          )}
        </Link>

        <Link href="/analysis" className="min-w-0 p-5 rounded-2xl md:rounded-3xl border shadow-sm block" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
          <div className="flex items-center justify-between mb-5">
            <h3 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>ကြိမ်ရေ (၇ ရက်)</h3>
            <div className="text-[9px] font-black uppercase tracking-widest opacity-30">ကြိမ်</div>
          </div>
          {last7Days.every(d => d.count === 0) ? (
            <div className="h-52 flex items-center justify-center text-sm font-bold" style={{ color: 'var(--ink2)' }}>ရောင်းချမှု မရှိသေးပါ</div>
          ) : (
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={last7Days}>
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 9, fontWeight: 900, fill: 'var(--ink2)' }} />
                <YAxis hide />
                <Tooltip contentStyle={{ backgroundColor: '#2C2420', border: 'none', borderRadius: '12px', color: '#FDFCF8', fontSize: 11 }} />
                <Bar dataKey="count" fill="var(--gold-light)" radius={[4, 4, 0, 0]}>
                  {last7Days.map((_, i) => (
                    <Cell key={i} fill={i === 6 ? 'var(--gold)' : 'var(--gold-light)'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          )}
        </Link>
      </div>

      {/* Recent Sales */}
      <div className="rounded-2xl md:rounded-3xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="px-5 py-4 border-b flex justify-between items-center" style={{ borderColor: 'var(--line)' }}>
          <div className="flex items-center gap-2">
            <History size={16} style={{ color: 'var(--gold)' }} />
            <h3 className="font-display italic text-lg" style={{ color: 'var(--ink)' }}>လတ်တလော</h3>
          </div>
          <Link href="/analysis" className="text-[9px] font-black uppercase tracking-widest opacity-40 hover:opacity-100 flex items-center gap-1 transition-opacity">
            အားလုံးကြည့် <ChevronRight size={12} />
          </Link>
        </div>
        <div>
          {(recentSales || []).filter(s => !(s as { isReturn?: boolean }).isReturn).slice(0, 6).map(sale => (
            <div key={sale.id} className="px-5 py-3 flex items-center justify-between border-b last:border-b-0" style={{ borderColor: 'var(--line)' }}>
              <div className="min-w-0">
                <div className="text-xs font-black" style={{ color: 'var(--ink)' }}>#{sale.id?.toString().slice(-6)}</div>
                <div className="text-[9px] opacity-40 font-black">{format(sale.createdAt, 'HH:mm')} · {sale.createdBy}</div>
              </div>
              <div className="text-right shrink-0">
                <div className="font-mono font-black text-sm" style={{ color: 'var(--gold)' }}>{sale.total.toLocaleString()} Ks</div>
                <div className="text-[8px] uppercase font-black opacity-30">
                  {sale.paymentMethod === 'cash' ? 'ငွေသား' : sale.paymentMethod === 'kpay' ? 'KPay' : 'ကတ်'}
                </div>
              </div>
            </div>
          ))}
          {(recentSales || []).length === 0 && (
            <div className="py-12 text-center opacity-20 italic font-display text-xl">ဒေတာ မရှိသေးပါ</div>
          )}
        </div>
      </div>
    </div>
  );
}