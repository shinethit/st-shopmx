'use client';

import React, { useState, useMemo } from 'react';
import { db, type Credit, type SaleItem, getActiveCashSessionId } from '@/lib/db';
import { printCreditReprint, printRefundDocument } from '@/lib/print';
import { roundQty, formatQty } from '@/lib/stock';
import { DEFAULT_MODULES } from '@/lib/modules';
import { useLiveQuery } from 'dexie-react-hooks';
import { format } from 'date-fns';
import { X, CheckCircle, Clock, AlertCircle, ChevronDown, ChevronUp, ShoppingBag, Truck, Plus, Printer, Search } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';

function StatusBadge({ status, remaining }: { status: Credit['status']; remaining: number }) {
  if (status === 'paid') return <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest bg-emerald-50 text-emerald-700 px-2 py-1 rounded-full"><CheckCircle size={10} /> ပြည့်ဆပ်ပြီ</span>;
  if (status === 'partial') return <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest bg-amber-50 text-amber-700 px-2 py-1 rounded-full"><Clock size={10} /> တစ်စိတ်တစ်ပိုင်း ပေးပြီး</span>;
  return <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest bg-red-50 text-red-600 px-2 py-1 rounded-full"><AlertCircle size={10} /> မပေးရသေး · {remaining.toLocaleString()} Ks</span>;
}

