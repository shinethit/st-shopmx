'use client';

// Stock-Take (v2.8): count all stock, confirm variances, apply
// deltas. History is never gated: the list, completed detail and
// reports stay readable when the module is OFF; only starting,
// counting and applying hide. Route gate (edit_inventory) lives
// in components/AppLayout.tsx; the variance VALUE column is
// gated by view_costs, like the Inventory cost column.
import React, { useMemo, useRef, useState } from 'react';
import { db, type Product, type StockTake, type StockTakeLine, type ShopModules } from '@/lib/db';
import { DEFAULT_MODULES } from '@/lib/modules';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '@/hooks/use-auth';
import { roundQty, formatQty, formatLevels } from '@/lib/stock';
import { printCountSheetDocument, printVarianceDocument } from '@/lib/print';
import Link from 'next/link';
import { format } from 'date-fns';
import { Search, Plus, Printer, AlertTriangle } from 'lucide-react';

// The one reason code a take writes. It is a StockLog reason-code
// value only — it is deliberately NOT a chip in AdjustModal: a
// manual adjustment is not a stock-take and must never be
// labelled as one.
const STOCKTAKE_REASON = 'စတော့ကောက်';

function buildTakeNo(now: number): string {
  return 'ST-' + format(new Date(now), 'yyyyMMddHHmmss');
}

// Variance is computed on read, never stored. An uncounted line
// (countedQty null) has variance 0 for display.
function varianceQtyOf(line: StockTakeLine): number {
  return roundQty((line.countedQty === null ? line.systemQty : line.countedQty) - line.systemQty);
}

function varianceValueOf(line: StockTakeLine): number {
  return Math.abs(varianceQtyOf(line)) * line.costAtTake;
}

function scopeLabel(take: StockTake): string {
  if (take.scope === 'category') return take.categoryName || 'အမျိုးအစား';
  return 'အားလုံး';
}

