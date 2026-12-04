import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Award,
  CheckCircle2,
  Download,
  Mail,
  Send,
  X,
} from 'lucide-react';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import { extractRecordEmail } from '../utils/deptLogic';
import {
  createDefaultCertificateConfig,
  downloadCertificatePdf,
  downloadCertificatePng,
  getCertificateId,
  hasUploadedCertificateTemplate,
  normalizeCertificateConfig,
  renderCertificateToCanvas,
} from '../utils/certificateEngine';
import { dispatchParticipantCertificate } from '../services/certificateDispatch';
import { ConfirmDialog } from './ConfirmDialog';

interface CertificatePreviewModalProps {
  open: boolean;
  form: DeptForm | null;
  record: FormRecord | null;
  settings: DeptSettings;
  readOnly?: boolean;
  onClose: () => void;
  onUpdateRecord: (record: FormRecord) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const CertificatePreviewModal: React.FC<CertificatePreviewModalProps> = ({
  open,
  form,
  record,
  settings,
  readOnly = false,
  onClose,
  onUpdateRecord,
  onToast,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [recipientEmail, setRecipientEmail] = useState('');
  const [fittedFontSize, setFittedFontSize] = useState<number | null>(null);
  const [downloading, setDownloading] = useState<'png' | 'pdf' | null>(null);
  const [sending, setSending] = useState(false);
  const [confirmSendOpen, setConfirmSendOpen] = useState(false);

  const config = useMemo(
    () =>
      form
        ? normalizeCertificateConfig(
            form.certificateConfig || createDefaultCertificateConfig(form, settings)
          )
        : null,
    [form, settings]
  );

  const participantName = useMemo(() => {
    if (!record || !config) return 'Candidate';
    return (
      record.data[config.nameFieldId] ||
      record.data.fullName ||
      Object.values(record.data)[0] ||
      'Candidate'
    );
  }, [record, config]);

  const certificateId = useMemo(
    () => (record ? getCertificateId(record, settings.refPrefix) : ''),
    [record, settings.refPrefix]
  );

  useEffect(() => {
    if (!open || !record || !config) return;
    const initialEmail =
      (config.emailFieldId ? record.data[config.emailFieldId] : '') || extractRecordEmail(record);
    setRecipientEmail(initialEmail);
  }, [open, record?.id, config]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmSendOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, confirmSendOpen, onClose]);

  const hasTemplate = hasUploadedCertificateTemplate(config, form?.id);

  useEffect(() => {
    if (!open || !form || !record || !config || !hasTemplate || !canvasRef.current) return;
    let active = true;
    renderCertificateToCanvas(canvasRef.current, {
      form,
      record,
      settings,
      config,
      origin: typeof window !== 'undefined' ? window.location.origin : undefined,
      showBoundingGuides: false,
    })
      .then((res) => {
        if (active) setFittedFontSize(res.fittedFontSizes.participantName ?? null);
      })
      .catch(() => {
        // Ignore transient render failure
      });
    return () => {
      active = false;
    };
  }, [open, form, record, settings, config, hasTemplate]);

  if (!open || !form || !record || !config) return null;

  const handleDownload = async (format: 'png' | 'pdf') => {
    setDownloading(format);
    try {
      const input = {
        form,
        record,
        settings,
        config,
        origin: typeof window !== 'undefined' ? window.location.origin : undefined,
      };
      const fileName =
        format === 'pdf'
          ? await downloadCertificatePdf(input)
          : await downloadCertificatePng(input);
      onToast(`Downloaded ${fileName}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Download failed.', 'error');
    } finally {
      setDownloading(null);
    }
  };

  const executeSendCertificate = async () => {
    setConfirmSendOpen(false);
    setSending(true);
    try {
      const res = await dispatchParticipantCertificate({
        form,
        record,
        settings,
        origin: typeof window !== 'undefined' ? window.location.origin : undefined,
        overrideEmail: recipientEmail.trim(),
      });

      if (res.status === 'Sent') {
        onUpdateRecord({
          ...record,
          certificateStatus: 'Sent',
          certificateId: res.certificateId,
          certificateSentAt: new Date().toISOString(),
          certificateError: undefined,
        });
        onToast(`Certificate emailed to ${res.recipientEmail}.`, 'success');
      } else {
        onUpdateRecord({
          ...record,
          certificateStatus: 'Failed',
          certificateId: res.certificateId,
          certificateError: res.error,
        });
        onToast(res.error || 'Certificate delivery failed.', 'warning');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send certificate.', 'error');
    } finally {
      setSending(false);
    }
  };

  const statusBadge = record.certificateStatus || (config.enabled ? 'Pending' : 'Not Enabled');

  return createPortal(
    <div
      className="fixed inset-0 z-[88] flex items-end sm:items-center justify-center bg-slate-900/55 backdrop-blur-[3px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cert-preview-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-4xl max-h-[94dvh] flex flex-col rounded-t-[28px] sm:rounded-[28px] bg-white border border-slate-200 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="shrink-0 px-5 sm:px-6 py-4 bg-gradient-to-r from-[var(--brand-soft-bg)] via-white to-white border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-[var(--brand-primary)] text-white flex items-center justify-center shrink-0">
              <Award className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id="cert-preview-modal-title" className="text-base font-bold text-slate-900 truncate">
                Certificate — {participantName}
              </h2>
              <p className="text-xs text-slate-500 font-mono-tabular truncate">
                {certificateId}
                {fittedFontSize ? ` · Auto-Fit ${fittedFontSize}px` : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                statusBadge === 'Sent'
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : statusBadge === 'Failed'
                    ? 'bg-red-50 text-red-700 border border-red-200'
                    : statusBadge === 'Pending'
                      ? 'bg-amber-50 text-amber-800 border border-amber-200'
                      : 'bg-slate-100 text-slate-600'
              }`}
            >
              {statusBadge}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close certificate preview"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5 bg-[#F8FAFC]/70">
          {!hasTemplate ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center space-y-2">
              <Award className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-sm font-bold text-slate-900">
                No Certificate Template Uploaded for This Form
              </p>
              <p className="text-xs text-slate-600 max-w-md mx-auto leading-relaxed">
                Open <strong>Forms → {form.title} → Certificates</strong> and upload your custom
                certificate image. Once uploaded, it is automatically applied to{' '}
                <strong>{participantName}</strong> and every other participant of this form.
              </p>
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200 bg-slate-100 p-2.5 shadow-inner">
              <canvas
                ref={canvasRef}
                data-testid="certificate-preview-canvas"
                className="w-full h-auto rounded-xl bg-white shadow-sm block"
              />
            </div>
          )}

          {record.certificateSentAt && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                Certificate sent on {new Date(record.certificateSentAt).toLocaleString()}
              </span>
            </div>
          )}

          {record.certificateError && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 text-xs text-amber-900 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{record.certificateError}</span>
            </div>
          )}

