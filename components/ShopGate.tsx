'use client';

// Shop entry gate (v2.5, sections 3.1, 5.6, 7.1-7.3 as amended by
// DQ-8: sign-in is MANDATORY). Renders ONLY when there is no staff
// session (AppLayout gates on it). A never-signed-in device sees
// nothing but the shop entry screen: no shop data, no old PIN login,
// no bypass. Email + password ONLY — no Google anywhere.
import React, { useState, useEffect, useCallback } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/lib/db';
import { useAuth } from '@/hooks/use-auth';
import { isFirebaseConfigured } from '@/lib/firebase';
import { photoSrc } from '@/lib/cloudinary';
import { Eye, EyeOff } from 'lucide-react';

const inputCls = 'w-full rounded-xl py-3 px-4 text-sm focus:outline-none focus:ring-2 font-bold';
const btnCls = 'w-full py-3.5 rounded-xl font-black uppercase tracking-widest text-xs transition-colors';

function VerifyReminder() {
  const { shop, sendVerificationEmail } = useAuth();
  const [dismissed, setDismissed] = useState(false);
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    setDismissed(false);
    setSent(false);
    try {
      if (shop && window.localStorage.getItem('st-pos:verify-dismissed:' + shop.uid)) setDismissed(true);
    } catch { /* ignore */ }
  }, [shop ? shop.uid : null]);
  if (!shop || shop.emailVerified || dismissed) return null;
  return (
    <div className="rounded-2xl p-4 text-xs font-bold leading-relaxed" style={{ background: 'rgba(197,162,74,0.12)', border: '1px solid rgba(197,162,74,0.35)', color: 'var(--ink)' }}>
      <div className="mb-1">Email အတည်ပြုခြင်း မပြီးသေးပါ — အကောင့်ကို ဆက်သုံးနိုင်သည်။</div>
      <div className="flex gap-2 mt-2">
        <button
          onClick={async () => { setSending(true); const r = await sendVerificationEmail(); setSending(false); if (r.ok) setSent(true); }}
          disabled={sending}
          className="px-3 py-2 rounded-lg font-black text-[10px] uppercase tracking-widest disabled:opacity-40"
          style={{ background: 'var(--gold)', color: '#1a0a00' }}
        >
          {sent ? 'ပို့ပြီးပါပြီ' : sending ? 'ပို့နေသည်…' : 'အတည်ပြုစာ ပြန်ပို့မည်'}
        </button>
        <button
          onClick={() => { try { if (shop) window.localStorage.setItem('st-pos:verify-dismissed:' + shop.uid, '1'); } catch { /* ignore */ } setDismissed(true); }}
          className="px-3 py-2 rounded-lg font-black text-[10px] uppercase tracking-widest"
          style={{ border: '1px solid var(--line)', color: 'var(--ink2)' }}
        >
          နောက်မှ
        </button>
      </div>
    </div>
  );
}

