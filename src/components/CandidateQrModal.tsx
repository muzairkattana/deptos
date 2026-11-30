import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import {
  Award,
  Check,
  Copy,
  Download,
  QrCode,
  Share2,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import {
  buildVerificationUrl,
  getRecordVerificationCode,
} from '../utils/deptLogic';
import { saveOrShareBlob } from '../utils/mobileFileShare';
import { drawCanvasStudioFooter } from '../utils/documentFooter';

interface CandidateQrModalProps {
  open: boolean;
  form: DeptForm | null;
  record: FormRecord | null;
  settings: DeptSettings;
  onClose: () => void;
  onOpenCertificate?: (recordId: string) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

function getCandidateName(record: FormRecord): string {
  return (
    record.data.fullName ||
    record.data.name ||
    Object.values(record.data).find((v) => typeof v === 'string' && v.trim().length > 0) ||
    'Candidate'
  );
}

async function renderShareableQrCardBlob(params: {
  qrDataUrl: string;
  candidateName: string;
  regNo: string;
  formTitle: string;
  verificationCode: string;
  universityName: string;
  departmentName: string;
  accentHex: string;
}): Promise<Blob> {
  const width = 960;
  const height = 1140;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to initialize canvas for QR card export.');
  }

  // Luminous light-theme architectural backdrop
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, '#EDF6FF');
  bg.addColorStop(0.5, '#EEF9F6');
  bg.addColorStop(1, '#F5F7FF');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Outer card frame
  const pad = 48;
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.roundRect(pad, pad, width - pad * 2, height - pad * 2, 36);
  ctx.fill();
  ctx.strokeStyle = '#CBE4F5';
  ctx.lineWidth = 3;
  ctx.stroke();

  // Top luminous header band
  const headerH = 180;
  const headerGrad = ctx.createLinearGradient(pad, pad, width - pad, pad + headerH);
  headerGrad.addColorStop(0, '#EBF5FF');
  headerGrad.addColorStop(0.55, '#EAF8F5');
  headerGrad.addColorStop(1, '#F3F6FF');
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(pad, pad, width - pad * 2, headerH, [36, 36, 0, 0]);
  ctx.clip();
  ctx.fillStyle = headerGrad;
  ctx.fillRect(pad, pad, width - pad * 2, headerH);
  ctx.restore();

  // Accent top bar
  ctx.fillStyle = params.accentHex;
  ctx.fillRect(pad + 36, pad, width - (pad + 36) * 2, 8);

  // Organization & Event Typography
  ctx.textAlign = 'center';
  ctx.fillStyle = params.accentHex;
  ctx.font = '700 22px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(params.universityName.toUpperCase().slice(0, 52), width / 2, pad + 64);

  ctx.fillStyle = '#334155';
  ctx.font = '600 20px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(params.departmentName.slice(0, 58), width / 2, pad + 102);

  ctx.fillStyle = '#64748B';
  ctx.font = '500 18px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(params.formTitle.slice(0, 62), width / 2, pad + 142);

  // Prominent Candidate Name
  ctx.fillStyle = '#0F172A';
  let nameSize = 48;
  ctx.font = `800 ${nameSize}px "Bricolage Grotesque", "Plus Jakarta Sans", system-ui, sans-serif`;
  while (ctx.measureText(params.candidateName).width > width - 180 && nameSize > 26) {
    nameSize -= 2;
    ctx.font = `800 ${nameSize}px "Bricolage Grotesque", "Plus Jakarta Sans", system-ui, sans-serif`;
  }
  ctx.fillText(params.candidateName, width / 2, pad + 266);

  // Subtle registration/subtitle line
  ctx.fillStyle = '#475569';
  ctx.font = '600 22px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillText(
    params.regNo ? `ID: ${params.regNo}` : 'OFFICIAL CANDIDATE VERIFICATION QR',
    width / 2,
    pad + 312
  );

  // QR Frame Box
  const qrBoxSize = 470;
  const qrBoxX = (width - qrBoxSize) / 2;
  const qrBoxY = pad + 356;
  ctx.fillStyle = '#F8FBFF';
  ctx.beginPath();
  ctx.roundRect(qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 28);
  ctx.fill();
  ctx.strokeStyle = '#CBE4F5';
  ctx.lineWidth = 3;
  ctx.stroke();

  // Draw QR Image
  const qrImg = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load QR image.'));
    img.src = params.qrDataUrl;
  });
  const qrInset = 32;
  ctx.drawImage(
    qrImg,
    qrBoxX + qrInset,
    qrBoxY + qrInset,
    qrBoxSize - qrInset * 2,
    qrBoxSize - qrInset * 2
  );

  // Verification Code Pill
  const codeBoxW = 660;
  const codeBoxH = 74;
  const codeBoxX = (width - codeBoxW) / 2;
  const codeBoxY = qrBoxY + qrBoxSize + 36;
  ctx.fillStyle = '#EEF7FC';
  ctx.beginPath();
  ctx.roundRect(codeBoxX, codeBoxY, codeBoxW, codeBoxH, 18);
  ctx.fill();
  ctx.strokeStyle = '#BAE6FD';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = params.accentHex;
  ctx.font = '700 26px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillText(params.verificationCode, width / 2, codeBoxY + 46);

  // Footer helper
  ctx.fillStyle = '#64748B';
  ctx.font = '500 17px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(
    'Scan with QR Scanner to open and verify this candidate record instantly.',
    width / 2,
    height - pad - 54
  );

  // Subtle UZAIR AI STUDIO credit line
  drawCanvasStudioFooter(ctx, width, height - pad - 20, 16);

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to export QR card PNG.'));
    }, 'image/png');
  });
}

