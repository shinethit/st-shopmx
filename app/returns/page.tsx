'use client';

import React, { useState, useMemo } from 'react';
import { db, type Sale, type SaleItem, type Product, getActiveCashSessionId } from '@/lib/db';
import { printSaleReprint, printRefundDocument } from '@/lib/print';
import { roundQty, formatQty, expandDeductions } from '@/lib/stock';
import { DEFAULT_MODULES } from '@/lib/modules';
import { useLiveQuery } from 'dexie-react-hooks';
import { format } from 'date-fns';
import { RotateCcw, Search, X, AlertTriangle, CheckCircle, Trash2, Printer } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';

export default function ReturnsPage() {
  const { session } = useAuth();
  const canDeleteSales = session?.role === 'admin' || (session?.permissions ?? []).includes('delete_sales');
  const [search, setSearch] = useState('');
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [returnItems, setReturnItems] = useState<Record<string, number>>({});
  const [returnReason, setReturnReason] = useState('');
  const [restockItems, setRestockItems] = useState(true);
  const [done, setDone] = useState(false);
  const [refundAmount, setRefundAmount] = useState(0);
  // Refund method (v2.7): chosen at return time, defaulting to the
  // original sale's method. The return row stores it as paymentMethod
  // (the cash-effect channel) + refundMethod, preserving the original
  // in originalPaymentMethod.
  const [refundMethod, setRefundMethod] = useState<'cash' | 'kpay' | 'card'>('cash');
  const [lastRefund, setLastRefund] = useState<null | { items: SaleItem[]; amount: number; method: string; originalMethod?: string; originalSaleRef?: string; reason: string; pointsReversed: number }>(null);
  // Standalone refunds (v2.7 section 7): movement-only, no sale.
  const [showStandalone, setShowStandalone] = useState(false);
  const [standaloneAmount, setStandaloneAmount] = useState('');
  const [standaloneMethod, setStandaloneMethod] = useState<'cash' | 'kpay' | 'card'>('cash');
  const [standaloneReason, setStandaloneReason] = useState('');
  const [standaloneCustomer, setStandaloneCustomer] = useState('');
  const cashMovements = useLiveQuery(() => db.cashMovements.orderBy('createdAt').reverse().toArray());
  const standaloneRefunds = useMemo(() => (cashMovements || []).filter(m => m.type === 'refund' && !m.creditId), [cashMovements]);

  const allProducts = useLiveQuery(() => db.products.toArray());

  const settings = useLiveQuery(() => db.settings.toCollection().first());
  const modules = settings?.modules ?? DEFAULT_MODULES;

  // Line identity (v2.1 §C.2): plain lines keep lineKey == productId,
  // so pre-2.1 records stay valid; modified lines use the stored lineKey.
  const lineKeyOf = (item: SaleItem): string => String(item.lineKey ?? item.productId);
  const methodLabel = (m: string) => m === 'cash' ? 'ငွေသား' : m === 'kpay' ? 'KPay' : 'ကတ်';

  const recentSales = useLiveQuery(() =>
    db.sales.where('createdAt').aboveOrEqual(Date.now() - 30 * 24 * 60 * 60 * 1000).reverse().toArray()
  );

  const allReturns = useLiveQuery(() =>
    db.sales.filter(s => (s as Sale & { isReturn?: boolean }).isReturn === true).toArray()
  );

  const filteredSales = useMemo(() => {
    const sales = (recentSales || []).filter(s => !(s as Sale & { isReturn?: boolean }).isReturn);
    if (!search) return sales;
    const s = search.toLowerCase();
    return sales.filter(sale =>
      String(sale.id ?? '').toLowerCase().includes(s) ||
      sale.createdBy?.toLowerCase().includes(s) ||
      (sale.customerName ?? '').toLowerCase().includes(s) ||
      sale.total.toLocaleString().includes(s) ||
      String(sale.total).includes(s) ||
      sale.items.some(i => i.name.toLowerCase().includes(s))
    );
  }, [recentSales, search]);

  const openReturn = (sale: Sale) => {
    setSelectedSale(sale);
    const defaults: Record<string, number> = {};
    sale.items.forEach(i => { defaults[lineKeyOf(i)] = 0; });
    setReturnItems(defaults);
    setReturnReason('');
    setRefundMethod(sale.paymentMethod);
    setLastRefund(null);
    setDone(false);
    setRefundAmount(0);
  };

  const closeModal = () => {
    setSelectedSale(null);
    setDone(false);
    setReturnItems({});
    setReturnReason('');
    setRefundAmount(0);
    setRefundMethod('cash');
    setLastRefund(null);
  };

  // All lines stock-exempt (v2.7 section 8): the restock toggle
  // is meaningless and hidden with a note instead.
  const allStockExempt = selectedSale ? selectedSale.items.every(i => String(i.productId ?? '').startsWith('svc_') || (i.recipeSnapshot ?? []).length > 0 || allProducts?.find(p => String(p.id) === String(i.isBatch ? String(i.productId).replace('_batch', '') : i.productId))?.isService === true) : false;

  const calcRefund = (items: Record<string, number>) => {
    if (!selectedSale) return 0;
    const ratio = selectedSale.items.reduce((s, item) => {
      return s + ((item.price - item.discountAmount) * (items[lineKeyOf(item)] || 0));
    }, 0);
    const discountRatio = selectedSale.subtotal > 0 ? selectedSale.total / selectedSale.subtotal : 1;
    return Math.round(ratio * discountRatio);
  };

  const updateReturnQty = (lineKey: string, qty: number) => {
    const original = selectedSale?.items.find(i => lineKeyOf(i) === lineKey);
    const already = (selectedSale?.returnedItems ?? {})[lineKey] || 0;
    const remaining = Math.max(0, (original?.quantity || 0) - already);
    // Service fix (v2.7 section 8.1): decimal svc_ quantities
    // are silently floored when Units is OFF. Service lines ALWAYS
    // use roundQty, keyed off the LINE itself (the svc_ lookup
    // returns undefined) — the Units module is irrelevant here.
    const isServiceLine = String(original?.productId ?? '').startsWith('svc_') || original?.area != null || allProducts?.find(p => String(p.id) === String(original?.isBatch ? String(original.productId).replace('_batch', '') : original?.productId))?.isService === true;
    const next = { ...returnItems, [lineKey]: Math.min(remaining, Math.max(0, isServiceLine ? roundQty(qty) : (modules.units ? roundQty(qty) : Math.floor(qty)))) };
    setReturnItems(next);
    setRefundAmount(calcRefund(next));
  };

  // မှားရောင်းမိတာ — ဘောင်ချာ လုံးဝဖျက်မည်
  // v2.7 section 3.6: a sale that already had a partial return must
  // restock and reverse ONLY the not-yet-returned share. Deleting
  // with the old full amounts double-subtracted. Prior returns stay
  // recorded; only the remainder is reversed here.
  const handleDeleteSale = async (sale: Sale) => {
    const returned = sale.returnedItems ?? {};
    const hasPriorReturns = Object.values(returned).some(q => q > 0);
    if (!confirm(`ဘောင်ချာကို လုံးဝဖျက်မည်လား?\n${sale.total.toLocaleString()} Ks — Stock နှင့် ပါဝင်ပစ္စည်း ပြန်တိုးပေးမည်။ Return တွင် ပါဝင်ပစ္စည်း ပြန်မတိုးပါ။${hasPriorReturns ? '\nယခင် Return များ မှတ်တမ်းအတိုင်း ကျန်ပြီး၊ မပြန်ရသေးသော အစိတ်အပိုင်းကိုသာ ပြန်နုတ်ပါမည်။' : '' }`)) return;
    const remainingItems = sale.items.map(i => ({ ...i, quantity: Math.max(0, roundQty(i.quantity - (returned[lineKeyOf(i)] || 0))) })).filter(i => i.quantity > 0);
    // Delete restores BOTH own stock and recipe ingredients (§B.8
    // asymmetry: a partial return does NOT restore ingredients).
    // Lines with a recipeSnapshot expand the snapshot; lines without
    // one (pre-2.1 sales) take the own-stock path.
    const needs = expandDeductions(remainingItems, (id: string) => allProducts?.find((p: Product) => String(p.id) === String(id)));
    for (const need of needs) {
      const p = await db.products.get(need.productId);
      if (p && !p.isService) { await db.products.update(need.productId, { stock: roundQty(p.stock + need.amount) }); try { const m = await import('@/lib/sync'); await m.recordStockDelta(String(need.productId), need.amount, p.stock); } catch { /* absolute-value outbox entry already queued */ } }
    }
    if (sale.customerId) {
      const cust = await db.customers.get(sale.customerId);
      if (cust) {
        const remainingRatio = remainingItems.reduce((s, item) => s + ((item.price - item.discountAmount) * item.quantity), 0);
        const discountRatio = sale.subtotal > 0 ? sale.total / sale.subtotal : 1;
        const remainingRefund = Math.round(remainingRatio * discountRatio);
        const pointsToReverse = sale.total > 0 ? Math.round((sale.pointsEarned || 0) * remainingRefund / sale.total) : 0;
        await db.customers.update(sale.customerId, {
          points: Math.max(0, cust.points - pointsToReverse),
          totalSpent: Math.max(0, cust.totalSpent - remainingRefund),
        });
      }
    }
    await db.sales.delete(sale.id!);
  };

  // v2.7: the whole return commits in ONE Dexie transaction
  // (return row + returnedItems merge + restock + customer reversal),
  // re-reading the original sale inside it — a mid-handler failure
  // can no longer commit the row without the merge. Reason is
  // REQUIRED (DQ-1). The return row stores paymentMethod = the
  // CHOSEN refund channel (the single cash-effect channel) with the
  // original preserved, and taxAmount/discountType fixed to the
  // zeroed values (the spread inherited the originals). NO
  // cashMovements row and NO expense row is written for a
  // sale-attached refund. Sync-delta bookkeeping runs AFTER commit:
  // it touches syncQueue, which is outside the transaction scope.
  // Points/totalSpent reversal is NEVER gated by the loyalty module
  // (history correction); redeemed points are NOT restored (DQ-11).
  const handleReturn = async () => {
    if (!selectedSale?.id) return;
    const reason = returnReason.trim();
    if (!reason) return alert('အကြောင်းရင်း ဖြည့်ပါ');
    if (reason === 'အခြား') return alert('အခြား အကြောင်းရင်းကို အသေးစိတ် ရေးပါ');
    // Cap each line at the not-yet-returned quantity, keyed by lineKey.
    const cappedReturnItems: Record<string, number> = {};
    selectedSale.items.forEach(i => {
      const already = (selectedSale.returnedItems ?? {})[lineKeyOf(i)] || 0;
      cappedReturnItems[lineKeyOf(i)] = Math.min(returnItems[lineKeyOf(i)] || 0, Math.max(0, i.quantity - already));
    });
    const totalQty = Object.values(cappedReturnItems).reduce((s, q) => s + q, 0);
    if (totalQty === 0) return alert('ပြန်ပေးသည့် ပစ္စည်း မရွေးရသေးပါ');
    const stockDeltas: Array<{ productId: string; delta: number; baseStock: number }> = [];
    let appliedRefund = 0;
    let appliedItems: SaleItem[] = [];
    let appliedPoints = 0;
    try {
      await db.transaction('rw', db.sales, db.products, db.customers, async () => {
        const fresh = await db.sales.get(selectedSale.id!);
        if (!fresh) throw new Error('SALE_GONE');
        const freshReturned = fresh.returnedItems ?? {};
        const freshCapped: Record<string, number> = {};
        fresh.items.forEach(i => {
          const already = freshReturned[lineKeyOf(i)] || 0;
          freshCapped[lineKeyOf(i)] = Math.min(cappedReturnItems[lineKeyOf(i)] || 0, Math.max(0, i.quantity - already));
        });
        const freshQty = Object.values(freshCapped).reduce((s, q) => s + q, 0);
        if (freshQty === 0) throw new Error('ALREADY_RETURNED');
        const freshRefund = calcRefund(freshCapped);
        const freshItems = fresh.items
          .filter(i => (freshCapped[lineKeyOf(i)] || 0) > 0)
          .map(i => ({ ...i, quantity: freshCapped[lineKeyOf(i)] }));
        await db.sales.add({
          ...fresh, uid: undefined, id: undefined, returnedItems: undefined, updatedAt: Date.now(),
          items: freshItems,
          total: -freshRefund, subtotal: -freshRefund,
          discountAmount: 0, discountValue: 0, discountType: 'fixed' as const, taxAmount: 0,
          pointsEarned: 0, pointsRedeemed: 0,
          paymentMethod: refundMethod, refundMethod, originalPaymentMethod: fresh.paymentMethod,
          createdAt: Date.now(), synced: 0,
          createdBy: session?.username ?? 'unknown',
          isReturn: true, returnReason: reason, originalSaleId: fresh.id,
        } as Sale & { isReturn: boolean; returnReason: string; originalSaleId: string });
        const mergedReturnedItems: Record<string, number> = { ...freshReturned };
        fresh.items.forEach(i => {
          mergedReturnedItems[lineKeyOf(i)] = (freshReturned[lineKeyOf(i)] || 0) + (freshCapped[lineKeyOf(i)] || 0);
        });
        await db.sales.update(fresh.id!, { returnedItems: mergedReturnedItems });
        if (restockItems && !allStockExempt) {
          // No ingredient restore on a partial return (§B.8): lines with a
          // recipeSnapshot are skipped entirely; only own-stock lines
          // restock, with the §G.2 conversion factor and roundQty.
          for (const item of freshItems) {
            if (String(item.productId ?? '').startsWith('svc_')) continue;
            if ((item.recipeSnapshot ?? []).length > 0) continue;
            const realProductId = item.isBatch ? String(item.productId).replace('_batch', '') : String(item.productId);
            const numericId = Number(realProductId);
            const p = await db.products.get(Number.isFinite(numericId) ? numericId : realProductId);
            if (!p || p.isService) continue;
            const factor = item.isBatch
              ? (item.batchSize ?? 1)
              : (p.sellUnit && p.sellUnit !== p.unit && (p.basePerSellUnit ?? 0) > 0 ? p.basePerSellUnit! : 1);
            await db.products.update(p.id!, { updatedAt: Date.now(), stock: roundQty(p.stock + item.quantity * factor) });
            stockDeltas.push({ productId: String(p.id!), delta: item.quantity * factor, baseStock: p.stock });
          }
        }
        let pointsToDeduct = 0;
        if (fresh.customerId) {
          const cust = await db.customers.get(fresh.customerId);
          if (cust) {
            pointsToDeduct = fresh.total > 0
              ? Math.round((fresh.pointsEarned || 0) * freshRefund / fresh.total)
              : 0;
            await db.customers.update(fresh.customerId, {
              points: Math.max(0, cust.points - Math.min(pointsToDeduct, cust.points)),
              totalSpent: Math.max(0, cust.totalSpent - freshRefund),
            });
          }
        }
        appliedRefund = freshRefund;
        appliedItems = freshItems;
        appliedPoints = pointsToDeduct;
      });
    } catch (e) {
      if (e instanceof Error && e.message === 'ALREADY_RETURNED') { alert('ဤပစ္စည်းများ ပြန်ပေးပြီးဖြစ်သည်'); return; }
      if (e instanceof Error && e.message === 'SALE_GONE') { alert('ဘောင်ချာ မတွေ့ပါ'); return; }
      alert('သိမ်းဆည်းမှု မအောင်မြင်ပါ — ဘောင်ချာ မမှတ်မိသေးပါ၊ ထပ်ကြိုးစားပါ');
      return;
    }
    for (const d of stockDeltas) {
      try { const m = await import('@/lib/sync'); await m.recordStockDelta(d.productId, d.delta, d.baseStock); } catch { /* absolute-value outbox entry already queued */ }
    }
    setRefundAmount(appliedRefund);
    setLastRefund({ items: appliedItems, amount: appliedRefund, method: refundMethod, originalMethod: selectedSale.paymentMethod, originalSaleRef: String(selectedSale.id ?? '').slice(-8), reason, pointsReversed: appliedPoints });
    setDone(true);
  };

  // Standalone refund (v2.7 section 7): a cashMovements row ONLY —
  // no Sale row, no stock/points/sales effects. sessionId is captured
  // OUTSIDE any transaction, at write time; undefined = unassigned.
  const handleStandaloneRefund = async () => {
    if (!canDeleteSales) return;
    const amount = parseFloat(standaloneAmount) || 0;
    if (amount <= 0) return alert('ပမာဏ ဖြည့်ပါ');
    if (!standaloneReason.trim()) return alert('အကြောင်းရင်း ဖြည့်ပါ');
    if (standaloneReason.trim() === 'အခြား') return alert('အခြား အကြောင်းရင်းကို အသေးစိတ် ရေးပါ');
    const sessionId = await getActiveCashSessionId();
    await db.cashMovements.add({
      sessionId,
      type: 'refund',
      amount,
      method: standaloneMethod,
      reason: standaloneReason.trim(),
      customerName: standaloneCustomer.trim() || undefined,
      createdBy: session?.username ?? 'unknown',
      createdAt: Date.now(),
    });
    setStandaloneAmount('');
    setStandaloneReason('');
    setStandaloneCustomer('');
    setShowStandalone(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="font-display italic text-3xl md:text-4xl mb-1" style={{ color: 'var(--ink)' }}>ပြန်အမ်းခြင်း</h1>
          <p className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.6 }}>ပစ္စည်းပြန်လာမှု မှတ်တမ်း</p>
        </div>
        {canDeleteSales && (
          <button onClick={() => setShowStandalone(true)}
            className="px-4 py-2.5 rounded-xl font-black text-xs uppercase tracking-widest border shrink-0"
            style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
            ဘောင်ချာမပါဘဲ ပြန်အမ်းမည်
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4 st-stats">
        <div className="p-5 rounded-2xl border shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
          <div className="text-[9px] font-black uppercase tracking-widest mb-2" style={{ color: 'var(--ink-light)' }}>စုစုပေါင်း Return</div>
          <div className="font-mono font-black text-2xl" style={{ color: 'var(--ink)' }}>{allReturns?.length || 0}</div>
          <div className="text-[9px] font-bold mt-0.5" style={{ color: 'var(--ink-light)' }}>ကြိမ်</div>
        </div>
        <div className="p-5 rounded-2xl border border-red-100 shadow-sm" style={{ background: 'var(--card)' }}>
          <div className="text-[9px] font-black uppercase tracking-widest text-red-400 mb-2">Return ပမာဏ (စုစုပေါင်း)</div>
          <div className="font-mono font-black text-2xl text-red-600">
            {Math.abs(allReturns?.reduce((s, r) => s + r.total, 0) || 0).toLocaleString()}
          </div>
          <div className="text-[9px] font-bold mt-0.5" style={{ color: 'var(--ink-light)' }}>Ks</div>
        </div>
      </div>

      <div>
        <div className="text-[9px] font-black uppercase tracking-widest mb-3" style={{ color: 'var(--ink-light)' }}>
          ဘောင်ချာ ရှာဖွေပါ (နောက်ဆုံး ၃၀ ရက်)
        </div>
        <div className="relative mb-4">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2" size={16} style={{ color: 'var(--ink-light)' }} />
          <input type="text" placeholder="ID, ဝန်ထမ်းအမည်, ပစ္စည်းအမည်..."
            className="w-full rounded-xl py-3 pl-10 pr-4 text-sm focus:outline-none shadow-sm"
            style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>

        <div className="space-y-2 max-h-[50vh] overflow-y-auto">
          {filteredSales.length === 0 && (
            <div className="py-12 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{search ? '၃၀ ရက်အတွင်း ပြေစာ မတွေ့ပါ — ရက် ၃၀ ကျော်သော ပြေစာများကို Return လုပ်၍မရပါ' : 'ဘောင်ချာ မတွေ့ပါ'}</div>
          )}
          {filteredSales.map(sale => (
            <div key={sale.id} className="rounded-2xl border p-4 flex items-center gap-3 shadow-sm group"
              style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1 flex-wrap">
                  <span className="font-mono text-[10px]" style={{ color: 'var(--ink-light)' }}>
                    {String(sale.id ?? '').slice(-8) || format(sale.createdAt, 'HHmmss')}
                  </span>
                  <span className="text-[9px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded"
                    style={{ background: 'var(--gold-dim)', color: 'var(--gold)' }}>
                    {sale.createdBy}
                  </span>
                  <span className="text-[9px]" style={{ color: 'var(--ink-light)' }}>
                    {format(sale.createdAt, 'dd/MM/yyyy HH:mm')}
                  </span>
                </div>
                <div className="text-xs truncate" style={{ color: 'var(--ink2)' }}>
                  {sale.items.map(i => `${i.name}×${i.quantity}`).join(', ')}
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="font-mono font-black text-sm mb-1.5" style={{ color: 'var(--ink)' }}>
                  {sale.total.toLocaleString()} Ks
                </div>
                <div className="flex gap-1.5 justify-end">
                  <button onClick={() => openReturn(sale)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest"
                    style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}>
                    <RotateCcw size={10} /> Return
                  </button>
                  {canDeleteSales && (
                  <button onClick={() => handleDeleteSale(sale)}
                    className="p-1.5 rounded-lg text-red-400 hover:bg-red-50 opacity-40 transition-all flex items-center gap-1"
                    title="မှားရောင်းမိ — လုံးဝဖျက်မည်။ Stock နှင့် ပါဝင်ပစ္စည်း ပြန်တိုးပေးမည်">
                    <Trash2 size={14} /><span className="text-[9px] font-black">ဖျက်</span>
                  </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Standalone refund + return history (v2.7 sections 6–7) */}
      {/* Standalone refund button moved to the header row (F109) */}
      {standaloneRefunds.length > 0 && (
        <div className="mb-6">
          <h3 className="text-xs font-black uppercase tracking-widest opacity-50 mb-2">ဘောင်ချာမပါ ပြန်အမ်းမှုများ</h3>
          <div className="space-y-2">
            {standaloneRefunds.map(m => (
              <div key={m.id} className="rounded-xl border p-3 flex items-center justify-between gap-3" style={{ borderColor: 'var(--line)' }}>
                <div className="min-w-0">
                  <div className="text-sm font-black">-{m.amount.toLocaleString()} Ks · {methodLabel(m.method)}</div>
                  <div className="text-[10px] opacity-60 truncate">{m.reason}{m.customerName ? ' · ' + m.customerName : ''}</div>
                </div>
                <button onClick={() => printRefundDocument({ items: [], refundTotal: m.amount, refundMethod: m.method, reason: m.reason ?? '', customerName: m.customerName, createdBy: m.createdBy, createdAt: m.createdAt, isReprint: true })}
                  className="shrink-0 px-3 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                  ပြေစာ
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      {(allReturns || []).filter(s => s.isReturn).length > 0 && (
        <div className="mb-6">
          <h3 className="text-xs font-black uppercase tracking-widest opacity-50 mb-2">ပြန်ပေးမှု မှတ်တမ်း</h3>
          <div className="space-y-2">
            {(allReturns || []).filter(s => s.isReturn).map(s => (
              <div key={s.id} className="rounded-xl border p-3 flex items-center justify-between gap-3" style={{ borderColor: 'var(--line)' }}>
                <div className="min-w-0">
                  <div className="text-sm font-black">-{Math.abs(s.total).toLocaleString()} Ks · {methodLabel(s.paymentMethod)}</div>
                  <div className="text-[10px] opacity-60 truncate">{s.returnReason || ''}</div>
                </div>
                <button onClick={() => printRefundDocument({ items: s.items, refundTotal: Math.abs(s.total), refundMethod: s.refundMethod || s.paymentMethod, originalMethod: s.originalPaymentMethod, originalSaleRef: s.originalSaleId ? String(s.originalSaleId).slice(-8) : undefined, reason: s.returnReason || '', customerName: s.customerName, createdBy: s.createdBy, createdAt: s.createdAt, isReprint: true })}
                  className="shrink-0 px-3 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                  ပြေစာ
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {selectedSale && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={closeModal} />
          <div className="relative w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto border"
            style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            {!done ? (
              <>
                <div className="flex justify-between items-center mb-5">
                  <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>Return မှတ်မည်</h2>
                  <button onClick={closeModal} className="p-1.5 rounded-full hover:opacity-70" style={{ color: 'var(--ink)' }}>
                    <X size={20} />
                  </button>
                </div>

                <div className="rounded-2xl p-4 mb-4 space-y-3" style={{ background: 'var(--card2)' }}>
                  <div className="text-[9px] font-black uppercase tracking-widest mb-1" style={{ color: 'var(--ink-light)' }}>ပြန်ပေးမည့် ပစ္စည်းများ</div>
                  <button onClick={() => { const all: Record<string, number> = {}; selectedSale.items.forEach(i => { const k = lineKeyOf(i); all[k] = Math.max(0, i.quantity - ((selectedSale.returnedItems ?? {})[k] || 0)); }); setReturnItems(all); setRefundAmount(calcRefund(all)); }} className="px-3 py-1.5 rounded-lg text-[10px] font-black border mb-2" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>အားလုံး ပြန်ပေးမည်</button>
                  {selectedSale.items.map(item => {
                    const key = lineKeyOf(item);
                    const already = (selectedSale.returnedItems ?? {})[key] || 0;
                    const remaining = Math.max(0, item.quantity - already);
                    const product = allProducts?.find(p => String(p.id) === String(item.isBatch ? String(item.productId).replace('_batch', '') : item.productId));
                    const isDecimalLine = (!item.isBatch && !item.area && (String(item.productId ?? '').startsWith('svc_') || !!product?.isService)) || (modules.units && !item.isBatch && !item.area && !!product?.allowDecimal);
                    const step = isDecimalLine ? 0.5 : 1;
                    return (
                    <div key={key} className="flex items-center justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-bold truncate" style={{ color: 'var(--ink)' }}>{item.name}</div>
                        {(item.modifiers ?? []).length > 0 && (
                          <div className="text-[9px] truncate" style={{ color: 'var(--ink-light)' }}>{item.modifiers!.map(m => m.optionName).join(', ')}</div>
                        )}
                        {item.area && (
                          <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{item.area.widthFt} ft × {item.area.lengthFt} ft = {item.area.sqFt} sq ft @ {item.area.ratePerSqFt}/sq ft</div>
                        )}
                        <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{item.price.toLocaleString()} × {formatQty(item.quantity)}{already > 0 ? ' · ပြန်ပြီး ' + formatQty(already) : ''}</div>
                        <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>ပြန်အမ်းငွေ: {calcRefund({ [key]: returnItems[key] || 0 }).toLocaleString()} Ks</div>
                      </div>
                      {item.area ? (
                        <div className="flex gap-1">
                          <button onClick={() => updateReturnQty(key, 1)}
                            className="px-2 py-1 rounded-lg text-[10px] font-black border"
                            style={(returnItems[key] || 0) > 0 ? { background: 'var(--gold)', color: 'var(--ink)', borderColor: 'var(--gold)' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>အားလုံး ပြန်ပေးမည်</button>
                          <button onClick={() => updateReturnQty(key, 0)}
                            className="px-2 py-1 rounded-lg text-[10px] font-black border"
                            style={(returnItems[key] || 0) === 0 ? { background: 'var(--gold)', color: 'var(--ink)', borderColor: 'var(--gold)' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>မပြန်ပေးပါ</button>
                        </div>
                      ) : (
                      <div className="flex items-center gap-1 rounded-xl px-2 py-1 border" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
                        <button onClick={() => updateReturnQty(key, Math.max(0, roundQty((returnItems[key] || 0) - step)))}
                          className="w-6 h-6 flex items-center justify-center font-black text-lg hover:opacity-70" style={{ color: 'var(--ink)' }}>−</button>
                        {isDecimalLine ? (
                          <input type="number" step="0.001" inputMode="decimal" value={returnItems[key] || 0}
                            onChange={e => updateReturnQty(key, parseFloat(e.target.value) || 0)}
                            className="w-14 text-center font-mono font-black text-sm focus:outline-none bg-transparent"
                            style={{ color: 'var(--ink)' }} />
                        ) : (
                          <span className="w-5 text-center font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>{returnItems[key] || 0}</span>
                        )}
                        <button onClick={() => updateReturnQty(key, Math.min(remaining, roundQty((returnItems[key] || 0) + step)))}
                          className="w-6 h-6 flex items-center justify-center font-black text-lg hover:opacity-70" style={{ color: 'var(--ink)' }}>+</button>
                        {isDecimalLine && (<span className="text-[8px] font-bold opacity-50">0.5 စီ</span>)}
                      </div>
                      )}
                    </div>
                    );
                  })}
                </div>

                <div className="rounded-2xl p-4 mb-4 flex justify-between items-center bg-red-50">
                  <span className="font-display italic text-lg text-red-700">ပြန်အမ်းငွေ</span>
                  <span className="font-mono text-2xl font-black text-red-700">{refundAmount.toLocaleString()} Ks</span>
                </div>

                <div className="space-y-3 mb-4">
                  <div>
                    <label className="text-[9px] font-black uppercase tracking-widest mb-2 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပြန်အမ်းနည်း</label>
                    <div className="flex gap-2">
                      {(['cash', 'kpay', 'card'] as const).map(m => (
                        <button key={m} onClick={() => setRefundMethod(m)}
                          className="flex-1 py-2 rounded-lg text-xs font-black border"
                          style={refundMethod === m ? { background: 'var(--gold)', color: 'var(--ink)', borderColor: 'var(--gold)' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                          {methodLabel(m)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="text-[9px] font-black uppercase tracking-widest mb-2 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အကြောင်းရင်း (မဖြစ်မနေ)</label>
                    <div className="flex gap-2 mb-2">
                      {['ပစ္စည်းချို့ယွင်း', 'ဆိုဒ်မကိုက်', 'အခြား'].map(chip => (
                        <button key={chip} onClick={() => { if (chip === 'အခြား') { setReturnReason(''); } else if (!returnReason.trim()) { setReturnReason(chip); } if (chip === 'ပစ္စည်းချို့ယွင်း') setRestockItems(false); }}
                          className="flex-1 py-2 rounded-lg text-xs font-black border"
                          style={returnReason === chip ? { background: 'var(--gold)', color: 'var(--ink)', borderColor: 'var(--gold)' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                          {chip}
                        </button>
                      ))}
                    </div>
                    <input type="text" value={returnReason} onChange={e => setReturnReason(e.target.value)}
                      placeholder="ပစ္စည်းချို့ယွင်း / ဆိုဒ်မကိုက် / အခြား..."
                      className="w-full rounded-xl py-3 px-4 text-sm focus:outline-none"
                      style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  </div>
                  {allStockExempt ? (
                    <div className="p-3 rounded-xl text-[10px] font-bold" style={{ background: 'var(--card2)', color: 'var(--ink-light)' }}>
                      ဤဘောင်ချာတွင် ဝန်ဆောင်မှုများ/ချက်ပြုတ်ပစ္စည်းများသာ ပါဝင်သောကြောင့် Stock ပြန်တိုးခြင်း မရှိပါ။
                    </div>
                  ) : (
                  <div className="flex items-center justify-between p-3 rounded-xl" style={{ background: 'var(--card2)' }}>
                    <div>
                      <div className="text-sm font-black" style={{ color: 'var(--ink)' }}>Stock ပြန်ထည့်မည်</div>
                      <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>ပြန်ပေးသည့် ပစ္စည်းကို လက်ကျန်ထဲ ပြန်ထည့်မည်</div>
                      {selectedSale.items.some(i => (i.recipeSnapshot ?? []).length > 0) && (
                        <div className="text-[9px] font-bold text-amber-700">ချက်ပြီးသား ဟင်းပွဲအတွက် ပါဝင်ပစ္စည်း ပြန်မတိုးပါ</div>
                      )}
                    </div>
                    <button onClick={() => setRestockItems(v => !v)}
                      className="w-11 h-6 rounded-full transition-colors relative shrink-0"
                      style={{ background: restockItems ? 'var(--ink)' : 'var(--line-strong)' }}>
                      <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all ${restockItems ? 'left-6' : 'left-1'}`} />
                    </button>
                  </div>
                  )}
                  {returnReason === 'ပစ္စည်းချို့ယွင်း' && (
                    <div className="text-[9px] font-bold text-amber-700 mt-1">ပစ္စည်းချို့ယွင်းပါက Stock ပြန်မထည့်ပါ</div>
                  )}
                </div>

                <div className="flex gap-2 items-start p-3 rounded-xl bg-amber-50 border border-amber-100 mb-4 text-xs text-amber-700 font-bold">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  Return မှတ်တမ်းသည် ရောင်းအားစာရင်းတွင် နုတ်ပြီး ပြသပါမည်
                </div>

                <button onClick={() => { if (selectedSale) void printSaleReprint(selectedSale); }}
                  className="w-full py-3 rounded-xl font-black uppercase tracking-widest text-xs border flex items-center justify-center gap-2 mb-3"
                  style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                  <Printer size={14} /> ပြေစာ ပြန်ထုတ်မည် (REPRINT)
                </button>
                <div className="flex gap-3">
                  <button onClick={closeModal} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border"
                    style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
                  <button onClick={handleReturn} disabled={!canDeleteSales}
                    className="flex-1 py-3.5 bg-red-600 text-white rounded-xl font-black uppercase tracking-widest text-xs hover:bg-red-700 disabled:opacity-40">
                    Return မှတ်မည်
                  </button>
                </div>
                {!canDeleteSales && (
                  <div className="text-[10px] font-bold mt-2" style={{ color: 'var(--ink-light)' }}>Return လုပ်ရန် ခွင့်ပြုချက် (delete_sales) လိုအပ်ပါသည် — Admin ကို ဆက်သွယ်ပါ</div>
                )}
              </>
            ) : (
              <div className="text-center py-8 space-y-4">
                <div className="w-16 h-16 bg-emerald-100 rounded-full flex items-center justify-center mx-auto">
                  <CheckCircle size={32} className="text-emerald-600" />
                </div>
                <h2 className="font-display italic text-2xl" style={{ color: 'var(--ink)' }}>Return မှတ်ပြီးပါပြီ</h2>
                <p className="text-sm" style={{ color: 'var(--ink2)' }}>{refundAmount.toLocaleString()} Ks ပြန်အမ်းမည်</p>
                <p className="text-xs font-bold" style={{ color: 'var(--ink2)' }}>{refundAmount.toLocaleString()} Ks · {methodLabel(lastRefund?.method ?? refundMethod)} · {lastRefund?.reason ?? returnReason}</p>
                {lastRefund && (
                  <button onClick={() => printRefundDocument({ items: lastRefund.items, refundTotal: lastRefund.amount, refundMethod: lastRefund.method, originalMethod: lastRefund.originalMethod, originalSaleRef: lastRefund.originalSaleRef, reason: lastRefund.reason, customerName: selectedSale?.customerName, createdBy: session?.username ?? 'unknown', pointsReversed: lastRefund.pointsReversed })}
                    className="px-6 py-3 rounded-xl font-black text-xs uppercase tracking-widest"
                    style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                    ပြန်အမ်းပြေစာ ထုတ်မည်
                  </button>
                )}
                <button onClick={closeModal}
                  className="px-6 py-3 rounded-xl font-black text-xs uppercase tracking-widest border block mx-auto"
                  style={{ borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                  ပိတ်မည်
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Standalone refund modal (v2.7 section 7): movement-only */}
      {showStandalone && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setShowStandalone(false)} />
          <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 space-y-4 border max-h-[92vh] overflow-y-auto" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center">
              <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>ဘောင်ချာမပါဘဲ ပြန်အမ်းမည်</h2>
              <button onClick={() => setShowStandalone(false)} className="p-1.5 rounded-full hover:opacity-70"><X size={20} style={{ color: 'var(--ink)' }} /></button>
            </div>
            <div className="text-[10px] font-bold opacity-50">ရောင်းအား/Stock/အမှတ် ပြောင်းလဲမှု မရှိပါ။ Cash စာရင်းသာ မှတ်တမ်းတင်ပါသည်။</div>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပမာဏ (Ks)</label>
              <input type="number" min="1" inputMode="decimal" value={standaloneAmount} onChange={e => setStandaloneAmount(e.target.value)}
                className="w-full rounded-xl py-3 px-4 font-mono font-black text-xl focus:outline-none" style={{ background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' }} />
            </div>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပြန်အမ်းနည်း</label>
              <div className="flex gap-2">
                {(['cash', 'kpay', 'card'] as const).map(m => (
                  <button key={m} onClick={() => setStandaloneMethod(m)} className="flex-1 py-2 rounded-lg text-xs font-black border"
                    style={standaloneMethod === m ? { background: 'var(--gold)', color: 'var(--ink)', borderColor: 'var(--gold)' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                    {methodLabel(m)}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အကြောင်းရင်း (မဖြစ်မနေ)</label>
              <div className="flex gap-2 mb-2">
                {['ပစ္စည်းချို့ယွင်း', 'ဆိုဒ်မကိုက်', 'အခြား'].map(chip => (
                  <button key={chip} onClick={() => { if (chip === 'အခြား') { setStandaloneReason(''); } else if (!standaloneReason.trim()) { setStandaloneReason(chip); } }} className="flex-1 py-2 rounded-lg text-xs font-black border"
                    style={standaloneReason === chip ? { background: 'var(--gold)', color: 'var(--ink)', borderColor: 'var(--gold)' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                    {chip}
                  </button>
                ))}
              </div>
              <input type="text" value={standaloneReason} onChange={e => setStandaloneReason(e.target.value)} placeholder="အကြောင်းရင်း ရေးပါ"
                className="w-full rounded-xl py-3 px-4 text-sm focus:outline-none" style={{ background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' }} />
            </div>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ဝယ်သူ အမည် (ရွေးချယ်နိုင်)</label>
              <input type="text" value={standaloneCustomer} onChange={e => setStandaloneCustomer(e.target.value)} placeholder="အမည်"
                className="w-full rounded-xl py-3 px-4 text-sm focus:outline-none" style={{ background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' }} />
            </div>
            <div className="flex gap-3">
              <button onClick={() => setShowStandalone(false)} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={handleStandaloneRefund}
                className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs"
                style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                ပြန်အမ်းမှု သိမ်းမည်
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
