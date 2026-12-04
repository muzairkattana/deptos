import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  ImagePlus,
  Loader2,
  Mail,
  MessageSquare,
  QrCode,
  Send,
  ShieldCheck,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import type { DeptForm, DeptSettings, FormRecord, RecordAttachment } from '../types';
import {
  buildParticipantMailtoUrl,
  buildVerificationUrl,
  buildWhatsAppChatUrl,
  extractRecordEmail,
  extractRecordPhone,
  getRecordVerificationCode,
} from '../utils/deptLogic';
import { downloadEntryVerificationPdf } from '../services/exports';
import {
  buildVerificationBadgeAttachment,
  fetchBrevoStatus,
  sendBrevoSingleEmail,
} from '../services/brevoClient';
import {
  buildBrandedEmailHtml,
  sanitizeBrevoTags,
} from '../utils/brevoEmailEngine';
import { readAndCompressImage } from '../utils/imageUpload';
import {
  buildPaymentWhatsAppNotice,
  detectPaymentFromRecordData,
  formatMoney,
  getEffectivePayment,
  markRecordPaid,
  normalizeFormPaymentConfig,
  resolveQuickPayParams,
} from '../utils/paymentLedger';
import { ParticipantFieldValue } from './ParticipantFieldValue';
import {
  PaymentActionModal,
  type PaymentModalInitialMode,
} from './PaymentActionModal';

