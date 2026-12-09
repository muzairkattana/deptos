import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Download,
  FileArchive,
  HelpCircle,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import {
  createDefaultCertificateConfig,
  deliverCertificateAutoDownloads,
  downloadCertificatePdf,
  downloadCertificatePng,
  downloadCertificateZipBundle,
  generateCertificateBundle,
  hasUploadedCertificateTemplate,
  normalizeCertificateConfig,
  type RenderedCertificateBundle,
} from '../utils/certificateEngine';
import { dispatchParticipantCertificate } from '../services/certificateDispatch';
import {
  evaluateCertificateEligibility,
  findRegisteredParticipantForCertificateClaim,
  sanitizeRecordForPublicCertificateClaim,
  type CertificateEligibilityResult,
} from '../utils/certificateAutomationEngine';
import {
  extractParticipantName,
  extractRecordEmail,
  getRecordVerificationCode,
} from '../utils/deptLogic';
import { lookupRegisteredCertificateParticipantInFirestore } from '../services/firestoreSync';
import { saveOrShareBlob, saveOrShareDataUrl } from '../utils/mobileFileShare';
import { resolveCertificateEligibilityMode } from '../utils/seminarCertificateClaim';

interface CertificateDeliveryCardProps {
  form: DeptForm;
  record: FormRecord;
  settings: DeptSettings;
  eligibility: CertificateEligibilityResult;
  autoDownload: boolean;
  autoEmail?: boolean;
  queryUrl?: string;
  onReset?: () => void;
}

