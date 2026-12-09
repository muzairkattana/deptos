import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Clock,
  FileArchive,
  KeyRound,
  Lock,
  Mail,
  Maximize2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  Zap,
} from 'lucide-react';
import type {
  CertificateConfig,
  CertificateEligibilityMode,
  CertificateFormMode,
  DeptForm,
  DeptSettings,
  FormRecord,
  SeminarClaimVerificationMode,
} from '../types';
import {
  createDefaultCertificateConfig,
  hasUploadedCertificateTemplate,
} from '../utils/certificateEngine';
import {
  buildRosterHashesFromRecords,
  buildRosterHashesFromText,
  computeQuickWindowCloseAt,
  formatClaimCountdown,
  generateSeminarPin,
  normalizeSeminarPin,
  resolveCertificateEligibilityMode,
  resolveCertificateFormMode,
  resolveClaimVerificationMode,
  SEMINAR_QUICK_WINDOW_PRESETS,
} from '../utils/seminarCertificateClaim';
import { evaluateCertificateReadiness } from '../utils/certificateAutomationEngine';

interface SeminarClaimConfigPanelProps {
  form: DeptForm;
  settings: DeptSettings;
  allForms?: DeptForm[];
  allRecords?: FormRecord[];
  mailConnected?: boolean;
  readOnly?: boolean;
  onUpdateForm: (updated: DeptForm) => void;
  onOpenCertificateStudio: () => void;
  onOpenProjectorQr: () => void;
  onRequestCloseForm: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const ELIGIBILITY_OPTIONS: Array<{
  id: CertificateEligibilityMode;
  label: string;
  hint: string;
}> = [
  {
    id: 'all',
    label: 'All Registered Students',
    hint: 'Any student found in the registration list can claim immediately.',
  },
  {
    id: 'verified',
    label: 'Verified Records Only',
    hint: 'Requires admin/staff verification status = Verified.',
  },
  {
    id: 'present',
    label: 'Checked-In (Present) Only',
    hint: 'Requires attendance marked Present at the event.',
  },
  {
    id: 'paid',
    label: 'Paid Fee Only',
    hint: 'Requires fee payment recorded as Paid.',
  },
  {
    id: 'present_and_paid',
    label: 'Present + Paid Only',
    hint: 'Requires both Present attendance and Paid fee status.',
  },
];

export const SeminarClaimConfigPanel: React.FC<SeminarClaimConfigPanelProps> = ({
  form,
  settings,
  allForms = [],
  allRecords = [],
  mailConnected,
  readOnly = false,
  onUpdateForm,
  onOpenCertificateStudio,
  onOpenProjectorQr,
  onRequestCloseForm,
  onToast,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [rosterPasteDraft, setRosterPasteDraft] = useState('');

  useEffect(() => {
    if (!form.closeAt) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [form.closeAt]);

  const certCfg: CertificateConfig =
    form.certificateConfig || createDefaultCertificateConfig(form, settings);
  const certFormMode = resolveCertificateFormMode(form);
  const eligibilityMode = resolveCertificateEligibilityMode(form);
  const isCertificatePortal = certFormMode !== 'standard';
  const templateReady = hasUploadedCertificateTemplate(certCfg, form.id);
  const readiness = evaluateCertificateReadiness(form, mailConnected);
  const countdown = formatClaimCountdown(form.closeAt, nowMs);
  const verificationMode = resolveClaimVerificationMode(form);
  const rosterHashes = Array.isArray(certCfg.rosterAllowedHashes)
    ? certCfg.rosterAllowedHashes
    : [];
  const rosterCount = certCfg.rosterAllowedCount ?? rosterHashes.length;
  const selectableSourceForms = allForms.filter((f) => f.id !== form.id);
  const selectedRosterSourceFormId =
    certCfg.rosterSourceFormId || selectableSourceForms[0]?.id || '';

  const patchCertConfig = (patch: Partial<CertificateConfig>, formPatch?: Partial<DeptForm>) => {
    onUpdateForm({
      ...form,
      ...formPatch,
      certificateConfig: {
        ...certCfg,
        ownerFormId: form.id,
        ...patch,
      },
    });
  };

  const handleSelectCertificateFormMode = (mode: CertificateFormMode) => {
    if (readOnly) return;
    const nextPin = normalizeSeminarPin(certCfg.accessPin) || generateSeminarPin(4);
    if (mode === 'standard') {
      patchCertConfig({
        certificateFormMode: 'standard',
        instantClaimMode: false,
      });
      onToast(
        'Switched to Standard Registration Form (issues Entry Pass on submission).',
        'info'
      );
      return;
    }

    if (mode === 'registered_qr') {
      patchCertConfig({
        certificateFormMode: 'registered_qr',
        instantClaimMode: true,
        enabled: true,
        eligibilityMode: certCfg.eligibilityMode || 'all',
        autoDownloadOnPersonalQr: certCfg.autoDownloadOnPersonalQr !== false,
        autoDownloadPdf: certCfg.autoDownloadPdf !== false,
        autoDownloadPng: certCfg.autoDownloadPng !== false,
        enableZipDownload: certCfg.enableZipDownload !== false,
        autoSendOnSubmit: certCfg.autoSendOnSubmit !== false,
        autoRetryFailedEmails: certCfg.autoRetryFailedEmails !== false,
        emailAttachmentFormat: certCfg.emailAttachmentFormat || 'pdf',
        showCountdownOnPublicForm: certCfg.showCountdownOnPublicForm !== false,
      });
      onToast(
        'Type 1 Enabled: Registered students scan QR to download Certificate PDF/PNG directly (never downloads Entry Pass).',
        'success'
      );
      return;
    }

    patchCertConfig(
      {
        certificateFormMode: 'walkin_form',
        instantClaimMode: true,
        claimVerificationMode: verificationMode,
        enabled: true,
        autoSendOnSubmit: true,
        autoDownloadPdf: certCfg.autoDownloadPdf !== false,
        autoDownloadPng: certCfg.autoDownloadPng !== false,
        enableZipDownload: certCfg.enableZipDownload !== false,
        autoRetryFailedEmails: certCfg.autoRetryFailedEmails !== false,
        emailAttachmentFormat: certCfg.emailAttachmentFormat || 'pdf',
        showCountdownOnPublicForm: certCfg.showCountdownOnPublicForm !== false,
        accessPin: nextPin,
      },
      { preventDuplicates: true }
    );
    onToast(
      'Type 2 Enabled: Walk-in participants enter details to auto-download Certificate PDF/PNG & receive email (never downloads Entry Pass).',
      'success'
    );
  };

  const handleSelectVerificationMode = (mode: SeminarClaimVerificationMode) => {
    const existingPin = normalizeSeminarPin(certCfg.accessPin);
    patchCertConfig({
      claimVerificationMode: mode,
      requireAccessPin: mode === 'pin',
      accessPin: mode === 'pin' ? existingPin || generateSeminarPin(4) : certCfg.accessPin,
    });
    const label =
      mode === 'open'
        ? 'Open Claim (Duplicate Guard)'
        : mode === 'pin'
          ? 'Event PIN Verification'
          : 'Roster Match Verification';
    onToast(`Participant verification set to ${label}.`, 'info');
  };

  const handleSyncRosterFromForm = () => {
    const sourceForm = selectableSourceForms.find((f) => f.id === selectedRosterSourceFormId);
    if (!sourceForm) {
      onToast('Select an existing registration or attendance form to sync from.', 'warning');
      return;
    }
    const result = buildRosterHashesFromRecords({
      targetFormId: form.id,
      sourceForm,
      records: allRecords,
      checkedInOnly: Boolean(certCfg.rosterCheckedInOnly),
      existingHashes: rosterHashes,
    });
    if (result.matchedRecords === 0) {
      onToast(
        certCfg.rosterCheckedInOnly
          ? `No checked-in attendees with an email or roll number were found in "${sourceForm.title}".`
          : `No participant emails or roll numbers were found in "${sourceForm.title}".`,
        'warning'
      );
      return;
    }
    patchCertConfig({
      claimVerificationMode: 'roster',
      requireAccessPin: false,
      rosterSourceFormId: sourceForm.id,
      rosterAllowedHashes: result.hashes,
      rosterAllowedCount: result.totalCount,
    });
    onToast(
      `Synced ${result.matchedRecords} attendee record(s) from "${sourceForm.title}" (${result.totalCount} total authorized identifiers).`,
      'success'
    );
  };

  const handleAddPastedRoster = () => {
    if (!rosterPasteDraft.trim()) {
      onToast('Paste at least one email address or roll number first.', 'warning');
      return;
    }
    const result = buildRosterHashesFromText(form.id, rosterPasteDraft, rosterHashes);
    patchCertConfig({
      claimVerificationMode: 'roster',
      requireAccessPin: false,
      rosterAllowedHashes: result.hashes,
      rosterAllowedCount: result.totalCount,
    });
    setRosterPasteDraft('');
    onToast(
      result.addedCount > 0
        ? `Added ${result.addedCount} authorized roster identifier(s) (${result.totalCount} total).`
        : 'All pasted entries are already in the authorized roster.',
      'success'
    );
  };

  const handleClearRoster = () => {
    patchCertConfig({
      rosterAllowedHashes: [],
      rosterAllowedCount: 0,
    });
    onToast('Cleared authorized roster entries.', 'info');
  };

  const handleApplyQuickWindow = (minutes: number, label: string) => {
    const nextCloseAt = computeQuickWindowCloseAt(minutes, Date.now());
    onUpdateForm({
      ...form,
      status: 'Active',
      closeAt: nextCloseAt,
    });
    onToast(`Claim window opened for ${label} (auto-closes automatically).`, 'success');
  };

  return (
    <div
      data-testid="seminar-claim-config-card"
      className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4"
    >
      {/* Header & 3-Mode Selector */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[var(--brand-primary)] text-white flex items-center justify-center shrink-0">
              <Award className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900">
                All-in-One Certificate Mode &amp; Automation Engine
              </h3>
              <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                Choose whether this form collects standard registrations (with Entry Pass) or operates as a dedicated Certificate Claim Portal (PDF, PNG, ZIP &amp; Auto-Email — never downloads an Entry Pass).
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenCertificateStudio}
            className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-800 whitespace-nowrap self-start shrink-0 transition-colors"
          >
            {templateReady ? 'Edit Certificate Template' : 'Upload Certificate Template'}
          </button>
        </div>

        {/* 3-Mode Segmented Control */}
        <div
          role="group"
          aria-label="Certificate Form Mode"
          className="grid grid-cols-1 sm:grid-cols-3 gap-2"
        >
          {(
            [
              {
                id: 'standard',
                title: 'Standard Registration',
                subtitle: 'Collects registrations & issues Entry Pass',
                icon: Users,
              },
              {
                id: 'registered_qr',
                title: 'Type 1: Registered QR',
                subtitle: 'Already registered scan QR -> Certificate only',
                icon: QrCode,
              },
              {
                id: 'walkin_form',
                title: 'Type 2: Walk-In Form',
                subtitle: 'Fill details -> Auto PDF/PNG & Email',
                icon: Award,
              },
            ] as Array<{
              id: CertificateFormMode;
              title: string;
              subtitle: string;
              icon: React.ComponentType<{ className?: string }>;
            }>
          ).map((item) => {
            const Icon = item.icon;
            const active = certFormMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`cert-mode-${item.id}-btn`}
                disabled={readOnly}
                onClick={() => handleSelectCertificateFormMode(item.id)}
                className={`min-h-[60px] rounded-xl border p-3 text-left transition-colors disabled:opacity-45 ${
                  active
                    ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)]/65 text-slate-900'
                    : 'border-slate-200 bg-slate-50/60 hover:bg-slate-50 text-slate-700'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-bold">
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      active ? 'text-[var(--brand-primary)]' : 'text-slate-500'
                    }`}
                  />
                  <span className="truncate">{item.title}</span>
                </div>
                <p className="text-[11px] text-slate-600 mt-1 leading-snug">{item.subtitle}</p>
              </button>
            );
          })}
        </div>

        {/* Unboxed Pre-Flight Readiness Status Line */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-600">
            <span
              className={`font-semibold inline-flex items-center gap-1 ${
                templateReady ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {templateReady ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              )}
              {templateReady ? 'Template Ready' : 'Template Needed'}
            </span>
            <span className="text-slate-300">·</span>
            <span className="font-medium text-slate-700">
              {certFormMode === 'registered_qr'
                ? 'Type 1 (Registered QR · Zero Entry Pass)'
                : certFormMode === 'walkin_form'
                  ? 'Type 2 (Walk-In Form · Zero Entry Pass)'
                  : 'Standard Form (Entry Pass Active)'}
            </span>
            {mailConnected !== undefined && (
              <>
                <span className="text-slate-300">·</span>
                <span className={mailConnected ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                  {mailConnected ? 'Email Service Ready' : 'Email Pending Setup'}
                </span>
              </>
            )}
          </div>
          {readiness.issues.length > 0 && !templateReady && (
            <button
              type="button"
              data-testid="seminar-jump-to-cert-studio-btn"
              onClick={onOpenCertificateStudio}
              className="text-xs font-semibold text-[var(--brand-primary)] hover:underline whitespace-nowrap"
            >
              Upload Template Now →
            </button>
          )}
        </div>
      </div>

      {/* Template Missing Warning Banner for Certificate Portal Modes */}
      {isCertificatePortal && !templateReady && (
        <div
          data-testid="seminar-template-missing-alert"
          className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
        >
          <div className="flex items-start gap-2 text-xs text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              <strong>Upload your Certificate Template first:</strong> Participants need an uploaded design before PDF, PNG, ZIP, and email delivery can run. Entry Passes remain suppressed on Certificate Forms.
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenCertificateStudio}
            className="min-h-[38px] px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold whitespace-nowrap self-start sm:self-center shrink-0"
          >
            Open Certificate Studio
          </button>
        </div>
      )}

      {/* TYPE 1: Registered Student QR Configuration */}
      {certFormMode === 'registered_qr' && (
        <div
          data-testid="type1-registered-qr-config"
          className="space-y-3.5 pt-3 border-t border-slate-100"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="cert-eligibility-select"
                className="block text-[11px] font-bold uppercase tracking-wider text-slate-600"
              >
                Who Can Download Certificate (Eligibility Gate)
              </label>
              <select
                id="cert-eligibility-select"
                data-testid="cert-eligibility-select"
                disabled={readOnly}
                value={eligibilityMode}
                onChange={(e) => {
                  const next = e.target.value as CertificateEligibilityMode;
                  patchCertConfig({ eligibilityMode: next });
                  const match = ELIGIBILITY_OPTIONS.find((o) => o.id === next);
                  if (match) onToast(`Eligibility gate set to ${match.label}.`, 'info');
                }}
                className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 focus:bg-white px-3 text-xs font-semibold text-slate-800"
              >
                {ELIGIBILITY_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500">
                {ELIGIBILITY_OPTIONS.find((o) => o.id === eligibilityMode)?.hint}
              </p>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="cert-linked-source-select"
                className="block text-[11px] font-bold uppercase tracking-wider text-slate-600"
              >
                Registered Student List Source
              </label>
              <select
                id="cert-linked-source-select"
                data-testid="cert-linked-source-select"
                disabled={readOnly}
                value={certCfg.registeredSourceFormId || ''}
                onChange={(e) =>
                  patchCertConfig({
                    registeredSourceFormId: e.target.value || undefined,
                  })
                }
                className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 focus:bg-white px-3 text-xs font-semibold text-slate-800"
              >
                <option value="">
                  This Form&apos;s Own Records ({allRecords.filter((r) => r.formId === form.id).length})
                </option>
                {selectableSourceForms.map((f) => (
                  <option key={f.id} value={f.id}>
                    Linked: {f.title} ({allRecords.filter((r) => r.formId === f.id).length} records)
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500">
                Link an existing registration form or imported Excel sheet so registered students scan this Hall QR and claim without re-registering.
              </p>
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 cursor-pointer">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900">
                Personal QR Pass Instant Download
              </p>
              <p className="text-[11px] text-slate-500">
                When an already-registered student scans their Personal QR Pass, immediately open &amp; auto-download their Certificate PDF/PNG instead of only showing the Entry Pass.
              </p>
            </div>
            <input
              type="checkbox"
              data-testid="cert-personal-qr-auto-toggle"
              disabled={readOnly}
              checked={certCfg.autoDownloadOnPersonalQr !== false}
              onChange={(e) => patchCertConfig({ autoDownloadOnPersonalQr: e.target.checked })}
              className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
            />
          </label>
        </div>
      )}

      {/* Delivery Formats (Shown for Type 1 & Type 2) */}
      {isCertificatePortal && (
        <div className="space-y-3 pt-3 border-t border-slate-100">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Instant Claim Delivery Options
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 cursor-pointer">
              <span className="text-xs font-semibold text-slate-800">Auto-Download PDF</span>
              <input
                type="checkbox"
                disabled={readOnly}
                checked={certCfg.autoDownloadPdf !== false}
                onChange={(e) => patchCertConfig({ autoDownloadPdf: e.target.checked })}
                className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
              />
            </label>
            <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 cursor-pointer">
              <span className="text-xs font-semibold text-slate-800">Auto-Download PNG</span>
              <input
                type="checkbox"
                disabled={readOnly}
                checked={certCfg.autoDownloadPng !== false}
                onChange={(e) => patchCertConfig({ autoDownloadPng: e.target.checked })}
                className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
              />
            </label>
            <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 cursor-pointer">
              <span className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1">
                <FileArchive className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                Mobile ZIP Option
              </span>
              <input
                type="checkbox"
                disabled={readOnly}
                checked={certCfg.enableZipDownload !== false}
                onChange={(e) => patchCertConfig({ enableZipDownload: e.target.checked })}
                className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
              />
            </label>
            <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 cursor-pointer">
              <span className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1">
                <Mail className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                Auto-Email Copy
              </span>
              <input
                type="checkbox"
                disabled={readOnly}
                checked={certCfg.autoSendOnSubmit !== false}
                onChange={(e) => patchCertConfig({ autoSendOnSubmit: e.target.checked })}
                className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
              />
            </label>
          </div>
        </div>
      )}

      {/* Event-Driven Automation Triggers (Available on ALL modes once certificate is configured) */}
      <div className="space-y-2.5 pt-3 border-t border-slate-100">
        <div className="flex items-center gap-1.5">
          <Zap className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
            Hands-Free Email Automation &amp; Reliability Queue
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 cursor-pointer">
            <div className="min-w-0">
              <span className="block text-xs font-semibold text-slate-800">
                Auto-Email on Present
              </span>
              <span className="block text-[10.5px] text-slate-500">
                Sends certificate on QR check-in
              </span>
            </div>
            <input
              type="checkbox"
              data-testid="cert-auto-email-present-toggle"
              disabled={readOnly}
              checked={Boolean(certCfg.autoEmailOnPresent)}
              onChange={(e) => {
                patchCertConfig({
                  autoEmailOnPresent: e.target.checked,
                  enabled: e.target.checked ? true : certCfg.enabled,
                });
                onToast(
                  e.target.checked
                    ? 'Auto-Email on Present enabled — marking any student Present dispatches their certificate.'
                    : 'Auto-Email on Present disabled.',
                  'info'
                );
              }}
              className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
            />
          </label>

          <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 cursor-pointer">
            <div className="min-w-0">
              <span className="block text-xs font-semibold text-slate-800">
                Auto-Email on Verified
              </span>
              <span className="block text-[10.5px] text-slate-500">
                Sends certificate when verified
              </span>
            </div>
            <input
              type="checkbox"
              data-testid="cert-auto-email-verified-toggle"
              disabled={readOnly}
              checked={Boolean(certCfg.autoEmailOnVerified)}
              onChange={(e) => {
                patchCertConfig({
                  autoEmailOnVerified: e.target.checked,
                  enabled: e.target.checked ? true : certCfg.enabled,
                });
                onToast(
                  e.target.checked
                    ? 'Auto-Email on Verified enabled — verifying any record dispatches their certificate.'
                    : 'Auto-Email on Verified disabled.',
                  'info'
                );
              }}
              className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
            />
          </label>

          <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 cursor-pointer">
            <div className="min-w-0">
              <span className="block text-xs font-semibold text-slate-800">
                Auto-Retry Failed Emails
              </span>
              <span className="block text-[10.5px] text-slate-500">
                Queues &amp; retries automatically
              </span>
            </div>
            <input
              type="checkbox"
              data-testid="cert-auto-retry-toggle"
              disabled={readOnly}
              checked={certCfg.autoRetryFailedEmails !== false}
              onChange={(e) => patchCertConfig({ autoRetryFailedEmails: e.target.checked })}
              className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
            />
          </label>
        </div>
      </div>

      {/* TYPE 2: Walk-In Verification Gate (Open | Event PIN | Roster) */}
      {certFormMode === 'walkin_form' && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/40 p-3.5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-[var(--brand-primary)] shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-bold text-slate-900">
                  Walk-In Anti-Abuse Verification Gate
                </p>
                <p className="text-[11px] text-slate-500">
                  Control who can submit this walk-in form: Open with duplicate guard, stage Event PIN, or Roster Match.
                </p>
              </div>
            </div>

            <div
              role="group"
              aria-label="Participant verification mode"
              className="grid grid-cols-3 sm:inline-flex p-0.5 rounded-xl bg-slate-100 border border-slate-200/80 shrink-0"
            >
              {(
                [
                  { id: 'open', label: 'Open', icon: Users },
                  { id: 'pin', label: 'Event PIN', icon: KeyRound },
                  { id: 'roster', label: 'Roster', icon: UserCheck },
                ] as Array<{
                  id: SeminarClaimVerificationMode;
                  label: string;
                  icon: React.ComponentType<{ className?: string }>;
                }>
              ).map((modeItem) => {
                const Icon = modeItem.icon;
                const active = verificationMode === modeItem.id;
                return (
                  <button
                    key={modeItem.id}
                    type="button"
                    data-testid={`claim-mode-${modeItem.id}-btn`}
                    disabled={readOnly}
                    onClick={() => handleSelectVerificationMode(modeItem.id)}
                    className={`min-h-[36px] px-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors disabled:opacity-40 ${
                      active
                        ? 'bg-[var(--brand-primary)] text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    {modeItem.label}
                  </button>
                );
              })}
            </div>
          </div>

          {verificationMode === 'open' && (
            <p className="text-[11.5px] text-slate-600 pt-2 border-t border-slate-200/70">
              Anyone scanning the QR code during the active time window can submit once. Duplicate protection blocks repeat claims by Email, Roll No, or device.
            </p>
          )}

          {verificationMode === 'pin' && (
            <div className="space-y-2.5 pt-2.5 border-t border-slate-200/70">
              <p className="text-[11.5px] text-slate-600">
                Display this short PIN on the projector or announce it on stage. Anyone without the PIN cannot claim a certificate.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="seminar-hall-pin-input" className="sr-only">
                  Seminar Hall PIN
                </label>
                <input
                  id="seminar-hall-pin-input"
                  data-testid="seminar-hall-pin-input"
                  type="text"
                  maxLength={12}
                  disabled={readOnly}
                  value={certCfg.accessPin || ''}
                  onChange={(e) =>
                    patchCertConfig({
                      claimVerificationMode: 'pin',
                      requireAccessPin: true,
                      accessPin: normalizeSeminarPin(e.target.value),
                    })
                  }
                  placeholder="e.g., 4829"
                  className="w-40 min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm font-mono-tabular font-bold tracking-[0.2em] text-slate-900 uppercase"
                />
                <button
                  type="button"
                  data-testid="generate-seminar-pin-btn"
                  disabled={readOnly}
                  onClick={() => {
                    const nextPin = generateSeminarPin(4);
                    patchCertConfig({
                      claimVerificationMode: 'pin',
                      requireAccessPin: true,
                      accessPin: nextPin,
                    });
                    onToast(`Generated Seminar Hall PIN: ${nextPin}`, 'info');
                  }}
                  className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Generate New PIN
                </button>
              </div>
            </div>
          )}

          {verificationMode === 'roster' && (
            <div
              data-testid="seminar-roster-config"
              className="space-y-3 pt-2.5 border-t border-slate-200/70"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11.5px] text-slate-600">
                  Only attendees whose Email or Roll No matches this hashed roster can generate a certificate.
                </p>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    data-testid="seminar-roster-count"
                    className={`text-xs font-mono-tabular font-bold ${
                      rosterCount > 0 ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {rosterCount} authorized {rosterCount === 1 ? 'entry' : 'entries'}
                  </span>
                  {rosterCount > 0 && !readOnly && (
                    <button
                      type="button"
                      data-testid="seminar-roster-clear-btn"
                      onClick={handleClearRoster}
                      className="min-h-[30px] px-2.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-[11px] font-semibold text-rose-700 inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Trash2 className="w-3 h-3" />
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {selectableSourceForms.length > 0 && (
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <select
                    aria-label="Source registration form for roster"
                    data-testid="seminar-roster-source-select"
                    disabled={readOnly}
                    value={selectedRosterSourceFormId}
                    onChange={(e) => patchCertConfig({ rosterSourceFormId: e.target.value })}
                    className="flex-1 min-h-[38px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800"
                  >
                    {selectableSourceForms.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.title} ({allRecords.filter((r) => r.formId === f.id).length} records)
                      </option>
                    ))}
                  </select>
                  <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={Boolean(certCfg.rosterCheckedInOnly)}
                      onChange={(e) =>
                        patchCertConfig({ rosterCheckedInOnly: e.target.checked })
                      }
                      className="w-3.5 h-3.5 accent-[var(--brand-primary)]"
                    />
                    <span>Checked-in only</span>
                  </label>
                  <button
                    type="button"
                    data-testid="seminar-roster-sync-btn"
                    disabled={readOnly}
                    onClick={handleSyncRosterFromForm}
                    className="min-h-[38px] px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-40"
                  >
                    Sync Roster
                  </button>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2">
                <label htmlFor="seminar-roster-paste" className="sr-only">
                  Paste Emails or Roll Numbers
                </label>
                <textarea
                  id="seminar-roster-paste"
                  data-testid="seminar-roster-paste-input"
                  rows={2}
                  disabled={readOnly}
                  value={rosterPasteDraft}
                  onChange={(e) => setRosterPasteDraft(e.target.value)}
                  placeholder="22MDCS-001, 22MDCS-002, student@uetmardan.edu.pk"
                  className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 resize-none"
                />
                <button
                  type="button"
                  data-testid="seminar-roster-add-btn"
                  disabled={readOnly || !rosterPasteDraft.trim()}
                  onClick={handleAddPastedRoster}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-45 text-white text-xs font-semibold whitespace-nowrap self-stretch sm:self-end shrink-0"
                >
                  Add to Roster
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Timed Window Presets & Stage Launch Controls (for both Type 1 & Type 2) */}
      {isCertificatePortal && (
        <div className="pt-3 border-t border-slate-100 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
              <p className="text-xs font-bold text-slate-900">Quick Timed Claim Window</p>
            </div>
            <span
              className={`text-xs font-mono-tabular font-semibold ${
                form.status === 'Closed' || countdown.expired
                  ? 'text-rose-600'
                  : countdown.urgent
                    ? 'text-amber-600'
                    : 'text-emerald-700'
              }`}
            >
              {form.status === 'Closed'
                ? 'Manually Closed'
                : countdown.hasDeadline
                  ? countdown.expired
                    ? 'Window Expired'
                    : `Closes in ${countdown.formatted}`
                  : 'Always Open'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {SEMINAR_QUICK_WINDOW_PRESETS.map((preset) => (
              <button
                key={preset.minutes}
                type="button"
                data-testid={`seminar-window-${preset.minutes}m-btn`}
                disabled={readOnly}
                onClick={() => handleApplyQuickWindow(preset.minutes, preset.label)}
                className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-[var(--brand-soft-bg)] hover:border-[var(--brand-border)] text-xs font-semibold text-slate-800 whitespace-nowrap transition-colors disabled:opacity-40"
              >
                Open {preset.label}
              </button>
            ))}
            {form.closeAt && !readOnly && (
              <button
                type="button"
                onClick={() => {
                  onUpdateForm({ ...form, closeAt: undefined });
                  onToast('Cleared auto-close timer — form stays open until manually closed.', 'info');
                }}
                className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-500 whitespace-nowrap"
              >
                Clear Timer
              </button>
            )}
          </div>

          <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              data-testid="seminar-panel-projector-btn"
              onClick={onOpenProjectorQr}
              className="min-h-[40px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Maximize2 className="w-3.5 h-3.5 shrink-0" />
              Launch Hall Projector QR Mode
            </button>

            {!readOnly && form.status !== 'Closed' && (
              <button
                type="button"
                data-testid="seminar-panel-close-now-btn"
                onClick={onRequestCloseForm}
                className="min-h-[40px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Lock className="w-3.5 h-3.5 shrink-0" />
                Close Claims Now
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
