import React, { useEffect, useState } from 'react';
import {
  Check,
  CloudUpload,
  Code2,
  Copy,
  Download,
  Fingerprint,
  Globe,
  KeyRound,
  Lock,
  Palette,
  RotateCcw,
  Shield,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  DeptSettings,
  ExternalConnectorType,
  TabId,
} from '../types';
import {
  DEFAULT_DEPARTMENT_LOGO_PATH,
  DEFAULT_UNIVERSITY_LOGO_PATH,
} from '../data/seedData';
import { useBranding } from '../context/BrandingContext';
import { getAppsScriptTemplate } from '../utils/deptLogic';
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
import { ConfirmDialog } from './ConfirmDialog';
import { GoogleSignInButton } from './GoogleSignInButton';
import { compressImageFileToDataUrl } from '../utils/mobileFileShare';

interface SettingsViewProps {
  settings: DeptSettings;
  workspaceUser: { displayName: string | null; email: string | null } | null;
  isSigningIn: boolean;
  onUpdateSettings: (patch: Partial<DeptSettings>) => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onSyncCloudSnapshot: () => Promise<void>;
  onExportBackup: () => void;
  onImportBackup: (jsonText: string) => void;
  onClearSampleData: () => void;
  onLockNow: () => void;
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
  workspaceUser,
  isSigningIn,
  onUpdateSettings,
  onSignIn,
  onSignOut,
  onSyncCloudSnapshot,
  onExportBackup,
  onImportBackup,
  onClearSampleData,
  onLockNow,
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

  const [scriptModalOpen, setScriptModalOpen] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [testingConnector, setTestingConnector] = useState(false);
  const [syncingSnapshot, setSyncingSnapshot] = useState(false);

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
          ? `University logo updated, app icon synced & theme matched to ${accentColor}!`
          : 'University logo & mobile app icon updated in IndexedDB.',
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
          ? `Department logo updated & theme synced to ${accentColor}!`
          : 'Department crest logo saved to IndexedDB.',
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

  const handleCopyScript = async () => {
    try {
      await navigator.clipboard.writeText(getAppsScriptTemplate(settings));
      setCopiedScript(true);
      onToast('Copied Universal Google Apps Script backend code.', 'success');
      setTimeout(() => setCopiedScript(false), 1800);
    } catch {
      onToast('Unable to access clipboard.', 'error');
    }
  };

  const handleTestConnector = async () => {
    setTestingConnector(true);
    try {
      if (settings.appsScriptUrl?.trim()) {
        const res = await fetch('/api/apps-script-proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            webhookUrl: settings.appsScriptUrl.trim(),
            payload: { action: 'ping' },
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Apps Script ping failed.');
        onToast('Universal Google Apps Script backend responded OK!', 'success');
        return;
      }
      if (settings.externalConnectorType !== 'none' && settings.externalEndpointUrl?.trim()) {
        const res = await fetch('/api/connector-proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            endpointUrl: settings.externalEndpointUrl.trim(),
            authHeader: settings.externalAuthHeader || undefined,
            payload: { event: 'ping', organization: settings.universityName },
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'External endpoint test failed.');
        onToast('External backend connector responded successfully!', 'success');
        return;
      }
      onToast('Paste an Apps Script URL or External HTTPS Endpoint first.', 'warning');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Connection test failed.', 'error');
    } finally {
      setTestingConnector(false);
    }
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
            className="min-h-[40px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 self-start sm:self-auto active:scale-95 transition-transform"
          >
            <Lock className="w-3.5 h-3.5" />
            Lock App Now
          </button>
        )}
      </div>

