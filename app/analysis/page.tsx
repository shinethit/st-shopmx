'use client';

import React, { useState, useMemo, useEffect } from 'react';
import { db, saveSettings } from '@/lib/db';
import { printEodReport } from '@/lib/print';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '@/hooks/use-auth';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, PieChart, Pie, Cell, LineChart, Line, Legend, ComposedChart,
} from 'recharts';
import {
  format, startOfMonth, endOfMonth, eachDayOfInterval,
  startOfDay, subDays, startOfWeek, endOfWeek,
} from 'date-fns';
import {
  TrendingUp, PieChart as PieIcon, Trophy, Calendar,
  Users, BarChart2, SunMedium, Package, Download,
} from 'lucide-react';

const COLORS = ['#2C2420', '#8B6B4F', '#C5A880', '#D4C4B7', '#E4D8CC', '#F5E6D3'];

type TabId = 'sales' | 'staff' | 'eod';

function StatCard({ label, value, unit, color = '#2C2420', sub }: {
  label: string; value: string | number; unit?: string; color?: string; sub?: string;
}) {
  return (
    <div className="bg-white p-5 rounded-2xl border border-[#2C2420]/10 shadow-sm">
      <div className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-2" style={{ color }}>
        {label}
      </div>
      <div className="font-mono font-black text-2xl" style={{ color }}>{value}</div>
      {unit && <div className="text-[9px] opacity-40 font-bold mt-0.5">{unit}</div>}
      {sub && <div className="text-[9px] font-bold mt-1 opacity-50">{sub}</div>}
    </div>
  );
}

