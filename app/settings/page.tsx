'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  db, type User, type AppSettings, type DiningTable, type ShopModules,
  getSettings, saveSettings, DEFAULT_SETTINGS,
} from '@/lib/db';
import { buildSampleReceiptDoc, openDialogPrint, printSupportsUsb, printSupportsBluetooth, getPairedPrinterName, pairPrinter, unpairPrinter, printTestPage } from '@/lib/print';
import { downscaleDataUrl, photoSrc, schedulePhotoUploadForSettings, startPhotoMigrationIfNeeded } from '@/lib/cloudinary';
import { DEFAULT_MODULES } from '@/lib/modules';
import { resolveLoyaltySettings } from '@/lib/loyalty';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '@/hooks/use-auth';
import {
  TrendingUp,
  Award,
  Barcode,
  Store, Printer, Shield, Users, Lock, Plus, Edit2, X,
  Eye, EyeOff, Trash2, Upload, Check, Smartphone, Copy, CheckCheck, RefreshCw, Download,
  Layers,
} from 'lucide-react';
// Images here are local data URLs or Cloudinary URLs; plain <img> is
// used throughout (section 6.4) so no remotePatterns config is needed.

// Reads a file and downscales it client-side (1200px, JPEG 0.8,
// section 6.1) so the stored base64 stays small; the full-resolution
// original is never stored. Falls back to the raw data URL if the
// downscaler cannot run.
async function downscaleFile(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.onerror = rej;
    r.readAsDataURL(file);
  });
  try { return await downscaleDataUrl(dataUrl, 1200, 0.8); } catch { return dataUrl; }
}

const ROLES = [
  { value: 'admin',   label: 'Admin',   desc: 'အားလုံးကို စီမံနိုင်' },
  { value: 'manager', label: 'Manager', desc: 'ကြည့်နိုင် + ပြင်နိုင်' },
  { value: 'cashier', label: 'Cashier', desc: 'ရောင်းနိုင်ရုံသာ' },
] as const;

const ALL_PERMISSIONS = [
  { key: 'pos',            label: 'POS ရောင်းချမှု',       desc: 'ရောင်းချမှု လုပ်ဆောင်နိုင်မည်' },
  { key: 'view_reports',   label: 'Report ကြည့်ရှုမှု',    desc: 'Dashboard နှင့် Analysis' },
  { key: 'edit_inventory', label: 'ပစ္စည်းစာရင်း ပြင်ဆင်', desc: 'ပစ္စည်း ထည့်/ဖျက်/ပြင်' },
  { key: 'manage_users',   label: 'ဝန်ထမ်းစီမံ',          desc: 'ဝန်ထမ်း ထည့်/ဖျက်/ပြင်' },
  { key: 'view_costs',     label: 'ဝယ်ဈေးကြည့်ရှုမှု',    desc: 'ဝယ်ဈေးနှင့် အမြတ်တွက်ချက်' },
  { key: 'apply_discount', label: 'လျှော့ဈေးပေးမှု',      desc: 'ရောင်းတဲ့အခါ Discount ပေး' },
  { key: 'delete_sales',   label: 'ဘောင်ချာဖျက်မှု',      desc: 'Return/Delete လုပ်နိုင်' },
  { key: 'manage_credits', label: 'ကြွေးစာရင်းစီမံ',      desc: 'ကြွေး ထည့်/ရှင်း/ကြည့်' },
  { key: 'manage_expenses',label: 'ကုန်ကျစရိတ်စီမံ',      desc: 'ကုန်ကျစရိတ် ထည့်/ကြည့်' },
] as const;

type PermKey = typeof ALL_PERMISSIONS[number]['key'];

const ROLE_DEFAULTS: Record<string, PermKey[]> = {
  admin:   ['pos','view_reports','edit_inventory','manage_users','view_costs','apply_discount','delete_sales','manage_credits','manage_expenses'],
  manager: ['pos','view_reports','edit_inventory','view_costs','apply_discount','manage_credits','manage_expenses'],
  cashier: ['pos','apply_discount'],
};

const PAPER_SIZES = [
  { value: '80mm', label: '80mm', desc: 'Thermal မှ အဆင်ပြေ' },
  { value: '58mm', label: '58mm', desc: 'Thermal သေး' },
  { value: 'a5',   label: 'A5',   desc: 'ပုံမှန် စာရွက်' },
] as const;

const REPORT_SIZES = [
  { value: 'a4',   label: 'A4',   desc: 'အစီရင်ခံစာ စာရွက်' },
  { value: 'a5',   label: 'A5',   desc: 'စာရွက် တစ်ဝက်' },
  { value: '80mm', label: '80mm', desc: 'Thermal ပြေစာ' },
] as const;