      {/* 1. Organization & Branding + Auto-Adaptive Logo-to-Theme Engine */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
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
                <p className="text-xs font-bold text-slate-900">
                  University / Main App Logo
                </p>
                <p className="text-[11px] text-slate-600 leading-snug mt-0.5">
                  Updates the main app emblem, browser favicon, and phone home-screen icon immediately.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer active:scale-95 transition-transform">
                <Upload className="w-3.5 h-3.5" />
                {isExtractingColor ? 'Syncing…' : 'Upload University Logo'}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml,image/webp"
                  disabled={readOnly}
                  aria-label="Upload university main logo"
                  onChange={handleUniversityLogoUpload}
                  className="hidden"
                />
              </label>
              <button
                type="button"
                onClick={() => handleSaveLogoToPhone('university')}
                className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                Save to Phone
              </button>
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
                className="min-h-[38px] px-2.5 py-1.5 rounded-xl text-xs font-medium text-slate-500 hover:text-slate-800 disabled:opacity-40 inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </button>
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
                  Displayed alongside the University logo on official PDFs, certificates, and forms.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer active:scale-95 transition-transform">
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
                className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5"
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
                className="min-h-[38px] px-2.5 py-1.5 rounded-xl text-xs font-medium text-slate-500 hover:text-slate-800 disabled:opacity-40 inline-flex items-center gap-1"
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
                  <Sparkles className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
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

          <div className="flex flex-wrap items-center gap-2">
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
                className={`min-h-[34px] px-2.5 py-1 rounded-xl border text-[11px] font-semibold inline-flex items-center gap-1.5 ${
                  palette.primary.toLowerCase() === preset.hex.toLowerCase()
                    ? 'border-slate-900 bg-white text-slate-900 shadow-2xs'
                    : 'border-slate-200 bg-white/70 text-slate-700 hover:bg-white'
                }`}
              >
                <span className="w-3 h-3 rounded-full" style={{ backgroundColor: preset.hex }} />
                {preset.name}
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
              disabled={readOnly}
              value={settings.universityName}
              onChange={(e) => onUpdateSettings({ universityName: e.target.value })}
              placeholder="e.g., University of Engineering and Technology Mardan"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Auto-derived App Name:{' '}
              <strong data-testid="derived-app-short-name" className="text-[var(--brand-text-on-soft)]">
                {appShortName}
              </strong>{' '}
              (updates main app title &amp; phone app name automatically)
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
                disabled={readOnly}
                value={settings.universityShortName || ''}
                onChange={(e) => onUpdateSettings({ universityShortName: e.target.value })}
                placeholder={`Auto: ${appShortName}`}
                className="flex-1 min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm font-bold text-slate-900"
              />
              {settings.universityShortName && (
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
          <div>
            <label htmlFor="set-dept-name" className="block text-xs font-semibold text-slate-700 mb-1">
              Department / Society / Unit Name
            </label>
            <input
              id="set-dept-name"
              type="text"
              disabled={readOnly}
              value={settings.departmentName}
              onChange={(e) => onUpdateSettings({ departmentName: e.target.value })}
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
            />
          </div>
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
              Admin / Coordinator Name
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
              Admin Signature Title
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
              Approver / Head of Department Name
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
            <label className="min-h-[36px] px-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer shrink-0">
              <Upload className="w-3.5 h-3.5" />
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
            <label className="min-h-[36px] px-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer shrink-0">
              <Upload className="w-3.5 h-3.5" />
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

      {/* 2. Universal Backend & Workspace Connector */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
        <div className="border-b border-slate-100 pb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Globe className="w-4 h-4 text-[var(--brand-primary)]" />
              2. Universal Backend &amp; Workspace Connector
            </h2>
            <p className="text-xs text-slate-500">
              Any organization can connect their own Google Workspace, Google Apps Script Web App, or External REST/Firebase/Supabase backend.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setScriptModalOpen(true)}
            className="min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Code2 className="w-3.5 h-3.5" />
            Copy Universal Google Apps Script Backend Code
          </button>
        </div>

        {/* Google Workspace OAuth */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-slate-50 border border-slate-200 p-4">
          <div>
            <p className="text-sm font-semibold text-slate-900">Google Workspace OAuth</p>
            <p className="text-xs text-slate-500">
              {workspaceUser
                ? `Connected as ${workspaceUser.email}`
                : 'Connect your organization Google account for live Forms, Sheets, Drive, Gmail certificates & Contacts'}
            </p>
          </div>
          {workspaceUser ? (
            <button
              type="button"
              onClick={onSignOut}
              className="min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Disconnect Google
            </button>
          ) : (
            <GoogleSignInButton onClick={onSignIn} loading={isSigningIn} />
          )}
        </div>

        {/* Universal Google Apps Script URL */}
        <div className="space-y-2">
          <label htmlFor="set-apps-script" className="block text-xs font-semibold text-slate-700">
            Organization Google Apps Script Web App URL (Free 2-Minute Cloud Backend)
          </label>
          <input
            id="set-apps-script"
            type="url"
            disabled={readOnly}
            value={settings.appsScriptUrl}
            onChange={(e) => onUpdateSettings({ appsScriptUrl: e.target.value })}
            placeholder="https://script.google.com/macros/s/…/exec"
            className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-xs font-mono-tabular text-slate-900"
          />
        </div>

        {/* External API / Firebase / Supabase Connector */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-1">
          <div>
            <label htmlFor="set-ext-type" className="block text-xs font-semibold text-slate-700 mb-1">
              External Cloud Connector
            </label>
            <select
              id="set-ext-type"
              disabled={readOnly}
              value={settings.externalConnectorType || 'none'}
              onChange={(e) =>
                onUpdateSettings({ externalConnectorType: e.target.value as ExternalConnectorType })
              }
              className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
            >
              <option value="none">Local IndexedDB Only</option>
              <option value="apps_script">Google Apps Script Bridge</option>
              <option value="webhook">Custom HTTPS Webhook / API</option>
              <option value="firebase_rest">Firebase REST Endpoint</option>
              <option value="supabase_rest">Supabase REST Endpoint</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="set-ext-url" className="block text-xs font-semibold text-slate-700 mb-1">
              External Endpoint URL (HTTPS only)
            </label>
            <input
              id="set-ext-url"
              type="url"
              disabled={readOnly || settings.externalConnectorType === 'none'}
              value={settings.externalEndpointUrl || ''}
              onChange={(e) => onUpdateSettings({ externalEndpointUrl: e.target.value })}
              placeholder="https://your-project.supabase.co/rest/v1/workspaces"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-xs font-mono-tabular text-slate-900 disabled:bg-slate-50"
            />
          </div>
        </div>

        {settings.externalConnectorType !== 'none' && settings.externalConnectorType !== 'apps_script' && (
          <div>
            <label htmlFor="set-ext-auth" className="block text-xs font-semibold text-slate-700 mb-1">
              Optional Authorization Header (e.g., Bearer token or API Key)
            </label>
            <input
              id="set-ext-auth"
              type="password"
              disabled={readOnly}
              value={settings.externalAuthHeader || ''}
              onChange={(e) => onUpdateSettings({ externalAuthHeader: e.target.value })}
              placeholder="Bearer eyJhbGciOi..."
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-xs font-mono-tabular text-slate-900"
            />
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={testingConnector}
            onClick={handleTestConnector}
            className="min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5"
          >
            {testingConnector ? 'Testing…' : 'Test Connector'}
          </button>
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
            className="min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <CloudUpload className="w-4 h-4" />
            {syncingSnapshot ? 'Syncing Snapshot…' : 'Sync Workspace Snapshot to Cloud'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          {[
            { key: 'enableMapsConnector', label: 'Campus Maps & Grounding Connector' },
            { key: 'enableContactsSync', label: 'Google Contacts Directory Sync' },
            { key: 'enableChatDispatch', label: 'Google Chat Announcement Dispatch' },
            { key: 'enableDriveAutoBackup', label: 'Prompt Drive Archive on PDF Export' },
          ].map((item) => {
            const checked = Boolean(settings[item.key as keyof DeptSettings]);
            return (
              <label
                key={item.key}
                className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3 cursor-pointer hover:bg-slate-50"
              >
                <span className="text-xs font-medium text-slate-800">{item.label}</span>
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={checked}
                  onChange={(e) => onUpdateSettings({ [item.key]: e.target.checked })}
                  className="w-4 h-4 accent-[var(--brand-primary)]"
                />
              </label>
            );
          })}
        </div>
      </section>

      {/* 3. App Lock — Self-Configured PIN & Fingerprint Biometric Security */}
      <section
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
              No accounts or logins needed. Open the app instantly, or protect it yourself with a private PIN and device Fingerprint / Face ID.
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
                className="min-h-[34px] px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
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
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={savingPin || newPin.length < 4 || confirmPin.length < 4}
                  data-testid="save-pin-btn"
                  className="min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Lock className="w-3.5 h-3.5" />
                  {savingPin ? 'Saving…' : pinConfigured ? 'Update PIN' : 'Save PIN & Enable'}
                </button>
                {pinConfigured && (
                  <button
                    type="button"
                    onClick={handleRemovePin}
                    data-testid="remove-pin-btn"
                    className="min-h-[38px] px-3 rounded-xl border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-red-600"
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

            <div className="flex flex-wrap items-center gap-2">
              {!biometricEnrolled ? (
                <button
                  type="button"
                  disabled={enrollingBiometric || !biometricSupport.supported}
                  onClick={handleEnrollBiometric}
                  data-testid="enroll-biometric-btn"
                  className="min-h-[38px] px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center gap-1.5"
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
                    className="min-h-[38px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5"
                  >
                    <Fingerprint className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                    {testingBiometric ? 'Scanning…' : 'Test Fingerprint'}
                  </button>
                  <button
                    type="button"
                    onClick={handleRemoveBiometric}
                    className="min-h-[38px] px-3 rounded-xl border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-red-600"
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

      {/* 4. AI & Voice Controls */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
        <div className="border-b border-slate-100 pb-3 flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[var(--brand-primary)]" />
          <h2 className="text-base font-bold text-slate-900">4. AI &amp; Voice Controls</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3 cursor-pointer">
            <div>
              <span className="block text-xs font-semibold text-slate-800">High Thinking Default</span>
              <span className="text-[11px] text-slate-500">Deep reasoning in Copilot</span>
            </div>
            <input
              type="checkbox"
              disabled={readOnly}
              checked={settings.highThinkingDefault}
              onChange={(e) => onUpdateSettings({ highThinkingDefault: e.target.checked })}
              className="w-4 h-4 accent-[var(--brand-primary)]"
            />
          </label>

          <div>
            <label htmlFor="set-voice-lang" className="block text-xs font-semibold text-slate-700 mb-1">
              Voice Input Language
            </label>
            <select
              id="set-voice-lang"
              disabled={readOnly}
              value={settings.voiceLanguage}
              onChange={(e) =>
                onUpdateSettings({
                  voiceLanguage: e.target.value as DeptSettings['voiceLanguage'],
                })
              }
              className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
            >
              <option value="Auto-Detect">Auto-Detect (English &amp; Urdu)</option>
              <option value="English">English</option>
              <option value="Urdu">Urdu / Roman Urdu</option>
            </select>
          </div>

          <div>
            <label htmlFor="set-concise" className="block text-xs font-semibold text-slate-700 mb-1">
              AI Response Style
            </label>
            <select
              id="set-concise"
              disabled={readOnly}
              value={settings.aiConciseness}
              onChange={(e) =>
                onUpdateSettings({
                  aiConciseness: e.target.value as DeptSettings['aiConciseness'],
                })
              }
              className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
            >
              <option value="concise">Concise Executive</option>
              <option value="balanced">Balanced</option>
              <option value="detailed">Detailed Administrative</option>
            </select>
          </div>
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
        </div>
      </section>

      {/* 5. Data & IndexedDB Storage Management */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
        <div className="border-b border-slate-100 pb-3 flex items-center gap-2">
          <Shield className="w-4 h-4 text-[var(--brand-primary)]" />
          <h2 className="text-base font-bold text-slate-900">5. Data &amp; IndexedDB Backup</h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onExportBackup}
            className="min-h-[42px] px-4 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            Export Full JSON Backup
          </button>

          <label className="min-h-[42px] px-4 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer">
            <Upload className="w-4 h-4" />
            Import Backup JSON
            <input
              type="file"
              accept="application/json"
              onChange={handleBackupFileImport}
              className="hidden"
            />
          </label>

          <button
            type="button"
            onClick={() => setConfirmClearOpen(true)}
            className="min-h-[42px] px-4 rounded-xl border border-red-200 hover:bg-red-50 text-xs font-semibold text-red-600 inline-flex items-center gap-1.5"
          >
            <Trash2 className="w-4 h-4" />
            Clear Sample Data
          </button>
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

      {/* 6. UI Preferences */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
        <div className="border-b border-slate-100 pb-3 flex items-center gap-2">
          <Palette className="w-4 h-4 text-[var(--brand-primary)]" />
          <h2 className="text-base font-bold text-slate-900">6. UI Preferences</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <p className="text-xs font-semibold text-slate-700 mb-1.5">Table Row Density</p>
            <div className="inline-flex p-1 rounded-xl bg-slate-100">
              {(['comfortable', 'compact'] as const).map((density) => (
                <button
                  key={density}
                  type="button"
                  onClick={() => onUpdateSettings({ tableDensity: density })}
                  className={`min-h-[36px] px-4 rounded-lg text-xs font-semibold capitalize ${
                    settings.tableDensity === density
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  {density}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="set-landing-tab" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Default Landing Tab
            </label>
            <select
              id="set-landing-tab"
              value={settings.defaultLandingTab}
              onChange={(e) => onUpdateSettings({ defaultLandingTab: e.target.value as TabId })}
              className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
            >
              <option value="home">Home Command Center</option>
              <option value="forms">Forms Generator</option>
              <option value="records">Records &amp; Sheets</option>
              <option value="tools">Smart Tools Hub</option>
            </select>
          </div>
        </div>
      </section>

      {/* Universal Google Apps Script Backend Code Modal */}
      {scriptModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="apps-script-modal-title"
        >
          <div className="w-full sm:max-w-2xl max-h-[88vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
              <div>
                <h3 id="apps-script-modal-title" className="text-base font-bold text-slate-900">
                  Universal Google Apps Script Backend Code
                </h3>
                <p className="text-xs text-slate-500">
                  Open script.google.com → Paste code → Deploy → Web App (Execute as Me, Access: Anyone) → Paste URL in Settings.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setScriptModalOpen(false)}
                aria-label="Close Apps Script modal"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="overflow-y-auto p-5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed">
              <pre className="whitespace-pre-wrap break-words">{getAppsScriptTemplate(settings)}</pre>
            </div>
            <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setScriptModalOpen(false)}
                className="min-h-[42px] px-4 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700"
              >
                Close
              </button>
              <button
                type="button"
                onClick={handleCopyScript}
                className="min-h-[42px] px-4 rounded-xl bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                {copiedScript ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copiedScript ? 'Copied Code' : 'Copy Universal Backend Code'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmClearOpen}
        title="Clear Pre-Loaded Sample Data?"
        description="This removes all pre-loaded sample forms, participant submissions, sample contacts, and sample notes while keeping any custom entries you created."
        confirmLabel="Clear Sample Data"
        destructive
        onConfirm={() => {
          setConfirmClearOpen(false);
          onClearSampleData();
        }}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
};