const CertificateDeliveryCard: React.FC<CertificateDeliveryCardProps> = ({
  form,
  record,
  settings,
  eligibility,
  autoDownload,
  autoEmail = false,
  queryUrl,
  onReset,
}) => {
  const [rendering, setRendering] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [certificateId, setCertificateId] = useState<string>(record.certificateId || '');
  const [downloadNote, setDownloadNote] = useState<string>('');
  const [activeAction, setActiveAction] = useState<'pdf' | 'png' | 'zip' | 'email' | null>(null);
  const [emailStatus, setEmailStatus] = useState<{
    state: 'idle' | 'sending' | 'sent' | 'failed';
    message: string;
    recipientEmail?: string;
  }>({ state: 'idle', message: '' });

  const bundleRef = useRef<RenderedCertificateBundle | null>(null);
  const didRunAutoRef = useRef<string>('');

  const certCfg = normalizeCertificateConfig(
    form.certificateConfig || createDefaultCertificateConfig(form, settings)
  );
  const templateReady = hasUploadedCertificateTemplate(certCfg, form.id);
  const participantName = extractParticipantName(record, form) || 'Participant';
  const participantEmail = extractRecordEmail(record);
  const enableZip = certCfg.enableZipDownload !== false;
  const autoPdf = certCfg.autoDownloadPdf !== false;
  const autoPng = certCfg.autoDownloadPng !== false;

  useEffect(() => {
    if (!eligibility.eligible || !templateReady) return;
    const runKey = `${form.id}:${record.id}`;
    if (didRunAutoRef.current === runKey) return;
    didRunAutoRef.current = runKey;

    let cancelled = false;
    setRendering(true);
    setRenderError(null);
    bundleRef.current = null;

    void (async () => {
      try {
        const bundle = await generateCertificateBundle({
          form,
          record,
          settings,
          config: certCfg,
          origin: typeof window !== 'undefined' ? window.location.origin : undefined,
        });
        if (cancelled) return;
        bundleRef.current = bundle;
        setPreviewUrl(bundle.pngDataUrl);
        setCertificateId(bundle.certificateId);

        if (autoDownload) {
          const dlRes = await deliverCertificateAutoDownloads(bundle, {
            autoPdf,
            autoPng,
          });
          if (!cancelled) {
            if (dlRes.mode === 'mobile_single') {
              setDownloadNote(
                dlRes.downloadedPdf
                  ? 'Certificate PDF download started. Tap PNG or Download Both (ZIP) below to save the image too.'
                  : 'Certificate PNG download started. Tap PDF or Download Both (ZIP) below for the print copy.'
              );
            } else if (dlRes.downloadedPdf && dlRes.downloadedPng) {
              setDownloadNote('Your official Certificate (PDF & PNG) has started downloading automatically.');
            } else if (dlRes.downloadedPdf) {
              setDownloadNote('Your official Certificate (PDF) has started downloading automatically.');
            } else if (dlRes.downloadedPng) {
              setDownloadNote('Your official Certificate (PNG) has started downloading automatically.');
            }
          }
        }

        if (autoEmail && participantEmail && record.certificateStatus !== 'Sent') {
          if (!cancelled) {
            setEmailStatus({
              state: 'sending',
              message: `Sending certificate copy to ${participantEmail}…`,
              recipientEmail: participantEmail,
            });
          }
          const res = await dispatchParticipantCertificate({
            form,
            record,
            settings,
            origin: typeof window !== 'undefined' ? window.location.origin : undefined,
            preGeneratedBundle: bundle,
          });
          if (!cancelled) {
            setEmailStatus({
              state: res.status === 'Sent' ? 'sent' : 'failed',
              recipientEmail: res.recipientEmail,
              message:
                res.status === 'Sent'
                  ? `Certificate (${res.certificateId}) emailed to ${res.recipientEmail}.`
                  : res.error ||
                    `Could not email ${res.recipientEmail} right now — you can keep your downloaded PDF & PNG or tap Retry Email.`,
            });
          }
        }
      } catch (err) {
        if (!cancelled) {
          setRenderError(
            err instanceof Error ? err.message : 'Unable to generate your certificate right now.'
          );
        }
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    autoDownload,
    autoEmail,
    autoPdf,
    autoPng,
    certCfg,
    eligibility.eligible,
    form,
    participantEmail,
    record,
    settings,
    templateReady,
  ]);

  const handleDownloadPdf = async () => {
    setActiveAction('pdf');
    try {
      if (bundleRef.current) {
        await saveOrShareBlob(
          bundleRef.current.pdfDoc.output('blob'),
          `${bundleRef.current.fileNameBase}.pdf`,
          `${form.title} Certificate (PDF)`
        );
      } else {
        await downloadCertificatePdf({
          form,
          record,
          settings,
          config: certCfg,
          origin: window.location.origin,
        });
      }
    } finally {
      setActiveAction(null);
    }
  };

  const handleDownloadPng = async () => {
    setActiveAction('png');
    try {
      if (bundleRef.current) {
        await saveOrShareDataUrl(
          bundleRef.current.pngDataUrl,
          `${bundleRef.current.fileNameBase}.png`,
          `${form.title} Certificate (PNG)`
        );
      } else {
        await downloadCertificatePng({
          form,
          record,
          settings,
          config: certCfg,
          origin: window.location.origin,
        });
      }
    } finally {
      setActiveAction(null);
    }
  };

  const handleDownloadZip = async () => {
    setActiveAction('zip');
    try {
      let bundle = bundleRef.current;
      if (!bundle) {
        bundle = await generateCertificateBundle({
          form,
          record,
          settings,
          config: certCfg,
          origin: window.location.origin,
        });
        bundleRef.current = bundle;
        setPreviewUrl(bundle.pngDataUrl);
        setCertificateId(bundle.certificateId);
      }
      await downloadCertificateZipBundle(bundle, form.title);
    } finally {
      setActiveAction(null);
    }
  };

  const handleEmailCertificate = async () => {
    if (!participantEmail) return;
    setActiveAction('email');
    setEmailStatus({
      state: 'sending',
      message: `Sending certificate to ${participantEmail}…`,
      recipientEmail: participantEmail,
    });
    try {
      const res = await dispatchParticipantCertificate({
        form,
        record,
        settings,
        origin: window.location.origin,
        preGeneratedBundle: bundleRef.current || undefined,
      });
      setEmailStatus({
        state: res.status === 'Sent' ? 'sent' : 'failed',
        recipientEmail: res.recipientEmail,
        message:
          res.status === 'Sent'
            ? `Certificate (${res.certificateId}) emailed to ${res.recipientEmail}.`
            : res.error ||
              `Email to ${res.recipientEmail} could not be sent right now. Your downloaded files remain valid.`,
      });
    } finally {
      setActiveAction(null);
    }
  };

  // Ineligible state — clear institutional notice showing exact unmet requirement(s)
  if (!eligibility.eligible) {
    return (
      <div
        data-testid="certificate-ineligible-card"
        className="rounded-2xl border border-amber-200 bg-amber-50/70 p-5 sm:p-6 space-y-4"
      >
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-600 text-white flex items-center justify-center shrink-0">
            <Lock className="w-5 h-5" />
          </div>
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-bold text-amber-950">
              Certificate Locked for {participantName}
            </p>
            <p className="text-xs text-amber-900 leading-relaxed">
              Your registration was found, but this event requires the following before your certificate can be downloaded:
            </p>
          </div>
        </div>

        <ul className="space-y-1.5 pl-1">
          {eligibility.unmetRequirements.map((req) => (
            <li
              key={req}
              className="text-xs font-semibold text-amber-950 flex items-center gap-2"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span>{req}</span>
            </li>
          ))}
        </ul>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {onReset && (
            <button
              type="button"
              onClick={onReset}
              className="min-h-[40px] px-4 rounded-xl border border-amber-300 bg-white hover:bg-amber-50 text-xs font-semibold text-amber-950 transition-colors"
            >
              Search Another Record
            </button>
          )}
          {queryUrl && (
            <a
              href={queryUrl}
              className="min-h-[40px] px-4 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <HelpCircle className="w-3.5 h-3.5" />
              Contact Coordinator Desk
            </a>
          )}
        </div>
      </div>
    );
  }

  // Template not yet uploaded — NEVER fall back to Entry Pass
  if (!templateReady) {
    return (
      <div
        data-testid="certificate-template-pending-card"
        className="rounded-2xl border border-amber-200 bg-amber-50/70 p-5 sm:p-6 space-y-3 text-center"
      >
        <Award className="w-10 h-10 text-amber-600 mx-auto" />
        <p className="text-base font-bold text-slate-900">
          Eligibility Confirmed for {participantName}
        </p>
        <p className="text-xs text-slate-700 max-w-md mx-auto leading-relaxed">
          Your registration is confirmed and eligible for a certificate. Your event organizer is finalizing the certificate template — please check back shortly to download your PDF &amp; PNG.
        </p>
        {onReset && (
          <button
            type="button"
            onClick={onReset}
            className="min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800"
          >
            Search Another Record
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="registered-certificate-ready-card"
      className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/50 p-5 sm:p-6 space-y-5"
    >
      <div className="text-center space-y-1.5">
        <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
        <p className="text-lg font-bold text-slate-900">Official Certificate Ready</p>
        <p className="text-xs text-slate-700">
          Awarded to <strong>{participantName}</strong> · {settings.departmentName}
        </p>
        {certificateId && (
          <p className="text-xs font-mono-tabular font-bold text-[var(--brand-text-on-soft)]">
            Certificate ID: {certificateId}
          </p>
        )}
        {downloadNote && (
          <p className="text-[11.5px] font-medium text-emerald-700 pt-0.5">{downloadNote}</p>
        )}
      </div>

      {/* Live Certificate Preview or Skeleton */}
      {rendering ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center space-y-2.5">
          <Loader2 className="w-7 h-7 text-[var(--brand-primary)] animate-spin mx-auto" />
          <p className="text-xs font-semibold text-slate-700">
            Preparing your high-resolution Certificate (PDF &amp; PNG)…
          </p>
        </div>
      ) : renderError ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          {renderError}
        </div>
      ) : previewUrl ? (
        <div className="rounded-2xl bg-white border border-slate-200 p-2.5">
          <img
            data-testid="registered-certificate-preview-img"
            src={previewUrl}
            alt={`Official Certificate for ${participantName}`}
            className="w-full rounded-xl border border-slate-100"
          />
        </div>
      ) : null}

      {/* Primary Download Controls: PDF, PNG, and Optional 1-Tap ZIP */}
      <div
        className={`grid grid-cols-1 ${
          enableZip ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
        } gap-2.5`}
      >
        <button
          type="button"
          data-testid="registered-cert-download-pdf"
          disabled={rendering || activeAction !== null}
          onClick={() => void handleDownloadPdf()}
          className="min-h-[46px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
        >
          <Download className="w-4 h-4 shrink-0" />
          {activeAction === 'pdf' ? 'Preparing PDF…' : 'Download PDF'}
        </button>

        <button
          type="button"
          data-testid="registered-cert-download-png"
          disabled={rendering || activeAction !== null}
          onClick={() => void handleDownloadPng()}
          className="min-h-[46px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
        >
          <Download className="w-4 h-4 shrink-0" />
          {activeAction === 'png' ? 'Preparing PNG…' : 'Download PNG'}
        </button>

        {enableZip && (
          <button
            type="button"
            data-testid="registered-cert-download-zip"
            disabled={rendering || activeAction !== null}
            onClick={() => void handleDownloadZip()}
            className="min-h-[46px] px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
          >
            <FileArchive className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
            {activeAction === 'zip' ? 'Packing ZIP…' : 'Both (ZIP)'}
          </button>
        )}
      </div>

      {/* Email Certificate Action / Delivery Status */}
      {participantEmail && (
        <div
          data-testid="registered-cert-email-bar"
          className={`rounded-xl border px-4 py-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
            emailStatus.state === 'sent'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : emailStatus.state === 'failed'
                ? 'bg-amber-50 border-amber-200 text-amber-950'
                : 'bg-white border-slate-200 text-slate-700'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            <Mail className="w-4 h-4 shrink-0 mt-0.5" />
            <p className="leading-snug font-medium break-words">
              {emailStatus.message ||
                `Need a copy in your inbox? Send this certificate to ${participantEmail}.`}
            </p>
          </div>
          {emailStatus.state !== 'sent' && (
            <button
              type="button"
              data-testid="registered-cert-email-btn"
              disabled={rendering || activeAction !== null || emailStatus.state === 'sending'}
              onClick={() => void handleEmailCertificate()}
              className="min-h-[38px] px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${emailStatus.state === 'sending' ? 'animate-spin' : ''}`}
              />
              {emailStatus.state === 'sending'
                ? 'Sending…'
                : emailStatus.state === 'failed'
                  ? 'Retry Email'
                  : 'Email Copy'}
            </button>
          )}
        </div>
      )}

      {onReset && (
        <div className="text-center pt-1">
          <button
            type="button"
            onClick={onReset}
            className="text-xs font-semibold text-slate-600 hover:text-slate-900 hover:underline"
          >
            Claim for another registered participant
          </button>
        </div>
      )}
    </div>
  );
};

interface PersonalQrCertificatePanelProps {
  form: DeptForm;
  record: FormRecord;
  settings: DeptSettings;
  autoDownload: boolean;
  queryUrl?: string;
}

/**
 * Embedded inside the Personal QR Pass verification route (?verify=<recordId>&code=<code>)
 * whenever the student's form supports certificates.
 */
export const PersonalQrCertificatePanel: React.FC<PersonalQrCertificatePanelProps> = ({
  form,
  record,
  settings,
  autoDownload,
  queryUrl,
}) => {
  const eligibility = evaluateCertificateEligibility(record, form);
  return (
    <CertificateDeliveryCard
      form={form}
      record={record}
      settings={settings}
      eligibility={eligibility}
      autoDownload={autoDownload}
      autoEmail={false}
      queryUrl={queryUrl}
    />
  );
};

interface RegisteredQrHallLookupViewProps {
  form: DeptForm;
  settings: DeptSettings;
  localRecords: FormRecord[];
  orgId?: string;
  queryUrl?: string;
}

/**
 * Full Type 1 Shared Hall QR Certificate Claim experience (?form=<formId> when mode === 'registered_qr').
 * Registered students enter ONE identifier (Reg No, Email, or Pass ID) to download PDF, PNG, or ZIP directly.
 * Never downloads an Entry Pass.
 */
export const RegisteredQrHallLookupView: React.FC<RegisteredQrHallLookupViewProps> = ({
  form,
  settings,
  localRecords,
  orgId,
  queryUrl,
}) => {
  const [queryInput, setQueryInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [matchedResult, setMatchedResult] = useState<{
    record: FormRecord;
    eligibility: CertificateEligibilityResult;
  } | null>(null);

  const eligibilityMode = resolveCertificateEligibilityMode(form);
  const eligibilityText =
    eligibilityMode === 'verified'
      ? 'Verified Records Only'
      : eligibilityMode === 'present'
        ? 'Checked-In (Present) Attendees Only'
        : eligibilityMode === 'paid'
          ? 'Paid Registrations Only'
          : eligibilityMode === 'present_and_paid'
            ? 'Present + Paid Attendees Only'
            : 'All Registered Students';

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = queryInput.trim();
    if (!cleaned) {
      setErrorMessage('Enter your Registration Number, University Email, or Pass ID.');
      return;
    }

    setSearching(true);
    setErrorMessage(null);
    setMatchedResult(null);

    try {
      const allowedFormIds = new Set<string>([form.id]);
      const linkedSourceId = form.certificateConfig?.registeredSourceFormId?.trim();
      if (linkedSourceId) allowedFormIds.add(linkedSourceId);

      // 1. Fast local check (also validates CNIC privacy rule immediately)
      const scopedLocalRecords = localRecords.filter((r) => allowedFormIds.has(r.formId));
      const localCheck = findRegisteredParticipantForCertificateClaim({
        query: cleaned,
        records: scopedLocalRecords,
        form,
        refPrefix: settings.refPrefix,
      });

      if (!localCheck.matched && localCheck.blocked) {
        setErrorMessage(localCheck.reason);
        return;
      }

      if (localCheck.matched) {
        setMatchedResult({
          record: sanitizeRecordForPublicCertificateClaim(localCheck.record),
          eligibility: evaluateCertificateEligibility(localCheck.record, form),
        });
        return;
      }

      // 2. Server API lookup (rate-limited, cross-device)
      try {
        const params = new URLSearchParams({ q: cleaned });
        if (orgId) params.set('orgId', orgId);
        const res = await fetch(
          `/api/public-forms/${encodeURIComponent(form.id)}/certificate-lookup?${params.toString()}`
        );
        if (res.ok) {
          const payload = (await res.json()) as {
            ok?: boolean;
            matched?: boolean;
            blocked?: boolean;
            reason?: string;
            record?: FormRecord;
            eligibility?: CertificateEligibilityResult;
          };
          if (payload.matched && payload.record && payload.eligibility) {
            setMatchedResult({
              record: sanitizeRecordForPublicCertificateClaim(payload.record),
              eligibility: payload.eligibility,
            });
            return;
          }
          if (payload.blocked && payload.reason) {
            setErrorMessage(payload.reason);
            return;
          }
        } else if (res.status === 429) {
          const errBody = (await res.json().catch(() => ({}))) as { error?: string };
          setErrorMessage(
            errBody.error || 'Too many lookups from this device. Please wait a minute.'
          );
          return;
        }
      } catch {
        // Non-blocking: fall through to Firestore cloud lookup
      }

      // 3. Firestore cloud student index lookup (cross-device on static hosts)
      const cloudCheck = await lookupRegisteredCertificateParticipantInFirestore({
        form,
        query: cleaned,
        refPrefix: settings.refPrefix,
        origin: typeof window !== 'undefined' ? window.location.origin : undefined,
      });
      if (cloudCheck.matched) {
        setMatchedResult({
          record: cloudCheck.record,
          eligibility: cloudCheck.eligibility,
        });
        return;
      }
      if (cloudCheck.blocked) {
        setErrorMessage(cloudCheck.reason);
        return;
      }

      setErrorMessage(
        `No registered participant matched "${cleaned}" for this event. Double-check your exact Registration Number, University Email, or Verification Pass ID.`
      );
    } finally {
      setSearching(false);
    }
  };

  if (matchedResult) {
    const code = getRecordVerificationCode(matchedResult.record, settings.refPrefix);
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-600 px-1">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
            <ShieldCheck className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
            Verified Registration Found
          </span>
          <span className="font-mono-tabular text-slate-500">{code}</span>
        </div>

        <CertificateDeliveryCard
          form={form}
          record={matchedResult.record}
          settings={settings}
          eligibility={matchedResult.eligibility}
          autoDownload={true}
          autoEmail={form.certificateConfig?.autoSendOnSubmit !== false}
          queryUrl={queryUrl}
          onReset={() => {
            setMatchedResult(null);
            setQueryInput('');
            setErrorMessage(null);
          }}
        />
      </div>
    );
  }

  return (
    <div data-testid="type1-hall-qr-lookup-view" className="space-y-5">
      <div className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/55 p-4 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-900 inline-flex items-center gap-1.5">
            <Award className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
            Already Registered · Instant Certificate Claim
          </span>
          <span className="text-[11px] font-semibold text-slate-600">
            Eligibility: {eligibilityText}
          </span>
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">
          No need to refill a registration form. Enter your exact Registration Number, University Email, or Pass ID to immediately download your Certificate in PDF, PNG, or ZIP.
        </p>
      </div>

      <form onSubmit={(e) => void handleLookup(e)} className="space-y-3">
        <label
          htmlFor="type1-cert-lookup-input"
          className="block text-xs font-bold text-slate-800"
        >
          Registration Number, University Email, or Verification Pass ID
        </label>
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="type1-cert-lookup-input"
              data-testid="type1-cert-lookup-input"
              type="text"
              autoComplete="off"
              value={queryInput}
              onChange={(e) => {
                setQueryInput(e.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              placeholder="e.g., 23MDBCS468 or student@uetmardan.edu.pk"
              className="w-full min-h-[46px] pl-10 pr-9 rounded-xl border border-slate-300 bg-white focus:border-[var(--brand-primary)] focus:outline-none text-sm text-slate-900"
            />
            {queryInput && (
              <button
                type="button"
                aria-label="Clear lookup query"
                onClick={() => {
                  setQueryInput('');
                  setErrorMessage(null);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <button
            type="submit"
            data-testid="type1-cert-lookup-submit"
            disabled={searching}
            className="min-h-[46px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-55 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors shrink-0"
          >
            {searching ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Checking…
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                Claim Certificate
              </>
            )}
          </button>
        </div>
        <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          Privacy-protected exact match · CNIC queries are blocked and private notes remain hidden.
        </p>
      </form>

      {errorMessage && (
        <div
          role="alert"
          data-testid="type1-cert-lookup-error"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 space-y-2"
        >
          <p className="font-semibold leading-relaxed">{errorMessage}</p>
          {queryUrl && (
            <a
              href={queryUrl}
              className="inline-flex items-center gap-1.5 font-bold text-rose-900 hover:underline"
            >
              <HelpCircle className="w-3.5 h-3.5" />
              Need help? Submit a query to the organizer
            </a>
          )}
        </div>
      )}
    </div>
  );
};
