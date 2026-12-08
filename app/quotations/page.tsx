'use client';

import React, { useState, useMemo, useEffect } from 'react';
import { db, type Quotation, getSettings } from '@/lib/db';
import { printQuotationDocument } from '@/lib/print';
import { formatQty } from '@/lib/stock';
import { useLiveQuery } from 'dexie-react-hooks';
import { format } from 'date-fns';
import { Search, X, FileText, Printer, Edit2, Trash2, Copy } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { useRouter } from 'next/navigation';
import Link from 'next/link';

// HTML escaping for printed documents lives in lib/print.ts (escapeHtml, v2.6).

// Expiry is evaluated at read time (§H.3): a draft/sent/accepted row
// past validUntil is TREATED as expired everywhere.
function effectiveStatus(q: Quotation): Quotation['status'] {
  if ((q.status === 'draft' || q.status === 'sent' || q.status === 'accepted') && q.validUntil < Date.now()) return 'expired';
  return q.status;
}

const STATUS_LABEL: Record<Quotation['status'], string> = {
  draft: 'မူကြမ်း',
  sent: 'ပို့ပြီး',
  accepted: 'လက်ခံပြီး',
  expired: 'သက်တမ်းကုန်',
  converted: 'ရောင်းပြီး',
};

const STATUS_STYLE: Record<Quotation['status'], { background: string; color: string }> = {
  draft: { background: 'var(--gold-dim)', color: 'var(--gold)' },
  sent: { background: 'var(--card2)', color: 'var(--ink2)' },
  accepted: { background: '#ECFDF5', color: '#047857' },
  expired: { background: '#F3F4F6', color: '#9CA3AF' },
  converted: { background: '#F5F3FF', color: '#6D28D9' },
};

// Quotations are printed by lib/print.ts (printQuotationDocument, v2.6).

