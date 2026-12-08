'use client';

/**
 * BarcodeScanner — Camera-based QR/Barcode reader
 *
 * Strategy:
 * 1. Try native BarcodeDetector API (Chrome 88+, Android Chrome) — zero bundle cost
 * 2. If unavailable, load @zxing/browser from CDN as fallback
 *
 * Usage:
 *   <BarcodeScanner open={open} onClose={onClose} onDetected={(code) => ...} />
 */

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { X, Camera, Zap, RefreshCw } from 'lucide-react';

// ── Types ─────────────────────────────────────────────────────
interface BarcodeScannerProps {
  open: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
}

// Native BarcodeDetector typings (not in TS lib yet)
declare class BarcodeDetector {
  constructor(options?: { formats: string[] });
  detect(image: ImageBitmapSource): Promise<Array<{ rawValue: string; format: string }>>;
  static getSupportedFormats(): Promise<string[]>;
}

const SUPPORTED_FORMATS = [
  'qr_code', 'ean_13', 'ean_8', 'code_128', 'code_39',
  'code_93', 'upc_a', 'upc_e', 'itf', 'pdf417', 'data_matrix',
];

function useBarcodeDetector() {
  const detectorRef = useRef<BarcodeDetector | null>(null);
  const [ready, setReady] = useState(false);
  const [method, setMethod] = useState<'native' | 'zxing' | 'none'>('none');

  useEffect(() => {
    async function init() {
      // Try native BarcodeDetector
      if ('BarcodeDetector' in window) {
        try {
          const supported = await BarcodeDetector.getSupportedFormats();
          const formats = SUPPORTED_FORMATS.filter(f => supported.includes(f));
          detectorRef.current = new BarcodeDetector({ formats: formats.length ? formats : ['qr_code', 'ean_13', 'code_128'] });
          setMethod('native');
          setReady(true);
          return;
        } catch {
          // fall through
        }
      }

      // Fallback: dynamically load ZXing from unpkg
      try {
        await new Promise<void>((resolve, reject) => {
          const s = document.createElement('script');
          s.src = 'https://unpkg.com/@zxing/browser@0.1.5/umd/index.min.js';
          s.onload = () => resolve();
          s.onerror = () => reject();
          document.head.appendChild(s);
        });
        setMethod('zxing');
        setReady(true);
      } catch {
        setMethod('none');
        setReady(false);
      }
    }
    init();
  }, []);

  return { detectorRef, ready, method };
}

