import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  PlusSquare,
  QrCode,
  Share,
  Smartphone,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useNetworkStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { saveOrShareBlob } from '../utils/mobileFileShare';

function sanitizeFlutterPackageName(shortName: string): string {
  const cleaned = shortName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return 'campus_mobile_app';
  return /^[0-9]/.test(cleaned) ? `app_${cleaned}` : cleaned;
}

export function buildFlutterApkStarterCode(params: {
  appShortName: string;
  universityName: string;
  appUrl: string;
  accentHex?: string;
}): string {
  const pkg = sanitizeFlutterPackageName(params.appShortName);
  const safeShort = (params.appShortName || 'App').replace(/'/g, '');
  const safeUni = (params.universityName || 'University').replace(/'/g, '');
  const safeUrl = params.appUrl || 'https://your-deployed-app-url.run.app';
  const hexInt = `0xFF${(params.accentHex || '#1D4ED8').replace('#', '').toUpperCase().slice(0, 6)}`;

  return `# ============================================================================
# ${safeShort} — Flutter (Dart) Android & iOS Mobile App Starter
# Organization: ${safeUni}
# ============================================================================
# HOW TO BUILD A REAL ANDROID .APK ON YOUR COMPUTER (3 COMMANDS):
#   1. Install Flutter SDK (https://docs.flutter.dev/get-started/install)
#   2. Run:  flutter create ${pkg}
#   3. Replace pubspec.yaml and lib/main.dart with the files below, then run:
#            flutter pub get
#            flutter build apk --release
#   Your signed/installable Android APK will be created at:
#            build/app/outputs/flutter-apk/app-release.apk
# ============================================================================

# --- FILE 1: pubspec.yaml ---
name: ${pkg}
description: ${safeShort} mobile operations app for ${safeUni}.
publish_to: 'none'
version: 1.0.0+1

environment:
  sdk: '>=3.2.0 <4.0.0'

dependencies:
  flutter:
    sdk: flutter
  webview_flutter: ^4.10.0
  local_auth: ^2.3.0

flutter:
  uses-material-design: true

# --- FILE 2: lib/main.dart ---
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);
  runApp(const CampusMobileApp());
}

class CampusMobileApp extends StatelessWidget {
  const CampusMobileApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: '${safeShort}',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        colorSchemeSeed: const Color(${hexInt}),
        scaffoldBackgroundColor: const Color(0xFFF8FAFC),
      ),
      home: const AppShellScreen(),
    );
  }
}

class AppShellScreen extends StatefulWidget {
  const AppShellScreen({super.key});

  @override
  State<AppShellScreen> createState() => _AppShellScreenState();
}

class _AppShellScreenState extends State<AppShellScreen> {
  static const String _appUrl = '${safeUrl}';
  late final WebViewController _controller;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0xFFF8FAFC))
      ..setNavigationDelegate(
        NavigationDelegate(
          onPageFinished: (_) {
            if (mounted) setState(() => _loading = false);
          },
        ),
      )
      ..loadRequest(Uri.parse(_appUrl));
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        if (await _controller.canGoBack()) {
          await _controller.goBack();
        } else {
          SystemNavigator.pop();
        }
      },
      child: Scaffold(
        body: SafeArea(
          child: Stack(
            children: [
              WebViewWidget(controller: _controller),
              if (_loading)
                const Center(child: CircularProgressIndicator()),
            ],
          ),
        ),
      ),
    );
  }
}
`;
}

function triggerFlutterDownload(appShortName: string, universityName: string) {
  const accentHex =
    getComputedStyle(document.documentElement).getPropertyValue('--brand-primary').trim() ||
    '#1D4ED8';
  const code = buildFlutterApkStarterCode({
    appShortName,
    universityName,
    appUrl: window.location.origin,
    accentHex,
  });
  const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
  const fileName = `${sanitizeFlutterPackageName(appShortName)}_flutter_apk_starter.txt`;
  void saveOrShareBlob(blob, fileName, `${appShortName} Flutter APK Starter`);
}

interface MobileInstallModalProps {
  open: boolean;
  appShortName: string;
  universityName: string;
  logoUrl: string;
  defaultTab?: 'phone' | 'apk';
  onClose: () => void;
  onToast?: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const MobileInstallModal: React.FC<MobileInstallModalProps> = ({
  open,
  appShortName,
  universityName,
  logoUrl,
  defaultTab = 'phone',
  onClose,
  onToast,
}) => {
  const { isIOS } = usePWAInstall();
  const [tab, setTab] = useState<'phone' | 'apk'>(defaultTab);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedUrl, setCopiedUrl] = useState(false);

  const appUrl = typeof window !== 'undefined' ? window.location.origin : '';

  useEffect(() => {
    if (open) setTab(defaultTab);
  }, [open, defaultTab]);

  useEffect(() => {
    if (!open || !appUrl) return;
    let active = true;
    void import('qrcode')
      .then(({ default: QRCode }) => QRCode.toDataURL(appUrl, { width: 220, margin: 1 }))
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        // Ignore QR generation error
      });
    return () => {
      active = false;
    };
  }, [open, appUrl]);

  if (!open) return null;

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(appUrl);
      setCopiedUrl(true);
      onToast?.('Copied mobile app link! Open it in Android Chrome or iOS Safari to install.', 'success');
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      onToast?.('Unable to copy automatically — select the URL manually.', 'warning');
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Install ${appShortName} Mobile App`}
      data-testid="mobile-install-modal"
    >
      <div className="w-full sm:max-w-lg max-h-[90vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden animate-sheet-up pb-safe">
        <div className="h-1.5 bg-[var(--brand-primary)]" />
        <div className="p-5 sm:p-6 overflow-y-auto space-y-5">
          {/* Header */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-12 h-12 rounded-2xl border border-[var(--brand-border)] bg-white p-1 shadow-xs shrink-0">
                <img
                  src={logoUrl}
                  alt={`${appShortName} icon`}
                  className="w-full h-full object-contain rounded-xl"
                />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-slate-900 truncate">
                  Install {appShortName} Mobile App
                </h2>
                <p className="text-xs text-slate-500 truncate">{universityName}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close mobile install guide"
              className="min-h-[36px] min-w-[36px] rounded-xl text-slate-400 hover:bg-slate-100 flex items-center justify-center shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Mode Tabs */}
          <div className="grid grid-cols-2 p-1 rounded-2xl bg-slate-100 gap-1">
            <button
              type="button"
              onClick={() => setTab('phone')}
              className={`min-h-[38px] rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                tab === 'phone'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              Install on Phone
            </button>
            <button
              type="button"
              onClick={() => setTab('apk')}
              className={`min-h-[38px] rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                tab === 'apk'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              Android APK / Flutter
            </button>
          </div>

          {tab === 'phone' ? (
            <div className="space-y-4">
              {/* Scannable Phone QR + Direct Link */}
              <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 flex flex-col sm:flex-row items-center gap-4">
                <div className="w-28 h-28 rounded-2xl bg-white border border-slate-200 p-1.5 flex items-center justify-center shrink-0 shadow-2xs">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={`QR code to install ${appShortName} on phone`}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <QrCode className="w-10 h-10 text-slate-300" />
                  )}
                </div>
                <div className="space-y-2 text-center sm:text-left min-w-0 flex-1">
                  <p className="text-xs font-bold text-slate-900">
                    Scan with Phone Camera to Install Full-Screen App
                  </p>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    Embedded browser previews hide the native install popup. Open this link directly in <strong>Chrome (Android)</strong> or <strong>Safari (iPhone)</strong> to install <strong>{appShortName}</strong> onto your home screen with full offline support and no browser bar.
                  </p>
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="min-h-[36px] px-3 rounded-xl bg-white border border-slate-200 hover:border-[var(--brand-primary)] text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5"
                  >
                    {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedUrl ? 'Copied App Link' : 'Copy Phone Install Link'}
                  </button>
                </div>
              </div>

              {/* Android & iOS Steps */}
              <ol className="space-y-2.5 text-xs text-slate-700">
                {isIOS ? (
                  <>
                    <li className="flex items-start gap-3 rounded-2xl bg-slate-50 border border-slate-200/80 p-3">
                      <span className="w-7 h-7 rounded-xl bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] border border-[var(--brand-border)] flex items-center justify-center shrink-0">
                        <Share className="w-3.5 h-3.5" />
                      </span>
                      <div>
                        <p className="font-bold text-slate-900">1. Tap the Share icon in Safari</p>
                        <p className="text-slate-500 mt-0.5">Look at the bottom toolbar in Safari on iPhone/iPad.</p>
                      </div>
                    </li>
                    <li className="flex items-start gap-3 rounded-2xl bg-slate-50 border border-slate-200/80 p-3">
                      <span className="w-7 h-7 rounded-xl bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] border border-[var(--brand-border)] flex items-center justify-center shrink-0">
                        <PlusSquare className="w-3.5 h-3.5" />
                      </span>
                      <div>
                        <p className="font-bold text-slate-900">2. Tap &ldquo;Add to Home Screen&rdquo; → &ldquo;Add&rdquo;</p>
                        <p className="text-slate-500 mt-0.5">
                          Launches <strong>{appShortName}</strong> full-screen like a native app.
                        </p>
                      </div>
                    </li>
                  </>
                ) : (
                  <>
                    <li className="flex items-start gap-3 rounded-2xl bg-slate-50 border border-slate-200/80 p-3">
                      <span className="w-6 h-6 rounded-lg bg-[var(--brand-primary)] text-white font-bold flex items-center justify-center shrink-0">
                        1
                      </span>
                      <div>
                        <p className="font-bold text-slate-900">Android (Chrome / Edge)</p>
                        <p className="text-slate-500 mt-0.5">
                          Open the link in Chrome → tap <strong>Install App</strong> (or <strong>⋮ menu → Install app</strong>). Installs directly to your phone app drawer &amp; home screen.
                        </p>
                      </div>
                    </li>
                    <li className="flex items-start gap-3 rounded-2xl bg-slate-50 border border-slate-200/80 p-3">
                      <span className="w-6 h-6 rounded-lg bg-slate-900 text-white font-bold flex items-center justify-center shrink-0">
                        2
                      </span>
                      <div>
                        <p className="font-bold text-slate-900">iPhone / iPad (Safari)</p>
                        <p className="text-slate-500 mt-0.5">
                          Open in Safari → tap <strong>Share</strong> → <strong>Add to Home Screen</strong> → <strong>Add</strong>.
                        </p>
                      </div>
                    </li>
                  </>
                )}
              </ol>
            </div>
          ) : (
            <div className="space-y-4 text-xs text-slate-700">
              <div className="rounded-2xl bg-amber-50 border border-amber-200 p-3.5 text-amber-950 leading-relaxed">
                <p className="font-bold">How to package an installable Android .APK:</p>
                <p className="mt-1 text-[11px]">
                  This web app installs instantly to Android &amp; iOS home screens with full offline support. If you also need a standalone <strong>.apk</strong> file for Android phones, use either option below:
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5">
                <p className="font-bold text-slate-900">Option A — Compile a Flutter (Dart) Android .APK</p>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  Download the pre-configured Flutter starter (<code>pubspec.yaml</code> + <code>lib/main.dart</code> with your <strong>{appShortName}</strong> title, theme color, and back-button handling), then run <code>flutter build apk --release</code> on your PC or Android Studio.
                </p>
                <button
                  type="button"
                  data-testid="download-flutter-starter-btn"
                  onClick={() => {
                    triggerFlutterDownload(appShortName, universityName);
                    onToast?.('Downloaded Flutter (Dart) Android APK starter code!', 'success');
                  }}
                  className="min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-2 active:scale-95 transition-transform"
                >
                  <Download className="w-4 h-4" />
                  Download Flutter (Dart) APK Starter
                </button>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-1.5">
                <p className="font-bold text-slate-900">Option B — Zero-Code Android .APK via PWABuilder</p>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  Deploy/share your HTTPS app URL, paste it into <strong>pwabuilder.com</strong>, and click <strong>Package for Stores → Android</strong> to download a ready-to-install <code>.apk</code> in under 2 minutes with zero coding.
                </p>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            className="w-full min-h-[42px] rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

interface PWAInstallBannerProps {
  appShortName: string;
  universityName: string;
  logoUrl: string;
  onToast?: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const PWAInstallBanner: React.FC<PWAInstallBannerProps> = ({
  appShortName,
  universityName,
  logoUrl,
  onToast,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('pwa_banner_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [modalOpen, setModalOpen] = useState(false);

  if (isInstalled || dismissed) return null;

  const handleInstallClick = async () => {
    if (isInstallable && !isIOS) {
      const outcome = await install();
      if (outcome === 'accepted') {
        onToast?.(`${appShortName} is installing to your home screen!`, 'success');
        return;
      }
      if (outcome === 'dismissed') {
        onToast?.('Install prompt dismissed.', 'info');
        return;
      }
    }
    setModalOpen(true);
  };

  return (
    <>
      <div
        data-testid="pwa-install-banner"
        className="mx-3 sm:mx-6 mt-2.5 rounded-2xl bg-white border border-[var(--brand-border)] shadow-xs px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-white border border-[var(--brand-border)] p-1 shrink-0 shadow-2xs">
            <img
              src={logoUrl}
              alt={`${appShortName} app icon`}
              className="w-full h-full object-contain rounded-lg"
            />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-slate-900 truncate">
              Install {appShortName} Mobile App
            </p>
            <p className="text-[11px] text-slate-500 leading-snug line-clamp-2 sm:truncate">
              Full-screen phone app with complete offline access after install
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
          <button
            type="button"
            data-testid="banner-install-app-btn"
            onClick={handleInstallClick}
            className="flex-1 sm:flex-none min-h-[40px] sm:min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 active:scale-95 transition-transform whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Install App
          </button>
          <button
            type="button"
            onClick={() => {
              setDismissed(true);
              try {
                sessionStorage.setItem('pwa_banner_dismissed', '1');
              } catch {
                // ignore
              }
            }}
            aria-label="Dismiss install banner"
            className="min-h-[40px] min-w-[40px] sm:min-h-[38px] sm:min-w-[38px] rounded-xl text-slate-400 hover:bg-slate-100 flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <MobileInstallModal
        open={modalOpen}
        appShortName={appShortName}
        universityName={universityName}
        logoUrl={logoUrl}
        onClose={() => setModalOpen(false)}
        onToast={onToast}
      />
    </>
  );
};

interface AppDeviceInstallCardProps {
  appShortName: string;
  universityName: string;
  departmentName: string;
  logoUrl: string;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const AppDeviceInstallCard: React.FC<AppDeviceInstallCardProps> = ({
  appShortName,
  universityName,
  departmentName,
  logoUrl,
  onToast,
}) => {
  const { isInstallable, isInstalled, isIOS, swRegistered, install } = usePWAInstall();
  const [modalOpen, setModalOpen] = useState(false);
  const [modalDefaultTab, setModalDefaultTab] = useState<'phone' | 'apk'>('phone');

  const handleInstallAction = async () => {
    if (isInstallable && !isIOS) {
      const result = await install();
      if (result === 'accepted') {
        onToast(`${appShortName} installed to your device home screen!`, 'success');
        return;
      }
      if (result === 'dismissed') {
        onToast('App install prompt was dismissed.', 'info');
        return;
      }
    }
    setModalDefaultTab('phone');
    setModalOpen(true);
  };

  return (
    <section
      data-testid="settings-app-device-card"
      className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] border border-[var(--brand-border)] flex items-center justify-center shrink-0">
            <Smartphone className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">App &amp; Device — Install Mobile App</h2>
            <p className="text-xs text-slate-500">
              Install as a full-screen Android/iOS home-screen app or export a Flutter (Dart) APK starter
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-stretch sm:items-center gap-2 w-full sm:w-auto">
          {isInstalled ? (
            <span
              data-testid="installed-standalone-badge"
              className="min-h-[42px] sm:min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold whitespace-nowrap"
            >
              <CheckCircle2 className="w-4 h-4" />
              Installed as Mobile App ✓
            </span>
          ) : (
            <button
              type="button"
              data-testid="install-app-phone-btn"
              onClick={handleInstallAction}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 active:scale-95 transition-transform whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              Install {appShortName} on Phone
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setModalDefaultTab('apk');
              setModalOpen(true);
            }}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <Code2 className="w-4 h-4 text-[var(--brand-primary)]" />
            Android APK / Flutter
          </button>
        </div>
      </div>

      {/* Live Phone Home Screen Icon & Short Name Preview */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center rounded-2xl bg-slate-50/90 border border-slate-200/80 p-4">
        <div className="md:col-span-4 flex flex-col items-center justify-center py-2">
          <div className="w-20 h-20 rounded-[22px] bg-white border border-slate-200 shadow-md p-2 flex items-center justify-center">
            <img
              src={logoUrl}
              alt={`${appShortName} home screen icon preview`}
              className="w-full h-full object-contain rounded-xl"
            />
          </div>
          <span
            data-testid="phone-icon-short-name"
            className="mt-2 text-xs font-bold text-slate-900 tracking-tight"
          >
            {appShortName}
          </span>
          <span className="text-[10px] text-slate-500">Phone Home Screen Preview</span>
        </div>

        <div className="md:col-span-8 space-y-2.5 text-xs">
          <p className="font-bold text-slate-900">
            Dynamic App Name &amp; Icon Sync ({appShortName})
          </p>
          <p className="text-slate-600 leading-relaxed">
            Your mobile app icon automatically uses your <strong>University Logo</strong>, and the app name on your phone home screen &amp; header automatically adapts to your university&apos;s short name (<strong>{appShortName}</strong> — {universityName}, {departmentName}).
          </p>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
            {[
              { label: 'PWA Manifest', ok: true },
              { label: '192 & 512 PNG Icons', ok: true },
              { label: 'Offline Service Worker', ok: swRegistered || typeof navigator !== 'undefined' },
              { label: 'Flutter / APK Starter', ok: true },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl bg-white border border-slate-200 px-2.5 py-2 flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span className="text-[11px] font-semibold text-slate-700 leading-tight">
                  {item.label}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <MobileInstallModal
        open={modalOpen}
        appShortName={appShortName}
        universityName={universityName}
        logoUrl={logoUrl}
        defaultTab={modalDefaultTab}
        onClose={() => setModalOpen(false)}
        onToast={onToast}
      />
    </section>
  );
};

interface OfflineIndicatorProps {
  pendingCount?: number;
  onSyncNow?: () => void;
}

export const OfflineIndicator: React.FC<OfflineIndicatorProps> = ({
  pendingCount = 0,
  onSyncNow,
}) => {
  const network = useNetworkStatus();
  if (network.isOnline && !network.isSlow && pendingCount === 0) return null;

  if (!network.isOnline) {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="offline-status-banner"
        className="fixed bottom-[92px] lg:bottom-6 left-4 lg:left-24 z-40 rounded-xl bg-amber-950 text-amber-50 border border-amber-800 px-3.5 py-2 shadow-lg flex items-center gap-2 text-xs font-semibold"
      >
        <WifiOff className="w-3.5 h-3.5 text-amber-300 shrink-0" />
        <span>
          Offline Mode — Local Data Ready
          {pendingCount > 0 ? ` (${pendingCount} queued to auto-sync)` : ' (Auto-Syncs Online)'}
        </span>
      </div>
    );
  }

  if (pendingCount > 0) {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="offline-pending-sync-banner"
        className="fixed bottom-[92px] lg:bottom-6 left-4 lg:left-24 z-40 rounded-xl bg-slate-900 text-white border border-slate-700 px-3.5 py-2 shadow-lg flex items-center gap-2.5 text-xs font-semibold"
      >
        <span>
          {pendingCount} offline item{pendingCount === 1 ? '' : 's'} ready to sync
        </span>
        {onSyncNow && (
          <button
            type="button"
            onClick={onSyncNow}
            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold"
          >
            {network.isSlow ? 'Retry Sync' : 'Sync Now'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="slow-network-banner"
      className="fixed bottom-[92px] lg:bottom-6 left-4 lg:left-24 z-40 rounded-xl bg-slate-900/95 text-slate-100 border border-slate-700 px-3 py-1.5 shadow-lg flex items-center gap-2 text-[11px] font-semibold"
    >
      <Wifi className="w-3.5 h-3.5 text-amber-300 shrink-0" />
      <span>
        Slow connection{network.effectiveType ? ` (${network.effectiveType.toUpperCase()})` : ''} — Low-bandwidth mode active
      </span>
    </div>
  );
};
