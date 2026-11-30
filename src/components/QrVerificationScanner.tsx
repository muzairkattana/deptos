import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertCircle,
  ArrowUpRight,
  Camera,
  CameraOff,
  CheckCircle2,
  Image as ImageIcon,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import { findCandidateRecordByQrPayload } from '../utils/qrScanner';

interface RecentScanEntry {
  id: string;
  recordId: string;
  candidateName: string;
  formTitle: string;
  verificationCode: string;
  matchedBy: string;
  scannedAt: string;
}

interface QrVerificationScannerProps {
  forms: DeptForm[];
  records: FormRecord[];
  settings: DeptSettings;
  onNavigateToRecord: (record: FormRecord, verificationCode: string) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

function getCandidateDisplayName(record: FormRecord): string {
  return (
    record.data.fullName ||
    record.data.name ||
    Object.values(record.data).find((v) => typeof v === 'string' && v.trim().length > 0) ||
    record.id
  );
}

export const QrVerificationScanner: React.FC<QrVerificationScannerProps> = ({
  forms,
  records,
  settings,
  onNavigateToRecord,
  onToast,
}) => {
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState('');
  const [manualInput, setManualInput] = useState('');
  const [lastError, setLastError] = useState('');
  const [lastScannedText, setLastScannedText] = useState('');
  const [recentScans, setRecentScans] = useState<RecentScanEntry[]>(() => {
    try {
      const saved = sessionStorage.getItem('deptos_recent_qr_scans');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore storage errors
    }
    return [];
  });
  const [decodingImage, setDecodingImage] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastDecodeAtRef = useRef<number>(0);
  const lastFailedPayloadRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setCameraStarting(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const processDecodedPayload = useCallback(
    (rawText: string, source: 'camera' | 'image' | 'manual') => {
      const cleaned = rawText.trim();
      if (!cleaned) return false;

      setLastScannedText(cleaned);
      const result = findCandidateRecordByQrPayload(cleaned, records, settings.refPrefix);

      if (result.matched && result.record) {
        const matchedRecord = result.record;
        const code = result.verificationCode || cleaned;
        const candidateName = getCandidateDisplayName(matchedRecord);
        const formTitle =
          forms.find((f) => f.id === matchedRecord.formId)?.title || 'Departmental Form';

        setLastError('');
        if (source === 'camera') {
          stopCamera();
        }

        const nextEntry: RecentScanEntry = {
          id: `${matchedRecord.id}-${Date.now()}`,
          recordId: matchedRecord.id,
          candidateName,
          formTitle,
          verificationCode: code,
          matchedBy: result.matchedBy || 'verificationCode',
          scannedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        };
        const updatedRecent = [
          nextEntry,
          ...recentScans.filter((item) => item.recordId !== matchedRecord.id).slice(0, 5),
        ];
        try {
          sessionStorage.setItem('deptos_recent_qr_scans', JSON.stringify(updatedRecent));
        } catch {
          // Ignore storage errors
        }
        setRecentScans(updatedRecent);

        onToast(`Verified ${candidateName} (${code}) — opening record.`, 'success');
        onNavigateToRecord(matchedRecord, code);
        return true;
      }

      // Avoid repeating identical unmatched toast every frame during live camera scan
      const now = Date.now();
      if (
        source === 'camera' &&
        lastFailedPayloadRef.current.text === cleaned &&
        now - lastFailedPayloadRef.current.at < 3500
      ) {
        return false;
      }
      lastFailedPayloadRef.current = { text: cleaned, at: now };

      const msg = result.reason || 'QR code did not match any candidate record in this workspace.';
      setLastError(msg);
      if (source !== 'camera') {
        onToast(msg, 'warning');
      }
      return false;
    },
    [forms, onNavigateToRecord, onToast, recentScans, records, settings.refPrefix, stopCamera]
  );

  // Live video frame decode loop
  useEffect(() => {
    if (!cameraActive) return;
    let cancelled = false;

    const scanFrame = (timestamp: number) => {
      if (cancelled) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;

      if (
        video &&
        canvas &&
        video.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA &&
        video.videoWidth > 0 &&
        video.videoHeight > 0 &&
        timestamp - lastDecodeAtRef.current >= 140
      ) {
        lastDecodeAtRef.current = timestamp;
        const maxSide = 720;
        const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
        const width = Math.max(1, Math.round(video.videoWidth * scale));
        const height = Math.max(1, Math.round(video.videoHeight * scale));

        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, width, height);
          const imageData = ctx.getImageData(0, 0, width, height);
          const decoded = jsQR(imageData.data, width, height, {
            inversionAttempts: 'attemptBoth',
          });
          if (decoded?.data) {
            const matched = processDecodedPayload(decoded.data, 'camera');
            if (matched) return;
          }
        }
      }

      rafRef.current = requestAnimationFrame(scanFrame);
    };

    rafRef.current = requestAnimationFrame(scanFrame);
    return () => {
      cancelled = true;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [cameraActive, processDecodedPayload]);

  const startCamera = useCallback(
    async (requestedFacing: 'environment' | 'user' = facingMode) => {
      stopCamera();
      setCameraError('');
      setLastError('');

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Live camera access is not available in this browser context. Use "Scan QR Image" or enter the verification code manually.'
        );
        return;
      }

      setCameraStarting(true);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: requestedFacing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setFacingMode(requestedFacing);
        setCameraActive(true);
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError(
            'Camera permission was denied. Allow camera access in your browser settings, or upload a QR image below.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setCameraError(
            'No camera device was detected. You can still upload a QR screenshot or type the verification code.'
          );
        } else {
          setCameraError(
            err instanceof Error
              ? err.message
              : 'Unable to start device camera. Use "Scan QR Image" or manual lookup instead.'
          );
        }
      } finally {
        setCameraStarting(false);
      }
    },
    [facingMode, stopCamera]
  );

  const handleSwitchCamera = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    if (cameraActive) {
      void startCamera(next);
    }
  };

  const handleScanImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setDecodingImage(true);
    setLastError('');
    try {
      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Could not load the selected image.'));
          el.src = objectUrl;
        });

        const maxDim = 1400;
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const width = Math.max(1, Math.round(img.naturalWidth * scale));
        const height = Math.max(1, Math.round(img.naturalHeight * scale));

        const offscreen = document.createElement('canvas');
        offscreen.width = width;
        offscreen.height = height;
        const ctx = offscreen.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Canvas 2D context unavailable.');

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const imageData = ctx.getImageData(0, 0, width, height);
        const decoded = jsQR(imageData.data, width, height, {
          inversionAttempts: 'attemptBoth',
        });

        if (!decoded?.data) {
          const msg = 'No readable QR code was found in the uploaded image.';
          setLastError(msg);
          onToast(msg, 'warning');
          return;
        }

        processDecodedPayload(decoded.data, 'image');
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to decode QR image.';
      setLastError(msg);
      onToast(msg, 'error');
    } finally {
      setDecodingImage(false);
    }
  };

  const handleManualVerify = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualInput.trim()) {
      setLastError('Enter a verification code, verification URL, or registration number.');
      return;
    }
    const ok = processDecodedPayload(manualInput, 'manual');
    if (ok) {
      setManualInput('');
    }
  };

  return (
    <section
      data-testid="qr-verification-scanner"
      className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">QR Verification Scanner</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Point your device camera at a candidate verification QR code to instantly verify and open their record.
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 rounded-xl bg-slate-50 border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 self-start sm:self-auto">
          <ShieldCheck className="w-4 h-4 text-[var(--brand-primary)]" />
          <span className="font-mono-tabular">{records.length}</span> searchable records
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left 7 Cols: Live Camera Viewfinder */}
        <div className="lg:col-span-7 space-y-3">
          <div
            className={`relative overflow-hidden rounded-2xl border aspect-[16/10] sm:aspect-[16/9] flex items-center justify-center transition-colors ${
              cameraActive
                ? 'bg-slate-900 border-sky-200/80'
                : 'bg-luminous-banner border-sky-200/90 shadow-inner'
            }`}
          >
            <video
              ref={videoRef}
              playsInline
              muted
              aria-label="Live QR code camera preview"
              className={`w-full h-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
            />
            <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

            {cameraActive ? (
              <>
                {/* Crisp Scanning Reticle Overlay */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 flex items-center justify-center"
                >
                  <div className="relative w-48 h-48 sm:w-56 sm:h-56">
                    <span className="absolute top-0 left-0 w-7 h-7 border-t-4 border-l-4 border-white rounded-tl-xl" />
                    <span className="absolute top-0 right-0 w-7 h-7 border-t-4 border-r-4 border-white rounded-tr-xl" />
                    <span className="absolute bottom-0 left-0 w-7 h-7 border-b-4 border-l-4 border-white rounded-bl-xl" />
                    <span className="absolute bottom-0 right-0 w-7 h-7 border-b-4 border-r-4 border-white rounded-br-xl" />
                  </div>
                </div>
                <div className="absolute top-3 left-3 rounded-lg bg-white/95 border border-sky-200 px-2.5 py-1 text-[11px] font-semibold text-slate-800 shadow-xs inline-flex items-center gap-1.5">
                  <QrCode className="w-3.5 h-3.5 text-emerald-600" />
                  Scanning live ({facingMode === 'environment' ? 'Rear' : 'Front'})
                </div>
              </>
            ) : (
              <div className="p-6 text-center max-w-sm space-y-3">
                <div className="w-14 h-14 rounded-2xl bg-white border border-sky-200/90 text-[var(--brand-primary)] shadow-sm flex items-center justify-center mx-auto">
                  <QrCode className="w-7 h-7" />
                </div>
                <div>
                  <p className="text-sm font-bold text-slate-900">Camera Ready for QR Verification</p>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Start your camera to scan a verification slip or ID QR code, or upload a QR image if you don&apos;t have a camera attached.
                  </p>
                </div>
              </div>
            )}
          </div>

          {cameraError && (
            <div
              role="alert"
              className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>{cameraError}</span>
            </div>
          )}

          {/* Camera Action Controls */}
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
            {!cameraActive ? (
              <button
                type="button"
                data-testid="start-qr-camera-btn"
                onClick={() => void startCamera(facingMode)}
                disabled={cameraStarting}
                className="col-span-2 sm:col-span-1 min-h-[46px] sm:min-h-[44px] px-4 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shadow-xs active:scale-[0.99] transition-all"
              >
                <Camera className="w-4 h-4" />
                {cameraStarting ? 'Starting Camera…' : 'Start Camera Scanner'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="stop-qr-camera-btn"
                  onClick={stopCamera}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
                >
                  <CameraOff className="w-4 h-4" />
                  Stop Camera
                </button>
                <button
                  type="button"
                  onClick={handleSwitchCamera}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Flip Camera
                </button>
              </>
            )}

            <button
              type="button"
              data-testid="scan-qr-image-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={decodingImage}
              className="col-span-2 sm:col-span-1 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <ImageIcon className="w-4 h-4 text-[var(--brand-primary)]" />
              {decodingImage ? 'Reading QR…' : 'Scan QR Image'}
            </button>
            <input
              ref={fileInputRef}
              data-testid="qr-image-file-input"
              type="file"
              accept="image/*"
              onChange={handleScanImageFile}
              className="hidden"
            />
          </div>
        </div>

        {/* Right 5 Cols: Manual Verification Lookup + Recent Scans */}
        <div className="lg:col-span-5 space-y-4">
          <form
            onSubmit={handleManualVerify}
            className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3"
          >
            <div>
              <label
                htmlFor="manual-verification-code"
                className="block text-xs font-bold text-slate-900"
              >
                Manual Verification Code or Link
              </label>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Type or paste a verification code, verification URL, certificate ID, or Registration No.
              </p>
            </div>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="manual-verification-code"
                data-testid="manual-qr-code-input"
                type="text"
                value={manualInput}
                onChange={(e) => {
                  setManualInput(e.target.value);
                  if (lastError) setLastError('');
                }}
                placeholder="e.g., HIT-CI-2026-MO101-A9K2 or CS-2026-042"
                className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
            <button
              type="submit"
              data-testid="manual-qr-verify-btn"
              className="w-full min-h-[46px] sm:min-h-[44px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shadow-xs active:scale-[0.99] transition-all"
            >
              <CheckCircle2 className="w-4 h-4" />
              Verify &amp; Open Record
            </button>
          </form>

          {lastError && (
            <div
              role="alert"
              data-testid="qr-scan-error"
              className="rounded-xl bg-red-50 border border-red-200 p-3.5 text-xs text-red-800 space-y-1"
            >
              <p className="font-semibold flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                Record Not Found
              </p>
              <p>{lastError}</p>
              {lastScannedText && (
                <p className="text-[11px] font-mono-tabular text-red-700/80 break-all pt-1">
                  Decoded: {lastScannedText}
                </p>
              )}
            </div>
          )}

          {/* Recent Verified Scans */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Recent Verified Scans
              </h3>
              <span className="text-[11px] font-mono-tabular text-slate-500">
                {recentScans.length} this session
              </span>
            </div>

            {recentScans.length === 0 ? (
              <p className="text-xs text-slate-500 py-3">
                Scanned candidates appear here so you can reopen their record in one tap.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {recentScans.map((entry) => {
                  const rec = records.find((r) => r.id === entry.recordId);
                  return (
                    <li
                      key={entry.id}
                      className="py-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 truncate">
                          {entry.candidateName}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate">
                          {entry.formTitle} ·{' '}
                          <span className="font-mono-tabular">{entry.verificationCode}</span>
                        </p>
                      </div>
                      {rec && (
                        <button
                          type="button"
                          onClick={() => onNavigateToRecord(rec, entry.verificationCode)}
                          className="min-h-[38px] px-3 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-800 inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                        >
                          Open
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