export function BarcodeScanner({ open, onClose, onDetected }: BarcodeScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const zxingRef = useRef<unknown>(null);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [lastDetected, setLastDetected] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torch, setTorch] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);

  const { detectorRef, ready, method } = useBarcodeDetector();

  // ── Start camera ────────────────────────────────────────────
  const startCamera = useCallback(async (facing: 'environment' | 'user') => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setCameraError(null);
    setScanning(false);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: facing,
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;

      // Check torch support
      const track = stream.getVideoTracks()[0];
      const caps = track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
      setTorchSupported(!!caps?.torch);

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.onloadedmetadata = () => {
          videoRef.current?.play();
          setScanning(true);
        };
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setCameraError('Camera ကို ခွင့်မပြုသေးပါ။ Browser settings တွင် Camera permission ခွင့်ပြုပါ။');
      } else {
        setCameraError('Camera ဖွင့်မရပါ။ Device မှ camera ရှိ/မရှိ စစ်ဆေးပါ။');
      }
    }
  }, []);

  // ── Stop camera ─────────────────────────────────────────────
  const stopCamera = useCallback(() => {
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setScanning(false);
    setTorch(false);
  }, []);

  // ── Toggle torch ────────────────────────────────────────────
  const toggleTorch = useCallback(async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const newTorch = !torch;
    try {
      await track.applyConstraints({ advanced: [{ torch: newTorch } as MediaTrackConstraintSet] });
      setTorch(newTorch);
    } catch { /* ignore */ }
  }, [torch, torchSupported]);

  // ── Flip camera ─────────────────────────────────────────────
  const flipCamera = useCallback(() => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    startCamera(next);
  }, [facingMode, startCamera]);

  // ── Scan loop ────────────────────────────────────────────────
  useEffect(() => {
    if (!scanning || !ready || !videoRef.current || !canvasRef.current) return;

    const video = videoRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    let lastScan = 0;
    const INTERVAL = 300; // scan every 300ms
    let detected = false;

    async function scanFrame(ts: number) {
      if (detected) return;
      if (!ctx) return;
      if (ts - lastScan > INTERVAL && video.readyState === video.HAVE_ENOUGH_DATA) {
        lastScan = ts;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0);

        try {
          let code: string | null = null;

          if (method === 'native' && detectorRef.current) {
            const results = await detectorRef.current.detect(canvas);
            if (results.length > 0) code = results[0].rawValue;
          } else if (method === 'zxing') {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const zxing = (window as any)['ZXingBrowser'];
            if (zxing && !zxingRef.current) {
              const hints = new Map();
              zxingRef.current = new zxing.BrowserMultiFormatReader(hints);
            }
            if (zxingRef.current) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const result = await (zxingRef.current as any).decodeFromCanvas(canvas);
              if (result) code = result.getText();
            }
          }

          if (code) {
            detected = true;
            setLastDetected(code);
            // Haptic feedback
            if ('vibrate' in navigator) navigator.vibrate([50, 30, 50]);
            setTimeout(() => {
              stopCamera();
              onDetected(code!);
            }, 400); // brief pause so user sees the green flash
            return;
          }
        } catch { /* decode fail — try next frame */ }
      }
      rafRef.current = requestAnimationFrame(scanFrame);
    }

    rafRef.current = requestAnimationFrame(scanFrame);
    return () => { if (rafRef.current) cancelAnimationFrame(rafRef.current); };
  }, [scanning, ready, method, detectorRef, stopCamera, onDetected]);

  // ── Lifecycle ────────────────────────────────────────────────
  useEffect(() => {
    if (open) {
      startCamera(facingMode);
    } else {
      stopCamera();
      setLastDetected(null);
      setCameraError(null);
    }
  }, [open]); // eslint-disable-line

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black st-scanner">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 bg-black/80 text-white z-10">
        <button onClick={() => { stopCamera(); onClose(); }}
          className="p-2 hover:bg-white/10 rounded-xl transition-colors">
          <X size={22} />
        </button>
        <div className="text-center">
          <div className="font-black text-sm uppercase tracking-widest">Barcode / QR Scan</div>
          <div className="text-[10px] opacity-50 font-bold mt-0.5">
            {method === 'native' ? 'Native Scanner' : method === 'zxing' ? 'ZXing Scanner' : 'Loading...'}
          </div>
        </div>
        <div className="flex gap-1">
          {torchSupported && (
            <button onClick={toggleTorch}
              className={`p-2 rounded-xl transition-colors ${torch ? 'bg-yellow-400 text-black' : 'hover:bg-white/10 text-white'}`}>
              <Zap size={18} />
            </button>
          )}
          <button onClick={flipCamera} className="p-2 hover:bg-white/10 rounded-xl transition-colors text-white">
            <RefreshCw size={20} />
          </button>
        </div>
      </div>

      {/* Camera viewport */}
      <div className="flex-1 relative overflow-hidden flex items-center justify-center bg-black">
        {cameraError ? (
          <div className="text-center p-8 space-y-4">
            <Camera size={48} className="text-white/30 mx-auto" />
            <p className="text-white/70 text-sm font-bold">{cameraError}</p>
            <button onClick={() => startCamera(facingMode)}
              className="px-6 py-3 bg-white/10 hover:bg-white/20 rounded-2xl text-white font-black text-xs uppercase tracking-widest">
              ထပ်ကြိုးစားမည်
            </button>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              className="w-full h-full object-cover"
              muted playsInline autoPlay
            />
            {/* Hidden canvas for frame capture */}
            <canvas ref={canvasRef} className="hidden" />

            {/* Scan overlay */}
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              {/* Dim surround */}
              <div className="absolute inset-0 bg-black/40" />

              {/* Scan box */}
              <div className={`relative w-64 h-48 transition-all duration-300 ${lastDetected ? 'scale-105' : ''}`}>
                {/* Corners */}
                {[
                  'top-0 left-0 border-t-4 border-l-4',
                  'top-0 right-0 border-t-4 border-r-4',
                  'bottom-0 left-0 border-b-4 border-l-4',
                  'bottom-0 right-0 border-b-4 border-r-4',
                ].map((cls, i) => (
                  <div key={i} className={`absolute w-8 h-8 ${cls} ${lastDetected ? 'border-emerald-400' : 'border-white'} rounded-sm transition-colors`} />
                ))}

                {/* Scan line animation */}
                {!lastDetected && scanning && (
                  <div className="absolute left-2 right-2 h-0.5 bg-gradient-to-r from-transparent via-[#C5A880] to-transparent animate-bounce" style={{ animationDuration: '1.5s' }} />
                )}

                {/* Detected flash */}
                {lastDetected && (
                  <div className="absolute inset-0 bg-emerald-400/30 rounded-lg flex items-center justify-center">
                    <div className="bg-emerald-400 text-black font-black text-xs px-3 py-1.5 rounded-full max-w-[90%] truncate">
                      ✓ {lastDetected}
                    </div>
                  </div>
                )}
              </div>

              {/* Hint text */}
              {!lastDetected && (
                <div className="absolute bottom-16 left-0 right-0 text-center">
                  <p className="text-white/70 text-xs font-bold bg-black/40 inline-block px-4 py-2 rounded-full">
                    ဘားကုဒ် သို့မဟုတ် QR ကို ဘောင်ထဲ ထည့်ပါ
                  </p>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Manual entry fallback */}
      <div className="bg-black/90 px-4 py-3">
        <p className="text-white/40 text-[10px] font-black uppercase tracking-widest mb-2 text-center">
          ကိုယ်တိုင် ရိုက်ထည့်ရန်
        </p>
        <div className="flex gap-2">
          <input
            type="text"
            inputMode="numeric"
            placeholder="Barcode နံပါတ် ရိုက်ထည့်ပါ..."
            className="flex-1 bg-white/10 border border-white/10 rounded-xl py-3 px-4 text-white text-sm font-mono placeholder-white/30 focus:outline-none focus:ring-2 focus:ring-[#C5A880]/50"
            onKeyDown={e => {
              if (e.key === 'Enter') {
                const v = (e.target as HTMLInputElement).value.trim();
                if (v) { stopCamera(); onDetected(v); }
              }
            }}
          />
          <button
            onClick={e => {
              const input = (e.currentTarget.previousSibling as HTMLInputElement);
              const v = input?.value.trim();
              if (v) { stopCamera(); onDetected(v); }
            }}
            className="px-4 py-3 bg-[#C5A880] text-[#2C2420] rounded-xl font-black text-xs uppercase tracking-widest hover:bg-[#FDFCF8] transition-colors"
          >
            ရှာ
          </button>
        </div>
      </div>
    </div>
  );
}
