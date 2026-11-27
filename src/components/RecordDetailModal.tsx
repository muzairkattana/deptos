import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import {
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  ImagePlus,
  Mail,
  QrCode,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { DeptForm, DeptSettings, FormRecord, RecordAttachment } from '../types';
import {
  buildVerificationMimeEmail,
  buildVerificationUrl,
  extractRecordEmail,
  getRecordVerificationCode,
} from '../utils/deptLogic';
import {
  downloadEntryVerificationPdf,
  generateEntryVerificationPdfBase64,
} from '../services/exports';
import { getWorkspaceAccessToken, sendVerificationEmailViaGmail } from '../services/workspaceAuth';
import { readAndCompressImage } from '../utils/imageUpload';
import { ConfirmDialog } from './ConfirmDialog';

interface RecordDetailModalProps {
  open: boolean;
  form: DeptForm | null;
  record: FormRecord | null;
  settings: DeptSettings;
  onClose: () => void;
  onEdit: (record: FormRecord) => void;
  onUpdateRecord: (record: FormRecord) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
  onRequestGoogleSignIn: () => void;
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
  onRequestGoogleSignIn,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  // Email Composer state
  const [recipientEmail, setRecipientEmail] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailNote, setEmailNote] = useState('');
  const [confirmEmailOpen, setConfirmEmailOpen] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);

  // Image Upload & Lightbox state
  const [uploadKind, setUploadKind] = useState<RecordAttachment['kind']>('screenshot');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [previewImage, setPreviewImage] = useState<RecordAttachment | null>(null);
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
      if (confirmEmailOpen) return;
      if (previewImage) {
        setPreviewImage(null);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, previewImage, confirmEmailOpen, onClose]);

  if (!open || !record || !form) return null;

  const attachments = record.attachments || [];
  const primaryPhoto = attachments.find((a) => a.kind === 'photo') || attachments[0];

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

  const handleRequestEmailSend = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = recipientEmail.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      onToast('Enter a valid recipient email address first.', 'warning');
      return;
    }
    setConfirmEmailOpen(true);
  };

  const executeGmailSend = async () => {
    setConfirmEmailOpen(false);
    setSendingEmail(true);
    try {
      const token = getWorkspaceAccessToken();
      if (!token) {
        onRequestGoogleSignIn();
        onToast('Sign in with Google to send verification emails via Gmail.', 'warning');
        return;
      }

      const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
      const pdfBundle = await generateEntryVerificationPdfBase64(form, record, settings, origin);

      const { rawBase64Url } = buildVerificationMimeEmail({
        to: recipientEmail.trim(),
        subject: emailSubject.trim() || `Verification Pass — ${form.title}`,
        participantName,
        eventTitle: form.title,
        venue: form.venue,
        deadline: form.deadline,
        status: record.status,
        verificationCode: pdfBundle.verificationCode,
        verificationUrl: pdfBundle.verificationUrl,
        departmentName: settings.departmentName,
        universityName: settings.universityName,
        coordinatorName: settings.adminName,
        customNote: emailNote,
        fieldRows: form.fields.map((f) => ({
          label: f.label,
          value: record.data[f.id] || '—',
        })),
        qrPngBase64: pdfBundle.qrDataUrl,
        pdfBase64: pdfBundle.pdfBase64,
        pdfFileName: pdfBundle.fileName,
      });

      await sendVerificationEmailViaGmail(rawBase64Url, token);

      onUpdateRecord({
        ...record,
        verificationCode: pdfBundle.verificationCode,
        lastEmailSentAt: new Date().toISOString(),
        lastEmailRecipient: recipientEmail.trim(),
      });
      onToast(`Verification email with QR & PDF sent to ${recipientEmail.trim()}.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send verification email.', 'error');
    } finally {
      setSendingEmail(false);
    }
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
                    {record.data[field.id] || '—'}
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

          {/* 4. Send Verification Email with QR Code & Attached PDF via Gmail */}
          <section className="rounded-[24px] bg-white border border-slate-200/90 p-5 space-y-4 shadow-xs">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] flex items-center justify-center shrink-0">
                  <Mail className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Send Verification Email (QR Code + PDF Pass)
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Sends a formatted email via Gmail containing the scannable QR code inline and the complete official Verification PDF booklet attached.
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

            <form onSubmit={handleRequestEmailSend} className="space-y-3">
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
                <p className="text-[11px] text-slate-500">
                  Attachments included: <strong>Inline QR PNG</strong> + <strong>Verification Pass PDF</strong>
                </p>
                <button
                  type="submit"
                  disabled={sendingEmail}
                  className="min-h-[44px] px-5 py-2 rounded-2xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-sm transition-colors"
                >
                  <Send className="w-4 h-4" />
                  {sendingEmail ? 'Sending via Gmail…' : 'Send Verification Email'}
                </button>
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

      {/* Mandatory User Confirmation Dialog before sending Gmail */}
      <ConfirmDialog
        open={confirmEmailOpen}
        title="Send Verification Email via Gmail?"
        description={`This will send an official verification email to ${recipientEmail.trim()} containing the scannable QR code (${verificationCode}) and the attached PDF Verification Booklet for "${form.title}".`}
        confirmLabel="Send Email"
        onConfirm={executeGmailSend}
        onCancel={() => setConfirmEmailOpen(false)}
      />
    </div>,
    document.body
  );
};