          {/* Download & Email Controls */}
          <div className="rounded-2xl bg-white border border-slate-200 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownload('pdf')}
                  disabled={!hasTemplate || downloading !== null}
                  className="min-h-[42px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4" />
                  {downloading === 'pdf' ? 'Generating PDF…' : 'Download PDF Certificate'}
                </button>
                <button
                  type="button"
                  onClick={() => handleDownload('png')}
                  disabled={!hasTemplate || downloading !== null}
                  className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4" />
                  {downloading === 'png' ? 'Generating PNG…' : 'Download PNG'}
                </button>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!recipientEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail.trim())) {
                  onToast('Enter a valid participant email address first.', 'warning');
                  return;
                }
                setConfirmSendOpen(true);
              }}
              className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-end gap-2.5"
            >
              <div className="flex-1">
                <label htmlFor="cert-modal-email" className="block text-xs font-semibold text-slate-700 mb-1">
                  Send / Resend Certificate via Email (PDF + PNG)
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="cert-modal-email"
                    type="email"
                    required
                    disabled={readOnly}
                    value={recipientEmail}
                    onChange={(e) => setRecipientEmail(e.target.value)}
                    placeholder="participant@organization.edu"
                    className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-200 text-sm text-slate-900"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={!hasTemplate || readOnly || sending}
                className="min-h-[42px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Send className="w-3.5 h-3.5" />
                {sending
                  ? 'Sending…'
                  : statusBadge === 'Sent'
                    ? 'Resend Email'
                    : 'Send Certificate Email'}
              </button>
            </form>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmSendOpen}
        title="Send Official Certificate Email?"
        description={`This will generate and email the high-resolution PDF & PNG certificate (${certificateId}) for ${participantName} to ${recipientEmail.trim()}.`}
        confirmLabel="Send Certificate"
        onConfirm={executeSendCertificate}
        onCancel={() => setConfirmSendOpen(false)}
      />
    </div>,
    document.body
  );
};
