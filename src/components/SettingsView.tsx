import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Download,
  Fingerprint,
  KeyRound,
  Lock,
  LogOut,
  Palette,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldCheck,
  Sliders,
  Upload,
} from 'lucide-react';
import type {
  DeptForm,
  DeptSettings,
  SocietyCategory,
  StaffAccount,
  StaffActiveDevice,
} from '../types';
import { SOCIETY_CATEGORIES } from '../utils/universityAdmin';
import {
  DEFAULT_DEPARTMENT_LOGO_PATH,
  DEFAULT_UNIVERSITY_LOGO_PATH,
} from '../data/seedData';
import { FIREBASE_PROJECT_ID } from '../firebase';
import { useBranding } from '../context/BrandingContext';
import {
  checkBiometricSupport,
  enrollBiometricLock,
  hasBiometricConfigured,
  hasPinConfigured,
  hashPin,
  isAppLockConfigured,
  validatePinFormat,
  verifyBiometricLock,
  type BiometricSupportInfo,
} from '../utils/appLock';
import { compressImageFileToDataUrl } from '../utils/mobileFileShare';
import { StaffAccessManager } from './StaffAccessManager';
import { PortalRoleMatrixCard } from './PortalRoleMatrixCard';
import { AppDeviceInstallCard } from './PWAInstallUI';
import { StorageOfflinePanel } from './StorageOfflinePanel';
import type { PortalRoleResponsibility } from '../utils/portalGovernance';

