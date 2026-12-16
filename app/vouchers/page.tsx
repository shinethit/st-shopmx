'use client';

import React, { useState, useRef } from 'react';
import { db, type Product, type VoucherItem, type InventoryVoucher } from '@/lib/db';
import { roundQty } from '@/lib/stock';
import { DEFAULT_MODULES } from '@/lib/modules';
import { useLiveQuery } from 'dexie-react-hooks';
import { Plus, Search, Trash2, X, CheckCircle2, Camera, ImagePlus, Eye } from 'lucide-react';
import { format } from 'date-fns';

const getNow = () => Date.now();

// v3.1: a manual voucher line as typed in the modal. Quantities and
// prices stay STRINGS until save time, so an empty field stays empty
// (never a silent 0); name/unit/category are stored trimmed.
type ManualVoucherLine = {
  key: string;
  name: string;
  quantity: string;
  purchasePrice: string;
  unit: string;
  category: string;
  salePrice: string;
};

// v3.1: MATCH RULE — exact TRIMMED-name match, CASE-SENSITIVE, no
// folding and no whitespace collapsing beyond trim. "Kg" and "kg"
// are different names, exactly as the Category/Unit lists treat
// them. The SAME function backs the new/existing badges (display,
// live catalog) and save-time resolution (fresh read), so a line
// can never badge one way and resolve the other.
// Bug 3: SKU decided at WRITE time from a fresh read, looped
// until unused — the precomputed max went stale and re-emitted
// SKU-0001. One fresh read per creation; never emits a SKU
// already present in the shop.
async function nextFreeSku(): Promise<string> {
  const rows = await db.products.toArray();
  const used = new Set(rows.map(p => (p.sku ?? '').toLowerCase()));
  let max = 0;
  for (const p of rows) {
    const m = /^SKU-(\d+)$/.exec(p.sku ?? '');
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  let candidate = 'SKU-' + String(max + 1).padStart(4, '0');
  while (used.has(candidate.toLowerCase())) { max += 1; candidate = 'SKU-' + String(max + 1).padStart(4, '0'); }
  return candidate;
}

function findProductByTrimmedName(name: string, products: Product[] | undefined): Product | undefined {
  const key = name.trim();
  if (!key) return undefined;
  return (products || []).find(p => p.name.trim() === key);
}

// ── Photo Capture Component ──────────────────────────────────
function PhotoCapture({
  value, onChange
}: {
  value?: string;
  onChange: (base64: string | undefined) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [showCam, setShowCam] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);

  const openCamera = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      setStream(s);
      setShowCam(true);
      setTimeout(() => { if (videoRef.current) videoRef.current.srcObject = s; }, 100);
    } catch {
      alert('Camera မရနိုင်ပါ — ဓါတ်ပုံဖိုင် upload ပါ');
    }
  };

  const capture = async () => {
    if (!videoRef.current || !canvasRef.current) return;
    const v = videoRef.current;
    const c = canvasRef.current;
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d')?.drawImage(v, 0, 0);
    const raw = c.toDataURL('image/jpeg', 0.8);
    stopCam();
    try { const m = await import('@/lib/cloudinary'); onChange(await m.downscaleDataUrl(raw, 1200, 0.8)); } catch { onChange(raw); }
  };

  const stopCam = () => {
    stream?.getTracks().forEach(t => t.stop());
    setStream(null);
    setShowCam(false);
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async ev => {
      const raw = ev.target?.result as string;
      try { const m = await import('@/lib/cloudinary'); onChange(await m.downscaleDataUrl(raw, 1200, 0.8)); } catch { onChange(raw); }
    };
    reader.readAsDataURL(file);
  };

  if (showCam) return (
    <div className="relative rounded-2xl overflow-hidden" style={{ border: '1px solid var(--line)' }}>
      <video ref={videoRef} autoPlay playsInline className="w-full rounded-2xl" style={{ maxHeight: 240 }} />
      <canvas ref={canvasRef} className="hidden" />
      <div className="absolute bottom-3 left-0 right-0 flex justify-center gap-3">
        <button type="button" onClick={stopCam}
          className="px-4 py-2 rounded-xl font-black text-xs" style={{ background: 'rgba(0,0,0,0.6)', color: '#fff' }}>
          မလုပ်တော့
        </button>
        <button type="button" onClick={capture}
          className="px-5 py-2 rounded-xl font-black text-xs flex items-center gap-2"
          style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
          <Camera size={14} /> ရိုက်မည်
        </button>
      </div>
    </div>
  );

  if (value) return (
    <div className="relative rounded-2xl overflow-hidden group" style={{ border: '1px solid var(--line)' }}>
      <img src={value} alt="voucher" className="w-full object-cover" style={{ maxHeight: 180 }} />
      <div className="absolute inset-0 bg-black/0 group-hover:bg-black/40 transition-colors flex items-center justify-center gap-3 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
        <button type="button" onClick={() => onChange(undefined)}
          className="p-2 rounded-xl bg-red-500 text-white"><Trash2 size={14} /></button>
      </div>
    </div>
  );

  return (
    <div className="flex gap-2">
      <button type="button" onClick={openCamera}
        className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl font-black text-xs border transition-colors"
        style={{ borderColor: 'var(--line)', color: 'var(--ink2)' }}
        onMouseEnter={e => e.currentTarget.style.borderColor = 'var(--gold)'}
        onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--line)'}>
        <Camera size={15} /> ကင်မရာ
      </button>
      <button type="button" onClick={() => fileRef.current?.click()}
        className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl font-black text-xs border transition-colors"
        style={{ borderColor: 'var(--line)', color: 'var(--ink2)' }}
        onMouseEnter={e => e.currentTarget.style.borderColor = 'var(--gold)'}
        onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--line)'}>
        <ImagePlus size={15} /> ဓါတ်ပုံရွေး
      </button>
      <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handleFile} />
    </div>
  );
}

// ── Photo Preview Modal ──────────────────────────────────────
function PhotoModal({ src, onClose }: { src: string; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/80" onClick={onClose} />
      <div className="relative max-w-2xl w-full">
        <img src={src} alt="voucher photo" className="w-full rounded-2xl shadow-2xl" />
        <button onClick={onClose}
          className="absolute top-3 right-3 p-2 rounded-full bg-black/50 text-white hover:bg-black/70">
          <X size={18} />
        </button>
      </div>
    </div>
  );
}

