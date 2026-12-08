'use client';

import React, { useState } from 'react';
import { db, type Expense } from '@/lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import { Plus, Trash2, Search, DollarSign, Calendar, Tag, Briefcase, Home, Zap } from 'lucide-react';
import { format } from 'date-fns';

const CATEGORIES = [
  { id: 'salary',  label: 'လစာ',      icon: Briefcase, color: 'var(--gold)' },
  { id: 'rent',    label: 'အိမ်ငှားခ', icon: Home,      color: 'var(--purple)' },
  { id: 'utility', label: 'မီတာ/ရေ',  icon: Zap,       color: 'var(--gold-light)' },
  { id: 'other',   label: 'အထွေထွေ',  icon: Tag,       color: 'var(--ink-light)' },
] as const;

export default function ExpensesPage() {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState<string>('other');
  const [method, setMethod] = useState<'cash' | 'kpay' | 'card'>('cash');
  const [date, setDate] = useState(format(new Date(), 'yyyy-MM-dd'));

  const allExpenses = useLiveQuery(() => db.expenses.orderBy('date').reverse().toArray());

  const filteredExpenses = React.useMemo(() => {
    let f = allExpenses || [];
    if (search) f = f.filter(e => e.description.toLowerCase().includes(search.toLowerCase()));
    if (filterCategory !== 'all') f = f.filter(e => e.category === filterCategory);
    return f;
  }, [allExpenses, search, filterCategory]);

  const totalExpenses = React.useMemo(() =>
    filteredExpenses.reduce((s, e) => s + e.amount, 0), [filteredExpenses]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description || !amount) return;
    await db.expenses.add({
      description, amount: parseFloat(amount), category, method,
      date: new Date(date).getTime(), createdAt: Date.now(),
    });
    setDescription(''); setAmount(''); setCategory('other'); setMethod('cash');
    setIsModalOpen(false);
  };

  const handleDelete = async (id: string) => {
    if (confirm('ဤအသုံးစရိတ်ကို ဖျက်ရန် သေချာပါသလား?')) await db.expenses.delete(id);
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-end gap-4">
        <div>
          <h1 className="font-display italic text-4xl mb-2" style={{ color: 'var(--ink)' }}>အသုံးစရိတ်များ</h1>
          <p className="text-sm font-bold uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.7 }}>
            လုပ်ငန်းအသုံးစရိတ်များကို စီမံခန့်ခွဲရန်
          </p>
        </div>
        <button
          onClick={() => setIsModalOpen(true)}
          className="flex items-center gap-2 px-6 py-3 rounded-2xl text-sm font-black uppercase tracking-widest transition-all active:scale-95 shadow-lg"
          style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}
        >
          <Plus size={16} /> အသုံးစရိတ်ထည့်မည်
        </button>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="p-6 rounded-3xl border shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
          <div className="p-3 rounded-2xl w-fit mb-4" style={{ background: 'var(--gold-dim)' }}>
            <DollarSign size={22} style={{ color: 'var(--gold)' }} />
          </div>
          <div className="text-[9px] uppercase font-black tracking-widest mb-1" style={{ color: 'var(--gold)', opacity: 0.7 }}>
            စုစုပေါင်း အသုံးစရိတ်
          </div>
          <div className="text-3xl font-display italic" style={{ color: 'var(--ink)' }}>
            {totalExpenses.toLocaleString()} <span className="text-base">Ks</span>
          </div>
        </div>
        {CATEGORIES.slice(0, 2).map(cat => {
          const total = filteredExpenses.filter(e => e.category === cat.id).reduce((s, e) => s + e.amount, 0);
          return (
            <div key={cat.id} className="p-6 rounded-3xl border shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
              <div className="p-3 rounded-2xl w-fit mb-4" style={{ background: 'var(--gold-dim)' }}>
                <cat.icon size={22} style={{ color: cat.color }} />
              </div>
              <div className="text-[9px] uppercase font-black tracking-widest mb-1" style={{ color: 'var(--gold)', opacity: 0.7 }}>
                {cat.label} စုစုပေါင်း
              </div>
              <div className="text-3xl font-display italic" style={{ color: 'var(--ink)' }}>
                {total.toLocaleString()} <span className="text-base">Ks</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Filters */}
      <div className="flex flex-col md:flex-row gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2" size={18} style={{ color: 'var(--ink-light)' }} />
          <input type="text" placeholder="အသုံးစရိတ်ရှာဖွေရန်..."
            className="w-full rounded-2xl py-4 pl-12 pr-4 focus:outline-none shadow-sm"
            style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <div className="flex gap-2 flex-wrap">
          {[{ id: 'all', label: 'အားလုံး', icon: null }, ...CATEGORIES].map(cat => (
            <button key={cat.id} onClick={() => setFilterCategory(cat.id)}
              className="px-4 py-3 rounded-xl font-black uppercase tracking-widest text-[10px] transition-all border"
              style={filterCategory === cat.id
                ? { background: 'var(--ink)', color: 'var(--bg)', borderColor: 'var(--ink)' }
                : { background: 'var(--card)', borderColor: 'var(--line)', color: 'var(--ink2)' }}>
              {cat.label}
            </button>
          ))}
        </div>
      </div>

      {/* List */}
      <div className="rounded-3xl border overflow-hidden shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
        <div>
          {filteredExpenses.map(expense => {
            const cat = CATEGORIES.find(c => c.id === expense.category);
            return (
              <div key={expense.id} className="p-6 flex items-center justify-between border-b group"
                style={{ borderColor: 'var(--line)' }}>
                <div className="flex items-center gap-5">
                  <div className="w-12 h-12 rounded-2xl flex items-center justify-center" style={{ background: 'var(--gold-dim)' }}>
                    {cat && <cat.icon size={20} style={{ color: cat.color }} />}
                  </div>
                  <div>
                    <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>{expense.description}</div>
                    <div className="flex items-center gap-3 mt-1">
                      <div className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--ink-light)' }}>
                        {format(expense.date, 'MMM d, yyyy')}
                      </div>
                      <div className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.6 }}>
                        {cat?.label}
                      </div>
                      <div className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--ink-light)' }}>
                        {expense.method === 'kpay' ? 'KPay' : expense.method === 'card' ? 'ကတ်' : 'ငွေသား'}
                      </div>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-5">
                  <div className="font-mono font-black text-lg text-red-500">
                    -{expense.amount.toLocaleString()} Ks
                  </div>
                  <button onClick={() => expense.id && handleDelete(expense.id)}
                    className="p-2 text-red-400 hover:bg-red-50 rounded-xl transition-all opacity-0 group-hover:opacity-100">
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            );
          })}
          {filteredExpenses.length === 0 && (
            <div className="py-20 text-center font-display italic text-2xl" style={{ opacity: 0.2 }}>
              {search ? (
                <span>"{search}" နှင့်ကိုက်ညီသော အသုံးစရိတ် မတွေ့ပါ</span>
              ) : (allExpenses || []).length === 0 ? (
                <span>အသုံးစရိတ်မှတ်တမ်း မရှိသေးပါ</span>
              ) : (
                <span>အသုံးစရိတ် မတွေ့ပါ</span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="absolute inset-0 bg-black/50" onClick={() => setIsModalOpen(false)} />
          <div className="relative w-full max-w-md rounded-t-3xl sm:rounded-3xl p-6 md:p-8 shadow-2xl border"
            style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <h2 className="font-display italic text-2xl mb-6" style={{ color: 'var(--ink)' }}>
              အသုံးစရိတ်အသစ်ထည့်ရန်
            </h2>
            <form onSubmit={handleAdd} className="space-y-5">
              <div>
                <label className="text-[9px] uppercase font-black tracking-widest mb-2 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အကြောင်းအရာ</label>
                <input type="text" required placeholder="ဥပမာ- ဆိုင်လခ၊ ဝန်ထမ်းလစာ"
                  className="w-full rounded-xl py-3 px-4 focus:outline-none"
                  style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
                  value={description} onChange={e => setDescription(e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-[9px] uppercase font-black tracking-widest mb-2 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပမာဏ (Ks)</label>
                  <input type="number" step="1" required placeholder="0"
                    className="w-full rounded-xl py-3 px-4 font-mono font-black focus:outline-none"
                    style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
                    value={amount} onChange={e => setAmount(e.target.value)} />
                </div>
                <div>
                  <label className="text-[9px] uppercase font-black tracking-widest mb-2 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ရက်စွဲ</label>
                  <div className="relative">
                    <Calendar className="absolute left-3 top-1/2 -translate-y-1/2" size={15} style={{ color: 'var(--ink-light)' }} />
                    <input type="date" required
                      className="w-full rounded-xl py-3 pl-9 pr-3 text-sm focus:outline-none"
                      style={{ background: 'var(--card2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
                      value={date} onChange={e => setDate(e.target.value)} />
                  </div>
                </div>
              </div>
              <div>
                <label className="text-[9px] uppercase font-black tracking-widest mb-2 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အမျိုးအစား</label>
                <div className="grid grid-cols-2 gap-2">
                  {CATEGORIES.map(cat => (
                    <button key={cat.id} type="button" onClick={() => setCategory(cat.id)}
                      className="flex items-center gap-2 p-3 rounded-xl border transition-all text-left"
                      style={category === cat.id
                        ? { background: 'var(--ink)', borderColor: 'var(--ink)', color: 'var(--gold-pale)' }
                        : { background: 'var(--card2)', borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                      <cat.icon size={15} />
                      <span className="text-[10px] font-black uppercase tracking-widest">{cat.label}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="text-[9px] uppercase font-black tracking-widest mb-2 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပေးချေမှုနည်းလမ်း</label>
                <div className="grid grid-cols-3 gap-2">
                  {([['cash', 'ငွေသား'], ['kpay', 'KPay'], ['card', 'ကတ်']] as const).map(([id, label]) => (
                    <button key={id} type="button" onClick={() => setMethod(id)}
                      className="py-2.5 rounded-xl border text-xs font-bold transition-all"
                      style={method === id
                        ? { background: 'var(--ink)', borderColor: 'var(--ink)', color: 'var(--gold-pale)' }
                        : { background: 'var(--card2)', borderColor: 'var(--line)', color: 'var(--ink2)' }}>
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] font-bold mt-1.5" style={{ color: 'var(--ink-light)' }}>ငွေသားဖြင့်သာ ပေးချေသော အသုံးစရိတ်ကို Cash Session တွင် ရေတွက်သည်။</p>
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setIsModalOpen(false)}
                  className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border"
                  style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်တော့ပါ</button>
                <button type="submit"
                  className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs"
                  style={{ background: 'var(--gold)', color: 'var(--ink)' }}>သိမ်းဆည်းမည်</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}