'use client';

import React, { useState, useMemo } from 'react';
import { db, type Asset, type AssetRepair } from '@/lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '@/hooks/use-auth';
import { format, differenceInDays } from 'date-fns';
import {
  Plus, Search, Edit2, Trash2, X, Wrench, ChevronDown, ChevronUp,
  AlertTriangle, CheckCircle, Camera, Upload
} from 'lucide-react';

// ── Helpers ───────────────────────────────────────────────────
const CATEGORIES: Record<Asset['category'], string> = {
  tool: '🔧 ကိရိယာ', furniture: '🪑 ပရိဘောဂ',
  equipment: '⚙️ စက်ကိရိယာ', vehicle: '🚗 ယာဉ်', other: '📦 အခြား',
};
const CONDITIONS: Record<Asset['condition'], { label: string; color: string }> = {
  good:    { label: 'ကောင်း',    color: 'text-emerald-600 bg-emerald-50' },
  fair:    { label: 'အသင့်အတင့်',  color: 'text-amber-600 bg-amber-50' },
  poor:    { label: 'ညံ့',       color: 'text-red-500 bg-red-50' },
  retired: { label: 'အသုံးမပြုတော့', color: 'text-gray-400 bg-gray-100' },
};

function currentValue(asset: Asset): number {
  if (!asset.depreciationYears || asset.depreciationYears <= 0) return asset.purchasePrice;
  const years = (Date.now() - asset.purchaseDate) / (365.25 * 24 * 3600 * 1000);
  const depreciated = (asset.purchasePrice / asset.depreciationYears) * years;
  return Math.max(0, asset.purchasePrice - depreciated);
}

// ── Photo Capture ─────────────────────────────────────────────
function PhotoCapture({ value, onChange }: { value?: string; onChange: (v?: string) => void }) {
  const ref = React.useRef<HTMLInputElement>(null);
  const camRef = React.useRef<HTMLInputElement>(null);
  const toBase64 = (file: File) => new Promise<string>(res => {
    const r = new FileReader();
    r.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const max = 600;
        let { width, height } = img;
        if (width > max) { height = height * max / width; width = max; }
        canvas.width = width; canvas.height = height;
        canvas.getContext('2d')?.drawImage(img, 0, 0, width, height);
        res(canvas.toDataURL('image/jpeg', 0.75).split(',')[1]);
      };
      img.src = r.result as string;
    };
    r.readAsDataURL(file);
  });
  const handle = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) onChange(await toBase64(f));
  };
  if (value) return (
    <div className="relative w-full h-32 rounded-xl overflow-hidden border" style={{ borderColor: 'var(--line)' }}>
      <img src={value.indexOf('http') === 0 || value.indexOf('data:') === 0 ? value : 'data:image/jpeg;base64,' + value} className="w-full h-full object-cover" />
      <button onClick={() => onChange(undefined)} className="absolute top-2 right-2 p-1 rounded-full bg-red-500 text-white"><X size={12} /></button>
    </div>
  );
  return (
    <div className="flex gap-2">
      <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handle} />
      <input ref={ref} type="file" accept="image/*" className="hidden" onChange={handle} />
      <button type="button" onClick={() => camRef.current?.click()}
        className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl border text-xs font-bold"
        style={{ borderColor: 'var(--line)', color: 'var(--ink-light)' }}>
        <Camera size={14} /> ကင်မရာ
      </button>
      <button type="button" onClick={() => ref.current?.click()}
        className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl border text-xs font-bold"
        style={{ borderColor: 'var(--line)', color: 'var(--ink-light)' }}>
        <Upload size={14} /> ဓာတ်ပုံ
      </button>
    </div>
  );
}