// ── Main Page ────────────────────────────────────────────────
export default function VouchersPage() {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [voucherItems, setVoucherItems] = useState<VoucherItem[]>([]);
  const [search, setSearch] = useState('');
  const [supplier, setSupplier] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierAddress, setSupplierAddress] = useState('');
  const [supplierNote, setSupplierNote] = useState('');
  const [voucherNo, setVoucherNo] = useState('');
  const [photoBase64, setPhotoBase64] = useState<string | undefined>();
  const [showSupplierList, setShowSupplierList] = useState(false);
  const [previewPhoto, setPreviewPhoto] = useState<string | null>(null);
  const [expandedVoucherId, setExpandedVoucherId] = useState<string | null>(null);

  // v3.1: manual voucher lines (empty-catalog entry). Draft numbers
  // stay strings so an empty field stays empty until save time.
  const manualKeyRef = useRef(0);
  const MANUAL_DRAFT_EMPTY: Omit<ManualVoucherLine, 'key'> = { name: '', quantity: '1', purchasePrice: '', unit: 'ခု', category: '', salePrice: '' };
  const [manualDraft, setManualDraft] = useState<Omit<ManualVoucherLine, 'key'>>(MANUAL_DRAFT_EMPTY);
  const [manualLines, setManualLines] = useState<ManualVoucherLine[]>([]);
  // F86/DQ-3: manual-line validation errors show inline in the
  // modal, near the fields — never via alert().
  const [manualError, setManualError] = useState<string | null>(null);
  const [voucherDate, setVoucherDate] = useState(() => format(new Date(), 'yyyy-MM-dd'));

  const vouchers = useLiveQuery(() => db.vouchers.orderBy('createdAt').reverse().toArray());
  const allProducts = useLiveQuery(() => db.products.toArray());
  const settings = useLiveQuery(() => db.settings.toCollection().first());
  const modules = settings?.modules ?? DEFAULT_MODULES;
  const [levelSel, setLevelSel] = useState<Record<string, number>>({});

  const supplierRows = useLiveQuery(() => db.suppliers.toArray());
  const knownSuppliers = React.useMemo(() => {
    const seen = new Map<string, { name: string; phone?: string }>();
    (vouchers || []).forEach(v => {
      if (v.supplier && !seen.has(v.supplier)) {
        seen.set(v.supplier, { name: v.supplier, phone: v.supplierPhone });
      }
    });
    // F81: the Suppliers table fills in names the vouchers never
    // used; voucher names keep priority.
    (supplierRows || []).forEach(s => {
      if (s.name && !seen.has(s.name)) {
        seen.set(s.name, { name: s.name, phone: s.phone });
      }
    });
    return Array.from(seen.values());
  }, [vouchers, supplierRows]);

  const filteredProducts = React.useMemo(() => {
    const products = allProducts || [];
    if (!search) return products;
    const s = search.toLowerCase();
    return products.filter(p => p.name.toLowerCase().includes(s) || (p.barcode || '').includes(s));
  }, [allProducts, search]);

  // v3.1: manual-line quantity in base units, mirroring the catalog
  // row conversion (roundQty while Units is on, whole numbers while
  // off). Non-numeric input is 0, so an empty field never becomes NaN.
  const manualQty = (value: string): number => {
    const n = parseFloat(value);
    if (!Number.isFinite(n)) return 0;
    return modules.units ? roundQty(n) : Math.trunc(n);
  };

  // v3.1: the badge for one name. SAME rule as save-time resolution
  // (findProductByTrimmedName); null while the catalog has not
  // loaded or the name is empty, so no badge is ever guessed.
  const manualBadgeFor = (name: string) => {
    if (!allProducts || name.trim() === '') return null;
    const hit = findProductByTrimmedName(name, allProducts);
    // F77: the JOIN rule is unchanged (exact trimmed match), but a
    // case-insensitive near-match gets its own amber badge so a
    // near-duplicate is never created unknowingly.
    const near = !hit ? allProducts.find(p => p.name.trim().toLowerCase() === name.trim().toLowerCase()) : undefined;
    if (near) {
      return (
        <span className="text-[9px] font-black px-2 py-0.5 rounded-full bg-amber-50 text-amber-600">
          {'အမည်တူနီးပါး ရှိသည်: ' + near.name}
        </span>
      );
    }
    return (
      <span className={'text-[9px] font-black px-2 py-0.5 rounded-full ' + (hit ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-700')}>
        {hit ? 'ရှိပြီး' : 'အသစ်'}
      </span>
    );
  };

  const addManualLine = () => {
    const name = manualDraft.name.trim();
    const fail = (msg: string) => { setManualError(msg); return; };
    if (!name) { fail('ပစ္စည်းအမည် ဖြည့်ပါ။'); return; }
    if (manualLines.some(l => l.name.trim() === name)) { fail('တူညီသောအမည် ရှိနေသည်: ' + name); return; }
    if (findProductByTrimmedName(name, allProducts)) { fail('"' + name + '" သည် အပေါ်က စာရင်းတွင် ရှိနေသည် — ထိုလိုင်းတွင် အရေအတွက် ပြင်ပါ။'); return; }
    if (!modules.units && Number.isFinite(parseFloat(manualDraft.quantity)) && !Number.isInteger(parseFloat(manualDraft.quantity))) { alert('ယူနစ်အဆင့် ပိတ်ထားသောကြောင့် ဒသမ အရေအတွက် သုံး၍မရပါ — ဆက်တင် တွင် Units ဖွင့်ပါ (သို့မဟုတ် ကိန်းပြည့် ရိုက်ပါ)။'); return; }
    if (!(manualQty(manualDraft.quantity) > 0)) { fail('အရေအတွက် 0 ထက်ကြီးရမည်။'); return; }
    const pp = parseFloat(manualDraft.purchasePrice);
    if (manualDraft.purchasePrice.trim() === '' || !Number.isFinite(pp) || pp < 0) { fail('ဝယ်ဈေး ဖြည့်ပါ (0 သို့မဟုတ် ထက်ကြီးရမည်)။'); return; }
    const existing = findProductByTrimmedName(name, allProducts);
    if (!existing) {
      const sale = parseFloat(manualDraft.salePrice);
      if (manualDraft.salePrice.trim() === '' || !Number.isFinite(sale) || sale <= 0) { fail('အသစ်ပစ္စည်းအတွက် ရောင်းဈေး (0 ထက်ကြီး) ဖြည့်ပါ — နောက်မှ ပစ္စည်းစာရင်းတွင် ပြင်နိုင်သည်။'); return; }
      if (manualDraft.category.trim() === '') { fail('အမျိုးအစား ဖြည့်ပါ'); return; }
    }
    setManualError(null);
    manualKeyRef.current += 1;
    setManualLines(prev => [...prev, { key: 'manual-' + manualKeyRef.current, name, quantity: manualDraft.quantity.trim(), purchasePrice: manualDraft.purchasePrice.trim(), unit: manualDraft.unit.trim(), category: manualDraft.category.trim(), salePrice: manualDraft.salePrice.trim() }]);
    setManualDraft(MANUAL_DRAFT_EMPTY);
  };

  const updateManualLine = (key: string, field: 'quantity' | 'purchasePrice' | 'unit' | 'category' | 'salePrice' | 'name', value: string) => {
    setManualLines(prev => prev.map(l => (l.key === key ? { ...l, [field]: value } : l)));
  };

  const removeManualLine = (key: string) => {
    setManualLines(prev => prev.filter(l => l.key !== key));
  };

  // v3.1: resolve every manual line BEFORE the voucher write, with
  // the SAME trimmed-name rule the badges use. Returns null (after
  // an alert) when a line is invalid, before ANY write. Pass 1
  // classifies + validates sale prices without writing; pass 2
  // creates missing products one by one against a growing fresh
  // snapshot, so two lines with the same new name create ONE
  // product. A created product starts at stock 0 and gains its
  // stock from the EXISTING voucher save loop (same stock-add
  // path, same recordStockDelta); cost is the purchase price,
  // price is the visible sale price, SKU follows the inventory
  // auto-sequence (SKU-NNNN, max + 1). Existing products are
  // joined untouched: no price/unit/category change.
  const resolveManualLines = async (): Promise<{ items: VoucherItem[]; createdIds: number[] } | null> => {
    const fail = (msg: string) => { setManualError(msg); return null; };
    for (const line of manualLines) {
      if (line.name.trim() === '') return fail('ကိုယ်တိုင်ထည့်သွင်းမှုတွင် ပစ္စည်းအမည် ဖြည့်ပါ။');
      if (!modules.units && Number.isFinite(parseFloat(line.quantity)) && !Number.isInteger(parseFloat(line.quantity))) { alert('ယူနစ်အဆင့် ပိတ်ထားသောကြောင့် ဒသမ အရေအတွက် သုံး၍မရပါ — ဆက်တင် တွင် Units ဖွင့်ပါ (သို့မဟုတ် ကိန်းပြည့် ရိုက်ပါ)။'); return null; }
      if (!(manualQty(line.quantity) > 0)) return fail('အရေအတွက် 0 ထက်ကြီးရမည်: ' + line.name.trim());
      const pp = parseFloat(line.purchasePrice);
      if (line.purchasePrice.trim() === '' || !Number.isFinite(pp) || pp < 0) return fail('ဝယ်ဈေး ဖြည့်ပါ (0 သို့မဟုတ် ထက်ကြီးရမည်): ' + line.name.trim());
    }
    const seenNames = new Set<string>();
    for (const line of manualLines) {
      const key = line.name.trim();
      if (seenNames.has(key)) return fail('တူညီသောအမည် ရှိနေသည်: ' + key);
      seenNames.add(key);
    }
    const snapshot: Product[] = await db.products.toArray();
    for (const line of manualLines) {
      if (!findProductByTrimmedName(line.name.trim(), snapshot)) {
        const sale = parseFloat(line.salePrice);
        if (line.salePrice.trim() === '' || !Number.isFinite(sale) || sale <= 0) return fail('အသစ်ပစ္စည်းအတွက် ရောင်းဈေး (0 ထက်ကြီး) ဖြည့်ပါ — နောက်မှ ပစ္စည်းစာရင်းတွင် ပြင်နိုင်သည်။ (' + line.name.trim() + ')');
        if (line.category.trim() === '') return fail('အမျိုးအစား ဖြည့်ပါ: ' + line.name.trim());
      }
    }
    const now = getNow();
    const resolved: VoucherItem[] = [...voucherItems];
    const createdIds: number[] = [];
    for (const line of manualLines) {
      const name = line.name.trim();
      const qty = manualQty(line.quantity);
      const purchasePrice = parseFloat(line.purchasePrice) || 0;
      const existing = findProductByTrimmedName(name, snapshot);
      if (existing) {
        resolved.push({ productId: existing.id!, name: existing.name, quantity: qty, purchasePrice, unit: existing.unit });
        continue;
      }
      const salePrice = parseFloat(line.salePrice) || 0;
      const created: Omit<Product, 'id'> = {
        name, barcode: '', price: salePrice, cost: purchasePrice, lastPurchasePrice: purchasePrice,
        stock: 0, unit: line.unit.trim() || 'ခု', category: line.category.trim(),
        sku: await nextFreeSku(),
        isService: false, allowDecimal: false, updatedAt: now,
      };
      const createdId = await db.products.add(created);
      createdIds.push(Number(createdId));
      const createdRow = await db.products.get(createdId);
      if (!createdRow) { alert('ပစ္စည်းအသစ် ဖန်တီး၍မရပါ — ထပ်ကြိုးစားပါ'); return null; }
      snapshot.push(createdRow);
      resolved.push({ productId: createdRow.id!, name, quantity: qty, purchasePrice, unit: created.unit });
    }
    setManualError(null);
    return { items: resolved, createdIds };
  };

  const addItemToVoucher = (product: Product) => {
    setVoucherItems(prev => {
      if (prev.find(i => i.productId === product.id)) return prev;
      return [...prev, { productId: product.id!, name: product.name, quantity: 1, purchasePrice: product.cost, unit: product.unit }];
    });
  };

  const updateItem = (productId: string, field: keyof VoucherItem, value: unknown) => {
    setVoucherItems(prev => prev.map(i => i.productId === productId ? { ...i, [field]: value } : i));
  };

  const removeItem = (productId: string) => {
    setVoucherItems(prev => prev.filter(i => i.productId !== productId));
  };

  // v3.1: the save-bar total covers catalog lines AND manual lines,
  // with the same sum of purchasePrice x quantity math on both sides.
  const manualTotalCost = manualLines.reduce((s, l) => s + (parseFloat(l.purchasePrice) || 0) * manualQty(l.quantity), 0);
  const totalCost = voucherItems.reduce((s, i) => s + i.purchasePrice * i.quantity, 0) + manualTotalCost;

  const handleDeleteVoucher = async (voucher: NonNullable<typeof vouchers>[number]) => {
    if (!confirm(`ဘောင်ချာ "${voucher.voucherNo}" ကို ဖျက်မည်လား?\nStock ကို ပြန်နုတ်မည်။ ရောင်းပြီးသား ရှိလျှင် လက်ကျန်ကို 0 အထိသာ ပြန်နုတ်နိုင်မည်။`)) return;
    for (const item of voucher.items) {
      const p = await db.products.get(item.productId);
      if (p) { await db.products.update(item.productId, { stock: Math.max(0, roundQty(p.stock - item.quantity)) }); try { const m = await import('@/lib/sync'); await m.recordStockDelta(item.productId, -item.quantity, p.stock); } catch { /* absolute-value outbox entry already queued */ } }
    }
    await db.vouchers.delete(voucher.id!);
  };

  const openModal = () => {
    setVoucherNo(`VR-${format(new Date(), 'yyyyMMddHHmmss')}`);
    setIsModalOpen(true);
  };

  const closeModal = (force = false) => {
    // F83: closing with unsaved content asks first (backdrop and X
    // both go through here); a successful save passes force.
    if (!force) {
      const dirty = voucherItems.length > 0 || manualLines.length > 0 || supplier.trim() !== '' || supplierPhone.trim() !== '' || supplierAddress.trim() !== '' || supplierNote.trim() !== '' || !!photoBase64;
      if (dirty && !confirm('မသိမ်းရသေးသော ဘောက်ချာကို စွန့်လွှတ်မည်လား?')) return;
    }
    setManualError(null);
    setIsModalOpen(false);
    setVoucherItems([]);
    setManualLines([]);
    setManualDraft(MANUAL_DRAFT_EMPTY);
    setSupplier(''); setSupplierPhone(''); setSupplierAddress(''); setSupplierNote('');
    setPhotoBase64(undefined);
  };

  const handleSubmit = async () => {
    if (voucherItems.length === 0 && manualLines.length === 0) return;
    const resolved = await resolveManualLines();
    if (resolved === null) return;
    const resolvedItems = resolved.items;
    const resolvedTotalCost = resolvedItems.reduce((s, i) => s + i.purchasePrice * i.quantity, 0);
    const now = getNow();
    // F84: a duplicate voucher number BLOCKS the save; a date is
    // chosen (today by default) and createdAt uses that date +
    // the current time of day.
    const finalVoucherNo = voucherNo.trim();
    if (finalVoucherNo) {
      const usedNos = new Set((await db.vouchers.toArray()).map(v => v.voucherNo));
      if (usedNos.has(finalVoucherNo)) { alert('ဤဘောက်ချာနံပါတ် သုံးထားပြီးဖြစ်သည်။'); return; }
    }
    const createdAt = (() => {
      if (!voucherDate) return now;
      const dt = new Date(now);
      const parts = voucherDate.split('-').map(Number);
      if (parts.length === 3 && parts.every(Number.isFinite)) dt.setFullYear(parts[0], parts[1] - 1, parts[2]);
      return dt.getTime();
    })();
    // F78: products created by resolution are rolled back (deleted)
    // if the voucher add or the stock loop throws — no orphan
    // products are left behind by a failed save.
    try {
      const voucherId = await db.vouchers.add({
        voucherNo: finalVoucherNo || `VR-${now.toString().slice(-6)}`,
        items: resolvedItems, totalCost: resolvedTotalCost,
        supplier, supplierPhone, supplierAddress, supplierNote,
        photoBase64,
        photoPending: !!photoBase64,
        createdAt, synced: 0,
      } as Parameters<typeof db.vouchers.add>[0]);
      for (const item of resolvedItems) {
        const p = await db.products.get(item.productId);
        if (p) {
          await db.products.update(item.productId, {
            stock: roundQty(p.stock + item.quantity),
            cost: item.purchasePrice,
            lastPurchasePrice: item.purchasePrice,
            updatedAt: now,
          });
          try { const m = await import('@/lib/sync'); await m.recordStockDelta(item.productId, item.quantity, p.stock); } catch { /* absolute-value outbox entry already queued */ }
        }
      }
      if (photoBase64) {
        try { const m = await import('@/lib/cloudinary'); const row = await db.vouchers.get(voucherId); if (row?.uid) await m.schedulePhotoUpload('vouchers', row.uid, photoBase64); } catch { /* pending marker stays; the migration job retries */ }
      }
    } catch {
      for (const id of resolved.createdIds) { try { await db.products.delete(id); } catch { /* best effort rollback */ } }
      alert('သိမ်းဆည်း၍မရပါ — အသစ်ပစ္စည်းများကို ပြန်ဖျက်ပြီးပါပြီ။ ထပ်ကြိုးစားပါ။');
      return;
    }
    closeModal(true);
    alert('ဘောက်ချာ သိမ်းဆည်းပြီးပါပြီ။');
  };

  const acList = knownSuppliers.filter(s =>
    supplier ? s.name.toLowerCase().includes(supplier.toLowerCase()) : true
  );

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex justify-between items-end">
        <div>
          <h1 className="font-display italic text-4xl mb-2" style={{ color: 'var(--ink)' }}>Vouchers</h1>
          <p className="text-sm font-bold uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.7 }}>
            ပစ္စည်းအဝင်များနှင့် ဝယ်ယူမှုကုန်ကျစရိတ်များ မှတ်တမ်းတင်ရန်
          </p>
        </div>
        <button onClick={openModal}
          className="flex items-center gap-2 px-6 py-3 rounded-2xl text-sm font-black uppercase tracking-widest transition-all active:scale-95 shadow-lg"
          style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}>
          <Plus size={16} /> ဘောက်ချာအသစ်
        </button>
      </div>

      {/* Voucher List */}
      <div className="rounded-3xl border overflow-hidden shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="hidden sm:grid grid-cols-[1fr_1fr_80px_130px_160px] gap-4 p-5 border-b"
          style={{ borderColor: 'var(--line)', background: 'var(--card2)' }}>
          <div className="col-header">ဘောက်ချာနံပါတ်</div>
          <div className="col-header">ပေးသွင်းသူ</div>
          <div className="col-header">ပစ္စည်း</div>
          <div className="col-header">ရက်စွဲ</div>
          <div className="col-header text-right">ကုန်ကျငွေ</div>
        </div>
        <div>
          {vouchers?.map(voucher => (
            <React.Fragment key={voucher.id}>
            <div key={voucher.id}
              className="grid grid-cols-[1fr_90px] sm:grid-cols-[1fr_1fr_80px_130px_160px] gap-4 p-5 items-center border-b group"
              style={{ borderColor: 'var(--line)' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'var(--card2)')}
              onMouseLeave={e => (e.currentTarget.style.background = '')}>
              <div className="font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>
                <button type="button" onClick={() => setExpandedVoucherId(expandedVoucherId === voucher.id ? null : (voucher.id ?? null))} className="cursor-pointer" aria-expanded={expandedVoucherId === voucher.id} title="အသေးစိတ်ကြည့်မည်">{voucher.voucherNo} {expandedVoucherId === voucher.id ? '▴' : '▾'}</button>
                <div className="sm:hidden text-[10px] font-bold opacity-50">{voucher.supplier || 'မရှိပါ'}</div>
                <div className="sm:hidden text-[10px] font-bold opacity-50">{format(voucher.createdAt, 'MMM d, yyyy')}</div>
              </div>
              <div className="hidden sm:block">
                <div className="text-sm font-bold" style={{ color: 'var(--ink)' }}>
                  {voucher.supplier || <span style={{ opacity: 0.3 }}>မရှိပါ</span>}
                </div>
                {voucher.supplierPhone && (
                  <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{voucher.supplierPhone}</div>
                )}
              </div>
              <div className="text-sm font-bold hidden sm:block" style={{ color: 'var(--ink2)' }}>{voucher.items.length} မျိုး</div>
              <div className="text-xs font-bold uppercase hidden sm:block" style={{ color: 'var(--ink-light)' }}>
                {format(voucher.createdAt, 'MMM d, yyyy')}
              </div>
              <div className="flex items-center justify-end gap-2">
                {/* Photo preview button */}
                {(voucher.photoUrl || (voucher as InventoryVoucher).photoBase64) && (
                  <button
                    onClick={() => setPreviewPhoto(voucher.photoUrl || (voucher as InventoryVoucher).photoBase64!)}
                    className="p-1.5 rounded-lg opacity-60 hover:opacity-100 transition-all"
                    style={{ color: 'var(--gold)' }} title="ဓါတ်ပုံကြည့်မည်">
                    <Eye size={14} />
                  </button>
                )}
                <div className="data-value font-black text-sm" style={{ color: 'var(--gold)' }}>
                  {voucher.totalCost.toLocaleString()} Ks
                </div>
                {/* Delete — group hover */}
                <button
                  onClick={() => handleDeleteVoucher(voucher)}
                  className="p-1.5 rounded-lg opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-all text-red-400 hover:bg-red-50"
                  title="ဖျက်မည်">
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
            {expandedVoucherId === voucher.id && (
              <div className="px-5 py-4 border-b space-y-1" style={{ borderColor: 'var(--line)', background: 'var(--card2)' }}>
                {voucher.items.map(it => (
                  <div key={it.productId} className="text-xs font-bold" style={{ color: 'var(--ink)' }}>{it.name} × {it.quantity} {it.unit} — {it.purchasePrice.toLocaleString()} Ks</div>
                ))}
                {voucher.supplierAddress && (<div className="text-xs font-bold" style={{ color: 'var(--ink2)' }}>လိပ်စာ: {voucher.supplierAddress}</div>)}
                {voucher.supplierNote && (<div className="text-xs font-bold" style={{ color: 'var(--ink2)' }}>မှတ်ချက်: {voucher.supplierNote}</div>)}
              </div>
            )}
            </React.Fragment>
          ))}
          {(vouchers?.length ?? 0) === 0 && (
            <div className="py-20 text-center font-display italic text-2xl" style={{ opacity: 0.2 }}>
              ဘောက်ချာမှတ်တမ်း မရှိသေးပါ
            </div>
          )}
        </div>
      </div>

      {/* Photo Preview Modal */}
      {previewPhoto && <PhotoModal src={previewPhoto} onClose={() => setPreviewPhoto(null)} />}

      {/* Create Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => closeModal()} />
          <div className="relative w-full max-w-5xl h-[95dvh] sm:h-[90vh] rounded-3xl flex flex-col overflow-hidden shadow-2xl border"
            style={{ background: 'var(--bg)', borderColor: 'var(--line)' }}>

            {/* Modal Header */}
            <div className="p-6 border-b flex justify-between items-center shrink-0"
              style={{ borderColor: 'var(--line)', background: 'var(--card)' }}>
              <h2 className="font-display italic text-2xl" style={{ color: 'var(--ink)' }}>
                ပစ္စည်းအဝင် ဘောက်ချာအသစ်
              </h2>
              <button onClick={() => closeModal()} className="p-2 rounded-full hover:opacity-70" style={{ color: 'var(--ink)' }}>
                <X size={22} />
              </button>
            </div>

            <div className="flex-1 flex flex-col sm:flex-row overflow-hidden">
              {/* Left — product search */}
              <div className="sm:w-64 border-b sm:border-b-0 sm:border-r flex flex-col p-4 gap-3 shrink-0 max-h-[38dvh] sm:max-h-none overflow-y-auto"
                style={{ borderColor: 'var(--line)', background: 'var(--card)' }}>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2" size={14} style={{ color: 'var(--ink-light)' }} />
                  <input type="text" placeholder="ရှာဖွေရန်..." value={search} onChange={e => setSearch(e.target.value)}
                    className="w-full rounded-xl py-2.5 pl-9 pr-3 text-sm focus:outline-none"
                    style={{ background: 'var(--card2)', color: 'var(--ink)' }} />
                </div>
                <div className="flex-1 overflow-y-auto space-y-1">
                  {(allProducts || []).length === 0 && (
                    <div className="p-3 rounded-xl text-xs font-bold" style={{ background: 'var(--card2)', color: 'var(--ink2)' }}>
                      ပစ္စည်း မရှိသေးပါ — ကိုယ်တိုင်ထည့်သွင်းမှုဖြင့် အသစ်ထည့်ပါ။
                    </div>
                  )}
                  {filteredProducts.map(product => (
                    <button key={product.id} onClick={() => addItemToVoucher(product)}
                      className="w-full text-left p-3 rounded-xl border transition-colors flex items-center justify-between group"
                      style={{ borderColor: 'var(--line)' }}
                      onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--gold-border)')}
                      onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--line)')}>
                      <div>
                        <div className="font-bold text-sm" style={{ color: 'var(--ink)' }}>{product.name}</div>
                        <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{product.barcode}</div>
                      </div>
                      <Plus size={13} className="opacity-0 group-hover:opacity-100 transition-opacity" style={{ color: 'var(--gold)' }} />
                    </button>
                  ))}
                </div>
              </div>

              {/* Right — form */}
              <div className="flex-1 flex flex-col p-5 gap-4 overflow-y-auto">
                {/* Supplier fields */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>ဘောက်ချာနံပါတ်</label>
                    <input value={voucherNo} onChange={e => setVoucherNo(e.target.value)} placeholder="VR-... (ချန်ထားလျှင် အလိုအလျောက် ပေးမည်)"
                      className="w-full rounded-xl p-3 font-mono text-sm focus:outline-none"
                      style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  </div>
                  <div className="relative">
                    <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>ပေးသွင်းသူ (ရွေးချယ်နိုင်)</label>
                    <input value={supplier}
                      onChange={e => { setSupplier(e.target.value); setShowSupplierList(true); }}
                      onFocus={() => setShowSupplierList(true)}
                      onBlur={() => setTimeout(() => setShowSupplierList(false), 150)}
                      placeholder="ပေးသွင်းသူ..."
                      className="w-full rounded-xl p-3 text-sm focus:outline-none"
                      style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                    {showSupplierList && acList.length > 0 && (
                      <div className="absolute top-full left-0 right-0 z-20 mt-1 rounded-xl shadow-xl border overflow-hidden"
                        style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
                        {acList.slice(0, 5).map(s => (
                          <button key={s.name} type="button"
                            onMouseDown={() => { setSupplier(s.name); setSupplierPhone(s.phone || ''); setShowSupplierList(false); }}
                            className="w-full text-left px-4 py-2.5 border-b last:border-0 hover:opacity-80"
                            style={{ borderColor: 'var(--line)' }}>
                            <div className="font-bold text-sm" style={{ color: 'var(--ink)' }}>{s.name}</div>
                            {s.phone && <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{s.phone}</div>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>ဖုန်းနံပါတ် (ရွေးချယ်နိုင်)</label>
                    <input type="tel" value={supplierPhone} onChange={e => setSupplierPhone(e.target.value)} placeholder="09..."
                      className="w-full rounded-xl p-3 font-mono text-sm focus:outline-none"
                      style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  </div>
                  <div>
                    <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>ရက်စွဲ</label>
                    <input type="date" value={voucherDate} onChange={e => setVoucherDate(e.target.value)}
                      className="w-full rounded-xl p-3 text-sm focus:outline-none"
                      style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  </div>
                  <div>
                    <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>လိပ်စာ (ရွေးချယ်နိုင်)</label>
                    <input value={supplierAddress} onChange={e => setSupplierAddress(e.target.value)} placeholder="ဆိုင်လိပ်စာ..."
                      className="w-full rounded-xl p-3 text-sm focus:outline-none"
                      style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  </div>
                </div>

                <div>
                  <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>ဘောက်ချာ မှတ်ချက် (ရွေးချယ်နိုင်)</label>
                  <input value={supplierNote} onChange={e => setSupplierNote(e.target.value)} placeholder="မှတ်ချက်..."
                    className="w-full rounded-xl p-3 text-sm focus:outline-none"
                    style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                </div>

                {/* Photo capture */}
                <div className="order-5 sm:order-3">
                  <label className="text-[9px] uppercase font-black tracking-widest mb-2 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>
                    ဘောက်ချာဓါတ်ပုံ (ရွေးချယ်နိုင်)
                  </label>
                  <PhotoCapture value={photoBase64} onChange={setPhotoBase64} />
                </div>

                {/* v3.1: manual entry — the only entry path when the catalog is empty. */}
                <div className="order-3 sm:order-4 rounded-2xl border p-4 space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
                  <div>
                    <div className="text-sm font-black" style={{ color: 'var(--ink)' }}>ကိုယ်တိုင်ထည့်သွင်းမှု</div>
                    <div className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>
                      ပစ္စည်း မရှိလျှင် ဤနေရာတွင် ထည့်ပါ။ အမည်တူပစ္စည်း ရှိလျှင် ရှိပြီးပစ္စည်းနှင့် ပေါင်းမည်။ အသစ်ပစ္စည်းအတွက်သာ ရောင်းဈေး သုံးမည်။
                      <br />အသစ်ပစ္စည်းအတွက်သာ ရောင်းဈေး/ယူနစ်/အမျိုးအစား သုံးမည် — ရှိပြီးပစ္စည်းမှာ အမည်နှင့် အရေအတွက်သာ ပေါင်းမည်။
                    </div>
                    {manualError && (
                      <div className="text-[11px] font-bold text-red-500 rounded-lg px-3 py-2" style={{ background: 'rgba(239,68,68,0.08)' }}>{manualError}</div>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2">
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[9px] uppercase font-black tracking-widest" style={{ color: 'var(--gold)', opacity: 0.7 }}>ပစ္စည်းအမည်</label>
                        {manualBadgeFor(manualDraft.name)}
                      </div>
                      <input value={manualDraft.name} onChange={e => setManualDraft(prev => ({ ...prev, name: e.target.value }))}
                        placeholder="ပစ္စည်းအမည်..."
                        className="w-full rounded-xl p-3 text-sm focus:outline-none"
                        style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                    </div>
                    <div>
                      <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>အရေအတွက်</label>
                      <input type="number" step={modules.units ? '0.001' : '1'} value={manualDraft.quantity} onChange={e => setManualDraft(prev => ({ ...prev, quantity: e.target.value }))}
                        className="w-full rounded-xl p-3 font-mono text-sm focus:outline-none"
                        style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                    </div>
                    <div>
                      <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>ဝယ်ဈေး</label>
                      <input type="number" value={manualDraft.purchasePrice} onChange={e => setManualDraft(prev => ({ ...prev, purchasePrice: e.target.value }))}
                        placeholder="0"
                        className="w-full rounded-xl p-3 font-mono text-sm focus:outline-none"
                        style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                    </div>
                    <div>
                      <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>ယူနစ်</label>
                      <input value={manualDraft.unit} onChange={e => setManualDraft(prev => ({ ...prev, unit: e.target.value }))} list="vou-unit-list"
                        placeholder="ခု"
                        className="w-full rounded-xl p-3 text-sm focus:outline-none"
                        style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                    </div>
                    <div>
                      <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>အမျိုးအစား</label>
                      <input value={manualDraft.category} onChange={e => setManualDraft(prev => ({ ...prev, category: e.target.value }))} list="vou-category-list"
                        className="w-full rounded-xl p-3 text-sm focus:outline-none"
                        style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                    </div>
                    <div className="col-span-2">
                      <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>ရောင်းဈေး (အသစ်အတွက်သာ)</label>
                      <input type="number" value={manualDraft.salePrice} disabled={!!findProductByTrimmedName(manualDraft.name, allProducts)} onChange={e => setManualDraft(prev => ({ ...prev, salePrice: e.target.value }))}
                        placeholder={findProductByTrimmedName(manualDraft.name, allProducts) ? '' : 'ရောင်းဈေး ဖြည့်ပါ'}
                        className="w-full rounded-xl p-3 font-mono text-sm focus:outline-none disabled:opacity-40"
                        style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                    </div>
                    <datalist id="vou-unit-list">{(allProducts || []).map(p => p.unit.trim()).filter((v, i, a) => v && a.indexOf(v) === i).sort().map(v => (<option key={v} value={v} />))}</datalist>
                    <datalist id="vou-category-list">{(allProducts || []).map(p => p.category.trim()).filter((v, i, a) => v && a.indexOf(v) === i).sort().map(v => (<option key={v} value={v} />))}</datalist>
                    <button type="button" onClick={addManualLine} disabled={manualDraft.name.trim() === ''}
                      className="col-span-2 py-3 rounded-xl font-black uppercase tracking-widest text-xs disabled:opacity-30"
                      style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                      လိုင်းထည့်မည်
                    </button>
                  </div>
                  {manualLines.map(line => {
                    const lineExisting = !!findProductByTrimmedName(line.name, allProducts);
                    return (
                      <div key={line.key} className="rounded-xl border p-3 space-y-2" style={{ borderColor: 'var(--line)', background: 'var(--card2)' }}>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <input value={line.name} onChange={e => updateManualLine(line.key, 'name', e.target.value)}
                              className="flex-1 min-w-0 rounded-lg p-2 font-bold text-sm focus:outline-none"
                              style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                            {manualBadgeFor(line.name)}
                          </div>
                          <button type="button" onClick={() => removeManualLine(line.key)}
                            className="p-1.5 rounded-lg text-red-400 hover:bg-red-50 shrink-0">
                            <Trash2 size={13} />
                          </button>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          <div>
                            <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>အရေအတွက်</label>
                            <input type="number" step={modules.units ? '0.001' : '1'} value={line.quantity} onChange={e => updateManualLine(line.key, 'quantity', e.target.value)}
                              className="w-full rounded-lg p-2 font-mono text-sm focus:outline-none"
                              style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                          </div>
                          <div>
                            <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>ဝယ်ဈေး</label>
                            <input type="number" value={line.purchasePrice} onChange={e => updateManualLine(line.key, 'purchasePrice', e.target.value)}
                              className="w-full rounded-lg p-2 font-mono text-sm focus:outline-none"
                              style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                          </div>
                          <div>
                            <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>ရောင်းဈေး</label>
                            <input type="number" value={line.salePrice} disabled={lineExisting} onChange={e => updateManualLine(line.key, 'salePrice', e.target.value)}
                              className="w-full rounded-lg p-2 font-mono text-sm focus:outline-none disabled:opacity-40"
                              style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                          </div>
                          <div>
                            <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>ယူနစ်</label>
                            <input value={line.unit} disabled={lineExisting} onChange={e => updateManualLine(line.key, 'unit', e.target.value)} list="vou-unit-list"
                              className="w-full rounded-lg p-2 text-sm focus:outline-none disabled:opacity-40"
                              style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                          </div>
                          <div>
                            <label className="text-[9px] uppercase font-black tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.7 }}>အမျိုးအစား</label>
                            <input value={line.category} disabled={lineExisting} onChange={e => updateManualLine(line.key, 'category', e.target.value)} list="vou-category-list"
                              className="w-full rounded-lg p-2 text-sm focus:outline-none disabled:opacity-40"
                              style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Items table */}
                <div className="order-4 sm:order-5 rounded-2xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
                  <div className="overflow-x-auto"><div className="min-w-[560px]">
                  <div className="grid grid-cols-[1fr_80px_70px_110px_90px_40px] gap-3 px-4 py-3 border-b"
                    style={{ borderColor: 'var(--line)', background: 'var(--card2)' }}>
                    <div className="col-header">ပစ္စည်း</div>
                    <div className="col-header">အရေ</div>
                    <div className="col-header">ယူနစ်</div>
                    <div className="col-header">{(() => {
                      const lv = voucherItems.map(item => {
                        const prod = (allProducts || []).find(p => p.id === item.productId);
                        const levels = modules.units ? (prod?.unitLevels ?? []) : [];
                        const selFactor = levelSel[item.productId] ?? 1;
                        const factor = levels.some(l => l.factor === selFactor) ? selFactor : 1;
                        return factor > 1 ? prod?.unit : undefined;
                      }).find(u => u);
                      return lv ? 'ရင်းဈေး (1 ' + lv + ' အတွက်)' : 'ရင်းစျေး';
                    })()}</div>
                    <div className="col-header text-right">စုစုပေါင်း</div>
                    <div />
                  </div>
                  {voucherItems.map(item => {
                    const prod = (allProducts || []).find(p => p.id === item.productId);
                    const levels = modules.units ? (prod?.unitLevels ?? []) : [];
                    const selFactor = levelSel[item.productId] ?? 1;
                    const factor = levels.some(l => l.factor === selFactor) ? selFactor : 1;
                    const enteredQty = factor > 1 ? roundQty(item.quantity / factor) : item.quantity;
                    return (
                    <div key={item.productId}
                      className="grid grid-cols-[1fr_80px_70px_110px_90px_40px] gap-3 px-4 py-3 items-center border-b"
                      style={{ borderColor: 'var(--line)' }}>
                      <div className="font-bold text-sm" style={{ color: 'var(--ink)' }}>{item.name}</div>
                      <input type="number" step={modules.units ? '0.001' : '1'} value={enteredQty}
                        onChange={e => {
                          const entered = modules.units ? roundQty(parseFloat(e.target.value)) || 0 : parseInt(e.target.value) || 0;
                          updateItem(item.productId, 'quantity', roundQty(entered * factor));
                          if (factor > 1) updateItem(item.productId, 'unit', prod?.unitLevels?.find(l => l.factor === factor)?.name ?? item.unit);
                        }}
                        className="w-full rounded-lg p-2 text-sm font-mono font-black focus:outline-none"
                        style={{ background: 'var(--card2)', color: 'var(--ink)' }} />
                      {modules.units && levels.length > 1 ? (
                        <select value={String(factor)} onChange={e => {
                          const f = parseInt(e.target.value, 10) || 1;
                          setLevelSel(prev => ({ ...prev, [item.productId]: f }));
                          const lv = levels.find(l => l.factor === f);
                          updateItem(item.productId, 'unit', lv && f > 1 ? lv.name : prod?.unit ?? item.unit);
                        }}
                          className="w-full rounded-lg p-2 text-xs font-bold focus:outline-none"
                          style={{ background: 'var(--card2)', color: 'var(--ink)' }}>
                          {levels.map(lv => (
                            <option key={lv.factor} value={String(lv.factor)}>{lv.name}</option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-xs font-bold" style={{ color: 'var(--ink-light)' }}>{item.unit}</span>
                      )}
                      <input type="number" value={item.purchasePrice}
                        onChange={e => updateItem(item.productId, 'purchasePrice', parseFloat(e.target.value) || 0)}
                        className="w-full rounded-lg p-2 text-sm font-mono font-black focus:outline-none"
                        style={{ background: 'var(--card2)', color: 'var(--ink)' }} />
                      <div className="text-right font-mono font-black text-sm" style={{ color: 'var(--gold)' }}>
                        {(item.purchasePrice * item.quantity).toLocaleString()}
                      </div>
                      <button onClick={() => removeItem(item.productId)}
                        className="p-1.5 rounded-lg text-red-400 hover:bg-red-50">
                        <Trash2 size={13} />
                      </button>
                      {factor > 1 && prod && (
                        <div className="col-span-6 -mt-1 text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>
                          1 {(levels.find(l => l.factor === factor)?.name ?? item.unit)} = {factor} {prod.unit} × ရင်းဈေး {item.purchasePrice.toLocaleString()} = {(item.purchasePrice * item.quantity).toLocaleString()}
                        </div>
                      )}
                    </div>
                    );
                  })}
                  {voucherItems.length === 0 && (
                    <div className="py-10 text-center font-display italic" style={{ opacity: 0.2 }}>
                      ပစ္စည်းများကို ရွေးချယ်ပါ၊ သို့မဟုတ် ကိုယ်တိုင်ထည့်သွင်းမှုဖြင့် ထည့်ပါ။
                    </div>
                  )}
                  </div></div>
                </div>

                {/* Save bar */}
                <div className="order-6 flex items-center justify-between px-6 py-5 rounded-2xl shrink-0"
                  style={{ background: 'var(--ink)' }}>
                  <div>
                    <div className="text-[9px] uppercase font-black tracking-widest mb-1" style={{ color: 'rgba(197,162,74,0.5)' }}>
                      စုစုပေါင်း ကုန်ကျငွေ
                    </div>
                    <div className="text-3xl font-display italic" style={{ color: 'var(--gold-light)' }}>
                      {totalCost.toLocaleString()} Ks
                    </div>
                    <div className="text-[10px] font-bold" style={{ color: 'rgba(197,162,74,0.7)' }}>{voucherItems.length + manualLines.length} မျိုး</div>
                    <div className="text-[10px] font-bold" style={{ color: 'rgba(197,162,74,0.7)' }}>သိမ်းလျှင် ပစ္စည်း ဝယ်ဈေးကို အသစ်ဖြင့် အစားထိုးမည် (ရောင်းဈေး မပြောင်းပါ)။</div>
                  </div>
                  <button onClick={handleSubmit} disabled={voucherItems.length === 0 && manualLines.length === 0}
                    className="flex items-center gap-2 px-8 py-4 rounded-xl font-black uppercase tracking-widest text-sm transition-all active:scale-95 disabled:opacity-30"
                    style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                    <CheckCircle2 size={18} /> ဘောက်ချာသိမ်းမည်
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