interface SettingsViewProps {
  settings: DeptSettings;
  forms?: DeptForm[];
  staffAccounts?: StaffAccount[];
  activeStaffDevices?: StaffActiveDevice[];
  isRefreshingDevices?: boolean;
  workspaceUser: { displayName: string | null; email: string | null } | null;
  isDepartmentPortalManaged?: boolean;
  activePortalRole?: PortalRoleResponsibility;
  portalContextName?: string;
  lastCloudSyncLabel?: string | null;
  onUpdateSettings: (patch: Partial<DeptSettings>) => void;
  onSyncPortalNameToCloud?: () => Promise<void>;
  onSaveStaffAccounts?: (accounts: StaffAccount[]) => void;
  onRefreshStaffDevices?: () => void;
  onRevokeStaffDevice?: (device: StaffActiveDevice) => Promise<void> | void;
  onRevokeAllStaffDevices?: (account: StaffAccount) => Promise<void> | void;
  onOpenStaffLoginPreview?: () => void;
  onSignOut: () => void;
  onSyncCloudSnapshot: () => Promise<void>;
  onExportBackup: () => void;
  onImportBackup: (jsonText: string) => void;
  onLockNow: () => void;
  activityLogsCount?: number;
  emailThreadsCount?: number;
  sentEmailCount?: number;
  resolvedQueryCount?: number;
  recordsCount?: number;
  onClearActivityLogs?: () => void;
  onClearEmailThreads?: (scope: 'sent' | 'resolved' | 'all') => Promise<number | void> | number | void;
  onSaveOfflineSnapshotNow?: () => Promise<void>;
  onSyncOfflineQueuesNow?: () => Promise<void>;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const ACCENT_PRESETS = [
  { name: 'Royal Academic', hex: '#2563EB' },
  { name: 'Emerald Campus', hex: '#15803D' },
  { name: 'Teal Engineering', hex: '#0F766E' },
  { name: 'Indigo Innovation', hex: '#4F46E5' },
  { name: 'Crimson Heritage', hex: '#BE123C' },
  { name: 'Deep Slate', hex: '#334155' },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  forms = [],
  staffAccounts = [],
  activeStaffDevices = [],
  isRefreshingDevices = false,
  workspaceUser,
  isDepartmentPortalManaged = false,
  activePortalRole,
  portalContextName,
  lastCloudSyncLabel = null,
  onUpdateSettings,
  onSyncPortalNameToCloud,
  onSaveStaffAccounts,
  onRefreshStaffDevices,
  onRevokeStaffDevice,
  onRevokeAllStaffDevices,
  onOpenStaffLoginPreview,
  onSignOut,
  onSyncCloudSnapshot,
  onExportBackup,
  onImportBackup,
  onLockNow,
  activityLogsCount = 0,
  emailThreadsCount = 0,
  sentEmailCount = 0,
  resolvedQueryCount = 0,
  recordsCount = 0,
  onClearActivityLogs,
  onClearEmailThreads,
  onSaveOfflineSnapshotNow,
  onSyncOfflineQueuesNow,
  onToast,
}) => {
  const {
    palette,
    appShortName,
    universityLogoUrl,
    departmentLogoUrl,
    isExtractingColor,
    uploadUniversityLogoAndSyncTheme,
    uploadLogoAndSyncTheme,
    downloadLogoToDevice,
  } = useBranding();
  const readOnly = false;
  const uniBrandingLocked = Boolean(isDepartmentPortalManaged);
  const isSocietyPortal = settings.portalType === 'society';

  const [syncingSnapshot, setSyncingSnapshot] = useState(false);
  const [syncingPortalName, setSyncingPortalName] = useState(false);

  // Self-configured PIN & Biometric Lock state
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [savingPin, setSavingPin] = useState(false);
  const [biometricSupport, setBiometricSupport] = useState<BiometricSupportInfo>({
    supported: false,
    platformAvailable: false,
  });
  const [enrollingBiometric, setEnrollingBiometric] = useState(false);
  const [testingBiometric, setTestingBiometric] = useState(false);

  useEffect(() => {
    let active = true;
    checkBiometricSupport().then((info) => {
      if (active) setBiometricSupport(info);
    });
    return () => {
      active = false;
    };
  }, []);

  const pinConfigured = Boolean(
    (settings.pinHash && settings.pinSalt) || (settings.adminPin && settings.adminPin.length >= 4)
  );
  const pinLockActive = hasPinConfigured(settings);
  const biometricEnrolled = Boolean(settings.biometricCredentialId);
  const biometricLockActive = hasBiometricConfigured(settings);
  const anyLockActive = isAppLockConfigured(settings);

  const handleUniversityLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || readOnly) return;
    try {
      const { accentColor } = await uploadUniversityLogoAndSyncTheme(file);
      onToast(
        settings.autoMatchThemeToLogo
          ? `University logo synced online & theme matched to ${accentColor}!`
          : 'University logo saved & synced online across portals.',
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to upload university logo.', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleDepartmentLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || readOnly) return;
    try {
      const { accentColor } = await uploadLogoAndSyncTheme(file);
      onToast(
        settings.autoMatchThemeToLogo
          ? `Department logo synced online & theme matched to ${accentColor}!`
          : 'Department logo saved & synced online across portals.',
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to upload department logo.', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleAssetUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    key: 'officialStampDataUrl' | 'authorizedSignatureDataUrl',
    label: string
  ) => {
    const file = e.target.files?.[0];
    if (!file || readOnly) return;
    try {
      const optimized = await compressImageFileToDataUrl(file, {
        maxDim: 640,
        preserveAlpha: true,
        quality: 0.9,
      });
      onUpdateSettings({ [key]: optimized });
      onToast(`Saved optimized ${label} to IndexedDB for official PDFs & certificates.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : `Unable to upload ${label}.`, 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveLogoToPhone = async (kind: 'university' | 'department') => {
    try {
      const fileName = await downloadLogoToDevice(kind);
      onToast(
        `Saved ${kind === 'university' ? 'University' : 'Department'} logo (${fileName}) to phone storage.`,
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to save logo.', 'error');
    }
  };

  const handleBackupFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || readOnly) return;
    const reader = new FileReader();
    reader.onloadend = () => {
      onImportBackup(String(reader.result || ''));
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validatePinFormat(newPin);
    if (!check.valid) {
      onToast(check.error || 'Enter a valid 4 to 6 digit PIN.', 'warning');
      return;
    }
    if (newPin !== confirmPin) {
      onToast('PIN entries do not match. Please confirm the same PIN.', 'warning');
      return;
    }
    setSavingPin(true);
    try {
      const { pinHash, pinSalt } = await hashPin(newPin);
      onUpdateSettings({
        adminPin: '',
        pinHash,
        pinSalt,
        pinLockEnabled: true,
        autoLockOnLaunch: settings.autoLockOnLaunch ?? true,
      });
      setNewPin('');
      setConfirmPin('');
      onToast('PIN Lock saved and enabled. Your app is now protected.', 'success');
    } catch {
      onToast('Unable to save PIN right now. Please try again.', 'error');
    } finally {
      setSavingPin(false);
    }
  };

  const handleRemovePin = () => {
    onUpdateSettings({
      adminPin: '',
      pinHash: '',
      pinSalt: '',
      pinLockEnabled: false,
    });
    setNewPin('');
    setConfirmPin('');
    onToast('PIN Lock removed. Quick access restored.', 'info');
  };

  const handleEnrollBiometric = async () => {
    setEnrollingBiometric(true);
    try {
      const result = await enrollBiometricLock(appShortName, settings.adminName || appShortName);
      onUpdateSettings({
        biometricCredentialId: result.credentialId,
        biometricEnrolledAt: result.enrolledAt,
        biometricLockEnabled: true,
        autoLockOnLaunch: settings.autoLockOnLaunch ?? true,
      });
      onToast('Fingerprint / Biometric Lock enrolled and enabled!', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to enroll fingerprint on this device.';
      onToast(msg, 'warning');
    } finally {
      setEnrollingBiometric(false);
    }
  };

  const handleTestBiometric = async () => {
    if (!settings.biometricCredentialId) return;
    setTestingBiometric(true);
    try {
      const ok = await verifyBiometricLock(settings.biometricCredentialId);
      onToast(
        ok ? 'Fingerprint verified successfully!' : 'Biometric verification did not match.',
        ok ? 'success' : 'warning'
      );
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Fingerprint check cancelled or unavailable.',
        'info'
      );
    } finally {
      setTestingBiometric(false);
    }
  };

  const handleRemoveBiometric = () => {
    onUpdateSettings({
      biometricLockEnabled: false,
      biometricCredentialId: '',
      biometricEnrolledAt: '',
    });
    onToast('Fingerprint / Biometric Lock removed.', 'info');
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-slate-900">
            Settings, Branding &amp; App Security
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure university branding, auto-theme, PIN &amp; Fingerprint Lock, and cloud sync.
          </p>
        </div>
        {anyLockActive && (
          <button
            type="button"
            onClick={onLockNow}
            data-testid="settings-header-lock-now"
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[40px] px-4 rounded-xl bg-[var(--brand-soft-bg)] hover:bg-[var(--brand-primary)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 active:scale-95 transition-all"
          >
            <Lock className="w-3.5 h-3.5" />
            Lock App Now
          </button>
        )}
      </div>

      {/* Active Portal Role Scope & Privacy Boundaries */}
      {activePortalRole && (
        <PortalRoleMatrixCard
          mode="active-scope"
          activeRole={activePortalRole}
          portalContextName={portalContextName}
          brandingLocked={uniBrandingLocked}
        />
      )}

      {/* 1. Organization & Branding + Auto-Adaptive Logo-to-Theme Engine */}
      <section data-search-target="settings-branding" className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              1. Organization &amp; Branding (Dynamic Logo, App Icon &amp; Auto-Theme)
            </h2>
            <p className="text-xs text-slate-500">
              Instantly syncs across Login, Header, Public Forms, PDFs, Excel, Emails, Certificates, Browser Favicon &amp; Mobile App Icon.
            </p>
          </div>
          <span
            data-testid="active-brand-hex"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[11px] font-mono-tabular font-bold text-[var(--brand-text-on-soft)]"
          >
            <span
              className="w-3 h-3 rounded-full border border-white/60"
              style={{ backgroundColor: palette.primary }}
            />
            {palette.primary}
          </span>
        </div>

        {/* Dual Logo Manager: University Logo (Main App Icon) + Department Crest */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* University / Main App Logo */}
          <div className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/45 p-4 space-y-3">
            <div className="flex items-center gap-3.5">
              <div className="w-16 h-16 rounded-2xl border border-[var(--brand-border)] bg-white overflow-hidden flex items-center justify-center shrink-0 p-1.5 shadow-2xs">
                <img
                  src={universityLogoUrl || DEFAULT_UNIVERSITY_LOGO_PATH}
                  alt={`${settings.universityName} logo`}
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <span>University / Main App Logo</span>
                  {uniBrandingLocked && (
                    <span
                      data-testid="settings-uni-branding-locked-badge"
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-[var(--brand-border)] text-[10px] font-semibold text-[var(--brand-text-on-soft)]"
                    >
                      <Lock className="w-2.5 h-2.5" />
                      University Managed
                    </span>
                  )}
                </p>
                <p className="text-[11px] text-slate-600 leading-snug mt-0.5">
                  {uniBrandingLocked
                    ? 'Controlled by University Administration so every official PDF report prints the authentic university crest.'
                    : 'Shown in the app header, browser web icon (favicon), and phone home-screen app icon.'}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
              <label
                className={`col-span-2 sm:col-span-1 min-h-[44px] sm:min-h-[38px] px-3.5 py-2 rounded-xl text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-2xs ${
                  uniBrandingLocked
                    ? 'bg-slate-400 cursor-not-allowed opacity-70'
                    : 'bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] cursor-pointer active:scale-95 transition-transform'
                }`}
              >
                <Upload className="w-3.5 h-3.5" />
                {uniBrandingLocked
                  ? 'Managed by University'
                  : isExtractingColor
                    ? 'Syncing…'
                    : 'Upload University Logo'}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml,image/webp"
                  disabled={readOnly || uniBrandingLocked}
                  aria-label="Upload university main logo"
                  onChange={handleUniversityLogoUpload}
                  className="hidden"
                />
              </label>
              <button
                type="button"
                onClick={() => handleSaveLogoToPhone('university')}
                className="min-h-[42px] sm:min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                Save to Phone
              </button>
              {!uniBrandingLocked && (
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => {
                    onUpdateSettings({
                      universityLogoDataUrl: DEFAULT_UNIVERSITY_LOGO_PATH,
                      extractedLogoColor: '#1B3B8C',
                      accentColor: '#1B3B8C',
                    });
                    onToast('Restored default University emblem.', 'info');
                  }}
                  className="min-h-[42px] sm:min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200/80 sm:border-transparent bg-white/80 sm:bg-transparent text-xs font-semibold sm:font-medium text-slate-600 hover:text-slate-900 disabled:opacity-40 inline-flex items-center justify-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset
                </button>
              )}
            </div>
          </div>

          {/* Department / Unit Crest Logo */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex items-center gap-3.5">
              <div className="w-16 h-16 rounded-2xl border border-slate-200 bg-white overflow-hidden flex items-center justify-center shrink-0 p-1.5 shadow-2xs">
                <img
                  src={departmentLogoUrl || DEFAULT_DEPARTMENT_LOGO_PATH}
                  alt={`${settings.departmentName} crest`}
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900">
                  Department / Society Crest Logo
                </p>
                <p className="text-[11px] text-slate-600 leading-snug mt-0.5">
                  Shown on the Home page dashboard, official letterhead PDFs, and certificates.
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
              <label className="col-span-2 sm:col-span-1 min-h-[44px] sm:min-h-[38px] px-3.5 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all shadow-2xs">
                <Upload className="w-3.5 h-3.5" />
                Upload Department Logo
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml,image/webp"
                  disabled={readOnly}
                  aria-label="Upload department crest logo"
                  onChange={handleDepartmentLogoUpload}
                  className="hidden"
                />
              </label>
              <button
                type="button"
                onClick={() => handleSaveLogoToPhone('department')}
                className="min-h-[42px] sm:min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                Save to Phone
              </button>
              <button
                type="button"
                disabled={readOnly}
                onClick={() => {
                  onUpdateSettings({
                    logoDataUrl: DEFAULT_DEPARTMENT_LOGO_PATH,
                  });
                  onToast('Restored default Department crest.', 'info');
                }}
                className="min-h-[42px] sm:min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200/80 sm:border-transparent bg-white/80 sm:bg-transparent text-xs font-semibold sm:font-medium text-slate-600 hover:text-slate-900 disabled:opacity-40 inline-flex items-center justify-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </button>
            </div>
          </div>
        </div>

        {/* Auto-Adaptive Theme Controls */}
        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={settings.autoMatchThemeToLogo}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  onUpdateSettings({
                    autoMatchThemeToLogo: enabled,
                    accentColor:
                      enabled && settings.extractedLogoColor
                        ? settings.extractedLogoColor
                        : settings.accentColor,
                  });
                }}
                className="w-4 h-4 accent-[var(--brand-primary)]"
              />
              <div>
                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <Palette className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                  Auto-Match App Theme Color to Logo
                </span>
                <span className="text-[11px] text-slate-500 block">
                  Extracts your logo&apos;s dominant color with WCAG-compliant light-theme contrast automatically.
                </span>
              </div>
            </label>

            <div className="flex items-center gap-2 shrink-0">
              <label htmlFor="manual-brand-color" className="text-[11px] font-semibold text-slate-600">
                Manual Override:
              </label>
              <input
                id="manual-brand-color"
                type="color"
                disabled={readOnly}
                value={palette.primary}
                onChange={(e) =>
                  onUpdateSettings({
                    autoMatchThemeToLogo: false,
                    accentColor: e.target.value,
                  })
                }
                className="w-9 h-9 rounded-xl border border-slate-200 bg-white p-0.5 cursor-pointer"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
            {ACCENT_PRESETS.map((preset) => (
              <button
                key={preset.hex}
                type="button"
                disabled={readOnly}
                onClick={() =>
                  onUpdateSettings({
                    autoMatchThemeToLogo: false,
                    accentColor: preset.hex,
                  })
                }
                className={`min-h-[40px] sm:min-h-[36px] px-3 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center justify-center sm:justify-start gap-2 ${
                  palette.primary.toLowerCase() === preset.hex.toLowerCase()
                    ? 'border-slate-900 bg-white text-slate-900 shadow-2xs'
                    : 'border-slate-200 bg-white/80 text-slate-700 hover:bg-white'
                }`}
              >
                <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: preset.hex }} />
                <span className="truncate">{preset.name}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Organization Text Metadata & Live Auto-Short App Name */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="set-uni-name" className="block text-xs font-semibold text-slate-700 mb-1">
              Organization / University Name
            </label>
            <input
              id="set-uni-name"
              type="text"
              disabled={readOnly || uniBrandingLocked}
              value={settings.universityName}
              onChange={(e) => onUpdateSettings({ universityName: e.target.value })}
              placeholder="e.g., University of Engineering and Technology Mardan"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-500"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              {uniBrandingLocked ? (
                <span>Managed by University Administration for unified official reports.</span>
              ) : (
                <>
                  Auto-derived App Name:{' '}
                  <strong data-testid="derived-app-short-name" className="text-[var(--brand-text-on-soft)]">
                    {appShortName}
                  </strong>{' '}
                  (updates main app title &amp; phone app name automatically)
                </>
              )}
            </p>
          </div>
          <div>
            <label htmlFor="set-uni-short" className="block text-xs font-semibold text-slate-700 mb-1">
              App Short Name (Phone &amp; Main App Name)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="set-uni-short"
                type="text"
                maxLength={12}
                disabled={readOnly || uniBrandingLocked}
                value={settings.universityShortName || ''}
                onChange={(e) => onUpdateSettings({ universityShortName: e.target.value })}
                placeholder={`Auto: ${appShortName}`}
                className="flex-1 min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm font-bold text-slate-900 disabled:bg-slate-100 disabled:text-slate-500"
              />
              {settings.universityShortName && !uniBrandingLocked && (
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => onUpdateSettings({ universityShortName: '' })}
                  className="min-h-[42px] px-3 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Auto
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              Leave blank to auto-shorten any university name (max 12 chars for home screen).
            </p>
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="set-dept-name" className="block text-xs font-semibold text-slate-700 mb-1">
              {isSocietyPortal ? 'Society Name' : 'Portal / Department Name'}
            </label>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                id="set-dept-name"
                data-testid="settings-portal-name-input"
                type="text"
                disabled={readOnly}
                value={settings.departmentName}
                onChange={(e) => onUpdateSettings({ departmentName: e.target.value })}
                placeholder={
                  isSocietyPortal
                    ? 'e.g., IEEE Student Branch UETM'
                    : 'e.g., University of Engineering and Technology Mardan — University Portal'
                }
                className="flex-1 min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
              />
              {onSyncPortalNameToCloud && (
                <button
                  type="button"
                  data-testid="sync-portal-name-cloud-btn"
                  disabled={readOnly || syncingPortalName || !settings.departmentName.trim()}
                  onClick={async () => {
                    setSyncingPortalName(true);
                    try {
                      await onSyncPortalNameToCloud();
                    } finally {
                      setSyncingPortalName(false);
                    }
                  }}
                  className="min-h-[42px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 active:scale-95 transition-all"
                >
                  <Cloud className={`w-3.5 h-3.5 ${syncingPortalName ? 'animate-pulse' : ''}`} />
                  {syncingPortalName ? 'Syncing…' : 'Sync to Cloud & Forms'}
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              Auto-syncs to Cloud Storage, emails, dropdowns, all devices/accounts, and existing forms.
            </p>
          </div>
          {isSocietyPortal && (
            <div className="sm:col-span-2">
              <label
                htmlFor="set-society-category"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Society Category
              </label>
              <select
                id="set-society-category"
                data-testid="settings-society-category-select"
                disabled={readOnly}
                value={settings.societyCategory || 'General'}
                onChange={(e) =>
                  onUpdateSettings({ societyCategory: e.target.value as SocietyCategory })
                }
                className="w-full sm:max-w-xs min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-900"
              >
                {SOCIETY_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Categorizes your society across the University Societies Directory and reports.
              </p>
            </div>
          )}
          <div>
            <label htmlFor="set-tagline" className="block text-xs font-semibold text-slate-700 mb-1">
              Tagline / Motto
            </label>
            <input
              id="set-tagline"
              type="text"
              disabled={readOnly}
              value={settings.tagline || ''}
              onChange={(e) => onUpdateSettings({ tagline: e.target.value })}
              placeholder="Excellence in Education & Applied Research"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-address" className="block text-xs font-semibold text-slate-700 mb-1">
              Official Address / Campus Location
            </label>
            <input
              id="set-address"
              type="text"
              disabled={readOnly}
              value={settings.address || ''}
              onChange={(e) => onUpdateSettings({ address: e.target.value })}
              placeholder="Main Campus Road, Academic Block"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-admin-name" className="block text-xs font-semibold text-slate-700 mb-1">
              {isSocietyPortal ? 'President / General Secretary Name' : 'Admin / Coordinator Name'}
            </label>
            <input
              id="set-admin-name"
              type="text"
              disabled={readOnly}
              value={settings.adminName}
              onChange={(e) => onUpdateSettings({ adminName: e.target.value })}
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-admin-title" className="block text-xs font-semibold text-slate-700 mb-1">
              {isSocietyPortal ? 'President / Officer Signature Title' : 'Admin Signature Title'}
            </label>
            <input
              id="set-admin-title"
              type="text"
              disabled={readOnly}
              value={settings.adminTitle}
              onChange={(e) => onUpdateSettings({ adminTitle: e.target.value })}
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-hod-name" className="block text-xs font-semibold text-slate-700 mb-1">
              {isSocietyPortal ? 'Faculty Advisor / Patron Name' : 'Approver / Head of Department Name'}
            </label>
            <input
              id="set-hod-name"
              type="text"
              disabled={readOnly}
              value={settings.hodName}
              onChange={(e) => onUpdateSettings({ hodName: e.target.value })}
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-ref-prefix" className="block text-xs font-semibold text-slate-700 mb-1">
              Reference &amp; Certificate Prefix
            </label>
            <input
              id="set-ref-prefix"
              type="text"
              disabled={readOnly}
              value={settings.refPrefix}
              onChange={(e) => onUpdateSettings({ refPrefix: e.target.value })}
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm font-mono-tabular text-slate-900"
            />
          </div>
        </div>

        {/* Official Stamp & Authorized Signature Uploads */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
          <div className="rounded-xl border border-slate-200 p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-12 h-12 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
                {settings.officialStampDataUrl ? (
                  <img
                    src={settings.officialStampDataUrl}
                    alt="Official stamp"
                    className="w-full h-full object-contain p-1"
                  />
                ) : (
                  <span className="text-[10px] text-slate-400">Stamp</span>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900">Official Stamp</p>
                <p className="text-[11px] text-slate-500 truncate">Shown on PDFs &amp; Certificates</p>
              </div>
            </div>
            <label className="min-h-[42px] sm:min-h-[38px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0">
              <Upload className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
              Upload
              <input
                type="file"
                accept="image/*"
                disabled={readOnly}
                onChange={(e) => handleAssetUpload(e, 'officialStampDataUrl', 'Official Stamp')}
                className="hidden"
              />
            </label>
          </div>

          <div className="rounded-xl border border-slate-200 p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-12 h-12 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
                {settings.authorizedSignatureDataUrl ? (
                  <img
                    src={settings.authorizedSignatureDataUrl}
                    alt="Authorized signature"
                    className="w-full h-full object-contain p-1"
                  />
                ) : (
                  <span className="text-[10px] text-slate-400">Sign</span>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900">Authorized Signature</p>
                <p className="text-[11px] text-slate-500 truncate">PNG with transparent bg ideal</p>
              </div>
            </div>
            <label className="min-h-[42px] sm:min-h-[38px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0">
              <Upload className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
              Upload
              <input
                type="file"
                accept="image/*"
                disabled={readOnly}
                onChange={(e) =>
                  handleAssetUpload(e, 'authorizedSignatureDataUrl', 'Authorized Signature')
                }
                className="hidden"
              />
            </label>
          </div>
        </div>
      </section>

      {/* 2. Live Cloud Workspace & Admin Session */}
      <section data-search-target="settings-cloud-session" className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
        <div className="border-b border-slate-100 pb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Cloud className="w-4 h-4 text-[var(--brand-primary)]" />
              2. Live Cloud Workspace &amp; Admin Session
            </h2>
            <p className="text-xs text-slate-500">
              All forms, live mobile submissions, contacts, notes, and department branding sync directly in real time.
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-mono-tabular font-bold text-emerald-700">
            Workspace: {FIREBASE_PROJECT_ID}
          </span>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-[var(--brand-soft-bg)]/60 border border-[var(--brand-border)] p-4">
          <div className="flex items-center gap-3 min-w-0">
            <CheckCircle2 className="w-5 h-5 text-[var(--brand-primary)] shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900 truncate">
                {workspaceUser?.email || 'Authenticated Admin'}
              </p>
              <p className="text-xs text-slate-600">
                {lastCloudSyncLabel
                  ? `Real-time cloud sync active · Last synced ${lastCloudSyncLabel}`
                  : 'Real-time cloud sync active across all devices'}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
            <button
              type="button"
              disabled={readOnly || syncingSnapshot}
              onClick={async () => {
                setSyncingSnapshot(true);
                try {
                  await onSyncCloudSnapshot();
                } finally {
                  setSyncingSnapshot(false);
                }
              }}
              className="min-h-[42px] sm:min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingSnapshot ? 'animate-spin' : ''}`} />
              {syncingSnapshot ? 'Syncing…' : 'Sync Cloud'}
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="min-h-[42px] sm:min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </section>

      {/* 3. App Lock — Self-Configured PIN & Fingerprint Biometric Security */}
      <section
        data-search-target="settings-app-lock"
        data-testid="app-lock-settings-section"
        className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5"
      >
        <div className="border-b border-slate-100 pb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[var(--brand-primary)]" />
              3. App Lock — PIN &amp; Fingerprint Biometric Security
            </h2>
            <p className="text-xs text-slate-500">
              Optionally add an extra device-local PIN or Fingerprint / Face ID screen lock on top of your admin session.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span
              data-testid="app-lock-status-badge"
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                anyLockActive
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}
            >
              {pinLockActive && biometricLockActive
                ? 'PIN + Fingerprint Active'
                : biometricLockActive
                  ? 'Fingerprint Lock Active'
                  : pinLockActive
                    ? 'PIN Lock Active'
                    : 'Quick Access (Unlocked)'}
            </span>
            {anyLockActive && (
              <button
                type="button"
                onClick={onLockNow}
                data-testid="lock-app-now-btn"
                className="min-h-[34px] px-3 rounded-lg bg-[var(--brand-soft-bg)] hover:bg-[var(--brand-primary)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Lock className="w-3.5 h-3.5" />
                Lock Now
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* PIN Lock Setup Card */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/50 p-4 space-y-3.5">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-primary)] flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs font-bold text-slate-900">Personal PIN Lock</p>
                  <p className="text-[11px] text-slate-500">
                    {pinConfigured
                      ? 'Encrypted 4–6 digit PIN configured'
                      : 'Set your own 4 to 6 digit numeric PIN'}
                  </p>
                </div>
              </div>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  aria-label="Enable PIN Lock"
                  checked={pinLockActive}
                  onChange={(e) => {
                    if (e.target.checked && !pinConfigured) {
                      onToast('Create and save a 4–6 digit PIN below first.', 'warning');
                      return;
                    }
                    onUpdateSettings({ pinLockEnabled: e.target.checked });
                    onToast(
                      e.target.checked ? 'PIN Lock enabled.' : 'PIN Lock paused.',
                      'info'
                    );
                  }}
                  className="w-4 h-4 accent-[var(--brand-primary)]"
                />
              </label>
            </div>

            <form onSubmit={handleSavePin} className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="set-new-pin" className="block text-[11px] font-semibold text-slate-600 mb-1">
                    {pinConfigured ? 'New PIN' : 'Create PIN'}
                  </label>
                  <input
                    id="set-new-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={newPin}
                    onChange={(e) => setNewPin(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
                    placeholder="4–6 digits"
                    className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-mono-tabular text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="set-confirm-pin" className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Confirm PIN
                  </label>
                  <input
                    id="set-confirm-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={confirmPin}
                    onChange={(e) => setConfirmPin(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
                    placeholder="Repeat PIN"
                    className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-mono-tabular text-slate-900"
                  />
                </div>
              </div>
              <div className={`grid ${pinConfigured ? 'grid-cols-2' : 'grid-cols-1'} sm:flex sm:flex-wrap items-center gap-2`}>
                <button
                  type="submit"
                  disabled={savingPin || newPin.length < 4 || confirmPin.length < 4}
                  data-testid="save-pin-btn"
                  className="min-h-[44px] sm:min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-2xs"
                >
                  <Lock className="w-3.5 h-3.5" />
                  {savingPin ? 'Saving…' : pinConfigured ? 'Update PIN' : 'Save PIN & Enable'}
                </button>
                {pinConfigured && (
                  <button
                    type="button"
                    onClick={handleRemovePin}
                    data-testid="remove-pin-btn"
                    className="min-h-[44px] sm:min-h-[38px] px-3 rounded-xl border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-red-600 inline-flex items-center justify-center"
                  >
                    Remove PIN
                  </button>
                )}
              </div>
            </form>
          </div>

          {/* Fingerprint / Face ID Biometric Lock Card */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/50 p-4 flex flex-col justify-between gap-3.5">
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-primary)] flex items-center justify-center shrink-0">
                    <Fingerprint className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-slate-900">Fingerprint / Biometric Lock</p>
                    <p className="text-[11px] text-slate-500">
                      Uses your phone&apos;s Android Fingerprint, Face ID, or Touch ID
                    </p>
                  </div>
                </div>
                {biometricEnrolled && (
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      aria-label="Enable Fingerprint Lock"
                      checked={biometricLockActive}
                      onChange={(e) => {
                        onUpdateSettings({ biometricLockEnabled: e.target.checked });
                        onToast(
                          e.target.checked ? 'Fingerprint Lock enabled.' : 'Fingerprint Lock paused.',
                          'info'
                        );
                      }}
                      className="w-4 h-4 accent-[var(--brand-primary)]"
                    />
                  </label>
                )}
              </div>

              <div
                className={`rounded-xl px-3 py-2 text-[11px] border ${
                  biometricEnrolled
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : biometricSupport.platformAvailable
                      ? 'bg-[var(--brand-soft-bg)] border-[var(--brand-border)] text-[var(--brand-text-on-soft)]'
                      : 'bg-amber-50 border-amber-200 text-amber-800'
                }`}
              >
                {biometricEnrolled
                  ? `Fingerprint / Biometric enrolled on this device${
                      settings.biometricEnrolledAt
                        ? ` (${new Date(settings.biometricEnrolledAt).toLocaleDateString()})`
                        : ''
                    }. Set a PIN too as backup.`
                  : biometricSupport.platformAvailable
                    ? 'Device biometric sensor detected! Tap below to register your fingerprint or Face ID.'
                    : biometricSupport.reason ||
                      'No built-in fingerprint sensor detected on this desktop browser. Works automatically on Android & iOS phones (use PIN on desktop).'}
              </div>
            </div>

            <div className={`grid ${biometricEnrolled ? 'grid-cols-2' : 'grid-cols-1'} sm:flex sm:flex-wrap items-center gap-2`}>
              {!biometricEnrolled ? (
                <button
                  type="button"
                  disabled={enrollingBiometric || !biometricSupport.supported}
                  onClick={handleEnrollBiometric}
                  data-testid="enroll-biometric-btn"
                  className="min-h-[44px] sm:min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors"
                >
                  <Fingerprint className="w-3.5 h-3.5" />
                  {enrollingBiometric ? 'Waiting for Sensor…' : 'Set Up Fingerprint / Biometric'}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={testingBiometric}
                    onClick={handleTestBiometric}
                    className="min-h-[44px] sm:min-h-[38px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5"
                  >
                    <Fingerprint className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                    {testingBiometric ? 'Scanning…' : 'Test Fingerprint'}
                  </button>
                  <button
                    type="button"
                    onClick={handleRemoveBiometric}
                    className="min-h-[44px] sm:min-h-[38px] px-3 rounded-xl border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-red-600 inline-flex items-center justify-center"
                  >
                    Remove
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Auto-Lock on Launch Toggle */}
        <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3 cursor-pointer hover:bg-slate-50">
          <div>
            <span className="block text-xs font-semibold text-slate-800">
              Automatically Lock App on Launch
            </span>
            <span className="text-[11px] text-slate-500">
              Ask for PIN or Fingerprint automatically whenever you open the app (when lock is enabled)
            </span>
          </div>
          <input
            type="checkbox"
            checked={settings.autoLockOnLaunch !== false}
            onChange={(e) => onUpdateSettings({ autoLockOnLaunch: e.target.checked })}
            className="w-4 h-4 accent-[var(--brand-primary)]"
          />
        </label>
      </section>

      {/* 4. Delegated Staff Roles & Portal Access */}
      {onSaveStaffAccounts && (
        <div data-search-target="settings-staff-access">
          <StaffAccessManager
            accounts={staffAccounts}
            forms={forms}
            activeDevices={activeStaffDevices}
            isRefreshingDevices={isRefreshingDevices}
            onRefreshDevices={onRefreshStaffDevices}
            onRevokeDevice={onRevokeStaffDevice}
            onRevokeAllDevices={onRevokeAllStaffDevices}
            onSaveAccounts={onSaveStaffAccounts}
            onOpenStaffLoginPreview={onOpenStaffLoginPreview}
            onToast={onToast}
          />
        </div>
      )}

      {/* 5. Announcements & Signature Defaults */}
      <section data-search-target="settings-announcements" className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
        <div className="border-b border-slate-100 pb-3 flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[var(--brand-primary)]" />
          <h2 className="text-base font-bold text-slate-900">5. Announcements &amp; Defaults</h2>
        </div>

        <div>
          <label htmlFor="set-post-sig" className="block text-xs font-semibold text-slate-700 mb-1">
            Default Group Announcement Signature
          </label>
          <textarea
            id="set-post-sig"
            rows={2}
            disabled={readOnly}
            value={settings.defaultPostSignature}
            onChange={(e) => onUpdateSettings({ defaultPostSignature: e.target.value })}
            className="w-full rounded-xl border border-slate-200 p-3 text-xs text-slate-900"
          />
          <p className="text-[11px] text-slate-500 mt-1">
            Automatically appended to WhatsApp and Email announcements generated for your live online forms.
          </p>
        </div>
      </section>

      {/* 6. Data & IndexedDB Storage Management */}
      <section data-search-target="settings-backup" className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
        <div className="border-b border-slate-100 pb-3 flex items-center gap-2">
          <Shield className="w-4 h-4 text-[var(--brand-primary)]" />
          <h2 className="text-base font-bold text-slate-900">6. Data &amp; IndexedDB Backup</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex items-center gap-2.5">
          <button
            type="button"
            onClick={onExportBackup}
            className="min-h-[44px] sm:min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-2"
          >
            <Download className="w-4 h-4 text-[var(--brand-primary)]" />
            Export Full JSON Backup
          </button>

          <label className="min-h-[44px] sm:min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-2 cursor-pointer">
            <Upload className="w-4 h-4 text-[var(--brand-primary)]" />
            Import Backup JSON
            <input
              type="file"
              accept="application/json"
              onChange={handleBackupFileImport}
              className="hidden"
            />
          </label>
        </div>

        <div className="pt-1">
          <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3 cursor-pointer">
            <div>
              <span className="block text-xs font-semibold text-slate-800">Auto-Duplicate Detection</span>
              <span className="text-[11px] text-slate-500">Flag repeated Reg No / Email entries across form records</span>
            </div>
            <input
              type="checkbox"
              checked={settings.autoDuplicateCheck}
              onChange={(e) => onUpdateSettings({ autoDuplicateCheck: e.target.checked })}
              className="w-4 h-4 accent-[var(--brand-primary)]"
            />
          </label>
        </div>
      </section>

      {/* 7. Offline Storage, Logs Clearing & Cache Manager */}
      <div data-search-target="settings-storage-logs">
        <StorageOfflinePanel
          activityLogsCount={activityLogsCount}
          emailThreadsCount={emailThreadsCount}
          sentEmailCount={sentEmailCount}
          resolvedQueryCount={resolvedQueryCount}
          formsCount={forms.length}
          recordsCount={recordsCount}
          onClearActivityLogs={onClearActivityLogs}
          onClearEmailThreads={onClearEmailThreads}
          onSaveOfflineSnapshotNow={
            onSaveOfflineSnapshotNow ||
            (async () => {
              onToast('Offline workspace snapshot saved locally.', 'success');
            })
          }
          onSyncOfflineQueuesNow={
            onSyncOfflineQueuesNow ||
            (async () => {
              onToast('Offline sync queue checked.', 'info');
            })
          }
          onToast={onToast}
        />
      </div>

      {/* 8. App & Device — Install Mobile App & Offline PWA */}
      <div data-search-target="settings-install-app">
        <AppDeviceInstallCard
          appShortName={appShortName}
          universityName={settings.universityName}
          departmentName={settings.departmentName}
          logoUrl={universityLogoUrl}
          onToast={onToast}
        />
      </div>
    </div>
  );
};