function Section({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="bg-white rounded-3xl border border-[#2C2420]/10 shadow-sm overflow-hidden">
      <div className="flex items-center gap-3 px-6 py-4 border-b border-[#2C2420]/5 bg-[#2C2420]/2">
        <div className="p-2 bg-[#2C2420]/5 rounded-xl text-[#8B6B4F]">{icon}</div>
        <h3 className="font-display italic text-xl text-[#2C2420]">{title}</h3>
      </div>
      <div className="p-6 space-y-5">{children}</div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-2 block text-[#8B6B4F]">{label}</label>
      {children}
    </div>
  );
}

const inp = "w-full bg-[#2C2420]/5 border-none rounded-xl py-3 px-4 text-sm focus:outline-none focus:ring-2 focus:ring-[#8B6B4F]/30 font-bold text-[#2C2420]";

function Modal({ open, onClose, children }: { open: boolean; onClose: () => void; children: React.ReactNode }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative w-full sm:max-w-md bg-[#FDFCF8] rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
        {children}
      </div>
    </div>
  );
}

function ImageUpload({ value, onChange, label, fallback }: { value: string; onChange: (b64: string) => void; label: string; fallback?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="relative">
      <button type="button" onClick={() => ref.current?.click()}
        className="w-full border-2 border-dashed border-[#2C2420]/15 rounded-2xl overflow-hidden hover:border-[#8B6B4F]/40 transition-colors group">
        {value ? (
          <div className="relative h-24">
            <img src={value} alt={label} data-fallback={fallback || ''} onError={e => { const t = e.currentTarget; const fb = t.getAttribute('data-fallback'); if (fb && t.src !== fb) t.src = fb; }} className="absolute inset-0 h-full w-full object-contain p-2" />
            <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center">
              <Upload size={18} className="text-white opacity-0 group-hover:opacity-100" />
            </div>
          </div>
        ) : (
          <div className="h-16 flex flex-col items-center justify-center gap-1.5 opacity-25">
            <Upload size={18} />
            <span className="text-[9px] font-black uppercase tracking-widest">{label}</span>
          </div>
        )}
      </button>
      {value && (
        <button type="button" onClick={() => onChange('')}
          className="absolute top-2 right-2 p-1 bg-red-500 text-white rounded-full hover:bg-red-600">
          <X size={10} />
        </button>
      )}
      <input ref={ref} type="file" accept="image/*" className="hidden"
        onChange={async e => {
          const f = e.target.files?.[0];
          if (f) onChange(await downscaleFile(f));
          e.target.value = '';
        }} />
    </div>
  );
}

function SaveToast({ show }: { show: boolean }) {
  return (
    <div className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-5 py-3 bg-[#2C2420] text-[#FDFCF8] rounded-2xl shadow-2xl font-black text-xs uppercase tracking-widest transition-all duration-300 ${show ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4 pointer-events-none'}`}>
      <Check size={14} className="text-emerald-400" /> သိမ်းဆည်းပြီးပါပြီ
    </div>
  );
}

export default function SettingsPage() {
  const { session, shop, shopState, uploadState, signOutShop, triggerUpload } = useAuth();
  const isAdmin = session?.role === 'admin';
  const [customPerms, setCustomPerms] = React.useState<PermKey[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  // v2.10: last-persisted snapshot of the settings row. Null until
  // the row loads, so the Save button starts dimmed. Refreshed
  // after every successful save of this row (load, auto-save,
  // manual save); a failed save refreshes nothing.
  const [savedSettings, setSavedSettings] = useState<AppSettings | null>(null);
  // v2.10: dirty by deep comparison over the whole object handleSave
  // persists. Both sides derive from the same getSettings() object
  // through spreads, so key order is stable and a reverted field
  // restores equality (the migrate-db.ts JSON.stringify idiom).
  const isSettingsDirty = savedSettings !== null && JSON.stringify(settings) !== JSON.stringify(savedSettings);
  const [saveToast, setSaveToast] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isUserModalOpen, setIsUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [pinMsg, setPinMsg] = useState<{ type: 'error' | 'ok'; text: string } | null>(null);
  type VersionInfo = { version: string; buildNumber?: number; releasedAt?: string; changesMy?: string[]; changesEn?: string[] };
  const [versionInfo, setVersionInfo] = useState<VersionInfo | null>(null);
  const [loadedVersion, setLoadedVersion] = useState<string | null>(null);
  const [checkingVersion, setCheckingVersion] = useState(false);
  const [versionMsg, setVersionMsg] = useState<string | null>(null);
  const [versionError, setVersionError] = useState(false);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const backupFileRef = useRef<HTMLInputElement>(null);
  const canImportBackup = session?.role === 'admin' || (session?.permissions || []).indexOf('manage_users') !== -1;
  const [photoMsg, setPhotoMsg] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Loyalty drafts (v2.7): text drafts committed ONLY by the
  // block's save button, with validation + a field-level error —
  // the auto-save handleChange would otherwise persist every
  // half-typed value. The block is hidden while the module is OFF,
  // but the stored values round-trip through every other save
  // because handleChange saves the whole settings state.
  const [loyaltyDraft, setLoyaltyDraft] = useState({ pointsPerAmount: '1000', pointsRedeemValue: '10', tier2Threshold: '500000', tier3Threshold: '2000000', tier1Multiplier: '1', tier2Multiplier: '1.5', tier3Multiplier: '2' });
  const [loyaltyError, setLoyaltyError] = useState('');
  const [loyaltyLoaded, setLoyaltyLoaded] = useState(false);
  useEffect(() => {
    if (loyaltyLoaded) return;
    getSettings().then(s => {
      const r = resolveLoyaltySettings(s);
      setLoyaltyDraft({ pointsPerAmount: String(r.pointsPerAmount), pointsRedeemValue: String(r.pointsRedeemValue), tier2Threshold: String(r.tier2Threshold), tier3Threshold: String(r.tier3Threshold), tier1Multiplier: String(r.tier1Multiplier), tier2Multiplier: String(r.tier2Multiplier), tier3Multiplier: String(r.tier3Multiplier) });
      setLoyaltyLoaded(true);
    });
  }, [loyaltyLoaded]);
  const saveLoyaltySettings = () => {
    const rate = parseFloat(loyaltyDraft.pointsPerAmount);
    const redeem = parseFloat(loyaltyDraft.pointsRedeemValue);
    const t2 = parseFloat(loyaltyDraft.tier2Threshold);
    const t3 = parseFloat(loyaltyDraft.tier3Threshold);
    const m1 = parseFloat(loyaltyDraft.tier1Multiplier);
    const m2 = parseFloat(loyaltyDraft.tier2Multiplier);
    const m3 = parseFloat(loyaltyDraft.tier3Multiplier);
    if (!(rate > 0)) return setLoyaltyError('အမှတ်ရနှုန်း မှာ 0 ထက် ကြီးရမည်။');
    if (!(redeem > 0)) return setLoyaltyError('အမှတ်တန်ဖိုး (Ks/pt) မှာ 0 ထက် ကြီးရမည်။');
    if (!(t2 > 0)) return setLoyaltyError('ငွေ အဆင့် သတ်မှတ်ချက် မှာ 0 ထက် ကြီးရမည်။');
    if (!(t3 > t2)) return setLoyaltyError('ရွှေ အဆင့် သတ်မှတ်ချက်မှာ ငွေ အဆင့်ထက် ကြီးရမည်။');
    if (!(m1 > 0) || !(m2 > 0) || !(m3 > 0)) return setLoyaltyError('အဆင့်တိုင်းအတွက် မြှောက်ကိန်း မှာ 0 ထက် ကြီးရမည်။');
    setLoyaltyError('');
    handleChange({ pointsPerAmount: rate, pointsRedeemValue: redeem, tier2Threshold: t2, tier3Threshold: t3, tier1Multiplier: m1, tier2Multiplier: m2, tier3Multiplier: m3 });
  };
  const [pairedPrinterName, setPairedPrinterName] = useState<string | null>(null);
  const [pairedKitchenName, setPairedKitchenName] = useState<string | null>(null);
  const [usbSupported, setUsbSupported] = useState(false);
  const [btSupported, setBtSupported] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);

  // Printer pairing is per-device only (localStorage, v2.6): it must
  // never sync to other devices. Feature detection runs on mount; no
  // permission prompt is requested until the user taps Pair or Test.
  useEffect(() => {
    setUsbSupported(printSupportsUsb());
    setBtSupported(printSupportsBluetooth());
    setPairedPrinterName(getPairedPrinterName());
    setPairedKitchenName(getPairedPrinterName('kitchen'));
  }, []);

  const users = useLiveQuery(() => db.users.toArray());

  // Dining tables (v2.1 §D.2): name unique among ACTIVE tables.
  const diningTablesAll = useLiveQuery(() => db.diningTables.toArray());
  const [tableNameInput, setTableNameInput] = useState('');
  const [tableCapacityInput, setTableCapacityInput] = useState('');
  const [editingTable, setEditingTable] = useState<DiningTable | null>(null);
  const [isTableModalOpen, setIsTableModalOpen] = useState(false);

  const openTableModal = (table?: DiningTable) => {
    setEditingTable(table ?? null);
    setTableNameInput(table?.name ?? '');
    setTableCapacityInput(table?.capacity ? String(table.capacity) : '');
    setIsTableModalOpen(true);
  };

  const saveTable = async () => {
    const name = tableNameInput.trim();
    if (!name) { alert('စားပွဲအမည် ဖြည့်ပါ'); return; }
    const clash = (diningTablesAll ?? []).find(t => t.active && t.name.toLowerCase() === name.toLowerCase() && t.id !== editingTable?.id);
    if (clash) { alert('"' + clash.name + '" ဟူသော စားပွဲအမည် ရှိနေပြီးဖြစ်သည်။'); return; }
    const parsed = parseFloat(tableCapacityInput);
    const capacity = tableCapacityInput.trim() === '' || !(parsed > 0) ? undefined : Math.floor(parsed);
    const now = Date.now();
    if (editingTable?.id) {
      await db.diningTables.update(editingTable.id, { name, capacity, updatedAt: now });
    } else {
      await db.diningTables.add({ name, capacity, active: true, createdAt: now, updatedAt: now });
    }
    setIsTableModalOpen(false);
    setEditingTable(null);
  };

  const toggleTableActive = async (table: DiningTable) => {
    if (!table.active) {
      const clash = (diningTablesAll ?? []).find(t => t.active && t.name.toLowerCase() === table.name.toLowerCase() && t.id !== table.id);
      if (clash) { alert('"' + clash.name + '" ဟူသော စားပွဲအမည် ရှိနေပြီးဖြစ်သည်။'); return; }
    }
    await db.diningTables.update(table.id!, { active: !table.active, updatedAt: Date.now() });
  };

  const fetchVersionInfo = async (): Promise<VersionInfo | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch('/version.json?t=' + Date.now(), { cache: 'no-store', signal: controller.signal });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data || typeof data.version !== 'string') return null;
      return data as VersionInfo;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const handleCheckVersion = async () => {
    setCheckingVersion(true);
    setVersionError(false);
    const info = await fetchVersionInfo();
    if (!info) {
      setVersionError(true);
      setVersionMsg('ဗားရှင်း စစ်ဆေး၍ မရပါ — အင်တာနက်မရှိခြင်း ဖြစ်နိုင်ပါသည်။');
      setCheckingVersion(false);
      return;
    }
    setVersionInfo(info);
    if (loadedVersion && info.version !== loadedVersion) {
      setVersionMsg('ဗားရှင်းအသစ် (' + info.version + ') ရရှိပါပြီ — Update လုပ်ရန် အောက်က Update လုပ်မည် ခလုတ်ကို နှိပ်ပါ။');
    } else {
      setVersionMsg('နောက်ဆုံးပေါ် ဗားရှင်း (' + info.version + ') ဖြစ်ပါသည်။');
    }
    setCheckingVersion(false);
  };

  // v2.10: snapshot the loaded row; the Save button dims until the form differs from it.
  useEffect(() => { getSettings().then(s => { setSettings(s); setSavedSettings(s); }); }, []);

  useEffect(() => {
    let cancelled = false;
    fetchVersionInfo().then(info => {
      if (!cancelled && info) { setVersionInfo(info); setLoadedVersion(info.version); }
    });
    return () => { cancelled = true; };
  }, []);

  // Module toggles (v2.3): the single source is settings.modules.
  // A pre-v2.3 row has no modules field, so the getSettings() merge
  // supplies DEFAULT_MODULES (all OFF). Changing a toggle is
  // Admin-only; the section itself is visible to anyone who can
  // open Settings (the route already requires manage_users/admin).
  const modules: ShopModules = settings.modules ?? DEFAULT_MODULES;
  const toggleModule = (key: keyof ShopModules, value: boolean) => {
    if (!value) {
      const names: Record<keyof ShopModules, string> = {
        service: 'Service',
        units: 'Units (အဆင့်ဆင့် ယူနစ်)',
        recipe: 'Recipe',
        tables: 'စားပွဲ',
        expiry: 'သက်တမ်းကုန်',
        fees: 'ကျောင်းလခ',
        courses: 'သင်တန်း',
        loyalty: 'Loyalty + အဆင့်',
        stocktake: 'စတော့ကောက်',
      };
      if (!confirm(names[key] + ' ကို ပိတ်လိုက်ရင် သက်ဆိုင်ရာ ခလုတ်တွေ ပျောက်သွားမယ်။ Data တွေက မပျက်ပါ — ပြန်ဖွင့်ရင် အကုန်ပြန်ပေါ်ပါတယ်။ ဆက်လုပ်မည်လား?')) return;
    }
    handleChange({ modules: { ...modules, [key]: value } });
  };

  const handleChange = (updates: Partial<AppSettings>) => {
    const next = { ...settings, ...updates };
    setSettings(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      setIsSaving(true);
      await saveSettings(next);
      // v2.10: the auto-save persisted this state; refresh the snapshot.
      setSavedSettings(next);
      setIsSaving(false);
      setSaveToast(true);
      setTimeout(() => setSaveToast(false), 2000);
    }, 750);
  };

  const handleSave = async () => {
    setIsSaving(true);
    await saveSettings(settings);
    // v2.10: the manual save persisted this state; refresh the snapshot so the button dims again.
    setSavedSettings(settings);
    setIsSaving(false);
    setSaveToast(true);
    setTimeout(() => setSaveToast(false), 2000);
  };

  const handleChangeSelfPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinMsg(null);
    if (!session) return setPinMsg({ type: 'error', text: 'ဝင်ရောက်ထားခြင်း မရှိပါ' });
    if (!/^\d{8}$/.test(newPin)) return setPinMsg({ type: 'error', text: 'PIN ၈ လုံး တိတိ ဖြစ်ရမည်' });
    if (newPin !== confirmPin) return setPinMsg({ type: 'error', text: 'PIN မကိုက်ညီပါ' });
    const syncMod = await import('@/lib/sync');
    const res = await syncMod.changeOwnPin(session.staffId, currentPin, newPin);
    if (!res.ok) {
      if (res.lockedUntil) {
        return setPinMsg({ type: 'error', text: 'PIN ၅ ကြိမ် မှားထားသည် — သော့ခတ်ထားသည်။ Master Admin မှ သော့ဖွင့်နိုင်သည်။' });
      }
      return setPinMsg({ type: 'error', text: res.error ?? 'လက်ရှိ PIN မမှန်ပါ' });
    }
    setPinMsg({ type: 'ok', text: 'PIN ပြောင်းလဲပြီးပါပြီ' });
    setCurrentPin(''); setNewPin(''); setConfirmPin('');
  };

  // Opening the modal LOADS the stored permissions into modal state
  // (v2.5 fix for the pre-2.5 bug where edit always started empty).
  const openUserModal = (user?: User) => {
    setEditingUser(user ?? null);
    setCustomPerms((user ? [...user.permissions] : [...(ROLE_DEFAULTS.cashier ?? ['pos'])]) as PermKey[]);
    setIsUserModalOpen(true);
  }; // openUserModal

  const handleUserSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const pin = fd.get('pin') as string;
    const role = fd.get('role') as User['role'];
    const username = (fd.get('username') as string).trim();
    if (!username) return alert('အသုံးပြုသူအမည် ဖြည့်ပါ');
    const perms = customPerms.length ? customPerms : ROLE_DEFAULTS[role] ?? ['pos'];
    const syncMod = await import('@/lib/sync');
    if (editingUser?.id) {
      const res = await syncMod.updateStaffMember(editingUser.id, {
        username, role, permissions: perms,
        ...(pin ? { pin } : {}),
      });
      if (!res.ok) { alert(res.error ?? 'သိမ်းဆည်း၍ မရပါ'); return; }
    } else {
      if (!pin) return alert('PIN ၈ လုံး တိတိ ဖြစ်ရမည်');
      if (!/^\d{8}$/.test(pin)) return alert('PIN ၈ လုံး တိတိ ဖြစ်ရမည်');
      const res = await syncMod.createStaffMember({ username, pin, role, permissions: perms });
      if (!res.ok) { alert(res.error ?? 'ထည့်၍ မရပါ'); return; }
    }
    setIsUserModalOpen(false);
    setEditingUser(null);
  };

  // Sample preview stays dialog-only (a preview must be viewable),
  // through the shared pipeline; a blocked popup shows the D2 message.
  const previewReceipt = async () => {
    const opened = await openDialogPrint(buildSampleReceiptDoc(settings, session?.username ?? 'unknown'));
    if (!opened) alert('Popup ပိတ်ထားပါသည်။ Browser ၏ popup ခွင့်ပြုချက်ကို ဖွင့်ပြီး ထပ်ကြိုးစားပါ။');
  };

  const handlePairPrinter = async (destination: 'main' | 'kitchen') => {
    const name = await pairPrinter(settings.printConnection, destination);
    if (destination === 'kitchen') setPairedKitchenName(name);
    else setPairedPrinterName(name);
    if (!name) alert('ပရင်တာ ချိတ်ဆက်မှု မအောင်မြင်ပါ။ ပရင်တာ ဖွင့်ထားပြီး ထပ်ကြိုးစားပါ။');
  };

  const handleUnpairPrinter = (destination: 'main' | 'kitchen') => {
    unpairPrinter(destination);
    if (destination === 'kitchen') setPairedKitchenName(null);
    else setPairedPrinterName(null);
  };

  const handleTestPrint = async () => {
    setTestBusy(true);
    setTestMsg(null);
    try {
      const ok = await printTestPage();
      setTestMsg(ok ? 'Test Print ပို့ပြီးပါပြီ။' : 'Test Print မပို့နိုင်ပါ။ ပရင်တာ Pair လုပ်ထားခြင်း ရှိ/မရှိနှင့် Popup ခွင့်ပြုချက် စစ်ဆေးပါ။');
    } finally {
      setTestBusy(false);
    }
  };

  const exportBackup = async () => {
    try {
      const out: Record<string, unknown[]> = {};
      const counts: Record<string, number> = {};
      for (const table of db.tables) {
        if (table.name === 'users' || table.name === 'authSessions') continue;
        out[table.name] = await table.toArray();
        counts[table.name] = out[table.name].length;
      }
      const blob = new Blob([JSON.stringify({ version: '3.2', exportedAt: new Date().toISOString(), tables: out, counts }, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'st-pos-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      URL.revokeObjectURL(url);
      setBackupMsg('ဒေတာ မိတ္တူ ထုတ်ပြီးပါပြီ။');
    } catch {
      setBackupMsg('ဒေတာ မိတ္တူ ထုတ်၍ မရပါ။');
    }
  };

  const importBackupFile = async (file: File) => {
    setBackupMsg(null);
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      setBackupMsg('Backup ဖိုင် ဖတ်၍ မရပါ — JSON ဖိုင် ဖြစ်ရမည်။');
      return;
    }
    const syncMod = await import('@/lib/sync');
    const valid = syncMod.validateBackup(data);
    if (!valid.ok) {
      setBackupMsg(valid.error ?? 'Backup ဖိုင် ပုံစံ မမှန်ပါ။');
      return;
    }
    if (!confirm('Backup မှတ်တမ်း ' + (valid.total ?? 0).toLocaleString() + ' ခုဖြင့် လက်ရှိဆိုင်ဒေတာ အားလုံးကို အစားထိုးမည်။ Backup တွင် မပါသော မှတ်တမ်းများ ဖျက်မည်။ ဆက်လုပ်မည်လား?')) return;
    setBackupBusy(true);
    try {
      const res = await syncMod.importBackup(data);
      if (!res.ok) {
        setBackupMsg(res.error ?? 'Backup သွင်း၍ မရပါ။');
      } else if ((res.pending ?? 0) > 0) {
        setBackupMsg('Backup သွင်းပြီးပါပြီ — မှတ်တမ်း ' + (res.imported ?? 0).toLocaleString() + ' ခု၊ ဖျက်မှတ်တမ်း ' + (res.tombstoned ?? 0).toLocaleString() + ' ခု။ Cloud သို့ ပို့ရန် ' + (res.pending ?? 0).toLocaleString() + ' ခု ကျန်သည် — အင်တာနက်ရလျှင် အလိုအလျောက် ပို့မည်။');
      } else {
        setBackupMsg('Backup သွင်းပြီးပါပြီ — မှတ်တမ်း ' + (res.imported ?? 0).toLocaleString() + ' ခု၊ ဖျက်မှတ်တမ်း ' + (res.tombstoned ?? 0).toLocaleString() + ' ခု။ Cloud သို့ ပို့ပြီးပါပြီ။');
      }
    } catch {
      setBackupMsg('Backup သွင်း၍ မရပါ။');
    }
    setBackupBusy(false);
  };

  return (
    <div className="max-w-2xl space-y-5 pb-16">
      {/* Header */}
      <div className="flex items-end justify-between">
        <div>
          <h1 className="font-display italic text-3xl md:text-4xl mb-1 text-[#2C2420]">Settings</h1>
          <p className="opacity-40 text-[9px] font-black uppercase tracking-widest text-[#8B6B4F]">System Settings</p>
        </div>
        <button onClick={handleSave} disabled={isSaving || !isSettingsDirty}
          className="flex items-center gap-2 px-4 py-2.5 bg-[#2C2420] text-[#FDFCF8] rounded-xl text-xs font-black uppercase tracking-widest hover:bg-[#8B6B4F] transition-colors disabled:opacity-40">
          {isSaving ? <RefreshCw size={12} className="animate-spin" /> : <Check size={12} />}
          သိမ်းမည်
        </button>
      </div>
      <p className="text-[9px] font-bold opacity-50 -mt-3">ပြင်လိုက်တိုင်း အလိုအလျောက် သိမ်းပါသည် — သိမ်းမည် ခလုတ်ကို ထပ်နှိပ်ရန် မလိုပါ။ <span>ခလုတ်မှိန်နေခြင်းမှာ သိမ်းစရာ မရှိခြင်းဖြစ်သည်။</span></p>

      {/* 1. Shop Identity */}
      <Section icon={<Store size={18} />} title="ဆိုင်အချက်အလက်">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Field label="ဆိုင်လိုဂို (Logo)">
              <ImageUpload value={photoSrc(settings.shopLogoUrl, settings.shopLogo)} onChange={v => { handleChange({ shopLogo: v, shopLogoUrl: '', shopLogoPending: v !== '' }); void schedulePhotoUploadForSettings('shopLogo', v); }} fallback={settings.shopLogo} label="လိုဂို တင်မည်" />
              <p className="text-[9px] opacity-30 mt-2 font-bold">ဖုန်းဖြင့် ရိုက်ထားသော ဓာတ်ပုံလည်း သုံးနိုင်သည်။</p>
            </Field>
          </div>
          <div className="space-y-4">
            <Field label="Shop ID">
              <div className="flex gap-2">
                <div className="flex-1 bg-[#2C2420]/5 rounded-xl py-3 px-3 font-mono text-xs text-[#2C2420]/50 font-bold truncate">
                  {settings.shopId}
                </div>
                <button onClick={() => { navigator.clipboard.writeText(settings.shopId); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
                  className="p-3 bg-[#2C2420]/5 rounded-xl hover:bg-[#2C2420]/10 text-[#2C2420]/40 shrink-0">
                  {copied ? <CheckCheck size={14} className="text-emerald-500" /> : <Copy size={14} />}
                </button>
              </div>
              <p className="text-[9px] opacity-50 mt-1 font-bold">ဤနံပါတ်သည် ဆိုင်ကို ခွဲခြားရန် သုံးသည် — ပြင်၍မရပါ။</p>
            </Field>
          </div>
          <div className="col-span-2">
            <Field label="ဆိုင်အမည်">
              <input className={inp} value={settings.shopName} onChange={e => handleChange({ shopName: e.target.value })} />
            </Field>
          </div>
          <div className="col-span-2">
            <Field label="လိပ်စာ">
              <textarea className={`${inp} resize-none`} rows={2} value={settings.shopAddress}
                onChange={e => handleChange({ shopAddress: e.target.value })} placeholder="ရပ်ကွက်၊ မြို့နယ်၊ တိုင်းဒေသ..." />
            </Field>
          </div>
          <div className="col-span-2 sm:col-span-1">
            <Field label="ဆိုင်ဖုန်းနံပါတ်">
              <input className={inp} type="tel" value={settings.shopPhone}
                onChange={e => handleChange({ shopPhone: e.target.value })} placeholder="09..." />
            </Field>
          </div>
        </div>
      </Section>

      {/* 1b. Modules */}
      <Section icon={<Layers size={18} />} title="Module များ">
        <p className="text-[9px] font-bold opacity-50 -mt-2">လိုအပ်တဲ့ Module တွေကိုသာ ဖွင့်ပါ။ ပိတ်ထားတဲ့ Module ရဲ့ ခလုတ်တွေ ပျောက်သွားမယ်၊ Data တွေ မပျက်ပါ။ အသစ်ဖွင့်သော ဆိုင်တွင် Module အားလုံး ပိတ်ထားသည် — လိုအပ်သည်များကို ဖွင့်ပါ။</p>
        {([
          { key: 'service', nameMy: 'Service', nameEn: 'Service', desc: 'Service ပစ္စည်း ရောင်းခြင်း + ဧရိယာ (sq ft) ဈေး။ ပိတ်ရင် +Svc ခလုတ်နှင့် Service ပစ္စည်းများ ပျောက်မည်။' },
          { key: 'units', nameMy: 'အဆင့်ဆင့် ယူနစ်', nameEn: 'Units + Batch', desc: 'အဆင့်ဆင့် ယူနစ် (ဒါဇင်/ကတ်) + ဒသမ အရေအတွက် + Batch။ ပိတ်ရင် အရေအတွက်များ ကိန်းပြည့်သာ ဖြစ်မည်။' },
          { key: 'recipe', nameMy: 'Recipe', nameEn: 'Recipe + Modifier', desc: 'Recipe + Modifier ရွေးချယ်မှု။ ပိတ်ရင် ဟင်းပွဲများ ပျောက်ပြီး၊ Modifier ပါပစ္စည်းများ အခြေခံဈေးဖြင့် ရောင်းမည်။' },
          { key: 'tables', nameMy: 'စားပွဲ', nameEn: 'Tables', desc: 'စားပွဲ ရွေးခြင်း + ဆိုင်မှာစား / ယူသွားမည် / ပို့ဆောင်မည်။ ပိတ်ရင် စားပွဲစီမံခန့်ခွဲမှု ပျောက်မည်။ Settings ရှိ စားပွဲစာရင်းလည်း ပြန်ဖွင့်မှ မြင်ရမည်။' },
          { key: 'expiry', nameMy: 'သက်တမ်းကုန်', nameEn: 'Expiry', desc: 'သက်တမ်းကုန် ရက် ထည့်ခြင်း + သတိပေးချက်များ။ ပိတ်ရင် သက်တမ်းကုန် သတိပေးချက်များ ပျောက်မည်။' },
          { key: 'fees', nameMy: 'ကျောင်းလခ', nameEn: 'Fees', desc: 'လခစာရင်း၊ ကျောင်းသားစာရင်း၊ ကြွေးကျန်။ ပိတ်ရင် လခထုတ်ခြင်းနှင့် ငွေသွင်းခြင်း ခလုတ်များ ပျောက်မည်။' },
          { key: 'courses', nameMy: 'သင်တန်း', nameEn: 'Courses', desc: 'သင်တန်း၊ အတန်းခွဲ၊ အပ်နှံမှု၊ နေရာဦးရေ ကန့်သတ်။ ပိတ်ရင် အပ်နှံခြင်း ခလုတ်များ ပျောက်မည်။' },
          { key: 'loyalty', nameMy: 'Loyalty + အဆင့်', nameEn: 'Loyalty + Tiers', desc: 'အမှတ်ပေးခြင်း + အဆင့်အလိုက် အမှတ်ပိုရခြင်း။ ပိတ်ရင် အမှတ်ပေးခြင်း/သုံးခြင်းနဲ့ အဆင့်ပြခြင်း ပျောက်မည်။ Data တွေ မပျက်ပါ။ ပိတ်ထားစဉ် ဆက်တင်များ မပေါ်ပါ — ပြန်ဖွင့်မှ ပြန်ပေါ်သည်။' },
          { key: 'stocktake', nameMy: 'စတော့ကောက်', nameEn: 'Stock-Take', desc: 'ပစ္စည်းလက်ကျန် အကုန်ရေတွက် + ကွာခြားမှု ပြင်ဆင်ခြင်း။ ပိတ်ရင် စတင်/ရေတွက်ခြင်း ခလုတ်များ ပျောက်မည်။ ပြီးခဲ့သော ကောက်ယူမှုများ မပျက်ပါ။' },
        ] as const).map(m => (
          <div key={m.key} className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>{m.nameMy} <span className="opacity-40 text-[10px]">{m.nameEn}</span></div>
              <div className="text-[9px] font-bold opacity-50 mt-0.5">{m.desc}</div>
            </div>
            <button type="button" disabled={!isAdmin}
              onClick={() => toggleModule(m.key, !modules[m.key])}
              className="w-11 h-6 rounded-full transition-colors relative shrink-0 disabled:opacity-40"
              style={{ background: modules[m.key] ? 'var(--ink)' : 'var(--line-strong)' }}>
              <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all ${modules[m.key] ? 'left-6' : 'left-1'}`} />
            </button>
          </div>
        ))}
        {!isAdmin && (
          <p className="text-[9px] font-bold opacity-50">Module ဖွင့်/ပိတ်ကို Admin သာလျှင် ပြောင်းနိုင်သည်</p>
        )}
      </Section>

      {/* 2. KPay */}
      <Section icon={<Smartphone size={18} />} title="KPay ဆက်တင်">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Field label="ဖုန်းနံပါတ်">
              <input className={inp} type="tel" value={settings.kpayPhone}
                onChange={e => handleChange({ kpayPhone: e.target.value })} placeholder="09..." />
            </Field>
          </div>
          <div>
            <Field label="KPay အမည်">
              <input className={inp} value={settings.kpayName}
                onChange={e => handleChange({ kpayName: e.target.value })} />
            </Field>
          </div>
          <div className="col-span-2">
            <Field label="KPay QR Code">
              <ImageUpload value={photoSrc(settings.kpayQrImageUrl, settings.kpayQrImage)} onChange={v => { handleChange({ kpayQrImage: v, kpayQrImageUrl: '', kpayQrPending: v !== '' }); void schedulePhotoUploadForSettings('kpayQrImage', v); }} fallback={settings.kpayQrImage} label="QR တင်မည်" />
              <p className="text-[9px] opacity-30 mt-2 font-bold">POS တွင် KPay ရွေးသောအခါ ဤ QR ပြသပါမည်</p>
              <p className="text-[9px] opacity-30 mt-1 font-bold">ဖုန်းဖြင့် ရိုက်ထားသော ဓာတ်ပုံလည်း သုံးနိုင်သည်။</p>
            </Field>
          </div>
        </div>
      </Section>

      {/* 3. Printer */}
      <Section icon={<Printer size={18} />} title="Printer / ပြေစာ ဆက်တင်">
        <Field label="ပြေစာ စာရွက်အရွယ်အစား">
          <div className="grid grid-cols-3 gap-2">
            {PAPER_SIZES.map(p => (
              <button key={p.value} type="button" onClick={() => handleChange({ paperSize: p.value })}
                className={`p-3 rounded-2xl border-2 text-left transition-colors ${
                  settings.paperSize === p.value
                    ? 'border-[#2C2420] bg-[#2C2420] text-[#FDFCF8]'
                    : 'border-[#2C2420]/10 hover:border-[#8B6B4F]/40'
                }`}>
                <div className="font-black text-sm">{p.label}</div>
                <div className={`text-[8px] font-bold mt-0.5 ${settings.paperSize === p.value ? 'opacity-60' : 'opacity-40'}`}>{p.desc}</div>
              </button>
            ))}
          </div>
        </Field>

        <Field label="ပြေစာ Footer စာသား">
          <input className={inp} value={settings.receiptFooter}
            onChange={e => handleChange({ receiptFooter: e.target.value })} placeholder="ကျေးဇူးတင်ပါသည်" />
        </Field>

        <Field label="ပြေစာ ခေါင်းစီး စာကြောင်း (ရွေးချယ်ခွင့်)">
          <input className={inp} value={settings.printHeaderLine}
            onChange={e => handleChange({ printHeaderLine: e.target.value })} placeholder="ဥပမာ — ဆိုင်ခွဲ (၁)" />
        </Field>

        <div>
          <label className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-2 block text-[#8B6B4F]">ပြေစာ အရေအတွက် (1–3)</label>
          <div className="flex items-center gap-3">
            <button type="button" disabled={settings.printCopies <= 1} onClick={() => handleChange({ printCopies: Math.max(1, settings.printCopies - 1) })} className="w-10 h-10 rounded-xl bg-[#2C2420]/5 font-black text-lg disabled:opacity-30">−</button>
            <div className="text-sm font-black text-[#2C2420]">{settings.printCopies} စောင်</div>
            <button type="button" disabled={settings.printCopies >= 3} onClick={() => handleChange({ printCopies: Math.min(3, settings.printCopies + 1) })} className="w-10 h-10 rounded-xl bg-[#2C2420]/5 font-black text-lg disabled:opacity-30">+</button>
          </div>
        </div>

        <div className="flex items-center justify-between p-4 bg-[#2C2420]/5 rounded-2xl">
          <div>
            <div className="text-sm font-black text-[#2C2420]">ရောင်းပြီးတိုင်း ပြေစာ အလိုအလျောက် ထုတ်မည်</div>
            <div className="text-[9px] opacity-40 font-bold mt-0.5">ပိတ်ထားလျှင် ပြေစာခလုတ်ကို လက်ဖြင့် နှိပ်ရမည်။ အကြွေးပြေစာလည်း အတူတူ သက်ရောက်သည်။ Recipe ဖွင့်ထားလျှင် မီးဖိုချောင် လက်မှတ်လည်း အလိုအလျောက် ထုတ်ပါမည်။</div>
          </div>
          <button onClick={() => handleChange({ autoPrintReceipt: !settings.autoPrintReceipt })}
            className={`w-12 h-6 rounded-full transition-colors relative shrink-0 ${settings.autoPrintReceipt ? 'bg-[#2C2420]' : 'bg-[#2C2420]/20'}`}>
            <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all ${settings.autoPrintReceipt ? 'left-7' : 'left-1'}`} />
          </button>
        </div>

        <div className="flex items-center justify-between p-4 bg-[#2C2420]/5 rounded-2xl">
          <div>
            <div className="text-sm font-black text-[#2C2420]">Print ဝင်းဒိုး အလိုအလျောက် ဖွင့်မည်</div>
            <div className="text-[9px] opacity-40 font-bold mt-0.5">ဖွင့်ထားလျှင် ပြေစာထုတ်သည့်အခါ Print Dialog အလိုအလျောက် ပေါ်လာမည်။ ပိတ်ထားလျှင် ပြေစာကို ဝင်းဒိုးအဖြစ် ဖွင့်ပြပြီး လက်ဖြင့် Print နှိပ်ရမည်။</div>
          </div>
          <button onClick={() => handleChange({ showPrintPreview: !settings.showPrintPreview })}
            className={`w-12 h-6 rounded-full transition-colors relative shrink-0 ${settings.showPrintPreview ? 'bg-[#2C2420]' : 'bg-[#2C2420]/20'}`}>
            <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all ${settings.showPrintPreview ? 'left-7' : 'left-1'}`} />
          </button>
        </div>

        <Field label="အစီရင်ခံစာ စာရွက်အရွယ်အစား">
          <div className="grid grid-cols-3 gap-2">
            {REPORT_SIZES.map(p => (
              <button key={p.value} type="button" onClick={() => handleChange({ reportPaperSize: p.value })}
                className={`p-3 rounded-2xl border-2 text-left transition-colors ${
                  settings.reportPaperSize === p.value
                    ? 'border-[#2C2420] bg-[#2C2420] text-[#FDFCF8]'
                    : 'border-[#2C2420]/10 hover:border-[#8B6B4F]/40'
                }`}>
                <div className="font-black text-sm">{p.label}</div>
                <div className={`text-[8px] font-bold mt-0.5 ${settings.reportPaperSize === p.value ? 'opacity-60' : 'opacity-40'}`}>{p.desc}</div>
              </button>
            ))}
          </div>
        </Field>

        <Field label="ပရင်တာ ချိတ်ဆက်မှု">
          <div className="grid grid-cols-3 gap-2">
            <button type="button" onClick={() => handleChange({ printConnection: 'dialog' })}
              className={`p-3 rounded-2xl border-2 text-left transition-colors ${
                settings.printConnection === 'dialog'
                  ? 'border-[#2C2420] bg-[#2C2420] text-[#FDFCF8]'
                  : 'border-[#2C2420]/10 hover:border-[#8B6B4F]/40'
              }`}>
              <div className="font-black text-sm">Browser Dialog</div>
              <div className="text-[8px] font-bold mt-0.5 opacity-60">စက်တိုင်းတွင် ရသည်</div>
            </button>
            <button type="button" disabled={!usbSupported} onClick={() => handleChange({ printConnection: 'usb' })}
              className={`p-3 rounded-2xl border-2 text-left transition-colors disabled:opacity-40 ${
                settings.printConnection === 'usb'
                  ? 'border-[#2C2420] bg-[#2C2420] text-[#FDFCF8]'
                  : 'border-[#2C2420]/10 hover:border-[#8B6B4F]/40'
              }`}>
              <div className="font-black text-sm">USB Thermal (စမ်းသပ်ဆဲ)</div>
              <div className="text-[8px] font-bold mt-0.5 opacity-60">Chrome / Edge သာ</div>
            </button>
            <button type="button" disabled={!btSupported} onClick={() => handleChange({ printConnection: 'bluetooth' })}
              className={`p-3 rounded-2xl border-2 text-left transition-colors disabled:opacity-40 ${
                settings.printConnection === 'bluetooth'
                  ? 'border-[#2C2420] bg-[#2C2420] text-[#FDFCF8]'
                  : 'border-[#2C2420]/10 hover:border-[#8B6B4F]/40'
              }`}>
              <div className="font-black text-sm">Bluetooth (စမ်းသပ်ဆဲ)</div>
              <div className="text-[8px] font-bold mt-0.5 opacity-60">Chrome / Edge သာ</div>
            </button>
          </div>
          <div className="text-[9px] opacity-40 font-bold mt-2">iPhone/iPad တွင် တိုက်ရိုက် Thermal ပရင်တာ မရပါ — Browser Dialog / AirPrint ဖြင့်သာ ထုတ်နိုင်ပါသည်။ တိုက်ရိုက် ချိတ်ဆက်မှုသည် ဤစက်အတွက်သာ ဖြစ်ပြီး အခြားစက်သို့ Sync မလုပ်ပါ။</div>
        </Field>

        {settings.printConnection !== 'dialog' && (
          <div className="space-y-3 p-4 bg-[#2C2420]/5 rounded-2xl">
            <div className="text-sm font-black text-[#2C2420]">{pairedPrinterName ? 'ချိတ်ဆက်ထားသော ပရင်တာ — ' + pairedPrinterName : 'ချိတ်ဆက်ထားသော ပရင်တာ မရှိပါ'}</div>
            <div className="flex gap-2">
              <button type="button" onClick={() => { void handlePairPrinter('main'); }} className="flex-1 py-2.5 rounded-xl bg-[#2C2420] text-[#FDFCF8] font-black text-xs">Pair ပရင်တာ</button>
              {pairedPrinterName && (
                <button type="button" onClick={() => handleUnpairPrinter('main')} className="flex-1 py-2.5 rounded-xl border-2 border-[#2C2420]/15 font-black text-xs text-[#2C2420]">Unpair</button>
              )}
            </div>
            {settings.printConnection === 'bluetooth' && (
              <div className="space-y-3">
                <p className="text-[9px] font-bold opacity-50 leading-relaxed">Bluetooth UUID များကို အက်ပ်က အလိုအလျောက် ရှာမပေးပါ — ပရင်တာ၏ လက်စွဲစာအုပ် သို့မဟုတ် ကိုယ်ထည်ပေါ်က တံဆိပ်တွင် ရှာပါ၊ မတွေ့လျှင် ရောင်းချသူထံ မေးပါ။ ပရင်တာ မော်ဒယ်အလိုက် UUID ကွဲပြားနိုင်သည်။</p>
                <Field label="Bluetooth Service UUID">
                  <input className={inp} value={settings.btServiceUuid}
                    onChange={e => handleChange({ btServiceUuid: e.target.value })} placeholder="000018f0-0000-1000-8000-00805f9b34fb" />
                </Field>
                <Field label="Bluetooth Write Characteristic UUID">
                  <input className={inp} value={settings.btWriteUuid}
                    onChange={e => handleChange({ btWriteUuid: e.target.value })} placeholder="00002af1-0000-1000-8000-00805f9b34fb" />
                </Field>
                <Field label="Bluetooth Notify Characteristic UUID">
                  <input className={inp} value={settings.btNotifyUuid}
                    onChange={e => handleChange({ btNotifyUuid: e.target.value })} placeholder="00002af0-0000-1000-8000-00805f9b34fb" />
                </Field>
              </div>
            )}
            <button type="button" onClick={handleTestPrint} disabled={testBusy || ((settings.printConnection as 'dialog' | 'usb' | 'bluetooth') !== 'dialog' && !pairedPrinterName)}
              className="w-full py-3 rounded-2xl bg-[#2C2420] text-[#FDFCF8] font-black text-xs uppercase tracking-widest disabled:opacity-40 flex items-center justify-center gap-2">
              <Printer size={14} /> {testBusy ? 'ပို့နေသည်…' : 'Test Print ထုတ်မည်'}
            </button>
            {testMsg && <div className="text-[11px] font-bold text-[#2C2420]/70 text-center">{testMsg}</div>}
          </div>
        )}

        {settings.printConnection !== 'dialog' && modules.recipe && (
          <div>
            <label className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-2 block text-[#8B6B4F]">မီးဖိုချောင် ပရင်တာ</label>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => handleChange({ kitchenPrinter: 'same' })}
                className={`p-3 rounded-2xl border-2 text-left transition-colors ${
                  settings.kitchenPrinter === 'same'
                    ? 'border-[#2C2420] bg-[#2C2420] text-[#FDFCF8]'
                    : 'border-[#2C2420]/10 hover:border-[#8B6B4F]/40'
                }`}>
                <div className="font-black text-sm">ပြေစာ ပရင်တာနှင့် အတူ</div>
              </button>
              <button type="button" onClick={() => handleChange({ kitchenPrinter: 'separate' })}
                className={`p-3 rounded-2xl border-2 text-left transition-colors ${
                  settings.kitchenPrinter === 'separate'
                    ? 'border-[#2C2420] bg-[#2C2420] text-[#FDFCF8]'
                    : 'border-[#2C2420]/10 hover:border-[#8B6B4F]/40'
                }`}>
                <div className="font-black text-sm">သီးခြား ပရင်တာ</div>
              </button>
            </div>
            {settings.kitchenPrinter === 'separate' && (
              <div className="mt-3 space-y-2">
                <div className="text-sm font-black text-[#2C2420]">{pairedKitchenName ? 'ချိတ်ဆက်ထားသည် — ' + pairedKitchenName : 'မီးဖိုချောင် ပရင်တာ ချိတ်ဆက်ထားခြင်း မရှိပါ'}</div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => { void handlePairPrinter('kitchen'); }} className="flex-1 py-2.5 rounded-xl bg-[#2C2420] text-[#FDFCF8] font-black text-xs">Pair မီးဖိုချောင် ပရင်တာ</button>
                  {pairedKitchenName && (
                    <button type="button" onClick={() => handleUnpairPrinter('kitchen')} className="flex-1 py-2.5 rounded-xl border-2 border-[#2C2420]/15 font-black text-xs text-[#2C2420]">Unpair</button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        <button onClick={previewReceipt}
          className="w-full py-3 border-2 border-dashed border-[#2C2420]/15 rounded-2xl font-black uppercase tracking-widest text-xs text-[#2C2420]/40 hover:border-[#8B6B4F]/50 hover:text-[#8B6B4F] transition-colors flex items-center justify-center gap-2">
          <Printer size={14} /> ပြေစာ Preview ကြည့်မည်
        </button>
      </Section>

      {/* 3a. Dining Tables */}
      {modules.tables && (
      <Section icon={<Store size={18} />} title="စားပွဲ">
        <div className="space-y-2">
          {(diningTablesAll ?? []).length === 0 && (
            <p className="text-xs font-bold text-[#2C2420]/50">စားပွဲ မရှိသေးပါ — အသစ်ထည့်ပါ။</p>
          )}
          {(diningTablesAll ?? []).map(t => (
            <div key={t.id} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#2C2420]/5">
              <div className="min-w-0">
                <div className="font-black text-sm text-[#2C2420]">{t.name}</div>
                <div className="text-[9px] font-bold opacity-50">{t.capacity != null ? 'လူ ' + t.capacity + ' ယောက်' : 'လူဦးရေ မသတ်မှတ်ထား'}{t.active ? '' : ' · အသုံးမပြုပါ'}</div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button onClick={() => openTableModal(t)} className="p-2 rounded-lg hover:bg-white text-[#2C2420]/60" title="ပြင်ဆင်မည်"><Edit2 size={14} /></button>
                <button onClick={() => toggleTableActive(t)} className="px-3 py-2 rounded-lg text-[10px] font-black bg-white text-[#2C2420]/70">
                  {t.active ? 'ပိတ်မည်' : 'ဖွင့်မည်'}
                </button>
              </div>
            </div>
          ))}
        </div>
        <button onClick={() => openTableModal()}
          className="w-full py-3 rounded-xl font-black uppercase tracking-widest text-xs border-2 border-dashed border-[#2C2420]/15 text-[#2C2420]/50 hover:border-[#8B6B4F]/50 hover:text-[#8B6B4F] transition-colors flex items-center justify-center gap-2">
          <Plus size={14} /> စားပွဲ အသစ်ထည့်မည်
        </button>
      </Section>
      )}

      <Modal open={isTableModalOpen} onClose={() => { setIsTableModalOpen(false); setEditingTable(null); }}>
        <div className="space-y-4">
          <h2 className="font-display italic text-xl text-[#2C2420]">{editingTable ? 'စားပွဲ ပြင်ဆင်မည်' : 'စားပွဲ အသစ်ထည့်မည်'}</h2>
          <Field label="စားပွဲအမည် (မဖြစ်မနေ)">
            <input className={inp} value={tableNameInput} onChange={e => setTableNameInput(e.target.value)} placeholder="ဥပမာ Table 1" />
          </Field>
          <Field label="လူဦးရေ (မဖြစ်မနေ မဟုတ်)">
            <input className={inp} type="number" min="1" step="1" value={tableCapacityInput} onChange={e => setTableCapacityInput(e.target.value)} placeholder="ဥပမာ 4" />
          </Field>
          <div className="flex gap-3">
            <button onClick={() => { setIsTableModalOpen(false); setEditingTable(null); }}
              className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs border"
              style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
            <button onClick={saveTable}
              className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs bg-[#2C2420] text-[#FDFCF8]">သိမ်းမည်</button>
          </div>
        </div>
      </Modal>

      {/* 3b. Pricing & Tax */}
      <Section icon={<TrendingUp size={18} />} title="ဈေးနှုန်းနှင့် အခွန် သတ်မှတ်ချက်">
        <Field label={`Global Markup % (ယခု: ${settings.globalMarkupPct ?? 30}%)`}>
          <div className="flex items-center gap-3">
            <input type="range" min="0" max="200" step="1"
              value={settings.globalMarkupPct ?? 30}
              onChange={e => handleChange({ globalMarkupPct: parseFloat(e.target.value) })}
              className="flex-1 accent-[#C5A870]" />
            <div className="relative w-20">
              <input type="number" min="0" max="200" step="0.5"
                value={settings.globalMarkupPct ?? 30}
                onChange={e => handleChange({ globalMarkupPct: parseFloat(e.target.value) || 0 })}
                className="w-full rounded-xl py-3 px-4 text-sm focus:outline-none focus:ring-2 pr-6 font-mono font-black" />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-black opacity-40">%</span>
            </div>
          </div>
          <p className="text-[9px] opacity-40 mt-1 font-bold">
            ဥပမာ — ဝယ်ဈေး 1,000 Ks × {(settings.globalMarkupPct ?? 30)}% = ရောင်းဈေး {Math.ceil(1000 * (1 + (settings.globalMarkupPct ?? 30) / 100)).toLocaleString()} Ks
          </p>
        </Field>

        <div className="border-t pt-4" style={{ borderColor: 'var(--line)' }}>
          <div className="flex items-center justify-between mb-3">
            <div>
              <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>အခွန် (Tax) ထည့်သွင်းမည်</div>
              <div className="text-[9px] font-bold opacity-50">ပြေစာတွင် Tax ထပ်ထည့်ပါမည်</div>
            </div>
            <button type="button"
              onClick={() => handleChange({ taxEnabled: !(settings.taxEnabled ?? false) })}
              className="w-11 h-6 rounded-full transition-colors relative shrink-0"
              style={{ background: (settings.taxEnabled ?? false) ? 'var(--ink)' : 'var(--line-strong)' }}>
              <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all ${(settings.taxEnabled ?? false) ? 'left-6' : 'left-1'}`} />
            </button>
          </div>
          {(settings.taxEnabled ?? false) && (
            <Field label={`Tax % (ယခု: ${settings.taxPct ?? 0}%)`}>
              <div className="flex items-center gap-3">
                <input type="range" min="0" max="30" step="0.5"
                  value={settings.taxPct ?? 0}
                  onChange={e => handleChange({ taxPct: parseFloat(e.target.value) })}
                  className="flex-1 accent-[#C5A870]" />
                <div className="relative w-20">
                  <input type="number" min="0" max="30" step="0.5"
                    value={settings.taxPct ?? 0}
                    onChange={e => handleChange({ taxPct: parseFloat(e.target.value) || 0 })}
                    className="w-full rounded-xl py-3 px-4 text-sm focus:outline-none focus:ring-2 pr-6 font-mono font-black" />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-black opacity-40">%</span>
                </div>
              </div>
            </Field>
          )}
          <p className="text-[9px] opacity-40 mt-2 font-bold">ဥပမာ — စုစုပေါင်း 10,000 Ks + Tax 5% = 10,500 Ks</p>
        </div>
      </Section>

      {/* 3d. Loyalty + Tiers (v2.7) — hidden while the module is OFF.
          The stored values round-trip through saves while hidden. */}
      {modules.loyalty && (
      <Section icon={<Award size={18} />} title="Loyalty + အဆင့်">
        <p className="text-[9px] font-bold opacity-50 -mt-2">အဆင့်ကို ဝယ်သူ ရောက်ဖူးသော အမြင့်ဆုံး စုစုပေါင်းဝယ်ယူငွေ မှ အလိုအလျောက် တွက်ပါသည်။ အဆင့်တက်လျှင် ချက်ချင်းပြောင်းပြီး၊ Return ကြောင့် ဘယ်တော့မှ အဆင့်မကျပါ။ အကျိုးခံစားခွင့်မှာ အမှတ်ပိုရခြင်းသာ ဖြစ်ပါသည်။</p>
        <div className="grid grid-cols-2 gap-4">
          <Field label="အမှတ်ရနှုန်း — ဘယ်လောက် Ks ရောင်းရင် 1 မှတ် ရမလဲ">
            <input className={inp} type="number" min="1" step="1" value={loyaltyDraft.pointsPerAmount}
              onChange={e => setLoyaltyDraft(d => ({ ...d, pointsPerAmount: e.target.value }))} />
          </Field>
          <Field label="အမှတ်တန်ဖိုး (Ks / 1 မှတ်)">
            <input className={inp} type="number" min="1" step="1" value={loyaltyDraft.pointsRedeemValue}
              onChange={e => setLoyaltyDraft(d => ({ ...d, pointsRedeemValue: e.target.value }))} />
          </Field>
          <Field label="ငွေ အဆင့် — စုစုပေါင်း ရောင်းအား (Ks)">
            <input className={inp} type="number" min="1" step="1000" value={loyaltyDraft.tier2Threshold}
              onChange={e => setLoyaltyDraft(d => ({ ...d, tier2Threshold: e.target.value }))} />
          </Field>
          <Field label="ရွှေ အဆင့် — စုစုပေါင်း ရောင်းအား (Ks)">
            <input className={inp} type="number" min="1" step="1000" value={loyaltyDraft.tier3Threshold}
              onChange={e => setLoyaltyDraft(d => ({ ...d, tier3Threshold: e.target.value }))} />
          </Field>
          <Field label="ပုံမှန် အဆင့် မြှောက်ကိန်း (×)">
            <input className={inp} type="number" min="0.1" step="0.1" value={loyaltyDraft.tier1Multiplier}
              onChange={e => setLoyaltyDraft(d => ({ ...d, tier1Multiplier: e.target.value }))} />
          </Field>
          <Field label="ငွေ အဆင့် မြှောက်ကိန်း (×)">
            <input className={inp} type="number" min="0.1" step="0.1" value={loyaltyDraft.tier2Multiplier}
              onChange={e => setLoyaltyDraft(d => ({ ...d, tier2Multiplier: e.target.value }))} />
          </Field>
          <Field label="ရွှေ အဆင့် မြှောက်ကိန်း (×)">
            <input className={inp} type="number" min="0.1" step="0.1" value={loyaltyDraft.tier3Multiplier}
              onChange={e => setLoyaltyDraft(d => ({ ...d, tier3Multiplier: e.target.value }))} />
          </Field>
        </div>
        {loyaltyError && (
          <p className="text-xs font-black text-red-500">{loyaltyError}</p>
        )}
        <p className="text-[9px] font-bold opacity-50">ဤအကွက် ၇ ခုသည် အောက်က Loyalty ဆက်တင် သိမ်းမည် ခလုတ်ဖြင့်မှ သိမ်းသည် — အထက်က သိမ်းမည် ခလုတ်ဖြင့် မသိမ်းပါ။</p>
        <button onClick={saveLoyaltySettings}
          className="w-full py-3 rounded-xl font-black uppercase tracking-widest text-xs"
          style={{ background: 'var(--gold)', color: 'var(--ink)' }}>
          Loyalty ဆက်တင် သိမ်းမည်
        </button>
        <p className="text-[9px] font-bold opacity-40">Module ပိတ်ထားစဉ် သိမ်းဆည်းလျှင်လည်း ဤတန်ဖိုးများ မပျက်ပါ — ပြန်ဖွင့်လျှင် အတိုင်းပြန်ရပါသည်။</p>
      </Section>
      )}

      {/* 3c. Barcode Toggle */}
      <Section icon={<Barcode size={18} />} title="Barcode သတ်မှတ်ချက်">
        <div className="flex items-center justify-between p-3 rounded-xl" style={{ background: 'var(--card2)' }}>
          <div>
            <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>Barcode Feature ဖွင့်မည်</div>
            <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>
              ပိတ်ရင် Inventory မှာ Barcode Field ပျောက်မည်
            </div>
          </div>
          <button type="button"
            onClick={() => handleChange({ barcodeEnabled: !(settings.barcodeEnabled ?? true) })}
            className="w-11 h-6 rounded-full transition-colors relative shrink-0"
            style={{ background: (settings.barcodeEnabled ?? true) ? 'var(--ink)' : 'var(--line-strong)' }}>
            <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all ${(settings.barcodeEnabled ?? true) ? 'left-6' : 'left-1'}`} />
          </button>
        </div>
      </Section>

      {/* 5. Users */}
      {isAdmin && (
        <Section icon={<Users size={18} />} title="ဝန်ထမ်းများ">
          <div className="flex justify-end">
            <button onClick={() => openUserModal()}
              className="flex items-center gap-2 px-4 py-2 bg-[#2C2420] text-[#FDFCF8] rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-[#8B6B4F] transition-colors">
              <Plus size={13} /> ဝန်ထမ်းအသစ်
            </button>
          </div>
          <div className="space-y-2">
            {users?.map(user => (
              <div key={user.id} className="flex items-center justify-between p-4 bg-[#2C2420]/3 rounded-2xl border border-[#2C2420]/5">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-[#2C2420]/10 flex items-center justify-center font-black text-sm">
                    {user.username[0].toUpperCase()}
                  </div>
                  <div>
                    <div className="font-bold text-sm text-[#2C2420] flex items-center gap-2">
                      {user.username}
                      {user.username === session?.username && (
                        <span className="text-[7px] bg-[#2C2420] text-[#FDFCF8] px-1.5 py-0.5 rounded-full font-black uppercase tracking-widest">ကိုယ်</span>
                      )}
                      {user.lockedUntil && user.lockedUntil > Date.now() && (
                        <span className="text-[7px] bg-amber-500 text-white px-1.5 py-0.5 rounded-full font-black uppercase tracking-widest">သော့ခတ်ထား</span>
                      )}
                      {!user.active && (
                        <span className="text-[7px] bg-red-500 text-white px-1.5 py-0.5 rounded-full font-black uppercase tracking-widest">အသုံးမပြုပါ</span>
                      )}
                    </div>
                    <div className="text-[9px] opacity-40 uppercase font-black tracking-widest">{user.role}</div>
                  </div>
                </div>
                <div className="flex gap-1">
                  <button onClick={() => openUserModal(user)}
                    className="p-2 hover:bg-[#2C2420]/5 rounded-xl text-[#2C2420]"><Edit2 size={14} /></button>
                  {user.lockedUntil && user.lockedUntil > Date.now() && (
                    <button onClick={async () => { const m = await import('@/lib/sync'); const r = await m.unlockStaffMember(user.id!); if (!r.ok) alert(r.error ?? 'သော့ဖွင့်၍ မရပါ'); }}
                      className="p-2 hover:bg-amber-50 text-amber-500 rounded-xl" title="သော့ဖွင့်မည်" aria-label="သော့ဖွင့်မည်"><Lock size={14} /></button>
                  )}
                  <button onClick={async () => {
                    if (user.username === session?.username) return alert('မိမိကိုယ်တိုင် မဖျက်နိုင်ပါ');
                    if (confirm(`"${user.username}" ကို ဖျက်မည်လား?`)) { const m = await import('@/lib/sync'); const r = await m.deleteStaffMember(user.id!); if (!r.ok) alert(r.error ?? 'ဖျက်၍ မရပါ'); }
                  }} className="p-2 hover:bg-red-50 text-red-400 rounded-xl"><Trash2 size={14} /></button>
                </div>
              </div>
            ))}
          </div>
        </Section>
      )}

      {!isAdmin && (
        <p className="text-[9px] font-bold opacity-50">ဝန်ထမ်းများ ကဏ္ဍကို Admin သာလျှင် မြင်ရသည်။</p>
      )}

      {/* 6. PIN Change */}
      <Section icon={<Lock size={18} />} title="PIN ပြောင်းရန် (၈ လုံး)">
        <form onSubmit={handleChangeSelfPin} className="space-y-4">
          <Field label="လက်ရှိ PIN">
            <input type={showPin ? 'text' : 'password'} inputMode="numeric" maxLength={8} required
              className={`${inp} font-mono tracking-widest`}
              value={currentPin} onChange={e => setCurrentPin(e.target.value)} placeholder="••••••••" />
          </Field>
          <Field label="PIN အသစ်">
            <div className="relative">
              <input type={showPin ? 'text' : 'password'} inputMode="numeric" maxLength={8} required
                className={`${inp} pr-12 font-mono tracking-widest`}
                value={newPin} onChange={e => setNewPin(e.target.value)} placeholder="••••••••" />
              <button type="button" onClick={() => setShowPin(v => !v)}
                className="absolute right-4 top-1/2 -translate-y-1/2 opacity-40">
                {showPin ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </Field>
          <Field label="PIN ထပ်ရိုက်">
            <input type={showPin ? 'text' : 'password'} inputMode="numeric" maxLength={8} required
              className={`${inp} font-mono tracking-widest`}
              value={confirmPin} onChange={e => setConfirmPin(e.target.value)} placeholder="••••••••" />
          </Field>
          {pinMsg && (
            <p className={`text-xs font-bold ${pinMsg.type === 'error' ? 'text-red-500' : 'text-emerald-600'}`}>{pinMsg.text}</p>
          )}
          <button type="submit"
            className="w-full py-3.5 bg-[#2C2420] text-[#FDFCF8] rounded-xl font-black uppercase tracking-widest text-xs hover:bg-[#8B6B4F] transition-colors">
            PIN ပြောင်းမည်
          </button>
          <p className="text-[9px] font-bold opacity-50 mt-3">PIN သော့ခတ်ခံရလျှင် Master Admin က ဝန်ထမ်းစာရင်းမှ သော့ဖွင့်နိုင်သည်။</p>
        </form>
      </Section>

      {/* 7. Danger Zone */}
      {isAdmin && (
        <div className="bg-white rounded-3xl border border-red-100 shadow-sm overflow-hidden">
          <div className="flex items-center gap-3 px-6 py-4 border-b border-red-50 bg-red-50/50">
            <div className="p-2 bg-red-100 rounded-xl text-red-500"><Shield size={18} /></div>
            <h3 className="font-display italic text-xl text-red-600">အန္တရာယ် ဇုန်</h3>
          </div>
          <div className="p-6 space-y-4">
            <p className="text-xs text-red-400 font-bold leading-relaxed">ရောင်းချမှု၊ ပစ္စည်း၊ ဝယ်သူ၊ လခ၊ သင်တန်း စသော လုပ်ငန်းဒေတာများ ဖျက်ပါမည်။ ဝန်ထမ်းစာရင်း၊ ဆက်တင်နှင့် ဆိုင်အကောင့် မပျက်ပါ။ ဖျက်ပြီးလျှင် ပြန်မရနိုင်ပါ — မဖျက်မီ ဒေတာ မိတ္တူ ထုတ်ထားပါ။</p>
            <button onClick={async () => {
              if (!isAdmin) return;
              if (confirm('သတိ! ဒေတာ အားလုံး ပြန်မရနိုင်အောင် ဖျက်မည်။ ဆက်လုပ်မည်လား?')) {
                // Explicit list (section 3.9): business data only. The
                // staff mirror, sessions, settings and the sync outbox are
                // NEVER wiped here; shop sign-out / shop switch owns those.
                await Promise.all([
                  db.products.clear(), db.sales.clear(), db.customers.clear(),
                  db.vouchers.clear(), db.syncLogs.clear(), db.expenses.clear(),
                  db.credits.clear(), db.creditPayments.clear(),
                  db.priceLogs.clear(), db.suppliers.clear(), db.purchaseOrders.clear(),
                  db.cashSessions.clear(), db.assets.clear(), db.assetRepairs.clear(),
                  db.diningTables.clear(), db.quotations.clear(), db.feePlans.clear(),
                  db.students.clear(), db.feeBills.clear(), db.feePayments.clear(),
                  db.courses.clear(), db.courseBatches.clear(), db.enrollments.clear(),
                ]);
                window.location.reload();
              }
            }} className="w-full py-3.5 bg-red-50 text-red-600 border border-red-200 rounded-xl font-black uppercase tracking-widest text-xs hover:bg-red-100 transition-colors">
              ဒေတာ အားလုံး ဖျက်မည်
            </button>
          </div>
        </div>
      )}

      {/* 7b. Cloud Sync */}
      <Section icon={<RefreshCw size={18} />} title="Cloud Sync">
        <div className="space-y-3">
          <div className="text-sm font-black text-[#2C2420]">
            {shop ? ('ဆိုင်အကောင့်: ' + shop.email) : 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ'}
          </div>
          <p className="text-[9px] font-bold opacity-50 leading-relaxed">
            {shopState === 'signed-in' && (uploadState === 'pending' || uploadState === 'later')
              ? (uploadState === 'pending'
                ? 'ဒေတာ Cloud သို့ တင်ရန် စောင့်နေသည် — အလိုအလျောက် ပို့ဆောင်ခြင်း မဟုတ်ပါ။'
                : 'ဒေတာ Cloud သို့ မတင်ရသေးပါ — အောက်က Upload လုပ်မည် ကို နှိပ်ပါ။')
              : shopState === 'signed-in'
                ? 'ချိတ်ဆက်ထားသည် — ဒေတာများ Cloud သို့ အလိုအလျောက် ပို့ဆောင်နေသည်။'
                : shopState === 'cached-offline'
                  ? 'အင်တာနက်မရှိပါ — စက်တွင်းဒေတာဖြင့် သုံးနေသည်။ အင်တာနက်ရလျှင် အလိုအလျောက် ပို့ဆောင်မည်။'
                  : 'ဆိုင်အကောင့် ဝင်ထားခြင်း မရှိပါ — အက်ပ်ကို ဖွင့်လျှင် ဆိုင်အကောင့် ဝင်ရမည်။'}
          </p>
          <p className="text-[9px] font-bold opacity-50 leading-relaxed">Upload လုပ်မည် ခလုတ်သည် ဒေတာ Cloud သို့ မတင်ရသေးချိန်မှသာ ပေါ်သည်။</p>
          {(uploadState === 'later' || uploadState === 'pending') && (
            <button onClick={() => { void triggerUpload(); }}
              className="w-full py-3 bg-[#2C2420] text-[#FDFCF8] rounded-xl font-black uppercase tracking-widest text-xs hover:bg-[#8B6B4F] transition-colors">
              Upload လုပ်မည်
            </button>
          )}
          {shop && (
            <button onClick={() => { void startPhotoMigrationIfNeeded(shop.uid).then(p => setPhotoMsg(p.paused ? 'ဓာတ်ပုံ ပို့ခြင်း ခေတ္တ ရပ်ထားသည် — ' + p.done + '/' + p.total : 'ဓာတ်ပုံ ' + p.done + '/' + p.total + ' ပို့ပြီးပါပြီ။')).catch(() => setPhotoMsg('ဓာတ်ပုံ ပို့၍ မရပါ။')); }}
              className="w-full py-3 border-2 border-dashed border-[#2C2420]/15 rounded-xl font-black uppercase tracking-widest text-xs text-[#2C2420]/60 hover:border-[#8B6B4F]/50 hover:text-[#8B6B4F] transition-colors">
              ဓာတ်ပုံများ Cloud သို့ ပို့မည်
            </button>
          )}
          {photoMsg && (<p className="text-[9px] font-bold opacity-60 leading-relaxed">{photoMsg}</p>)}
          {shop && (
            <button onClick={() => { if (confirm('ဆိုင်အကောင့်မှ ထွက်မည်လား? စက်တွင်းဒေတာ ဆက်ရှိမည်။')) void signOutShop(); }}
              className="w-full py-3 border border-[#2C2420]/10 rounded-xl font-black uppercase tracking-widest text-xs text-[#2C2420]/70 hover:bg-red-50 hover:text-red-500 transition-colors">
              ဆိုင်အကောင့်မှ ထွက်မည်
            </button>
          )}
        </div>
      </Section>

      {/* 7c. Data Backup (export + admin import) */}
      <Section icon={<Download size={18} />} title="ဒေတာ မိတ္တူ (Backup)">
        <p className="text-[9px] font-bold opacity-50 leading-relaxed">လုပ်ငန်းဒေတာ ဇယားအားလုံး (ပစ္စည်း၊ ရောင်းချမှု၊ ဝယ်သူ၊ အကြွေး၊ လခ၊ သင်တန်း အပါအဝင်) ကို JSON ဖိုင်အဖြစ် ထုတ်ယူနိုင်သည်။ ဝန်ထမ်းအချက်အလက်နှင့် လော့ဂ်အင် အချက်အလက်များ မပါဝင်ပါ။{canImportBackup ? ' Backup ပြန်သွင်းလျှင် လက်ရှိဒေတာ အားလုံးကို အစားထိုးမည်။' : ''}</p>
        <button onClick={() => { void exportBackup(); }}
          className="w-full py-3 bg-[#2C2420] text-[#FDFCF8] rounded-xl font-black uppercase tracking-widest text-xs hover:bg-[#8B6B4F] transition-colors">
          ဒေတာ မိတ္တူ ထုတ်မည် (JSON)
        </button>
        {canImportBackup && (
          <React.Fragment>
            <input ref={backupFileRef} type="file" accept="application/json,.json" className="hidden"
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importBackupFile(f); }} />
            <button onClick={() => backupFileRef.current?.click()} disabled={backupBusy}
              className="w-full py-3 border-2 border-dashed border-[#2C2420]/15 rounded-xl font-black uppercase tracking-widest text-xs text-[#2C2420]/60 hover:border-[#8B6B4F]/50 hover:text-[#8B6B4F] transition-colors disabled:opacity-40">
              {backupBusy ? 'သွင်းနေသည်…' : 'Backup ပြန်သွင်းမည် (JSON)'}
            </button>
          </React.Fragment>
        )}
        {backupMsg && (<p className="text-[9px] font-bold opacity-60 leading-relaxed">{backupMsg}</p>)}
      </Section>

      {/* 8. Version / Change Log (Cloud Sync section above) */}
      <Section icon={<RefreshCw size={18} />} title="ဗားရှင်း">
        <div className="text-sm font-black text-[#2C2420]">လက်ရှိဗားရှင်း: {versionInfo ? versionInfo.version : '—'}</div>
        {versionInfo && versionInfo.changesMy && versionInfo.changesMy.length > 0 ? (
          <div>
            <div className="text-xs font-black mb-2 text-[#2C2420]">ဤ Version မှာ ပြောင်းလဲထားသည်များကတော့</div>
            <ul className="list-disc pl-5 space-y-1 text-xs font-bold text-[#2C2420]/70">
              {versionInfo.changesMy.map((c, i) => (<li key={i}>{c}</li>))}
            </ul>
          </div>
        ) : (
          <p className="text-xs font-bold text-[#2C2420]/50">ဗားရှင်းအချက်အလက် မရသေးပါ — အင်တာနက်ရှိမှ Update စစ်ဆေးမည် ကို နှိပ်ပါ။</p>
        )}
        {versionMsg && (
          <p className={versionError ? 'text-xs font-bold text-red-500' : 'text-xs font-bold text-emerald-600'}>{versionMsg}</p>
        )}
        <div className="flex gap-3">
          <button onClick={() => { void handleCheckVersion(); }} disabled={checkingVersion}
            className="flex-1 py-3 bg-[#2C2420] text-[#FDFCF8] rounded-xl font-black uppercase tracking-widest text-xs hover:bg-[#8B6B4F] transition-colors disabled:opacity-40">
            {checkingVersion ? 'စစ်ဆေးနေပါသည်…' : 'Update စစ်ဆေးမည်'}
          </button>
          {versionInfo && loadedVersion && versionInfo.version !== loadedVersion && (
            <button onClick={() => { window.dispatchEvent(new CustomEvent('st-pos:apply-update')); }}
              className="flex-1 py-3 bg-[#8B6B4F] text-[#FDFCF8] rounded-xl font-black uppercase tracking-widest text-xs hover:bg-[#2C2420] transition-colors">
              Update လုပ်မည်
            </button>
          )}
        </div>
      </Section>

      <SaveToast show={saveToast} />

      {/* User Modal */}
      <Modal open={isUserModalOpen} onClose={() => setIsUserModalOpen(false)}>
        <div className="flex justify-between items-center mb-5">
          <h2 className="font-display italic text-xl text-[#2C2420]">{editingUser ? 'ဝန်ထမ်းပြင်ရန်' : 'ဝန်ထမ်းအသစ်'}</h2>
          <button onClick={() => setIsUserModalOpen(false)} className="p-1.5 hover:bg-[#2C2420]/5 rounded-full"><X size={20} /></button>
        </div>
        <form onSubmit={handleUserSubmit} className="space-y-4">
          <Field label="အသုံးပြုသူအမည်">
            <input name="username" defaultValue={editingUser?.username} required className={inp} />
            <p className="text-[9px] font-bold opacity-50 mt-1">အမည်တူ ဝန်ထမ်း ရှိနေလျှင် သိမ်းဆည်း၍မရပါ။</p>
          </Field>
          <Field label={editingUser ? 'PIN (ချန်ထားလျှင် မပြောင်းပါ)' : 'PIN (၈ လုံး တိတိ)'}>
            <input name="pin" type="password" inputMode="numeric" maxLength={8}
              required={!editingUser} placeholder="••••••••" className={`${inp} font-mono tracking-widest`} />
          </Field>
          <Field label="အခန်းကဏ္ဍ">
            <div className="grid grid-cols-3 gap-2">
              {ROLES.map(r => (
                <label key={r.value} className="cursor-pointer">
                  <input type="radio" name="role" value={r.value}
                    defaultChecked={editingUser ? editingUser.role === r.value : r.value === 'cashier'}
                    onChange={() => setCustomPerms(ROLE_DEFAULTS[r.value] ?? ['pos'])}
                    className="sr-only peer" />
                  <div className="p-3 rounded-xl border-2 border-[#2C2420]/10 peer-checked:border-[#2C2420] peer-checked:bg-[#2C2420] peer-checked:text-[#FDFCF8] transition-colors text-center cursor-pointer">
                    <div className="font-black text-xs">{r.label}</div>
                    <div className="text-[8px] mt-0.5 opacity-60">{r.desc}</div>
                  </div>
                </label>
              ))}
            </div>
          </Field>

          {/* Permission Checkboxes */}
          <div>
            <div className="text-[9px] font-black uppercase tracking-widest mb-2 flex items-center justify-between"
              style={{ color: 'var(--gold)', opacity: 0.8 }}>
              <span>ခွင့်ပြုချက်များ</span>
              <span className="text-[8px] opacity-50 normal-case font-bold tracking-normal">Role ပြောင်းရင် auto-reset</span>
            </div>
            <div className="space-y-2 rounded-xl p-3" style={{ background: 'var(--card2)', border: '1px solid var(--line)' }}>
              {ALL_PERMISSIONS.map(p => (
                <label key={p.key} className="flex items-start gap-3 cursor-pointer">
                  <input type="checkbox"
                    className="mt-0.5 w-4 h-4 accent-[#2C2420] shrink-0 cursor-pointer"
                    checked={customPerms.includes(p.key as PermKey)}
                    onChange={e => setCustomPerms(prev =>
                      e.target.checked ? [...prev, p.key as PermKey] : prev.filter(x => x !== p.key)
                    )} />
                  <div className="min-w-0">
                    <div className="text-xs font-black" style={{ color: 'var(--ink)' }}>{p.label}</div>
                    <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>{p.desc}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>

          <div className="flex gap-3 pt-2">
            <button type="button" onClick={() => setIsUserModalOpen(false)}
              className="flex-1 py-3 border border-[#2C2420]/10 rounded-xl font-black uppercase tracking-widest text-xs">မလုပ်ပါ</button>
            <button type="submit"
              className="flex-1 py-3 bg-[#2C2420] text-[#FDFCF8] rounded-xl font-black uppercase tracking-widest text-xs hover:bg-[#8B6B4F]">
              {editingUser ? 'ပြင်မည်' : 'ထည့်မည်'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}