interface RecordDetailModalProps {
  open: boolean;
  form: DeptForm | null;
  record: FormRecord | null;
  settings: DeptSettings;
  onClose: () => void;
  onEdit: (record: FormRecord) => void;
  onUpdateRecord: (record: FormRecord) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const RecordDetailModal: React.FC<RecordDetailModalProps> = ({
  open,
  form,
  record,
  settings,
  onClose,
  onEdit,
  onUpdateRecord,
  onToast,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  // Email Composer state
  const [recipientEmail, setRecipientEmail] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailNote, setEmailNote] = useState('');
  const [attachQrBadgePng, setAttachQrBadgePng] = useState(true);
  const [sendingPassEmail, setSendingPassEmail] = useState(false);

  // Image Upload & Lightbox state
  const [uploadKind, setUploadKind] = useState<RecordAttachment['kind']>('screenshot');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [previewImage, setPreviewImage] = useState<RecordAttachment | null>(null);
  const [paymentModalMode, setPaymentModalMode] = useState<PaymentModalInitialMode | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const verificationCode = useMemo(
    () => (record ? getRecordVerificationCode(record, settings.refPrefix) : ''),
    [record, settings.refPrefix]
  );

  const verificationUrl = useMemo(() => {
    if (!record) return '';
    const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
    return buildVerificationUrl(record.id, verificationCode, origin);
  }, [record, verificationCode]);

  const participantName = useMemo(() => {
    if (!record) return '';
    return record.data.fullName || Object.values(record.data)[0] || `Entry ${record.id}`;
  }, [record]);

  useEffect(() => {
    if (!open || !record || !form) return;
    setRecipientEmail(extractRecordEmail(record));
    setEmailSubject(`Official Verification Pass — ${form.title} (${settings.departmentName})`);
    setEmailNote(
      `Please bring this QR code or attached PDF verification pass to ${form.venue || 'the departmental registration desk'} for check-in.`
    );
    setCopiedCode(false);
    setPreviewImage(null);
  }, [open, record?.id, form?.id, form?.title, form?.venue, settings.departmentName]);

  useEffect(() => {
    if (!open || !verificationUrl) return;
    let active = true;
    QRCode.toDataURL(verificationUrl, {
      width: 320,
      margin: 2,
      color: { dark: '#0F172A', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [open, verificationUrl]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (previewImage) {
        setPreviewImage(null);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, previewImage, onClose]);

  if (!open || !record || !form) return null;

  const attachments = record.attachments || [];
  const primaryPhoto = attachments.find((a) => a.kind === 'photo') || attachments[0];
  const participantPhone = extractRecordPhone(record, form);
  const participantEmail = extractRecordEmail(record);
  const directWhatsAppUrl = buildWhatsAppChatUrl(participantPhone);
  const directEmailUrl = buildParticipantMailtoUrl(participantEmail);

  const handleCopyVerification = async () => {
    try {
      await navigator.clipboard.writeText(`${verificationCode}\n${verificationUrl}`);
      setCopiedCode(true);
      onToast('Verification code and link copied.', 'success');
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      onToast('Unable to copy automatically. Select and copy manually.', 'warning');
    }
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
      const fileName = await downloadEntryVerificationPdf(form, record, settings, origin);
      onToast(`Downloaded verification booklet: ${fileName}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'PDF generation failed.', 'error');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingImage(true);
    try {
      const added: RecordAttachment[] = [];
      for (const file of Array.from(files).slice(0, 4)) {
        const compressed = await readAndCompressImage(file, uploadKind);
        added.push(compressed);
      }
      onUpdateRecord({
        ...record,
        attachments: [...added, ...attachments],
      });
      onToast(`Uploaded ${added.length} ${uploadKind === 'photo' ? 'photo' : 'image'}(s) to entry.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Image upload failed.', 'error');
    } finally {
      setUploadingImage(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRemoveAttachment = (attachmentId: string) => {
    onUpdateRecord({
      ...record,
      attachments: attachments.filter((a) => a.id !== attachmentId),
    });
    if (previewImage?.id === attachmentId) setPreviewImage(null);
    onToast('Removed image attachment from entry.', 'info');
  };

  const buildVerificationPassBodyLines = () =>
    [
      `Dear ${participantName},`,
      '',
      `Your registration for "${form.title}" (${settings.departmentName}, ${settings.universityName}) is recorded with status: ${record.status}.`,
      '',
      `Verification Code: ${verificationCode}`,
      `Live Verification Pass Link: ${verificationUrl}`,
      form.venue ? `Venue: ${form.venue}` : '',
      '',
      emailNote.trim(),
      '',
      `Regards,`,
      `${settings.adminName}`,
      `${settings.departmentName}`,
    ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

  const handleSendPassViaBrevo = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = recipientEmail.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      onToast('Enter a valid recipient email address first.', 'warning');
      return;
    }

    setSendingPassEmail(true);
    try {
      const brevoStatus = await fetchBrevoStatus();
      if (!brevoStatus.configured || !brevoStatus.connected) {
        onToast(
          brevoStatus.message ||
            'Direct email service is not active. Use "Open Mail App" or contact your system administrator.',
          'warning'
        );
        return;
      }

      const bodyText = buildVerificationPassBodyLines().join('\n');
      const subjectLine = emailSubject.trim() || `Verification Pass — ${form.title}`;
      const origin = typeof window !== 'undefined' ? window.location.origin : undefined;

      const attachments = attachQrBadgePng
        ? [await buildVerificationBadgeAttachment(form, record, settings, origin)]
        : undefined;

      const htmlContent = buildBrandedEmailHtml({
        subject: subjectLine,
        bodyText,
        settings,
        recipient: {
          id: record.id,
          sourceType: 'record',
          email: trimmed,
          name: participantName,
          regNo: record.data.regNo || record.data.rollNo || '',
          formId: form.id,
          formTitle: form.title,
          formCategory: form.category || 'General',
          status: record.status,
          certificateId: record.certificateId || '',
          verificationCode,
          verificationUrl,
          formUrl: '',
          record,
          form,
        },
        ctaLabel: 'Open Live Verification Pass',
        ctaUrl: verificationUrl,
        includeVerificationBox: true,
        includeSummaryCard: true,
        subtitle: 'Official Verification Pass',
        categoryLabel: 'Official Verification Pass',
        layoutStyle: 'executive',
        eventVenue: form.venue,
        eventDeadline: form.deadline,
        hasVerificationBadgeAttachment: attachQrBadgePng,
        attachmentNames: attachments ? attachments.map((a) => a.name) : undefined,
        replyToEmail: brevoStatus.suggestedReplyTo,
      });

      const res = await sendBrevoSingleEmail({
        to: { email: trimmed, name: participantName },
        sender: {
          name: settings.departmentName || brevoStatus.defaultSenderName || 'Department Portal',
          email: brevoStatus.defaultSenderEmail || undefined,
        },
        replyTo: brevoStatus.suggestedReplyTo
          ? {
              email: brevoStatus.suggestedReplyTo,
              name: settings.departmentName || brevoStatus.defaultSenderName || undefined,
            }
          : undefined,
        subject: subjectLine,
        htmlContent,
        textContent: bodyText,
        attachments,
        tags: sanitizeBrevoTags(['verification-pass', form.category || 'event']),
      });

      if (!res.ok) {
        onToast(`Could not send email: ${res.error || 'Email delivery failed.'}`, 'error');
        return;
      }

      onUpdateRecord({
        ...record,
        verificationCode,
        lastEmailSentAt: new Date().toISOString(),
        lastEmailRecipient: trimmed,
      });
      onToast(
        `Verification pass${attachQrBadgePng ? ' + QR badge' : ''} emailed to ${trimmed}.`,
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send verification email.', 'error');
    } finally {
      setSendingPassEmail(false);
    }
  };

  const handleOpenMailAppFallback = () => {
    const trimmed = recipientEmail.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      onToast('Enter a valid recipient email address first.', 'warning');
      return;
    }
    const mailtoHref = `mailto:${encodeURIComponent(trimmed)}?subject=${encodeURIComponent(
      emailSubject.trim() || `Verification Pass — ${form.title}`
    )}&body=${encodeURIComponent(buildVerificationPassBodyLines().join('\n'))}`;

    window.location.href = mailtoHref;
    onToast(`Opened email app draft for ${trimmed}.`, 'info');
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[85] flex items-end sm:items-center justify-center bg-slate-900/55 backdrop-blur-[3px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="record-detail-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-3xl max-h-[94dvh] flex flex-col rounded-t-[28px] sm:rounded-[28px] bg-white border border-slate-200 shadow-2xl overflow-hidden">
        {/* Sticky Modal Header */}
        <div className="shrink-0 px-5 sm:px-6 py-4 bg-gradient-to-r from-[var(--brand-soft-bg)] via-white to-white border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl border border-[var(--brand-border)] bg-white p-1 flex items-center justify-center shrink-0 shadow-2xs">
              <img
                src={settings.logoDataUrl}
                alt={`${settings.departmentName} logo`}
                className="w-full h-full object-contain"
              />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold text-[var(--brand-text-on-soft)] truncate">
                {settings.departmentName} · {settings.universityName}
              </p>
              <h2 id="record-detail-title" className="text-base sm:text-lg font-bold text-slate-900 truncate">
                {participantName}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                onClose();
                onEdit(record);
              }}
              className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Edit</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close entry details"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5 bg-[#F8FAFC]/60">
          {/* 1. Official Verification Pass Card with Live QR Code */}
          <section className="rounded-[24px] bg-white border border-slate-200/90 shadow-xs overflow-hidden">
            <div className="h-1.5 bg-[var(--dept-accent)]" />
            <div className="p-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
              {/* Left 8 cols: Identity + Event Info + Quick PDF Download */}
              <div className="md:col-span-8 space-y-4">
                <div className="flex items-start gap-4">
                  {primaryPhoto ? (
                    <button
                      type="button"
                      onClick={() => setPreviewImage(primaryPhoto)}
                      className="w-16 h-20 rounded-2xl border border-slate-200 overflow-hidden shrink-0 bg-slate-50 hover:ring-2 hover:ring-[var(--dept-accent)] transition-all"
                      title="Click to inspect entry photo"
                    >
                      <img
                        src={primaryPhoto.dataUrl}
                        alt={primaryPhoto.name}
                        className="w-full h-full object-cover"
                      />
                    </button>
                  ) : (
                    <div className="w-16 h-20 rounded-2xl border border-dashed border-slate-300 bg-slate-50 flex flex-col items-center justify-center text-slate-400 shrink-0 text-[10px] text-center px-1">
                      <Camera className="w-4 h-4 mb-1" />
                      No photo
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[11px] font-bold ${
                          record.status === 'Verified'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : record.status === 'Flagged'
                              ? 'bg-red-50 text-red-700 border border-red-200'
                              : 'bg-amber-50 text-amber-800 border border-amber-200'
                        }`}
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        {record.status}
                      </span>
                      <span className="text-[11px] font-mono-tabular text-slate-500">
                        {record.data.regNo || record.id}
                      </span>
                    </div>

                    <h3 className="text-base font-bold text-slate-900 mt-1.5 leading-snug">
                      {form.title}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {form.venue || settings.departmentName}
                      {form.deadline ? ` · Due ${form.deadline}` : ''}
                    </p>
                  </div>
                </div>

                <div className="rounded-2xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--brand-text-on-soft)]">
                      Verification Code
                    </p>
                    <p className="text-xs sm:text-sm font-mono-tabular font-bold text-slate-900 truncate">
                      {verificationCode}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleCopyVerification}
                      className="min-h-[34px] px-2.5 rounded-xl bg-white border border-slate-200 hover:border-[var(--brand-primary)] text-xs font-semibold text-slate-700 inline-flex items-center gap-1"
                    >
                      {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedCode ? 'Copied' : 'Copy'}
                    </button>
                    <a
                      href={verificationUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="min-h-[34px] px-2.5 rounded-xl bg-white border border-slate-200 hover:border-[var(--brand-primary)] text-xs font-semibold text-slate-700 inline-flex items-center gap-1"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Verify Page
                    </a>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleDownloadPdf}
                    disabled={downloadingPdf}
                    className="min-h-[44px] px-4 py-2 rounded-2xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-sm transition-all"
                  >
                    <Download className="w-4 h-4" />
                    {downloadingPdf ? 'Generating PDF…' : 'Download Verification PDF Pass'}
                  </button>
                  {directWhatsAppUrl && (
                    <a
                      href={directWhatsAppUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`Open WhatsApp chat with ${participantPhone}`}
                      className="min-h-[44px] px-3.5 py-2 rounded-2xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors"
                    >
                      <MessageSquare className="w-4 h-4" />
                      WhatsApp Chat
                    </a>
                  )}
                  {directEmailUrl && (
                    <a
                      href={directEmailUrl}
                      title={`Send email to ${participantEmail}`}
                      className="min-h-[44px] px-3.5 py-2 rounded-2xl bg-[var(--brand-soft-bg)] hover:opacity-90 border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors"
                    >
                      <Mail className="w-4 h-4" />
                      Email
                    </a>
                  )}
                </div>
              </div>

              {/* Right 4 cols: Scannable QR Code Card */}
              <div className="md:col-span-4 flex flex-col items-center justify-center rounded-2xl bg-slate-50 border border-slate-200 p-4 text-center">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`Verification QR code for ${participantName}`}
                    className="w-36 h-36 rounded-xl bg-white p-1.5 border border-slate-200 shadow-2xs"
                  />
                ) : (
                  <div className="w-36 h-36 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-400">
                    <QrCode className="w-10 h-10" />
                  </div>
                )}
                <p className="text-[11px] font-bold text-slate-800 mt-2.5">Scan for Entry Verification</p>
                <p className="text-[10px] text-slate-500 mt-0.5">Embedded in PDF &amp; Email</p>
              </div>
            </div>
          </section>

          {/* 1B. Participant Payment & University Refund (Pay / Repay) Ledger */}
          {(() => {
            const effPay = getEffectivePayment(record);
            const detPay = detectPaymentFromRecordData(record, form);
            const payCfg = normalizeFormPaymentConfig(form.paymentConfig);
            const payCurrency = detPay.currency || payCfg.currency;
            const hasDetectedUnconfirmed = effPay.status === 'Unpaid' && detPay.detected;
            const waPayNoticeUrl = participantPhone
              ? buildPaymentWhatsAppNotice({
                  phone: participantPhone,
                  participantName,
                  formTitle: form.title,
                  departmentName: settings.departmentName,
                  payment: effPay,
                  feeAmount: detPay.amount > 0 ? detPay.amount : payCfg.amount,
                  currency: payCurrency,
                })
              : null;

            return (
              <section
                data-testid="detail-payment-ledger-card"
                className="rounded-[24px] bg-white border border-slate-200/90 p-4 sm:p-5 space-y-3.5 shadow-xs"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                        effPay.status === 'Refunded'
                          ? 'bg-sky-50 border-sky-200 text-sky-700'
                          : effPay.status === 'Paid'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                            : hasDetectedUnconfirmed
                              ? 'bg-amber-50 border-amber-300 text-amber-700'
                              : 'bg-rose-50 border-rose-200 text-rose-700'
                      }`}
                    >
                      <Wallet className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-slate-900">
                        Payment &amp; University Refund Status
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        {effPay.status === 'Refunded'
                          ? `Repaid ${formatMoney(effPay.refundAmount ?? effPay.amountPaid, payCurrency)} back to participant`
                          : effPay.status === 'Paid'
                            ? `Paid ${formatMoney(effPay.amountPaid, payCurrency)} — ready for university refund when funds arrive`
                            : hasDetectedUnconfirmed
                              ? `Auto-detected ${detPay.amount > 0 ? formatMoney(detPay.amount, payCurrency) : 'payment proof'}${detPay.method ? ` via ${detPay.method}` : ''}${detPay.reference ? ` · Ref: ${detPay.reference}` : ''}`
                              : payCfg.amount > 0
                                ? `Not paid yet · Standard event fee: ${formatMoney(payCfg.amount, payCurrency)}`
                                : 'No payment recorded yet for this participant'}
                      </p>
                    </div>
                  </div>

                  <span
                    className={`inline-flex items-center justify-center px-3 py-1 rounded-xl text-xs font-bold border self-start sm:self-center shrink-0 ${
                      effPay.status === 'Refunded'
                        ? 'bg-sky-50 text-sky-800 border-sky-200'
                        : effPay.status === 'Paid'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : hasDetectedUnconfirmed
                            ? 'bg-amber-50 text-amber-900 border-amber-300'
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                    }`}
                  >
                    {effPay.status === 'Refunded'
                      ? `Repaid · ${formatMoney(effPay.refundAmount ?? effPay.amountPaid, payCurrency)}`
                      : effPay.status === 'Paid'
                        ? `Paid · ${formatMoney(effPay.amountPaid, payCurrency)}`
                        : hasDetectedUnconfirmed
                          ? detPay.amount > 0
                            ? `Detected · ${formatMoney(detPay.amount, payCurrency)}`
                            : 'Detected Proof'
                          : 'Unpaid'}
                  </span>
                </div>

                {hasDetectedUnconfirmed && (
                  <div className="rounded-xl bg-amber-50/90 border border-amber-200 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="min-w-0 text-amber-950">
                      <p className="font-bold">Payment detected in participant&apos;s form column</p>
                      <p className="text-[11px] text-amber-800 truncate">
                        {detPay.rawSnippet || detPay.sourceLabel || 'Submitted payment details ready to confirm'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const resolved = resolveQuickPayParams(record, form, payCfg.amount, 'Cash');
                        const nextPay = markRecordPaid(record.payment, {
                          amountPaid: resolved.amountPaid,
                          method: resolved.method,
                          reference: resolved.reference,
                        });
                        onUpdateRecord({ ...record, payment: nextPay, syncState: 'Synced' });
                        onToast(
                          `Confirmed payment for ${participantName}: ${formatMoney(nextPay.amountPaid, payCurrency)}.`,
                          'success'
                        );
                      }}
                      className="min-h-[36px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                    >
                      Confirm {detPay.amount > 0 ? formatMoney(detPay.amount, payCurrency) : 'Paid'}
                    </button>
                  </div>
                )}

                {(effPay.status === 'Paid' || effPay.status === 'Refunded') && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    <div className="rounded-xl bg-emerald-50/60 border border-emerald-200/70 px-3.5 py-2.5">
                      <p className="text-[10.5px] font-bold uppercase tracking-wide text-emerald-800">
                        Student Payment
                      </p>
                      <p className="font-bold text-slate-900 font-mono-tabular mt-0.5">
                        {formatMoney(effPay.amountPaid, payCurrency)}
                        {effPay.paymentMethod ? ` · ${effPay.paymentMethod}` : ''}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {effPay.paidAt ? new Date(effPay.paidAt).toLocaleString() : 'Recorded'}
                        {effPay.paymentReference ? ` · Ref: ${effPay.paymentReference}` : ''}
                      </p>
                    </div>

                    {effPay.status === 'Refunded' && (
                      <div className="rounded-xl bg-sky-50/70 border border-sky-200/80 px-3.5 py-2.5">
                        <p className="text-[10.5px] font-bold uppercase tracking-wide text-sky-800">
                          University Refund (Repaid)
                        </p>
                        <p className="font-bold text-slate-900 font-mono-tabular mt-0.5">
                          {formatMoney(effPay.refundAmount ?? effPay.amountPaid, payCurrency)}
                          {effPay.refundMethod ? ` · ${effPay.refundMethod}` : ''}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {effPay.refundedAt ? new Date(effPay.refundedAt).toLocaleString() : 'Refunded'}
                          {effPay.refundReference ? ` · Ref: ${effPay.refundReference}` : ''}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {effPay.note && (
                  <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200/70 rounded-xl px-3 py-2">
                    <strong className="text-slate-800">Note:</strong> {effPay.note}
                  </p>
                )}

                <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setPaymentModalMode('pay')}
                    className="min-h-[40px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <ArrowDownLeft className="w-3.5 h-3.5 shrink-0" />
                    {effPay.status === 'Unpaid' ? 'Mark Paid' : 'Edit Payment'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentModalMode('repay')}
                    className="min-h-[40px] px-3.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                    {effPay.status === 'Refunded' ? 'Edit Refund' : 'Repay / Refund'}
                  </button>
                  {waPayNoticeUrl && (
                    <a
                      href={waPayNoticeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="col-span-2 sm:col-span-1 min-h-[40px] px-3.5 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                      {effPay.status === 'Refunded'
                        ? 'Send Refund Notice'
                        : effPay.status === 'Paid'
                          ? 'Send Paid Receipt'
                          : 'Send Fee Reminder'}
                    </a>
                  )}
                </div>
              </section>
            );
          })()}

          {/* 2. Complete Organized Entry Details */}
          <section className="rounded-[24px] bg-white border border-slate-200/90 p-5 space-y-3.5 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">Complete Entry Details</h3>
              <span className="text-[11px] text-slate-500 font-mono-tabular">
                Submitted {new Date(record.submittedAt).toLocaleString()}
              </span>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {form.fields.map((field) => (
                <div
                  key={field.id}
                  className="rounded-2xl bg-slate-50/90 border border-slate-200/70 px-3.5 py-2.5"
                >
                  <dt className="text-[11px] font-medium text-slate-500">{field.label}</dt>
                  <dd className="text-sm font-semibold text-slate-900 mt-0.5 break-words">
                    <ParticipantFieldValue field={field} value={record.data[field.id]} />
                  </dd>
                </div>
              ))}
              {record.notes && (
                <div className="sm:col-span-2 rounded-2xl bg-amber-50/60 border border-amber-200/70 px-3.5 py-2.5">
                  <dt className="text-[11px] font-semibold text-amber-800">Departmental Admin Note</dt>
                  <dd className="text-xs text-slate-800 mt-0.5">{record.notes}</dd>
                </div>
              )}
            </dl>
          </section>

          {/* 3. Entry Photos & Screenshots Upload / Gallery */}
          <section className="rounded-[24px] bg-white border border-slate-200/90 p-5 space-y-4 shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Entry Photos &amp; Verification Screenshots
                </h3>
                <p className="text-xs text-slate-500">
                  Upload participant photo, ID card, or payment/registration screenshots — automatically included in the PDF pass.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <select
                  aria-label="Attachment image type"
                  value={uploadKind}
                  onChange={(e) => setUploadKind(e.target.value as RecordAttachment['kind'])}
                  className="min-h-[38px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-semibold text-slate-700"
                >
                  <option value="photo">Participant Photo</option>
                  <option value="screenshot">Screenshot / Proof</option>
                  <option value="document">ID / Document</option>
                </select>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  aria-label="Upload entry photo or screenshot"
                  onChange={(e) => handleUploadFiles(e.target.files)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingImage}
                  className="min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  {uploadingImage ? 'Uploading…' : 'Upload Image'}
                </button>
              </div>
            </div>

            {attachments.length === 0 ? (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full rounded-2xl border-2 border-dashed border-slate-200 hover:border-[var(--brand-primary)] bg-slate-50/70 hover:bg-[var(--brand-soft-bg)] p-6 text-center transition-colors"
              >
                <ImagePlus className="w-6 h-6 text-slate-400 mx-auto" />
                <p className="text-xs font-semibold text-slate-700 mt-2">
                  Tap to attach a participant photo or entry screenshot
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  PNG, JPG, or WebP · Compressed automatically for fast PDF booklets
                </p>
              </button>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    className="group relative rounded-2xl border border-slate-200 bg-slate-50 overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewImage(att)}
                      className="block w-full aspect-[4/3] overflow-hidden bg-slate-100"
                    >
                      <img
                        src={att.dataUrl}
                        alt={att.name}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                      />
                    </button>
                    <div className="px-2.5 py-2 flex items-center justify-between gap-1 bg-white border-t border-slate-100">
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold uppercase text-[var(--brand-text-on-soft)]">{att.kind}</p>
                        <p className="text-[11px] text-slate-700 truncate">{att.name}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveAttachment(att.id)}
                        aria-label={`Remove ${att.name}`}
                        className="min-h-[30px] min-w-[30px] rounded-lg text-red-600 hover:bg-red-50 flex items-center justify-center shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 4. Send Verification Pass via Email */}
          <section className="rounded-[24px] bg-white border border-slate-200/90 p-5 space-y-4 shadow-xs">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] flex items-center justify-center shrink-0">
                  <Mail className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Send Verification Pass via Email
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Sends a branded verification email with the live QR pass link and optional attached QR badge directly from the portal.
                  </p>
                </div>
              </div>
            </div>

            {record.lastEmailSentAt && (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200/80 px-3.5 py-2 text-xs text-emerald-800 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  Last emailed to <strong>{record.lastEmailRecipient}</strong> on{' '}
                  {new Date(record.lastEmailSentAt).toLocaleString()}
                </span>
              </div>
            )}

            <form onSubmit={(e) => void handleSendPassViaBrevo(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="verify-email-to" className="block text-xs font-semibold text-slate-700 mb-1">
                    Recipient Email Address
                  </label>
                  <input
                    id="verify-email-to"
                    type="email"
                    required
                    value={recipientEmail}
                    onChange={(e) => setRecipientEmail(e.target.value)}
                    placeholder="participant@organization.edu"
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3.5 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                  />
                </div>
                <div>
                  <label htmlFor="verify-email-subject" className="block text-xs font-semibold text-slate-700 mb-1">
                    Email Subject
                  </label>
                  <input
                    id="verify-email-subject"
                    type="text"
                    required
                    value={emailSubject}
                    onChange={(e) => setEmailSubject(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3.5 text-sm text-slate-900 focus:outline-none focus:border-[var(--dept-accent)]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="verify-email-note" className="block text-xs font-semibold text-slate-700 mb-1">
                  Check-in Instructions / Coordinator Note
                </label>
                <textarea
                  id="verify-email-note"
                  rows={2}
                  value={emailNote}
                  onChange={(e) => setEmailNote(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs text-slate-900 focus:outline-none focus:border-[var(--dept-accent)]"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attachQrBadgePng}
                    onChange={(e) => setAttachQrBadgePng(e.target.checked)}
                    className="w-3.5 h-3.5 accent-[var(--brand-primary)]"
                  />
                  Attach QR Verification Badge (PNG)
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleOpenMailAppFallback}
                    className="min-h-[42px] px-3.5 py-2 rounded-2xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Mail App
                  </button>
                  <button
                    type="submit"
                    data-testid="record-send-pass-email-btn"
                    disabled={sendingPassEmail}
                    className="min-h-[42px] px-5 py-2 rounded-2xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-sm transition-colors"
                  >
                    {sendingPassEmail ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                    {sendingPassEmail ? 'Sending…' : 'Send Pass Email'}
                  </button>
                </div>
              </div>
            </form>
          </section>
        </div>
      </div>

      {/* Fullscreen Image Preview Lightbox */}
      {previewImage && (
        <div
          className="fixed inset-0 z-[90] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="max-w-2xl w-full rounded-3xl bg-white overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <p className="text-xs font-bold text-slate-900 truncate">
                {previewImage.kind.toUpperCase()} · {previewImage.name}
              </p>
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                aria-label="Close image preview"
                className="min-h-[34px] min-w-[34px] rounded-xl hover:bg-slate-100 flex items-center justify-center text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 bg-slate-100 flex items-center justify-center max-h-[75vh] overflow-auto">
              <img
                src={previewImage.dataUrl}
                alt={previewImage.name}
                className="max-w-full max-h-[70vh] rounded-xl object-contain"
              />
            </div>
          </div>
        </div>
      )}

      <PaymentActionModal
        open={paymentModalMode !== null}
        form={form}
        record={record}
        settings={settings}
        initialMode={paymentModalMode || 'pay'}
        onClose={() => setPaymentModalMode(null)}
        onSavePayment={(rec, nextPayment) => {
          onUpdateRecord({
            ...rec,
            payment: nextPayment,
            syncState: 'Synced',
          });
          const cur = form.paymentConfig?.currency || 'PKR';
          if (nextPayment.status === 'Refunded') {
            onToast(
              `Marked ${participantName} as Repaid (${formatMoney(nextPayment.refundAmount ?? nextPayment.amountPaid, cur)}).`,
              'success'
            );
          } else if (nextPayment.status === 'Paid') {
            onToast(
              `Marked ${participantName} as Paid (${formatMoney(nextPayment.amountPaid, cur)}).`,
              'success'
            );
          } else {
            onToast(`Marked ${participantName} as Unpaid.`, 'info');
          }
        }}
      />
    </div>,
    document.body
  );
};