export const CandidateQrModal: React.FC<CandidateQrModalProps> = ({
  open,
  form,
  record,
  settings,
  onClose,
  onOpenCertificate,
  onToast,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const verificationCode = useMemo(() => {
    if (!record) return '';
    return getRecordVerificationCode(record, settings.refPrefix);
  }, [record, settings.refPrefix]);

  const verificationUrl = useMemo(() => {
    if (!record || !verificationCode) return '';
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://deptos.local';
    return buildVerificationUrl(record.id, verificationCode, origin);
  }, [record, verificationCode]);

  useEffect(() => {
    if (!open || !verificationUrl) return;
    let cancelled = false;
    const accentColor = settings.accentColor || '#1B3B8C';
    QRCode.toDataURL(verificationUrl, {
      width: 520,
      margin: 2,
      errorCorrectionLevel: 'H',
      color: {
        dark: accentColor,
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [open, verificationUrl, settings.accentColor]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || !form || !record) return null;

  const candidateName = getCandidateName(record);
  const regNo = record.data.regNo || record.data.rollNo || '';

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(verificationUrl);
      setCopiedLink(true);
      onToast('Shareable verification QR link copied.', 'success');
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      onToast('Unable to copy link automatically.', 'warning');
    }
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(verificationCode);
      setCopiedCode(true);
      onToast('Verification code copied.', 'success');
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      onToast('Unable to copy verification code.', 'warning');
    }
  };

  const handleDownloadQrCard = async (preferShare = false) => {
    if (!qrDataUrl) return;
    setDownloading(true);
    try {
      const blob = await renderShareableQrCardBlob({
        qrDataUrl,
        candidateName,
        regNo,
        formTitle: form.title,
        verificationCode,
        universityName: settings.universityName,
        departmentName: settings.departmentName,
        accentHex: settings.accentColor || '#1B3B8C',
      });
      const safeSlug = candidateName.replace(/[^a-z0-9]+/gi, '_').slice(0, 40) || 'candidate';
      const fileName = `${safeSlug}_Verification_QR.png`;
      if (preferShare && typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File !== 'undefined') {
        try {
          const file = new File([blob], fileName, { type: 'image/png' });
          if (!navigator.canShare || navigator.canShare({ files: [file] })) {
            await navigator.share({
              title: `${candidateName} — Verification QR`,
              text: `Verification QR Code for ${candidateName} (${verificationCode})`,
              files: [file],
            });
            onToast(`Shared QR card for ${candidateName}.`, 'success');
            return;
          }
        } catch (shareErr) {
          if ((shareErr as Error)?.name === 'AbortError') return;
        }
      }
      const outcome = await saveOrShareBlob(blob, fileName, `${candidateName} — Verification QR`);
      onToast(
        outcome === 'shared' ? `Shared QR card for ${candidateName}.` : `Saved QR card: ${fileName}`,
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to export QR card.', 'error');
    } finally {
      setDownloading(false);
    }
  };

  return createPortal(
    <div
      data-testid="candidate-qr-modal"
      className="fixed inset-0 z-[88] flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-[3px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="candidate-qr-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-lg max-h-[92dvh] flex flex-col rounded-t-3xl sm:rounded-[28px] bg-white border border-slate-200/90 shadow-2xl overflow-hidden animate-sheet-up">
        {/* Luminous Header */}
        <div className="bg-luminous-banner px-5 sm:px-6 py-4 border-b border-sky-200/80 flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-white border border-sky-200/90 text-[var(--brand-primary)] flex items-center justify-center shadow-2xs shrink-0">
              <QrCode className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="candidate-qr-modal-title"
                className="font-display text-base sm:text-lg font-bold text-slate-900 truncate"
              >
                Shareable Candidate QR Code
              </h2>
              <p className="text-xs text-slate-600 truncate mt-0.5">{form.title}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close QR code modal"
            className="min-h-[38px] min-w-[38px] rounded-xl bg-white/90 hover:bg-white border border-sky-200/80 text-slate-600 hover:text-slate-900 flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-5 sm:p-6 space-y-5">
          {/* Candidate Name & QR Preview Card */}
          <div className="rounded-2xl border border-sky-200/80 bg-gradient-to-b from-sky-50/50 via-white to-teal-50/35 p-5 text-center space-y-4">
            <div className="space-y-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--brand-text-on-soft)] bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] px-2.5 py-0.5 rounded-lg">
                <ShieldCheck className="w-3.5 h-3.5" />
                {record.status} Record
              </span>
              <h3
                data-testid="qr-modal-candidate-name"
                className="font-display text-xl sm:text-2xl font-extrabold text-slate-950 tracking-tight pt-1"
              >
                {candidateName}
              </h3>
              {regNo && (
                <p className="text-xs font-mono-tabular text-slate-600">
                  Registration / ID: <strong className="text-slate-800">{regNo}</strong>
                </p>
              )}
            </div>

            <div className="w-56 h-56 mx-auto rounded-2xl bg-white border border-sky-200/90 p-3 shadow-sm flex items-center justify-center">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`Verification QR code for ${candidateName}`}
                  data-testid="candidate-qr-image"
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="text-xs text-slate-400">Generating QR…</div>
              )}
            </div>

            {/* Verification Code Strip */}
            <div className="inline-flex items-center gap-2 rounded-xl bg-white border border-slate-200 px-3.5 py-2 shadow-2xs max-w-full">
              <span className="text-xs font-mono-tabular font-bold text-[var(--brand-primary)] truncate">
                {verificationCode}
              </span>
              <button
                type="button"
                onClick={handleCopyCode}
                aria-label="Copy verification code"
                className="text-slate-500 hover:text-[var(--brand-primary)] p-1 rounded-md"
              >
                {copiedCode ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          {/* Shareable Link Box */}
          <div className="space-y-1.5">
            <label className="block text-[11px] font-semibold text-slate-600">
              Shareable Verification Link
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={verificationUrl}
                aria-label="Shareable verification link"
                className="flex-1 min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-mono-tabular text-slate-700 truncate focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCopyLink}
                className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {copiedLink ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                    Copy Link
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Note about Name-Only Certificate */}
          <div className="rounded-xl bg-[var(--brand-soft-bg)]/70 border border-[var(--brand-border)] px-3.5 py-2.5 flex items-center justify-between gap-3">
            <p className="text-[11px] text-slate-700 leading-relaxed">
              Certificates stay clean with <strong className="text-slate-900">{candidateName}</strong> prominently in primary color (no QR printed on the certificate itself).
            </p>
            {onOpenCertificate && (
              <button
                type="button"
                data-testid="qr-modal-open-cert-btn"
                onClick={() => {
                  onClose();
                  onOpenCertificate(record.id);
                }}
                className="min-h-[34px] px-3 rounded-lg bg-white border border-[var(--brand-border)] hover:border-[var(--brand-primary)] text-[var(--brand-text-on-soft)] text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Award className="w-3.5 h-3.5" />
                Open Certificate
              </button>
            )}
          </div>

          {/* Action Footer */}
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              data-testid="download-candidate-qr-btn"
              disabled={!qrDataUrl || downloading}
              onClick={() => void handleDownloadQrCard(false)}
              className="flex-1 min-h-[44px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-xs transition-colors"
            >
              <Download className="w-4 h-4" />
              {downloading ? 'Preparing PNG…' : 'Download QR Card PNG'}
            </button>
            <button
              type="button"
              disabled={!qrDataUrl || downloading}
              onClick={() => void handleDownloadQrCard(true)}
              className="min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5"
            >
              <Share2 className="w-4 h-4 text-[var(--brand-primary)]" />
              Share
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