function EntryScreen() {
  const { signInShop, signUpShop, sendResetEmail, refreshShop } = useAuth();
  const [mode, setMode] = useState<'signin' | 'signup' | 'forgot'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [shopName, setShopName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const configured = isFirebaseConfigured();
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!email.trim()) { setError('Email ဖြည့်ပါ'); return; }
    if (mode === 'forgot') {
      setBusy(true);
      const r = await sendResetEmail(email);
      setBusy(false);
      if (r.ok) setNotice('Password ပြန်သတ်မှတ်ရန် လင့်ခ် Email သို့ ပို့ပြီးပါပြီ။');
      else setError(r.error || 'ပို့၍ မရပါ');
      return;
    }
    if (!password) { setError('Password ဖြည့်ပါ'); return; }
    if (mode === 'signup') {
      if (!shopName.trim()) { setError('ဆိုင်အမည် ဖြည့်ပါ'); return; }
      if (password.length < 8) { setError('Password အနည်းဆုံး ၈ လုံး ဖြစ်ရမည်။'); return; }
      if (password !== confirmPassword) { setError('Password မကိုက်ညီပါ'); return; }
      setBusy(true);
      const r = await signUpShop(email, password, shopName);
      setBusy(false);
      if (!r.ok) setError(r.error || 'အကောင့် ဖွင့်၍ မရပါ');
      return;
    }
    setBusy(true);
    const r = await signInShop(email, password);
    setBusy(false);
    if (!r.ok) setError(r.error || 'ဝင်ရောက်၍ မရပါ');
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-8" style={{ backgroundColor: 'var(--bg)' }}>
      <div className="w-full max-w-sm space-y-4">
        <div className="text-center">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg mb-3" style={{ background: 'linear-gradient(135deg, rgba(107,33,168,0.85), rgba(88,28,135,0.9))', border: '1px solid rgba(197,168,112,0.3)' }}>
            <span className="text-[8px] font-black uppercase tracking-[0.15em] leading-none" style={{ color: 'rgba(212,180,120,0.95)' }}>Shine Thit</span>
            <span className="text-[7px] font-bold uppercase tracking-widest leading-none" style={{ color: 'rgba(212,180,120,0.7)' }}>Shop Mgmt</span>
          </div>
          <h1 className="font-display italic text-2xl font-black" style={{ color: 'var(--ink)' }}>ဆိုင်အကောင့် ဝင်ရန်</h1>
          <p className="text-[10px] font-bold opacity-50 mt-1" style={{ color: 'var(--ink2)' }}>
            {mode === 'signup' ? 'အကောင့်အသစ် ဖွင့်ပြီး Cloud Sync စတင်မည်' : mode === 'forgot' ? 'Password ပြန်သတ်မှတ်ရန် Email ပို့မည်' : 'ဆိုင်အကောင့်ဖြင့် ဝင်မှ အက်ပ်ကို သုံးနိုင်မည်'}
          </p>
          <p className="text-[10px] font-bold opacity-50 mt-1" style={{ color: 'var(--ink2)' }}>
            အဆင့် ၁ — ဆိုင်အကောင့် ဝင်ပါ။ အဆင့် ၂ — ဝန်ထမ်း + PIN ထည့်ပါ။ ပြီးမှ နေ့စဉ် PIN ဖြင့်သာ ဝင်ရမည်။
          </p>
        </div>
        {!configured && (
          <div className="rounded-2xl p-4 text-xs font-bold leading-relaxed" style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.3)', color: 'var(--ink)' }}>
            Cloud ဆက်တင် မပြီးသေးပါ — Vercel env vars များ ထည့်ပြီးမှ ပြန်စမ်းပါ။
            <button onClick={() => { void refreshShop(); }} className="block mt-2 px-3 py-2 rounded-lg font-black text-[10px] uppercase tracking-widest" style={{ background: 'var(--ink)', color: 'var(--gold-pale)' }}>ပြန်စစ်မည်</button>
          </div>
        )}
        {!online && (
          <div className="rounded-2xl p-4 text-xs font-bold leading-relaxed" style={{ background: 'rgba(197,162,74,0.12)', border: '1px solid rgba(197,162,74,0.35)', color: 'var(--ink)' }}>
            အင်တာနက် မရှိပါ — ပထမဆုံး ဝင်ရောက်မှုအတွက် အင်တာနက် လိုအပ်သည်။
          </div>
        )}
        <form onSubmit={submit} className="rounded-3xl p-6 space-y-4 shadow-sm" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--line)' }}>
          {mode === 'signup' && (
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-2 block" style={{ color: 'var(--ink-light)' }}>ဆိုင်အမည်</label>
              <input className={inputCls} style={{ background: 'var(--card2)', color: 'var(--ink)' }} value={shopName} onChange={e => setShopName(e.target.value)} placeholder="ဥပမာ Shine Thit Shop" />
            </div>
          )}
          <div>
            <label className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-2 block" style={{ color: 'var(--ink-light)' }}>Email</label>
            <input className={inputCls} style={{ background: 'var(--card2)', color: 'var(--ink)' }} type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="shop@example.com" />
          </div>
          {mode !== 'forgot' && (
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-2 block" style={{ color: 'var(--ink-light)' }}>Password</label>
              <input className={inputCls} style={{ background: 'var(--card2)', color: 'var(--ink)' }} type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} placeholder="••••••••" />
              {mode === 'signup' && (
                <p className="text-[10px] font-bold opacity-50 mt-1" style={{ color: 'var(--ink2)' }}>စကားဝှက် အနည်းဆုံး ၈ လုံး</p>
              )}
            </div>
          )}
          {mode === 'signup' && (
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-2 block" style={{ color: 'var(--ink-light)' }}>Password ထပ်ရိုက်</label>
              <input className={inputCls} style={{ background: 'var(--card2)', color: 'var(--ink)' }} type="password" autoComplete="new-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} placeholder="••••••••" />
            </div>
          )}
          {error && <p className="text-xs font-bold text-red-500">{error}</p>}
          {notice && <p className="text-xs font-bold text-emerald-600">{notice}</p>}
          <button type="submit" disabled={busy || !configured} className={btnCls} style={{ background: 'var(--gold)', color: '#1a0a00', opacity: busy || !configured ? 0.5 : 1 }}>
            {busy ? 'လုပ်ဆောင်နေသည်…' : mode === 'signup' ? 'အကောင့် ဖွင့်မည်' : mode === 'forgot' ? 'Email ပို့မည်' : 'ဝင်မည်'}
          </button>
          <div className="flex items-center justify-between text-[11px] font-bold" style={{ color: 'var(--ink2)' }}>
            {mode === 'signin' && (
              <React.Fragment>
                <button type="button" onClick={() => { setMode('forgot'); setError(null); setNotice(null); }}>Password မေ့သွားလား?</button>
                <button type="button" onClick={() => { setMode('signup'); setError(null); setNotice(null); }}>အကောင့်အသစ် ဖွင့်မည်</button>
              </React.Fragment>
            )}
            {mode !== 'signin' && (
              <button type="button" onClick={() => { setMode('signin'); setError(null); setNotice(null); }}>ဝင်ရောက်မှု စာမျက်နှာသို့ ပြန်သွားမည်</button>
            )}
          </div>
        </form>
        <p className="text-center text-[9px] font-bold opacity-40 leading-relaxed" style={{ color: 'var(--ink-light)' }}>
          ဝင်ရောက်ပြီးမှ ဝန်ထမ်းရွေးပြီး ၈ လုံး PIN ဖြင့် ဆက်ဝင်ရမည်။ ဒေတာများသည် စက်တွင်းတွင် အဓိက သိမ်းဆည်းထားပြီး အင်တာနက်ရလျှင် Cloud သို့ ပို့ဆောင်သည်။
        </p>
      </div>
    </div>
  );
}

