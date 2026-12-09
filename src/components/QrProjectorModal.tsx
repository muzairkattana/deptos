import React, { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Lock,
  PlayCircle,
  Plus,
  RefreshCw,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import type { DeptForm, DeptSettings } from '../types';
import { DEFAULT_UNIVERSITY_LOGO_PATH } from '../data/seedData';
import { evaluateFormAvailability } from '../utils/formLifecycle';
import {
  extendCloseAtWindow,
  formatClaimCountdown,
  generateSeminarPin,
  isInstantCertificateClaimForm,
  normalizeSeminarPin,
  resolveCertificateEligibilityMode,
  resolveCertificateFormMode,
  resolveClaimVerificationMode,
} from '../utils/seminarCertificateClaim';
import {
  downloadSeminarQrPosterPdf,
  downloadSeminarQrPosterPng,
} from '../services/qrPosterExport';

interface QrProjectorModalProps {
  open: boolean;
  form: DeptForm;
  settings: DeptSettings;
  shareUrl: string;
  claimedCount: number;
  readOnly?: boolean;
  onUpdateForm: (updated: DeptForm) => void;
  onClose: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const QrProjectorModal: React.FC<QrProjectorModalProps> = ({
  open,
  form,
  settings,
  shareUrl,
  claimedCount,
  readOnly = false,
  onUpdateForm,
  onClose,
  onToast,
}) => {
  const [qrLargeDataUrl, setQrLargeDataUrl] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showPin, setShowPin] = useState(true);
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState<'png' | 'pdf' | null>(null);

  useEffect(() => {
    if (!open) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !shareUrl) return;
    let active = true;
    QRCode.toDataURL(shareUrl, {
      width: 640,
      margin: 2,
      errorCorrectionLevel: 'H',
      color: { dark: '#0B1120', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrLargeDataUrl(url);
      })
      .catch(() => {
        if (active) setQrLargeDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [open, shareUrl]);

  if (!open) return null;

  const certFormMode = resolveCertificateFormMode(form);
  const eligibilityMode = resolveCertificateEligibilityMode(form);
  const isRegisteredQrMode = certFormMode === 'registered_qr';
  const isCertMode = isInstantCertificateClaimForm(form);
  const availability = evaluateFormAvailability(
    form,
    Array.from({ length: claimedCount }, (_, i) => ({
      id: `proj-${i}`,
      formId: form.id,
      submittedAt: '',
      status: 'Pending' as const,
      syncState: 'Synced' as const,
      data: {},
    })),
    nowMs
  );
  const countdown = formatClaimCountdown(form.closeAt, nowMs);
  const verificationMode = resolveClaimVerificationMode(form);
  const pinRequired = Boolean(
    !isRegisteredQrMode &&
      verificationMode === 'pin' &&
      normalizeSeminarPin(form.certificateConfig?.accessPin).length >= 3
  );
  const rosterRequired = Boolean(
    !isRegisteredQrMode && isCertMode && verificationMode === 'roster'
  );
  const rosterCount =
    form.certificateConfig?.rosterAllowedCount ??
    form.certificateConfig?.rosterAllowedHashes?.length ??
    0;
  const eligibilityLabel =
    eligibilityMode === 'verified'
      ? 'Verified Students Only'
      : eligibilityMode === 'present'
        ? 'Checked-In (Present) Attendees Only'
        : eligibilityMode === 'paid'
          ? 'Paid Registrations Only'
          : eligibilityMode === 'present_and_paid'
            ? 'Present + Paid Attendees Only'
            : 'All Registered Students';
  const activePin = normalizeSeminarPin(form.certificateConfig?.accessPin);
  const logoSrc =
    settings.universityLogoDataUrl || settings.logoDataUrl || DEFAULT_UNIVERSITY_LOGO_PATH;

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      onToast('Shareable link copied to clipboard.', 'success');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast('Unable to copy link automatically.', 'warning');
    }
  };

  const handleExtendMinutes = (mins: number) => {
    if (readOnly) return;
    const nextCloseAt = extendCloseAtWindow(form.closeAt, mins, Date.now());
    onUpdateForm({
      ...form,
      status: 'Active',
      closeAt: nextCloseAt,
    });
    onToast(`Extended claim window by +${mins} minutes.`, 'success');
  };

  const handleToggleLock = () => {
    if (readOnly) return;
    if (availability.canAccept) {
      onUpdateForm({
        ...form,
        status: 'Closed',
        closedMessage:
          form.closedMessage?.trim() ||
          'The seminar certificate claim window has been closed by the organizer.',
      });
      onToast('Responses closed immediately — late visitors can no longer claim certificates.', 'warning');
    } else {
      const nextCloseAt =
        countdown.expired
          ? extendCloseAtWindow(undefined, 15, Date.now())
          : form.closeAt;
      onUpdateForm({
        ...form,
        status: 'Active',
        closeAt: nextCloseAt,
      });
      onToast('Form reopened for participant submissions.', 'success');
    }
  };

  const handleRotatePin = () => {
    if (readOnly || !form.certificateConfig) return;
    const nextPin = generateSeminarPin(4);
    onUpdateForm({
      ...form,
      certificateConfig: {
        ...form.certificateConfig,
        requireAccessPin: true,
        accessPin: nextPin,
      },
    });
    onToast(`Generated new Seminar Hall PIN: ${nextPin}`, 'info');
  };

  const handleDownloadPoster = async (kind: 'png' | 'pdf') => {
    setExporting(kind);
    try {
      if (kind === 'png') {
        await downloadSeminarQrPosterPng({
          form,
          settings,
          shareUrl,
          includePin: showPin && pinRequired,
        });
        onToast('Downloaded printable QR Poster (PNG).', 'success');
      } else {
        await downloadSeminarQrPosterPdf({
          form,
          settings,
          shareUrl,
          includePin: showPin && pinRequired,
        });
        onToast('Downloaded printable QR Poster (PDF).', 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to export QR poster.', 'error');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="projector-qr-heading"
      data-testid="qr-projector-modal"
      className="fixed inset-0 z-50 bg-[#0B1120] text-white flex flex-col overflow-y-auto"
    >
      {/* Top Institutional Stage Bar */}
      <header className="px-5 sm:px-8 py-4 border-b border-white/10 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-11 h-11 rounded-xl bg-white p-1.5 flex items-center justify-center shrink-0">
            <img
              src={logoSrc}
              alt={`${settings.universityName} crest`}
              referrerPolicy="no-referrer"
              className="w-full h-full object-contain"
            />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-sky-300 truncate">
              {settings.universityName}
            </p>
            <p className="text-sm font-semibold text-white truncate">
              {settings.departmentName}
            </p>
          </div>
        </div>

        <button
          type="button"
          data-testid="close-projector-qr-btn"
          onClick={onClose}
          className="min-h-[42px] px-4 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap transition-colors shrink-0"
        >
          <X className="w-4 h-4 shrink-0" />
          Exit Projector
        </button>
      </header>

      {/* Main High-Contrast Auditorium Stage */}
      <div className="flex-1 flex items-center justify-center px-5 sm:px-10 py-6 sm:py-8">
        <div className="w-full max-w-6xl grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
          {/* Left Column: Event Title, Live Status, Countdown & Optional PIN */}
          <div className="lg:col-span-6 space-y-6 text-left">
            <div className="space-y-2.5">
              <p
                data-testid="projector-live-status"
                className={`text-xs font-bold uppercase tracking-[0.14em] inline-flex items-center gap-2 ${
                  availability.canAccept ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {availability.canAccept ? (
                  <>
                    <PlayCircle className="w-4 h-4 shrink-0" />
                    <span>
                      {isRegisteredQrMode
                        ? 'Registered Student QR Certificate Claim Open'
                        : isCertMode
                          ? 'Live Walk-In Certificate Claim Window Open'
                          : 'Live Registration Window Open'}
                    </span>
                  </>
                ) : (
                  <>
                    <Lock className="w-4 h-4 shrink-0" />
                    <span>Responses Closed — Claims Locked</span>
                  </>
                )}
              </p>

              <h1
                id="projector-qr-heading"
                className="font-display text-3xl sm:text-4xl lg:text-5xl font-extrabold tracking-tight text-white leading-[1.1] text-balance"
              >
                {form.title}
              </h1>

              <p className="text-sm sm:text-base text-slate-300 leading-relaxed max-w-xl">
                {availability.canAccept
                  ? isRegisteredQrMode
                    ? `Already registered? Scan the QR code, enter your Registration No or Email, and download your official certificate directly in PDF, PNG, or ZIP. Eligibility: ${eligibilityLabel}.`
                    : isCertMode
                      ? 'Scan the QR code with your phone, enter your exact full name and email, and receive your official certificate automatically in PDF, PNG, and via email.'
                      : 'Scan the QR code with your phone camera to open and submit the form directly.'
                  : form.closedMessage?.trim() ||
                    'This session is closed. New submissions and certificate downloads are disabled.'}
              </p>
            </div>

            {/* Live Stage Metrics Row (Tabular Numerals) */}
            <div className="grid grid-cols-2 gap-4 pt-2">
              <div className="rounded-2xl bg-white/[0.06] border border-white/10 p-4 sm:p-5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                  <span>{countdown.hasDeadline ? 'Time Remaining' : 'Window Mode'}</span>
                </p>
                <p
                  data-testid="projector-countdown-display"
                  className={`font-mono-tabular text-2xl sm:text-3xl font-extrabold mt-2 ${
                    !availability.canAccept || countdown.expired
                      ? 'text-rose-400'
                      : countdown.urgent
                        ? 'text-amber-300'
                        : 'text-white'
                  }`}
                >
                  {availability.canAccept ? countdown.formatted : 'CLOSED'}
                </p>
                {countdown.hasDeadline && !countdown.expired && availability.canAccept && (
                  <p className="text-xs text-slate-400 mt-1">
                    Auto-closes at {countdown.closesAtLabel}
                  </p>
                )}
              </div>

              <div className="rounded-2xl bg-white/[0.06] border border-white/10 p-4 sm:p-5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 inline-flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                  <span>{isCertMode ? 'Certificates Claimed' : 'Responses Received'}</span>
                </p>
                <p
                  data-testid="projector-claimed-count"
                  className="font-mono-tabular text-2xl sm:text-3xl font-extrabold text-white mt-2"
                >
                  {claimedCount}
                  {form.maxResponses ? (
                    <span className="text-base font-semibold text-slate-400">
                      {' '}
                      / {form.maxResponses}
                    </span>
                  ) : null}
                </p>
                <p className="text-xs text-slate-400 mt-1">Updates live in real time</p>
              </div>
            </div>

            {/* Optional Oversized Seminar Hall PIN Box */}
            {pinRequired && activePin && (
              <div
                data-testid="projector-pin-panel"
                className="rounded-2xl bg-sky-500/12 border border-sky-400/35 p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4"
              >
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-sky-300 inline-flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 shrink-0" />
                    <span>Seminar Hall PIN Code</span>
                  </p>
                  <p
                    data-testid="projector-pin-value"
                    className="font-mono-tabular text-3xl sm:text-4xl font-extrabold tracking-[0.28em] text-white mt-1.5"
                  >
                    {showPin ? activePin : '•'.repeat(activePin.length)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowPin((v) => !v)}
                    className="min-h-[40px] px-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {showPin ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    {showPin ? 'Hide PIN' : 'Show PIN'}
                  </button>
                  {!readOnly && (
                    <button
                      type="button"
                      data-testid="projector-rotate-pin-btn"
                      onClick={handleRotatePin}
                      className="min-h-[40px] px-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      New PIN
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Roster Match Active Stage Notice */}
            {rosterRequired && (
              <div
                data-testid="projector-roster-panel"
                className="rounded-2xl bg-emerald-500/12 border border-emerald-400/35 p-4 sm:p-5 flex items-start gap-3.5"
              >
                <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/35 text-emerald-300 flex items-center justify-center shrink-0">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-emerald-300">
                    Registered Attendees Only · Roster Lock ({rosterCount})
                  </p>
                  <p className="text-sm text-slate-200 leading-relaxed">
                    Enter the same Email or Registration / Roll Number you used when registering or checking in to unlock your seminar certificate.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Pure White High-Contrast QR Stage Module */}
          <div className="lg:col-span-6 flex justify-center">
            <div className="w-full max-w-[440px] rounded-[32px] bg-white text-slate-900 p-6 sm:p-8 shadow-2xl text-center space-y-5 relative overflow-hidden">
              {availability.canAccept ? (
                <>
                  <div className="bg-white rounded-2xl p-2 border border-slate-200 inline-block">
                    {qrLargeDataUrl ? (
                      <img
                        src={qrLargeDataUrl}
                        alt={`Projector QR code for ${form.title}`}
                        className="w-64 h-64 sm:w-80 sm:h-80 object-contain mx-auto"
                      />
                    ) : (
                      <div className="w-64 h-64 sm:w-80 sm:h-80 flex items-center justify-center text-sm text-slate-400">
                        Generating high-res QR…
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-bold uppercase tracking-[0.12em] text-slate-500">
                      Or visit link directly
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl()}
                      className="w-full rounded-xl bg-slate-100 hover:bg-slate-200/80 border border-slate-200 px-3.5 py-2.5 text-xs sm:text-sm font-mono-tabular font-semibold text-slate-800 flex items-center justify-between gap-2 transition-colors"
                    >
                      <span className="truncate">{shareUrl.replace(/^https?:\/\//i, '')}</span>
                      {copied ? (
                        <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <Copy className="w-4 h-4 text-slate-500 shrink-0" />
                      )}
                    </button>
                  </div>
                </>
              ) : (
                <div className="py-14 px-4 space-y-4">
                  <div className="w-16 h-16 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 mx-auto flex items-center justify-center">
                    <Lock className="w-8 h-8" />
                  </div>
                  <div className="space-y-1.5">
                    <p className="text-xs font-bold uppercase tracking-[0.12em] text-rose-600">
                      Window Closed
                    </p>
                    <h2 className="font-display text-2xl font-extrabold text-slate-900">
                      Certificate Claims Locked
                    </h2>
                    <p className="text-sm text-slate-600 leading-relaxed">
                      The QR code is hidden while responses are closed. Reopen the claim window below whenever needed.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Live Control Bar */}
      <footer className="px-5 sm:px-8 py-4 border-t border-white/10 bg-black/25 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && (
            <>
              <button
                type="button"
                data-testid="projector-extend-10m-btn"
                onClick={() => handleExtendMinutes(10)}
                className="min-h-[42px] px-3.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                +10 Min
              </button>
              <button
                type="button"
                data-testid="projector-extend-30m-btn"
                onClick={() => handleExtendMinutes(30)}
                className="min-h-[42px] px-3.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                +30 Min
              </button>
            </>
          )}
          <button
            type="button"
            data-testid="projector-poster-png-btn"
            disabled={exporting !== null}
            onClick={() => void handleDownloadPoster('png')}
            className="min-h-[42px] px-3.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            {exporting === 'png' ? 'Creating PNG…' : 'Poster (PNG)'}
          </button>
          <button
            type="button"
            data-testid="projector-poster-pdf-btn"
            disabled={exporting !== null}
            onClick={() => void handleDownloadPoster('pdf')}
            className="min-h-[42px] px-3.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 transition-colors"
          >
            <FileText className="w-3.5 h-3.5" />
            {exporting === 'pdf' ? 'Creating PDF…' : 'Poster (PDF)'}
          </button>
        </div>

        {!readOnly && (
          <button
            type="button"
            data-testid="projector-toggle-close-btn"
            onClick={handleToggleLock}
            className={`min-h-[44px] px-5 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-2 whitespace-nowrap transition-colors ${
              availability.canAccept
                ? 'bg-rose-600 hover:bg-rose-700 text-white'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
            }`}
          >
            {availability.canAccept ? (
              <>
                <Lock className="w-4 h-4 shrink-0" />
                Close Responses Now
              </>
            ) : (
              <>
                <PlayCircle className="w-4 h-4 shrink-0" />
                Reopen Claim Window
              </>
            )}
          </button>
        )}
      </footer>
    </div>
  );
};
