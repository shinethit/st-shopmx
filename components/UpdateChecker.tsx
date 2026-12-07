'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type VersionInfo = {
  version: string;
  buildNumber?: number;
  changesMy?: string[];
  changesEn?: string[];
};

export default function UpdateChecker() {
  const [loadedVersion, setLoadedVersion] = useState<string | null>(null);
  const [latest, setLatest] = useState<VersionInfo | null>(null);
  const [showUpdate, setShowUpdate] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateProgress, setUpdateProgress] = useState('');
  const [isOffline, setIsOffline] = useState(false);
  const checkingRef = useRef(false);
  const [countdown, setCountdown] = useState(10);
  const countdownStartedRef = useRef(false);

  const fetchVersion = useCallback(async (): Promise<VersionInfo | null> => {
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
  }, []);

  const checkForUpdate = useCallback(async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    try {
      if (typeof window !== 'undefined' && process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator) {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) await reg.update().catch(() => {});
        } catch {}
      }
      const info = await fetchVersion();
      if (!info) return;
      if (loadedVersion === null) {
        setLoadedVersion(info.version);
        setLatest(info);
        return;
      }
      if (info.version !== loadedVersion) {
        setLatest(info);
        setShowUpdate(true);
      }
    } finally {
      checkingRef.current = false;
    }
  }, [fetchVersion, loadedVersion]);

  const applyUpdate = useCallback(async () => {
    if (updating) return;
    setUpdating(true);
    setUpdateProgress('အသစ်ယူနေပါသည်… ခဏစောင့်ပါ။');
    try {
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        const worker = reg ? reg.waiting || reg.installing : null;
        if (worker) worker.postMessage('SKIP_WAITING');
      } catch {}
      setUpdateProgress('အဟောင်းဖိုင်တွေ ရှင်းပြီး ပြန်ဖွင့်နေပါသည်…');
      const cleanup = (async () => {
        try {
          if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
          }
        } catch {}
        try {
          if (typeof caches !== 'undefined') {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
          }
        } catch {}
      })();
      await Promise.race([cleanup, new Promise((r) => setTimeout(r, 3000))]);
      const url = new URL(window.location.href);
      url.searchParams.set('v', String(Date.now()));
      window.location.href = url.toString();
    } catch {
      window.location.reload();
    }
  }, [updating]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    setIsOffline(!navigator.onLine);
    void checkForUpdate();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void checkForUpdate();
    };
    const onOnline = () => {
      setIsOffline(false);
      void checkForUpdate();
    };
    const onOffline = () => setIsOffline(true);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [checkForUpdate]);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return undefined;
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return undefined;
    let cancelled = false;
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      if (cancelled) return;
      reg.update().catch(() => {});
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        if (worker) {
          worker.addEventListener('statechange', () => {
            // No auto-reload here: the version.json check above
            // drives the FORCED update (countdown, then apply).
          });
        }
      });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const onApplyUpdate = () => { void applyUpdate(); };
    window.addEventListener('st-pos:apply-update', onApplyUpdate);
    return () => window.removeEventListener('st-pos:apply-update', onApplyUpdate);
  }, [applyUpdate]);

  // Forced update: once the modal shows, a 10-second countdown
  // runs and applyUpdate() fires automatically. The countdown
  // arms exactly once (countdownStartedRef), so a repeat
  // version.json check mid-countdown never restarts it. The
  // existing updating flag guards double-apply.
  useEffect(() => {
    if (showUpdate && !countdownStartedRef.current) {
      countdownStartedRef.current = true;
      setCountdown(10);
    }
  }, [showUpdate]);

  useEffect(() => {
    if (!showUpdate || !countdownStartedRef.current || updating) return undefined;
    if (countdown <= 0) {
      void applyUpdate();
      return undefined;
    }
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [showUpdate, countdown, updating, applyUpdate]);

  const changes = latest && latest.changesMy && latest.changesMy.length > 0
    ? latest.changesMy
    : (latest && latest.changesEn ? latest.changesEn : []);
  const usingEnFallback = !(latest && latest.changesMy && latest.changesMy.length > 0) && (latest?.changesEn?.length ?? 0) > 0;

  return (
    <>
      {isOffline && (
        <div className="fixed bottom-3 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#2C2420] text-[#FDFCF8] text-xs font-bold shadow-2xl pointer-events-none">
          Offline — ဒေတာ စက်ထဲမှာ သိမ်းထားပါမည်
        </div>
      )}
      {showUpdate && latest && loadedVersion && latest.version !== loadedVersion && (
        <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" />
          <div className="relative w-full sm:max-w-lg bg-[#FDFCF8] rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <h2 className="font-display italic text-xl text-[#2C2420] mb-1">ဗားရှင်းအသစ် ရရှိပါပြီ</h2>
            <p className="text-xs font-bold text-[#2C2420]/60 mb-4">လက်ရှိဗားရှင်း {loadedVersion} — အသစ်ဗားရှင်း {latest.version}</p>
            <div className="text-sm font-black text-[#2C2420] mb-2">ဤ Version မှာ ပြောင်းလဲထားသည်များကတော့</div>
            {usingEnFallback && (<p className="text-[10px] font-bold text-[#8B6B4F] mb-2">မြန်မာဘာသာ ပြောင်းလဲချက် မရှိသေးပါ — အင်္ဂလိပ်လို ပြထားသည်။</p>)}
            <ul className="list-disc pl-5 space-y-1 text-xs font-bold text-[#2C2420]/70 mb-5 max-h-40 overflow-y-auto">
              {changes.map((c, i) => (<li key={i}>{c}</li>))}
            </ul>
            {updating && updateProgress && (
              <p className="text-xs font-bold text-[#8B6B4F] mb-3">{updateProgress}</p>
            )}
            {!updating && (
              <p className="text-xs font-bold text-[#8B6B4F] mb-3">{String(countdown).replace(/\d/g, (d) => '၀၁၂၃၄၅၆၇၈၉'[Number(d)])} စက္ကန့်အတွင်း အလိုအလျောက် Update လုပ်ပါမည် — မသိမ်းရသေးသော စာရင်းများ ပျက်နိုင်ပါသည်။ ရောင်းချမှု လုပ်နေလျှင် အမြန် အပြီးသတ်ပါ။</p>
            )}
            <div className="flex gap-3">
              <button onClick={() => { void applyUpdate(); }} disabled={updating}
                className="flex-1 py-3.5 bg-[#2C2420] text-[#FDFCF8] rounded-xl font-black uppercase tracking-widest text-xs hover:bg-[#8B6B4F] transition-colors disabled:opacity-40">
                {updating ? 'အသစ်ယူနေပါသည်…' : 'Update လုပ်မည်'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
