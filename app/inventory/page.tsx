'use client';

import React, { useState } from 'react';
import { db, type Product, type RecipeLine, type ModifierGroup, type UnitLevel } from '@/lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '@/hooks/use-auth';
import { roundQty, formatQty, formatLevels } from '@/lib/stock';
import { DEFAULT_MODULES } from '@/lib/modules';
import { Plus, Search, Edit2, Trash2, AlertCircle, X, TrendingUp, AlertTriangle, Camera, ImagePlus, SlidersHorizontal, MinusCircle } from 'lucide-react';
import { format, differenceInDays, isPast, isValid } from 'date-fns';

// ── Photo Capture ────────────────────────────────────────────
function PhotoCapture({ value, onChange }: { value?: string; onChange: (v: string | undefined) => void }) {
  const fileRef = React.useRef<HTMLInputElement>(null);
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const [showCam, setShowCam] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);

  const openCamera = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      setStream(s); setShowCam(true);
      setTimeout(() => { if (videoRef.current) videoRef.current.srcObject = s; }, 100);
    } catch { alert('Camera မရနိုင်ပါ'); }
  };
  const capture = async () => {
    if (!videoRef.current || !canvasRef.current) return;
    const v = videoRef.current, c = canvasRef.current;
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d')?.drawImage(v, 0, 0);
    const raw = c.toDataURL('image/jpeg', 0.8);
    stream?.getTracks().forEach(t => t.stop()); setStream(null); setShowCam(false);
    try { const m = await import('@/lib/cloudinary'); onChange(await m.downscaleDataUrl(raw, 1200, 0.8)); } catch { onChange(raw); }
  };
  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = async ev => {
      const raw = ev.target?.result as string;
      try { const m = await import('@/lib/cloudinary'); onChange(await m.downscaleDataUrl(raw, 1200, 0.8)); } catch { onChange(raw); }
    };
    reader.readAsDataURL(file);
  };

  if (showCam) return (
    <div className="relative rounded-xl overflow-hidden" style={{ border: '1px solid var(--line)' }}>
      <video ref={videoRef} autoPlay playsInline className="w-full" style={{ maxHeight: 200 }} />
      <canvas ref={canvasRef} className="hidden" />
      <div className="absolute bottom-2 left-0 right-0 flex justify-center gap-2">
        <button type="button" onClick={() => { stream?.getTracks().forEach(t => t.stop()); setShowCam(false); }}
          className="px-3 py-1.5 rounded-lg text-xs font-black" style={{ background: 'rgba(0,0,0,0.6)', color: '#fff' }}>မလုပ်တော့</button>
        <button type="button" onClick={capture}
          className="px-4 py-1.5 rounded-lg text-xs font-black flex items-center gap-1"
          style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
          <Camera size={12} /> ရိုက်မည်
        </button>
      </div>
    </div>
  );

  if (value) return (
    <div className="relative rounded-xl overflow-hidden group" style={{ border: '1px solid var(--line)' }}>
      <img src={value} className="w-full object-cover" style={{ maxHeight: 140 }} />
      <button type="button" onClick={() => onChange(undefined)}
        className="absolute top-2 right-2 p-1.5 rounded-full bg-red-500 text-white opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
        <X size={12} />
      </button>
    </div>
  );

  return (
    <div className="flex gap-2">
      <button type="button" onClick={openCamera}
        className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-black border transition-colors"
        style={{ borderColor: 'var(--line)', color: 'var(--ink2)' }}>
        <Camera size={13} /> ကင်မရာ
      </button>
      <button type="button" onClick={() => fileRef.current?.click()}
        className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-black border transition-colors"
        style={{ borderColor: 'var(--line)', color: 'var(--ink2)' }}>
        <ImagePlus size={13} /> ဓါတ်ပုံရွေး
      </button>
      <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handleFile} />
    </div>
  );
}

// ── Stock Adjustment Modal ───────────────────────────────────
// Sithu class 1: modifier ids used bare Date.now() — two taps in
// the same millisecond collided. A module counter makes every id
// unique within the session.
let modIdCounter = 0;
function nextModId(prefix: string) { modIdCounter += 1; return prefix + Date.now() + '_' + modIdCounter; }

