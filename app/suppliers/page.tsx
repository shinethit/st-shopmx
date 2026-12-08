'use client';

import React, { useState, useMemo } from 'react';
import { db, type Supplier, type PurchaseOrder } from '@/lib/db';
import { roundQty } from '@/lib/stock';
import { DEFAULT_MODULES } from '@/lib/modules';
import { useLiveQuery } from 'dexie-react-hooks';
import { Plus, Search, Edit2, Trash2, X, Phone, MapPin, FileText, ShoppingBag, ChevronDown, ChevronUp, Check } from 'lucide-react';
import { format } from 'date-fns';
import { useAuth } from '@/hooks/use-auth';

// ── Supplier Modal ────────────────────────────────────────────
function SupplierModal({ supplier, onClose }: { supplier?: Supplier; onClose: () => void }) {
  const [name, setName] = useState(supplier?.name ?? '');
  const [phone, setPhone] = useState(supplier?.phone ?? '');
  const [address, setAddress] = useState(supplier?.address ?? '');
  const [notes, setNotes] = useState(supplier?.notes ?? '');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const data = { name: name.trim(), phone: phone.trim(), address: address.trim(), notes: notes.trim(), balance: supplier?.balance ?? 0, updatedAt: Date.now() };
    if (supplier?.id) await db.suppliers.update(supplier.id, data);
    else await db.suppliers.add({ ...data, createdAt: Date.now() });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl border"
        style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="flex justify-between items-center mb-5">
          <h2 className="font-display italic text-2xl" style={{ color: 'var(--ink)' }}>
            {supplier ? 'Supplier ပြင်ရန်' : 'Supplier အသစ်'}
          </h2>
          <button onClick={onClose} className="p-2 rounded-full hover:opacity-70" style={{ color: 'var(--ink)' }}><X size={20} /></button>
        </div>
        <form onSubmit={handleSubmit} className="space-y-3">
          {[
            { label: 'အမည် *', value: name, set: setName, required: true, icon: null },
            { label: 'ဖုန်းနံပါတ်', value: phone, set: setPhone, required: false, icon: Phone },
            { label: 'လိပ်စာ', value: address, set: setAddress, required: false, icon: MapPin },
          ].map(({ label, value, set, required }) => (
            <div key={label}>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>{label}</label>
              <input value={value} onChange={e => set(e.target.value)} required={required}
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
              {supplier ? 'သိမ်းမည်' : 'ထည့်မည်'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Purchase Order Modal ──────────────────────────────────────
function PurchaseModal({ supplier, onClose }: { supplier: Supplier; onClose: () => void }) {
  const { session } = useAuth();
  const products = useLiveQuery(() => db.products.toArray());
  const settings = useLiveQuery(() => db.settings.toCollection().first());
  const modules = settings?.modules ?? DEFAULT_MODULES;
  const [levelSel, setLevelSel] = useState<Record<string, number>>({});
  const [items, setItems] = useState<{ productId: string; productName: string; qty: number; costPerUnit: number }[]>([]);
  const [search, setSearch] = useState('');
  const [paid, setPaid] = useState('');
  const [notes, setNotes] = useState('');
  const [done, setDone] = useState(false);

  const filtered = useMemo(() => {
    if (!products) return [];
    const s = search.toLowerCase();
    return products.filter(p => !p.isService && (p.name.toLowerCase().includes(s) || (p.barcode || '').includes(s))).slice(0, 8);
  }, [products, search]);

  const addItem = (p: typeof products extends (infer T)[] | undefined ? T : never) => {
    if (!p) return;
    setItems(prev => {
      const ex = prev.find(i => i.productId === p.id);
      if (ex) return prev.map(i => i.productId === p.id ? { ...i, qty: i.qty + 1 } : i);
      return [...prev, { productId: p.id!, productName: p.name, qty: 1, costPerUnit: p.cost || p.lastPurchasePrice || 0 }];
    });
    setSearch('');
  };

  const total = items.reduce((s, i) => s + i.qty * i.costPerUnit, 0);
  const paidNum = parseFloat(paid) || 0;

  const handleReceive = async () => {
    if (items.length === 0) return;
    const status: PurchaseOrder['status'] = paidNum >= total ? 'received' : paidNum > 0 ? 'partial' : 'received';
    const order: Omit<PurchaseOrder, 'id'> = {
      supplierId: supplier.id, supplierName: supplier.name,
      items, totalCost: total, paid: paidNum, status,
      notes: notes.trim(), createdBy: session?.username ?? 'unknown',
      createdAt: Date.now(), receivedAt: Date.now(),
    };
    await db.purchaseOrders.add(order);
    // Update stock + cost per product
    for (const item of items) {
      const p = await db.products.get(item.productId);
      if (p) {
        await db.products.update(item.productId, {
          stock: roundQty(p.stock + item.qty),
          lastPurchasePrice: item.costPerUnit,
          cost: item.costPerUnit,
          updatedAt: Date.now(),
        });
        try { const m = await import('@/lib/sync'); await m.recordStockDelta(item.productId, item.qty, p.stock); } catch { /* absolute-value outbox entry already queued */ }
      }
    }
    // Update supplier balance
    const owing = total - paidNum;
    if (owing > 0) {
      await db.suppliers.update(supplier.id!, { balance: (supplier.balance || 0) + owing, updatedAt: Date.now() });
    }
    setDone(true);
    setTimeout(() => onClose(), 1500);
  };

  if (done) return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/50" />
      <div className="relative rounded-3xl p-8 text-center shadow-2xl" style={{ background: 'var(--card)' }}>
        <Check size={40} className="mx-auto text-emerald-500 mb-3" />
        <p className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>Stock တိုးပြီးပါပြီ</p>
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl border max-h-[92vh] overflow-y-auto"
        style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div className="flex justify-between items-center mb-4">
          <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>ကုန်ဝယ်မည် — {supplier.name}</h2>
          <button onClick={onClose} className="p-2 rounded-full hover:opacity-70" style={{ color: 'var(--ink)' }}><X size={18} /></button>
        </div>

        {/* Product search */}
        <div className="relative mb-3">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 opacity-30" size={15} />
          <input type="text" value={search} onChange={e => setSearch(e.target.value)}
            placeholder="ပစ္စည်းရှာပြီး ထည့်ပါ..."
            className="w-full rounded-xl py-2.5 pl-9 pr-3 text-sm focus:outline-none"
            style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
        </div>
        {search && filtered.length > 0 && (
          <div className="rounded-xl overflow-hidden mb-3 border" style={{ borderColor: 'var(--line)' }}>
            {filtered.map(p => (
              <button key={p.id} onClick={() => addItem(p)}
                className="w-full flex items-center justify-between px-3 py-2.5 text-sm hover:opacity-80 border-b last:border-b-0 text-left"
                style={{ background: 'var(--card2)', borderColor: 'var(--line)', color: 'var(--ink)' }}>
                <span className="font-bold">{p.name}</span>
                <span className="font-mono text-xs opacity-50">{p.cost?.toLocaleString()} Ks</span>
              </button>
            ))}
          </div>
        )}

        {/* Items list */}
        {items.length > 0 && (
          <div className="space-y-2 mb-4">
            {items.map((item, idx) => {
              const prod = (products || []).find(p => p.id === item.productId);
              const levels = modules.units ? (prod?.unitLevels ?? []) : [];
              const selFactor = levelSel[item.productId] ?? 1;
              const factor = levels.some(l => l.factor === selFactor) ? selFactor : 1;
              const enteredQty = factor > 1 ? roundQty(item.qty / factor) : item.qty;
              return (
              <div key={item.productId} className="rounded-xl p-3" style={{ background: 'var(--card2)', border: '1px solid var(--line)' }}>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-sm font-bold" style={{ color: 'var(--ink)' }}>{item.productName}</span>
                  <button onClick={() => setItems(prev => prev.filter((_, i) => i !== idx))} className="text-red-400 hover:text-red-600"><X size={14} /></button>
                </div>
                <div className="flex gap-2">
                  <div className="flex-1">
                    <label className="text-[8px] uppercase font-black opacity-40">အရေအတွက်</label>
                    <input type="number" min={modules.units ? '0.001' : '1'} step={modules.units ? '0.001' : '1'} value={enteredQty}
                      onChange={e => {
                        const entered = modules.units ? roundQty(parseFloat(e.target.value)) || 0 : parseInt(e.target.value) || 0;
                        const baseQty = roundQty(entered * factor) || 1;
                        setItems(prev => prev.map((i, n) => n === idx ? { ...i, qty: baseQty } : i));
                      }}
                      className="w-full rounded-lg p-2 text-sm font-mono font-black focus:outline-none mt-0.5"
                      style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                    {modules.units && levels.length > 1 && (
                      <select value={String(factor)} onChange={e => setLevelSel(prev => ({ ...prev, [item.productId]: parseInt(e.target.value, 10) || 1 }))}
                        className="w-full rounded-lg p-2 text-xs font-bold focus:outline-none mt-1"
                        style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
                        {levels.map(lv => (
                          <option key={lv.factor} value={String(lv.factor)}>{lv.name}</option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div className="flex-1">
                    <label className="text-[8px] uppercase font-black opacity-40">ဝယ်ဈေး (Ks)</label>
                    <input type="number" min="0" value={item.costPerUnit}
                      onChange={e => setItems(prev => prev.map((i, n) => n === idx ? { ...i, costPerUnit: parseFloat(e.target.value) || 0 } : i))}
                      className="w-full rounded-lg p-2 text-sm font-mono font-black focus:outline-none mt-0.5"
                      style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                  </div>
                  <div className="flex-none text-right pt-4">
                    <span className="font-mono font-black text-sm" style={{ color: 'var(--gold)' }}>
                      {(item.qty * item.costPerUnit).toLocaleString()}
                    </span>
                  </div>
                </div>
              </div>
              );
            })}
          </div>
        )}

        {items.length === 0 && (
          <div className="py-8 text-center font-display italic text-lg opacity-20">ပစ္စည်းရှာပြီး ထည့်ပါ</div>
        )}

        {items.length > 0 && (
          <div className="space-y-3 border-t pt-4" style={{ borderColor: 'var(--line)' }}>
            <div className="flex justify-between font-black text-lg">
              <span style={{ color: 'var(--ink2)' }}>စုစုပေါင်းကုန်ကျ</span>
              <span className="font-mono" style={{ color: 'var(--ink)' }}>{total.toLocaleString()} Ks</span>
            </div>
            <div>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပေးချေငွေ</label>
              <input type="number" value={paid} onChange={e => setPaid(e.target.value)} placeholder="0"
                className="w-full rounded-xl p-3 font-mono font-black text-lg focus:outline-none"
                style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
              {paidNum < total && paidNum >= 0 && (
                <p className="text-xs font-bold mt-1 text-amber-600">ကျန်ငွေ: {(total - paidNum).toLocaleString()} Ks — Supplier ကြွေးမှတ်သွားမည်</p>
              )}
            </div>
            <div>
              <label className="text-[9px] uppercase font-black tracking-widest mb-1.5 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>မှတ်စု</label>
              <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="ရောင်တွဲ၊ Lot No..."
                className="w-full rounded-xl p-3 text-sm focus:outline-none"
                style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            </div>
            <button onClick={handleReceive}
              className="w-full py-4 rounded-xl font-black uppercase tracking-widest text-sm"
              style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}>
              Stock တိုးမည် + မှတ်တမ်းသိမ်းမည်
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────
export default function SuppliersPage() {
  const suppliers = useLiveQuery(() => db.suppliers.orderBy('name').toArray());
  const orders = useLiveQuery(() => db.purchaseOrders.orderBy('createdAt').reverse().toArray());
  const [search, setSearch] = useState('');
  const [modalSupplier, setModalSupplier] = useState<Supplier | undefined | null>(null);
  const [purchaseSupplier, setPurchaseSupplier] = useState<Supplier | null>(null);
  const [expandedOrders, setExpandedOrders] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const s = search.toLowerCase();
    return (suppliers || []).filter(sup => sup.name.toLowerCase().includes(s) || (sup.phone ?? '').includes(s));
  }, [suppliers, search]);

  const supplierOrders = (supplierId: string) => (orders || []).filter(o => o.supplierId === supplierId);

  const deleteSupplier = async (id: string) => {
    if (confirm('Supplier ကို ဖျက်မည်လား?')) await db.suppliers.delete(id);
  };

  const settleBalance = async (supplier: Supplier, amount: number) => {
    await db.suppliers.update(supplier.id!, {
      balance: Math.max(0, supplier.balance - amount),
      updatedAt: Date.now(),
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <h1 className="font-display italic text-4xl mb-2" style={{ color: 'var(--ink)' }}>Supplier များ</h1>
          <p className="text-xs font-bold uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.7 }}>ကုန်ပေးသူများနှင့် ဝယ်မှတ်တမ်း</p>
        </div>
        <button onClick={() => setModalSupplier(undefined)}
          className="flex items-center gap-2 px-6 py-3 rounded-xl text-xs font-black uppercase tracking-widest shadow-lg"
          style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}>
          <Plus size={16} /> Supplier အသစ်
        </button>
      </div>

      {/* Summary */}
      {suppliers && suppliers.length > 0 && (
        <div className="grid grid-cols-3 gap-4 st-stack-480 st-stats">
          {[
            { label: 'Supplier အရေအတွက်', value: suppliers.length, unit: 'ဦး', color: 'var(--gold)' },
            { label: 'ကြွေးကျန်', value: suppliers.filter(s => s.balance > 0).length, unit: 'ဦး', color: '#f59e0b' },
            { label: 'စုစုပေါင်းကြွေး', value: suppliers.reduce((s, sup) => s + (sup.balance || 0), 0).toLocaleString(), unit: 'Ks', color: '#ef4444' },
          ].map(stat => (
            <div key={stat.label} className="rounded-2xl p-4 border" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
              <div className="text-[9px] font-black uppercase tracking-widest mb-1" style={{ color: 'var(--ink-light)' }}>{stat.label}</div>
              <div className="font-mono font-black text-2xl" style={{ color: stat.color }}>{stat.value}</div>
              <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>{stat.unit}</div>
            </div>
          ))}
        </div>
      )}

      <div className="relative">
        <Search className="absolute left-4 top-1/2 -translate-y-1/2" size={16} style={{ color: 'var(--ink-light)' }} />
        <input type="text" placeholder="Supplier ရှာဖွေပါ..." value={search} onChange={e => setSearch(e.target.value)}
          className="w-full rounded-2xl py-3.5 pl-12 pr-4 focus:outline-none shadow-sm"
          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
      </div>

      <div className="space-y-3">
        {filtered.map(sup => (
          <div key={sup.id} className="rounded-2xl border overflow-hidden" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex items-center gap-4 p-4">
              {/* Avatar */}
              <div className="w-10 h-10 rounded-xl flex items-center justify-center font-black text-lg shrink-0"
                style={{ background: 'var(--gold-dim)', color: 'var(--gold)' }}>
                {sup.name[0]}
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>{sup.name}</div>
                {sup.phone && <div className="text-xs font-mono mt-0.5" style={{ color: 'var(--ink-light)' }}>{sup.phone}</div>}
                {sup.address && <div className="text-[10px] mt-0.5" style={{ color: 'var(--ink-light)' }}>{sup.address}</div>}
              </div>
              {sup.balance > 0 && (
                <div className="text-right shrink-0">
                  <div className="text-[9px] font-black uppercase tracking-widest text-red-500 mb-0.5">ကြွေးကျန်</div>
                  <div className="font-mono font-black text-sm text-red-500">{sup.balance.toLocaleString()} Ks</div>
                </div>
              )}
              <div className="flex items-center gap-1.5 shrink-0">
                <button onClick={() => setPurchaseSupplier(sup)}
                  className="flex items-center gap-1 px-3 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest"
                  style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                  <ShoppingBag size={12} /> ဝယ်မည်
                </button>
                <button onClick={() => setModalSupplier(sup)} className="p-2 rounded-xl hover:opacity-70" style={{ color: 'var(--ink)' }}><Edit2 size={14} /></button>
                <button onClick={() => deleteSupplier(sup.id!)} className="p-2 rounded-xl text-red-400 hover:bg-red-50"><Trash2 size={14} /></button>
                <button onClick={() => setExpandedOrders(expandedOrders === sup.id ? null : sup.id!)}
                  className="p-2 rounded-xl hover:opacity-70" style={{ color: 'var(--ink-light)' }}>
                  {expandedOrders === sup.id ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
              </div>
            </div>

            {/* Order history */}
            {expandedOrders === sup.id && (
              <div className="border-t" style={{ borderColor: 'var(--line)' }}>
                {sup.balance > 0 && (
                  <div className="flex items-center justify-between px-4 py-3 bg-red-50 border-b border-red-100">
                    <span className="text-sm font-bold text-red-700">ကြွေးကျန် {sup.balance.toLocaleString()} Ks</span>
                    <button onClick={() => {
                      const amt = parseFloat(prompt(`ပေးချေငွေ (Max: ${sup.balance.toLocaleString()})`) ?? '0') || 0;
                      if (amt > 0) settleBalance(sup, amt);
                    }} className="px-3 py-1.5 rounded-lg text-xs font-black bg-red-600 text-white">ရှင်းမည်</button>
                  </div>
                )}
                <div className="p-4">
                  <div className="text-[9px] font-black uppercase tracking-widest mb-3" style={{ color: 'var(--gold)', opacity: 0.7 }}>ဝယ်ယူမှတ်တမ်း</div>
                  {supplierOrders(sup.id!).length === 0 ? (
                    <p className="text-xs opacity-30 italic">မှတ်တမ်းမရှိသေး</p>
                  ) : (
                    <div className="space-y-2">
                      {supplierOrders(sup.id!).slice(0, 5).map(order => (
                        <div key={order.id} className="flex items-center justify-between text-xs p-3 rounded-xl"
                          style={{ background: 'var(--card2)' }}>
                          <div>
                            <div className="font-bold" style={{ color: 'var(--ink)' }}>
                              {order.items.map(i => `${i.productName} ×${i.qty}`).join(', ')}
                            </div>
                            <div className="font-mono mt-0.5" style={{ color: 'var(--ink-light)' }}>
                              {format(new Date(order.createdAt), 'dd/MM/yy HH:mm')}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-mono font-black" style={{ color: 'var(--ink)' }}>{order.totalCost.toLocaleString()} Ks</div>
                            <span className={`text-[8px] font-black px-1.5 py-0.5 rounded-full ${order.status === 'received' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-600'}`}>
                              {order.status === 'received' ? 'ပြေပြည့်' : order.status === 'partial' ? 'တစ်ဝက်' : 'Draft'}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
        {filtered.length === 0 && (
          <div className="py-20 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{search ? (
            <span>"{search}" နှင့်ကိုက်ညီသော Supplier မတွေ့ပါ</span>
          ) : (suppliers || []).length === 0 ? (
            <span>Supplier မရှိသေးပါ</span>
          ) : (
            <span>Supplier မတွေ့ပါ</span>
          )}</div>
        )}
      </div>

      {modalSupplier !== null && <SupplierModal supplier={modalSupplier} onClose={() => setModalSupplier(null)} />}
      {purchaseSupplier && <PurchaseModal supplier={purchaseSupplier} onClose={() => setPurchaseSupplier(null)} />}
    </div>
  );
}
