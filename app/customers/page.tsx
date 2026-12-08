'use client';

import React, { useState } from 'react';
import { db, type Customer } from '@/lib/db';
import { DEFAULT_MODULES } from '@/lib/modules';
import { tierDisplay, effectiveTierSpend, resolveLoyaltySettings } from '@/lib/loyalty';
import { useLiveQuery } from 'dexie-react-hooks';
import Link from 'next/link';
import { Plus, Search, Edit2, Trash2, Phone, Award, TrendingUp, X } from 'lucide-react';

export default function CustomersPage() {
  const [search, setSearch] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);

  const allCustomers = useLiveQuery(() => db.customers.toArray());
  const allCredits = useLiveQuery(() => db.credits.toArray());
  const settingsRow = useLiveQuery(() => db.settings.toCollection().first());
  const loyaltyOn = (settingsRow?.modules ?? DEFAULT_MODULES).loyalty === true;
  const loyaltySettings = resolveLoyaltySettings(settingsRow ?? {});

  const filteredCustomers = React.useMemo(() => {
    const customers = allCustomers || [];
    if (!search) return customers;
    const s = search.toLowerCase();
    return customers.filter(c =>
      c.name.toLowerCase().includes(s) || c.phone.includes(s) || c.customerId.includes(s)
    );
  }, [allCustomers, search]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const now = Date.now();
    const typedId = String(fd.get('customerId') ?? '').trim();
    const name = String(fd.get('name') ?? '').trim();
    const phone = String(fd.get('phone') ?? '').trim();
    const others = (allCustomers || []).filter(c => String(c.id) !== String(editingCustomer?.id));
    if (phone && others.some(c => (c.phone ?? '').trim() === phone)) return alert('ဤဖုန်းနံပါတ် ရှိနေပြီးဖြစ်သည်');
    if (typedId && others.some(c => (c.customerId ?? '').trim() === typedId)) return alert('ဤဝယ်သူ ID ရှိနေပြီးဖြစ်သည်');
    let customerId = typedId;
    if (!customerId && !editingCustomer) {
      const used = new Set(others.map(c => (c.customerId ?? '').trim()));
      let n = 2;
      customerId = 'CUST-' + String(now).slice(-6);
      while (used.has(customerId)) { customerId = 'CUST-' + String(now).slice(-6) + '-' + n; n += 1; }
    }
    if (!customerId && editingCustomer) customerId = editingCustomer.customerId;
    const data: Omit<Customer, 'id'> = {
      customerId,
      name,
      phone,
      points: editingCustomer ? editingCustomer.points : 0,
      totalSpent: editingCustomer ? editingCustomer.totalSpent : 0,
      createdAt: editingCustomer ? editingCustomer.createdAt : now,
    };
    if (editingCustomer?.id) {
      await db.customers.update(editingCustomer.id, data);
    } else {
      await db.customers.add(data);
    }
    setIsModalOpen(false);
    setEditingCustomer(null);
  };

  const deleteCustomer = async (customer: Customer) => {
    const all = await db.credits.toArray();
    const openCount = all.filter(c => ((customer.phone && c.customerPhone && c.customerPhone.trim() === customer.phone.trim()) || c.customerName === customer.name) && (c.status === 'open' || c.status === 'partial')).length;
    if (confirm('ဤဝယ်သူကို ဖျက်ရန် သေချာပါသလား? ဖွင့်ထားသော အကြွေး ' + openCount + ' ခု ရှိသည် — အကြွေးမှတ်တမ်းမှာ အမည်သာ ကျန်မည်။')) await db.customers.delete(customer.id!);
  };

  const closeModal = () => { setIsModalOpen(false); setEditingCustomer(null); };

  return (
    <div className="space-y-8">
      <div className="flex justify-between items-end">
        <div>
          <h1 className="font-display italic text-4xl mb-2" style={{ color: 'var(--ink)' }}>ဝယ်သူများ</h1>
          <p className="text-sm font-bold uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.7 }}>
            ဝယ်သူများနှင့် အမှတ်များကို စီမံခန့်ခွဲရန်
          </p>
        </div>
        <button
          onClick={() => { setEditingCustomer(null); setIsModalOpen(true); }}
          className="flex items-center gap-2 px-6 py-3 rounded-2xl text-sm font-black uppercase tracking-widest transition-all active:scale-95 shadow-lg"
          style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}
        >
          <Plus size={16} /> ဝယ်သူအသစ်
        </button>
      </div>

      <div className="relative">
        <Search className="absolute left-4 top-1/2 -translate-y-1/2" size={18} style={{ color: 'var(--ink-light)' }} />
        <input
          type="text"
          placeholder="အမည်၊ ဖုန်းနံပါတ် သို့မဟုတ် ID ဖြင့် ရှာဖွေပါ..."
          className="w-full rounded-2xl py-4 pl-12 pr-4 focus:outline-none shadow-sm"
          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
        {filteredCustomers.map(customer => (
          <div key={customer.id} className="p-6 rounded-3xl border shadow-sm"
            style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-start mb-5">
              <div className="w-12 h-12 rounded-2xl flex items-center justify-center font-black text-xl"
                style={{ background: 'var(--gold-dim)', color: 'var(--gold)' }}>
                {customer.name[0]}
              </div>
              <div className="flex gap-1">
                <button onClick={() => { setEditingCustomer(customer); setIsModalOpen(true); }}
                  className="p-2 rounded-xl opacity-40 hover:opacity-100 transition-opacity"
                  style={{ color: 'var(--ink)' }}>
                  <Edit2 size={15} />
                </button>
                <button onClick={() => deleteCustomer(customer)}
                  className="p-2 rounded-xl opacity-40 hover:opacity-100 transition-opacity text-red-400 hover:bg-red-50">
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
            <div className="mb-5">
              <div className="text-[9px] font-black uppercase tracking-widest mb-1" style={{ color: 'var(--gold)', opacity: 0.6 }}>
                ID: {customer.customerId}
              </div>
              <h3 className="font-display italic text-2xl mb-1" style={{ color: 'var(--ink)' }}>{customer.name}</h3>
              <div className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink2)' }}>
                <Phone size={13} />{customer.phone}
              </div>
            </div>
            {(() => {
              const matched = (allCredits || []).filter(c => (customer.phone && c.customerPhone && c.customerPhone.trim() === customer.phone.trim()) || c.customerName === customer.name);
              const remaining = matched.filter(c => c.status !== 'paid').reduce((s, c) => s + (c.total - c.paidAmount), 0);
              if (matched.length === 0) return null;
              return (
                <Link href="/credits" className="block pt-4 mt-4 border-t text-sm font-black" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
                  အကြွေးကျန်: {remaining.toLocaleString()} Ks →
                </Link>
              );
            })()}
            <div className="grid grid-cols-2 gap-4 pt-4 border-t" style={{ borderColor: 'var(--line)' }}>
              {loyaltyOn && (
              <div>
                <div className="text-[9px] font-black uppercase tracking-widest mb-1" style={{ color: 'var(--ink-light)' }}>
                  <Award size={11} className="inline mr-1" />ရမှတ်
                </div>
                <div className="font-mono font-black text-xl" style={{ color: 'var(--gold)' }}>{customer.points}</div>
              </div>
              )}
              <div>
                <div className="text-[9px] font-black uppercase tracking-widest mb-1" style={{ color: 'var(--ink-light)' }}>
                  <TrendingUp size={11} className="inline mr-1" />စုစုပေါင်း
                </div>
                <div className="font-mono font-black text-base" style={{ color: 'var(--ink)' }}>{customer.totalSpent.toLocaleString()} <span className="text-xs">Ks</span></div>
              </div>
            </div>
            {loyaltyOn && (
              <div className="pt-3 mt-4 border-t text-xs font-black" style={{ borderColor: 'var(--line)', color: 'var(--gold)' }}>
                {tierDisplay(effectiveTierSpend(customer), loyaltySettings)}
                <div className="text-[10px] font-bold mt-1" style={{ color: 'var(--ink-light)' }}>အဆင့်မှာ ရောက်ဖူးသော အမြင့်ဆုံး ဝယ်ယူငွေဖြင့် တွက်ပါသည်</div>
              </div>
            )}
          </div>
        ))}
      </div>

      {filteredCustomers.length === 0 && (
        search ? (
          <div className="py-20 text-center font-display italic text-2xl" style={{ opacity: 0.2 }}>"{search}" နှင့်ကိုက်ညီသော ဝယ်သူ မတွေ့ပါ</div>
        ) : (allCustomers || []).length === 0 ? (
          <div className="py-20 text-center space-y-4">
            <div className="font-display italic text-2xl" style={{ opacity: 0.2 }}>ဝယ်သူစာရင်း မရှိသေးပါ</div>
            <button onClick={() => { setEditingCustomer(null); setIsModalOpen(true); }}
              className="px-6 py-3 rounded-2xl text-sm font-black uppercase tracking-widest shadow-lg"
              style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}>
              + ဝယ်သူအသစ် ထည့်မည်
            </button>
          </div>
        ) : (
          <div className="py-20 text-center font-display italic text-2xl" style={{ opacity: 0.2 }}>ဝယ်သူ မတွေ့ပါ</div>
        )
      )}

      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="absolute inset-0 bg-black/50" onClick={closeModal} />
          <div className="relative w-full max-w-lg rounded-t-3xl sm:rounded-3xl p-6 md:p-8 shadow-2xl border"
            style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center mb-8">
              <h2 className="font-display italic text-2xl" style={{ color: 'var(--ink)' }}>
                {editingCustomer ? 'ဝယ်သူအချက်အလက်ပြင်ရန်' : 'ဝယ်သူအသစ်ထည့်ရန်'}
              </h2>
              <button onClick={closeModal} className="p-2 rounded-full hover:opacity-70" style={{ color: 'var(--ink)' }}>
                <X size={22} />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-5">
              {[
                { name: 'customerId', label: 'ဝယ်သူ ID (ဗလာထားလျှင် အလိုအလျောက် ပေးမည်)', placeholder: 'ဗလာထားလျှင် အလိုအလျောက် ပေးမည် (CUST-…)', val: editingCustomer?.customerId },
                { name: 'name', label: 'ဝယ်သူအမည်', placeholder: '', val: editingCustomer?.name },
                { name: 'phone', label: 'ဖုန်းနံပါတ်', placeholder: '09...', val: editingCustomer?.phone },
              ].map(f => (
                <div key={f.name}>
                  <label className="text-[9px] uppercase font-black tracking-widest mb-2 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>{f.label}</label>
                  <input name={f.name} defaultValue={f.val} required={f.name !== 'customerId'} readOnly={f.name === 'customerId' && !!editingCustomer} placeholder={f.placeholder}
                    className="w-full rounded-xl p-3 focus:outline-none"
                    style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
                </div>
              ))}
              {editingCustomer && (
                <div className="rounded-xl p-4 space-y-2" style={{ background: 'var(--card2)' }}>
                  <div className="flex justify-between text-sm"><span style={{ opacity: 0.6 }}>ရမှတ်</span><span className="font-mono font-black">{editingCustomer.points}</span></div>
                  <div className="flex justify-between text-sm"><span style={{ opacity: 0.6 }}>စုစုပေါင်း</span><span className="font-mono font-black">{editingCustomer.totalSpent.toLocaleString()} Ks</span></div>
                  <div className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>အမှတ်နှင့် စုစုပေါင်းမှာ ရောင်းအားမှ အလိုအလျောက် တွက်ပါသည်</div>
                </div>
              )}
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={closeModal}
                  className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border"
                  style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်တော့ပါ</button>
                <button type="submit"
                  className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs"
                  style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
                  {editingCustomer ? 'ပြင်ဆင်မှုသိမ်းမည်' : 'စာရင်းသွင်းမည်'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}