export default function StockTakesPage() {
  const { session } = useAuth();
  const userRecord = useLiveQuery(
    async () => (session?.userId ? db.users.get(session.userId) : undefined),
    [session?.userId]
  );
  const canViewCosts = session?.role === 'admin' || (userRecord?.permissions ?? []).includes('view_costs');
  const settingsRow = useLiveQuery(() => db.settings.toCollection().first());
  const modules: ShopModules = { ...DEFAULT_MODULES, ...(settingsRow?.modules ?? {}) };
  const stocktakeOn = modules.stocktake === true;
  const unitsOn = modules.units === true;

  const takes = useLiveQuery(() => db.stockTakes.orderBy('startedAt').reverse().toArray());
  const allProducts = useLiveQuery(() => db.products.toArray());

  const [view, setView] = useState<'list' | 'count' | 'review'>('list');
  const [selectedTakeId, setSelectedTakeId] = useState<number | null>(null);
  const [showStart, setShowStart] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newScope, setNewScope] = useState<'all' | 'category'>('all');
  const [newCategory, setNewCategory] = useState('');
  const [starting, setStarting] = useState(false);
  const [search, setSearch] = useState('');
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [lineFactors, setLineFactors] = useState<Record<number, number>>({});
  const [noteOpenId, setNoteOpenId] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [flashId, setFlashId] = useState<number | null>(null);
  const [applying, setApplying] = useState(false);
  // F89/DQ-3: start-form failures show inline, never via alert.
  const [startError, setStartError] = useState<string | null>(null);
  // DQ-7/F91: system quantities shown by default; the toggle also
  // drives the printed count sheet.
  const [showSystemQty, setShowSystemQty] = useState(true);
  // F97: counted zero-variance lines are hidden in review until
  // the user asks to see them.
  const [showZeroLines, setShowZeroLines] = useState(false);
  const focusDisplayRef = useRef<Record<number, string>>({});
  const inputRefs = useRef<Record<number, HTMLInputElement | null>>({});

  const selectedTake = useMemo(
    () => (takes || []).find(t => t.id === selectedTakeId) || null,
    [takes, selectedTakeId]
  );
  const selectedLines = useLiveQuery(
    () => selectedTakeId != null ? db.stockTakeLines.where('takeId').equals(selectedTakeId).toArray() : Promise.resolve([] as StockTakeLine[]),
    [selectedTakeId]
  );

  const productById = useMemo(() => {
    const m = new Map<string, Product>();
    for (const p of allProducts || []) m.set(String(p.id), p);
    return m;
  }, [allProducts]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const p of allProducts || []) {
      const c = p.category.trim();
      if (c) set.add(c);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allProducts]);

  // F89: live count of countable lines in the chosen scope
  // (services + recipe dishes excluded, categories trimmed on
  // both sides — the same rule startTake snapshots with).
  const scopeLineCount = useMemo(() => {
    const list = (allProducts || []).filter(p => !p.isService && !(p.recipe && p.recipe.length > 0));
    if (newScope === 'all') return list.length;
    if (!newCategory) return 0;
    return list.filter(p => p.category.trim() === newCategory).length;
  }, [allProducts, newScope, newCategory]);
  const openDrafts = useMemo(() => (takes || []).filter(t => t.status === 'draft'), [takes]);
  const sameScopeDraft = useMemo(() => {
    if (newScope === 'all') return openDrafts.length > 0;
    return openDrafts.some(t => t.scope === 'category' && t.categoryName === newCategory);
  }, [openDrafts, newScope, newCategory]);

  // ── Start a take: snapshot INSIDE one transaction ──
  // The snapshot reads products in the SAME transaction that
  // creates the header + lines, so a sale between read and write
  // can never corrupt the baseline. Excluded at snapshot time:
  // service products and recipe dishes (their ingredients are
  // counted as ordinary products).
  const startTake = async () => {
    if (!stocktakeOn || starting) return;
    setStarting(true);
    try {
      const now = Date.now();
      // Sithu class 1: same-second takes collided on the bare
      // timestamp. First candidate keeps the plain pattern; on
      // collision append -2, -3, ... from a fresh read.
      const takeBase = buildTakeNo(now);
      let takeNo = takeBase;
      const usedTakeNos = new Set((await db.stockTakes.toArray()).map(t => t.takeNo));
      let takeSuffix = 2;
      while (usedTakeNos.has(takeNo)) { takeNo = takeBase + '-' + takeSuffix; takeSuffix += 1; }
      const scope = newScope;
      const categoryName = scope === 'category' ? newCategory : undefined;
      if (scope === 'category' && !categoryName) {
        setStartError('အမျိုးအစား ရွေးပါ');
        setStarting(false);
        return;
      }
      let newTakeId: number | null = null;
      await db.transaction('rw', db.products, db.stockTakes, db.stockTakeLines, async () => {
        const inScope = (await db.products.toArray())
          .filter(p => !p.isService && !(p.recipe && p.recipe.length > 0))
          .filter(p => scope === 'all' || p.category.trim() === categoryName)
          .sort((a, b) => a.name.localeCompare(b.name));
        if (inScope.length === 0) throw new Error('EMPTY_SCOPE');
        const id = await db.stockTakes.add({
          takeNo,
          title: newTitle.trim() || undefined,
          scope,
          categoryName,
          status: 'draft',
          startedBy: session?.username ?? 'unknown',
          startedAt: now,
          lineCount: inScope.length,
          countedCount: 0,
          totalVarianceValue: 0,
          createdAt: now,
          updatedAt: now,
        });
        newTakeId = id as number;
        await db.stockTakeLines.bulkAdd(inScope.map(p => ({
          takeId: newTakeId as number,
          productId: String(p.id),
          productName: p.name,
          systemQty: roundQty(p.stock),
          countedQty: null,
          costAtTake: p.cost ?? 0,
          unit: p.unit,
          createdAt: now,
          updatedAt: now,
        })));
      });
      if (newTakeId == null) throw new Error('NO_TAKE_ID');
      setShowStart(false);
      setNewTitle('');
      setSelectedTakeId(newTakeId);
      setSearch('');
      setDrafts({});
      setView('count');
    } catch (e) {
      if (e instanceof Error && e.message === 'EMPTY_SCOPE') {
        setStartError('ရေတွက်ရန် ပစ္စည်း မရှိပါ');
      } else {
        alert('စတင်၍ မရပါ — ထပ်ကြိုးစားပါ');
      }
    } finally {
      setStarting(false);
    }
  };

  // ── Save one counted row (blur / Enter) ──
  // Each save is a small transaction: the line fields + the
  // header countedCount recompute. A count interrupted mid-way
  // loses nothing. countedQty null = uncounted; a typed 0 is
  // stored as 0 — the two are never confused (explicit null
  // checks only, never a falsy check on countedQty).
  const saveCounted = async (line: StockTakeLine, baseQty: number | null) => {
    const counted = baseQty === null ? null : roundQty(baseQty);
    try {
      await db.transaction('rw', db.stockTakeLines, db.stockTakes, async () => {
        await db.stockTakeLines.update(line.id!, {
          countedQty: counted,
          countedBy: session?.username ?? 'unknown',
          countedAt: Date.now(),
          updatedAt: Date.now(),
        });
        const all = await db.stockTakeLines.where('takeId').equals(line.takeId).toArray();
        const countedCount = all.filter(l => l.countedQty !== null).length;
        await db.stockTakes.update(line.takeId, { countedCount, updatedAt: Date.now() });
      });
    } catch {
      alert('သိမ်းဆည်း၍ မရပါ — ထပ်ကြိုးစားပါ');
    }
  };

  const factorFor = (line: StockTakeLine): number => {
    return lineFactors[line.id!] ?? 1;
  };

  const displayFor = (line: StockTakeLine, factor: number): string => {
    if (line.countedQty === null) return '';
    return formatQty(roundQty(line.countedQty / factor));
  };

  const commitDraft = (line: StockTakeLine) => {
    const id = line.id!;
    const raw = drafts[id];
    if (raw === undefined) return;
    const focusVal = focusDisplayRef.current[id];
    setDrafts(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (raw === focusVal) return;
    const factor = factorFor(line);
    if (raw.trim() === '') {
      void saveCounted(line, null);
      return;
    }
    const entered = unitsOn ? roundQty(parseFloat(raw)) : parseInt(raw, 10);
    if (!Number.isFinite(entered) || entered < 0) {
      alert('အရေအတွက် မှန်ကန်စွာ ဖြည့်ပါ');
      return;
    }
    void saveCounted(line, roundQty(entered * factor));
  };

  const saveNote = async (line: StockTakeLine, text: string) => {
    try {
      await db.stockTakeLines.update(line.id!, { note: text.trim() || undefined, updatedAt: Date.now() });
    } catch {
      alert('မှတ်ချက် သိမ်း၍ မရပါ');
    }
  };

  // ── Apply: ONE transaction, DELTA only, never overwrite ──
  // Status is re-read inside the transaction, so a double tap, a
  // double submit, or a synced completion all land on the guard.
  // Each variance line re-reads the product FRESH and applies
  // delta = countedQty - systemQty to CURRENT stock: a sale made
  // while counting composes correctly by construction. A product
  // deleted mid-count is skipped (its line stays, no write, no
  // log row) so the apply never fails on one missing product.
  // The skip is REPORTED, never silent: skipped product names
  // are collected and shown in an alert after the apply commits.
  const applyTake = async (take: StockTake, lines: StockTakeLine[]) => {
    if (applying) return;
    // F90(c): nothing counted yet — apply is blocked, never a
    // zero-variance completion.
    if (lines.filter(l => l.countedQty !== null).length === 0) { alert('တစ်လိုင်းမျှ မရေရသေးပါ — အနည်းဆုံး တစ်လိုင်း ရေတွက်ပြီးမှ အတည်ပြုနိုင်သည်။'); return; }
    const varianceLines = lines.filter(l => l.countedQty !== null && varianceQtyOf(l) !== 0);
    const totalValue = varianceLines.reduce((s, l) => s + varianceValueOf(l), 0);
    const uncountedCount = lines.filter(l => l.countedQty === null).length;
    // F90(b): the confirm gains the uncounted count ONLY — the
    // total value stays ungated, exactly as v2.8 left it (F98
    // exclusion: the value is not gated by canViewCosts here).
    if (!confirm('ကွာခြားမှု ' + varianceLines.length + ' လိုင်း၊ စုစုပေါင်း တန်ဖိုး ' + totalValue.toLocaleString() + ' Ks ကို အတည်ပြုမည်။ မရေရသေး ' + uncountedCount + ' လိုင်း ရှိသည်။ အတည်ပြုပြီးလျှင် ပြန်ပြင်၍မရပါ။ ဆက်လုပ်မည်လား?')) return;
    setApplying(true);
    try {
      const deltas: Array<{ productId: string; delta: number; baseStock: number }> = [];
      let appliedTotal = 0;
      const skippedNames: string[] = [];
      await db.transaction('rw', db.products, db.stockTakes, db.stockTakeLines, db.stockLogs, async () => {
        const header = await db.stockTakes.get(take.id!);
        if (!header || header.status !== 'draft') throw new Error('NOT_DRAFT');
        const ls = await db.stockTakeLines.where('takeId').equals(take.id!).toArray();
        for (const line of ls) {
          if (line.countedQty === null) continue;
          const delta = roundQty(line.countedQty - line.systemQty);
          if (delta === 0) continue;
          const numericId = Number(line.productId);
          const fresh = Number.isFinite(numericId) ? await db.products.get(numericId) : undefined;
          if (!fresh) { skippedNames.push(line.productName); continue; }
          const currentStock = fresh.stock;
          const newStock = roundQty(currentStock + delta);
          await db.products.update(fresh.id!, { stock: newStock, updatedAt: Date.now() });
          await db.stockLogs.add({
            productId: line.productId,
            productName: line.productName,
            oldStock: currentStock,
            newStock,
            delta,
            reason: STOCKTAKE_REASON,
            note: line.note ?? '',
            costAtWriteOff: line.costAtTake,
            value: Math.abs(delta) * line.costAtTake,
            unit: line.unit,
            createdBy: session?.username ?? 'unknown',
            createdAt: Date.now(),
            takeUid: header.uid,
          });
          deltas.push({ productId: line.productId, delta, baseStock: currentStock });
          appliedTotal += Math.abs(delta) * line.costAtTake;
        }
        await db.stockTakes.update(take.id!, {
          status: 'completed',
          completedBy: session?.username ?? 'unknown',
          completedAt: Date.now(),
          totalVarianceValue: roundQty(appliedTotal),
          updatedAt: Date.now(),
        });
      });
      // Outbox delta bookkeeping AFTER commit (AdjustModal
      // pattern): never fails the apply.
      try {
        const syncMod = await import('@/lib/sync');
        for (const d of deltas) await syncMod.recordStockDelta(d.productId, d.delta, d.baseStock);
      } catch { /* absolute-value outbox entry already queued */ }
      if (skippedNames.length > 0) {
        alert('ပစ္စည်း ' + skippedNames.length + ' ခု ဖျက်ပြီးဖြစ်သဖြင့် ၎င်းတို့၏ ကွာခြားမှု မထည့်သွင်းပါ: ' + skippedNames.slice(0, 5).join(', '));
      }
      setApplying(false);
    } catch (e) {
      setApplying(false);
      if (e instanceof Error && e.message === 'NOT_DRAFT') {
        alert('ဤကောက်ယူမှု အတည်ပြုပြီးဖြစ်သည်');
        return;
      }
      alert('အတည်ပြုမှု မအောင်မြင်ပါ — ထပ်ကြိုးစားပါ');
    }
  };

  const printCountSheet = async (take: StockTake, lines: StockTakeLine[]) => {
    try {
      await printCountSheetDocument(take, lines, showSystemQty);
    } catch {
      alert('ထုတ်၍ မရပါ — ထပ်ကြိုးစားပါ');
    }
  };

  const printVariance = async (take: StockTake, lines: StockTakeLine[]) => {
    try {
      await printVarianceDocument(take, lines, canViewCosts);
    } catch {
      alert('ထုတ်၍ မရပါ — ထပ်ကြိုးစားပါ');
    }
  };

  // F94: a draft take can be discarded — header + lines in one
  // transaction. Completed takes stay undeletable.
  const deleteDraftTake = async (take: StockTake) => {
    if (!confirm('"' + (take.title || take.takeNo) + '" ကောက်ယူမှုကို ဖျက်မည်လား?')) return;
    await db.transaction('rw', db.stockTakes, db.stockTakeLines, async () => {
      await db.stockTakeLines.where('takeId').equals(take.id!).delete();
      await db.stockTakes.delete(take.id!);
    });
    if (selectedTakeId === take.id) { setSelectedTakeId(null); setView('list'); }
  };

  // F95: navigation commits pending drafts first, so the row
  // being edited is never lost by Back.
  const commitAllDrafts = () => {
    for (const line of sortedLines) {
      if (drafts[line.id!] !== undefined) commitDraft(line);
    }
  };

  const openTake = (take: StockTake) => {
    commitAllDrafts();
    setSelectedTakeId(take.id!);
    setSearch('');
    setDrafts({});
    if (take.status === 'completed') setView('review');
    else setView('count');
  };

  const backToList = () => {
    commitAllDrafts();
    setSelectedTakeId(null);
    setView('list');
    setSearch('');
    setDrafts({});
  };

  const sortedLines = useMemo(() => {
    const list = [...(selectedLines || [])];
    list.sort((a, b) => a.productName.localeCompare(b.productName));
    return list;
  }, [selectedLines]);

  const filteredLines = useMemo(() => {
    if (!search.trim()) return sortedLines;
    const s = search.toLowerCase();
    return sortedLines.filter(l => {
      const p = productById.get(l.productId);
      return l.productName.toLowerCase().includes(s)
        || (p?.barcode || '').toLowerCase().includes(s)
        || (p?.sku || '').toLowerCase().includes(s);
    });
  }, [sortedLines, search, productById]);

  const onSearchChange = (value: string) => {
    setSearch(value);
    const v = value.trim();
    if (!v) return;
    for (const l of sortedLines) {
      const p = productById.get(l.productId);
      if (p && p.barcode && p.barcode === v) {
        const input = inputRefs.current[l.id!];
        if (input) {
          input.scrollIntoView({ block: 'center' });
          input.focus();
          setFlashId(l.id!);
          setTimeout(() => setFlashId(null), 1200);
        }
        return;
      }
    }
  };

  const reviewStats = useMemo(() => {
    const lines = selectedLines || [];
    const variance = lines.filter(l => l.countedQty !== null && varianceQtyOf(l) !== 0);
    const zero = lines.filter(l => l.countedQty !== null && varianceQtyOf(l) === 0);
    const uncounted = lines.filter(l => l.countedQty === null);
    const total = variance.reduce((s, l) => s + varianceValueOf(l), 0);
    return { variance, zeroCount: zero.length, uncountedCount: uncounted.length, total };
  }, [selectedLines]);

  // ── List view ──
  if (view === 'list') {
    const draftsList = (takes || []).filter(t => t.status === 'draft');
    const doneList = (takes || []).filter(t => t.status === 'completed');
    return (
      <div className="space-y-4 pb-16">
        <div className="flex items-end justify-between gap-3">
          <div>
            <h1 className="font-display italic text-3xl md:text-4xl mb-1 text-[#2C2420]">စတော့ကောက်</h1>
            <p className="opacity-40 text-[9px] font-black uppercase tracking-widest text-[#8B6B4F]">Stock-Take · Reconcile</p>
          </div>
          {stocktakeOn && (
            <button onClick={() => { setShowStart(true); setStartError(null); }}
              className="flex items-center gap-2 px-4 py-2.5 bg-[#2C2420] text-[#FDFCF8] rounded-xl text-xs font-black uppercase tracking-widest hover:bg-[#8B6B4F] transition-colors">
              <Plus size={12} /> အသစ်ကောက်မည်
            </button>
          )}
        </div>
        {!stocktakeOn && (
          <p className="text-[11px] font-bold opacity-60">စတော့ကောက် Module ပိတ်ထားပါသည် — <Link href="/settings" className="underline">Settings → Module များ</Link> တွင် ဖွင့်ပါ။ ပြီးခဲ့သော ကောက်ယူမှုများကို ကြည့်နိုင်ပါသည်။</p>
        )}
        {showStart && stocktakeOn && scopeLineCount === 0 && (newScope === 'all' || newCategory !== '') ? (
          <div className="rounded-3xl border p-4 space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <p className="text-sm font-bold" style={{ color: 'var(--ink)' }}>ရေတွက်ရန် ပစ္စည်း မရှိသေးပါ — အရင် ပစ္စည်းစာရင်းတွင် ပစ္စည်း ထည့်ပါ။</p>
            <div className="flex gap-3">
              <Link href="/inventory" className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs text-center" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>ပစ္စည်းစာရင်း သွားမည်</Link>
              <button disabled className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs border disabled:opacity-30"
                style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>စတင်ကောက်မည်</button>
            </div>
          </div>
        ) : showStart && stocktakeOn && (
          <div className="rounded-3xl border p-4 space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ခေါင်းစဉ် (ရွေးချယ်နိုင်)</label>
              <input value={newTitle} onChange={e => setNewTitle(e.target.value)} placeholder="ဥပမာ — လအစ ကောက်"
                className="w-full rounded-xl p-3 text-sm focus:outline-none"
                style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            </div>
            <div className="flex gap-2">
              {(['all', 'category'] as const).map(sc => (
                <button key={sc} type="button" onClick={() => setNewScope(sc)}
                  className="flex-1 py-2.5 rounded-xl text-xs font-black border transition-all"
                  style={newScope === sc
                    ? { background: 'var(--ink)', color: 'var(--gold-pale)', borderColor: 'transparent' }
                    : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                  {sc === 'all' ? 'အားလုံး' : 'အမျိုးအစားတစ်ခုခု'}
                </button>
              ))}
            </div>
            <p className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>Service ပစ္စည်း နှင့် ဟင်းပွဲ (Recipe) များ ပါဝင်မည် မဟုတ်ပါ — ၎င်းတို့၏ ပါဝင်ပစ္စည်းများကိုသာ ရေတွက်မည်။</p>
            {newScope === 'category' && (
              <div>
                <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အမျိုးအစား</label>
                <select value={newCategory} onChange={e => setNewCategory(e.target.value)}
                  className="w-full rounded-xl p-3 text-sm focus:outline-none"
                  style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
                  <option value="">အမျိုးအစား ရွေးပါ</option>
                  {categories.map(c => (<option key={c} value={c}>{c}</option>))}
                </select>
              </div>
            )}
            {sameScopeDraft && (
              <p className="text-[11px] font-bold flex items-start gap-1.5" style={{ color: '#b45309' }}>
                <AlertTriangle size={14} className="shrink-0 mt-0.5" /> ကောက်နေဆဲ စာရင်း ရှိပါသည် — တစ်ချိန်တည်း ကောက်ယူမှု နှစ်ခု အတည်ပြုလျှင် တူညီသော ကွာခြားမှု နှစ်ခါ ထပ်ပေါင်းနိုင်ပါသည်။ တစ်ကြိမ်လျှင် တစ်ခု သာ ကောက်ပါ။
              </p>
            )}
            {startError && (
              <div className="text-[11px] font-bold text-red-500 rounded-lg px-3 py-2" style={{ background: 'rgba(239,68,68,0.08)' }}>{startError}</div>
            )}
            <div className="flex gap-3">
              <button onClick={() => setShowStart(false)} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs border"
                style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={() => { void startTake(); }} disabled={starting}
                className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs disabled:opacity-30"
                style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                {starting ? 'စတင်နေပါသည်…' : 'စတင်ကောက်မည်'}
              </button>
            </div>
          </div>
        )}
        <div>
          <div className="text-[9px] font-black uppercase tracking-widest mb-2" style={{ color: 'var(--gold)', opacity: 0.7 }}>ကောက်နေဆဲ</div>
          {draftsList.length === 0 && (
            <p className="text-[11px] font-bold opacity-50">ကောက်နေဆဲ စာရင်း မရှိပါ</p>
          )}
          <div className="space-y-2">
            {draftsList.map(t => (
              <div key={t.id} className="flex items-stretch gap-2">
              <button onClick={() => openTake(t)} className="flex-1 min-w-0 text-left rounded-3xl border px-4 py-3 shadow-sm"
                style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-black truncate" style={{ color: 'var(--ink)' }}>{t.title || t.takeNo}</div>
                    <div className="text-[10px] font-bold opacity-60 truncate">{t.takeNo} · {scopeLabel(t)} · {format(new Date(t.startedAt), 'dd/MM/yyyy HH:mm')} · {t.startedBy}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono font-black text-sm" style={{ color: 'var(--gold)' }}>ရေ {t.countedCount} / {t.lineCount}</div>
                    <div className="text-[9px] font-black uppercase tracking-widest opacity-50">ကောက်နေဆဲ</div>
                  </div>
                </div>
              </button>
              <button onClick={() => { void deleteDraftTake(t); }} className="px-3 rounded-3xl border text-[10px] font-black shrink-0" style={{ borderColor: 'var(--line)', color: '#ef4444' }}>ဖျက်မည်</button>
              </div>
            ))}
          </div>
        </div>
        <div>
          <div className="text-[9px] font-black uppercase tracking-widest mb-2" style={{ color: 'var(--gold)', opacity: 0.7 }}>ပြီးခဲ့သည်</div>
          {doneList.length === 0 && (
            <p className="text-[11px] font-bold opacity-50">စတော့ကောက် မရှိသေးပါ</p>
          )}
          <div className="space-y-2">
            {doneList.map(t => (
              <button key={t.id} onClick={() => openTake(t)} className="w-full text-left rounded-3xl border px-4 py-3 shadow-sm"
                style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-black truncate" style={{ color: 'var(--ink)' }}>{t.title || t.takeNo}</div>
                    <div className="text-[10px] font-bold opacity-60 truncate">{t.takeNo} · {scopeLabel(t)} · {t.completedAt ? format(new Date(t.completedAt), 'dd/MM/yyyy HH:mm') : ''} · {t.completedBy || ''}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>{t.lineCount} လိုင်း</div>
                    {canViewCosts && (
                      <div className="text-[10px] font-mono opacity-60">တန်ဖိုး {t.totalVarianceValue.toLocaleString()} Ks</div>
                    )}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // ── Count view ──
  if ((view === 'count' || view === 'review') && !selectedTake) {
    return (
      <div className="space-y-4 pb-16">
        <p className="text-sm font-bold opacity-60">ကောက်ယူမှု မတွေ့ပါ</p>
        <button onClick={backToList} className="px-4 py-2.5 rounded-xl text-xs font-black border"
          style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>ပြန်သွားမည်</button>
      </div>
    );
  }

  if (view === 'count' && selectedTake) {
    const take = selectedTake;
    const readOnly = take.status !== 'draft' || !stocktakeOn;
    const pct = Math.round((take.countedCount / Math.max(1, take.lineCount)) * 100);
    return (
      <div className="space-y-3 pb-16">
        <div className="sticky top-0 z-10 space-y-2 py-2" style={{ background: 'var(--bg)' }}>
          <div className="flex items-center gap-2">
            <button onClick={backToList} className="px-3 py-2 rounded-xl text-xs font-black border shrink-0"
              style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>ပြန်သွားမည်</button>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-black truncate" style={{ color: 'var(--ink)' }}>{take.title || take.takeNo}</div>
              <div className="text-[10px] font-bold opacity-60 truncate">{take.takeNo} · {scopeLabel(take)}</div>
            </div>
            <button onClick={() => { void printCountSheet(take, sortedLines); }} title="ရေတွက်စာရွက် ထုတ်မည်"
              className="p-2.5 rounded-xl border shrink-0" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
              <Printer size={16} />
            </button>
          </div>
          <div>
            <div className="flex justify-between text-[11px] font-black mb-1" style={{ color: 'var(--ink2)' }}>
              <span>ရေ {take.countedCount} / {take.lineCount}</span>
              <span>{pct}%</span>
            </div>
            <div className="h-2 rounded-full overflow-hidden" style={{ background: 'var(--line)' }}>
              <div className="h-full rounded-full" style={{ width: pct + '%', background: 'var(--gold)' }} />
            </div>
          </div>
          <button type="button" onClick={() => setShowSystemQty(v => !v)}
            className="px-3 py-2 rounded-xl text-[10px] font-black border self-start"
            style={showSystemQty ? { background: 'var(--gold-dim)', color: 'var(--gold)', borderColor: 'transparent' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
            {showSystemQty ? 'စနစ်လက်ကျန် ပြမည်' : 'စနစ်လက်ကျန် ဖျောက်မည်'}
          </button>
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 opacity-40" />
            <input value={search} onChange={e => onSearchChange(e.target.value)} placeholder="အမည် / ဘားကုဒ် / SKU ဖြင့် ရှာမည်"
              className="w-full rounded-xl py-3 pl-9 pr-4 text-sm focus:outline-none"
              style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
          </div>
          {!readOnly && (
            <button onClick={() => setView('review')}
              className="w-full py-3 rounded-xl font-black uppercase tracking-widest text-xs"
              style={{ background: 'var(--gold)', color: 'var(--ink)' }}>ပြန်စစ်ဆေးမည်</button>
          )}
        </div>
        {readOnly && (
          <p className="text-[11px] font-bold opacity-60">ဤကောက်ယူမှုကို ယခု ရေတွက်၍ မရပါ — {take.status !== 'draft' ? 'အတည်ပြုပြီးဖြစ်သည်။' : 'Module ပိတ်ထားပါသည်။ ပြန်ဖွင့်လျှင် ဆက်ရေတွက်နိုင်သည်။'}</p>
        )}
        {filteredLines.length === 0 && search.trim() !== '' && (
          <p className="text-sm font-bold opacity-60">မတွေ့ပါ</p>
        )}
        <div className="space-y-2">
          {filteredLines.map(line => {
            const product = productById.get(line.productId);
            const factor = factorFor(line);
            const variance = varianceQtyOf(line);
            const draftValue = drafts[line.id!];
            const inputValue = draftValue !== undefined ? draftValue : displayFor(line, factor);
            const levels = unitsOn ? (product?.unitLevels ?? []) : [];
            const showLevels = unitsOn && levels.length > 1;
            return (
              <div key={line.id} className="rounded-3xl border px-4 py-3"
                style={{ background: 'var(--card)', borderColor: flashId === line.id ? 'var(--gold)' : 'var(--line)' }}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-black truncate" style={{ color: 'var(--ink)' }}>{line.productName}</div>
                    <div className="text-[10px] font-bold opacity-50 truncate">{showSystemQty ? (unitsOn ? formatLevels(line.systemQty, product?.unitLevels, line.unit || '', true) : formatQty(line.systemQty) + ' ' + (line.unit || '')) : '—'}</div>
                  </div>
                  {!readOnly && (
                    <button onClick={() => { setNoteOpenId(noteOpenId === line.id ? null : line.id!); setNoteDraft(line.note || ''); }}
                      className="text-[10px] font-black px-2 py-1 rounded-lg border shrink-0"
                      style={line.note ? { background: 'var(--gold-dim)', color: 'var(--gold)', borderColor: 'var(--gold)' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>မှတ်ချက်</button>
                  )}
                </div>
                <div className="flex items-end gap-2 mt-2">
                  <div className="shrink-0 pb-2">
                    <div className="text-[9px] font-black uppercase tracking-widest opacity-40">စနစ်</div>
                    <div className="font-mono font-black text-sm" style={{ color: 'var(--ink2)' }}>{showSystemQty ? formatQty(line.systemQty) : '—'}</div>
                  </div>
                  {readOnly ? (
                    <div className="flex-1 min-w-0 pb-1">
                      <div className="text-[9px] font-black uppercase tracking-widest opacity-40">ရေတွက်ပြီး</div>
                      <div className="font-mono font-black text-xl" style={{ color: 'var(--ink)' }}>{line.countedQty === null ? '—' : formatQty(line.countedQty)}</div>
                    </div>
                  ) : (
                    <input
                      ref={el => { inputRefs.current[line.id!] = el; }}
                      type="number"
                      min="0"
                      step={unitsOn ? '0.001' : '1'}
                      inputMode={unitsOn ? 'decimal' : 'numeric'}
                      value={inputValue}
                      onFocus={() => {
                        focusDisplayRef.current[line.id!] = inputValue;
                        if (draftValue === undefined) {
                          setDrafts(prev => ({ ...prev, [line.id!]: inputValue }));
                        }
                      }}
                      onChange={e => setDrafts(prev => ({ ...prev, [line.id!]: e.target.value }))}
                      onBlur={() => commitDraft(line)}
                      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                      placeholder="ရေတွက်ပြီး အရေအတွက်"
                      className="flex-1 min-w-0 rounded-xl p-3 font-mono font-black text-xl focus:outline-none"
                      style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  )}
                  {showLevels && !readOnly && (
                    <select value={String(factor)} onChange={e => {
                      const f = parseInt(e.target.value, 10) || 1;
                      const oldFactor = factor;
                      setLineFactors(prev => ({ ...prev, [line.id!]: f }));
                      setDrafts(prev => {
                        const next = { ...prev };
                        const raw = next[line.id!];
                        if (raw !== undefined) {
                          const n = parseFloat(raw);
                          if (Number.isFinite(n)) next[line.id!] = formatQty(roundQty((n * oldFactor) / f));
                          else delete next[line.id!];
                        }
                        return next;
                      });
                    }}
                      className="shrink-0 rounded-xl p-3 text-xs font-bold focus:outline-none"
                      style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
                      {levels.map(lv => (<option key={lv.factor} value={String(lv.factor)}>{lv.name}</option>))}
                    </select>
                  )}
                  <div className="shrink-0 text-right whitespace-nowrap pb-1">
                    <div className="text-[9px] font-black uppercase tracking-widest opacity-40">ကွာခြားမှု</div>
                    <div className={'font-mono font-black text-sm ' + (variance < 0 ? 'text-red-500' : variance > 0 ? 'text-amber-600' : 'opacity-40')}>
                      {(variance > 0 ? '+' : '') + formatQty(variance)}
                    </div>
                    {canViewCosts && variance !== 0 && (
                      <div className="text-[10px] font-mono opacity-60">{varianceValueOf(line).toLocaleString()} Ks</div>
                    )}
                  </div>
                </div>
                {factor > 1 && inputValue !== '' && !readOnly && (
                  <div className="text-[10px] font-bold mt-1" style={{ color: 'var(--gold)' }}>
                    {inputValue} {levels.find(lv => lv.factor === factor)?.name} = {formatQty(roundQty((parseFloat(inputValue) || 0) * factor))} {line.unit || ''}
                  </div>
                )}
                {noteOpenId === line.id && !readOnly && (
                  <input value={noteDraft} onChange={e => setNoteDraft(e.target.value)}
                    onBlur={() => { void saveNote(line, noteDraft); setNoteOpenId(null); }}
                    onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                    placeholder="မှတ်ချက် ရေးနိုင်သည်"
                    className="w-full rounded-xl p-2.5 text-sm mt-2 focus:outline-none"
                    style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                )}
                {line.note && noteOpenId !== line.id && (
                  <div className="text-[11px] font-bold opacity-60 mt-1 truncate">{line.note}</div>
                )}
              </div>
            );
          })}
        </div>
        <p className="text-[11px] font-bold opacity-60 text-center">မရေရသေး {(selectedLines || []).filter(l => l.countedQty === null).length} လိုင်း / {(selectedLines || []).length} လိုင်း</p>
      </div>
    );
  }

  // ── Review / completed detail view ──
  // Variance lines only. The Apply button lives ONLY here — never
  // on the count screen. Uncounted lines are stated explicitly as
  // variance 0. A completed take renders the same layout
  // read-only, with the print button and no Apply button.
  if (view === 'review' && selectedTake) {
    const take = selectedTake;
    const isDraft = take.status === 'draft';
    return (
      <div className="space-y-4 pb-16">
        <div className="flex items-center gap-2">
          <button onClick={backToList} className="px-3 py-2 rounded-xl text-xs font-black border shrink-0"
            style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>ပြန်သွားမည်</button>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-black truncate" style={{ color: 'var(--ink)' }}>{take.title || take.takeNo}</div>
            <div className="text-[10px] font-bold opacity-60 truncate">{take.takeNo} · {scopeLabel(take)} · {isDraft ? 'ကောက်နေဆဲ' : 'ပြီးခဲ့သည်'}</div>
          </div>
          {!isDraft && (
            <button onClick={() => { void printVariance(take, sortedLines); }} title="ကွာခြားမှု အစီရင်ခံစာ ထုတ်မည်"
              className="p-2.5 rounded-xl border shrink-0" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
              <Printer size={16} />
            </button>
          )}
        </div>
        {!isDraft && (
          <p className="text-[11px] font-bold opacity-60">
            {take.completedAt ? format(new Date(take.completedAt), 'dd/MM/yyyy HH:mm') : ''} · {take.completedBy || ''} မှ အတည်ပြုခဲ့သည်။{canViewCosts ? ' စုစုပေါင်း ကွာခြားမှု တန်ဖိုး ' + take.totalVarianceValue.toLocaleString() + ' Ks။' : ''}
          </p>
        )}
        <div className="rounded-3xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
          {reviewStats.variance.length === 0 && (
            <p className="px-4 py-3 text-sm font-bold opacity-60">ကွာခြားမှု မရှိပါ</p>
          )}
          {reviewStats.variance.map(line => {
            const variance = varianceQtyOf(line);
            const counted = line.countedQty === null ? line.systemQty : line.countedQty;
            return (
              <div key={line.id} className="flex items-center justify-between px-4 py-3 border-b last:border-b-0 gap-3" style={{ borderColor: 'var(--line)' }}>
                <div className="min-w-0">
                  <div className="text-sm font-bold truncate" style={{ color: 'var(--ink)' }}>{line.productName}</div>
                  <div className="text-[10px] font-mono opacity-60">{formatQty(line.systemQty)} → {formatQty(counted)} {line.unit || ''}</div>
                  {line.note && (
                    <div className="text-[11px] font-bold opacity-60 truncate">{line.note}</div>
                  )}
                </div>
                <div className="text-right shrink-0 whitespace-nowrap">
                  <div className={'font-mono font-black text-sm ' + (variance < 0 ? 'text-red-500' : 'text-amber-600')}>
                    {(variance > 0 ? '+' : '') + formatQty(variance)}
                  </div>
                  {canViewCosts && (
                    <div className="text-[10px] font-mono opacity-60">{varianceValueOf(line).toLocaleString()} Ks</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <p className="text-[11px] font-bold opacity-60">
          ကွာခြားမှုမရှိ {reviewStats.zeroCount} လိုင်း, မရေရသေး {reviewStats.uncountedCount} လိုင်း — မရေရသေးတဲ့ လိုင်းများသည် ကွာခြားမှု ၀ အဖြစ် မှတ်မည်။
        </p>
        {reviewStats.zeroCount > 0 && (
          <button type="button" onClick={() => setShowZeroLines(v => !v)}
            className="px-3 py-2 rounded-xl text-[10px] font-black border self-start"
            style={showZeroLines ? { background: 'var(--gold-dim)', color: 'var(--gold)', borderColor: 'transparent' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
            ကွာခြားမှုမရှိသော လိုင်းများ ပြမည်
          </button>
        )}
        {showZeroLines && (
          <div className="rounded-3xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            {(selectedLines || []).filter(l => l.countedQty !== null && varianceQtyOf(l) === 0).map(line => (
              <div key={line.id} className="flex items-center justify-between px-4 py-3 border-b last:border-b-0 gap-3" style={{ borderColor: 'var(--line)' }}>
                <div className="min-w-0">
                  <div className="text-sm font-bold truncate" style={{ color: 'var(--ink)' }}>{line.productName}</div>
                  <div className="text-[10px] font-mono opacity-60">{formatQty(line.systemQty)} → {formatQty(line.countedQty ?? line.systemQty)} {line.unit || ''}</div>
                </div>
                <div className="font-mono font-black text-sm opacity-40">0</div>
              </div>
            ))}
          </div>
        )}
        {canViewCosts && (
          <div className="flex justify-between font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>
            <span>ကွာခြားမှု စုစုပေါင်း တန်ဖိုး</span>
            <span>{reviewStats.total.toLocaleString()} Ks</span>
          </div>
        )}
        {isDraft && stocktakeOn && (
          <div className="space-y-2">
            <p className="text-[11px] font-bold opacity-60">အတည်ပြုပြီးလျှင် ပြန်ပြင်၍ မရပါ။ မှားယွင်းမှုကို ကောက်ယူမှုအသစ်ဖြင့် ပြင်ရပါမည်။</p>
            <button onClick={() => { void applyTake(take, sortedLines); }} disabled={applying}
              className="w-full py-3.5 rounded-xl font-black uppercase tracking-widest text-xs disabled:opacity-40"
              style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
              {applying ? 'အတည်ပြုနေပါသည်…' : 'အတည်ပြုမည်'}
            </button>
            <button onClick={() => setView('count')}
              className="w-full py-3 rounded-xl font-black uppercase tracking-widest text-xs border"
              style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>ပြန်ရေမည်</button>
          </div>
        )}
        {isDraft && !stocktakeOn && (
          <p className="text-[11px] font-bold opacity-60">Module ပိတ်ထားပါသည် — အတည်ပြု၍ မရပါ။ ပြန်ဖွင့်လျှင် ဆက်လုပ်နိုင်သည်။</p>
        )}
      </div>
    );
  }

  return null;
}