export default function QuotationsPage() {
  const { session } = useAuth();
  const router = useRouter();
  const userRecord = useLiveQuery(
    async () => (session?.userId ? db.users.get(session.userId) : undefined),
    [session?.userId]
  );
  const canDeleteSales = session?.role === 'admin' || (userRecord?.permissions ?? []).includes('delete_sales');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | Quotation['status']>('all');
  const [selected, setSelected] = useState<Quotation | null>(null);

  const quotations = useLiveQuery(() => db.quotations.orderBy('createdAt').reverse().toArray());

  // Expiry write-back (§H.3): one idempotent update per row. After the
  // write the live query refreshes and the condition is false, so the
  // effect settles with no loop.
  useEffect(() => {
    if (!quotations) return;
    for (const q of quotations) {
      if (q.id != null && effectiveStatus(q) === 'expired' && q.status !== 'expired') {
        void db.quotations.update(q.id, { status: 'expired', updatedAt: Date.now() });
      }
    }
  }, [quotations]);

  const filtered = useMemo(() => {
    const list = quotations ?? [];
    const s = search.trim().toLowerCase();
    return list.filter(q => {
      if (statusFilter !== 'all' && effectiveStatus(q) !== statusFilter) return false;
      if (!s) return true;
      return q.quoteNo.toLowerCase().includes(s) || (q.customerName ?? '').toLowerCase().includes(s) || (q.customerPhone ?? '').toLowerCase().includes(s);
    });
  }, [quotations, search, statusFilter]);

  const openEdit = (q: Quotation) => {
    if (effectiveStatus(q) === 'expired') { alert('ဤဈေးနှုန်းစာရင်း သက်တမ်းကုန်သွားပါပြီ — အသစ်ထုတ်ပေးပါ။'); return; }
    sessionStorage.setItem('st-pos:edit-quotation', JSON.stringify({
      quotationId: q.id, items: q.items, tableId: q.tableId, tableName: q.tableName,
      orderType: q.orderType, customerName: q.customerName, customerPhone: q.customerPhone,
      validUntil: q.validUntil, notes: q.notes,
    }));
    router.push('/pos');
  };

  const openConvert = (q: Quotation) => {
    if (q.status === 'converted') { alert('ဤဈေးနှုန်းစာရင်းကို ရောင်းပြီးဖြစ်သည်'); return; }
    if (effectiveStatus(q) === 'expired') { alert('ဤဈေးနှုန်းစာရင်း သက်တမ်းကုန်သွားပါပြီ — အသစ်ထုတ်ပေးပါ။'); return; }
    sessionStorage.setItem('st-pos:pending-quotation', JSON.stringify({
      quotationId: q.id, items: q.items, tableId: q.tableId, tableName: q.tableName,
      orderType: q.orderType, customerName: q.customerName, customerPhone: q.customerPhone,
      validUntil: q.validUntil, notes: q.notes,
    }));
    router.push('/pos');
  };

  const markExpired = async (q: Quotation) => {
    if (q.id == null) return;
    if (!confirm('ဤဈေးနှုန်းစာရင်းကို သက်တမ်းကုန်ကြောင်း မှတ်မည်လား?')) return;
    await db.quotations.update(q.id, { status: 'expired', updatedAt: Date.now() });
  };

  const markSent = async (q: Quotation) => {
    if (q.id == null) return;
    if (!confirm('ဤဈေးနှုန်းစာရင်းကို ပို့ပြီးကြောင်း မှတ်မည်လား?')) return;
    await db.quotations.update(q.id, { status: 'sent', updatedAt: Date.now() });
  };

  const markAccepted = async (q: Quotation) => {
    if (q.id == null) return;
    if (!confirm('ဤဈေးနှုန်းစာရင်းကို လက်ခံပြီးကြောင်း မှတ်မည်လား?')) return;
    await db.quotations.update(q.id, { status: 'accepted', updatedAt: Date.now() });
  };

  const deleteQuotation = async (q: Quotation) => {
    if (q.id == null) return;
    if (!confirm('ဈေးနှုန်းစာရင်း ' + q.quoteNo + ' ကို ဖျက်မည်လား?')) return;
    await db.quotations.delete(q.id);
    if (selected?.id === q.id) setSelected(null);
  };

  const copyAsNew = async (q: Quotation) => {
    let quoteNo = 'QT-' + format(new Date(), 'yyyyMMddHHmmss');
    const existingNos = new Set((await db.quotations.toArray()).map(x => x.quoteNo));
    let suffix = 2;
    while (existingNos.has(quoteNo)) { quoteNo = 'QT-' + format(new Date(), 'yyyyMMddHHmmss') + '-' + suffix; suffix += 1; }
    const now = Date.now();
    await db.quotations.add({
      quoteNo,
      items: JSON.parse(JSON.stringify(q.items)),
      subtotal: q.subtotal,
      discountAmount: q.discountAmount,
      discountType: q.discountType,
      discountValue: q.discountValue,
      taxAmount: q.taxAmount,
      total: q.total,
      customerName: q.customerName,
      customerPhone: q.customerPhone,
      tableId: q.tableId,
      tableName: q.tableName,
      orderType: q.orderType,
      validUntil: now + 7 * 24 * 60 * 60 * 1000,
      status: 'draft',
      notes: q.notes,
      createdBy: session?.username ?? 'unknown',
      createdAt: now,
      updatedAt: now,
    });
    alert('ဈေးနှုန်းစာရင်း ' + quoteNo + ' ထုတ်ပြီး');
  };

  const orderTypeLabel = (q: Quotation) => q.orderType === 'dine-in' ? 'ဆိုင်မှာစား' : q.orderType === 'takeaway' ? 'ယူသွားမည်' : q.orderType === 'delivery' ? 'ပို့ဆောင်မည်' : '';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <h1 className="font-display italic text-3xl md:text-4xl mb-1" style={{ color: 'var(--ink)' }}>ဈေးနှုန်းစာရင်း</h1>
          <p className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.6 }}>Quotation</p>
        </div>
        <Link href="/pos" className="px-6 py-3 rounded-xl text-xs font-black uppercase tracking-widest shadow-lg" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>ဈေးနှုန်းစာရင်း ထုတ်ရန် POS သို့ သွားမည်</Link>
      </div>

      <div className="flex gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2" size={16} style={{ color: 'var(--ink-light)' }} />
          <input type="text" placeholder="နံပါတ်၊ ဝယ်သူအမည်၊ ဖုန်း..."
            className="w-full rounded-xl py-3 pl-10 pr-4 text-sm focus:outline-none shadow-sm"
            style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value as 'all' | Quotation['status'])}
          className="rounded-xl py-3 px-3 text-sm font-bold focus:outline-none shadow-sm"
          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
          <option value="all">အခြေအနေ အားလုံး</option>
          <option value="draft">မူကြမ်း</option>
          <option value="sent">ပို့ပြီး</option>
          <option value="accepted">လက်ခံပြီး</option>
          <option value="expired">သက်တမ်းကုန်</option>
          <option value="converted">ရောင်းပြီး</option>
        </select>
      </div>

      <div className="space-y-2">
        {filtered.length === 0 && (
          <div className="py-12 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{search.trim() ? (
            <span>"{search}" နှင့်ကိုက်ညီသော ဈေးနှုန်းစာရင်း မတွေ့ပါ</span>
          ) : (quotations || []).length === 0 ? (
            <span>ဈေးနှုန်းစာရင်း မရှိပါ — POS တွင် ပစ္စည်းထည့်၍ ဈေးနှုန်းစာရင်း ထုတ်နိုင်သည်။</span>
          ) : (
            <span>ဈေးနှုန်းစာရင်း မတွေ့ပါ</span>
          )}</div>
        )}
        {filtered.map(q => {
          const eff = effectiveStatus(q);
          const convertible = eff === 'draft' || eff === 'sent' || eff === 'accepted';
          const editable = eff === 'draft' || eff === 'sent';
          const deletable = q.status === 'draft' || q.status === 'sent' || q.status === 'expired';
          const copyable = eff === 'expired' || q.status === 'accepted';
          const daysLeft = Math.ceil((q.validUntil - Date.now()) / 86400000);
          return (
            <div key={q.id} className="rounded-2xl border p-4 shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
              <div className="flex items-center justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>{q.quoteNo}</span>
                    <span className="text-[9px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded" style={STATUS_STYLE[eff]}>{STATUS_LABEL[eff]}</span>
                  </div>
                  <div className="text-xs truncate mt-1" style={{ color: 'var(--ink2)' }}>
                    {q.customerName || 'ဝယ်သူအမည် မရှိ'}{q.customerPhone ? ' · ' + q.customerPhone : ''}{q.tableName ? ' · ' + q.tableName : ''}{q.orderType ? ' · ' + orderTypeLabel(q) : ''}
                  </div>
                  <div className="text-[9px] font-mono mt-0.5" style={{ color: 'var(--ink-light)' }}>
                    {format(q.createdAt, 'dd/MM/yyyy HH:mm')} · သက်တမ်း {format(q.validUntil, 'dd/MM/yyyy')} အထိ{daysLeft > 0 && daysLeft <= 7 ? ' · ' + daysLeft + ' ရက် ကျန်' : ''}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>{q.total.toLocaleString()} Ks</div>
                </div>
              </div>
              <div className="flex gap-1.5 mt-3 flex-wrap">
                <button onClick={() => setSelected(q)}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest border"
                  style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                  <FileText size={10} /> ကြည့်မည်
                </button>
                <button onClick={() => openConvert(q)} disabled={!convertible}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest disabled:opacity-40"
                  style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                  ရောင်းချမှုအဖြစ် ပြောင်းမည်
                </button>
                {eff === 'draft' && (
                  <button onClick={() => markSent(q)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest border"
                    style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                    ပို့ပြီး မှတ်မည်
                  </button>
                )}
                {eff === 'sent' && (
                  <button onClick={() => markAccepted(q)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest border"
                    style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                    လက်ခံပြီး မှတ်မည်
                  </button>
                )}
                {editable && (
                  <button onClick={() => openEdit(q)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest border"
                    style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                    <Edit2 size={10} /> ပြင်ဆင်မည်
                  </button>
                )}
                {(q.status === 'sent' || q.status === 'accepted') && eff !== 'expired' && (
                  <button onClick={() => markExpired(q)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest border"
                    style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                    သက်တမ်းကုန်ကြောင်း မှတ်မည်
                  </button>
                )}
                {copyable && (
                  <button onClick={() => copyAsNew(q)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest border"
                    style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                    <Copy size={10} /> အသစ်ကူးမည်
                  </button>
                )}
                {deletable && canDeleteSales && (
                  <button onClick={() => deleteQuotation(q)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest text-red-500 border border-red-100">
                    <Trash2 size={10} /> ဖျက်မည်
                  </button>
                )}
              </div>
              {!editable && (
                <p className="text-[10px] font-bold mt-2" style={{ color: 'var(--ink-light)' }}>
                  {eff === 'accepted' ? 'လက်ခံပြီးသော စာရင်းကို ပြင်၍မရပါ — အသစ်ကူးပြီး ပြင်နိုင်သည်။' : eff === 'expired' ? 'သက်တမ်းကုန်သော စာရင်းကို ပြင်၍မရပါ — အသစ်ကူးပြီး ပြင်နိုင်သည်။' : 'ရောင်းပြီးသော စာရင်းကို ပြင်၍မရပါ — အသစ်ကူးပြီး ပြင်နိုင်သည်။'}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {selected && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setSelected(null)} />
          <div className="relative w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto border"
            style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center mb-5">
              <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>Quotation / ဈေးနှုန်းစာရင်း</h2>
              <button onClick={() => setSelected(null)} className="p-1.5 rounded-full hover:opacity-70" style={{ color: 'var(--ink)' }}>
                <X size={20} />
              </button>
            </div>
            <div className="rounded-2xl p-4 mb-4 space-y-1 text-sm" style={{ background: 'var(--card2)' }}>
              <div className="flex justify-between"><span style={{ color: 'var(--ink-light)' }}>နံပါတ်</span><span className="font-mono font-black" style={{ color: 'var(--ink)' }}>{selected.quoteNo}</span></div>
              <div className="flex justify-between"><span style={{ color: 'var(--ink-light)' }}>ရက်စွဲ</span><span style={{ color: 'var(--ink)' }}>{format(selected.createdAt, 'dd/MM/yyyy HH:mm')}</span></div>
              <div className="flex justify-between"><span style={{ color: 'var(--ink-light)' }}>သက်တမ်း</span><span style={{ color: 'var(--ink)' }}>ဤဈေးနှုန်း {format(selected.validUntil, 'dd/MM/yyyy')} အထိ အတည်ဖြစ်သည်</span></div>
              {selected.customerName && (<div className="flex justify-between"><span style={{ color: 'var(--ink-light)' }}>ဝယ်သူ</span><span style={{ color: 'var(--ink)' }}>{selected.customerName}{selected.customerPhone ? ' (' + selected.customerPhone + ')' : ''}</span></div>)}
              {(selected.tableName || selected.orderType) && (<div className="flex justify-between"><span style={{ color: 'var(--ink-light)' }}>စားပွဲ</span><span style={{ color: 'var(--ink)' }}>{selected.tableName ?? ''}{selected.tableName && selected.orderType ? ' · ' : ''}{orderTypeLabel(selected)}</span></div>)}
              <div className="flex justify-between"><span style={{ color: 'var(--ink-light)' }}>အခြေအနေ</span><span className="text-[9px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded" style={STATUS_STYLE[effectiveStatus(selected)]}>{STATUS_LABEL[effectiveStatus(selected)]}</span></div>
            </div>
            <div className="rounded-2xl p-4 mb-4 space-y-3" style={{ background: 'var(--card2)' }}>
              {selected.items.map((item, idx) => (
                <div key={item.lineKey ?? item.productId + '-' + idx}>
                  <div className="flex justify-between gap-3">
                    <span className="text-sm font-bold" style={{ color: 'var(--ink)' }}>{item.name} × {formatQty(item.quantity)}</span>
                    <span className="font-mono font-black text-sm shrink-0" style={{ color: 'var(--ink)' }}>{item.isGift ? 'FOC' : ((item.price - item.discountAmount) * item.quantity).toLocaleString()}</span>
                  </div>
                  {(item.modifiers ?? []).length > 0 && (
                    <div className="text-[9px] truncate" style={{ color: 'var(--ink-light)' }}>{item.modifiers!.map(m => m.optionName).join(', ')}</div>
                  )}
                  {item.area && (
                    <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{item.area.widthFt} ft × {item.area.lengthFt} ft = {item.area.sqFt} sq ft @ {item.area.ratePerSqFt}/sq ft</div>
                  )}
                </div>
              ))}
            </div>
            <div className="rounded-2xl p-4 mb-4 space-y-1 text-sm" style={{ background: 'var(--card2)' }}>
              <div className="flex justify-between"><span style={{ color: 'var(--ink-light)' }}>အသားတင်</span><span style={{ color: 'var(--ink)' }}>{selected.subtotal.toLocaleString()} Ks</span></div>
              {selected.discountAmount > 0 && (<div className="flex justify-between"><span style={{ color: 'var(--ink-light)' }}>စုစုပေါင်း လျှော့စျေး</span><span style={{ color: 'var(--ink)' }}>-{selected.discountAmount.toLocaleString()} Ks</span></div>)}
              {selected.taxAmount != null && selected.taxAmount > 0 && (<div className="flex justify-between"><span style={{ color: 'var(--ink-light)' }}>အခွန်</span><span style={{ color: 'var(--ink)' }}>{selected.taxAmount.toLocaleString()} Ks</span></div>)}
              <div className="flex justify-between font-black"><span style={{ color: 'var(--ink)' }}>ကျသင့်ငွေ</span><span style={{ color: 'var(--ink)' }}>{selected.total.toLocaleString()} Ks</span></div>
            </div>
            {selected.notes && (<p className="text-xs mb-4" style={{ color: 'var(--ink2)' }}>{selected.notes}</p>)}
            <p className="text-[9px] font-bold text-center mb-4" style={{ color: 'var(--ink-light)' }}>This is an estimate, not a receipt / ဤသည်မှာ ခန့်မှန်းဈေးနှုန်းစာရင်းသာ ဖြစ်ပြီး ငွေလက်ခံဖြတ်ပိုင်းမဟုတ်ပါ</p>
            <button onClick={() => { void printQuotationDocument(selected); }}
              className="w-full py-3.5 rounded-xl font-black uppercase tracking-widest text-xs flex items-center justify-center gap-2"
              style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
              <Printer size={14} /> Print ထုတ်မည်
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
