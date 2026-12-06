import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Clock,
  KeyRound,
  Lock,
  Maximize2,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import type {
  CertificateConfig,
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
  resolveClaimVerificationMode,
  SEMINAR_QUICK_WINDOW_PRESETS,
} from '../utils/seminarCertificateClaim';

interface SeminarClaimConfigPanelProps {
  form: DeptForm;
  settings: DeptSettings;
  allForms?: DeptForm[];
  allRecords?: FormRecord[];
  readOnly?: boolean;
  onUpdateForm: (updated: DeptForm) => void;
  onOpenCertificateStudio: () => void;
  onOpenProjectorQr: () => void;
  onRequestCloseForm: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const SeminarClaimConfigPanel: React.FC<SeminarClaimConfigPanelProps> = ({
  form,
  settings,
  allForms = [],
  allRecords = [],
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
  const instantEnabled = Boolean(certCfg.instantClaimMode);
  const templateReady = hasUploadedCertificateTemplate(certCfg, form.id);
  const countdown = formatClaimCountdown(form.closeAt, nowMs);
  const verificationMode = resolveClaimVerificationMode(form);
  const rosterHashes = Array.isArray(certCfg.rosterAllowedHashes)
    ? certCfg.rosterAllowedHashes
    : [];
  const rosterCount = certCfg.rosterAllowedCount ?? rosterHashes.length;
  const selectableSourceForms = allForms.filter((f) => f.id !== form.id);
  const selectedSourceFormId =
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

  const handleToggleInstantClaim = (enabled: boolean) => {
    const nextPin = normalizeSeminarPin(certCfg.accessPin) || generateSeminarPin(4);
    patchCertConfig(
      {
        instantClaimMode: enabled,
        claimVerificationMode: enabled ? verificationMode : certCfg.claimVerificationMode,
        enabled: enabled ? true : certCfg.enabled,
        autoSendOnSubmit: enabled ? true : certCfg.autoSendOnSubmit,
        autoDownloadPdf: enabled ? certCfg.autoDownloadPdf !== false : certCfg.autoDownloadPdf,
        autoDownloadPng: enabled ? certCfg.autoDownloadPng !== false : certCfg.autoDownloadPng,
        emailAttachmentFormat: enabled
          ? certCfg.emailAttachmentFormat || 'pdf'
          : certCfg.emailAttachmentFormat,
        showCountdownOnPublicForm: enabled
          ? certCfg.showCountdownOnPublicForm !== false
          : certCfg.showCountdownOnPublicForm,
        accessPin: nextPin,
      },
      enabled ? { preventDuplicates: true } : undefined
    );
    onToast(
      enabled
        ? 'Instant QR Seminar Certificate Claim Mode enabled.'
        : 'Instant Certificate Claim Mode turned off.',
      'info'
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
    const sourceForm = selectableSourceForms.find((f) => f.id === selectedSourceFormId);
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
      className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/45 p-4 space-y-4"
    >
      {/* Header & Main Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[var(--brand-primary)] text-white flex items-center justify-center shrink-0">
            <Award className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900">
              Instant QR Seminar Certificate Claim
            </h3>
            <p className="text-[11.5px] text-slate-600 mt-0.5 leading-relaxed">
              Participants scan the QR code, submit their details, and automatically download their seminar certificate in PDF &amp; PNG while receiving a personalized PDF + verification link by email.
            </p>
          </div>
        </div>

        <label className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 cursor-pointer shrink-0 self-start sm:self-center">
          <input
            type="checkbox"
            data-testid="seminar-instant-claim-toggle"
            disabled={readOnly}
            checked={instantEnabled}
            onChange={(e) => handleToggleInstantClaim(e.target.checked)}
            className="w-4 h-4 accent-[var(--brand-primary)]"
          />
          <span className="text-xs font-semibold text-slate-800 whitespace-nowrap">
            {instantEnabled ? 'Instant Claim ON' : 'Enable Instant Claim'}
          </span>
        </label>
      </div>

      {instantEnabled && (
        <div className="space-y-4 pt-3 border-t border-[var(--brand-border)]/70">
          {/* Certificate Template Readiness Guard */}
          {templateReady ? (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-900">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  Seminar certificate template is ready — instant PDF &amp; PNG download plus PDF email with verification link are armed.
                </span>
              </div>
              <button
                type="button"
                onClick={onOpenCertificateStudio}
                className="min-h-[34px] px-3 rounded-lg bg-white border border-emerald-200 hover:bg-emerald-50 text-xs font-semibold text-emerald-800 whitespace-nowrap self-start sm:self-center"
              >
                Edit Template
              </button>
            </div>
          ) : (
            <div
              data-testid="seminar-template-missing-alert"
              className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
            >
              <div className="flex items-start gap-2 text-xs text-amber-950">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  <strong>Upload Seminar Certificate Template first:</strong> Participants need an uploaded certificate design before automatic PDF, PNG &amp; email delivery can run.
                </span>
              </div>
              <button
                type="button"
                data-testid="seminar-jump-to-cert-studio-btn"
                onClick={onOpenCertificateStudio}
                className="min-h-[36px] px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold whitespace-nowrap self-start sm:self-center shrink-0"
              >
                Upload in Certificate Studio
              </button>
            </div>
          )}

          {/* Auto-Delivery Toggles */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 cursor-pointer">
              <span className="text-xs font-semibold text-slate-800">Auto-Download PDF</span>
              <input
                type="checkbox"
                disabled={readOnly}
                checked={certCfg.autoDownloadPdf !== false}
                onChange={(e) => patchCertConfig({ autoDownloadPdf: e.target.checked })}
                className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
              />
            </label>
            <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 cursor-pointer">
              <span className="text-xs font-semibold text-slate-800">Auto-Download PNG</span>
              <input
                type="checkbox"
                disabled={readOnly}
                checked={certCfg.autoDownloadPng !== false}
                onChange={(e) => patchCertConfig({ autoDownloadPng: e.target.checked })}
                className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
              />
            </label>
            <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 cursor-pointer">
              <span className="text-xs font-semibold text-slate-800">Auto-Email PDF + Link</span>
              <input
                type="checkbox"
                disabled={readOnly}
                checked={certCfg.autoSendOnSubmit !== false}
                onChange={(e) => patchCertConfig({ autoSendOnSubmit: e.target.checked })}
                className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
              />
            </label>
            <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 cursor-pointer">
              <span className="text-xs font-semibold text-slate-800">Show Live Timer</span>
              <input
                type="checkbox"
                disabled={readOnly}
                checked={certCfg.showCountdownOnPublicForm !== false}
                onChange={(e) => patchCertConfig({ showCountdownOnPublicForm: e.target.checked })}
                className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
              />
            </label>
          </div>

          {/* Per-Form Anti-Abuse Verification Mode: Open | Event PIN | Roster Match */}
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-[var(--brand-primary)] shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-bold text-slate-900">
                    Participant Verification Gate
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Choose how this seminar form prevents unauthorized claims: open inside timed window, require a live Event PIN, or match strictly against an authorized Roster.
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
                          ? 'bg-[var(--brand-primary)] text-white shadow-2xs'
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
              <p className="text-[11.5px] text-slate-600 pt-2 border-t border-slate-100">
                Anyone scanning the QR code during the active time window can claim once. Duplicate protection blocks repeat claims by Email, Roll No, or device.
              </p>
            )}

            {verificationMode === 'pin' && (
              <div className="space-y-2.5 pt-2.5 border-t border-slate-100">
                <p className="text-[11.5px] text-slate-600">
                  Display this short PIN on the seminar projector or announce it on stage. Anyone without the code cannot submit or download a certificate.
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
                    className="w-40 min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 focus:bg-white px-3 text-sm font-mono-tabular font-bold tracking-[0.2em] text-slate-900 uppercase"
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
                className="space-y-3 pt-2.5 border-t border-slate-100"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11.5px] text-slate-600">
                    Only attendees whose Email or Registration/Roll No matches this roster can generate a certificate. Identifiers are stored as privacy-safe hashes.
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

                {/* Sync from an existing registration / attendance form */}
                {selectableSourceForms.length > 0 && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/75 p-3 space-y-2.5">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Sync from Existing Registration / Attendance Form
                    </p>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <select
                        aria-label="Source registration form for roster"
                        data-testid="seminar-roster-source-select"
                        disabled={readOnly}
                        value={selectedSourceFormId}
                        onChange={(e) =>
                          patchCertConfig({ rosterSourceFormId: e.target.value })
                        }
                        className="flex-1 min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800"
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
                        className="min-h-[38px] px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-40"
                      >
                        Sync Roster
                      </button>
                    </div>
                  </div>
                )}

                {/* Paste emails or roll numbers directly */}
                <div className="space-y-2">
                  <label
                    htmlFor="seminar-roster-paste"
                    className="block text-[11px] font-bold uppercase tracking-wider text-slate-500"
                  >
                    Add Emails or Roll Numbers Manually (one per line or comma-separated)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <textarea
                      id="seminar-roster-paste"
                      data-testid="seminar-roster-paste-input"
                      rows={2}
                      disabled={readOnly}
                      value={rosterPasteDraft}
                      onChange={(e) => setRosterPasteDraft(e.target.value)}
                      placeholder="22MDCS-001, 22MDCS-002, student@uetmardan.edu.pk"
                      className="flex-1 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white px-3 py-2 text-xs text-slate-900 resize-none"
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
              </div>
            )}
          </div>

          {/* Rapid Claim Window Presets & Stage Launch Controls */}
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                <p className="text-xs font-bold text-slate-900">
                  Quick Timed Claim Window
                </p>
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
                    : 'No Auto-Close Timer'}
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

            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                data-testid="seminar-panel-projector-btn"
                onClick={onOpenProjectorQr}
                className="min-h-[40px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                Launch Fullscreen Projector QR Mode
              </button>

              {!readOnly && form.status !== 'Closed' && (
                <button
                  type="button"
                  data-testid="seminar-panel-close-now-btn"
                  onClick={onRequestCloseForm}
                  className="min-h-[40px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  Close Responses Now
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