function PinPad({ disabled, onComplete }: { disabled: boolean; onComplete: (pin: string) => void }) {
  const [digits, setDigits] = useState('');
  const press = (d: string) => {
    if (disabled) return;
    const next = (digits + d).slice(0, 8);
    setDigits(next);
    if (next.length === 8) {
      onComplete(next);
      setDigits('');
    }
  };
  const backspace = () => { if (!disabled) setDigits(digits.slice(0, -1)); };
  const clear = () => { if (!disabled) setDigits(''); };
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'back'];
  return (
    <div>
      <div className="flex justify-center gap-2 mb-5">
        {[0, 1, 2, 3, 4, 5, 6, 7].map(i => (
          <div key={i} className="w-3.5 h-3.5 rounded-full border-2" style={{ borderColor: 'var(--gold)', background: i < digits.length ? 'var(--gold)' : 'transparent' }} />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {keys.map((k, i) => {
          if (k === '') return <div key={i} />;
          if (k === 'back') {
            return (
              <button key={i} type="button" onClick={backspace} disabled={disabled} className="py-3.5 rounded-xl font-black text-sm disabled:opacity-30" style={{ background: 'var(--card2)', color: 'var(--ink)' }}>⌫</button>
            );
          }
          return (
            <button key={i} type="button" onClick={() => press(k)} disabled={disabled} className="py-3.5 rounded-xl font-black text-lg disabled:opacity-30" style={{ background: 'var(--card2)', color: 'var(--ink)' }}>{k}</button>
          );
        })}
      </div>
      <button type="button" onClick={clear} disabled={disabled || digits.length === 0} className="w-full mt-2 py-2 text-[10px] font-black uppercase tracking-widest disabled:opacity-30" style={{ color: 'var(--ink-light)' }}>ပြန်ဖျက်မည်</button>
    </div>
  );
}

function StaffPicker() {
  const { shop, shopState, staffList, selectStaff, signOutShop } = useAuth();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const settings = useLiveQuery(() => db.settings.toCollection().first());
  const activeStaff = staffList.filter(u => u.active);
  const selected = activeStaff.find(u => u.staffId === selectedId) || null;

  useEffect(() => {
    if (!selected) return;
    if (!selected.lockedUntil || selected.lockedUntil <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [selected ? selected.staffId : null, selected ? selected.lockedUntil : null]);

  const lockedUntil = selected?.lockedUntil || 0;
  const locked = lockedUntil > now;
  const remainingSec = locked ? Math.ceil((lockedUntil - now) / 1000) : 0;
  const remainingText = locked ? Math.floor(remainingSec / 60) + ':' + String(remainingSec % 60).padStart(2, '0') : '';
  const logoSrc = photoSrc(settings?.shopLogoUrl, settings?.shopLogo);

  const handleComplete = async (pin: string) => {
    if (!selected || busy) return;
    setBusy(true);
    setMsg(null);
    const r = await selectStaff(selected.staffId || '', pin);
    setBusy(false);
    if (!r.ok) {
      if (r.lockedUntil) setMsg('သော့ခတ်ထားသည် — Master Admin မှ သော့ဖွင့်နိုင်သည်။');
      else if (typeof r.failures === 'number') setMsg('PIN မမှန်ပါ (' + r.failures + '/5) — ၅ ကြိမ်မှားလျှင် ၅ မိနစ် သော့ခတ်မည်။');
      else setMsg(r.error || 'PIN မမှန်ပါ');
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-8" style={{ backgroundColor: 'var(--bg)' }}>
      <div className="w-full max-w-sm space-y-4">
        <div className="text-center">
          {logoSrc ? (
            <img src={logoSrc} alt="" data-fallback={settings?.shopLogo || ''} onError={e => { const t = e.currentTarget; const fb = t.getAttribute('data-fallback'); if (fb && t.src !== fb) t.src = fb; }} className="w-14 h-14 rounded-2xl object-cover mx-auto mb-3" style={{ border: '1px solid var(--gold-border)' }} />
          ) : (
            <div className="w-14 h-14 rounded-2xl mx-auto mb-3 flex items-center justify-center font-black text-lg" style={{ background: 'linear-gradient(135deg, var(--gold-dim), var(--purple-dim))', color: 'var(--gold)' }}>
              {(settings?.shopName || shop?.email || 'S')[0]?.toUpperCase()}
            </div>
          )}
          <h1 className="font-display italic text-2xl font-black" style={{ color: 'var(--ink)' }}>{settings?.shopName || shop?.email || 'ဆိုင်'}</h1>
          <p className="text-[10px] font-bold opacity-50 mt-1" style={{ color: 'var(--ink2)' }}>
            {shopState === 'cached-offline' ? 'အင်တာနက် မရှိပါ — စက်တွင်း PIN ဖြင့် ဝင်နေသည်' : 'ဝန်ထမ်းရွေးပြီး PIN ရိုက်ပါ'}
          </p>
        </div>
        <VerifyReminder />
        <div className="rounded-3xl p-6 space-y-4 shadow-sm" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--line)' }}>
          <div className="grid grid-cols-2 gap-2">
            {activeStaff.map(u => (
              <button key={u.id} type="button" onClick={() => { setSelectedId(u.staffId || null); setMsg(null); }}
                className="p-3 rounded-2xl border-2 text-left transition-colors"
                style={selectedId === u.staffId ? { borderColor: 'var(--gold)', background: 'rgba(197,162,74,0.08)' } : { borderColor: 'var(--line)' }}>
                <div className="font-black text-sm truncate" style={{ color: 'var(--ink)' }}>{u.username}</div>
                <div className="text-[9px] font-bold uppercase tracking-widest opacity-50" style={{ color: 'var(--ink-light)' }}>{u.role}</div>
              </button>
            ))}
          </div>
          {activeStaff.length === 0 && (
            <p className="text-xs font-bold opacity-50 text-center" style={{ color: 'var(--ink2)' }}>ဝန်ထမ်းအားလုံး အသုံးမပြုပါ ဖြစ်နေသည် — ဆိုင်အကောင့်မှ ထွက်၍ Admin ဖြင့် ပြန်ဝင်ပါ။</p>
          )}
          {selected && (
            <div>
              <p className="text-center text-xs font-black mb-3" style={{ color: 'var(--ink)' }}>{selected.username} — PIN ၈ လုံး ရိုက်ပါ</p>
              {locked ? (
                <p className="text-center text-xs font-bold text-red-500 mb-3">သော့ခတ်ထားသည် — {remainingText} အတွင်း ပြန်ကြိုးစားနိုင်မည်။ Master Admin မှ သော့ဖွင့်နိုင်သည်။</p>
              ) : (
                <PinPad disabled={busy} onComplete={handleComplete} />
              )}
              {locked && (<p className="text-center text-[10px] font-bold opacity-60 mt-2" style={{ color: 'var(--ink2)' }}>Admin ဖြင့် ဝင်ရန် အောက်က ဆိုင်အကောင့် ပြောင်းမည် ကို နှိပ်ပါ။</p>)}
              {msg && <p className="text-center text-xs font-bold text-red-500 mt-2">{msg}</p>}
            </div>
          )}
          {!selected && activeStaff.length > 0 && (
            <p className="text-center text-[10px] font-bold opacity-40" style={{ color: 'var(--ink-light)' }}>ဝန်ထမ်းတစ်ဦး ရွေးပါ</p>
          )}
        </div>
        <button onClick={() => { void signOutShop(); }} className="w-full text-center text-[11px] font-bold" style={{ color: 'var(--ink-light)' }}>
          ဆိုင်အကောင့် ပြောင်းမည် (ထွက်မည်)
        </button>
      </div>
    </div>
  );
}

function CreateFirstStaff() {
  const { shop, shopState, staffSnapshotReceived, selectStaff, selectProvisional, signOutShop } = useAuth();
  const provisionalNotReady = shopState !== 'cached-offline' && !staffSnapshotReceived;
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [showConfirmPin, setShowConfirmPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!username.trim()) { setError('အမည် ဖြည့်ပါ'); return; }
    if (pin.length !== 8 || pin.split('').some(ch => ch < '0' || ch > '9')) { setError('PIN ၈ လုံး တိတိ (ဂဏန်းသာ) ဖြစ်ရမည်'); return; }
    if (pin !== confirmPin) { setError('PIN မကိုက်ညီပါ'); return; }
    setBusy(true);
    try {
      const syncMod = await import('@/lib/sync');
      const r = await syncMod.createStaffMember({ username: username.trim(), pin, role: 'admin', permissions: ['pos', 'view_reports', 'edit_inventory', 'manage_users', 'view_costs', 'apply_discount', 'delete_sales', 'manage_credits', 'manage_expenses'] });
      if (!r.ok) { setError(r.error || 'ထည့်၍ မရပါ'); setBusy(false); return; }
      const login = await selectStaff(r.staffId || '', pin);
      if (!login.ok) setError('ဝန်ထမ်း ထည့်ပြီးပါပြီ — PIN ဖြင့် ပြန်ဝင်ပါ။');
    } catch {
      setError('ထည့်၍ မရပါ — ပြန်ကြိုးစားပါ။');
    }
    setBusy(false);
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-8" style={{ backgroundColor: 'var(--bg)' }}>
      <div className="w-full max-w-sm space-y-4">
        <div className="text-center">
          <h1 className="font-display italic text-2xl font-black" style={{ color: 'var(--ink)' }}>ပထမဆုံး ဝန်ထမ်း ထည့်မည်</h1>
          <p className="text-[10px] font-bold opacity-50 mt-1 leading-relaxed" style={{ color: 'var(--ink2)' }}>
            {shop?.email} အတွက် Master Admin တစ်ဦး ထည့်ပါ။ ဤဝန်ထမ်းက အရာအားလုံး လုပ်နိုင်ပြီး နောက်ဝန်ထမ်းများကို စီမံနိုင်မည်။
          </p>
        </div>
        <VerifyReminder />
        <form onSubmit={submit} className="rounded-3xl p-6 space-y-4 shadow-sm" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--line)' }}>
          <div>
            <label className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-2 block" style={{ color: 'var(--ink-light)' }}>အမည်</label>
            <input className={inputCls} style={{ background: 'var(--card2)', color: 'var(--ink)' }} value={username} onChange={e => setUsername(e.target.value)} placeholder="ဥပမာ မောင်မောင်" />
          </div>
          <div>
            <label className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-2 block" style={{ color: 'var(--ink-light)' }}>PIN (၈ လုံး)</label>
            <div className="relative">
              <input className={inputCls} style={{ background: 'var(--card2)', color: 'var(--ink)' }} type={showPin ? 'text' : 'password'} inputMode="numeric" maxLength={8} value={pin} onChange={e => setPin(e.target.value)} placeholder="••••••••" />
              <button type="button" onClick={() => setShowPin(v => !v)} className="absolute right-3 top-1/2 -translate-y-1/2" aria-label={showPin ? 'PIN ဖျောက်မည်' : 'PIN ပြမည်'} style={{ color: 'var(--ink-light)' }}>{showPin ? <EyeOff size={16} /> : <Eye size={16} />}</button>
            </div>
          </div>
          <div>
            <label className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-2 block" style={{ color: 'var(--ink-light)' }}>PIN ထပ်ရိုက်</label>
            <div className="relative">
              <input className={inputCls} style={{ background: 'var(--card2)', color: 'var(--ink)' }} type={showConfirmPin ? 'text' : 'password'} inputMode="numeric" maxLength={8} value={confirmPin} onChange={e => setConfirmPin(e.target.value)} placeholder="••••••••" />
              <button type="button" onClick={() => setShowConfirmPin(v => !v)} className="absolute right-3 top-1/2 -translate-y-1/2" aria-label={showConfirmPin ? 'PIN ဖျောက်မည်' : 'PIN ပြမည်'} style={{ color: 'var(--ink-light)' }}>{showConfirmPin ? <EyeOff size={16} /> : <Eye size={16} />}</button>
            </div>
          </div>
          {error && <p className="text-xs font-bold text-red-500">{error}</p>}
          <button type="submit" disabled={busy} className={btnCls} style={{ background: 'var(--gold)', color: '#1a0a00', opacity: busy ? 0.5 : 1 }}>
            {busy ? 'လုပ်ဆောင်နေသည်…' : 'ဝန်ထမ်း ထည့်ပြီး ဝင်မည်'}
          </button>
        </form>
        <button onClick={() => { void selectProvisional(); }} disabled={provisionalNotReady} className="w-full py-3 rounded-xl font-black uppercase tracking-widest text-xs disabled:opacity-40" style={{ border: '1px solid var(--line)', color: 'var(--ink2)' }}>
          ဝန်ထမ်း မထည့်ဘဲ ဆိုင်ပိုင်ရှင်အဖြစ် ဆက်မည်
        </button>
        {provisionalNotReady && (<p className="text-center text-[10px] font-bold opacity-50" style={{ color: 'var(--ink2)' }}>စစ်ဆေးနေသည်...</p>)}
        <button onClick={() => { void signOutShop(); }} className="w-full text-center text-[11px] font-bold" style={{ color: 'var(--ink-light)' }}>
          ဆိုင်အကောင့် ပြောင်းမည် (ထွက်မည်)
        </button>
      </div>
    </div>
  );
}

export function BindingScreen({ onDone }: { onDone: () => void }) {
  const { shop, shopDocState, uploadState, setUploadState, triggerUpload } = useAuth();
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  const [remoteHasData, setRemoteHasData] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const syncMod = await import('@/lib/sync');
        const c = await syncMod.countLocalRows();
        if (!cancelled) setCounts(c);
        if (shop) {
          const probe = await syncMod.probeShopHasData(shop.uid);
          if (!cancelled) setRemoteHasData(probe.hasStaff || probe.hasBusinessData);
        }
      } catch { /* counts stay null; the buttons still work */ }
    })();
    return () => { cancelled = true; };
  }, [shop ? shop.uid : null]);

  const localTotal = counts ? Object.values(counts).reduce((s, n) => s + n, 0) : 0;

  const runUpload = async () => {
    setBusy(true);
    setError(null);
    try {
      const syncMod = await import('@/lib/sync');
      if (shop) {
        // Section 3.1 orphan-account recovery retry: re-create the shop
        // doc first if it is missing, before uploading any rows.
        await syncMod.ensureShopDoc(shop.uid, shop.shopName || shop.email, shop.email);
        await syncMod.uploadLocalData(shop.uid, (done, total) => setProgress({ done, total }));
      }
      setUploadState('done');
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload လုပ်၍ မရပါ');
    }
    setBusy(false);
  };

  // Download path (section 5.6 step 6): when the shop already has
  // cloud data, the primary action downloads instead of uploading.
  // The backfill upload is NOT run; local legacy rows are untouched
  // by removals and coexist. Listeners already pull cloud data, so
  // dismissing is enough — the cloud data arrives on its own.
  const chooseDownload = async () => {
    setBusy(true);
    setError(null);
    try {
      if (shop) {
        const syncMod = await import('@/lib/sync');
        const probe = await syncMod.probeShopHasData(shop.uid);
        if (!probe.hasShopDoc) {
          await syncMod.ensureShopDoc(shop.uid, shop.shopName || shop.email, shop.email);
        }
      }
      setUploadState('later');
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download လုပ်၍ မရပါ');
    }
    setBusy(false);
  };

  const chooseLater = () => {
    setUploadState('later');
    onDone();
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-8" style={{ backgroundColor: 'var(--bg)' }}>
      <div className="w-full max-w-sm space-y-4">
        <div className="text-center">
          <h1 className="font-display italic text-2xl font-black" style={{ color: 'var(--ink)' }}>Cloud ချိတ်ဆက်မှု</h1>
          <p className="text-[10px] font-bold opacity-50 mt-1 leading-relaxed" style={{ color: 'var(--ink2)' }}>
            {shop?.email} — စက်တွင်းဒေတာနှင့် Cloud ဒေတာကို ချိတ်ဆက်မည်။
          </p>
        </div>
        <div className="rounded-3xl p-6 space-y-4 shadow-sm" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--line)' }}>
          <div className="flex items-center justify-between text-sm font-black" style={{ color: 'var(--ink)' }}>
            <span>စက်တွင်း မှတ်တမ်းများ</span>
            <span className="font-mono">{counts ? localTotal.toLocaleString() : '…'}</span>
          </div>
          <div className="flex items-center justify-between text-sm font-black" style={{ color: 'var(--ink)' }}>
            <span>Cloud တွင် ဒေတာ</span>
            <span className="font-mono">{remoteHasData ? 'ရှိသည်' : shopDocState === 'missing' ? 'မရှိသေးပါ' : 'စစ်ဆေးနေသည်…'}</span>
          </div>
          {counts !== null && localTotal === 0 && !remoteHasData && shopDocState === 'missing' && (
            <p className="text-[11px] font-bold leading-relaxed" style={{ color: 'var(--ink2)' }}>ဆိုင်အသစ်ဖြစ်သည် — ဒေတာ မရှိသေးပါ။ ဆက်သွားနိုင်ပါသည်။</p>
          )}
          {remoteHasData && localTotal > 0 && (
            <p className="text-[11px] font-bold leading-relaxed p-3 rounded-xl" style={{ background: 'rgba(197,162,74,0.12)', border: '1px solid rgba(197,162,74,0.35)', color: 'var(--ink)' }}>
              Cloud တွင် ဒေတာ ရှိနေပြီး ဤစက်တွင်လည်း ဒေတာ ရှိသည်။ Download ကို ရွေးလျှင် Cloud ဒေတာကို သုံးမည် — စက်တွင်းဒေတာကို မတင်ပါ။ စက်တွင်းမှတ်တမ်းများသည် စက်တွင် ကျန်နေပြီး Cloud နှင့် ကွဲလွဲလျှင် အသစ်ဆုံးအချိန်ဖြင့် ဆုံးဖြတ်မည်။
            </p>
          )}
          {progress && (
            <p className="text-xs font-bold text-center" style={{ color: 'var(--ink2)' }}>ပို့နေသည်… {progress.done}/{progress.total}</p>
          )}
          {error && <p className="text-xs font-bold text-red-500">{error}</p>}
          {remoteHasData && localTotal > 0 ? (
            <React.Fragment>
              <button onClick={() => { void chooseDownload(); }} disabled={busy} className={btnCls} style={{ background: 'var(--gold)', color: '#1a0a00', opacity: busy ? 0.5 : 1 }}>
                {busy ? 'လုပ်ဆောင်နေသည်…' : 'Download လုပ်မည် — Cloud ဒေတာကို သုံးမည်, စက်တွင်းဒေတာ မတင်ပါ'}
              </button>
              <button onClick={() => { void runUpload(); }} disabled={busy} className={btnCls} style={{ border: '1px solid var(--line)', color: 'var(--ink2)', opacity: busy ? 0.5 : 1 }}>
                {busy ? 'ပို့နေသည်…' : 'စက်တွင်းဒေတာကိုပါ Upload လုပ်မည်'}
              </button>
            </React.Fragment>
          ) : (
            <React.Fragment>
              <button onClick={() => { void runUpload(); }} disabled={busy} className={btnCls} style={{ background: 'var(--gold)', color: '#1a0a00', opacity: busy ? 0.5 : 1 }}>
                {busy ? 'ပို့နေသည်…' : 'Upload လုပ်မည်'}
              </button>
              <button onClick={chooseLater} disabled={busy} className={btnCls} style={{ border: '1px solid var(--line)', color: 'var(--ink2)', opacity: busy ? 0.5 : 1 }}>
                နောက်မှ Upload လုပ်မည်
              </button>
            </React.Fragment>
          )}
          {remoteHasData && localTotal > 0 ? (
            <p className="text-[9px] font-bold opacity-40 leading-relaxed text-center" style={{ color: 'var(--ink-light)' }}>
              Download ရွေးလျှင် စက်တွင်းဒေတာ မတင်ဘဲ Cloud ဒေတာကို သုံးမည်။ စက်တွင်းဒေတာ စက်တွင် ကျန်နေမည်။
            </p>
          ) : (
            <p className="text-[9px] font-bold opacity-40 leading-relaxed text-center" style={{ color: 'var(--ink-light)' }}>
              နောက်မှဆိုလျှင် ဝင်ရောက်သုံးနိုင်ပြီး ဒေတာများ စက်တွင်းတွင် ရှိနေမည်။ Settings ရှိ Cloud Sync မှ အချိန်မရွေး Upload လုပ်နိုင်သည်။ ဒေတာ မပျက်ပါ။
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function SwitchScreen() {
  const { switchNeeded, switchEmails, confirmShopSwitch, cancelShopSwitch } = useAuth();
  const [busy, setBusy] = useState(false);
  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-8" style={{ backgroundColor: 'var(--bg)' }}>
      <div className="w-full max-w-sm space-y-4">
        <div className="text-center">
          <h1 className="font-display italic text-2xl font-black" style={{ color: 'var(--ink)' }}>ဆိုင်အကောင့် ပြောင်းလဲမှု</h1>
        </div>
        <div className="rounded-3xl p-6 space-y-4 shadow-sm" style={{ backgroundColor: 'var(--card)', border: '1px solid var(--line)' }}>
          <p className="text-xs font-bold leading-relaxed" style={{ color: 'var(--ink)' }}>
            ဤစက်သည် အခြားဆိုင်အကောင့်နှင့် ချိတ်ထားပြီးဖြစ်သည်။ ဆိုင်အသစ်သို့ ပြောင်းလျှင် ဤစက်ရှိ ဒေတာအားလုံး ဖျက်ပြီး အသစ်မှ ပြန်ဆွဲမည်။
          </p>
          <p className="text-[11px] font-bold leading-relaxed p-3 rounded-xl" style={{ background: 'rgba(197,162,74,0.12)', border: '1px solid rgba(197,162,74,0.35)', color: 'var(--ink)' }}>
            ဆိုင်အဟောင်းဒေတာ Upload မလုပ်ရသေးလျှင် အရင် အကောင့်သို့ ပြန်ဝင်၍ Upload လုပ်ပါ — အကောင့်အသစ်က အကောင့်အဟောင်းသို့ Upload လုပ်၍ မရပါ။
          </p>
          <button
            onClick={async () => { setBusy(true); await confirmShopSwitch(); setBusy(false); }}
            disabled={busy}
            className={btnCls} style={{ background: '#dc2626', color: '#fff', opacity: busy ? 0.5 : 1 }}
          >
            {busy ? 'လုပ်ဆောင်နေသည်…' : 'ဆိုင်ပြောင်းမည် — စက်တွင်းဒေတာ ဖျက်မည်'}
          </button>
          <button onClick={() => { void cancelShopSwitch(); }} disabled={busy} className={btnCls} style={{ border: '1px solid var(--line)', color: 'var(--ink2)' }}>
            မပြောင်းပါ — ထွက်မည်
          </button>
          {switchNeeded && switchEmails && switchEmails.fromEmail && switchEmails.toEmail && (
            <React.Fragment>
              <p className="text-[9px] font-bold opacity-40 text-center" style={{ color: 'var(--ink-light)' }}>လက်ရှိဆိုင် → အကောင့်အသစ်</p>
              <p className="text-[9px] font-mono opacity-40 text-center break-all" style={{ color: 'var(--ink-light)' }}>{switchEmails.fromEmail} → {switchEmails.toEmail}</p>
            </React.Fragment>
          )}
        </div>
      </div>
    </div>
  );
}

export function GateFlow() {
  const { shopState, shopDocState, uploadState, staffList, staffPulled, staffSnapshotReceived, showBinding, setShowBinding, switchNeeded } = useAuth();
  const [dismissedBinding, setDismissedBinding] = useState(false);
  const [countsTotal, setCountsTotal] = useState<number | null>(null);

  useEffect(() => {
    if (shopState !== 'signed-in' && shopState !== 'cached-offline') return;
    let cancelled = false;
    void (async () => {
      try {
        const syncMod = await import('@/lib/sync');
        const c = await syncMod.countLocalRows();
        if (!cancelled) setCountsTotal(Object.values(c).reduce((s, n) => s + n, 0));
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, [shopState]);

  if (shopState === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ backgroundColor: 'var(--bg)' }}>
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 rounded-full animate-spin" style={{ borderColor: 'var(--gold-dim)', borderTopColor: 'var(--gold)' }} />
          <p className="text-xs font-bold uppercase tracking-widest" style={{ color: 'rgba(197,162,74,0.5)' }}>Loading...</p>
        </div>
      </div>
    );
  }

  if (switchNeeded) return <SwitchScreen />;
  if (shopState === 'signed-out') return <EntryScreen />;

  // B2: CreateFirstStaff (and its PIN-less provisional bypass) is shown
  // ONLY once the staff snapshot has been received — or on a bound
  // offline device, whose Dexie mirror is authoritative. While the
  // snapshot is pending and the local counts are still unknown, a
  // spinner is shown instead of any staff screen or the binding screen.
  const staffKnownEmpty = (staffSnapshotReceived || shopState === 'cached-offline') && staffList.length === 0;
  const awaitingStaffSnapshot = shopState === 'signed-in' && !staffSnapshotReceived && countsTotal == null;
  if (awaitingStaffSnapshot) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ backgroundColor: 'var(--bg)' }}>
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 rounded-full animate-spin" style={{ borderColor: 'var(--gold-dim)', borderTopColor: 'var(--gold)' }} />
          <p className="text-xs font-bold uppercase tracking-widest" style={{ color: 'rgba(197,162,74,0.5)' }}>Loading...</p>
        </div>
      </div>
    );
  }
  const bindingNeeded = staffPulled && !dismissedBinding && (uploadState === 'pending' || (uploadState === 'unknown' && (shopDocState === 'missing' || (countsTotal != null && countsTotal > 0))));
  const freshShopSkip = countsTotal === 0 && shopDocState === 'missing';
  if (showBinding || (bindingNeeded && !freshShopSkip)) {
    return <BindingScreen onDone={() => { setDismissedBinding(true); setShowBinding(false); }} />;
  }
  if (staffKnownEmpty) return <CreateFirstStaff />;
  return <StaffPicker />;
}