function AdjustModal({ product, onClose, unitsOn, createdBy }: { product: Product; onClose: () => void; unitsOn?: boolean; createdBy: string }) {
  const [mode, setMode] = useState<'add' | 'remove'>('remove');
  const [qty, setQty] = useState('');
  const [adjFactor, setAdjFactor] = useState(1);
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  // v2.7 design section 9.3: the conflated chip is split — the
  // reason code is stored verbatim on the StockLog row.
  const REASONS = ['ပျက်စီး', 'သက်တမ်းကုန်', 'ဆုံးရှုံး/ပျောက်ဆုံး', 'ကိုယ်တိုင်သုံး', 'မှတ်တမ်းပြင်ဆင်', 'အခြား'];

  // v2.7 section 9.2: stock change + StockLog row commit in ONE
  // transaction, from a FRESH read (no stale-prop base). Reason is
  // REQUIRED for removals. Over-removal is REFUSED, never clamped.
  // NO expense row is written (Cash untouched). Sync-delta
  // bookkeeping runs AFTER commit.
  const handleSubmit = async () => {
    // Entry in any level (§4.4): the entered qty is multiplied by the
    // chosen level's factor; stored stock stays in base units. Units
    // OFF forces integer parsing and factor 1.
    const entered = unitsOn ? roundQty(parseFloat(qty)) || 0 : parseInt(qty) || 0;
    const n = unitsOn ? roundQty(entered * adjFactor) : entered;
    if (n <= 0) return;
    if (mode === 'remove' && !reason.trim()) { alert('အကြောင်းရင်း ဖြည့်ပါ'); return; }
    const delta = mode === 'add' ? n : -n;
    let appliedBase = product.stock;
    let refusedStock: number | null = null;
    try {
      await db.transaction('rw', db.products, db.stockLogs, async () => {
        const fresh = await db.products.get(product.id!);
        if (!fresh) throw new Error('PRODUCT_GONE');
        const newStock = roundQty(fresh.stock + delta);
        if (newStock < 0) { refusedStock = fresh.stock; throw new Error('OVER_REMOVE'); }
        appliedBase = fresh.stock;
        await db.products.update(product.id!, { updatedAt: Date.now(), stock: newStock });
        await db.stockLogs.add({
          productId: product.id!,
          productName: fresh.name,
          oldStock: fresh.stock,
          newStock,
          delta,
          reason: mode === 'add' ? (reason.trim() || 'မှတ်တမ်းပြင်ဆင်') : reason.trim(),
          note: note.trim() || undefined,
          costAtWriteOff: fresh.cost ?? 0,
          value: delta < 0 ? Math.abs(delta) * (fresh.cost ?? 0) : 0,
          unit: fresh.unit,
          createdBy,
          createdAt: Date.now(),
        });
      });
    } catch (e) {
      if (e instanceof Error && e.message === 'OVER_REMOVE') { alert('လက်ကျန်ထက် များနေပါသည် (လက်ကျန် ' + formatQty(refusedStock ?? 0) + ')'); return; }
      if (e instanceof Error && e.message === 'PRODUCT_GONE') { alert('ပစ္စည်း မတွေ့ပါ'); return; }
      alert('သိမ်းဆည်းမှု မအောင်မြင်ပါ — ဘောင်ချာ မမှတ်မိသေးပါ၊ ထပ်ကြိုးစားပါ');
      return;
    }
    try { const m = await import('@/lib/sync'); await m.recordStockDelta(product.id!, delta, appliedBase); } catch { /* absolute-value outbox entry already queued */ }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl border"
        style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="flex justify-between items-center mb-5">
          <h3 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>Stock ပြင်ဆင်မည်</h3>
          <button onClick={onClose} className="p-1.5 rounded-full hover:opacity-70" style={{ color: 'var(--ink)' }}><X size={18} /></button>
        </div>
        <div className="p-3 rounded-xl mb-4 text-sm font-bold" style={{ background: 'var(--card2)', color: 'var(--ink)' }}>
          {product.name} — လက်ကျန်: <span className="font-mono font-black" style={{ color: 'var(--gold)' }}>{unitsOn ? formatLevels(product.stock, product.unitLevels, product.unit, false) : formatQty(product.stock)}</span>
        </div>
        <div className="flex gap-2 mb-4">
          {(['remove', 'add'] as const).map(m => (
            <button key={m} type="button" onClick={() => setMode(m)}
              className="flex-1 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest border transition-all"
              style={mode === m
                ? { background: m === 'remove' ? '#ef4444' : 'var(--gold)', color: m === 'remove' ? '#fff' : 'var(--ink)', borderColor: 'transparent' }
                : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
              {m === 'remove' ? '− နုတ်မည်' : '+ ထည့်မည်'}
            </button>
          ))}
        </div>
        <div className="space-y-3">
          <div>
            <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အရေအတွက်</label>
            <input type="number" min={unitsOn ? '0.001' : '1'} step={unitsOn ? '0.001' : '1'} value={qty} onChange={e => setQty(e.target.value)} autoFocus
              className="w-full rounded-xl p-3 font-mono font-black text-xl focus:outline-none"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
          </div>
          {qty && parseFloat(qty) > 0 && (
            <div className="text-[10px] font-bold" style={{ color: 'var(--gold)' }}>
              {mode === 'remove'
                ? 'နုတ်ပြီးလက်ကျန်: ' + formatQty(roundQty(product.stock - (unitsOn ? roundQty((parseFloat(qty) || 0) * adjFactor) : (parseInt(qty, 10) || 0)))) + ' ' + product.unit
                : 'ထည့်ပြီးလက်ကျန်: ' + formatQty(roundQty(product.stock + (unitsOn ? roundQty((parseFloat(qty) || 0) * adjFactor) : (parseInt(qty, 10) || 0)))) + ' ' + product.unit}
            </div>
          )}
          {unitsOn && product.unitLevels && product.unitLevels.length > 1 && (
            <div>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ယူနစ်</label>
              <select value={String(adjFactor)} onChange={e => setAdjFactor(parseInt(e.target.value, 10) || 1)}
                className="w-full rounded-xl p-3 text-xs font-bold focus:outline-none"
                style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
                {product.unitLevels.map(lv => (
                  <option key={lv.factor} value={String(lv.factor)}>{lv.name} (= {lv.factor} {product.unit})</option>
                ))}
              </select>
              {adjFactor > 1 && (
                <div className="text-[10px] font-bold mt-1" style={{ color: 'var(--gold)' }}>
                  {qty || '0'} {product.unitLevels.find(lv => lv.factor === adjFactor)?.name} = {roundQty((parseFloat(qty) || 0) * adjFactor)} {product.unit}
                </div>
              )}
            </div>
          )}
          <div>
            <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အကြောင်းရင်း (ရိုက်ထည့်ပါ)</label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {REASONS.map(r => (
                <button key={r} type="button" onClick={() => { if (r === 'အခြား') { setReason(''); } else if (!reason.trim()) { setReason(r); } }}
                  className="px-3 py-1.5 rounded-lg text-[10px] font-black border transition-all"
                  style={reason === r
                    ? { background: 'var(--ink)', color: 'var(--gold-pale)', borderColor: 'transparent' }
                    : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                  {r}
                </button>
              ))}
            </div>
            <div className="text-[9px] font-bold mb-1.5" style={{ color: 'var(--ink-light)' }}>အပေါ်က ခလုတ်နှိပ်လျှင် ဤနေရာတွင် ဖြည့်ပေးမည်။</div>
            <input value={reason} onChange={e => setReason(e.target.value)} placeholder="ကိုယ်တိုင်ရိုက်ထည့်နိုင်သည်"
              className="w-full rounded-xl p-2.5 text-sm focus:outline-none"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            {mode === 'remove' && !reason.trim() && (<div className="text-[10px] font-bold text-red-500 mt-1">နုတ်ရန် အကြောင်းရင်း လိုအပ်သည်</div>)}
          </div>
          <div>
            <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>မှတ်ချက် (ရွေးချယ်နိုင်)</label>
            <input value={note} onChange={e => setNote(e.target.value)} placeholder="မှတ်ချက် ရေးနိုင်သည်"
              className="w-full rounded-xl p-2.5 text-sm focus:outline-none"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
          </div>
        </div>
        <div className="flex gap-3 mt-5">
          <button onClick={onClose} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs border"
            style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
          <button onClick={handleSubmit} disabled={!qty || parseFloat(qty) <= 0 || (mode === 'remove' && !reason.trim())}
            className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs disabled:opacity-30"
            style={{ background: mode === 'remove' ? '#ef4444' : 'var(--gold)', color: mode === 'remove' ? '#fff' : 'var(--ink)' }}>
            {mode === 'remove' ? 'နုတ်မည်' : 'ထည့်မည်'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Expiry Badge ─────────────────────────────────────────────
function ExpiryBadge({ ts }: { ts?: number }) {
  if (!ts) return null;
  const d = new Date(ts);
  if (!isValid(d)) return null;
  const days = differenceInDays(d, new Date());
  const expired = days < 0;
  const urgent = days >= 0 && days <= 14;
  const warning = days > 14 && days <= 30;
  return (
    <span className={`text-[9px] font-black px-2 py-0.5 rounded-full ${expired ? 'bg-red-100 text-red-700' : urgent ? 'bg-red-50 text-red-600' : warning ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-700'}`}>
      {expired ? `ကုန်သွားပြီ (${Math.abs(days)}ရက်)` : days === 0 ? 'ယနေ့ ကုန်မည်' : `${days}ရက် ကျန်`}
    </span>
  );
}

// ── Main Page ────────────────────────────────────────────────
export default function InventoryPage() {
  const { session } = useAuth();
  const userRecord = useLiveQuery(
    async () => (session?.userId ? db.users.get(session.userId) : undefined),
    [session?.userId]
  );
  const canViewCosts = session?.role === 'admin' || (userRecord?.permissions ?? []).includes('view_costs');
  const [search, setSearch] = useState('');
  // F33/F34: category + status filter chips (the old unpriced /
  // below-cost banners become chips with the same texts).
  const [invCat, setInvCat] = useState<string | null>(null);
  const [invStatus, setInvStatus] = useState<'all' | 'unpriced' | 'belowCost' | 'lowStock' | 'expiring'>('all');
  const [batchCopyNote, setBatchCopyNote] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [adjustProduct, setAdjustProduct] = useState<Product | null>(null);

  // Form state
  const [fName, setFName] = useState('');
  const [fBarcode, setFBarcode] = useState('');
  const [fUnit, setFUnit] = useState('');
  const [fCategory, setFCategory] = useState('');
  const [fStock, setFStock] = useState('');
  const [fCost, setFCost] = useState('');
  const [fPrice, setFPrice] = useState('');
  // v3.3: true only while the price shown was produced by the
  // cost/markup autofill below — never while it was typed by
  // hand. Cost/markup edits recompute an autofilled price; a
  // hand-typed price is never overwritten (F30 intent kept).
  const priceAutoFilledRef = React.useRef(false);
  const [fMarkup, setFMarkup] = useState('');
  const [fExpiry, setFExpiry] = useState('');
  const [fIsService, setFIsService] = useState(false);
  const [fImage, setFImage] = useState<string | undefined>();
  const [fImageUrl, setFImageUrl] = useState<string | undefined>();
  const [fSku, setFSku] = useState('');
  const [fBatchEnabled, setFBatchEnabled] = useState(false);
  const [fBatchSize, setFBatchSize] = useState('');
  const [fBatchUnit, setFBatchUnit] = useState('');
  const [fBatchPrice, setFBatchPrice] = useState('');
  const [fHasRecipe, setFHasRecipe] = useState(false);
  const [fRecipe, setFRecipe] = useState<RecipeLine[]>([]);
  const [fModifierGroups, setFModifierGroups] = useState<ModifierGroup[]>([]);
  const [fAllowDecimal, setFAllowDecimal] = useState(false);
  const [fSellUnit, setFSellUnit] = useState('');
  const [fBasePerSellUnit, setFBasePerSellUnit] = useState('');
  const [fLabourRate, setFLabourRate] = useState('');

  // Packaging levels (v2.3 §4): larger levels only; the base level is
  // derived from fUnit (factor 1). Stored on the product as
  // unitLevels, largest first. Values round-trip while Units is OFF.
  const [fUseLevels, setFUseLevels] = useState(false);
  const [fLevels, setFLevels] = useState<{ name: string; factor: string }[]>([]);
  const [fEntryFactor, setFEntryFactor] = useState(1);

  const allProducts = useLiveQuery(() => db.products.toArray());
  // v3.1: suggestion lists for the Category/Unit dropdowns. Distinct
  // TRIMMED values from this shop's own products only (live query,
  // so a product added elsewhere appears at once); no separate
  // table, no cross-shop list, no case-folding — "Kg" and "kg"
  // stay separate entries. Empty values are skipped, so an empty
  // catalog yields empty lists and the form stays a plain input.
  // Derivation mirrors the fees-page datalist pattern
  // (app/fees/page.tsx gradesUsed) and the stock-take category
  // derivation (app/stock-takes/page.tsx categories).
  const categoryOptions = React.useMemo(() => {
    const seen = new Set<string>();
    for (const p of allProducts || []) {
      const v = p.category.trim();
      if (v) seen.add(v);
    }
    return Array.from(seen).sort();
  }, [allProducts]);
  const unitOptions = React.useMemo(() => {
    const seen = new Set<string>();
    for (const p of allProducts || []) {
      const v = p.unit.trim();
      if (v) seen.add(v);
    }
    return Array.from(seen).sort();
  }, [allProducts]);
  const stockLogs = useLiveQuery(() => db.stockLogs.orderBy('createdAt').reverse().limit(50).toArray());
  const stockTakes = useLiveQuery(() => db.stockTakes.toArray());
  const settings = useLiveQuery(() => db.settings.toCollection().first());
  const globalMarkup = settings?.globalMarkupPct ?? 30;

  const nextSku = () => {
    let max = 0;
    for (const p of allProducts || []) {
      const m = /^SKU-(\d+)$/.exec(p.sku ?? '');
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    return 'SKU-' + String(max + 1).padStart(4, '0');
  };

  // Module toggles (v2.3): the settings row is read live, as
  // the page already does for barcodeEnabled/globalMarkup.
  const modules = settings?.modules ?? DEFAULT_MODULES;

  const filteredProducts = React.useMemo(() => {
    let products = allProducts || [];
    if (invCat) products = products.filter(p => p.category.trim() === invCat);
    if (invStatus === 'unpriced') products = products.filter(p => !p.isService && p.price === 0);
    else if (invStatus === 'belowCost') products = products.filter(p => !p.isService && p.price > 0 && p.price <= p.cost);
    else if (invStatus === 'expiring') products = products.filter(p => p.expiryDate && differenceInDays(new Date(p.expiryDate), new Date()) <= 30);
    else if (invStatus === 'lowStock') products = products.filter(p => !(p.recipe && p.recipe.length > 0) && p.stock < 10);
    if (!search) return products;
    const s = search.toLowerCase();
    return products.filter(p => p.name.toLowerCase().includes(s) || (p.barcode || '').includes(s) || (p.sku ?? '').toLowerCase().includes(s));
  }, [allProducts, search, invCat, invStatus]);

  // Expiry alerts
  const expiryAlerts = React.useMemo(() => {
    return (allProducts || []).filter(p => p.expiryDate && differenceInDays(new Date(p.expiryDate), new Date()) <= 30);
  }, [allProducts]);

  const openModal = (product?: Product) => {
    priceAutoFilledRef.current = false;
    if (product) {
      setEditingProduct(product);
      setFName(product.name); setFBarcode(product.barcode);
      setFUnit(product.unit); setFCategory(product.category);
      setFStock(String(product.stock)); setFCost(String(product.cost));
      setFPrice(String(product.price));
      setFMarkup(product.markupPct != null ? String(product.markupPct) : '');
      setFExpiry(product.expiryDate ? format(new Date(product.expiryDate), 'yyyy-MM-dd') : '');
      setFIsService(product.isService ?? false);
      setFImage(product.imageBase64);
      setFImageUrl(product.imageUrl);
      setFSku(product.sku ?? '');
      setFBatchEnabled(product.batchEnabled ?? false);
      setFBatchSize(product.batchSize ? String(product.batchSize) : '');
      setFBatchUnit(product.batchUnit ?? '');
      setFBatchPrice(product.batchPrice ? String(product.batchPrice) : '');
      setFHasRecipe(!!(product.recipe && product.recipe.length > 0));
      setFRecipe(product.recipe ? product.recipe.map(r => ({ ...r })) : []);
      setFModifierGroups(product.modifierGroups ? product.modifierGroups.map(g => ({ ...g, options: g.options.map(o => ({ ...o })) })) : []);
      setFAllowDecimal(product.allowDecimal ?? false);
      setFSellUnit(product.sellUnit ?? '');
      setFBasePerSellUnit(product.basePerSellUnit != null ? String(product.basePerSellUnit) : '');
      setFLabourRate(product.labourRatePerSqFt != null ? String(product.labourRatePerSqFt) : '');
      // Levels: larger levels only; the base level derives from unit.
      setFUseLevels(!!(product.unitLevels && product.unitLevels.length > 1));
      setFLevels((product.unitLevels ?? []).slice(0, -1).map(l => ({ name: l.name, factor: String(l.factor) })));
      setFEntryFactor(1);
    } else {
      setEditingProduct(null);
      setFName(''); setFBarcode(''); setFUnit(''); setFCategory('');
      setFStock('0'); setFCost(''); setFPrice(''); setFMarkup(''); setFExpiry(''); setFImage(undefined); setFImageUrl(undefined); setFIsService(false); setFSku(nextSku()); setFBatchEnabled(false); setFBatchSize(''); setFBatchUnit(''); setFBatchPrice('');
      setFHasRecipe(false); setFRecipe([]); setFModifierGroups([]); setFAllowDecimal(false); setFSellUnit(''); setFBasePerSellUnit(''); setFLabourRate('');
      setFUseLevels(false); setFLevels([]); setFEntryFactor(1);
    }
    setIsModalOpen(true);
  };

  const handleCostChange = (val: string) => {
    setFCost(val);
    const cost = parseFloat(val) || 0;
    const pct = parseFloat(fMarkup !== '' ? fMarkup : String(globalMarkup)) || 0;
    // F30 (v3.3): recompute whenever the price is blank/zero OR
    // was itself autofilled. v3.2 froze the price at the first
    // autofill, so a cost entered in stages kept the price of a
    // cost prefix (1000 entered as 100 + 0 kept 130, not 1300).
    // A hand-typed price is still never overwritten.
    if (cost > 0 && (fPrice === '' || parseFloat(fPrice) === 0 || priceAutoFilledRef.current)) {
      setFPrice(String(Math.ceil(cost * (1 + pct / 100))));
      priceAutoFilledRef.current = true;
    }
  };
  const handleMarkupChange = (val: string) => {
    setFMarkup(val);
    const cost = parseFloat(fCost) || 0;
    // Same F30 (v3.3) rule as handleCostChange: an autofilled
    // price tracks the markup; a hand-typed price never moves.
    if (cost > 0 && val !== '' && (fPrice === '' || parseFloat(fPrice) === 0 || priceAutoFilledRef.current)) {
      setFPrice(String(Math.ceil(cost * (1 + (parseFloat(val) || 0) / 100))));
      priceAutoFilledRef.current = true;
    }
  };
  const handlePriceChange = (val: string) => {
    setFPrice(val);
    // The user typed this price: later cost/markup edits must
    // never overwrite it. Clearing the field leaves it blank, so
    // the next cost/markup edit autofills again as before.
    priceAutoFilledRef.current = false;
    const cost = parseFloat(fCost) || 0, price = parseFloat(val) || 0;
    if (cost > 0 && price > 0) setFMarkup(String(Math.round(((price - cost) / cost) * 100)));
  };

  const cost = parseFloat(fCost) || 0;
  const price = parseFloat(fPrice) || 0;
  const priceWarn = price > 0 && cost > 0 && price <= cost;
  const priceUnset = price === 0 && fCost !== '';

  // Entry in any level (§4.4): the stock field may be entered in a
  // packaging level; the stored value is always base units. The
  // preview list is display-safe (invalid rows dropped); the save
  // path validates strictly inside handleSubmit.
  const entryLevels = (() => {
    if (!modules.units || !fUseLevels) return undefined;
    const rows = fLevels
      .map(l => ({ name: l.name.trim(), factor: parseInt(l.factor, 10) }))
      .filter(l => l.name !== '' && Number.isInteger(l.factor) && l.factor > 1);
    if (rows.length === 0) return undefined;
    rows.sort((a, b) => b.factor - a.factor);
    return [...rows, { name: fUnit.trim() || 'ခု', factor: 1 }];
  })();
  const entryFactor = modules.units && fUseLevels && entryLevels?.some(lv => lv.factor === fEntryFactor) ? fEntryFactor : 1;
  const enteredStockBase = roundQty((parseFloat(fStock) || 0) * entryFactor);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Bug 3: the SKU is decided at WRITE time from a FRESH read
    // (the modal-open snapshot went stale and re-emitted SKU-0001).
    // A typed duplicate is refused; a blank SKU on create gets the
    // next free SKU-NNNN, looped until unused. Edits never
    // re-assign: the typed value is kept verbatim.
    const freshProducts = await db.products.toArray();
    let newSku = fSku.trim();
    if (newSku !== '') {
      const dup = freshProducts.find(p => String(p.id) !== String(editingProduct?.id) && (p.sku ?? '').toLowerCase() === newSku.toLowerCase());
      if (dup) { alert('ဤ SKU ကို အခြားပစ္စည်းတွင် သုံးထားပြီးဖြစ်သည်။'); return; }
    } else if (!editingProduct) {
      const used = new Set(freshProducts.map(p => (p.sku ?? '').toLowerCase()));
      let max = 0;
      for (const p of freshProducts) {
        const m = /^SKU-(\d+)$/.exec(p.sku ?? '');
        if (m) max = Math.max(max, parseInt(m[1], 10));
      }
      let candidate = 'SKU-' + String(max + 1).padStart(4, '0');
      while (used.has(candidate.toLowerCase())) { max += 1; candidate = 'SKU-' + String(max + 1).padStart(4, '0'); }
      newSku = candidate;
    }
    const products = allProducts || [];
    const recipeQtyById = new Map<string, number>();
    if (fHasRecipe) {
      for (const line of fRecipe) {
        const ingredient = products.find(p => String(p.id) === line.ingredientId);
        if (!ingredient) { alert('ပါဝင်ပစ္စည်း တစ်ခုကို ရှာမတွေ့ပါ — ပြန်ရွေးပါ။'); return; }
        if (ingredient.isService) { alert('ပါဝင်ပစ္စည်းအဖြစ် Service ပစ္စည်းကို သုံး၍မရပါ: ' + ingredient.name); return; }
        if (ingredient.id === editingProduct?.id) { alert('ဟင်းပွဲကိုယ်တိုင်ကို ပါဝင်ပစ္စည်းအဖြစ် သုံး၍မရပါ။'); return; }
        if (ingredient.recipe && ingredient.recipe.length > 0) { alert('ပါဝင်ပစ္စည်းတွင် ချက်ပြုတ်နည်း ထပ်မံ ပါဝင်၍မရပါ: ' + ingredient.name); return; }
        if (!(line.qtyPerServing > 0)) { alert('ပါဝင်ပစ္စည်း ပမာဏတိုင်းအတွက် 0 ထက်ကြီးရမည်: ' + ingredient.name); return; }
        recipeQtyById.set(line.ingredientId, (recipeQtyById.get(line.ingredientId) ?? 0) + line.qtyPerServing);
      }
    }
    const mergedRecipe: RecipeLine[] = [];
    recipeQtyById.forEach((qty, ingredientId) => { mergedRecipe.push({ ingredientId, qtyPerServing: roundQty(qty) }); });
    const cleanGroups: ModifierGroup[] = [];
    for (const group of fModifierGroups) {
      if (group.name.trim() === '') { alert('Modifier group အမည်ကို ဖြည့်ပါ။'); return; }
      if (group.options.length < 1) { alert('Modifier group တိုင်းတွင် အနည်းဆုံး option တစ်ခု ရှိရမည်: ' + group.name); return; }
      const seenNames = new Set<string>();
      for (const opt of group.options) {
        if (opt.name.trim() === '') { alert('Modifier option အမည်ကို ဖြည့်ပါ။'); return; }
        const key = opt.name.trim().toLowerCase();
        if (seenNames.has(key)) { alert('Modifier option အမည် ထပ်နေသည်: ' + opt.name); return; }
        seenNames.add(key);
        if (!Number.isFinite(opt.priceDelta) || opt.priceDelta < 0) { alert('Modifier option ဈေးနှုန်း ထပ်ပေါင်းမှာ 0 သို့မဟုတ် ထက်ကြီးရမည်: ' + opt.name); return; }
      }
      cleanGroups.push({ ...group, name: group.name.trim(), options: group.options.map(o => ({ ...o, name: o.name.trim(), priceDelta: o.priceDelta })) });
    }
    const sellUnit = fSellUnit.trim();
    const factorText = fBasePerSellUnit.trim();
    if (sellUnit !== '' && !(parseFloat(factorText) > 0)) { alert('ရောင်းယူနစ် ရှိလျှင် "1 ရောင်းယူနစ် = ? အခြေယူနစ်" တွင် 0 ထက်ကြီးသော ဂဏန်း ဖြည့်ပါ (ဥပမာ — 1 ပြည် = 8 ဗူး ဆိုလျှင် 8 ရိုက်ပါ)။'); return; }
    if (sellUnit === '' && factorText !== '') { alert('"1 ရောင်းယူနစ် = ? အခြေယူနစ်" တွင် ဂဏန်း ဖြည့်ထားလျှင် ရောင်းယူနစ်လည်း ဖြည့်ပါ။'); return; }
    if (fIsService && fLabourRate.trim() !== '' && !(parseFloat(fLabourRate) > 0)) { alert('Labour rate (တစ်စတုရန်းပေဈေး) မှာ 0 ထက်ကြီးရမည်။'); return; }
    // Packaging levels (§4.2): validated only while the editor is
    // visible (Units ON). Hidden stored values can never block a save.
    let cleanLevels: UnitLevel[] = [];
    if (modules.units && fUseLevels) {
      const rows: UnitLevel[] = [];
      for (const l of fLevels) {
        const name = l.name.trim();
        if (name === '') { alert('Level အမည်တိုင်း ဖြည့်ပါ။'); return; }
        if (!/^\d+$/.test(l.factor.trim())) { alert('Level factor တိုင်းမှာ ကိန်းပြည့် (အပေါင်း) ဖြစ်ရမည်: ' + name); return; }
        const factor = parseInt(l.factor.trim(), 10);
        if (!(factor > 1)) { alert('Level factor မှာ 1 ထက် ကြီးရမည်: ' + name); return; }
        rows.push({ name, factor });
      }
      const names = new Set<string>();
      for (const r of rows) {
        if (names.has(r.name)) { alert('Level အမည် ထပ်နေသည်: ' + r.name); return; }
        names.add(r.name);
      }
      if (rows.length > 2) { alert('Level အများဆုံး 2 ခု (အခြေခံယူနစ် အပါအဝင် 3 ခု) သာ ထည့်နိုင်သည်။'); return; }
      rows.sort((a, b) => b.factor - a.factor);
      const baseName = fUnit.trim();
      if (!baseName) { alert('အခြေခံယူနစ် (Unit) ဖြည့်ပါ။'); return; }
      const full: UnitLevel[] = [...rows, { name: baseName, factor: 1 }];
      for (let i = 0; i < full.length - 1; i++) {
        if (full[i].factor <= full[i + 1].factor) { alert('Level factor များ ကြီးစဉ်ငယ် ဖြစ်ရမည်။'); return; }
        if (full[i].factor % full[i + 1].factor !== 0) { alert('Level factor တိုင်းမှာ နောက်တစ်ခုကို အတိအကျ စားနိုင်ရမည်: ' + full[i].name); return; }
      }
      cleanLevels = full;
      // Level entry (§4.7): when decimal selling is OFF, the entered
      // number itself must be whole — checked here, before the
      // factor multiply in enteredStockBase, so a fractional entry
      // can never be multiplied into base units for a non-decimal
      // product. Same alert + return pattern as the checks above.
      const enteredRaw = parseFloat(fStock);
      if (!fAllowDecimal && Number.isFinite(enteredRaw) && !Number.isInteger(enteredRaw)) { alert('Level အရေအတွက်မှာ ကိန်းပြည့် ဖြစ်ရမည်။'); return; }
    }
    // F29: a zero price on a non-service product asks first.
    if (!fIsService && !fHasRecipe && (parseFloat(fPrice) || 0) === 0 && !confirm('ရောင်းဈေး မသတ်မှတ်ရသေးပါ — ဆက်လက်သိမ်းဆည်းမည်လား?')) return;
    const batchOn = !fHasRecipe && !fAllowDecimal && fBatchEnabled;
    const data: Omit<Product, 'id'> = {
      name: fName.trim(), barcode: fBarcode.trim(),
      price: parseFloat(fPrice) || 0, cost: parseFloat(fCost) || 0,
      lastPurchasePrice: parseFloat(fCost) || 0,
      stock: enteredStockBase || 0, unit: fUnit.trim(), category: fCategory.trim(),
      markupPct: fMarkup !== '' ? parseFloat(fMarkup) : undefined,
      expiryDate: fExpiry ? new Date(fExpiry).getTime() : undefined,
      imageBase64: fImage,
      imageUrl: fImageUrl,
      imagePublicId: fImageUrl ? editingProduct?.imagePublicId : undefined,
      imagePending: fImage != null && !fImageUrl,
      sku: newSku || undefined,
      isService: fHasRecipe ? false : fIsService,
      batchEnabled: batchOn,
      batchSize: batchOn && fBatchSize ? parseInt(fBatchSize) : undefined,
      batchUnit: batchOn && fBatchUnit ? fBatchUnit : undefined,
      batchPrice: batchOn && fBatchPrice ? parseFloat(fBatchPrice) : undefined,
      recipe: fHasRecipe && mergedRecipe.length > 0 ? mergedRecipe : undefined,
      modifierGroups: cleanGroups.length > 0 ? cleanGroups : undefined,
      allowDecimal: fAllowDecimal,
      sellUnit: sellUnit || undefined,
      basePerSellUnit: sellUnit !== '' ? parseFloat(factorText) : undefined,
      labourRatePerSqFt: fIsService && !fHasRecipe && fLabourRate.trim() !== '' ? parseFloat(fLabourRate) : undefined,
      // Levels round-trip (§3.3.1): while Units is OFF, keep the
      // stored list untouched (cleanLevels is only built when ON).
      unitLevels: modules.units
        ? (fUseLevels && cleanLevels.length > 1 ? cleanLevels : undefined)
        : editingProduct?.unitLevels,
      updatedAt: Date.now(),
    };
    let savedId: string | undefined;
    if (editingProduct?.id) {
      // v2.7 section 9.2: an edit-form stock SET writes a StockLog
      // row in the same transaction (fresh base, absolute set). A
      // new product has no before-stock, so creation logs nothing.
      await db.transaction('rw', db.products, db.stockLogs, async () => {
        const fresh = await db.products.get(editingProduct.id!);
        await db.products.update(editingProduct.id!, data);
        const afterStock = enteredStockBase || 0;
        if (fresh && roundQty(fresh.stock) !== roundQty(afterStock)) {
          await db.stockLogs.add({
            productId: editingProduct.id!,
            productName: fresh.name,
            oldStock: fresh.stock,
            newStock: afterStock,
            delta: roundQty(afterStock - fresh.stock),
            reason: 'မှတ်တမ်းပြင်ဆင်',
            note: 'ပစ္စည်းပြင်ဆင်မှု',
            costAtWriteOff: fresh.cost ?? 0,
            value: afterStock < fresh.stock ? Math.abs(roundQty(afterStock - fresh.stock)) * (fresh.cost ?? 0) : 0,
            unit: fresh.unit,
            createdBy: session?.username ?? 'unknown',
            createdAt: Date.now(),
          });
        }
      });
      savedId = editingProduct.id;
    }
    else savedId = await db.products.add(data);
    if (fImage && !fImageUrl && savedId) {
      try { const m = await import('@/lib/cloudinary'); const row = await db.products.get(savedId); if (row?.uid && row.imageBase64) await m.schedulePhotoUpload('products', row.uid, row.imageBase64); } catch { /* pending marker stays; the migration job retries */ }
    }
    setIsModalOpen(false);
  };

  const deleteProduct = async (product: Product) => {
    const id = product.id!;
    const usedBy = (allProducts || []).find(p => String(p.id) !== String(id) && (p.recipe ?? []).some(r => String(r.ingredientId) === String(id)));
    if (usedBy) { alert('"' + usedBy.name + '" ဟင်းပွဲတွင် ပါဝင်ပစ္စည်းအဖြစ် သုံးထားသောကြောင့် ဖျက်၍မရပါ။'); return; }
    if (confirm('"' + product.name + '" (လက်ကျန် ' + formatQty(product.stock) + ' ' + product.unit + ') ကို ဖျက်မည်လား? ဖျက်ပြီးလျှင် ပြန်မရပါ။')) await db.products.delete(id);
  };
  const closeModal = () => { setIsModalOpen(false); setEditingProduct(null); };

  const unpricedCount = (allProducts || []).filter(p => !p.isService && p.price === 0).length;
  const belowCostCount = (allProducts || []).filter(p => !p.isService && p.price > 0 && p.price <= p.cost).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <h1 className="font-display italic text-4xl mb-2" style={{ color: 'var(--ink)' }}>Inventory</h1>
          <p className="text-xs font-bold uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.7 }}>ပစ္စည်းများနှင့် လက်ကျန်များ စီမံခန့်ခွဲရန်</p>
        </div>
        <button onClick={() => openModal()}
          className="flex items-center gap-2 px-6 py-3 rounded-xl text-xs font-black uppercase tracking-widest shadow-lg"
          style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}>
          <Plus size={16} /> ပစ္စည်းအသစ်ထည့်မည်
        </button>
      </div>

      {/* Alerts */}
      {modules.expiry && expiryAlerts.length > 0 && (
        <div className="p-4 rounded-2xl border border-red-200 bg-red-50 space-y-1">
          <button type="button" onClick={() => setInvStatus(invStatus === 'expiring' ? 'all' : 'expiring')}
            className="flex items-center gap-2 px-3 py-1.5 rounded-full text-[10px] font-black border mb-2"
            style={invStatus === 'expiring' ? { background: 'var(--ink)', color: 'var(--gold-pale)', borderColor: 'transparent' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
            <AlertCircle size={16} className="text-red-600 shrink-0" />
            <span>သက်တမ်းကုန်တော့မည့် ပစ္စည်းများ ({expiryAlerts.length} မျိုး)</span>
          </button>
          {expiryAlerts.map(p => (
            <div key={p.id} className="flex items-center justify-between text-xs">
              <span className="font-bold text-red-700">{p.name}</span>
              <ExpiryBadge ts={p.expiryDate} />
            </div>
          ))}
        </div>
      )}

      {(unpricedCount > 0 || belowCostCount > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {unpricedCount > 0 && (
            <button type="button" onClick={() => setInvStatus(invStatus === 'unpriced' ? 'all' : 'unpriced')}
              className="px-3 py-1.5 rounded-full text-[10px] font-black border"
              style={invStatus === 'unpriced' ? { background: 'var(--ink)', color: 'var(--gold-pale)', borderColor: 'transparent' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
              ဈေးနှုန်း မသတ်မှတ်ရသေးသော ပစ္စည်း {unpricedCount} မျိုး
            </button>
          )}
          {belowCostCount > 0 && (
            <button type="button" onClick={() => setInvStatus(invStatus === 'belowCost' ? 'all' : 'belowCost')}
              className="px-3 py-1.5 rounded-full text-[10px] font-black border"
              style={invStatus === 'belowCost' ? { background: 'var(--ink)', color: 'var(--gold-pale)', borderColor: 'transparent' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>
              ရောင်းဈေး ≤ ဝယ်ဈေး ပစ္စည်း {belowCostCount} မျိုး
            </button>
          )}
        </div>
      )}

      <div className="relative">
        <Search className="absolute left-4 top-1/2 -translate-y-1/2" size={18} style={{ color: 'var(--ink-light)' }} />
        <input type="text" placeholder="ပစ္စည်းအမည် သို့မဟုတ် ဘားကုဒ်ဖြင့် ရှာဖွေပါ..."
          className="w-full rounded-2xl py-4 pl-12 pr-4 focus:outline-none shadow-sm"
          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          value={search} onChange={e => setSearch(e.target.value)} />
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button type="button" onClick={() => { setInvCat(null); setInvStatus('all'); }}
          className="px-3 py-1.5 rounded-full text-[10px] font-black border"
          style={invCat === null && invStatus === 'all' ? { background: 'var(--ink)', color: 'var(--gold-pale)', borderColor: 'transparent' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>အားလုံး</button>
        {categoryOptions.map(c => (
          <button key={c} type="button" onClick={() => setInvCat(invCat === c ? null : c)}
            className="px-3 py-1.5 rounded-full text-[10px] font-black border"
            style={invCat === c ? { background: 'var(--ink)', color: 'var(--gold-pale)', borderColor: 'transparent' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>{c}</button>
        ))}
        <button type="button" onClick={() => setInvStatus(invStatus === 'lowStock' ? 'all' : 'lowStock')}
          className="px-3 py-1.5 rounded-full text-[10px] font-black border"
          style={invStatus === 'lowStock' ? { background: 'var(--ink)', color: 'var(--gold-pale)', borderColor: 'transparent' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>လက်ကျန်နည်း (&lt;10)</button>
      </div>

      {/* Stock change history (v2.7 section 9.4): append-only log,
          newest first, filtered by the search box. No edit/delete. */}
      {(stockLogs || []).length > 0 && (
        <div className="rounded-3xl border overflow-hidden shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
          <div className="px-4 py-3 border-b" style={{ borderColor: 'var(--line)', background: 'var(--card2)' }}>
            <span className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.7 }}>Stock ပြင်ဆင်မှု မှတ်တမ်း (လက်ဖြင့်ပြင်ဆင်မှုများသာ — အရောင်း/အဝင်မပါ)</span>
            <div className="text-[10px] font-bold opacity-50">နောက်ဆုံး 20 ခု</div>
          </div>
          {(stockLogs || []).filter(l => {
            if (!search) return true;
            const s = search.toLowerCase();
            return l.productName.toLowerCase().includes(s) || (l.reason || '').toLowerCase().includes(s);
          }).slice(0, 20).map(l => {
            const product = (allProducts || []).find(p => String(p.id) === String(l.productId));
            const logUnit = l.unit ?? product?.unit ?? '';
            const takeNo = l.takeUid ? (stockTakes || []).find(t => t.uid === l.takeUid)?.takeNo : undefined;
            const absChange = Math.abs(l.delta);
            const changeText = modules.units && product?.unitLevels && product.unitLevels.length > 1
              ? formatLevels(absChange, product.unitLevels, logUnit, false)
              : formatQty(absChange) + ' ' + logUnit;
            return (
              <div key={l.id} className="flex items-center justify-between px-4 py-3 border-b last:border-b-0 gap-3" style={{ borderColor: 'var(--line)' }}>
                <div className="min-w-0">
                  <div className="text-sm font-bold truncate" style={{ color: 'var(--ink)' }}>{l.productName}</div>
                  <div className="text-[10px] font-mono truncate" style={{ color: 'var(--ink-light)' }}>
                    {format(new Date(l.createdAt), 'dd/MM HH:mm')} · {l.createdBy} · {l.reason}{l.note ? ' · ' + l.note : ''}{takeNo ? ' · ' + takeNo : ''}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className={`font-mono font-black text-sm ${l.delta < 0 ? 'text-red-500' : 'text-emerald-600'}`}>
                    {l.delta < 0 ? '−' : '+'}{changeText}
                  </div>
                  <div className="text-[10px] font-mono" style={{ color: 'var(--ink-light)' }}>{formatQty(l.oldStock)} → {formatQty(l.newStock)} {logUnit}</div>
                  {l.delta < 0 && l.value > 0 && (
                    <div className="text-[10px] font-mono" style={{ color: 'var(--ink-light)' }}>တန်ဖိုး: {l.value.toLocaleString()} Ks</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Table */}
      <div className="rounded-3xl border overflow-hidden shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="st-inv-scroll-hint hidden items-center justify-between gap-2 px-4 pt-3 text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}><span>ဘေးတိုက် ရွှေ့၍ ကြည့်နိုင်သည်</span><span aria-hidden="true">→</span></div>
        <div className="overflow-x-auto st-inv-scroll">
          <table className="w-full min-w-[700px]">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--line)', background: 'var(--card2)' }}>
                {['ပစ္စည်း', 'အမျိုးအစား', 'ရောင်းဈေး', 'ဝယ်ဈေး', 'Markup', 'သက်တမ်း', 'လက်ကျန်', ''].map((h, i) => (
                  <th key={i} className={`px-4 py-4 text-[9px] font-black uppercase tracking-widest ${i >= 2 && i <= 6 ? 'text-right' : i === 7 ? '' : 'text-left'} ${(i === 4 || i === 5) ? 'hidden sm:table-cell' : ''}`}
                    style={{ color: 'var(--gold)', opacity: 0.7 }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredProducts.map(product => {
                const belowCost = product.price > 0 && product.price <= product.cost;
                const unpriced = product.price === 0;
                const markup = product.cost > 0 && product.price > 0 ? Math.round(((product.price - product.cost) / product.cost) * 100) : null;
                const expiryDays = product.expiryDate ? differenceInDays(new Date(product.expiryDate), new Date()) : null;
                const expired = modules.expiry && expiryDays !== null && expiryDays < 0;
                return (
                  <tr key={product.id} className="border-b group"
                    style={{ borderColor: 'var(--line)', background: expired ? 'rgba(239,68,68,0.04)' : '' }}
                    onMouseEnter={e => !expired && (e.currentTarget.style.background = 'var(--card2)')}
                    onMouseLeave={e => (e.currentTarget.style.background = expired ? 'rgba(239,68,68,0.04)' : '')}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        {(product.imageUrl || product.imageBase64) && (
                          <img src={product.imageUrl || product.imageBase64} data-fallback={product.imageBase64 || ''} onError={e => { const t = e.currentTarget; const fb = t.getAttribute('data-fallback'); if (fb && t.src !== fb) t.src = fb; }} className="w-8 h-8 rounded-lg object-cover shrink-0" />
                        )}
                        <div>
                          <div className="flex items-center gap-1.5">
                          <div className="font-bold text-sm" style={{ color: 'var(--ink)' }}>{product.name}</div>
                          {product.isService && (
                            <span className="text-[8px] font-black px-1.5 py-0.5 rounded-full"
                              style={{ background: 'var(--gold-dim)', color: 'var(--gold)' }}>ဝန်ဆောင်</span>
                          )}
                          {product.recipe && product.recipe.length > 0 && (
                            <span className="text-[8px] font-black px-1.5 py-0.5 rounded-full"
                              style={{ background: 'var(--gold-dim)', color: 'var(--gold)' }}>ချက်နည်း</span>
                          )}
                        </div>
                          <div className="text-[9px] font-mono mt-0.5" style={{ color: 'var(--ink-light)' }}>{(settings?.barcodeEnabled ?? true) && product.barcode ? `${product.barcode} · ` : ''}{product.unit}{product.sku ? ` · SKU: ${product.sku}` : ''}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3"><span className="text-[9px] font-black uppercase tracking-wider" style={{ color: 'var(--gold)', opacity: 0.7 }}>{product.category}</span></td>
                    <td className="px-4 py-3 text-right">
                      {unpriced ? <span className="text-[9px] font-black text-amber-600 bg-amber-50 px-2 py-1 rounded-full">မသတ်မှတ်ရသေး</span>
                        : <span className={`font-mono font-black text-sm ${belowCost ? 'text-red-500' : ''}`} style={!belowCost ? { color: 'var(--ink)' } : {}}>{product.price.toLocaleString()}</span>}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-sm" style={{ color: 'var(--ink2)' }}>{canViewCosts ? (product.cost > 0 ? product.cost.toLocaleString() : '—') : '—'}</td>
                    <td className="px-4 py-3 text-right hidden sm:table-cell">
                      {markup !== null && <span className={`text-[9px] font-black px-2 py-1 rounded-full ${markup < 0 ? 'bg-red-50 text-red-600' : markup < 10 ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-700'}`}>{markup > 0 ? '+' : ''}{markup}%</span>}
                    </td>
                    <td className="px-4 py-3 text-right hidden sm:table-cell">{modules.expiry && <ExpiryBadge ts={product.expiryDate} />}</td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <span className={`font-mono font-black text-base ${product.stock === 0 ? 'text-gray-400' : product.stock < 10 ? 'text-red-500' : ''}`}
                          style={product.stock >= 10 ? { color: 'var(--gold)' } : {}}>{product.recipe && product.recipe.length > 0 ? '—' : (modules.units ? formatLevels(product.stock, product.unitLevels, product.unit) : formatQty(product.stock) + ' ' + product.unit)}</span>
                        {!(product.recipe && product.recipe.length > 0) && product.stock < 10 && <AlertCircle size={12} className="text-red-400 animate-pulse" />}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex justify-end gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                        <button onClick={() => setAdjustProduct(product)}
                          className="p-1.5 rounded-lg transition-colors hover:opacity-70" style={{ color: 'var(--gold)' }} title="Stock ပြင်ဆင်မည်">
                          <SlidersHorizontal size={13} />
                        </button>
                        <button onClick={() => openModal(product)} className="p-1.5 rounded-lg hover:opacity-70" style={{ color: 'var(--ink)' }}>
                          <Edit2 size={13} />
                        </button>
                        <button onClick={() => deleteProduct(product)} className="p-1.5 rounded-lg text-red-400 hover:bg-red-50">
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredProducts.length === 0 && (
                <tr><td colSpan={8} className="py-20 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{search ? (
                  <span>"{search}" နှင့်ကိုက်ညီသော ပစ္စည်း မတွေ့ပါ</span>
                ) : (allProducts || []).length === 0 ? (
                  <span>ပစ္စည်း မရှိသေးပါ — အပေါ်က "ပစ္စည်းအသစ်ထည့်မည်" ဖြင့် ပထမပစ္စည်းကို ထည့်ပါ။ ပစ္စည်းအဝင် (VR) မှ ကိုယ်တိုင်ထည့်သွင်းမှုဖြင့်လည်း ထည့်နိုင်သည်။</span>
                ) : (
                  <span>ပစ္စည်းမတွေ့ပါ</span>
                )}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add/Edit Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="absolute inset-0 bg-black/50" onClick={closeModal} />
          <div className="relative w-full sm:max-w-xl rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl max-h-[92vh] overflow-y-auto border"
            style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center mb-5">
              <h2 className="font-display italic text-2xl" style={{ color: 'var(--ink)' }}>
                {editingProduct ? 'ပစ္စည်းပြင်ဆင်ရန်' : 'ပစ္စည်းအသစ်ထည့်ရန်'}
              </h2>
              <button onClick={closeModal} className="p-2 rounded-full hover:opacity-70" style={{ color: 'var(--ink)' }}><X size={20} /></button>
            </div>
            {!modules.service && !modules.recipe && !modules.units && !modules.expiry && (
              <div className="text-[10px] font-bold opacity-60 mb-1">Service / Recipe / ယူနစ်အဆင့် / သက်တမ်းကုန်ရက် တို့ကို ဆက်တင် တွင် ဖွင့်နိုင်သည်။</div>
            )}
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Product Photo */}
              <div>
                <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပစ္စည်းဓါတ်ပုံ</label>
                <PhotoCapture value={fImageUrl || fImage} onChange={v => { setFImage(v); setFImageUrl(undefined); }} />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပစ္စည်းအမည် *</label>
                  <input value={fName} onChange={e => setFName(e.target.value)} required
                    className="w-full rounded-xl p-3 focus:outline-none"
                    style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                </div>

                {/* Service toggle */}
                {modules.service && (
                <div className="col-span-2">
                  <div className="flex items-center justify-between p-3 rounded-xl" style={{ background: 'var(--card2)', border: '1px solid var(--line)' }}>
                    <div>
                      <div className="text-sm font-black" style={{ color: 'var(--ink)' }}>ဝန်ဆောင်မှု ပစ္စည်း</div>
                      <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>
                        Stock မသိမ်းဘဲ ရောင်းချနိုင်မည် (ဆေးထိုးခ၊ ပြုပြင်ခ...)
                      </div>
                    </div>
                    <button type="button" onClick={() => setFIsService(v => !v)} disabled={fHasRecipe}
                      className="w-11 h-6 rounded-full transition-colors relative shrink-0 disabled:opacity-40"
                      style={{ background: fIsService ? 'var(--gold)' : 'var(--line-strong)' }}>
                      <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all ${fIsService ? 'left-6' : 'left-1'}`} />
                    </button>
                  </div>
                  {fIsService && (
                    <div className="mt-3">
                      <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>လုပ်အားခ — တစ်စတုရန်းပေဈေး (ရွေးချယ်နိုင်)</label>
                      <div className="text-[9px] font-bold mb-1" style={{ color: 'var(--ink-light)' }}>ဧရိယာအလိုက် ဈေးတွက်သော ဝန်ဆောင်မှုအတွက်သာ။</div>
                      <input type="number" min="0" value={fLabourRate} onChange={e => setFLabourRate(e.target.value)} placeholder="မသတ်မှတ်ထားပါ"
                        className="w-full rounded-xl p-2.5 text-xs font-mono font-black focus:outline-none"
                        style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                    </div>
                  )}
                </div>
                )}

                {/* Batch / Package */}
                {modules.units && !fIsService && !fHasRecipe && !fAllowDecimal && (
                <div className="rounded-xl p-3 border" style={{ borderColor: 'var(--line)', background: 'var(--card2)' }}>
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <div className="text-sm font-black" style={{ color: 'var(--ink)' }}>အထုပ်/အတွဲ ရောင်း</div>
                      <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>
                        Package နှင့် Pcs နှစ်မျိုးလုံး ရောင်းချနိုင်မည်
                      </div>
                    </div>
                    <button type="button" onClick={() => setFBatchEnabled(v => !v)}
                      className="w-11 h-6 rounded-full transition-colors relative shrink-0"
                      style={{ background: fBatchEnabled ? 'var(--gold)' : 'var(--line-strong)' }}>
                      <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all ${fBatchEnabled ? 'left-6' : 'left-1'}`} />
                    </button>
                  </div>
                  {fBatchEnabled && (
                    <div className="grid grid-cols-3 gap-2 mt-3">
                      <div>
                        <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>Batch အမည်</label>
                        <input value={fBatchUnit} onChange={e => setFBatchUnit(e.target.value)}
                          placeholder="Dozen / Box / Pack"
                          className="w-full rounded-xl p-2.5 text-xs focus:outline-none"
                          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                      </div>
                      <div>
                        <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>1 Batch = ? Pcs</label>
                        <input type="number" min="2" value={fBatchSize} onChange={e => setFBatchSize(e.target.value)}
                          placeholder="12"
                          className="w-full rounded-xl p-2.5 font-mono font-black text-xs focus:outline-none"
                          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                      </div>
                      <div>
                        <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>Batch ဈေး (Ks)</label>
                        <input type="number" value={fBatchPrice} onChange={e => setFBatchPrice(e.target.value)}
                          placeholder="auto"
                          className="w-full rounded-xl p-2.5 font-mono font-black text-xs focus:outline-none"
                          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                      </div>
                      {fBatchSize && fBatchUnit && (
                        <div className="col-span-3 rounded-lg px-3 py-2 text-[10px] font-bold"
                          style={{ background: 'var(--gold-dim)', color: 'var(--gold)' }}>
                          1 {fBatchUnit} = {fBatchSize} {fUnit || 'pcs'}
                          {fBatchPrice ? ` · Batch ဈေး: ${parseFloat(fBatchPrice).toLocaleString()} Ks` : fPrice ? ` · Batch ဈေး (auto): ${(parseFloat(fPrice) * parseInt(fBatchSize)).toLocaleString()} Ks` : ''}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                )}
                {modules.recipe && (
                <div className="col-span-2 rounded-xl p-3 border" style={{ borderColor: 'var(--line)', background: 'var(--card2)' }}>
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <div className="text-sm font-black" style={{ color: 'var(--ink)' }}>ချက်ပြုတ်နည်း (Recipe)</div>
                      <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>
                        ပါဝင်ပစ္စည်း လက်ကျန်မှ နုတ်မည် — ဟင်းပွဲကိုယ်တိုင် stock မနုတ်ပါ<br />Recipe ဖွင့်လျှင် Service နှင့် Batch ပိတ်သွားမည် — ဟင်းပွဲရောင်းတိုင်း ပါဝင်ပစ္စည်းများသာ လျော့မည်။
                      </div>
                    </div>
                    <button type="button" onClick={() => { const next = !fHasRecipe; setFHasRecipe(next); if (next) { setFIsService(false); setFBatchEnabled(false); } }}
                      className="w-11 h-6 rounded-full transition-colors relative shrink-0"
                      style={{ background: fHasRecipe ? 'var(--gold)' : 'var(--line-strong)' }}>
                      <span className="absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all" style={fHasRecipe ? { left: 24 } : { left: 4 }} />
                    </button>
                  </div>
                  {fHasRecipe && (
                    <div className="space-y-2 mt-3">
                      {fRecipe.map((row, idx) => {
                        const ing = (allProducts || []).find(p => String(p.id) === row.ingredientId);
                        return (
                          <div key={idx} className="flex gap-2 items-center">
                            <select value={row.ingredientId} onChange={e => setFRecipe(prev => prev.map((r, n) => n === idx ? { ...r, ingredientId: e.target.value } : r))}
                              className="flex-1 rounded-lg p-2 text-xs focus:outline-none"
                              style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
                              <option value="">ပါဝင်ပစ္စည်း ရွေးပါ</option>
                              {(allProducts || []).filter(p => !p.isService && p.id !== editingProduct?.id).map(p => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                            <input type="number" step="0.001" min="0.001" value={row.qtyPerServing} onChange={e => setFRecipe(prev => prev.map((r, n) => n === idx ? { ...r, qtyPerServing: parseFloat(e.target.value) || 0 } : r))}
                              className="w-24 rounded-lg p-2 font-mono text-xs focus:outline-none"
                              style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                            <span className="text-[10px] font-bold w-10" style={{ color: 'var(--ink-light)' }}>{ing ? ing.unit : ''}</span>
                            <button type="button" onClick={() => setFRecipe(prev => prev.filter((_, n) => n !== idx))} className="p-1.5 text-red-400"><X size={13} /></button>
                          </div>
                        );
                      })}
                      <button type="button" onClick={() => setFRecipe(prev => [...prev, { ingredientId: '', qtyPerServing: 0 }])}
                        className="px-3 py-2 rounded-lg text-[10px] font-black border"
                        style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>+ ပါဝင်ပစ္စည်း ထည့်မည်</button>
                      {fRecipe.length > 0 && (
                        <div className="text-[10px] font-bold" style={{ color: 'var(--ink2)' }}>ခန့်မှန်း ပါဝင်ပစ္စည်းကုန်ကျငွေ (တစ်ပွဲ): {fRecipe.reduce((s, r) => s + r.qtyPerServing * (((allProducts || []).find(p => String(p.id) === r.ingredientId)?.cost) ?? 0), 0).toLocaleString()} Ks</div>
                      )}
                    </div>
                  )}
                </div>
                )}
                {(settings?.barcodeEnabled ?? true) && (
                <div>
                  <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ဘားကုဒ်</label>
                  <input value={fBarcode} onChange={e => setFBarcode(e.target.value)}
                    required={false}
                    placeholder="မရှိလျှင် ဗလာထားနိုင်သည်"
                    className="w-full rounded-xl p-3 focus:outline-none"
                    style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                </div>
                )}
                <div>
                  <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>SKU (ပစ္စည်းကုဒ်)</label>
                  <input value={fSku} onChange={e => setFSku(e.target.value)} placeholder="အလိုအလျောက် ထည့်ပေးသည် — ပြင်နိုင်သည်"
                    className="w-full rounded-xl p-3 focus:outline-none"
                    style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                </div>
                <div>
                  <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ယူနစ် *</label>
                  <input value={fUnit} onChange={e => setFUnit(e.target.value)} list="inv-unit-list" placeholder="ခု, ထုပ်..." required
                    className="w-full rounded-xl p-3 focus:outline-none"
                    style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  <datalist id="inv-unit-list">{unitOptions.map(v => (<option key={v} value={v} />))}</datalist>
                </div>
                <div>
                  <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အမျိုးအစား *</label>
                  <input value={fCategory} onChange={e => setFCategory(e.target.value)} list="inv-category-list" placeholder="ဥပမာ — အစားအသောက်" required
                    className="w-full rounded-xl p-3 focus:outline-none"
                    style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  <datalist id="inv-category-list">{categoryOptions.map(v => (<option key={v} value={v} />))}</datalist>
                  <div className="text-[9px] font-bold mt-1" style={{ color: 'var(--ink-light)' }}>အမျိုးအစား စာလုံးပေါင်း တူမှ တစ်အုပ်တည်းစုမည် — နောက်ပစ္စည်းများတွင် ရွေးနိုင်မည်။</div>
                </div>
                {!fIsService && (
                <div>
                  <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>လက်ကျန် (အသစ်တန်ဖိုး ထည့်ပါ — ပေါင်းထည့်ခြင်း မဟုတ်ပါ) *</label>
                  {editingProduct && (
                    <div className="text-[10px] font-bold mb-1" style={{ color: 'var(--gold)' }}>အခု လက်ကျန် {formatQty(editingProduct.stock)} {editingProduct.unit} → အသစ် {formatQty(enteredStockBase)} {fUnit || editingProduct.unit} (ကွာခြားမှု {(enteredStockBase - editingProduct.stock > 0 ? '+' : '') + formatQty(enteredStockBase - editingProduct.stock)} {fUnit || editingProduct.unit})</div>
                  )}
                  <div className="flex gap-2">
                    <input type="number" step={modules.units && fAllowDecimal ? '0.001' : '1'} value={fStock} onChange={e => setFStock(e.target.value)} required={!fIsService}
                      className="flex-1 rounded-xl p-3 font-mono font-black focus:outline-none"
                      style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                    {modules.units && fUseLevels && entryLevels && entryLevels.length > 1 && (
                      <select value={String(entryFactor)} onChange={e => setFEntryFactor(parseInt(e.target.value, 10) || 1)}
                        className="rounded-xl p-3 text-xs font-bold focus:outline-none"
                        style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
                        {entryLevels.map(lv => (
                          <option key={lv.factor} value={String(lv.factor)}>{lv.name}</option>
                        ))}
                      </select>
                    )}
                  </div>
                  {modules.units && fUseLevels && entryLevels && entryLevels.length > 1 && entryFactor > 1 && (
                    <div className="text-[10px] font-bold mt-1" style={{ color: 'var(--gold)' }}>
                      {fStock || '0'} {entryLevels.find(lv => lv.factor === entryFactor)?.name} = {enteredStockBase} {fUnit || 'ခု'}
                    </div>
                  )}
                </div>
                )}
                <div className="col-span-2">
                  <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>သက်တမ်းကုန်မည့်ရက် (ပစ္စည်းတစ်ခုလုံးအတွက် တစ်ခုတည်း — အသုတ်အလိုက် မခွဲပါ)</label>
                  <input type="date" value={fExpiry} onChange={e => setFExpiry(e.target.value)}
                    className="w-full rounded-xl p-3 focus:outline-none"
                    style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                </div>
              </div>

              {modules.recipe && (
              <div className="rounded-2xl p-4 space-y-3" style={{ background: 'var(--card2)', border: '1px solid var(--line)' }}>
                <div className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.8 }}>Modifier Groups — အရွယ် / အချို / Topping</div>
                <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>မဖြစ်မနေ = ဝယ်သူ ရွေးကို ရွေးရမည် · အများရွေး = တစ်ခုထက်ပို၍ ရွေးနိုင်သည်။</div>
                {fModifierGroups.map((group, gi) => (
                  <div key={group.id} className="rounded-xl p-3 space-y-2" style={{ background: 'var(--card)', border: '1px solid var(--line)' }}>
                    <div className="flex gap-2 items-center">
                      <input value={group.name} onChange={e => setFModifierGroups(prev => prev.map((g, n) => n === gi ? { ...g, name: e.target.value } : g))} placeholder="Group အမည် (ဥပမာ အရွယ်)"
                        className="flex-1 rounded-lg p-2 text-xs focus:outline-none"
                        style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                      <button type="button" onClick={() => setFModifierGroups(prev => prev.map((g, n) => n === gi ? { ...g, required: !g.required } : g))}
                        className="px-2 py-1.5 rounded-lg text-[9px] font-black border"
                        style={group.required ? { background: 'var(--gold)', color: 'var(--ink)', borderColor: 'transparent' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>မဖြစ်မနေ</button>
                      <button type="button" onClick={() => setFModifierGroups(prev => prev.map((g, n) => n === gi ? { ...g, multi: !g.multi } : g))}
                        className="px-2 py-1.5 rounded-lg text-[9px] font-black border"
                        style={group.multi ? { background: 'var(--gold)', color: 'var(--ink)', borderColor: 'transparent' } : { borderColor: 'var(--line)', color: 'var(--ink2)' }}>အများရွေး</button>
                      <button type="button" onClick={() => setFModifierGroups(prev => prev.filter((_, n) => n !== gi))} className="p-1.5 text-red-400"><X size={13} /></button>
                    </div>
                    {group.options.map((opt, oi) => (
                      <div key={opt.id} className="flex gap-2 items-center">
                        <input value={opt.name} onChange={e => setFModifierGroups(prev => prev.map((g, n) => n === gi ? { ...g, options: g.options.map((o, m) => m === oi ? { ...o, name: e.target.value } : o) } : g))} placeholder="Option အမည်"
                          className="flex-1 rounded-lg p-2 text-xs focus:outline-none"
                          style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                        <input type="number" min="0" value={opt.priceDelta} onChange={e => setFModifierGroups(prev => prev.map((g, n) => n === gi ? { ...g, options: g.options.map((o, m) => m === oi ? { ...o, priceDelta: parseFloat(e.target.value) || 0 } : o) } : g))}
                          className="w-24 rounded-lg p-2 font-mono text-xs focus:outline-none"
                          style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                        <span className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>Ks</span>
                        <button type="button" onClick={() => setFModifierGroups(prev => prev.map((g, n) => n === gi ? { ...g, options: g.options.filter((_, m) => m !== oi) } : g))} className="p-1.5 text-red-400"><X size={13} /></button>
                      </div>
                    ))}
                    <button type="button" onClick={() => setFModifierGroups(prev => prev.map((g, n) => n === gi ? { ...g, options: [...g.options, { id: nextModId('opt_'), name: '', priceDelta: 0 }] } : g))}
                      className="px-3 py-1.5 rounded-lg text-[10px] font-black border"
                      style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>+ Option ထည့်မည်</button>
                  </div>
                ))}
                <button type="button" onClick={() => setFModifierGroups(prev => [...prev, { id: nextModId('grp_'), name: '', required: false, multi: false, options: [{ id: nextModId('opt_'), name: '', priceDelta: 0 }] }])}
                  className="px-3 py-2 rounded-lg text-[10px] font-black border"
                  style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>+ Modifier Group ထည့်မည်</button>
              </div>
              )}

              {/* Pricing */}
              <div className="rounded-2xl p-4 space-y-3" style={{ background: 'var(--card2)', border: '1px solid var(--line)' }}>
                <div className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.8 }}>ဈေးနှုန်း</div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--ink-light)' }}>ဝယ်ဈေး (Ks)</label>
                    <input type="number" step="1" value={canViewCosts ? fCost : ''} onChange={e => handleCostChange(e.target.value)} placeholder={canViewCosts ? '0' : '—'} disabled={!canViewCosts}
                      className="w-full rounded-xl p-3 font-mono font-black focus:outline-none"
                      style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-[9px] uppercase font-black tracking-widest" style={{ color: 'var(--ink-light)' }}>Markup %</label>
                      <button type="button" onClick={() => { setFMarkup(''); const c = parseFloat(fCost)||0; if(c>0) { setFPrice(String(Math.ceil(c*(1+globalMarkup/100)))); priceAutoFilledRef.current = true; } }}
                        className="text-[8px] font-black px-2 py-0.5 rounded-full" style={{ background: 'var(--gold-dim)', color: 'var(--gold)' }}>
                        Global {globalMarkup}%
                      </button>
                    </div>
                    <div className="relative">
                      <input type="number" step="0.5" value={fMarkup} onChange={e => handleMarkupChange(e.target.value)} placeholder={`${globalMarkup}`}
                        className="w-full rounded-xl p-3 font-mono font-black focus:outline-none pr-7"
                        style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-black" style={{ color: 'var(--ink-light)' }}>%</span>
                    </div>
                    <div className="text-[9px] font-bold mt-1" style={{ color: 'var(--ink-light)' }}>Markup မဖြည့်လျှင် ဆက်တင်က Global {globalMarkup}% သုံးမည်။</div>
                  </div>
                </div>
                <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>ဝယ်ဈေး ရိုက်လျှင် Global Markup ဖြင့် ရောင်းဈေး အလိုအလျောက် ဖြည့်မည် — ပြင်၍ရသည်။</div>
                <div>
                  <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--ink-light)' }}>ရောင်းဈေး (Ks)</label>
                  <input type="number" step="1" value={fPrice} onChange={e => handlePriceChange(e.target.value)} placeholder="0"
                    className="w-full rounded-xl p-3 font-mono font-black text-lg focus:outline-none"
                    style={{ background: 'var(--card)', border: `1px solid ${priceWarn ? '#ef4444' : priceUnset ? '#f59e0b' : 'var(--line)'}`, color: priceWarn ? '#ef4444' : 'var(--ink)' }} />
                  {priceWarn && <div className="flex items-center gap-1 mt-1.5 text-red-600 text-xs font-bold"><AlertCircle size={12} />ဝယ်ဈေးထက် နည်းနေသည် — အရှုံးဖြင့် ရောင်းနေမည်</div>}
                  {priceUnset && !priceWarn && <div className="flex items-center gap-1 mt-1.5 text-amber-600 text-xs font-bold"><AlertTriangle size={12} />ရောင်းဈေး မသတ်မှတ်ရသေးပါ</div>}
                  {!priceWarn && !priceUnset && price > 0 && cost > 0 && <div className="flex items-center gap-1 mt-1.5 text-emerald-600 text-xs font-bold"><TrendingUp size={12} />တစ်ခုရောင်းတိုင်း {(price-cost).toLocaleString()} Ks အမြတ် ({Math.round(((price-cost)/cost)*100)}%)</div>}
                </div>
              </div>

              {modules.units && (
              <div className="rounded-2xl p-4 space-y-3" style={{ background: 'var(--card2)', border: '1px solid var(--line)' }}>
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-black" style={{ color: 'var(--ink)' }}>အဆင့်ဆင့် ယူနစ် (Packaging levels)</div>
                    <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>
                      လက်ကျန်ကို အကြီးဆုံး ယူနစ်မှ စပြီး ပြမည် — ဥပမာ 59 ခု = 4 ဒါဇင် + 11 ခု<br />ဥပမာ — 1 ဒါဇင် = 12 ခု ဆိုလျှင် အမည်တွင် "ဒါဇင်"၊ ဂဏန်းတွင် "12" ရိုက်ပါ။
                    </div>
                    {fBatchEnabled && fUseLevels && (
                      <div className="text-[9px] font-bold text-amber-600">Batch နှင့် Level နှစ်ခုလုံး ဖွင့်ထားသည် — တစ်ခုတည်းသာ သုံးပါ။</div>
                    )}
                  </div>
                  <button type="button" onClick={() => setFUseLevels(v => !v)}
                    className="w-11 h-6 rounded-full transition-colors relative shrink-0"
                    style={{ background: fUseLevels ? 'var(--gold)' : 'var(--line-strong)' }}>
                    <span className="absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all" style={fUseLevels ? { left: 24 } : { left: 4 }} />
                  </button>
                </div>
                {fUseLevels && (
                  <div className="space-y-2">
                    {fLevels.map((lv, idx) => (
                      <div key={idx} className="flex gap-2 items-center">
                        <input value={lv.name} onChange={e => setFLevels(prev => prev.map((r, n) => n === idx ? { ...r, name: e.target.value } : r))}
                          placeholder="အမည် (ဥပမာ ဒါဇင်)"
                          className="flex-1 rounded-lg p-2 text-xs focus:outline-none"
                          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                        <input type="number" min="2" step="1" value={lv.factor} onChange={e => setFLevels(prev => prev.map((r, n) => n === idx ? { ...r, factor: e.target.value } : r))}
                          placeholder="Factor"
                          className="w-24 rounded-lg p-2 font-mono text-xs focus:outline-none"
                          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                        <span className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>= {lv.factor || '?'} {fUnit || 'ခု'}</span>
                        <button type="button" onClick={() => setFLevels(prev => prev.filter((_, n) => n !== idx))} className="p-1.5 text-red-400"><X size={13} /></button>
                      </div>
                    ))}
                    <div className="flex gap-2 items-center text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>
                      <span>အခြေခံယူနစ်: {fUnit || 'ခု'} = 1</span>
                    </div>
                    {fLevels.length < 2 && (
                      <div className="flex gap-2 flex-wrap">
                        <button type="button" onClick={() => setFLevels(prev => [...prev, { name: '', factor: '' }])}
                          className="px-3 py-2 rounded-lg text-[10px] font-black border"
                          style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>+ Level ထည့်မည်</button>
                        <button type="button" onClick={() => setFLevels(prev => [...prev, { name: 'ဒါဇင်', factor: '12' }])}
                          className="px-3 py-2 rounded-lg text-[10px] font-black border"
                          style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>ဒါဇင် 12</button>
                        <button type="button" onClick={() => setFLevels(prev => [...prev, { name: 'ကတ်', factor: '10' }])}
                          className="px-3 py-2 rounded-lg text-[10px] font-black border"
                          style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>ကတ် 10</button>
                        {fBatchEnabled && fBatchUnit && fBatchSize && (
                          <button type="button" onClick={() => { setFLevels(prev => [...prev, { name: fBatchUnit, factor: fBatchSize }]); setFBatchEnabled(false); setBatchCopyNote(true); }}
                            className="px-3 py-2 rounded-lg text-[10px] font-black border"
                            style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>Batch ကို Level အဖြစ် ထည့်မည်</button>
                        )}
                      </div>
                    )}
                    {batchCopyNote && (
                      <div className="text-[10px] font-bold" style={{ color: 'var(--gold)' }}>Batch ကို Level အဖြစ် ပြောင်းပြီးပါပြီ — Batch ဈေးကို Level တွင် မသုံးပါ။ ဈေးကို ရောင်းဈေး တွင် ပြင်ပါ။</div>
                    )}
                    {(() => {
                      const rows = fLevels.map(l => ({ name: l.name.trim(), factor: parseInt(l.factor, 10) })).filter(l => l.name !== '' && Number.isInteger(l.factor) && l.factor > 1);
                      for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
                        const a = rows[i], b = rows[j];
                        if (a.factor % b.factor !== 0 && b.factor % a.factor !== 0) {
                          return (<div className="text-[10px] font-bold text-red-500">{a.name} ({a.factor}) နှင့် {b.name} ({b.factor}) ကို တွဲမရပါ — {a.factor} ကို {b.factor} ဖြင့် အတိအကျ စား၍မရပါ။ တစ်ခုတည်း သုံးပါ။</div>);
                        }
                      }
                      return null;
                    })()}
                    {entryLevels && entryLevels.length > 0 && (
                      <div className="rounded-lg px-3 py-2 text-[10px] font-bold" style={{ background: 'var(--gold-dim)', color: 'var(--gold)' }}>
                        လက်ကျန်: {formatLevels(enteredStockBase, entryLevels, fUnit || 'ခု')}
                      </div>
                    )}
                  </div>
                )}
              </div>
              )}
              {modules.units && (
              <div className="rounded-2xl p-4 space-y-3" style={{ background: 'var(--card2)', border: '1px solid var(--line)' }}>
                <div className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.8 }}>ချိန်ရောင်း / တိုင်းရောင်း</div>
                <div className="flex items-center justify-between p-3 rounded-xl" style={{ background: 'var(--card)', border: '1px solid var(--line)' }}>
                  <div>
                    <div className="text-sm font-black" style={{ color: 'var(--ink)' }}>ဒသမ အရေအတွက် ရောင်းမည်</div>
                    <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>ဖွင့်ထားလျှင် Batch ဖြင့် ရောင်းမရပါ</div>
                  </div>
                  <button type="button" onClick={() => { const next = !fAllowDecimal; setFAllowDecimal(next); if (next) setFBatchEnabled(false); }}
                    className="w-11 h-6 rounded-full transition-colors relative shrink-0"
                    style={{ background: fAllowDecimal ? 'var(--gold)' : 'var(--line-strong)' }}>
                    <span className="absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all" style={fAllowDecimal ? { left: 24 } : { left: 4 }} />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--ink-light)' }}>ရောင်းယူနစ်</label>
                    <input value={fSellUnit} onChange={e => setFSellUnit(e.target.value)} placeholder="ပြည် / ပိဿာ / ပေ"
                      className="w-full rounded-xl p-2.5 text-xs focus:outline-none"
                      style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  </div>
                  <div>
                    <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--ink-light)' }}>1 {fSellUnit.trim() || 'ရောင်းယူနစ်'} =? {fUnit.trim() || 'အခြေယူနစ်'}</label>
                    <input type="number" step="0.0001" min="0" value={fBasePerSellUnit} onChange={e => setFBasePerSellUnit(e.target.value)} placeholder="0.0625"
                      className="w-full rounded-xl p-2.5 font-mono text-xs focus:outline-none"
                      style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  </div>
                </div>
                {fSellUnit.trim() !== '' && (parseFloat(fBasePerSellUnit) || 0) > 0 && (
                  <div className="rounded-lg px-3 py-2 text-[10px] font-bold" style={{ background: 'var(--gold-dim)', color: 'var(--gold)' }}>
                    1 {fSellUnit} = {fBasePerSellUnit} {fUnit || 'ခု'} · လက်ကျန် {formatQty(parseFloat(fStock) || 0)} {fUnit || 'ခု'} = {formatQty((parseFloat(fStock) || 0) / parseFloat(fBasePerSellUnit))} {fSellUnit}{entryLevels && entryLevels.length > 0 ? ' · ' + formatLevels(parseFloat(fStock) || 0, entryLevels, fUnit || 'ခု') : ''}
                  </div>
                )}
              </div>
              )}

              <div className="flex gap-3 pt-1">
                <button type="button" onClick={closeModal} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border"
                  style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်တော့ပါ</button>
                <button type="submit" className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs"
                  style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                  {editingProduct ? 'သိမ်းဆည်းမည်' : 'ထည့်မည်'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Stock Adjustment Modal */}
      {adjustProduct && <AdjustModal product={adjustProduct} unitsOn={modules.units} createdBy={session?.username ?? 'unknown'} onClose={() => setAdjustProduct(null)} />}
    </div>
  );
}