function AddPurchaseModal({ open, onClose, session, creditType }: { open: boolean; onClose: () => void; session: { username: string } | null; creditType: 'sale' | 'purchase' }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [desc, setDesc] = useState('');
  const [amount, setAmount] = useState('');
  const [due, setDue] = useState('');
  const vouchers = useLiveQuery(() => db.vouchers.orderBy('createdAt').reverse().limit(50).toArray());
  const suppliers = useLiveQuery(() => db.suppliers.toArray());
  const known = useMemo(() => {
    const m = new Map<string, string>();
    (suppliers || []).forEach(s => { if (s.name && !m.has(s.name)) m.set(s.name, s.phone || ''); });
    (vouchers || []).forEach(v => { if (v.supplier && !m.has(v.supplier)) m.set(v.supplier, (v as typeof v & { supplierPhone?: string }).supplierPhone || ''); });
    return Array.from(m.entries()).map(([n, p]) => ({ name: n, phone: p }));
  }, [suppliers, vouchers]);
  const [showAC, setShowAC] = useState(false);

  const save = async () => {
    if (!name.trim() || !amount || parseFloat(amount) <= 0) return alert('ပေးသွင်းသူ နှင့် ပမာဏ ဖြည့်ပါ');
    await db.credits.add({
      customerName: name.trim(), customerPhone: phone.trim(),
      creditType, supplierName: creditType === 'purchase' ? name.trim() : undefined,
      items: desc ? [{ productId: 'manual', name: desc, price: parseFloat(amount), quantity: 1, discountAmount: 0, discountType: 'fixed' as const, discountValue: 0 }] : [],
      total: parseFloat(amount), paidAmount: 0, status: 'open',
      dueDate: due ? new Date(due).getTime() : undefined,
      createdAt: Date.now(), createdBy: session?.username ?? 'unknown', synced: 0,
    });
    setName(''); setPhone(''); setDesc(''); setAmount(''); setDue('');
    onClose();
  };

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 space-y-4 border" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="flex justify-between items-center">
          <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>{creditType === 'sale' ? 'အကြွေးရောင်း ထည့်မည်' : 'အဝယ်အကြွေး ထည့်မည်'}</h2>
          <button onClick={onClose} className="p-1.5 rounded-full hover:opacity-70"><X size={20} style={{ color: 'var(--ink)' }} /></button>
        </div>
        <div className="relative">
          <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>{creditType === 'sale' ? 'ဝယ်သူ *' : 'ပေးသွင်းသူ *'}</label>
          <input value={name} onChange={e => { setName(e.target.value); setShowAC(true); }} onFocus={() => setShowAC(true)} onBlur={() => setTimeout(() => setShowAC(false), 150)}
            placeholder={creditType === 'sale' ? 'ဝယ်သူ...' : 'ပေးသွင်းသူ...'} className="w-full rounded-xl p-3 text-sm focus:outline-none" style={{ background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' }} />
          {showAC && known.filter(s => s.name.toLowerCase().includes(name.toLowerCase())).length > 0 && (
            <div className="absolute top-full left-0 right-0 z-10 mt-1 rounded-xl shadow-xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
              {known.filter(s => s.name.toLowerCase().includes(name.toLowerCase())).slice(0, 5).map(s => (
                <button key={s.name} type="button" onMouseDown={() => { setName(s.name); setPhone(s.phone); setShowAC(false); }}
                  className="w-full text-left px-4 py-2.5 border-b last:border-0 hover:opacity-80" style={{ borderColor: 'var(--line)' }}>
                  <div className="font-bold text-sm" style={{ color: 'var(--ink)' }}>{s.name}</div>
                  {s.phone && <div className="text-[10px] font-mono" style={{ color: 'var(--ink-light)' }}>{s.phone}</div>}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ဖုန်း</label>
            <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="09..." type="tel"
              className="w-full rounded-xl p-3 text-sm font-mono focus:outline-none" style={{ background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' }} />
          </div>
          <div>
            <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပမာဏ (Ks) *</label>
            <input type="number" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0"
              className="w-full rounded-xl p-3 font-mono font-black text-lg focus:outline-none" style={{ background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' }} />
          </div>
        </div>
        <div>
          <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ဝယ်ယူမှု အကြောင်းအရာ</label>
          <input value={desc} onChange={e => setDesc(e.target.value)} placeholder="ဥပမာ — ဆပ်ပြာ ၁၀ ကြိမ်..."
            className="w-full rounded-xl p-3 text-sm focus:outline-none" style={{ background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' }} />
        </div>
        <div>
          <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပေးရမည့်ရက် (ရွေးချယ်နိုင်)</label>
          <input type="date" value={due} onChange={e => setDue(e.target.value)}
            className="w-full rounded-xl p-3 text-sm focus:outline-none" style={{ background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' }} />
        </div>
        <div className="flex gap-3 pt-1">
          <button onClick={onClose} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
          <button onClick={save} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>ထည့်မည်</button>
        </div>
      </div>
    </div>
  );
}

export default function CreditsPage() {
  const { session } = useAuth();
  const [tab, setTab] = useState<'sale' | 'purchase'>('sale');
  const [filterStatus, setFilterStatus] = useState<'all' | 'open' | 'partial' | 'paid'>('all');
  const [creditSearch, setCreditSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [payModal, setPayModal] = useState<Credit | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payNote, setPayNote] = useState('');
  const [payMethod, setPayMethod] = useState<'cash' | 'kpay' | 'card'>('cash');
  // Credit returns (v2.7 section 5): item-based, delete_sales-gated.
  const [returnCredit, setReturnCredit] = useState<Credit | null>(null);
  const [returnQtys, setReturnQtys] = useState<Record<string, number>>({});
  const [returnReason, setReturnReason] = useState('');
  const [returnMethod, setReturnMethod] = useState<'cash' | 'kpay' | 'card'>('cash');
  const [returnRestock, setReturnRestock] = useState(true);
  const [returnDone, setReturnDone] = useState(false);
  const [lastCreditRefund, setLastCreditRefund] = useState<null | { items: SaleItem[]; amount: number; overpaid: number; method: string; reason: string }>(null);
  const allProducts = useLiveQuery(() => db.products.toArray());
  const settingsRow = useLiveQuery(() => db.settings.toCollection().first());
  const modules = settingsRow?.modules ?? DEFAULT_MODULES;
  const canReturn = session?.role === 'admin' || (session?.permissions ?? []).includes('delete_sales');
  const lineKeyOf = (item: SaleItem): string => String(item.lineKey ?? item.productId);
  const methodLabel = (m: string) => m === 'cash' ? 'ငွေသား' : m === 'kpay' ? 'KPay' : 'ကတ်';
  const [addOpen, setAddOpen] = useState(false);

  const allCredits = useLiveQuery(() => db.credits.orderBy('createdAt').reverse().toArray());
  const allPayments = useLiveQuery(() => db.creditPayments.toArray());

  const saleCredits = useMemo(() => (allCredits || []).filter(c => (c.creditType ?? 'sale') === 'sale'), [allCredits]);
  const purchaseCredits = useMemo(() => (allCredits || []).filter(c => c.creditType === 'purchase'), [allCredits]);
  const activeList = tab === 'sale' ? saleCredits : purchaseCredits;
  const credits = useMemo(() => {
    const q = creditSearch.trim().toLowerCase();
    return activeList.filter(c => (filterStatus === 'all' || c.status === filterStatus) && (!q || (c.customerName ?? '').toLowerCase().includes(q) || (c.customerPhone ?? '').toLowerCase().includes(q)));
  }, [activeList, filterStatus, creditSearch]);
  const getPayments = (id: string) => (allPayments || []).filter(p => p.creditId === id).sort((a, b) => a.createdAt - b.createdAt);
  const stats = useMemo(() => ({
    totalDebt: activeList.filter(c => c.status !== 'paid').reduce((s, c) => s + (c.total - c.paidAmount), 0),
    openCount: activeList.filter(c => c.status === 'open').length,
    partialCount: activeList.filter(c => c.status === 'partial').length,
    paidCount: activeList.filter(c => c.status === 'paid').length,
  }), [activeList]);

  // v2.7 section 4.5: the settlement stores its method, and a
  // CASH settlement writes a creditSettlement movement (sessionId
  // captured at write time, outside the transaction). The two writes
  // commit in ONE transaction — a payment row without the credit
  // update (or vice versa) is impossible. KPay/card settlements move
  // no drawer cash: no movement row. Errors alert generically and
  // keep the modal open (M7 repair) — nothing is rethrown, so no
  // unhandled rejection and no silent failure.
  const handlePayment = async () => {
    if (!payModal?.id) return;
    const entered = parseFloat(payAmount) || 0;
    const remaining = payModal.total - payModal.paidAmount;
    if (entered > remaining) alert('ကျန်ငွေထက် များနေသဖြင့် ' + remaining.toLocaleString() + ' Ks သာ မှတ်ပါမည်။');
    const amt = Math.min(entered, remaining);
    if (amt <= 0) return;
    let paymentFailed = false;
    const sessionId = await getActiveCashSessionId();
    await db.transaction('rw', db.credits, db.creditPayments, db.cashMovements, async () => {
      const fresh = await db.credits.get(payModal.id!);
      if (!fresh) throw new Error('CREDIT_GONE');
      const capped = Math.min(amt, Math.max(0, fresh.total - fresh.paidAmount));
      if (capped <= 0) throw new Error('ALREADY_PAID');
      const newPaid = fresh.paidAmount + capped;
      const newStatus: Credit['status'] = newPaid >= fresh.total ? 'paid' : 'partial';
      await db.credits.update(fresh.id!, { paidAmount: newPaid, status: newStatus });
      await db.creditPayments.add({ creditId: fresh.id!, amount: capped, method: payMethod, note: payNote || undefined, createdAt: Date.now(), createdBy: session?.username ?? 'unknown' });
      if (payMethod === 'cash') {
        await db.cashMovements.add({ sessionId, type: 'creditSettlement', creditId: fresh.id, amount: capped, method: payMethod, createdBy: session?.username ?? 'unknown', createdAt: Date.now() });
      }
    }).catch(e => {
      if (e instanceof Error && (e.message === 'CREDIT_GONE' || e.message === 'ALREADY_PAID')) { alert('ဤကြွေး ပြောင်းလဲသွားပါပြီ — ပြန်ဖွင့်ပါ'); }
      else { alert('သိမ်းဆည်းမှု မအောင်မြင်ပါ — ဘောင်ချာ မမှတ်မိသေးပါ၊ ထပ်ကြိုးစားပါ'); }
      paymentFailed = true;
    });
    if (paymentFailed) return;
    setPayModal(null); setPayAmount(''); setPayNote(''); setPayMethod('cash');
  };

  const calcCreditRefund = (credit: Credit, qtys: Record<string, number>) => {
    const creditSubtotal = credit.items.reduce((s, i) => s + ((i.price - i.discountAmount) * i.quantity), 0);
    const ratio = creditSubtotal > 0 ? credit.total / creditSubtotal : 1;
    const lines = credit.items.reduce((s, i) => s + ((i.price - i.discountAmount) * (qtys[lineKeyOf(i)] || 0)), 0);
    return Math.round(lines * ratio);
  };

  const openCreditReturn = (credit: Credit) => {
    setReturnCredit(credit);
    setReturnQtys({});
    setReturnReason('');
    setReturnMethod('cash');
    setReturnRestock(true);
    setReturnDone(false);
    setLastCreditRefund(null);
  };

  const updateCreditReturnQty = (credit: Credit, lineKey: string, qty: number) => {
    const original = credit.items.find(i => lineKeyOf(i) === lineKey);
    if (!original) return;
    const remaining = Math.max(0, roundQty(original.quantity - ((credit.returnedItems ?? {})[lineKey] || 0)));
    const product = allProducts?.find(p => String(p.id) === String(original.isBatch ? String(original.productId).replace('_batch', '') : original.productId));
    const isServiceLine = String(original.productId ?? '').startsWith('svc_') || original.area != null || product?.isService === true;
    const next = Math.min(remaining, Math.max(0, isServiceLine ? roundQty(qty) : (modules.units ? roundQty(qty) : Math.floor(qty))));
    setReturnQtys(prev => ({ ...prev, [lineKey]: next }));
  };

  // v2.7 section 5.2: ONE transaction (credit + audit row + optional
  // movement + restock). NO Sale row, ever. Customer rows are NOT
  // touched (credit sales never earned points/totalSpent). Sync-delta
  // bookkeeping runs AFTER commit.
  const handleCreditReturn = async () => {
    if (!returnCredit?.id) return;
    const reason = returnReason.trim();
    if (!reason) return alert('အကြောင်းရင်း ဖြည့်ပါ');
    if (reason === 'အခြား') return alert('အခြား အကြောင်းရင်းကို အသေးစိတ် ရေးပါ');
    const cappedQtys: Record<string, number> = {};
    returnCredit.items.forEach(i => {
      const already = (returnCredit.returnedItems ?? {})[lineKeyOf(i)] || 0;
      cappedQtys[lineKeyOf(i)] = Math.min(returnQtys[lineKeyOf(i)] || 0, Math.max(0, i.quantity - already));
    });
    const totalQty = Object.values(cappedQtys).reduce((s, q) => s + q, 0);
    if (totalQty === 0) return alert('ပြန်ပေးသည့် ပစ္စည်း မရွေးရသေးပါ');
    const sessionId = await getActiveCashSessionId();
    const stockDeltas: Array<{ productId: string; delta: number; baseStock: number }> = [];
    let appliedItems: SaleItem[] = [];
    let appliedRefund = 0;
    let appliedOverpaid = 0;
    try {
      await db.transaction('rw', db.credits, db.creditPayments, db.cashMovements, db.products, async () => {
        const fresh = await db.credits.get(returnCredit.id!);
        if (!fresh) throw new Error('CREDIT_GONE');
        const freshReturned = fresh.returnedItems ?? {};
        const freshCapped: Record<string, number> = {};
        fresh.items.forEach(i => {
          const already = freshReturned[lineKeyOf(i)] || 0;
          freshCapped[lineKeyOf(i)] = Math.min(cappedQtys[lineKeyOf(i)] || 0, Math.max(0, i.quantity - already));
        });
        const freshQty = Object.values(freshCapped).reduce((s, q) => s + q, 0);
        if (freshQty === 0) throw new Error('ALREADY_RETURNED');
        const freshRefund = calcCreditRefund(fresh, freshCapped);
        const freshItems = fresh.items
          .filter(i => (freshCapped[lineKeyOf(i)] || 0) > 0)
          .map(i => ({ ...i, quantity: freshCapped[lineKeyOf(i)] }));
        const newTotal = Math.max(0, fresh.total - freshRefund);
        const overpaid = Math.max(0, fresh.paidAmount - newTotal);
        const newPaid = fresh.paidAmount - overpaid;
        const newStatus: Credit['status'] = newPaid >= newTotal ? 'paid' : newPaid === 0 ? 'open' : 'partial';
        const mergedReturnedItems: Record<string, number> = { ...freshReturned };
        fresh.items.forEach(i => {
          mergedReturnedItems[lineKeyOf(i)] = (freshReturned[lineKeyOf(i)] || 0) + (freshCapped[lineKeyOf(i)] || 0);
        });
        await db.credits.update(fresh.id!, { total: newTotal, paidAmount: newPaid, status: newStatus, returnedItems: mergedReturnedItems });
        await db.creditPayments.add({ creditId: fresh.id!, amount: -freshRefund, method: returnMethod, note: reason, createdAt: Date.now(), createdBy: session?.username ?? 'unknown' });
        if (overpaid > 0 && returnMethod === 'cash') {
          await db.cashMovements.add({ sessionId, type: 'refund', creditId: fresh.id, amount: overpaid, method: returnMethod, reason, createdBy: session?.username ?? 'unknown', createdAt: Date.now() });
        }
        if (returnRestock) {
          for (const item of freshItems) {
            if (String(item.productId ?? '').startsWith('svc_') || item.productId === 'manual') continue;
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
        appliedItems = freshItems;
        appliedRefund = freshRefund;
        appliedOverpaid = overpaid;
      });
    } catch (e) {
      if (e instanceof Error && e.message === 'ALREADY_RETURNED') { alert('ဤပစ္စည်းများ ပြန်ပေးပြီးဖြစ်သည်'); return; }
      if (e instanceof Error && e.message === 'CREDIT_GONE') { alert('ကြွေး မတွေ့ပါ'); return; }
      alert('သိမ်းဆည်းမှု မအောင်မြင်ပါ — ဘောင်ချာ မမှတ်မိသေးပါ၊ ထပ်ကြိုးစားပါ');
      return;
    }
    for (const d of stockDeltas) {
      try { const m = await import('@/lib/sync'); await m.recordStockDelta(d.productId, d.delta, d.baseStock); } catch { /* absolute-value outbox entry already queued */ }
    }
    setLastCreditRefund({ items: appliedItems, amount: appliedRefund, overpaid: appliedOverpaid, method: returnMethod, reason });
    setReturnDone(true);
  };

  return (
    <div className="space-y-5">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="font-display italic text-4xl mb-1" style={{ color: 'var(--ink)' }}>အကြွေးများ</h1>
          <p className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.6 }}>အကြွေးစီမံခန့်ခွဲမှု</p>
        </div>
        <button onClick={() => setAddOpen(true)} className="flex items-center gap-2 px-4 py-3 rounded-xl font-black uppercase tracking-widest text-xs" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
          <Plus size={14} /> {tab === 'purchase' ? 'အဝယ်အကြွေး' : 'အကြွေးရောင်း ထည့်မည်'}
        </button>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 p-1 rounded-2xl w-fit" style={{ background: 'var(--card2)' }}>
        {([['sale', 'အကြွေးရောင်း', ShoppingBag], ['purchase', 'အဝယ်အကြွေး', Truck]] as const).map(([id, label, Icon]) => (
          <button key={id} onClick={() => { setTab(id); setFilterStatus('all'); }}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl font-black uppercase tracking-widest text-[10px] transition-colors"
            style={tab === id ? { background: id === 'purchase' ? 'var(--gold)' : 'var(--ink)', color: id === 'purchase' ? 'var(--ink)' : 'var(--bg)' } : { opacity: 0.45 }}>
            <Icon size={12} />{label}
          </button>
        ))}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 st-stats">
        {[
          { label: tab === 'sale' ? 'ကြွေးကျန်' : 'ပေးရကျန်', value: stats.totalDebt.toLocaleString(), unit: 'Ks', color: 'text-red-500' },
          { label: 'မပေးရသေး', value: stats.openCount, unit: 'ခု', color: '' },
          { label: 'တစ်စိတ်တစ်ပိုင်း', value: stats.partialCount, unit: 'ခု', color: 'text-amber-500' },
          { label: 'ပြည့်ဆပ်ပြီ', value: stats.paidCount, unit: 'ခု', color: 'text-emerald-500' },
        ].map(s => (
          <div key={s.label} className="p-4 rounded-2xl border shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className={`text-[9px] font-black uppercase tracking-widest mb-2 ${s.color}`} style={!s.color ? { color: 'var(--ink-light)' } : {}}>{s.label}</div>
            <div className={`font-mono font-black text-xl ${s.color}`} style={!s.color ? { color: 'var(--ink)' } : {}}>{s.value}</div>
            <div className="text-[9px] font-bold mt-0.5" style={{ color: 'var(--ink-light)' }}>{s.unit}</div>
          </div>
        ))}
      </div>

      {/* Search (F121, Customers pattern) */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2" size={16} style={{ color: 'var(--ink-light)' }} />
        <input type="text" placeholder="အမည်၊ ဖုန်းနံပါတ် ဖြင့် ရှာဖွေပါ..."
          className="w-full rounded-xl py-3 pl-10 pr-4 text-sm focus:outline-none shadow-sm"
          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          value={creditSearch} onChange={e => setCreditSearch(e.target.value)} />
      </div>

      {/* Filter */}
      <div className="flex gap-2 flex-wrap">
        {(['all', 'open', 'partial', 'paid'] as const).map(f => (
          <button key={f} onClick={() => setFilterStatus(f)}
            className="px-4 py-2 rounded-xl font-black uppercase tracking-widest text-[10px] transition-colors"
            style={filterStatus === f ? { background: 'var(--ink)', color: 'var(--bg)' } : { background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink2)' }}>
            {f === 'all' ? 'အားလုံး' : f === 'open' ? 'မပေးရသေး' : f === 'partial' ? 'တစ်ဝက်' : 'ပြည့်ဆပ်ပြီ'}
          </button>
        ))}
      </div>

      {/* List */}
      <div className="space-y-3">
        {credits.length === 0 && <div className="py-20 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{creditSearch ? 'ရှာဖွေမှု မတွေ့ပါ' : activeList.length === 0 ? (tab === 'sale' ? 'အကြွေးရောင်းမှာ POS တွင် အကြွေးဖြင့် ရောင်းမှသာ ပေါ်လာမည်' : 'အဝယ်အကြွေး မရှိသေးပါ') : 'မတွေ့ပါ'}</div>}
        {credits.map(credit => {
          const remaining = credit.total - credit.paidAmount;
          const payments = getPayments(credit.id!);
          const isExpanded = expandedId === credit.id;
          const isPurchase = credit.creditType === 'purchase';
          return (
            <div key={credit.id} className={`rounded-2xl border shadow-sm overflow-hidden ${credit.status === 'paid' ? 'border-emerald-100' : credit.status === 'partial' ? 'border-amber-100' : 'border-red-100'}`} style={{ background: 'var(--card)' }}>
              <div className="p-4 flex items-center gap-3">
                <div className={`w-10 h-10 rounded-full flex items-center justify-center font-black text-sm shrink-0 ${isPurchase ? 'bg-purple-100 text-purple-700' : credit.status === 'paid' ? 'bg-emerald-100 text-emerald-700' : credit.status === 'partial' ? 'bg-amber-100 text-amber-700' : 'bg-red-100 text-red-700'}`}>
                  {isPurchase ? <Truck size={16} /> : credit.customerName[0]}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap mb-0.5">
                    <span className="font-bold text-sm" style={{ color: 'var(--ink)' }}>{credit.customerName}</span>
                    <StatusBadge status={credit.status} remaining={remaining} />
                    {credit.dueDate && credit.status !== 'paid' && (
                      <span className={`text-[8px] font-black px-1.5 py-0.5 rounded-full ${credit.dueDate < Date.now() ? 'bg-red-50 text-red-600' : 'bg-blue-50 text-blue-600'}`}>
                        {credit.dueDate < Date.now() ? 'သတ်မှတ်ရက် ကျော်ပြီ: ' : 'ပေးရမည်: '}{format(credit.dueDate, 'dd/MM/yyyy')}
                      </span>
                    )}
                  </div>
                  <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{credit.customerPhone} · {format(credit.createdAt, 'dd/MM/yyyy')} · {credit.createdBy}</div>
                </div>
                <div className="text-right shrink-0 mr-1">
                  <div className="font-mono font-black text-base" style={{ color: 'var(--ink)' }}>{credit.total.toLocaleString()}</div>
                  {credit.paidAmount > 0 && <div className={isPurchase ? 'text-[9px] font-mono' : 'text-[9px] font-mono text-emerald-600'}>{isPurchase ? '' : '+'}{credit.paidAmount.toLocaleString()} ပေးပြီ</div>}
                </div>
                <div className="flex gap-1 shrink-0">
                  {credit.status !== 'paid' && (
                    <button onClick={() => { setPayModal(credit); setPayAmount(String(remaining)); }}
                      className="px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest"
                      style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                      {isPurchase ? 'ငွေပေး' : 'ရမည်'}
                    </button>
                  )}
                  {canReturn && credit.items.length > 0 && (
                    <button onClick={() => openCreditReturn(credit)}
                      className="px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest border"
                      style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                      Return
                    </button>
                  )}
                  <button onClick={() => setExpandedId(isExpanded ? null : credit.id!)} className="p-2 rounded-xl hover:opacity-70">
                    {isExpanded ? <ChevronUp size={16} style={{ opacity: 0.4 }} /> : <ChevronDown size={16} style={{ opacity: 0.4 }} />}
                  </button>
                </div>
              </div>
              {isExpanded && (
                <div className="border-t p-4 space-y-3" style={{ borderColor: 'var(--line)', background: 'var(--card2)' }}>
                  {credit.items.length > 0 && (
                    <div>
                      <div className="text-[9px] font-black uppercase tracking-widest mb-2" style={{ opacity: 0.4 }}>ပစ္စည်းများ</div>
                      {credit.items.map((item, i) => (
                        <div key={i} className="flex justify-between text-xs">
                          <span style={{ color: 'var(--ink2)' }}>{item.name} × {item.quantity}{((credit.returnedItems ?? {})[lineKeyOf(item)] || 0) > 0 ? ' · ပြန်ပြီး ' + formatQty((credit.returnedItems ?? {})[lineKeyOf(item)] || 0) : ''}</span>
                          <span className="font-mono font-bold">{((item.price - item.discountAmount) * item.quantity).toLocaleString()} Ks</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {payments.length > 0 && (
                    <div>
                      <div className="text-[9px] font-black uppercase tracking-widest mb-2" style={{ opacity: 0.4 }}>ပေးချေမှု မှတ်တမ်း</div>
                      {payments.map(p => {
                        const isReturnRow = p.amount < 0;
                        return (
                        <div key={p.id} className={`flex items-center justify-between rounded-xl px-3 py-2 mb-1 ${isReturnRow ? 'bg-red-50' : 'bg-emerald-50'}`}>
                          <div><span className={`text-xs font-black ${isReturnRow ? 'text-red-600' : 'text-emerald-700'}`}>{p.amount.toLocaleString()} Ks</span>{isReturnRow && <span className="text-[9px] font-black text-red-600 ml-2">Return ဖြင့် လျှော့ချမှု{p.method ? ' · ' + methodLabel(p.method) : ''}</span>}{p.note && <span className="text-[9px] opacity-50 ml-2">{p.note}</span>}</div>
                          <div className="flex items-center gap-2">
                            <div className="text-[9px] opacity-40 font-mono">{format(p.createdAt, 'dd/MM HH:mm')} · {p.createdBy}</div>
                            {isReturnRow && (
                              <button onClick={() => printRefundDocument({ items: [], refundTotal: Math.abs(p.amount), totalLabel: 'ကြွေးလျှော့ချမှု', refundMethod: p.method || 'cash', reason: (p.note || 'Return ဖြင့် လျှော့ချမှု') + ' — ကြွေးလျှော့ချခြင်း', customerName: credit.customerName, createdBy: p.createdBy, createdAt: p.createdAt, isReprint: true })}
                                className="px-2 py-1 rounded-lg text-[9px] font-black uppercase tracking-widest border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                                ပြေစာ
                              </button>
                            )}
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  )}
                  {!isPurchase && (
                    <button onClick={() => { void printCreditReprint(credit); }}
                      className="w-full py-2.5 rounded-xl font-black uppercase tracking-widest text-xs border flex items-center justify-center gap-2"
                      style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                      <Printer size={14} /> ပြေစာ ပြန်ထုတ်မည် (REPRINT)
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Pay Modal */}
      {payModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setPayModal(null)} />
          <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 space-y-4 border" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center">
              <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>{payModal.creditType === 'purchase' ? 'ငွေပေးချေမည်' : 'ကြွေးပြန်ဆပ်မည်'}</h2>
              <button onClick={() => setPayModal(null)} className="p-1.5 rounded-full hover:opacity-70"><X size={20} style={{ color: 'var(--ink)' }} /></button>
            </div>
            <div className="rounded-2xl p-4 space-y-2" style={{ background: 'var(--card2)' }}>
              <div className="font-bold" style={{ color: 'var(--ink)' }}>{payModal.customerName}</div>
              <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{payModal.customerPhone}</div>
              <div className="border-t pt-3 space-y-1.5" style={{ borderColor: 'var(--line)' }}>
                <div className="flex justify-between text-sm"><span style={{ opacity: 0.6 }}>စုစုပေါင်း</span><span className="font-mono font-black" style={{ color: 'var(--ink)' }}>{payModal.total.toLocaleString()} Ks</span></div>
                {payModal.paidAmount > 0 && <div className="flex justify-between text-sm"><span style={{ opacity: 0.6 }}>ပေးပြီး</span><span className="font-mono text-emerald-600">+{payModal.paidAmount.toLocaleString()} Ks</span></div>}
                <div className="flex justify-between text-sm font-black border-t pt-2" style={{ borderColor: 'var(--line)' }}><span>ကျန်ရှိသော</span><span className="font-mono text-red-500">{(payModal.total - payModal.paidAmount).toLocaleString()} Ks</span></div>
              </div>
            </div>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပေးချေနည်း</label>
              <div className="flex gap-2">
                {(['cash', 'kpay', 'card'] as const).map(m => (
                  <button key={m} onClick={() => setPayMethod(m)} className="flex-1 py-2 rounded-lg text-xs font-black border"
                    style={payMethod === m ? { background: 'var(--gold)', color: 'var(--ink)', borderColor: 'var(--gold)' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                    {methodLabel(m)}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပမာဏ (Ks)</label>
              <input type="number" value={payAmount} onChange={e => setPayAmount(e.target.value)} placeholder="0" autoFocus
                className="w-full rounded-xl py-4 px-4 font-mono font-black text-xl focus:outline-none" style={{ background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' }} />
            </div>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>မှတ်ချက်</label>
              <input value={payNote} onChange={e => setPayNote(e.target.value)} placeholder="ဥပမာ — ငွေပေးသူ၏ မှတ်ချက်"
                className="w-full rounded-xl py-3 px-4 text-sm focus:outline-none" style={{ background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' }} />
            </div>
            <div className="flex gap-3">
              <button onClick={() => setPayModal(null)} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={handlePayment} disabled={!payAmount || parseFloat(payAmount) <= 0}
                className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs disabled:opacity-40"
                style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                {payModal.creditType === 'purchase' ? 'ငွေပေးမည်' : 'ငွေလက်ခံမည်'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Credit return modal (v2.7 section 5) */}
      {returnCredit && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setReturnCredit(null)} />
          <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 space-y-4 border max-h-[92vh] overflow-y-auto" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center">
              <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>ကြွေးပြန်ပေးမည်</h2>
              <button onClick={() => setReturnCredit(null)} className="p-1.5 rounded-full hover:opacity-70"><X size={20} style={{ color: 'var(--ink)' }} /></button>
            </div>
            {returnCredit.creditType === 'purchase' && (
              <div className="text-[10px] font-bold opacity-60">ဝယ်ယူမှုကြွေး လျှော့ချခြင်းသာ — ပေးသွင်းငွေ ပြန်အမ်းခြင်း မဟုတ်။</div>
            )}
            {returnCredit.items.some(i => i.productId === 'manual') && (
              <div className="text-[10px] font-bold opacity-60">ဤကြွေးကို ပြန်ပေးခြင်းက ပမာဏကိုသာ လျှော့ချသည် — ပစ္စည်း Stock ပြန်မတိုးပါ။</div>
            )}
            {returnDone && lastCreditRefund ? (
              <div className="text-center py-6">
                <div className="w-16 h-16 rounded-full bg-emerald-500/10 text-emerald-600 flex items-center justify-center mx-auto mb-4">
                  <CheckCircle size={32} />
                </div>
                <div className="text-lg font-black">ပြန်ပေးခြင်း အောင်မြင်ပါသည်</div>
                <div className="text-sm opacity-70">ကြွေးလျှော့ချမှု: {lastCreditRefund.amount.toLocaleString()} Ks{lastCreditRefund.overpaid > 0 ? ' · ပြန်အမ်းငွေ: ' + lastCreditRefund.overpaid.toLocaleString() + ' Ks' : ''}</div>
                <button onClick={() => printRefundDocument({ items: lastCreditRefund.items, refundTotal: lastCreditRefund.overpaid > 0 ? lastCreditRefund.overpaid : lastCreditRefund.amount, totalLabel: lastCreditRefund.overpaid > 0 ? 'ပြန်အမ်းငွေ' : 'ကြွေးလျှော့ချမှု', refundMethod: lastCreditRefund.method, reason: lastCreditRefund.reason + (lastCreditRefund.overpaid > 0 ? '' : ' — ကြွေးလျှော့ချခြင်း'), customerName: returnCredit.customerName, createdBy: session?.username ?? 'unknown' })}
                  className="mt-5 px-6 py-3 rounded-xl font-black text-xs uppercase tracking-widest"
                  style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                  ပြေစာ ထုတ်မည်
                </button>
                <button onClick={() => setReturnCredit(null)}
                  className="mt-3 px-6 py-3 rounded-xl font-black text-xs uppercase tracking-widest border block mx-auto"
                  style={{ borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                  ပိတ်မည်
                </button>
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  {returnCredit.items.map(item => {
                    const lineKey = lineKeyOf(item);
                    const remaining = Math.max(0, roundQty(item.quantity - ((returnCredit.returnedItems ?? {})[lineKey] || 0)));
                    const product = allProducts?.find(p => String(p.id) === String(item.isBatch ? String(item.productId).replace('_batch', '') : item.productId));
                    const isDecimalLine = (!item.isBatch && !item.area && (String(item.productId ?? '').startsWith('svc_') || !!product?.isService)) || (modules.units && !item.isBatch && !item.area && !!product?.allowDecimal);
                    const qty = returnQtys[lineKey] || 0;
                    return (
                      <div key={lineKey} className="flex items-center gap-2 p-3 rounded-xl border" style={{ borderColor: 'var(--line)' }}>
                        <div className="flex-1 min-w-0">
                          <div className="text-xs font-black truncate">{item.name}</div>
                          <div className="text-[10px] opacity-50">ကျန် {remaining} · {((item.price - item.discountAmount)).toLocaleString()} Ks</div>
                        </div>
                        <button onClick={() => updateCreditReturnQty(returnCredit, lineKey, qty - 1)} className="w-8 h-8 rounded-lg border font-black" style={{ borderColor: 'var(--line)' }}>−</button>
                        {isDecimalLine ? (
                          <input type="number" step="0.1" value={qty || ''} onChange={e => updateCreditReturnQty(returnCredit, lineKey, parseFloat(e.target.value) || 0)}
                            className="w-16 text-center py-1.5 rounded-lg border text-sm font-black" style={{ borderColor: 'var(--line)', background: 'var(--bg)', color: 'var(--ink)' }} />
                        ) : (
                          <span className="w-10 text-center font-mono font-black">{qty}</span>
                        )}
                        <button onClick={() => updateCreditReturnQty(returnCredit, lineKey, qty + 1)} className="w-8 h-8 rounded-lg border font-black" style={{ borderColor: 'var(--line)' }}>+</button>
                      </div>
                    );
                  })}
                </div>
                <div className="flex justify-between text-sm font-black border-t pt-3" style={{ borderColor: 'var(--line)' }}>
                  <span>လျှော့ချမည့် ပမာဏ</span>
                  <span className="font-mono text-red-500">{calcCreditRefund(returnCredit, returnQtys).toLocaleString()} Ks</span>
                </div>
                <div>
                  <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပြန်အမ်းနည်း</label>
                  <div className="flex gap-2">
                    {(['cash', 'kpay', 'card'] as const).map(m => (
                      <button key={m} onClick={() => setReturnMethod(m)} className="flex-1 py-2 rounded-lg text-xs font-black border"
                        style={returnMethod === m ? { background: 'var(--gold)', color: 'var(--ink)', borderColor: 'var(--gold)' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                        {methodLabel(m)}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အကြောင်းရင်း (မဖြစ်မနေ)</label>
                  <div className="flex gap-2 mb-2">
                    {['ပစ္စည်းချို့ယွင်း', 'ဆိုဒ်မကိုက်', 'အခြား'].map(chip => (
                      <button key={chip} onClick={() => { if (chip === 'အခြား') { setReturnReason(''); } else if (!returnReason.trim()) { setReturnReason(chip); } if (chip === 'ပစ္စည်းချို့ယွင်း') setReturnRestock(false); }} className="flex-1 py-2 rounded-lg text-xs font-black border"
                        style={returnReason === chip ? { background: 'var(--gold)', color: 'var(--ink)', borderColor: 'var(--gold)' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                        {chip}
                      </button>
                    ))}
                  </div>
                  <input value={returnReason} onChange={e => setReturnReason(e.target.value)} placeholder="အကြောင်းရင်း ရေးပါ"
                    className="w-full rounded-xl py-3 px-4 text-sm focus:outline-none" style={{ background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' }} />
                </div>
                {returnCredit.items.every(i => String(i.productId ?? '').startsWith('svc_') || (i.recipeSnapshot ?? []).length > 0 || allProducts?.find(p => String(p.id) === String(i.isBatch ? String(i.productId).replace('_batch', '') : i.productId))?.isService === true) ? (
                  <div className="p-3 rounded-xl border text-[10px] font-bold opacity-70" style={{ borderColor: 'var(--line)' }}>
                    ဤကြွေးတွင် ဝန်ဆောင်မှုများ/ချက်ပြုတ်ပစ္စည်းများသာ ပါဝင်သောကြောင့် Stock ပြန်တိုးခြင်း မရှိပါ။
                  </div>
                ) : (
                  <div className="flex items-center justify-between p-3 rounded-xl border" style={{ borderColor: 'var(--line)' }}>
                    <div>
                      <div className="text-xs font-black">Stock ပြန်တိုးမည်</div>
                      <div className="text-[10px] opacity-60">ပြန်အမ်းသော ပစ္စည်းများကို Stock ထဲသို့ ပြန်ထည့်ပါမည်</div>
                    </div>
                    <button onClick={() => setReturnRestock(!returnRestock)} className="w-12 h-6 rounded-full relative transition-colors" style={{ background: returnRestock ? 'var(--gold)' : 'var(--line)' }}>
                      <span className="absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all" style={{ left: returnRestock ? '26px' : '2px' }} />
                    </button>
                  </div>
                )}
                <div className="flex gap-3">
                  <button onClick={() => setReturnCredit(null)} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
                  <button onClick={handleCreditReturn} disabled={!canReturn}
                    className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs disabled:opacity-40"
                    style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                    ပြန်ပေးမည်
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

  <AddPurchaseModal open={addOpen} onClose={() => setAddOpen(false)} session={session ?? null} creditType={tab} />
    </div>
  );
}