// ── Asset Modal ───────────────────────────────────────────────
function AssetModal({ asset, onClose }: { asset?: Asset; onClose: () => void }) {
  const [name, setName] = useState(asset?.name ?? '');
  const [category, setCategory] = useState<Asset['category']>(asset?.category ?? 'tool');
  const [serial, setSerial] = useState(asset?.serialNo ?? '');
  const [purchaseDate, setPurchaseDate] = useState(
    asset?.purchaseDate ? format(new Date(asset.purchaseDate), 'yyyy-MM-dd') : format(new Date(), 'yyyy-MM-dd')
  );
  const [price, setPrice] = useState(asset?.purchasePrice ? String(asset.purchasePrice) : '');
  const [supplier, setSupplier] = useState(asset?.supplier ?? '');
  const [location, setLocation] = useState(asset?.location ?? '');
  const [condition, setCondition] = useState<Asset['condition']>(asset?.condition ?? 'good');
  const [deprecYears, setDeprecYears] = useState(asset?.depreciationYears ? String(asset.depreciationYears) : '');
  const [warranty, setWarranty] = useState(
    asset?.warrantyExpiry ? format(new Date(asset.warrantyExpiry), 'yyyy-MM-dd') : ''
  );
  const [notes, setNotes] = useState(asset?.notes ?? '');
  const [image, setImage] = useState<string | undefined>(asset?.imageUrl || asset?.imageBase64);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const data: Omit<Asset, 'id'> = {
      name: name.trim(), category, serialNo: serial.trim() || undefined,
      purchaseDate: new Date(purchaseDate).getTime(),
      purchasePrice: parseFloat(price) || 0,
      supplier: supplier.trim() || undefined,
      location: location.trim() || undefined,
      condition,
      depreciationYears: deprecYears ? parseInt(deprecYears) : undefined,
      warrantyExpiry: warranty ? new Date(warranty).getTime() : undefined,
      notes: notes.trim() || undefined,
      imageBase64: image && image.indexOf('http') === 0 ? asset?.imageBase64 : image,
      imageUrl: image && image.indexOf('http') === 0 ? image : undefined,
      imagePublicId: image && image.indexOf('http') === 0 ? asset?.imagePublicId : undefined,
      imagePending: image != null && image.indexOf('http') !== 0,
      createdAt: asset?.createdAt ?? Date.now(),
      updatedAt: Date.now(),
    };
    let savedId: number | undefined;
    if (asset?.id) { await db.assets.update(Number(asset.id), data); savedId = Number(asset.id); }
    else savedId = await db.assets.add(data);
    if (image && image.indexOf('http') !== 0 && savedId != null) {
      try { const m = await import('@/lib/cloudinary'); const row = await db.assets.get(savedId); if (row?.uid) await m.schedulePhotoUpload('assets', row.uid, 'data:image/jpeg;base64,' + image); } catch { /* pending marker stays; the migration job retries */ }
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl border max-h-[94vh] overflow-y-auto"
        style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="flex justify-between items-center mb-5">
          <h2 className="font-display italic text-2xl" style={{ color: 'var(--ink)' }}>
            {asset ? 'ဆိုင်ပစ္စည်း ပြင်ရန်' : 'ဆိုင်ပစ္စည်း အသစ်'}
          </h2>
          <button onClick={onClose} className="p-2 rounded-full hover:opacity-70" style={{ color: 'var(--ink)' }}><X size={20} /></button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          {/* Photo */}
          <PhotoCapture value={image} onChange={setImage} />

          {/* Name */}
          <div>
            <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အမည် *</label>
            <input value={name} onChange={e => setName(e.target.value)} required
              className="w-full rounded-xl p-3 text-sm focus:outline-none"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
          </div>

          {/* Category */}
          <div>
            <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အမျိုးအစား</label>
            <p className="text-[10px] font-bold mb-2" style={{ color: 'var(--ink-light)' }}>ဥပမာ — ကိရိယာ: ဝက်အူလှည့်/တူ · စက်ကိရိယာ: ရေခဲသေတ္တာ/မီးဖို · ပရိဘောဂ: စားပွဲ/စင် · ယာဉ်: ဆိုင်ကယ်/ကား။</p>
            <div className="grid grid-cols-3 gap-2">
              {(Object.entries(CATEGORIES) as [Asset['category'], string][]).map(([k, v]) => (
                <button key={k} type="button" onClick={() => setCategory(k)}
                  className="py-2 rounded-xl text-xs font-bold border transition-all"
                  style={{
                    borderColor: category === k ? 'var(--gold)' : 'var(--line)',
                    background: category === k ? 'var(--gold-dim)' : 'var(--card2)',
                    color: category === k ? 'var(--gold)' : 'var(--ink-light)',
                  }}>{v}</button>
              ))}
            </div>
          </div>

          {/* 2-col fields */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ဝယ်ဈေး (Ks)</label>
              <input type="number" value={price} onChange={e => setPrice(e.target.value)} placeholder="0"
                className="w-full rounded-xl p-3 font-mono font-black text-sm focus:outline-none"
                style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            </div>
            <div>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ဝယ်ယူသည့်ရက်</label>
              <input type="date" value={purchaseDate} onChange={e => setPurchaseDate(e.target.value)}
                className="w-full rounded-xl p-3 text-sm focus:outline-none"
                style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            </div>
            <div>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>သက်တမ်း (နှစ်)</label>
              <input type="number" min="1" value={deprecYears} onChange={e => setDeprecYears(e.target.value)} placeholder="5"
                className="w-full rounded-xl p-3 font-mono text-sm focus:outline-none"
                style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            </div>
            <div>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အာမခံကုန်မည့်ရက်</label>
              <input type="date" value={warranty} onChange={e => setWarranty(e.target.value)}
                className="w-full rounded-xl p-3 text-sm focus:outline-none"
                style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            </div>
          </div>
          <p className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>ထည့်လျှင် တန်ဖိုးက နှစ်အလိုက် ညီမျှစွာ လျော့သွားမည် (ဥပမာ 5 နှစ်ဆို တစ်နှစ်လျှင် 1/5)။ မထည့်လျှင် ဝယ်ဈေးအတိုင်း ရှိနေမည်။ အဟောင်းပစ္စည်းဆို ဝယ်ခဲ့သည့်ရက် ပြန်ပြင်ပါ။ ဈေး မထည့်လျှင် တန်ဖိုး 0 အဖြစ် မှတ်မည်။</p>
          {price && deprecYears && (<div className="text-xs font-bold" style={{ color: 'var(--ink)' }}>ယနေ့ လက်ရှိတန်ဖိုး: {Math.round(currentValue({ purchasePrice: parseFloat(price) || 0, depreciationYears: parseInt(deprecYears) || undefined, purchaseDate: new Date(purchaseDate).getTime() } as Asset)).toLocaleString()} Ks</div>)}

          {/* Condition */}
          <div>
            <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အခြေအနေ</label>
            <div className="grid grid-cols-4 gap-2">
              {(Object.entries(CONDITIONS) as [Asset['condition'], typeof CONDITIONS[keyof typeof CONDITIONS]][]).map(([k, v]) => (
                <button key={k} type="button" onClick={() => setCondition(k)}
                  className="py-2 rounded-xl text-[10px] font-bold border"
                  style={{
                    borderColor: condition === k ? 'var(--gold)' : 'var(--line)',
                    background: condition === k ? 'var(--gold-dim)' : 'var(--card2)',
                    color: condition === k ? 'var(--gold)' : 'var(--ink-light)',
                  }}>{v.label}</button>
              ))}
            </div>
          </div>

          {[
            { label: 'အမှတ်စဉ် (Serial No)', value: serial, set: setSerial },
            { label: 'ဘယ်ကဝယ်', value: supplier, set: setSupplier },
            { label: 'တည်နေရာ', value: location, set: setLocation },
          ].map(({ label, value, set }) => (
            <div key={label}>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>{label}</label>
              <input value={value} onChange={e => set(e.target.value)}
                className="w-full rounded-xl p-3 text-sm focus:outline-none"
                style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            </div>
          ))}

          <div>
            <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>မှတ်စု</label>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2}
              className="w-full rounded-xl p-3 text-sm focus:outline-none resize-none"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
          </div>

          <div className="flex gap-3 pt-2">
            <button type="button" onClick={onClose} className="flex-1 py-3 rounded-xl font-black text-xs uppercase tracking-widest border"
              style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်တော့</button>
            <button type="submit" className="flex-1 py-3 rounded-xl font-black text-xs uppercase tracking-widest"
              style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
              {asset ? 'သိမ်းမည်' : 'ထည့်မည်'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Repair Modal ──────────────────────────────────────────────
function RepairModal({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const { session } = useAuth();
  const repairs = useLiveQuery(() =>
    db.assetRepairs.where('assetId').equals(asset.id!).reverse().sortBy('date')
  );
  const [date, setDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [cost, setCost] = useState('');
  const [desc, setDesc] = useState('');
  const [repairedBy, setRepairedBy] = useState('');

  const addRepair = async (e: React.FormEvent) => {
    e.preventDefault();
    await db.assetRepairs.add({
      assetId: asset.id!,
      date: new Date(date).getTime(),
      cost: parseFloat(cost) || 0,
      description: desc.trim(),
      repairedBy: repairedBy.trim() || session?.username,
      createdAt: Date.now(),
    });
    setCost(''); setDesc(''); setRepairedBy('');
  };

  const totalRepairCost = (repairs || []).reduce((s, r) => s + r.cost, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl border max-h-[90vh] overflow-y-auto"
        style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="flex justify-between items-center mb-4">
          <div>
            <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>ပြုပြင်မှတ်တမ်း</h2>
            <p className="text-xs font-bold mt-0.5" style={{ color: 'var(--gold)' }}>{asset.name}</p>
          </div>
          <button onClick={onClose} className="p-2 rounded-full hover:opacity-70" style={{ color: 'var(--ink)' }}><X size={18} /></button>
        </div>

        {totalRepairCost > 0 && (
          <div className="rounded-xl p-3 mb-4 flex justify-between" style={{ background: 'var(--card2)' }}>
            <span className="text-xs font-bold" style={{ color: 'var(--ink-light)' }}>စုစုပေါင်း ပြုပြင်ကုန်ကျ</span>
            <span className="font-mono font-black text-sm text-red-500">{totalRepairCost.toLocaleString()} Ks</span>
          </div>
        )}

        <form onSubmit={addRepair} className="space-y-3 mb-5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ရက်စွဲ</label>
              <input type="date" value={date} onChange={e => setDate(e.target.value)}
                className="w-full rounded-xl p-2.5 text-sm focus:outline-none"
                style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            </div>
            <div>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ကုန်ကျ (Ks)</label>
              <input type="number" value={cost} onChange={e => setCost(e.target.value)} placeholder="0"
                className="w-full rounded-xl p-2.5 font-mono font-black text-sm focus:outline-none"
                style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            </div>
          </div>
          <div>
            <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ဘာပြုပြင်ခဲ့သလဲ *</label>
            <input value={desc} onChange={e => setDesc(e.target.value)} required placeholder="မိုတာ အစားထိုး..."
              className="w-full rounded-xl p-2.5 text-sm focus:outline-none"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
          </div>
          <div>
            <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပြုပြင်သူ</label>
            <input value={repairedBy} onChange={e => setRepairedBy(e.target.value)} placeholder="ဆိုင် / ကိုယ်တိုင်"
              className="w-full rounded-xl p-2.5 text-sm focus:outline-none"
              style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            <p className="text-[10px] font-bold mt-1" style={{ color: 'var(--ink-light)' }}>ပြုပြင်သူ မဖြည့်လျှင် သင့်အမည် ဖြည့်ပေးမည်။ ပြုပြင်ကုန်ကျသည် ပစ္စည်းတန်ဖိုးကို မပြောင်းပါ။</p>
          </div>
          <button type="submit" className="w-full py-3 rounded-xl font-black text-xs uppercase tracking-widest"
            style={{ background: 'var(--gold)', color: 'var(--ink)' }}>မှတ်တမ်းထည့်မည်</button>
        </form>

        <div className="space-y-2">
          <div className="text-[9px] uppercase font-black tracking-widest mb-2" style={{ color: 'var(--gold)', opacity: 0.7 }}>မှတ်တမ်း</div>
          {(repairs || []).length === 0 ? (
            <p className="text-xs italic opacity-30 text-center py-4">မှတ်တမ်းမရှိသေး</p>
          ) : (repairs || []).map(r => (
            <div key={r.id} className="rounded-xl p-3" style={{ background: 'var(--card2)' }}>
              <div className="flex justify-between items-start">
                <div>
                  <p className="text-sm font-bold" style={{ color: 'var(--ink)' }}>{r.description}</p>
                  <p className="text-[10px] font-mono mt-0.5" style={{ color: 'var(--ink-light)' }}>
                    {format(new Date(r.date), 'dd/MM/yyyy')} {r.repairedBy ? `— ${r.repairedBy}` : ''}
                  </p>
                </div>
                {r.cost > 0 && (
                  <span className="font-mono font-black text-sm text-red-500">{r.cost.toLocaleString()} Ks</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────
export default function AssetsPage() {
  const assets = useLiveQuery(() => db.assets.orderBy('createdAt').reverse().toArray());
  const repairs = useLiveQuery(() => db.assetRepairs.toArray());

  const [search, setSearch] = useState('');
  const [filterCat, setFilterCat] = useState<Asset['category'] | 'all'>('all');
  const [modalAsset, setModalAsset] = useState<Asset | undefined | null>(null);
  const [repairAsset, setRepairAsset] = useState<Asset | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const s = search.toLowerCase();
    return (assets || []).filter(a =>
      (filterCat === 'all' || a.category === filterCat) &&
      (a.name.toLowerCase().includes(s) || (a.location ?? '').toLowerCase().includes(s) || (a.serialNo ?? '').toLowerCase().includes(s) || (a.supplier ?? '').toLowerCase().includes(s))
    );
  }, [assets, search, filterCat]);

  // Summary stats
  const stats = useMemo(() => {
    const all = assets || [];
    const totalCost = all.reduce((s, a) => s + a.purchasePrice, 0);
    const totalCurrentValue = all.filter(a => a.condition !== 'retired').reduce((s, a) => s + currentValue(a), 0);
    const totalRepairs = (repairs || []).reduce((s, r) => s + r.cost, 0);
    const warrantyAlert = all.filter(a => a.warrantyExpiry && differenceInDays(new Date(a.warrantyExpiry), new Date()) <= 30);
    return { totalCost, totalCurrentValue, totalRepairs, warrantyAlert, count: all.length };
  }, [assets, repairs]);

  const assetRepairs = (assetId: string) => (repairs || []).filter(r => r.assetId === assetId);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <h1 className="font-display italic text-4xl mb-2" style={{ color: 'var(--ink)' }}>ဆိုင်ပစ္စည်းများ</h1>
          <p className="text-xs font-bold" style={{ color: 'var(--gold)', opacity: 0.7 }}>ရောင်းရန်မဟုတ်သော ဆိုင်ပစ္စည်းများ (ရေခဲသေတ္တာ၊ စင်၊ ယာဉ်...) မှတ်တမ်း — ရောင်းကုန်များကို ပစ္စည်းစာရင်းတွင် ထည့်ပါ။</p>
        </div>
        <button onClick={() => setModalAsset(undefined)}
          className="flex items-center gap-2 px-6 py-3 rounded-xl text-xs font-black uppercase tracking-widest shadow-lg"
          style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}>
          <Plus size={16} /> ဆိုင်ပစ္စည်း အသစ်
        </button>
      </div>

      {/* Warranty alerts */}
      {stats.warrantyAlert.length > 0 && (
        <div className="rounded-2xl border border-amber-200 overflow-hidden" style={{ background: 'var(--card)' }}>
          <div className="flex items-center gap-2 px-4 py-3 bg-amber-50 border-b border-amber-100">
            <AlertTriangle size={14} className="text-amber-600" />
            <span className="text-xs font-black text-amber-700 uppercase tracking-widest">အာမခံ ၃၀ ရက်အတွင်း ကုန်မည်</span>
          </div>
          {stats.warrantyAlert.map(a => (
            <div key={a.id} className="flex items-center justify-between px-4 py-2.5 border-b last:border-b-0" style={{ borderColor: 'var(--line)' }}>
              <span className="text-sm font-bold" style={{ color: 'var(--ink)' }}>{a.name}</span>
              <span className="text-xs font-mono font-black text-amber-600">
                {differenceInDays(new Date(a.warrantyExpiry!), new Date()) < 0 ? 'အာမခံ ကုန်သွားပြီ' : differenceInDays(new Date(a.warrantyExpiry!), new Date()) + ' ရက် ကျန်'}</span>
            </div>
          ))}
        </div>
      )}

      {/* Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 st-stats">
        {[
          { label: 'ဆိုင်ပစ္စည်း အရေအတွက်', value: stats.count, unit: 'ခု', color: 'var(--gold)' },
          { label: 'ဝယ်ဈေးစုစုပေါင်း', value: stats.totalCost.toLocaleString(), unit: 'Ks', color: 'var(--ink)' },
          { label: 'လက်ရှိတန်ဖိုး', value: Math.round(stats.totalCurrentValue).toLocaleString(), unit: 'Ks', color: '#16a34a' },
          { label: 'ပြုပြင်ကုန်ကျ', value: stats.totalRepairs.toLocaleString(), unit: 'Ks', color: '#ef4444' },
        ].map(s => (
          <div key={s.label} className="rounded-2xl p-4 border" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="text-[9px] font-black uppercase tracking-widest mb-1" style={{ color: 'var(--ink-light)' }}>{s.label}</div>
            <div className="font-mono font-black text-xl" style={{ color: s.color }}>{s.value}</div>
            <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>{s.unit}</div>
          </div>
        ))}
      </div>

      {/* Filter */}
      <div className="flex gap-3 flex-wrap">
        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2" size={15} style={{ color: 'var(--ink-light)' }} />
          <input type="text" placeholder="ဆိုင်ပစ္စည်း ရှာပါ..." value={search} onChange={e => setSearch(e.target.value)}
            className="w-full rounded-2xl py-3 pl-11 pr-4 text-sm focus:outline-none"
            style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
        </div>
        <div className="flex gap-2 flex-wrap">
          {([['all', '🗂️ အားလုံး'], ...Object.entries(CATEGORIES)] as [string, string][]).map(([k, v]) => (
            <button key={k} onClick={() => setFilterCat(k as Asset['category'] | 'all')}
              className="px-3 py-2 rounded-xl text-xs font-bold border"
              style={{
                borderColor: filterCat === k ? 'var(--gold)' : 'var(--line)',
                background: filterCat === k ? 'var(--gold-dim)' : 'var(--card)',
                color: filterCat === k ? 'var(--gold)' : 'var(--ink-light)',
              }}>{v}</button>
          ))}
        </div>
      </div>

      {/* Asset list */}
      <div className="space-y-3">
        {filtered.map(asset => {
          const cv = currentValue(asset);
          const deprecPct = asset.purchasePrice > 0 ? Math.round((1 - cv / asset.purchasePrice) * 100) : 0;
          const reps = assetRepairs(asset.id!);
          const repCost = reps.reduce((s, r) => s + r.cost, 0);
          const cond = CONDITIONS[asset.condition];
          const isExpanded = expanded === asset.id;
          const warrantyDays = asset.warrantyExpiry ? differenceInDays(new Date(asset.warrantyExpiry), new Date()) : null;

          return (
            <div key={asset.id} className="rounded-2xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
              <div className="flex items-center gap-3 p-4">
                {/* Thumbnail */}
                {(asset.imageUrl || asset.imageBase64) ? (
                  <img src={asset.imageUrl || ('data:image/jpeg;base64,' + asset.imageBase64)}
                    data-fallback={asset.imageBase64 ? 'data:image/jpeg;base64,' + asset.imageBase64 : ''}
                    onError={e => { const t = e.currentTarget; const fb = t.getAttribute('data-fallback'); if (fb && t.src !== fb) t.src = fb; }}
                    className="w-12 h-12 rounded-xl object-cover shrink-0" />
                ) : (
                  <div className="w-12 h-12 rounded-xl flex items-center justify-center text-xl shrink-0"
                    style={{ background: 'var(--gold-dim)' }}>
                    {CATEGORIES[asset.category][0]}
                  </div>
                )}

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-black text-sm" style={{ color: 'var(--ink)' }}>{asset.name}</span>
                    <span className={`text-[9px] font-black px-2 py-0.5 rounded-full ${cond.color}`}>{cond.label}</span>
                    {warrantyDays !== null && warrantyDays <= 30 && warrantyDays >= 0 && (
                      <span className="text-[9px] font-black px-2 py-0.5 rounded-full text-amber-700 bg-amber-50">
                        အာမခံ {warrantyDays}ရက်
                      </span>
                    )}
                    {warrantyDays !== null && warrantyDays < 0 && (
                      <span className="text-[9px] font-black px-2 py-0.5 rounded-full text-red-600 bg-red-50">
                        အာမခံ ကုန်သွားပြီ
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] mt-0.5 font-mono" style={{ color: 'var(--ink-light)' }}>
                    {CATEGORIES[asset.category].slice(3)} {asset.location ? `• ${asset.location}` : ''}
                  </div>
                  <div className="flex items-center gap-3 mt-1">
                    <span className="text-xs font-mono font-black" style={{ color: 'var(--gold)' }}>
                      {Math.round(cv).toLocaleString()} Ks
                    </span>
                    {deprecPct > 0 && (
                      <span className="text-[9px] font-bold text-red-400">−{deprecPct}%</span>
                    )}
                    {repCost > 0 && (
                      <span className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>
                        ပြုပြင်: {repCost.toLocaleString()} Ks
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button onClick={() => setRepairAsset(asset)}
                    className="flex items-center gap-1 px-2.5 py-2 rounded-xl text-[10px] font-black uppercase"
                    style={{ background: 'var(--gold-dim)', color: 'var(--gold)' }}>
                    <Wrench size={11} /> ပြုပြင်
                  </button>
                  <button onClick={() => setModalAsset(asset)} title="ဆိုင်ပစ္စည်း ပြင်ရန်" aria-label="ဆိုင်ပစ္စည်း ပြင်ရန်" className="p-2 rounded-xl hover:opacity-70" style={{ color: 'var(--ink)' }}><Edit2 size={14} /></button>
                  <button onClick={async () => { if (confirm('"' + asset.name + '" နှင့် ပြုပြင်မှတ်တမ်း ' + reps.length + ' ခု ကို ဖျက်မည်လား? ပြန်မရပါ။')) { await db.transaction('rw', db.assets, db.assetRepairs, async () => { await db.assetRepairs.where('assetId').equals(asset.id!).delete(); await db.assets.delete(asset.id!); }); } }}
                    className="p-2 rounded-xl text-red-400"><Trash2 size={14} /></button>
                  <button onClick={() => setExpanded(isExpanded ? null : asset.id!)}
                    className="p-2 rounded-xl hover:opacity-70" style={{ color: 'var(--ink-light)' }}>
                    {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                </div>
              </div>

              {/* Expanded detail */}
              {isExpanded && (
                <div className="border-t px-4 py-4 grid grid-cols-2 sm:grid-cols-3 gap-3" style={{ borderColor: 'var(--line)', background: 'var(--card2)' }}>
                  {[
                    { label: 'ဝယ်ဈေး', value: `${asset.purchasePrice.toLocaleString()} Ks` },
                    { label: 'ဝယ်ရက်', value: format(new Date(asset.purchaseDate), 'dd/MM/yyyy') },
                    { label: 'လက်ရှိတန်ဖိုး', value: `${Math.round(cv).toLocaleString()} Ks` },
                    ...(asset.serialNo ? [{ label: 'အမှတ်စဉ် (Serial No)', value: asset.serialNo }] : []),
                    ...(asset.supplier ? [{ label: 'ဝယ်သည့်ဆိုင်', value: asset.supplier }] : []),
                    ...(asset.warrantyExpiry ? [{ label: 'အာမခံ', value: format(new Date(asset.warrantyExpiry), 'dd/MM/yyyy') }] : []),
                    ...(asset.depreciationYears ? [{ label: 'သက်တမ်း', value: `${asset.depreciationYears} နှစ်` }] : []),
                    { label: 'ပြုပြင်ကြိမ်', value: `${reps.length} ကြိမ်` },
                  ].map(d => (
                    <div key={d.label}>
                      <div className="text-[9px] uppercase font-black tracking-widest mb-0.5" style={{ color: 'var(--gold)', opacity: 0.7 }}>{d.label}</div>
                      <div className="text-sm font-bold" style={{ color: 'var(--ink)' }}>{d.value}</div>
                    </div>
                  ))}
                  {asset.notes && (
                    <div className="col-span-2 sm:col-span-3">
                      <div className="text-[9px] uppercase font-black tracking-widest mb-0.5" style={{ color: 'var(--gold)', opacity: 0.7 }}>မှတ်စု</div>
                      <div className="text-sm" style={{ color: 'var(--ink)' }}>{asset.notes}</div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {filtered.length === 0 && (
          <div className="py-20 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{search ? (
            <span>"{search}" နှင့်ကိုက်ညီသော ဆိုင်ပစ္စည်း မတွေ့ပါ</span>
          ) : (assets || []).length === 0 ? (
            <span>ဆိုင်ပစ္စည်း မရှိသေးပါ — &quot;ဆိုင်ပစ္စည်း အသစ်&quot; ဖြင့် ရေခဲသေတ္တာ၊ စင်၊ ယာဉ် စသည်တို့ကို ထည့်ပါ။</span>
          ) : (
            <span>ဆိုင်ပစ္စည်း မတွေ့ပါ</span>
          )}</div>
        )}
      </div>

      {modalAsset !== null && <AssetModal asset={modalAsset} onClose={() => setModalAsset(null)} />}
      {repairAsset && <RepairModal asset={repairAsset} onClose={() => setRepairAsset(null)} />}
    </div>
  );
}