// ── End-of-Day Summary ─────────────────────────────────────────
function EodSummary({ sales, credits, date }: { sales: ReturnType<typeof useLiveQuery>; credits?: ReturnType<typeof useLiveQuery>; date: Date }) {
  const todayStart = startOfDay(date).getTime();
  const todayEnd = todayStart + 86400000;

  const todaySales = useMemo(() =>
    (sales as { total: number; createdAt: number; paymentMethod: string; createdBy: string; items: { name: string; quantity: number }[]; pointsEarned: number; isReturn?: boolean }[] || [])
      .filter(s => s.createdAt >= todayStart && s.createdAt < todayEnd && !s.isReturn),
    [sales, todayStart, todayEnd]
  );

  const totals = useMemo(() => {
    const cash = todaySales.filter(s => s.paymentMethod === 'cash').reduce((s, sale) => s + sale.total, 0);
    const kpay = todaySales.filter(s => s.paymentMethod === 'kpay').reduce((s, sale) => s + sale.total, 0);
    const card = todaySales.filter(s => s.paymentMethod === 'card').reduce((s, sale) => s + sale.total, 0);
    const total = cash + kpay + card;
    const txCount = todaySales.length;
    const avgTx = txCount > 0 ? Math.round(total / txCount) : 0;
    const pointsGiven = todaySales.reduce((s, sale) => s + (sale.pointsEarned || 0), 0);
    const dayCredits = ((credits as { total: number; createdAt: number; creditType: string }[] || [])
      .filter(c => c.creditType === 'sale' && c.createdAt >= todayStart && c.createdAt < todayEnd));
    const creditsTotal = dayCredits.reduce((s, c) => s + c.total, 0);
    const creditCount = dayCredits.length;

    // Top items today
    const itemMap: Record<string, number> = {};
    todaySales.forEach(s => s.items.forEach((i: { name: string; quantity: number }) => {
      itemMap[i.name] = (itemMap[i.name] || 0) + i.quantity;
    }));
    const topItems = Object.entries(itemMap).sort((a, b) => b[1] - a[1]).slice(0, 5);

    // Staff breakdown
    const staffMap: Record<string, { count: number; total: number }> = {};
    todaySales.forEach(s => {
      const by = s.createdBy || 'unknown';
      if (!staffMap[by]) staffMap[by] = { count: 0, total: 0 };
      staffMap[by].count++;
      staffMap[by].total += s.total;
    });

    return { cash, kpay, card, total, txCount, avgTx, creditsTotal, creditCount, pointsGiven, topItems, staffMap };
  }, [todaySales]);

  const printEod = () => {
    void printEodReport({ date, totals });
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h2 className="font-display italic text-2xl text-[#2C2420]">
          {format(date, 'dd/MM/yyyy')} — နေ့ပိတ်
        </h2>
        <button onClick={printEod}
          className="flex items-center gap-2 px-4 py-2 bg-[#2C2420] text-[#FDFCF8] rounded-xl text-xs font-black uppercase tracking-widest hover:bg-[#8B6B4F] transition-colors">
          Print EOD
        </button>
      </div>

      {/* Payment breakdown */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 st-stats">
        <StatCard label="စုစုပေါင်း" value={totals.total.toLocaleString()} unit="Ks" color="#2C2420" />
        <StatCard label="ငွေသား" value={totals.cash.toLocaleString()} unit="Ks" />
        <StatCard label="KPay" value={totals.kpay.toLocaleString()} unit="Ks" color="#16a34a" />
        <StatCard label="ကတ်" value={totals.card.toLocaleString()} unit="Ks" color="#2563eb" />
        <StatCard label="အကြွေး" value={totals.creditsTotal.toLocaleString()} unit="Ks" color="#f59e0b" sub={'အကြွေးရောင်း ' + totals.creditCount + ' ကြိမ် · db.credits မှ'} />
      </div>

      <div className="grid grid-cols-3 gap-3 st-stats">
        <StatCard label="အရောင်းကြိမ်" value={totals.txCount} unit="ကြိမ်" />
        <StatCard label="ပျမ်းမျှ" value={totals.avgTx.toLocaleString()} unit="Ks/ကြိမ်" sub={'အရောင်း ' + totals.txCount + ' ကြိမ်ဖြင့် တွက်သည် (အကြွေးမပါ)'} />
        <StatCard label="Points ပေးသည်" value={totals.pointsGiven} unit="pts" color="#C5A880" />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Staff breakdown */}
        <div className="bg-white rounded-2xl border border-[#2C2420]/10 shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-[#2C2420]/5 flex items-center gap-2">
            <Users size={16} className="text-[#8B6B4F]" />
            <span className="font-black text-sm text-[#2C2420]">ဝန်ထမ်းအလိုက်</span>
          </div>
          <div className="divide-y divide-[#2C2420]/5">
            {Object.entries(totals.staffMap).length === 0 ? (
              <div className="p-6 text-center opacity-20 italic text-sm">မရှိသေးပါ<div className="text-[10px] not-italic font-bold mt-1">ရောင်းမှု မရှိသေးပါ — POS မှာ ရောင်းပြီးမှ ဤနေရာတွင် ပေါ်မည်။</div></div>
            ) : Object.entries(totals.staffMap)
              .sort((a, b) => b[1].total - a[1].total)
              .map(([name, data]) => (
                <div key={name} className="px-5 py-3 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-[#2C2420]/10 flex items-center justify-center font-black text-xs">
                      {name[0]?.toUpperCase()}
                    </div>
                    <div>
                      <div className="font-bold text-sm text-[#2C2420]">{name}</div>
                      <div className="text-[9px] opacity-40">{data.count} ကြိမ်</div>
                    </div>
                  </div>
                  <div className="font-mono font-black text-sm text-[#8B6B4F]">
                    {data.total.toLocaleString()} Ks
                  </div>
                </div>
              ))}
          </div>
        </div>

        {/* Top items today */}
        <div className="bg-white rounded-2xl border border-[#2C2420]/10 shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-[#2C2420]/5 flex items-center gap-2">
            <Package size={16} className="text-[#8B6B4F]" />
            <span className="font-black text-sm text-[#2C2420]">ယနေ့ အရောင်းရဆုံး</span>
          </div>
          <div className="divide-y divide-[#2C2420]/5">
            {totals.topItems.length === 0 ? (
              <div className="p-6 text-center opacity-20 italic text-sm">မရှိသေးပါ<div className="text-[10px] not-italic font-bold mt-1">ရောင်းမှု မရှိသေးပါ — POS မှာ ရောင်းပြီးမှ ဤနေရာတွင် ပေါ်မည်။</div></div>
            ) : totals.topItems.map(([name, qty], i) => (
              <div key={name} className="px-5 py-3 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="w-5 text-[10px] font-black opacity-30 tabular-nums">{i + 1}</span>
                  <span className="text-sm text-[#2C2420] font-bold truncate max-w-[150px]">{name}</span>
                </div>
                <span className="font-mono font-black text-sm text-[#8B6B4F]">{qty} ခု</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Staff Performance ──────────────────────────────────────────
function StaffAnalysis({ sales }: { sales: ReturnType<typeof useLiveQuery> }) {
  const staffData = useMemo(() => {
    const map: Record<string, { name: string; count: number; total: number; avgTx: number; days: Set<string> }> = {};
    (sales as { total: number; createdBy: string; createdAt: number; isReturn?: boolean }[] || [])
      .filter(s => !s.isReturn)
      .forEach(s => {
        const by = s.createdBy || 'unknown';
        if (!map[by]) map[by] = { name: by, count: 0, total: 0, avgTx: 0, days: new Set() };
        map[by].count++;
        map[by].total += s.total;
        map[by].days.add(format(s.createdAt, 'yyyy-MM-dd'));
      });

    return Object.values(map).map(d => ({
      ...d,
      avgTx: d.count > 0 ? Math.round(d.total / d.count) : 0,
      activeDays: d.days.size,
    })).sort((a, b) => b.total - a.total);
  }, [sales]);

  const chartData = staffData.map(d => ({ name: d.name, ရောင်းငွေ: d.total, ကြိမ်: d.count }));

  return (
    <div className="space-y-6">
      {/* Bar chart */}
      {chartData.length > 0 && (
        <div className="bg-white rounded-2xl border border-[#2C2420]/10 shadow-sm p-5">
          <div className="flex items-center gap-2 mb-5">
            <BarChart2 size={16} className="text-[#8B6B4F]" />
            <span className="font-black text-sm text-[#2C2420]">ဝန်ထမ်းအလိုက် ရောင်းငွေ</span>
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="rgba(44,36,32,0.05)" />
                <XAxis type="number" axisLine={false} tickLine={false}
                  tick={{ fontSize: 9, fontWeight: 900, opacity: 0.4 }}
                  tickFormatter={v => v >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v)} />
                <YAxis type="category" dataKey="name" axisLine={false} tickLine={false}
                  tick={{ fontSize: 11, fontWeight: 900 }} width={60} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#2C2420', border: 'none', borderRadius: '12px', color: '#FDFCF8', fontSize: 11 }}
                  formatter={(v: number | undefined) => [`${(v ?? 0).toLocaleString()} Ks`, 'ရောင်းငွေ']} />
                <Bar dataKey="ရောင်းငွေ" fill="#8B6B4F" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Staff cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {staffData.length === 0 ? (
          <div className="col-span-2 py-16 text-center opacity-20 italic font-display text-xl">ဒေတာ မရှိသေးပါ<div className="text-xs not-italic font-bold mt-2">ရောင်းမှု မရှိသေးပါ — POS မှာ ရောင်းပြီးမှ ဤနေရာတွင် ပေါ်မည်။</div></div>
        ) : staffData.map((staff, i) => (
          <div key={staff.name} className="bg-white rounded-2xl border border-[#2C2420]/10 shadow-sm overflow-hidden">
            <div className={`px-5 py-3 flex items-center gap-3 ${i === 0 ? 'bg-[#C5A880]/10' : 'bg-[#2C2420]/3'}`}>
              <div className={`w-10 h-10 rounded-full flex items-center justify-center font-black text-sm ${i === 0 ? 'bg-[#C5A880] text-[#2C2420]' : 'bg-[#2C2420]/10 text-[#2C2420]'}`}>
                {staff.name[0]?.toUpperCase()}
              </div>
              <div className="flex-1">
                <div className="font-black text-sm text-[#2C2420]">{staff.name}</div>
                {i === 0 && <div className="text-[8px] font-black text-[#C5A880] uppercase tracking-widest">🏆 အကောင်းဆုံး</div>}
              </div>
              <div className="text-right">
                <div className="font-mono font-black text-base text-[#8B6B4F]">{staff.total.toLocaleString()}</div>
                <div className="text-[8px] opacity-40 font-bold">Ks</div>
              </div>
            </div>
            <div className="grid grid-cols-3 divide-x divide-[#2C2420]/5 text-center">
              {[
                { label: 'ကြိမ်', value: staff.count },
                { label: 'ပျမ်းမျှ (Ks/ကြိမ်)', value: staff.avgTx.toLocaleString() },
                { label: 'ရက်', value: staff.activeDays },
              ].map(d => (
                <div key={d.label} className="py-3">
                  <div className="font-mono font-black text-base text-[#2C2420]">{d.value}</div>
                  <div className="text-[8px] uppercase tracking-widest opacity-40 font-black">{d.label}</div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      {staffData.length > 0 && (<p className="text-[10px] font-bold opacity-50">အကောင်းဆုံးမှာ စုစုပေါင်းအရောင်းဖြင့် အဆင့်သတ်မှတ်သည်။</p>)}
    </div>
  );
}


// ── Export helpers ────────────────────────────────────────────
function exportCSV(data: Record<string, unknown>[], filename: string) {
  if (!data.length) { alert('ထုတ်ရန် ဒေတာ မရှိပါ'); return; }
  const headers = Object.keys(data[0]);
  const rows = data.map(row => headers.map(h => JSON.stringify(row[h] ?? '')).join(','));
  const csv = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  a.click(); URL.revokeObjectURL(url);
}

function exportSalesReport(sales: { createdAt: number; total: number; subtotal: number; discountAmount: number; paymentMethod: string; createdBy: string; items: { name: string; quantity: number; price: number }[] }[], filename: string) {
  const rows = sales.flatMap(s =>
    s.items.map(i => ({
      Date: format(s.createdAt, 'dd/MM/yyyy HH:mm'),
      SaleId: String(s.createdAt),
      Item: i.name,
      Qty: i.quantity,
      Price: i.price,
      Subtotal: i.price * i.quantity,
      PaymentMethod: s.paymentMethod,
      StaffName: s.createdBy,
      TotalSale: s.total,
    }))
  );
  exportCSV(rows, filename);
}

function exportStaffReport(sales: { createdAt: number; total: number; createdBy: string; isReturn?: boolean }[], filename: string) {
  const map: Record<string, { name: string; count: number; total: number }> = {};
  sales.filter(s => !s.isReturn).forEach(s => {
    const by = s.createdBy || 'unknown';
    if (!map[by]) map[by] = { name: by, count: 0, total: 0 };
    map[by].count++; map[by].total += s.total;
  });
  const rows = Object.values(map).map(d => ({
    StaffName: d.name,
    TransactionCount: d.count,
    TotalSales: d.total,
    AvgPerTransaction: d.count > 0 ? Math.round(d.total / d.count) : 0,
  }));
  exportCSV(rows, filename);
}

// ── Analysis upgrade (v3.7) pure helpers ─────────────────────
type StSaleRow = { createdAt: number; total: number; isReturn?: boolean; items: { productId: string; price: number; quantity: number; isBatch?: boolean; batchSize?: number }[] };
type StMonthRow = { key: string; label: string; revenue: number; cost: number | null; profit: number | null; orders: number };
type StQuarterRow = { key: string; label: string; revenue: number; cost: number | null; profit: number | null; orders: number };
type StCategoryRow = { name: string; value: number };
type StInsightInput = { hasHistory: boolean; revenueDeltaText: string | null; topCategory: StCategoryRow | null; topCategoryShare: number | null; categoryTotal: number; bestMonth: StMonthRow | null; bestQuarter: StQuarterRow | null; marginNow: number | null; marginPrev: number | null; canViewCosts: boolean };

function stMonthKey(ts: number): string {
  const d = new Date(ts);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

// Cost of one sale on the profitEstimate rule: current
// purchase price per product, times quantity times the batch
// factor, signed -1 for a return row. A product missing from
// the lookup (deleted) contributes 0, exactly like
// profitEstimate.
function stRowCost(sale: StSaleRow, costById: Map<string, number>): number {
  const sign = sale.isReturn ? -1 : 1;
  let cost = 0;
  for (const it of sale.items) {
    cost += sign * (costById.get(String(it.productId)) ?? 0) * it.quantity * (it.isBatch && it.batchSize ? it.batchSize : 1);
  }
  return cost;
}

// Twelve calendar months ending in the current month,
// oldest first. Empty months are real rows with 0, never
// omitted. When costById is null (no view_costs) no cost
// figure is computed at all: cost/profit stay null.
function stBucketMonths(sales: StSaleRow[], costById: Map<string, number> | null, nowMs: number): StMonthRow[] {
  const now = new Date(nowMs);
  const rows: StMonthRow[] = [];
  for (let back = 11; back >= 0; back--) {
    const start = new Date(now.getFullYear(), now.getMonth() - back, 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
    let revenue = 0;
    let cost = 0;
    let orders = 0;
    for (const s of sales) {
      if (s.createdAt < start.getTime() || s.createdAt >= end.getTime()) continue;
      revenue += s.total;
      if (!s.isReturn) orders += 1;
      if (costById) cost += stRowCost(s, costById);
    }
    const hasCost = costById !== null;
    rows.push({ key: stMonthKey(start.getTime()), label: format(start, 'MMM yyyy'), revenue, cost: hasCost ? cost : null, profit: hasCost ? revenue - cost : null, orders });
  }
  return rows;
}

// Four calendar quarters ending in the current quarter,
// oldest first. The Date constructor carries the year
// boundary: December sales fall in Q4 of their year,
// January sales in Q1 of the next.
function stBucketQuarters(sales: StSaleRow[], costById: Map<string, number> | null, nowMs: number): StQuarterRow[] {
  const now = new Date(nowMs);
  const rows: StQuarterRow[] = [];
  const thisQuarter = Math.floor(now.getMonth() / 3);
  for (let back = 3; back >= 0; back--) {
    const start = new Date(now.getFullYear(), thisQuarter * 3 - back * 3, 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 3, 1);
    let revenue = 0;
    let cost = 0;
    let orders = 0;
    for (const s of sales) {
      if (s.createdAt < start.getTime() || s.createdAt >= end.getTime()) continue;
      revenue += s.total;
      if (!s.isReturn) orders += 1;
      if (costById) cost += stRowCost(s, costById);
    }
    const hasCost = costById !== null;
    const q = Math.floor(start.getMonth() / 3) + 1;
    rows.push({ key: start.getFullYear() + '-Q' + q, label: 'Q' + q + ' ' + start.getFullYear(), revenue, cost: hasCost ? cost : null, profit: hasCost ? revenue - cost : null, orders });
  }
  return rows;
}

// Previous equal-length period for the selected range:
// month -> previous calendar month, week -> previous
// Monday-to-Sunday week, today -> yesterday. Returned as
// [startMs, endMs), end-exclusive like the range queries.
function stPrevBounds(range: string, nowMs: number): number[] {
  const now = new Date(nowMs);
  if (range === 'today') {
    const start = startOfDay(now).getTime();
    return [start - 86400000, start];
  }
  if (range === 'week') {
    const start = startOfWeek(now, { weekStartsOn: 1 }).getTime();
    return [start - 7 * 86400000, start];
  }
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
  const end = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  return [start, end];
}

// Percent change vs the previous period. A previous period
// of zero (or negative, when returns exceeded sales) shows
// the em dash, never a division by zero or infinity.
function stDeltaText(cur: number, prev: number): string | null {
  if (prev <= 0) return '—';
  const pct = ((cur - prev) / prev) * 100;
  if (pct > 0) return '▲ ' + pct.toFixed(1) + '%';
  if (pct < 0) return '▼ ' + Math.abs(pct).toFixed(1) + '%';
  return '0.0%';
}

// Margin percent. Null when profit is gated away or when
// revenue is zero or negative (undefined, not zero).
function stMarginPct(profit: number | null, revenue: number): number | null {
  if (profit === null || revenue <= 0) return null;
  return (profit / revenue) * 100;
}

function stMarginText(profit: number | null, revenue: number): string {
  const m = stMarginPct(profit, revenue);
  if (m === null) return '—';
  return m.toFixed(1) + '%';
}

// Revenue by category over the given sales, from each
// item's line revenue (price x quantity), signed -1 for
// return rows. The category comes from the CURRENT product
// record (sale items carry none); a deleted product lands
// in the unknown bucket. Sorted highest first.
function stCategoryRevenue(sales: StSaleRow[], categoryById: Map<string, string>): StCategoryRow[] {
  const acc: StCategoryRow[] = [];
  for (const s of sales) {
    const sign = s.isReturn ? -1 : 1;
    for (const it of s.items) {
      const cat = categoryById.get(String(it.productId)) ?? 'အမျိုးအစားမသိ';
      const line = sign * it.price * it.quantity;
      const ex = acc.find((row: StCategoryRow) => row.name === cat);
      if (ex) ex.value += line; else acc.push({ name: cat, value: line });
    }
  }
  acc.sort((a: StCategoryRow, b: StCategoryRow) => b.value - a.value);
  return acc;
}

// Key-insight bullets. Every bullet states only what the
// numbers show; no bullet claims causation. An empty result
// means the caller shows the honest no-data line instead.
function stInsightBullets(input: StInsightInput): string[] {
  const bullets: string[] = [];
  if (!input.hasHistory) return bullets;
  if (input.revenueDeltaText === null) {
    // History still loading: no revenue bullet yet.
  } else if (input.revenueDeltaText === '—') {
    bullets.push('ယခင်ကာလတွင် ရောင်းရငွေ မရှိသဖြင့် ယခင်ကာလနှင့် နှိုင်းယှဉ်၍ မရပါ။');
  } else {
    bullets.push('ရွေးထားသော ကာလ၏ ရောင်းရငွေ ယခင်ကာလနှင့် နှိုင်းယှဉ်လျှင် ' + input.revenueDeltaText + ' ဖြစ်သည်။');
  }
  if (input.topCategory && input.topCategory.value > 0 && input.categoryTotal > 0 && input.topCategoryShare !== null) {
    bullets.push(input.topCategory.name + ' မှ ရောင်းရငွေ အများဆုံး — ' + input.topCategoryShare + '% (' + input.topCategory.value.toLocaleString() + ' Ks)။');
  }
  if (input.bestMonth && input.bestMonth.revenue > 0) {
    bullets.push('နောက်ဆုံး ၁၂ လတွင် ' + input.bestMonth.label + '၌ ရောင်းရငွေ အများဆုံး (' + input.bestMonth.revenue.toLocaleString() + ' Ks)။');
  }
  if (input.bestQuarter && input.bestQuarter.revenue > 0) {
    bullets.push('နောက်ဆုံး ၄ သုံးလပတ်တွင် ' + input.bestQuarter.label + '၌ ရောင်းရငွေ အများဆုံး (' + input.bestQuarter.revenue.toLocaleString() + ' Ks)။');
  }
  if (input.canViewCosts && input.marginNow !== null && input.marginPrev !== null) {
    const nowText = input.marginNow.toFixed(1);
    const prevText = input.marginPrev.toFixed(1);
    if (input.marginNow > input.marginPrev) {
      bullets.push('အမြတ်နှုန်း ယခင်ကာလထက် တက်လာသည် (' + prevText + '% → ' + nowText + '%)။');
    } else if (input.marginNow < input.marginPrev) {
      bullets.push('အမြတ်နှုန်း ယခင်ကာလထက် ကျဆင်းသွားသည် (' + prevText + '% → ' + nowText + '%)။');
    } else {
      bullets.push('အမြတ်နှုန်း ယခင်ကာလနှင့် အတူတူဖြစ်သည် (' + nowText + '%)။');
    }
  }
  return bullets;
}

// ══════════════════════════════════════════════════════════════
export default function AnalysisPage() {
  const { session } = useAuth();
  const userRecord = useLiveQuery(
    async () => (session?.userId ? db.users.get(session.userId) : undefined),
    [session?.userId]
  );
  const canViewCosts = session?.role === 'admin' || (userRecord?.permissions ?? []).includes('view_costs');
  const [activeTab, setActiveTab] = useState<TabId>('sales');
  const [dateRange, setDateRange] = useState<'today' | 'week' | 'month'>('month');
  const [eodDate, setEodDate] = useState(new Date());

  const rangeStart = useMemo(() => {
    const now = new Date();
    if (dateRange === 'today') return startOfDay(now).getTime();
    if (dateRange === 'week') return startOfWeek(now, { weekStartsOn: 1 }).getTime();
    return startOfMonth(now).getTime();
  }, [dateRange]);

  const rangeEnd = useMemo(() => {
    if (dateRange === 'month') return endOfMonth(new Date()).getTime();
    return Date.now();
  }, [dateRange]);

  const sales = useLiveQuery(() =>
    db.sales.where('createdAt').between(rangeStart, rangeEnd).toArray()
  , [rangeStart, rangeEnd]);

  const allSalesThisMonth = useLiveQuery(() =>
    db.sales.where('createdAt').between(startOfMonth(new Date()).getTime(), endOfMonth(new Date()).getTime()).toArray()
  );

  const eodSales = useLiveQuery(() =>
    db.sales.where('createdAt').between(startOfMonth(eodDate).getTime(), endOfMonth(eodDate).getTime()).toArray()
  , [eodDate]);

  const eodCredits = useLiveQuery(() =>
    db.credits.where('createdAt').between(startOfMonth(eodDate).getTime(), endOfMonth(eodDate).getTime()).toArray()
  , [eodDate]);

  const products = useLiveQuery(() => db.products.toArray());

  // ── Analysis upgrade (v3.7): 12-month history ─────────────
  const historyStart = useMemo(() => {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth() - 11, 1).getTime();
  }, []);
  const historySales = useLiveQuery(() =>
    db.sales.where('createdAt').between(historyStart, Date.now()).toArray()
  , [historyStart]);
  // Current purchase-price cost lookup, built exactly like
  // profitEstimate (and skipped entirely without view_costs,
  // so no cost figure is computed for gated viewers).
  const costById = useMemo(() => {
    if (!canViewCosts) return null;
    return new Map((products || []).map(p => [String(p.id), p.cost || 0]));
  }, [products, canViewCosts]);
  // Current category per product. Sale items carry no
  // category (lib/db.ts SaleItem), so this is the only
  // source; a product deleted or re-categorised after the
  // sale is attributed as it stands today (card note).
  const categoryById = useMemo(() =>
    new Map((products || []).map(p => [String(p.id), p.category])), [products]);

  // ── Sales tab data ─────────────────────────────────────────
  const normalSales = useMemo(() =>
    (sales || []).filter(s => !(s as { isReturn?: boolean }).isReturn), [sales]);

  const monthlyTrend = useMemo(() => {
    const monthStart = startOfMonth(new Date());
    const monthEnd = endOfMonth(new Date());
    return eachDayOfInterval({ start: monthStart, end: monthEnd }).map(day => {
      const dayStart = day.getTime();
      const dayEnd = dayStart + 86400000;
      const daySales = (allSalesThisMonth || []).filter(s =>
        s.createdAt >= dayStart && s.createdAt < dayEnd && !(s as { isReturn?: boolean }).isReturn
      );
      return { date: format(day, 'd'), total: daySales.reduce((sum, s) => sum + s.total, 0) };
    });
  }, [allSalesThisMonth]);

  const categoryData = useMemo(() =>
    (products || []).reduce((acc: { name: string; value: number }[], p) => {
      const ex = acc.find(i => i.name === p.category);
      if (ex) ex.value++; else acc.push({ name: p.category, value: 1 });
      return acc;
    }, []), [products]);

  const topProducts = useMemo(() => {
    const map: Record<string, number> = {};
    normalSales.forEach(s => s.items.forEach(i => { map[i.name] = (map[i.name] || 0) + i.quantity; }));
    return Object.entries(map).map(([name, qty]) => ({ name, quantity: qty }))
      .sort((a, b) => b.quantity - a.quantity).slice(0, 5);
  }, [normalSales]);

  const totalRevenue = useMemo(() => normalSales.reduce((s, sale) => s + sale.total, 0), [normalSales]);
  const profitEstimate = useMemo(() => {
    if (!canViewCosts) return null;
    const costById = new Map((products || []).map(p => [String(p.id), p.cost || 0]));
    let revenue = 0;
    let cost = 0;
    (sales || []).forEach(s => {
      const sign = (s as { isReturn?: boolean }).isReturn ? -1 : 1;
      revenue += s.total;
      s.items.forEach(i => { cost += sign * (costById.get(String(i.productId)) ?? 0) * i.quantity * (i.isBatch && i.batchSize ? i.batchSize : 1); });
    });
    return { revenue, cost, profit: revenue - cost };
  }, [sales, products, canViewCosts]);

  // ── Break-even (v3.5) ──────────────────────────────────────
  // The fixed-cost figure lives on the settings row (see
  // lib/db.ts: AppSettings.monthlyFixedCost). The raw row is
  // read live so a value saved on another device arrives
  // through sync; an old row without the field reads as 0,
  // which is the "not entered" state.
  const settingsRow = useLiveQuery(() => db.settings.toCollection().first());
  const rawFixedCost = settingsRow?.monthlyFixedCost;
  const monthlyFixedCost = typeof rawFixedCost === 'number' && Number.isFinite(rawFixedCost) && rawFixedCost > 0 ? rawFixedCost : 0;
  // Editing the figure is a settings write, so it follows
  // the Settings privilege boundary: admin, or
  // manage_users (the same permission the /settings route
  // requires). Viewing the card needs only view_costs,
  // exactly like the profit card.
  const canEditFixedCost = session?.role === 'admin' || (userRecord?.permissions ?? []).includes('manage_users');
  const [fixedCostDraft, setFixedCostDraft] = useState('');
  useEffect(() => {
    setFixedCostDraft(monthlyFixedCost > 0 ? String(monthlyFixedCost) : '');
  }, [monthlyFixedCost]);
  const saveFixedCost = async () => {
    const text = fixedCostDraft.replace(/[,\s]/g, '');
    const parsed = text === '' ? 0 : Number(text);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setFixedCostDraft(monthlyFixedCost > 0 ? String(monthlyFixedCost) : '');
      return;
    }
    const value = Math.round(parsed);
    if (value === monthlyFixedCost) return;
    await saveSettings({ monthlyFixedCost: value });
  };
  const breakEven = useMemo(() => {
    if (!canViewCosts || !profitEstimate) return null;
    const revenue = profitEstimate.revenue;
    const variableCost = profitEstimate.cost;
    const contribution = revenue - variableCost;
    const now = new Date();
    const daysInMonth = endOfMonth(now).getDate();
    let daysInPeriod = daysInMonth;
    if (dateRange === 'today') {
      daysInPeriod = 1;
    } else if (dateRange === 'week') {
      const weekStart = startOfWeek(now, { weekStartsOn: 1 });
      daysInPeriod = Math.min(7, Math.max(1, Math.floor((startOfDay(now).getTime() - weekStart.getTime()) / 86400000) + 1));
    }
    const periodFixedCost = dateRange === 'month' ? monthlyFixedCost : monthlyFixedCost * daysInPeriod / daysInMonth;
    if (monthlyFixedCost <= 0) {
      return { state: 'no-fixed' as const, revenue, variableCost, contribution, daysInPeriod, daysInMonth, periodFixedCost, bep: null, progressPct: null, marginPct: null, shortfall: null, reached: false, projectedDate: null };
    }
    if (revenue <= 0) {
      return { state: 'no-sales' as const, revenue, variableCost, contribution, daysInPeriod, daysInMonth, periodFixedCost, bep: null, progressPct: null, marginPct: null, shortfall: null, reached: false, projectedDate: null };
    }
    if (contribution <= 0) {
      return { state: 'no-break-even' as const, revenue, variableCost, contribution, daysInPeriod, daysInMonth, periodFixedCost, bep: null, progressPct: null, marginPct: null, shortfall: null, reached: false, projectedDate: null };
    }
    const marginRatio = contribution / revenue;
    const bep = periodFixedCost / marginRatio;
    const progressPct = Math.round((revenue / bep) * 100);
    const marginPct = Math.round(((revenue - bep) / revenue) * 100);
    const reached = revenue >= bep;
    const shortfall = reached ? 0 : bep - revenue;
    let projectedDate: Date | null = null;
    if (dateRange === 'month' && !reached) {
      const monthStart = startOfMonth(now).getTime();
      const elapsedDays = Math.floor((startOfDay(now).getTime() - monthStart) / 86400000) + 1;
      const dailyPace = revenue / elapsedDays;
      if (dailyPace > 0) {
        const daysNeeded = Math.ceil(bep / dailyPace);
        projectedDate = new Date(monthStart + (daysNeeded - 1) * 86400000);
      }
    }
    return { state: 'ok' as const, revenue, variableCost, contribution, daysInPeriod, daysInMonth, periodFixedCost, bep, progressPct, marginPct, shortfall, reached, projectedDate };
  }, [canViewCosts, profitEstimate, dateRange, monthlyFixedCost]);
  const fixedCostDraftText = fixedCostDraft.replace(/[,\s]/g, '');
  const fixedCostDraftNum = fixedCostDraftText === '' ? 0 : Number(fixedCostDraftText);
  const fixedCostDraftValid = Number.isFinite(fixedCostDraftNum) && fixedCostDraftNum >= 0;
  const avgTx = normalSales.length > 0 ? Math.round(totalRevenue / normalSales.length) : 0;

  // ── Analysis upgrade (v3.7): trend / category / deltas ────
  const monthlyRows = useMemo(() =>
    stBucketMonths(historySales || [], costById, Date.now()), [historySales, costById]);
  const quarterlyRows = useMemo(() =>
    stBucketQuarters(historySales || [], costById, Date.now()), [historySales, costById]);
  const categoryRevenue = useMemo(() =>
    stCategoryRevenue(historySales || [], categoryById), [historySales, categoryById]);
  const categoryRevenueTotal = useMemo(() =>
    categoryRevenue.reduce((s, c) => s + c.value, 0), [categoryRevenue]);
  // Donut slices need positive values; a net-negative
  // category stays in the legend list below the donut.
  const categoryPieData = useMemo(() =>
    categoryRevenue.filter(c => c.value > 0), [categoryRevenue]);
  const topCategory = categoryRevenue.length > 0 ? categoryRevenue[0] : null;
  const topCategoryShare = topCategory && categoryRevenueTotal > 0
    ? Math.round((topCategory.value / categoryRevenueTotal) * 100) : null;
  const bestMonth = useMemo(() => {
    let best: StMonthRow | null = null;
    monthlyRows.forEach(r => { if (r.revenue > 0 && (!best || r.revenue > best.revenue)) best = r; });
    return best;
  }, [monthlyRows]);
  const bestQuarter = useMemo(() => {
    let best: StQuarterRow | null = null;
    quarterlyRows.forEach(r => { if (r.revenue > 0 && (!best || r.revenue > best.revenue)) best = r; });
    return best;
  }, [quarterlyRows]);
  const monthlyTotal = useMemo(() => monthlyRows.reduce((acc, r) => ({
    revenue: acc.revenue + r.revenue,
    cost: acc.cost + (r.cost ?? 0),
    profit: acc.profit + (r.profit ?? 0),
    orders: acc.orders + r.orders,
  }), { revenue: 0, cost: 0, profit: 0, orders: 0 }), [monthlyRows]);
  const prevBounds = useMemo(() => stPrevBounds(dateRange, Date.now()), [dateRange]);
  const prevTotals = useMemo(() => {
    const inPrev = (historySales || []).filter(s => s.createdAt >= prevBounds[0] && s.createdAt < prevBounds[1]);
    const prevNormal = inPrev.filter(s => !s.isReturn);
    const prevRevenue = prevNormal.reduce((s, sale) => s + sale.total, 0);
    const prevOrders = prevNormal.length;
    const prevAvg = prevOrders > 0 ? Math.round(prevRevenue / prevOrders) : 0;
    let prevProfit: number | null = null;
    let prevRevenueAll = 0;
    if (costById) {
      let prevCost = 0;
      inPrev.forEach(s => { prevRevenueAll += s.total; prevCost += stRowCost(s, costById); });
      prevProfit = prevRevenueAll - prevCost;
    }
    return { revenue: prevRevenue, orders: prevOrders, avg: prevAvg, profit: prevProfit, revenueAll: prevRevenueAll };
  }, [historySales, prevBounds, costById]);
  const revenueDeltaText = historySales === undefined ? null : stDeltaText(totalRevenue, prevTotals.revenue);
  const ordersDeltaText = historySales === undefined ? null : stDeltaText(normalSales.length, prevTotals.orders);
  const avgDeltaText = historySales === undefined ? null : stDeltaText(avgTx, prevTotals.avg);
  const marginNow = canViewCosts && profitEstimate ? stMarginPct(profitEstimate.profit, profitEstimate.revenue) : null;
  const marginPrev = canViewCosts ? stMarginPct(prevTotals.profit, prevTotals.revenueAll) : null;
  const insightBullets = useMemo(() => stInsightBullets({
    hasHistory: (historySales || []).length > 0,
    revenueDeltaText,
    topCategory,
    topCategoryShare,
    categoryTotal: categoryRevenueTotal,
    bestMonth,
    bestQuarter,
    marginNow,
    marginPrev,
    canViewCosts,
  }), [historySales, revenueDeltaText, topCategory, topCategoryShare, categoryRevenueTotal, bestMonth, bestQuarter, marginNow, marginPrev, canViewCosts]);

  const TABS: { id: TabId; label: string; icon: React.ReactNode }[] = [
    { id: 'sales', label: 'ရောင်းအား', icon: <TrendingUp size={14} /> },
    { id: 'staff', label: 'ဝန်ထမ်း', icon: <Users size={14} /> },
    { id: 'eod', label: 'နေ့ပိတ်', icon: <SunMedium size={14} /> },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display italic text-3xl md:text-4xl mb-1 text-[#2C2420]">Analysis</h1>
          <p className="opacity-40 text-[9px] font-black uppercase tracking-widest text-[#8B6B4F]">Sales Analysis</p>
        </div>
        <div className="flex items-center gap-2">
          <Calendar size={14} className="text-[#8B6B4F] shrink-0" />
          <span className="text-xs font-black uppercase tracking-widest text-[#2C2420] opacity-60">
            {format(new Date(), 'MMMM yyyy')}
          </span>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-[#2C2420]/5 p-1 rounded-2xl w-fit">
        {TABS.map(tab => (
          <button key={tab.id} onClick={() => setActiveTab(tab.id)}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl font-black uppercase tracking-widest text-[10px] transition-colors ${
              activeTab === tab.id ? 'bg-[#2C2420] text-[#FDFCF8]' : 'text-[#2C2420]/50 hover:text-[#2C2420]'
            }`}>
            {tab.icon}{tab.label}
          </button>
        ))}
      </div>

      {/* ── Tab: Sales ── */}
      {activeTab === 'sales' && (
        <div className="space-y-5">
          {/* Date range + export */}
          <div className="flex flex-wrap gap-2 items-center justify-between">
            <div className="flex gap-2 flex-wrap">
            {(['today', 'week', 'month'] as const).map(r => (
              <button key={r} onClick={() => setDateRange(r)}
                className={`px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-colors border ${
                  dateRange === r ? 'bg-[#2C2420] text-[#FDFCF8] border-[#2C2420]' : 'bg-white border-[#2C2420]/10 text-[#2C2420]/50 hover:border-[#8B6B4F]/40'
                }`}>
                {r === 'today' ? 'ယနေ့' : r === 'week' ? 'ဤရက်သတ္တပတ်' : 'ဤလ'}
              </button>
            ))}
            </div>
            <div className="flex gap-2">
              <button onClick={() => exportSalesReport(normalSales as Parameters<typeof exportSalesReport>[0], `sales-${format(new Date(), 'yyyy-MM-dd')}.csv`)}
                className="flex items-center gap-1.5 px-3 py-2 bg-white border border-[#2C2420]/10 rounded-xl text-[10px] font-black uppercase tracking-widest text-[#2C2420]/60 hover:text-[#2C2420] hover:border-[#8B6B4F]/40 transition-colors shadow-sm">
                <Download size={12} /> CSV
              </button>
              <button onClick={() => window.print()}
                className="flex items-center gap-1.5 px-3 py-2 bg-white border border-[#2C2420]/10 rounded-xl text-[10px] font-black uppercase tracking-widest text-[#2C2420]/60 hover:text-[#2C2420] hover:border-[#8B6B4F]/40 transition-colors shadow-sm">
                <Download size={12} /> Print
              </button>
            </div>
          </div>

          {/* KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 st-stats">
            <StatCard label="စုစုပေါင်းရောင်းငွေ" value={totalRevenue.toLocaleString()} unit="Ks" color="#2C2420" sub={revenueDeltaText ? revenueDeltaText + ' · အမြတ်မဟုတ် — ရောင်းရငွေ စုစုပေါင်း' : 'အမြတ်မဟုတ် — ရောင်းရငွေ စုစုပေါင်း'} />
            <StatCard label="ရောင်းကြိမ်" value={normalSales.length} unit="ကြိမ်" sub={ordersDeltaText ?? undefined} />
            <StatCard label="ပျမ်းမျှ" value={avgTx.toLocaleString()} unit="Ks/ကြိမ်" color="#8B6B4F" sub={avgDeltaText ?? undefined} />
            <StatCard label="စာရင်းထဲ ပစ္စည်းမျိုး" value={products?.length || 0} unit="မျိုး" color="#C5A880" />
          </div>

          {canViewCosts && profitEstimate && (
            <div className="bg-white p-5 rounded-2xl border border-[#2C2420]/10 shadow-sm">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-1">ခန့်မှန်း အမြတ် (ရွေးထားသော ကာလ)</div>
                  <div className="font-mono font-black text-2xl text-[#2C2420]">{profitEstimate.profit.toLocaleString()} <span className="text-sm">Ks</span></div>
                  <div className="text-[9px] font-bold mt-1 opacity-50">ခန့်မှန်းခြေ — လက်ရှိ ဝယ်ဈေးဖြင့် တွက်သည် · အကြွေးရောင်း မပါ · Return များ နှုတ်ပြီး တွက်သည်</div>
                </div>
                <div className="text-right text-xs font-bold opacity-60">
                  <div>ရောင်းရငွေ {profitEstimate.revenue.toLocaleString()} Ks</div>
                  <div>ကုန်ကျစရိတ် {profitEstimate.cost.toLocaleString()} Ks</div>
                </div>
              </div>
            </div>
          )}

          {canViewCosts && breakEven && (
            <div className="bg-white p-5 rounded-2xl border border-[#2C2420]/10 shadow-sm">
              <div className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-1">အရှုံးအမြတ် ညီမျှသည့် အမှတ် (ရွေးထားသော ကာလ)</div>
              {breakEven.state === 'no-fixed' && (
                <p className="text-xs font-bold opacity-60">ပုံသေကုန်ကျစရိတ် မထည့်ရသေးပါ — ဆိုင်ငှားခ၊ လစာ စသည့် တစ်လလျှင် ပေးရသော ကုန်ကျစရိတ် စုစုပေါင်းကို အောက်တွင် ထည့်မှ အရှုံးအမြတ် ညီမျှသည့် အမှတ်ကို တွက်နိုင်မည်။</p>
              )}
              {breakEven.state === 'no-sales' && (
                <div className="space-y-1">
                  <p className="text-xs font-bold opacity-60">ဤကာလတွင် အသားတင် ရောင်းရငွေ မရှိပါ — ရောင်းမှု မရှိသေးခြင်း သို့မဟုတ် ပြန်အမ်းငွေ များနေခြင်း ဖြစ်နိုင်ပါသည်။</p>
                  <p className="text-xs font-bold opacity-60">ဤကာလ ပုံသေကုန်ကျစရိတ် {Math.round(breakEven.periodFixedCost).toLocaleString()} Ks</p>
                </div>
              )}
              {breakEven.state === 'no-break-even' && (
                <div className="space-y-1">
                  <p className="text-xs font-bold opacity-60">လက်ရှိ ဈေးနှုန်းနှင့် ကုန်ကျစရိတ်ဖြင့် အရှုံးအမြတ် ညီမျှသည့် အမှတ် မရှိပါ — ရောင်းရငွေ ထက် ကုန်ကျစရိတ် များနေပါသည်။</p>
                  <div className="flex items-center justify-between gap-3 text-xs font-bold opacity-60">
                    <span>ရောင်းရငွေ</span>
                    <span className="font-mono">{breakEven.revenue.toLocaleString()} Ks</span>
                  </div>
                  <div className="flex items-center justify-between gap-3 text-xs font-bold opacity-60">
                    <span>ကုန်ကျစရိတ် (ခန့်မှန်း)</span>
                    <span className="font-mono">{breakEven.variableCost.toLocaleString()} Ks</span>
                  </div>
                  <div className="flex items-center justify-between gap-3 text-xs font-bold opacity-60">
                    <span>ပံ့ပိုးမှု</span>
                    <span className="font-mono">{breakEven.contribution.toLocaleString()} Ks</span>
                  </div>
                </div>
              )}
              {breakEven.state === 'ok' && breakEven.bep !== null && breakEven.progressPct !== null && breakEven.marginPct !== null && (
                <div className="space-y-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-1">လိုအပ်သော ရောင်းရငွေ</div>
                      <div className="font-mono font-black text-2xl text-[#2C2420]">{Math.round(breakEven.bep).toLocaleString()} <span className="text-sm">Ks</span></div>
                      {dateRange === 'month' ? (
                        <div className="text-[9px] font-bold mt-1 opacity-50">တစ်လ ပုံသေကုန်ကျစရိတ် {monthlyFixedCost.toLocaleString()} Ks</div>
                      ) : (
                        <div className="text-[9px] font-bold mt-1 opacity-50">ဤကာလ ပုံသေကုန်ကျစရိတ် {Math.round(breakEven.periodFixedCost).toLocaleString()} Ks · တစ်လ {monthlyFixedCost.toLocaleString()} Ks × {breakEven.daysInPeriod} ရက် / {breakEven.daysInMonth} ရက်</div>
                      )}
                    </div>
                    <div className="text-left sm:text-right text-xs font-bold opacity-60 space-y-0.5">
                      <div>ရောင်းရငွေ {breakEven.revenue.toLocaleString()} Ks</div>
                      <div>ကုန်ကျစရိတ် (ခန့်မှန်း) {breakEven.variableCost.toLocaleString()} Ks</div>
                      <div>ပံ့ပိုးမှု {breakEven.contribution.toLocaleString()} Ks ({Math.round((breakEven.contribution / breakEven.revenue) * 100)}%)</div>
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] font-black mb-1">
                      <span>ရောက်ရှိမှု</span>
                      <span>{breakEven.progressPct}%</span>
                    </div>
                    <div className="h-2 rounded-full overflow-hidden bg-[#2C2420]/10">
                      <div className="h-full rounded-full bg-[#8B6B4F]" style={{ width: Math.min(100, Math.max(0, breakEven.progressPct)) + '%' }} />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-3 text-xs font-bold opacity-60">
                      <span>လုံခြုံမှု အတိုင်းအတာ</span>
                      <span className="font-mono">{breakEven.marginPct}%</span>
                    </div>
                    {!breakEven.reached && breakEven.shortfall !== null && (
                      <div className="flex items-center justify-between gap-3 text-xs font-bold opacity-60">
                        <span>လိုအပ်နေသေးသော ရောင်းရငွေ</span>
                        <span className="font-mono">{Math.round(breakEven.shortfall).toLocaleString()} Ks</span>
                      </div>
                    )}
                  </div>
                  {breakEven.reached ? (
                    <p className="text-[11px] font-bold opacity-60">အရှုံးအမြတ် ညီမျှသည့် အမှတ်ကို ရောက်ရှိနေပါပြီ။</p>
                  ) : dateRange === 'month' && breakEven.projectedDate ? (
                    <p className="text-[11px] font-bold opacity-60">{format(breakEven.projectedDate, 'dd/MM/yyyy')} ခန့်တွင် ညီမျှမည် — ယခုအရှိန်အတိုင်း ခန့်မှန်းထားခြင်းသာ ဖြစ်သည်။</p>
                  ) : null}
                </div>
              )}
              <div className="mt-4 pt-4 border-t border-[#2C2420]/5 space-y-2">
                <label className="text-[9px] font-black uppercase tracking-widest opacity-40">တစ်လ ပုံသေကုန်ကျစရိတ် (Ks/လ)</label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text" inputMode="numeric" pattern="[0-9]*"
                    value={fixedCostDraft}
                    disabled={!canEditFixedCost}
                    onChange={e => setFixedCostDraft(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.currentTarget.blur(); void saveFixedCost(); } }}
                    placeholder="ဥပမာ 500000"
                    className="min-w-0 flex-1 bg-white border border-[#2C2420]/10 rounded-xl py-2 px-3 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-[#8B6B4F]/20 disabled:opacity-40"
                  />
                  <button
                    onClick={() => void saveFixedCost()}
                    disabled={!canEditFixedCost || !fixedCostDraftValid || Math.round(fixedCostDraftNum) === monthlyFixedCost}
                    className="px-3 py-2 bg-[#2C2420] text-[#FDFCF8] rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-[#8B6B4F] transition-colors disabled:opacity-40 shrink-0"
                  >
                    သိမ်းမည်
                  </button>
                </div>
                <p className="text-[9px] font-bold opacity-50">ဆိုင်ငှားခ၊ လစာ စသည့် ရောင်းအားနှင့် မပြောင်းသော ကုန်ကျစရိတ်များ။</p>
                {!canEditFixedCost && (
                  <p className="text-[9px] font-bold opacity-50">ပြင်ရန် Admin ခွင့်ပြုချက် လိုအပ်ပါသည်။</p>
                )}
              </div>
              <div className="text-[9px] font-bold mt-3 opacity-50">ခန့်မှန်းခြေ — ကုန်ကျစရိတ်ကို လက်ရှိ ဝယ်ဈေးဖြင့် တွက်သည် (အမြတ်ခန့်မှန်းကတ်နှင့် အတူတူ)။</div>
            </div>
          )}

          {/* Key insights (v3.7) */}
          <div className="bg-white p-5 rounded-2xl border border-[#2C2420]/10 shadow-sm">
            <div className="flex items-center gap-2 mb-5">
              <div className="p-2 bg-[#2C2420]/5 rounded-xl text-[#2C2420]"><TrendingUp size={16} /></div>
              <h3 className="font-display italic text-lg">အဓိက အချက်အလက်များ</h3>
            </div>
            {insightBullets.length === 0 ? (
              <p className="text-xs font-bold opacity-60">ဒေတာ မရှိသေးပါ — POS မှာ ရောင်းပြီးမှ ဤနေရာတွင် ပေါ်မည်။</p>
            ) : (
              <ul className="space-y-1.5">
                {insightBullets.map((b, i) => (
                  <li key={i} className="text-xs font-bold opacity-60">• {b}</li>
                ))}
              </ul>
            )}
          </div>

          {/* 12-month trend + revenue by category (v3.7) */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <div className="lg:col-span-2 bg-white p-5 rounded-2xl border border-[#2C2420]/10 shadow-sm">
              <div className="flex items-center gap-2 mb-5">
                <div className="p-2 bg-[#2C2420]/5 rounded-xl text-[#2C2420]"><TrendingUp size={16} /></div>
                <h3 className="font-display italic text-lg">{canViewCosts ? 'နောက်ဆုံး ၁၂ လ ရောင်းအားနှင့် ခန့်မှန်း အမြတ်' : 'နောက်ဆုံး ၁၂ လ ရောင်းအား'}</h3>
              </div>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={monthlyRows}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(44,36,32,0.05)" />
                    <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fontSize: 9, fontWeight: 900, opacity: 0.4 }} />
                    <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 9, fontWeight: 900, opacity: 0.4 }}
                      tickFormatter={v => v >= 1000 ? (v / 1000).toFixed(0) + 'k' : String(v)} />
                    <Tooltip contentStyle={{ backgroundColor: '#2C2420', border: 'none', borderRadius: '12px', color: '#FDFCF8', fontSize: 11 }}
                      formatter={(v: number | undefined) => [(v ?? 0).toLocaleString() + ' Ks']} />
                    <Legend />
                    <Line type="monotone" dataKey="revenue" name="ရောင်းရငွေ" stroke="#8B6B4F" strokeWidth={2} dot={false} />
                    {canViewCosts && <Line type="monotone" dataKey="profit" name="ခန့်မှန်း အမြတ်" stroke="#2C2420" strokeWidth={2} dot={false} />}
                  </LineChart>
                </ResponsiveContainer>
              </div>
              {canViewCosts && (
                <p className="text-[9px] font-bold mt-3 opacity-50">ခန့်မှန်းခြေ — လက်ရှိ ဝယ်ဈေးဖြင့် တွက်သည် · Return များ နှုတ်ပြီး တွက်သည်</p>
              )}
            </div>

            <div className="bg-white p-5 rounded-2xl border border-[#2C2420]/10 shadow-sm">
              <div className="flex items-center gap-2 mb-5">
                <div className="p-2 bg-[#8B6B4F]/10 rounded-xl text-[#8B6B4F]"><PieIcon size={16} /></div>
                <h3 className="font-display italic text-lg">အမျိုးအစားအလိုက် ရောင်းရငွေ (နောက်ဆုံး ၁၂ လ)</h3>
              </div>
              {categoryPieData.length === 0 ? (
                <div className="py-12 text-center opacity-20 italic font-display text-xl">ဒေတာ မရှိသေးပါ</div>
              ) : (
                <div className="h-40">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={categoryPieData} cx="50%" cy="50%" innerRadius={45} outerRadius={65} paddingAngle={6} dataKey="value">
                        {categoryPieData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                      </Pie>
                      <Tooltip contentStyle={{ backgroundColor: '#2C2420', border: 'none', borderRadius: '12px', color: '#FDFCF8', fontSize: 11 }}
                        formatter={(v: number | undefined) => [(v ?? 0).toLocaleString() + ' Ks']} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
              <div className="mt-3 space-y-1.5">
                {categoryRevenue.map((cat, i) => (
                  <div key={cat.name} className="flex items-center justify-between">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: COLORS[i % COLORS.length] }} />
                      <span className="text-[10px] font-black opacity-50 truncate max-w-[100px]">{cat.name}</span>
                    </div>
                    <span className="font-mono font-black text-xs whitespace-nowrap">{categoryRevenueTotal > 0 ? Math.round((cat.value / categoryRevenueTotal) * 100) : 0}% · {cat.value.toLocaleString()} Ks</span>
                  </div>
                ))}
              </div>
              <p className="text-[9px] font-bold mt-3 opacity-50">အမျိုးအစားကို လက်ရှိ ပစ္စည်းမှတ်တမ်းအတိုင်း တွက်သည် — ရောင်းပြီးမှ အမျိုးအစား ပြောင်းခဲ့လျှင် အသစ်အတိုင်း ပါမည်။ ဖျက်ထားသော ပစ္စည်းများ 'အမျိုးအစားမသိ' တွင် ပါမည်။</p>
            </div>
          </div>

          {/* Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Monthly trend */}
            <div className="lg:col-span-2 bg-white p-5 rounded-2xl border border-[#2C2420]/10 shadow-sm">
              <div className="flex items-center gap-2 mb-5">
                <div className="p-2 bg-[#2C2420]/5 rounded-xl text-[#2C2420]"><TrendingUp size={16} /></div>
                <h3 className="font-display italic text-lg">ဤလ၏ နေ့စဉ် ရောင်းအား (ရက်ရွေးချယ်မှုနှင့် မသက်ဆိုင်)</h3>
              </div>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={monthlyTrend}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(44,36,32,0.05)" />
                    <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fontSize: 9, fontWeight: 900, opacity: 0.4 }} />
                    <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 9, fontWeight: 900, opacity: 0.4 }}
                      tickFormatter={v => v >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v)} />
                    <Tooltip contentStyle={{ backgroundColor: '#2C2420', border: 'none', borderRadius: '12px', color: '#FDFCF8', fontSize: 11 }}
                      formatter={(v: number | undefined) => [`${(v ?? 0).toLocaleString()} Ks`]} />
                    <Bar dataKey="total" fill="#8B6B4F" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Category pie */}
            <div className="bg-white p-5 rounded-2xl border border-[#2C2420]/10 shadow-sm">
              <div className="flex items-center gap-2 mb-5">
                <div className="p-2 bg-[#8B6B4F]/10 rounded-xl text-[#8B6B4F]"><PieIcon size={16} /></div>
                <h3 className="font-display italic text-lg">ပစ္စည်းစာရင်းထဲ အမျိုးအစားအလိုက် အရေအတွက်</h3>
              </div>
              <div className="h-40">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={categoryData} cx="50%" cy="50%" innerRadius={45} outerRadius={65} paddingAngle={6} dataKey="value">
                      {categoryData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                    </Pie>
                    <Tooltip contentStyle={{ backgroundColor: '#2C2420', border: 'none', borderRadius: '12px', color: '#FDFCF8', fontSize: 11 }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-3 space-y-1.5">
                {categoryData.length > 4 && (<div className="text-[10px] font-bold opacity-50">နောက် {categoryData.length - 4} မျိုး ရှိသေးသည်</div>)}
                {categoryData.slice(0, 4).map((cat, i) => (
                  <div key={cat.name} className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: COLORS[i % COLORS.length] }} />
                      <span className="text-[10px] font-black opacity-50 truncate max-w-[100px]">{cat.name}</span>
                    </div>
                    <span className="font-mono font-black text-xs">{cat.value}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Quarterly performance (v3.7) */}
          <div className="bg-white p-5 rounded-2xl border border-[#2C2420]/10 shadow-sm">
            <div className="flex items-center gap-2 mb-5">
              <div className="p-2 bg-[#2C2420]/5 rounded-xl text-[#2C2420]"><BarChart2 size={16} /></div>
              <h3 className="font-display italic text-lg">သုံးလပတ် စွမ်းဆောင်ရည် (နောက်ဆုံး ၄ သုံးလပတ်)</h3>
            </div>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={quarterlyRows}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(44,36,32,0.05)" />
                  <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fontSize: 9, fontWeight: 900, opacity: 0.4 }} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 9, fontWeight: 900, opacity: 0.4 }}
                    tickFormatter={v => v >= 1000 ? (v / 1000).toFixed(0) + 'k' : String(v)} />
                  <Tooltip contentStyle={{ backgroundColor: '#2C2420', border: 'none', borderRadius: '12px', color: '#FDFCF8', fontSize: 11 }}
                    formatter={(v: number | undefined) => [(v ?? 0).toLocaleString() + ' Ks']} />
                  <Legend />
                  <Bar dataKey="revenue" name="ရောင်းရငွေ" fill="#8B6B4F" radius={[3, 3, 0, 0]} />
                  {canViewCosts && <Line type="monotone" dataKey="profit" name="ခန့်မှန်း အမြတ်" stroke="#2C2420" strokeWidth={2} dot={false} />}
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            {canViewCosts && (
              <p className="text-[9px] font-bold mt-3 opacity-50">ခန့်မှန်းခြေ — လက်ရှိ ဝယ်ဈေးဖြင့် တွက်သည် · Return များ နှုတ်ပြီး တွက်သည်</p>
            )}
          </div>

          {/* Monthly summary table (v3.7) */}
          <div className="bg-white p-5 rounded-2xl border border-[#2C2420]/10 shadow-sm">
            <div className="flex items-center gap-2 mb-5">
              <div className="p-2 bg-[#2C2420]/5 rounded-xl text-[#2C2420]"><Calendar size={16} /></div>
              <h3 className="font-display italic text-lg">လစဉ် အကျဉ်းချုပ် (နောက်ဆုံး ၁၂ လ)</h3>
            </div>
            <div className="st-analysis-scroll-hint hidden items-center justify-between gap-2 pb-2 text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}><span>ဘေးတိုက် ရွှေ့၍ ကြည့်နိုင်သည်</span><span aria-hidden="true">→</span></div>
            <div className="overflow-x-auto st-analysis-scroll">
              <table className="w-full min-w-[560px]">
                <thead>
                  <tr className="text-left">
                    <th className="py-2 px-3 text-[10px] font-black uppercase tracking-widest opacity-40">လ</th>
                    <th className="py-2 px-3 text-right text-[10px] font-black uppercase tracking-widest opacity-40">ရောင်းရငွေ (Ks)</th>
                    {canViewCosts && (
                      <>
                        <th className="py-2 px-3 text-right text-[10px] font-black uppercase tracking-widest opacity-40">ခန့်မှန်း အမြတ် (Ks)</th>
                        <th className="py-2 px-3 text-right text-[10px] font-black uppercase tracking-widest opacity-40">အမြတ်နှုန်း</th>
                      </>
                    )}
                    <th className="py-2 px-3 text-right text-[10px] font-black uppercase tracking-widest opacity-40">ရောင်းကြိမ်</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2C2420]/5">
                  {monthlyRows.map(row => (
                    <tr key={row.key}>
                      <td className="py-2 px-3 text-xs font-bold">{row.label}</td>
                      <td className="py-2 px-3 text-right font-mono text-xs font-bold">{row.revenue.toLocaleString()}</td>
                      {canViewCosts && (
                        <>
                          <td className="py-2 px-3 text-right font-mono text-xs font-bold">{(row.profit ?? 0).toLocaleString()}</td>
                          <td className="py-2 px-3 text-right font-mono text-xs font-bold">{stMarginText(row.profit, row.revenue)}</td>
                        </>
                      )}
                      <td className="py-2 px-3 text-right font-mono text-xs font-bold">{row.orders}</td>
                    </tr>
                  ))}
                  <tr className="bg-[#2C2420]/5">
                    <td className="py-2 px-3 text-xs font-black">စုစုပေါင်း</td>
                    <td className="py-2 px-3 text-right font-mono text-xs font-black">{monthlyTotal.revenue.toLocaleString()}</td>
                    {canViewCosts && (
                      <>
                        <td className="py-2 px-3 text-right font-mono text-xs font-black">{monthlyTotal.profit.toLocaleString()}</td>
                        <td className="py-2 px-3 text-right font-mono text-xs font-black">{stMarginText(monthlyTotal.profit, monthlyTotal.revenue)}</td>
                      </>
                    )}
                    <td className="py-2 px-3 text-right font-mono text-xs font-black">{monthlyTotal.orders}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            {canViewCosts && (
              <p className="text-[9px] font-bold mt-3 opacity-50">ခန့်မှန်းခြေ — လက်ရှိ ဝယ်ဈေးဖြင့် တွက်သည် · Return များ နှုတ်ပြီး တွက်သည်</p>
            )}
          </div>

          {/* Top products */}
          <div className="bg-white p-5 rounded-2xl border border-[#2C2420]/10 shadow-sm">
            <div className="flex items-center gap-2 mb-5">
              <div className="p-2 bg-[#C5A880]/10 rounded-xl text-[#C5A880]"><Trophy size={16} /></div>
              <h3 className="font-display italic text-lg">အရောင်းရဆုံး ပစ္စည်းများ</h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
              {topProducts.map((p, i) => (
                <div key={p.name} className="bg-[#2C2420]/5 rounded-2xl p-4 relative overflow-hidden group hover:bg-[#2C2420] transition-all duration-300">
                  <div className="absolute -right-2 -bottom-4 text-6xl font-display italic opacity-5 group-hover:opacity-10 text-[#FDFCF8]">{i + 1}</div>
                  <div className="relative">
                    <div className="text-[8px] uppercase font-black opacity-40 mb-1 group-hover:text-[#C5A880]/60 group-hover:opacity-100">#{i + 1}</div>
                    <div className="font-bold text-xs mb-3 line-clamp-2 group-hover:text-[#FDFCF8]">{p.name}</div>
                    <div className="font-mono font-black text-2xl text-[#8B6B4F] group-hover:text-[#C5A880]">{p.quantity}</div>
                    <div className="text-[8px] opacity-40 group-hover:text-[#FDFCF8]/40 font-black">ခု</div>
                  </div>
                </div>
              ))}
              {topProducts.length === 0 && (
                <div className="col-span-5 py-12 text-center opacity-20 italic font-display text-xl">ဒေတာ မရှိသေးပါ<div className="text-xs not-italic font-bold mt-2">ရောင်းမှု မရှိသေးပါ — POS မှာ ရောင်းပြီးမှ ဤနေရာတွင် ပေါ်မည်။</div></div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Tab: Staff ── */}
      {activeTab === 'staff' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2 items-center justify-between">
            <div className="flex gap-2">
            {(['today', 'week', 'month'] as const).map(r => (
              <button key={r} onClick={() => setDateRange(r)}
                className={`px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-colors border ${
                  dateRange === r ? 'bg-[#2C2420] text-[#FDFCF8] border-[#2C2420]' : 'bg-white border-[#2C2420]/10 text-[#2C2420]/50'
                }`}>
                {r === 'today' ? 'ယနေ့' : r === 'week' ? 'ဤရက်သတ္တပတ်' : 'ဤလ'}
              </button>
            ))}
            </div>
            <button onClick={() => exportStaffReport(sales as Parameters<typeof exportStaffReport>[0], `staff-${format(new Date(), 'yyyy-MM-dd')}.csv`)}
              className="flex items-center gap-1.5 px-3 py-2 bg-white border border-[#2C2420]/10 rounded-xl text-[10px] font-black uppercase tracking-widest text-[#2C2420]/60 hover:text-[#2C2420] hover:border-[#8B6B4F]/40 transition-colors shadow-sm">
              <Download size={12} /> Staff CSV
            </button>
          </div>
          <StaffAnalysis sales={sales} />
        </div>
      )}

      {/* ── Tab: EOD ── */}
      {activeTab === 'eod' && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <label className="text-[9px] font-black uppercase tracking-widest opacity-40">ရက်စွဲ</label>
            <input type="date" value={format(eodDate, 'yyyy-MM-dd')}
              onChange={e => setEodDate(e.target.value ? new Date(e.target.value) : new Date())}
              className="bg-white border border-[#2C2420]/10 rounded-xl py-2 px-3 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-[#8B6B4F]/20" />
          </div>
          <EodSummary sales={eodSales} credits={eodCredits} date={eodDate} />
        </div>
      )}
    </div>
  );
}
