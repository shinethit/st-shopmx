'use client';

import React, { useState, useMemo } from 'react';
import { db, type CashSession, type CashMovement } from '@/lib/db';
import { printCashReport } from '@/lib/print';
import { useLiveQuery } from 'dexie-react-hooks';
import { format, startOfDay, endOfDay } from 'date-fns';
import { useAuth } from '@/hooks/use-auth';
import { Check, X, Printer, Lock, Unlock } from 'lucide-react';

function fmt(n: number) { return n.toLocaleString(); }

export default function CashPage() {
  const { session } = useAuth();
  const sessions = useLiveQuery(() => db.cashSessions.orderBy('openedAt').reverse().toArray());
  const sales = useLiveQuery(() => db.sales.toArray());
  const expenses = useLiveQuery(() => db.expenses.toArray());
  const credits = useLiveQuery(() => db.credits.toArray());
  const cashMovements = useLiveQuery(() => db.cashMovements.orderBy('createdAt').reverse().toArray());
  const movementLabel = (m: CashMovement) => m.type === 'refund' ? 'ပြန်အမ်းငွေ' : m.type === 'creditSettlement' ? 'ကြွေးပေးသွင်း' : m.type === 'cashIn' ? 'ငွေဝင်' : 'ငွေထွက်';
  const methodLabel = (m: string) => m === 'cash' ? 'ငွေသား' : m === 'kpay' ? 'KPay' : 'ကတ်';
  const [openingCash, setOpeningCash] = useState('');
  const [closingCash, setClosingCash] = useState('');
  const [notes, setNotes] = useState('');
  const [showOpen, setShowOpen] = useState(false);
  const [showClose, setShowClose] = useState(false);
  const [openError, setOpenError] = useState('');
  const [closeError, setCloseError] = useState('');
  const [mvAmount, setMvAmount] = useState('');
  const [mvReason, setMvReason] = useState('');
  const [mvKind, setMvKind] = useState<'cashIn' | 'cashOut'>('cashIn');
  const [mvError, setMvError] = useState('');
  const [showDenoms, setShowDenoms] = useState(false);
  const [denoms, setDenoms] = useState<Record<number, string>>({});

  const activeSession = useMemo(() => sessions?.find(s => !s.closedAt), [sessions]);

  // Calculate today's sales for active session
  const sessionStats = useMemo(() => {
    if (!activeSession || !sales) return null;
    const from = activeSession.openedAt;
    const to = Date.now();
    const daySales = sales.filter(s => s.createdAt >= from && s.createdAt <= to);
    const cashSales = daySales.filter(s => (s.paymentMethod as string) === 'cash').reduce((s, x) => s + x.total, 0);
    const kpaySales = daySales.filter(s => (s.paymentMethod as string) === 'kpay').reduce((s, x) => s + x.total, 0);
    const cardSales = daySales.filter(s => (s.paymentMethod as string) === 'card').reduce((s, x) => s + x.total, 0);
    const creditsTotal = (credits || []).filter(c => c.creditType === 'sale' && c.createdAt >= from && c.createdAt <= to).reduce((s, x) => s + x.total, 0);
    const totalSales = daySales.reduce((s, x) => s + x.total, 0);
    const dayExpenses = (expenses || []).filter(e => e.createdAt >= from && e.createdAt <= to && (e.method ?? 'cash') === 'cash')
      .reduce((s, e) => s + e.amount, 0);
    // v2.7 design section 4.2 (as amended by the C1 decision,
    // user 2026-12-06, and DQ-9 in v3.2): movements use the
    // sessionId capture ONLY — never the createdAt window. Old
    // sessions have no movements, so output is identical for them.
    // movementOut AND movementIn count CASH movements only: a
    // KPay/card refund or settlement is not drawer money and must
    // not change expectedCash. Day expenses count cash-paid
    // expenses only (legacy rows carry no method and count as cash).
    const movements = (cashMovements || []).filter(m => m.sessionId === activeSession.id);
    const movementIn = movements.filter(m => (m.type === 'cashIn' || m.type === 'creditSettlement') && m.method === 'cash').reduce((s, m) => s + m.amount, 0);
    const movementOut = movements.filter(m => (m.type === 'refund' || m.type === 'cashOut') && m.method === 'cash').reduce((s, m) => s + m.amount, 0);
    const expectedCash = activeSession.openingCash + cashSales - dayExpenses + movementIn - movementOut;
    return { cashSales, kpaySales, cardSales, creditsTotal, totalSales, dayExpenses, expectedCash, movementIn, movementOut, count: daySales.length };
  }, [activeSession, sales, expenses, credits, cashMovements]);

  const openSession = async () => {
    if (openingCash.trim() === '') { setOpenError('ဖွင့်ချိန်ငွေ ဖြည့်ပါ'); return; }
    if (activeSession) return;
    await db.cashSessions.add({
      openedBy: session?.username ?? 'unknown',
      openedAt: Date.now(),
      openingCash: parseFloat(openingCash) || 0,
    });
    setOpeningCash(''); setShowOpen(false);
  };

  const closeSession = async () => {
    if (closingCash.trim() === '') { setCloseError('စစ်ဆေးတွေ့သည့် Cash ဖြည့်ပါ'); return; }
    if (!activeSession?.id || !sessionStats) return;
    await db.cashSessions.update(activeSession.id, {
      closedAt: Date.now(),
      closedBy: session?.username ?? 'unknown',
      closingCash: parseFloat(closingCash) || 0,
      expectedCash: sessionStats.expectedCash,
      notes: notes.trim(),
    });
    setClosingCash(''); setNotes(''); setShowClose(false);
  };

  const addManualMovement = async () => {
    const amt = parseFloat(mvAmount) || 0;
    if (amt <= 0) { setMvError('ပမာဏ ဖြည့်ပါ (0 ထက်ကြီးရမည်)'); return; }
    if (!activeSession?.id) { setMvError('Session ဖွင့်ထားမှ ငွေဝင်/ငွေထွက် မှတ်နိုင်သည်'); return; }
    await db.cashMovements.add({
      sessionId: activeSession.id,
      type: mvKind, amount: amt, method: 'cash',
      reason: mvReason.trim() || (mvKind === 'cashIn' ? 'လက်ဖြင့် ငွေဝင်' : 'လက်ဖြင့် ငွေထွက်'),
      createdBy: session?.username ?? 'unknown', createdAt: Date.now(),
    });
    setMvAmount(''); setMvReason(''); setMvError('');
  };

  const printReport = () => {
    if (!activeSession || !sessionStats) return;
    void printCashReport({ session: activeSession, stats: sessionStats, closingCashText: closingCash });
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="font-display italic text-4xl mb-2" style={{ color: 'var(--ink)' }}>Cash Session</h1>
        <p className="text-xs font-bold uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.7 }}>တစ်ရက်ဖွင့်/ပိတ် ငွေစာရင်း</p>
      </div>

      {/* Active session status */}
      {activeSession ? (
        <div className="rounded-2xl border-2 p-5 space-y-4" style={{ borderColor: 'var(--gold)', background: 'var(--card)' }}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="font-black text-sm" style={{ color: 'var(--ink)' }}>Session ဖွင့်နေဆဲ</span>
            </div>
            <span className="text-xs font-mono" style={{ color: 'var(--ink-light)' }}>
              {format(new Date(activeSession.openedAt), 'dd/MM/yy HH:mm')} — {activeSession.openedBy}
            </span>
          </div>

          {sessionStats && (
            <div className="grid grid-cols-2 gap-3 st-stats">
              {[
                { label: 'ဖွင့်ချိန်ငွေ', value: activeSession.openingCash, color: 'var(--ink)' },
                { label: 'ရောင်းအားစုစုပေါင်း', value: sessionStats.totalSales, color: 'var(--gold)' },
                { label: 'Cash ရောင်း', value: sessionStats.cashSales, color: 'var(--ink)' },
                { label: 'KPay ရောင်း', value: sessionStats.kpaySales, color: 'var(--ink)' },
                { label: 'Card ရောင်း', value: sessionStats.cardSales, color: 'var(--ink)' },
                { label: 'အကြွေးရောင်း', value: sessionStats.creditsTotal, color: '#f59e0b' },
                { label: 'ကုန်ကျစရိတ်', value: sessionStats.dayExpenses, color: '#ef4444' },
                { label: 'ငွေဝင် (Movement)', value: sessionStats.movementIn, color: '#059669' },
                { label: 'ငွေထွက် (Movement)', value: sessionStats.movementOut, color: '#ef4444' },
                { label: 'ရှိသင့်သော Cash', value: sessionStats.expectedCash, color: 'var(--gold)', bold: true },
                { label: 'ရောင်းကြိမ်', value: sessionStats.count, color: 'var(--ink)', unit: 'ကြိမ်' },
              ].map(s => (
                <div key={s.label} className="rounded-xl p-3" style={{ background: 'var(--card2)' }}>
                  <div className="text-[9px] uppercase font-black tracking-widest mb-1" style={{ color: 'var(--ink-light)' }}>{s.label}</div>
                  <div className={`font-mono font-black text-xl ${s.bold ? 'text-2xl' : ''}`} style={{ color: s.color }}>
                    {typeof s.value === 'number' ? s.value.toLocaleString() : s.value}
                    <span className="text-sm font-bold ml-1">{s.unit ?? 'Ks'}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
          <p className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>ကုန်ကျစရိတ်တွင် ငွေသားဖြင့် ပေးချေသည်များသာ ရေတွက်သည်။</p>

          <div className="flex gap-3">
            <button onClick={printReport}
              className="flex items-center gap-2 px-4 py-3 rounded-xl font-black text-xs uppercase tracking-widest border"
              style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
              <Printer size={14} /> အစီရင်ခံ ထုတ်မည် (မပိတ်သေး)
            </button>
            <button onClick={() => setShowClose(true)}
              className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl font-black text-xs uppercase tracking-widest"
              style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}>
              <Lock size={14} /> Session ပိတ်မည်
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border-2 border-dashed p-8 text-center" style={{ borderColor: 'var(--line)' }}>
          <Unlock size={32} className="mx-auto mb-3 opacity-30" />
          <p className="font-display italic text-xl mb-1 opacity-40">Session မဖွင့်ရသေး</p>
          <p className="text-xs font-bold opacity-30 mb-2">တစ်ရက်ရောင်းဖို့ Session ဖွင့်ပါ</p>
          <p className="text-xs font-bold opacity-50 mb-4 max-w-md mx-auto">Session ဖွင့်ထားမှ ထိုနေ့ရောင်းအားကို တစ်ရက်စာ ခွဲတွက်သည်။ Session မဖွင့်ဘဲ ရောင်းလျှင် ထိုရောင်းအားကို ဤနေရာတွင် ခွဲတွက်၍မရပါ။</p>
          <button onClick={() => setShowOpen(true)}
            className="px-8 py-3 rounded-xl font-black text-sm uppercase tracking-widest"
            style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
            Session ဖွင့်မည်
          </button>
        </div>
      )}

      {/* Manual cash movement (DQ-9) */}
      {activeSession && (
        <div className="rounded-2xl border p-4 space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
          <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>ငွေဝင် / ငွေထွက် မှတ်တမည်</h2>
          <div className="flex gap-2">
            {([['cashIn', 'ငွေဝင်'], ['cashOut', 'ငွေထွက်']] as const).map(([id, label]) => (
              <button key={id} type="button" onClick={() => setMvKind(id)}
                className="flex-1 py-2.5 rounded-xl font-black text-xs uppercase tracking-widest border"
                style={mvKind === id ? { background: 'var(--ink)', borderColor: 'var(--ink)', color: 'var(--gold-pale)' } : { borderColor: 'var(--line)', color: 'var(--ink)' }}>{label}</button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <input type="number" value={mvAmount} onChange={e => { setMvAmount(e.target.value); setMvError(''); }} placeholder="ပမာဏ (Ks)"
              className="rounded-xl p-3 font-mono font-black text-sm focus:outline-none"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            <input value={mvReason} onChange={e => setMvReason(e.target.value)} placeholder="အကြောင်းရင်း (ရွေးချယ်နိုင်)"
              className="rounded-xl p-3 text-sm focus:outline-none"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
          </div>
          {mvError && (<div className="text-xs font-bold text-red-500">{mvError}</div>)}
          <button onClick={addManualMovement} className="w-full py-3 rounded-xl font-black text-xs uppercase tracking-widest" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>မှတ်တမည်</button>
          <p className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>လက်ဖြင့် မှတ်သော ငွေသားလှုပ်ရှားမှုများသာ ဤ Session ၏ ရှိသင့်သော Cash တွင် ပါဝင်သည်။</p>
        </div>
      )}

      {/* Session movements (v2.7 section 4.2) + unassigned (section 4.3) */}
      {activeSession && (cashMovements || []).filter(m => m.sessionId === activeSession.id).length > 0 && (
        <div>
          <h2 className="font-display italic text-xl mb-3" style={{ color: 'var(--ink)' }}>Session ငွေလှုပ်ရှားမှုများ</h2>
          <div className="rounded-2xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            {(cashMovements || []).filter(m => m.sessionId === activeSession.id).map(m => (
              <div key={m.id} className="flex items-center justify-between px-4 py-3 border-b last:border-b-0" style={{ borderColor: 'var(--line)' }}>
                <div className="min-w-0">
                  <div className="text-sm font-bold" style={{ color: 'var(--ink)' }}>{movementLabel(m)} · {methodLabel(m.method)}</div>
                  <div className="text-[10px] font-mono truncate" style={{ color: 'var(--ink-light)' }}>{format(new Date(m.createdAt), 'dd/MM HH:mm')} · {m.createdBy}{m.reason ? ' · ' + m.reason : ''}{m.method !== 'cash' ? ' · ငွေသားအံဆွဲထဲမှ မဟုတ်' : ''}</div>
                </div>
                <div className={`font-mono font-black text-sm shrink-0 ${m.type === 'refund' || m.type === 'cashOut' ? 'text-red-500' : 'text-emerald-600'}`}>
                  {m.type === 'refund' || m.type === 'cashOut' ? '-' : '+'}{fmt(m.amount)} Ks
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {(cashMovements || []).filter(m => m.sessionId === undefined).length > 0 && (
        <div>
          <h2 className="font-display italic text-xl mb-3" style={{ color: 'var(--ink)' }}>Session မပါသော ငွေလှုပ်ရှားမှုများ</h2>
          <p className="text-[10px] font-bold opacity-50 mb-2">မည်သည့် Session ၏ expectedCash တွင်မှ မပါဝင်ပါ။ နောက်ဖွင့်သော Session ကလည်း မယူပါ။ ဤငွေကို နောက် Session ဖွင့်ချိန်ငွေထဲ ထည့်ရေတွက်ပါ — ဤစာရင်းတွင် သီးခြားပြထားခြင်းသာ ဖြစ်သည်။</p>
          <div className="rounded-2xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            {(cashMovements || []).filter(m => m.sessionId === undefined).map(m => (
              <div key={m.id} className="flex items-center justify-between px-4 py-3 border-b last:border-b-0" style={{ borderColor: 'var(--line)' }}>
                <div className="min-w-0">
                  <div className="text-sm font-bold" style={{ color: 'var(--ink)' }}>{movementLabel(m)} · {methodLabel(m.method)}</div>
                  <div className="text-[10px] font-mono truncate" style={{ color: 'var(--ink-light)' }}>{format(new Date(m.createdAt), 'dd/MM HH:mm')} · {m.createdBy}{m.reason ? ' · ' + m.reason : ''}{m.method !== 'cash' ? ' · ငွေသားအံဆွဲထဲမှ မဟုတ်' : ''}</div>
                </div>
                <div className={`font-mono font-black text-sm shrink-0 ${m.type === 'refund' || m.type === 'cashOut' ? 'text-red-500' : 'text-emerald-600'}`}>
                  {m.type === 'refund' || m.type === 'cashOut' ? '-' : '+'}{fmt(m.amount)} Ks
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Past sessions */}
      {(sessions || []).filter(s => s.closedAt).length > 0 && (
        <div>
          <h2 className="font-display italic text-xl mb-3" style={{ color: 'var(--ink)' }}>မှတ်တမ်းများ (နောက်ဆုံး ၁၀ ခု)</h2>
          <div className="rounded-2xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            {(sessions || []).filter(s => s.closedAt).slice(0, 10).map(s => {
              const diff = (s.closingCash ?? 0) - (s.expectedCash ?? 0);
              return (
                <div key={s.id} className="flex items-center justify-between px-4 py-3 border-b last:border-b-0" style={{ borderColor: 'var(--line)' }}>
                  <div>
                    <div className="text-sm font-bold" style={{ color: 'var(--ink)' }}>
                      {format(new Date(s.openedAt), 'dd/MM/yy')} — {s.openedBy}
                    </div>
                    <div className="text-[10px] font-mono" style={{ color: 'var(--ink-light)' }}>
                      {format(new Date(s.openedAt), 'HH:mm')} → {s.closedAt ? format(new Date(s.closedAt), 'HH:mm') : '—'}
                    </div>
                    {s.closingCash !== undefined && (
                      <div className="text-[10px] font-mono" style={{ color: 'var(--ink-light)' }}>
                        ပိတ်: {fmt(s.closingCash)} · ရှိ: {fmt(s.expectedCash ?? 0)}
                      </div>
                    )}
                    {s.notes && (
                      <div className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>
                        မှတ်စု: {s.notes}
                      </div>
                    )}
                  </div>
                  <div className="text-right">
                    <div className="font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>
                      ဖွင့်: {fmt(s.openingCash)} Ks
                    </div>
                    {s.closingCash !== undefined && (
                      <div className={`text-xs font-black ${diff >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                        {diff >= 0 ? '+' : ''}{fmt(diff)} Ks
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Open session modal */}
      {showOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setShowOpen(false)} />
          <div className="relative rounded-3xl p-6 w-80 border shadow-2xl" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <h3 className="font-display italic text-xl mb-4" style={{ color: 'var(--ink)' }}>Session ဖွင့်မည်</h3>
            <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ဖွင့်ချိန်ငွေ (Ks)</label>
            <input type="number" value={openingCash} onChange={e => { setOpeningCash(e.target.value); setOpenError(''); }} autoFocus placeholder="0"
              className="w-full rounded-xl p-3 font-mono font-black text-2xl focus:outline-none mb-1"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            {openError && (<div className="text-xs font-bold text-red-500 mb-3">{openError}</div>)}
            {!openError && (<div className="mb-3" />)}
            <div className="flex gap-3">
              <button onClick={() => setShowOpen(false)} className="flex-1 py-3 rounded-xl font-black text-xs uppercase border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်တော့</button>
              <button onClick={openSession} className="flex-1 py-3 rounded-xl font-black text-xs uppercase" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>ဖွင့်မည်</button>
            </div>
          </div>
        </div>
      )}

      {/* Close session modal */}
      {showClose && sessionStats && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setShowClose(false)} />
          <div className="relative rounded-3xl p-6 w-80 border shadow-2xl" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <h3 className="font-display italic text-xl mb-4" style={{ color: 'var(--ink)' }}>Session ပိတ်မည်</h3>
            <div className="rounded-xl p-3 mb-4" style={{ background: 'var(--card2)' }}>
              <div className="flex justify-between text-sm font-bold mb-1">
                <span style={{ color: 'var(--ink-light)' }}>ရှိသင့်သော Cash</span>
                <span className="font-mono" style={{ color: 'var(--gold)' }}>{fmt(sessionStats.expectedCash)} Ks</span>
              </div>
              <div className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>ဖွင့်ချိန်ငွေ + Cash ရောင်း − ကုန်ကျစရိတ် + ငွေဝင် − ငွေထွက် = ရှိသင့်သော Cash</div>
            </div>
            <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>စစ်ဆေးတွေ့သည့် Cash (Ks)</label>
            <input type="number" value={closingCash} onChange={e => { setClosingCash(e.target.value); setCloseError(''); }} autoFocus placeholder="0"
              className="w-full rounded-xl p-3 font-mono font-black text-2xl focus:outline-none mb-1"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            <div className="text-[10px] font-bold mb-1" style={{ color: 'var(--ink-light)' }}>အရွက်နှင့် အကြွေအားလုံး ရေတွက်၍ စုစုပေါင်း ရိုက်ထည့်ပါ</div>
            {closeError && (<div className="text-xs font-bold text-red-500 mb-1">{closeError}</div>)}
            {closingCash && (
              <div className="text-center mb-3">
                <div className={`text-sm font-black ${(parseFloat(closingCash)||0) >= sessionStats.expectedCash ? 'text-emerald-600' : 'text-red-500'}`}>
                  {(parseFloat(closingCash)||0) >= sessionStats.expectedCash ? '+' : ''}
                  {fmt((parseFloat(closingCash)||0) - sessionStats.expectedCash)} Ks
                </div>
                <div className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>
                  {(parseFloat(closingCash)||0) - sessionStats.expectedCash >= 0 ? 'ပိုနေသည် — အံဆွဲထဲ ရှိနေသည်ထက် ပိုသည်' : 'လိုနေသည် — အံဆွဲထဲ ရှိနေသည်ထက် လိုသည်'}
                </div>
              </div>
            )}
            <button type="button" onClick={() => setShowDenoms(!showDenoms)} className="w-full py-2.5 rounded-xl font-black text-xs uppercase tracking-widest border mb-3" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
              အရွက်ရေတွက်ခြင်း အကူအညီ {showDenoms ? '▲' : '▼'}
            </button>
            {showDenoms && (
              <div className="rounded-xl p-3 mb-3 space-y-2" style={{ background: 'var(--card2)' }}>
                {[20000, 10000, 5000, 1000, 500, 200, 100, 50].map(d => (
                  <div key={d} className="flex items-center gap-2">
                    <span className="font-mono font-black text-xs w-16" style={{ color: 'var(--ink)' }}>{d.toLocaleString()}</span>
                    <span className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>×</span>
                    <input type="number" min="0" value={denoms[d] ?? ''} onChange={e => setDenoms(prev => ({ ...prev, [d]: e.target.value }))}
                      placeholder="အရွက်"
                      className="flex-1 rounded-lg p-2 font-mono font-black text-sm focus:outline-none"
                      style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                    <span className="font-mono text-xs w-20 text-right" style={{ color: 'var(--ink)' }}>{((parseInt(denoms[d] || '0', 10) || 0) * d).toLocaleString()}</span>
                  </div>
                ))}
                <div className="flex justify-between items-center border-t pt-2" style={{ borderColor: 'var(--line)' }}>
                  <span className="text-xs font-bold" style={{ color: 'var(--ink-light)' }}>စုစုပေါင်း</span>
                  <span className="font-mono font-black text-sm" style={{ color: 'var(--gold)' }}>{[20000, 10000, 5000, 1000, 500, 200, 100, 50].reduce((s, d) => s + d * (parseInt(denoms[d] || '0', 10) || 0), 0).toLocaleString()} Ks</span>
                </div>
                <button type="button" onClick={() => { setClosingCash(String([20000, 10000, 5000, 1000, 500, 200, 100, 50].reduce((s, d) => s + d * (parseInt(denoms[d] || '0', 10) || 0), 0))); setCloseError(''); }}
                  className="w-full py-2.5 rounded-xl font-black text-xs uppercase tracking-widest" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                  စုစုပေါင်းကို စစ်ဆေးတွေ့သည့် Cash တွင် ထည့်မည်
                </button>
                <p className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>ရေတွက်ထားသော ငွေသား အကွက်ကသာ အတည်ဖြစ်သည် — လိုအပ်လျှင် ထည့်ပြီးနောက် ပြင်နိုင်သည်။</p>
              </div>
            )}
            <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="မှတ်စု (မဖြစ်မနေ မဟုတ်)"
              className="w-full rounded-xl p-2.5 text-sm focus:outline-none mb-4"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            <div className="flex gap-3">
              <button onClick={() => setShowClose(false)} className="flex-1 py-3 rounded-xl font-black text-xs uppercase border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်တော့</button>
              <button onClick={closeSession} className="flex-1 py-3 rounded-xl font-black text-xs uppercase" style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}>ပိတ်မည်</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}