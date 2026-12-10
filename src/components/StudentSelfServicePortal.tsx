import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  ArrowLeft,
  Award,
  CalendarDays,
  CheckCircle2,
  Clock,
  CloudOff,
  CreditCard,
  Download,
  ExternalLink,
  GraduationCap,
  Loader2,
  Lock,
  MapPin,
  MessageSquare,
  QrCode,
  Search,
  ShieldCheck,
  WifiOff,
  X,
} from 'lucide-react';
import type { DeptForm, DeptSettings } from '../types';
import {
  computeStudentPortalSummary,
  findStudentRegistrations,
  validateStudentLookupQuery,
  type StudentPortalRegistrationItem,
  type StudentPortalWorkspaceSource,
} from '../utils/studentPortalEngine';
import {
  clearStudentPortalCache,
  hydratePortalItemFromCloudEntry,
  mergeStudentPortalItems,
  type StudentPortalCloudEntry,
} from '../utils/studentPortalCache';
import { fetchStudentPortalRecordsFromFirestore } from '../services/firestoreSync';
import type { PublicBrandingSnapshot } from '../utils/formSync';
import { isFirestoreConfigured } from '../firebase';
import { formatSessionWindow } from '../utils/attendanceSessions';
import {
  downloadCertificatePdf,
  downloadCertificatePng,
} from '../utils/certificateEngine';
import { saveOrShareBlob } from '../utils/mobileFileShare';
import {
  loadPermanentDeletedFormIds,
  recordPermanentDeletedFormIds,
} from '../utils/formDeletion';
import { StudioCreditBadge } from './StudioCreditBadge';

interface StudentSelfServicePortalProps {
  universityName: string;
  universityLogoUrl?: string;
  appShortName: string;
  sources: StudentPortalWorkspaceSource[];
  isLoadingSources?: boolean;
  firebaseAuthReady?: boolean;
  firebaseUserId?: string | null;
  initialQuery?: string;
  onExitToLogin?: () => void;
  onToast?: (message: string, tone?: 'success' | 'info' | 'warning' | 'error') => void;
}

type StudentFilterTab = 'all' | 'passes' | 'attendance' | 'payments' | 'certificates';

export const StudentSelfServicePortal: React.FC<StudentSelfServicePortalProps> = ({
  universityName,
  universityLogoUrl,
  appShortName,
  sources,
  isLoadingSources = false,
  firebaseAuthReady = true,
  firebaseUserId = null,
  initialQuery = '',
  onExitToLogin,
  onToast,
}) => {
  // Always start completely blank on mount/refresh/navigation unless a valid explicit URL query param was passed.
  // Never restore old searches or cached profiles from localStorage.
  const validInitialQuery = useMemo(() => {
    const clean = initialQuery.trim();
    if (!clean) return '';
    return validateStudentLookupQuery(clean).valid ? clean : '';
  }, [initialQuery]);

  const [queryInput, setQueryInput] = useState(validInitialQuery);
  const [submittedQuery, setSubmittedQuery] = useState(validInitialQuery);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<StudentFilterTab>('all');
  const [qrModalItem, setQrModalItem] = useState<StudentPortalRegistrationItem | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [downloadingCertId, setDownloadingCertId] = useState<string | null>(null);
  const [downloadingGuidePdf, setDownloadingGuidePdf] = useState(false);
  const [cloudItems, setCloudItems] = useState<StudentPortalRegistrationItem[]>([]);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudCheckedQuery, setCloudCheckedQuery] = useState<string>('');
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [deletedFormIds, setDeletedFormIds] = useState<Set<string>>(() =>
    loadPermanentDeletedFormIds()
  );

  // Immediately unlock any leftover login viewport lock, reset scroll to top, clear legacy cache,
  // and reset on browser back/forward restoration (bfcache) so the portal always opens cleanly at top.
  useEffect(() => {
    try {
      document.documentElement.classList.remove('login-viewport-lock');
      document.body.classList.remove('login-viewport-lock');
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    } catch {
      // Ignore scroll errors
    }
    clearStudentPortalCache();
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        clearStudentPortalCache();
        setQueryInput('');
        setSubmittedQuery('');
        setQueryError(null);
        setCloudItems([]);
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  // Track browser online/offline transitions
  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Sync server-side deleted form tombstones so fresh devices/browsers never display deleted forms
  useEffect(() => {
    if (isOffline) return;
    let active = true;
    fetch('/api/public-forms/deleted-ids', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: { ok?: boolean; deletedFormIds?: string[] } | null) => {
        if (!active || !payload?.ok || !Array.isArray(payload.deletedFormIds)) return;
        if (payload.deletedFormIds.length > 0) {
          recordPermanentDeletedFormIds(payload.deletedFormIds);
        }
        setDeletedFormIds(loadPermanentDeletedFormIds());
      })
      .catch(() => {
        // Offline or static hosting fallback — local + Firestore tombstones still apply
      });
    return () => {
      active = false;
    };
  }, [isOffline]);

  // Layer 1: Local IndexedDB workspace records (when accessed on same device)
  const localMatchedItems = useMemo(() => {
    if (!submittedQuery) return [];
    const effectiveDeleted = new Set<string>([
      ...deletedFormIds,
      ...loadPermanentDeletedFormIds(),
    ]);
    return findStudentRegistrations({
      query: submittedQuery,
      sources,
    }).filter((item) => !effectiveDeleted.has(item.formId));
  }, [submittedQuery, sources, deletedFormIds]);

  const activeLookupKey = submittedQuery.trim()
    ? `${submittedQuery.trim()}::${firebaseUserId || 'anon'}`
    : '';

  // Layers 3 & 4: Parallel Live Firestore Cloud Lookup (public stuidx_ + authenticated cross-department fallback)
  // AND Privacy-Safe Server API Lookup (/api/student-portal/lookup) so ANY phone/device works online!
  // Re-runs automatically if Firebase Auth finishes restoring a signed-in admin session after mount.
  useEffect(() => {
    const q = submittedQuery.trim();
    const lookupKey = q ? `${q}::${firebaseUserId || 'anon'}` : '';
    if (!q || isOffline) {
      setCloudItems([]);
      setCloudLoading(false);
      setCloudCheckedQuery(lookupKey);
      return;
    }

    let active = true;
    const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    setCloudLoading(true);
    setCloudItems([]);

    const origin = window.location.origin;
    let latestFsItems: StudentPortalRegistrationItem[] = [];
    let latestApiItems: StudentPortalRegistrationItem[] = [];

    const firestorePromise: Promise<StudentPortalRegistrationItem[]> = isFirestoreConfigured
      ? Promise.race([
          fetchStudentPortalRecordsFromFirestore(q, origin).catch(() => []),
          new Promise<StudentPortalRegistrationItem[]>((resolve) =>
            window.setTimeout(() => resolve([]), 12000)
          ),
        ]).then((items) => {
          if (active && items.length > 0) {
            latestFsItems = items;
            setCloudItems(mergeStudentPortalItems(latestApiItems, latestFsItems));
          }
          return items;
        })
      : Promise.resolve([]);

    const serverPromise: Promise<StudentPortalRegistrationItem[]> = (async () => {
      try {
        const timer = abortCtrl ? window.setTimeout(() => abortCtrl.abort(), 5000) : null;
        const res = await fetch(
          `/api/student-portal/lookup?q=${encodeURIComponent(q)}`,
          abortCtrl ? { signal: abortCtrl.signal } : undefined
        );
        if (timer) window.clearTimeout(timer);
        if (!res.ok) return [];
        const payload = (await res.json()) as {
          ok?: boolean;
          results?: Array<{
            entry: StudentPortalCloudEntry;
            form?: DeptForm;
            branding?: Partial<PublicBrandingSnapshot>;
          }>;
        };
        if (!Array.isArray(payload.results)) return [];
        const hydrated = payload.results
          .filter((r) => r && r.entry && r.entry.recordId && r.entry.formId)
          .map((r) =>
            hydratePortalItemFromCloudEntry({
              entry: r.entry,
              liveForm: r.form || null,
              liveBranding: r.branding || null,
              origin,
            })
          );
        if (active && hydrated.length > 0) {
          latestApiItems = hydrated;
          setCloudItems(mergeStudentPortalItems(latestApiItems, latestFsItems));
        }
        return hydrated;
      } catch {
        return [];
      }
    })();

    Promise.all([firestorePromise, serverPromise])
      .then(([fsItems, apiItems]) => {
        if (!active) return;
        setCloudItems(mergeStudentPortalItems(apiItems, fsItems));
        setCloudCheckedQuery(lookupKey);
      })
      .catch(() => {
        if (!active) return;
        setCloudItems([]);
        setCloudCheckedQuery(lookupKey);
      })
      .finally(() => {
        if (active) setCloudLoading(false);
      });

    return () => {
      active = false;
      abortCtrl?.abort();
    };
  }, [submittedQuery, isOffline, firebaseUserId]);

  // Merge live Cloud + Local workspace records with deduplication (zero stale localStorage cache)
  // and strictly exclude any permanently deleted form IDs across cloud, server, and local tombstones.
  const matchedItems = useMemo(() => {
    if (!submittedQuery) return [];
    const effectiveDeleted = new Set<string>([
      ...deletedFormIds,
      ...loadPermanentDeletedFormIds(),
    ]);
    return mergeStudentPortalItems(cloudItems, localMatchedItems).filter(
      (item) => !effectiveDeleted.has(item.formId)
    );
  }, [submittedQuery, cloudItems, localMatchedItems, deletedFormIds]);

  const summary = useMemo(() => computeStudentPortalSummary(matchedItems), [matchedItems]);

  const filteredItems = useMemo(() => {
    if (activeTab === 'all') return matchedItems;
    if (activeTab === 'passes') return matchedItems;
    if (activeTab === 'attendance') return matchedItems;
    if (activeTab === 'payments') return matchedItems.filter((i) => i.payment.feeRequired);
    if (activeTab === 'certificates') return matchedItems.filter((i) => i.certificate.enabled);
    return matchedItems;
  }, [matchedItems, activeTab]);

  // Close QR modal on Escape key
  useEffect(() => {
    if (!qrModalItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQrModalItem(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [qrModalItem]);

  // Generate crisp QR image whenever QR Entry Pass modal opens
  useEffect(() => {
    let active = true;
    if (!qrModalItem) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(qrModalItem.verificationUrl, {
      width: 512,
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
  }, [qrModalItem]);

  const handleLookupSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateStudentLookupQuery(queryInput);
    if (!validation.valid) {
      setQueryError(validation.error || 'Enter a valid Registration No or Email.');
      return;
    }
    setQueryError(null);
    setSubmittedQuery(queryInput.trim());
    setActiveTab('all');
  };

  const handleClearSearch = () => {
    clearStudentPortalCache();
    setQueryInput('');
    setSubmittedQuery('');
    setQueryError(null);
    setCloudItems([]);
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('q') || url.searchParams.has('reg')) {
        url.searchParams.delete('q');
        url.searchParams.delete('reg');
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // Ignore history errors
    }
  };

  const handleDownloadQrPng = async (item: StudentPortalRegistrationItem) => {
    if (!qrDataUrl) return;
    try {
      const res = await fetch(qrDataUrl);
      const blob = await res.blob();
      const safeReg = (item.regNo || item.verificationCode).replace(/[^a-zA-Z0-9_-]/g, '_');
      await saveOrShareBlob(blob, `QR_Pass_${safeReg}.png`, 'image/png');
      onToast?.('QR Entry Pass saved to your device.', 'success');
    } catch {
      onToast?.('Unable to download QR pass right now.', 'error');
    }
  };

  const handleDownloadCertificate = async (
    item: StudentPortalRegistrationItem,
    format: 'pdf' | 'png'
  ) => {
    if (!item.certificate.canDownload || !item.form.certificateConfig) return;
    const busyKey = `${item.recordId}:${format}`;
    setDownloadingCertId(busyKey);
    try {
      const renderInput = {
        form: item.form,
        record: item.record,
        config: item.form.certificateConfig,
        settings: item.settings as DeptSettings,
      };
      if (format === 'pdf') {
        await downloadCertificatePdf(renderInput);
      } else {
        await downloadCertificatePng(renderInput);
      }
      onToast?.(
        `Personalized certificate (${format.toUpperCase()}) downloaded successfully.`,
        'success'
      );
    } catch (err) {
      onToast?.(
        err instanceof Error ? err.message : 'Unable to generate certificate right now.',
        'error'
      );
    } finally {
      setDownloadingCertId(null);
    }
  };

  const handleDownloadStudentGuidePdf = async () => {
    if (downloadingGuidePdf) return;
    setDownloadingGuidePdf(true);
    try {
      const isValidPdfBytes = (bytes: Uint8Array): boolean =>
        bytes.length > 100 &&
        bytes[0] === 0x25 && // %
        bytes[1] === 0x50 && // P
        bytes[2] === 0x44 && // D
        bytes[3] === 0x46 && // F
        bytes[4] === 0x2d;   // -

      const decodeBase64ToBytes = (b64: string): Uint8Array => {
        const binary = atob(b64);
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          out[i] = binary.charCodeAt(i);
        }
        return out;
      };

      let verifiedBytes: Uint8Array | null = null;

      // Strategy 1: JSON base64 endpoint (immune to iframe/proxy binary corruption)
      try {
        const res = await fetch('/api/student-guide-pdf?format=base64', {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
          const payload = (await res.json()) as { ok?: boolean; base64?: string };
          if (payload?.ok && typeof payload.base64 === 'string' && payload.base64.length > 100) {
            const candidate = decodeBase64ToBytes(payload.base64);
            if (isValidPdfBytes(candidate)) {
              verifiedBytes = candidate;
            }
          }
        }
      } catch {
        // Fall through to binary static/API fetch
      }

      // Strategy 2 & 3: Direct binary PDF fetch (works on both static hosting and Express)
      if (!verifiedBytes) {
        for (const endpoint of ['/UETMEvents_Student_Portal_Guide.pdf', '/api/student-guide-pdf']) {
          try {
            const res = await fetch(endpoint, {
              credentials: 'same-origin',
              cache: 'no-store',
            });
            if (!res.ok) continue;
            const candidate = new Uint8Array(await res.arrayBuffer());
            if (isValidPdfBytes(candidate)) {
              verifiedBytes = candidate;
              break;
            }
          } catch {
            // Try next fallback endpoint
          }
        }
      }

      if (!verifiedBytes) {
        throw new Error('Could not verify the Student Guide PDF right now. Please refresh and try again.');
      }

      const pdfBlob = new Blob([verifiedBytes.slice()], { type: 'application/pdf' });
      const outcome = await saveOrShareBlob(
        pdfBlob,
        'UETMEvents_Student_Portal_Guide.pdf',
        'UETMEvents Student Portal Guide'
      );
      onToast?.(
        outcome === 'shared'
          ? 'Student Guide PDF ready to save or share.'
          : 'Student Guide PDF downloaded successfully.',
        'success'
      );
    } catch (err) {
      onToast?.(
        err instanceof Error ? err.message : 'Unable to download Student Guide PDF right now.',
        'error'
      );
    } finally {
      setDownloadingGuidePdf(false);
    }
  };

  // Suggest one quick sample Registration No if local workspace has sample data and user hasn't searched yet
  const sampleHintReg = useMemo(() => {
    for (const src of sources) {
      for (const rec of src.records) {
        if (rec.isSample && rec.data.regNo) return rec.data.regNo;
      }
    }
    return '';
  }, [sources]);

  const buildAskOrganizerHref = (item: StudentPortalRegistrationItem): string => {
    const params = new URLSearchParams();
    params.set('query', item.formId);
    if (item.workspaceId) params.set('org', item.workspaceId);
    if (item.studentName) params.set('name', item.studentName);
    return `/?${params.toString()}`;
  };

  const waitingForFirstCloudLookup =
    Boolean(submittedQuery) &&
    matchedItems.length === 0 &&
    (isLoadingSources ||
      (!isOffline && !firebaseAuthReady) ||
      cloudLoading ||
      (!isOffline && cloudCheckedQuery !== activeLookupKey));

  const feeCount = useMemo(
    () => matchedItems.filter((i) => i.payment.feeRequired).length,
    [matchedItems]
  );
  const certCount = useMemo(
    () => matchedItems.filter((i) => i.certificate.enabled).length,
    [matchedItems]
  );

  return (
    <div
      data-testid="student-self-service-portal"
      className="min-h-screen bg-[#F4F7FB] text-slate-900 flex flex-col"
    >
      {/* Top Institutional Navigation Bar */}
      <header className="relative z-20 bg-white border-b border-slate-200/90">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl border border-slate-200 bg-white p-1 flex items-center justify-center shrink-0">
              {universityLogoUrl ? (
                <img
                  src={universityLogoUrl}
                  alt={`${universityName} emblem`}
                  className="w-full h-full object-contain"
                />
              ) : (
                <GraduationCap className="w-5 h-5 text-[var(--brand-primary)]" />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-[10.5px] font-bold uppercase tracking-[0.08em] text-[var(--brand-primary)] truncate">
                {universityName}
              </p>
              <p className="font-display text-sm sm:text-base font-extrabold text-slate-900 truncate leading-tight">
                <span className="sm:hidden">Student Portal</span>
                <span className="hidden sm:inline">{appShortName} · Student Self-Service Portal</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isOffline && (
              <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200/90 px-2.5 py-1 rounded-lg">
                <WifiOff className="w-3.5 h-3.5 shrink-0" />
                Offline Mode
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleDownloadStudentGuidePdf()}
              disabled={downloadingGuidePdf}
              data-testid="student-portal-guide-pdf-btn"
              className="min-h-[38px] px-3 sm:px-3.5 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/80 hover:bg-[var(--brand-soft-bg)] disabled:opacity-60 text-xs font-semibold text-[var(--brand-primary)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              title="Download step-by-step illustrated Student Portal Guide (PDF)"
            >
              {downloadingGuidePdf ? (
                <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="sm:hidden">{downloadingGuidePdf ? 'Saving…' : 'Guide PDF'}</span>
              <span className="hidden sm:inline">
                {downloadingGuidePdf ? 'Preparing PDF…' : 'Student Guide (PDF)'}
              </span>
            </button>
            {onExitToLogin && (
              <button
                type="button"
                data-testid="student-portal-back-login-btn"
                onClick={onExitToLogin}
                className="min-h-[38px] px-3 sm:px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                <span className="sm:hidden">Login</span>
                <span className="hidden sm:inline">Admin &amp; Staff Login</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {/* Hero Lookup Sanctuary */}
        <section className="rounded-[24px] bg-luminous-banner border border-[var(--brand-border)]/80 p-5 sm:p-7 shadow-[0_8px_28px_-14px_rgba(15,23,42,0.12)]">
          <div className="max-w-2xl space-y-2">
            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--brand-text-on-soft)] inline-flex items-center gap-1.5">
              <GraduationCap className="w-3.5 h-3.5" />
              One-Tap Student Hub
            </p>
            <h1 className="font-display text-xl sm:text-2xl font-extrabold text-slate-950 tracking-tight text-balance">
              Check Registrations, QR Entry Passes, Attendance &amp; Certificates
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Enter your exact Registration Number, Email, Phone Number, or Pass ID to view your personal registrations, QR passes, attendance, and certificates. Name-based search is disabled to protect student privacy.
            </p>
          </div>

          <form
            onSubmit={handleLookupSubmit}
            className="mt-5 flex flex-col sm:flex-row gap-2.5"
            noValidate
          >
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                autoComplete="off"
                data-testid="student-portal-search-input"
                value={queryInput}
                onChange={(e) => {
                  setQueryInput(e.target.value);
                  if (queryError) setQueryError(null);
                }}
                placeholder="Registration No (e.g. 23mdbcs468), Email, Phone (03… or +923…), or Pass ID…"
                aria-label="Student Registration Number, Email, Phone Number, or Pass ID"
                className="w-full min-h-[46px] pl-10 pr-10 rounded-xl border border-slate-300/90 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-primary)]/15"
              />
              {queryInput && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="Clear lookup input"
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <button
              type="submit"
              data-testid="student-portal-lookup-btn"
              disabled={cloudLoading}
              className="min-h-[46px] px-6 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-75 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm whitespace-nowrap shrink-0 transition-colors"
            >
              {cloudLoading ? (
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              ) : (
                <Search className="w-4 h-4 shrink-0" />
              )}
              {cloudLoading ? 'Searching…' : 'Find My Records'}
            </button>
          </form>

          {queryError && (
            <p
              role="alert"
              className="mt-2.5 text-xs font-semibold text-rose-700 flex items-center gap-1.5"
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              {queryError}
            </p>
          )}

          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              Privacy-Protected Live Lookup · Search by Reg No, Email, Phone (03… / +923…), or Pass ID
            </span>
            {sampleHintReg && !submittedQuery && (
              <button
                type="button"
                data-testid="student-portal-try-sample-btn"
                onClick={() => {
                  setQueryInput(sampleHintReg);
                  setSubmittedQuery(sampleHintReg);
                  setQueryError(null);
                }}
                className="font-semibold text-[var(--brand-primary)] hover:underline whitespace-nowrap"
              >
                Try sample ID: <span className="font-mono-tabular">{sampleHintReg}</span>
              </button>
            )}
          </div>
        </section>

        {/* Quick-Start Guide Strip (Visible Before Searching so the Portal Never Looks Blank) */}
        {!submittedQuery && (
          <section
            aria-label="How to use the Student Self-Service Portal"
            data-testid="student-portal-welcome-guide"
            className="grid grid-cols-1 sm:grid-cols-3 gap-3.5"
          >
            <div className="rounded-2xl bg-white border border-slate-200/90 p-4 shadow-2xs space-y-1.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--brand-soft-bg)] text-[var(--brand-primary)] flex items-center justify-center">
                <Search className="w-4 h-4" />
              </div>
              <h2 className="font-display text-sm font-bold text-slate-900">
                1. Lookup Your Profile
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Enter your Registration No., Email, Phone Number, or Pass ID above. Private contact details remain hidden on screen.
              </p>
            </div>

            <div className="rounded-2xl bg-white border border-slate-200/90 p-4 shadow-2xs space-y-1.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--brand-soft-bg)] text-[var(--brand-primary)] flex items-center justify-center">
                <QrCode className="w-4 h-4" />
              </div>
              <h2 className="font-display text-sm font-bold text-slate-900">
                2. Gate QR &amp; Attendance
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Open your full-screen Gate Entry QR pass, save it offline for check-in, and track session attendance in real time.
              </p>
            </div>

            <div className="rounded-2xl bg-white border border-slate-200/90 p-4 shadow-2xs space-y-1.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--brand-soft-bg)] text-[var(--brand-primary)] flex items-center justify-center">
                <Award className="w-4 h-4" />
              </div>
              <h2 className="font-display text-sm font-bold text-slate-900">
                3. Receipts &amp; Certificates
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Check fee receipt status, message event organizers directly, and download verified certificates in PDF or PNG.
              </p>
            </div>
          </section>
        )}

        {/* Cloud Searching State */}
        {waitingForFirstCloudLookup && (
          <section
            data-testid="student-portal-loading"
            className="rounded-2xl bg-white border border-slate-200 p-8 text-center space-y-2.5"
          >
            <Loader2 className="w-7 h-7 text-[var(--brand-primary)] animate-spin mx-auto" />
            <h2 className="text-sm font-bold text-slate-900">
              Searching university cloud records…
            </h2>
            <p className="text-xs text-slate-500">
              Checking verified registrations and QR passes for &ldquo;{submittedQuery}&rdquo;
            </p>
          </section>
        )}

        {/* Lookup Empty State */}
        {submittedQuery && !waitingForFirstCloudLookup && !summary && (
          <section
            data-testid="student-portal-empty"
            className="rounded-2xl bg-white border border-slate-200 p-8 text-center space-y-2.5"
          >
            {isOffline ? (
              <CloudOff className="w-8 h-8 text-amber-500 mx-auto" />
            ) : (
              <AlertCircle className="w-8 h-8 text-slate-400 mx-auto" />
            )}
            <h2 className="text-base font-bold text-slate-900">
              No Registrations Found for &ldquo;{submittedQuery}&rdquo;
            </h2>
            <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              {isOffline
                ? 'You are currently offline and no pass for this ID is saved on this device yet. Connect once to sync your records for offline access.'
                : 'Double-check your exact Registration Number, Email, Phone/WhatsApp, or Pass ID used on the form. For existing cloud registrations, ask your coordinator to sign in once or tap Sync Cloud so all departments are published to the Student Portal.'}
            </p>
          </section>
        )}

        {summary && (
          <div data-testid="student-portal-results" className="space-y-5">
            {/* Student Profile Summary + 4 KPI Strip */}
            <section className="rounded-2xl bg-white border border-slate-200/90 p-5 shadow-2xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--brand-text-on-soft)]">
                    Verified Student Profile
                  </p>
                  <h2 className="font-display text-lg sm:text-xl font-extrabold text-slate-900 mt-0.5 truncate">
                    {summary.studentName}
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    {summary.regNo && (
                      <span className="font-mono-tabular font-semibold text-slate-800">
                        {summary.regNo}
                      </span>
                    )}
                    {summary.department && (
                      <>
                        {summary.regNo && <span aria-hidden="true" className="text-slate-400">·</span>}
                        <span>{summary.department}</span>
                      </>
                    )}
                    {summary.semester && (
                      <>
                        {(summary.regNo || summary.department) && (
                          <span aria-hidden="true" className="text-slate-400">·</span>
                        )}
                        <span>{summary.semester}</span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-slate-100">
                <div className="rounded-xl bg-slate-50/80 border border-slate-200/70 p-3.5">
                  <p className="text-[11px] font-semibold text-slate-500">Registered Events</p>
                  <p className="text-2xl font-bold text-slate-900 font-mono-tabular mt-1">
                    {summary.totalEvents}
                  </p>
                  <p className="text-[11px] text-emerald-700 font-medium mt-0.5">
                    {summary.verifiedCount} verified
                  </p>
                </div>

                <div className="rounded-xl bg-slate-50/80 border border-slate-200/70 p-3.5">
                  <p className="text-[11px] font-semibold text-slate-500">Overall Attendance</p>
                  <p className="text-2xl font-bold text-slate-900 font-mono-tabular mt-1">
                    {summary.overallAttendancePct}%
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">Across registered events</p>
                </div>

                <div className="rounded-xl bg-slate-50/80 border border-slate-200/70 p-3.5">
                  <p className="text-[11px] font-semibold text-slate-500">Certificates Ready</p>
                  <p className="text-2xl font-bold text-emerald-700 font-mono-tabular mt-1">
                    {summary.certificatesReadyCount}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">Instant PDF &amp; PNG</p>
                </div>

                <div className="rounded-xl bg-slate-50/80 border border-slate-200/70 p-3.5">
                  <p className="text-[11px] font-semibold text-slate-500">Fee Receipts</p>
                  <p className="text-2xl font-bold text-slate-900 font-mono-tabular mt-1">
                    {summary.feesPaidCount}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {summary.feesPendingCount > 0
                      ? `${summary.feesPendingCount} pending payment`
                      : 'All dues clear'}
                  </p>
                </div>
              </div>
            </section>

            {/* Section Filter Tabs */}
            <div
              role="tablist"
              aria-label="Student registration sections"
              className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto"
            >
              {(
                [
                  { id: 'all', label: `All Events (${matchedItems.length})` },
                  { id: 'passes', label: `QR Passes (${matchedItems.length})` },
                  { id: 'attendance', label: 'Attendance & Sessions' },
                  { id: 'payments', label: `Fees & Receipts (${feeCount})` },
                  { id: 'certificates', label: `Certificates (${certCount})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  data-testid={`student-tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                    activeTab === tab.id
                      ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Event Registration Cards (View Adapts Cleanly Per Active Tab) */}
            {filteredItems.length === 0 ? (
              <div className="rounded-2xl bg-white border border-slate-200 p-6 text-center text-xs text-slate-500">
                No records match this filter category.
              </div>
            ) : (
              <div
                data-testid={`student-tab-panel-${activeTab}`}
                className={
                  activeTab === 'passes'
                    ? 'grid grid-cols-1 md:grid-cols-2 gap-4'
                    : 'space-y-4'
                }
              >
                {filteredItems.map((item) => {
                  const statusClass =
                    item.verificationStatus === 'Verified'
                      ? 'text-emerald-700'
                      : item.verificationStatus === 'Flagged'
                        ? 'text-rose-700'
                        : 'text-amber-700';

                  // Focused QR Entry Pass Card for the QR Passes tab
                  if (activeTab === 'passes') {
                    return (
                      <article
                        key={`${item.workspaceId}:${item.recordId}`}
                        data-testid={`student-pass-card-${item.recordId}`}
                        className="rounded-2xl bg-white border border-slate-200/90 overflow-hidden shadow-2xs flex flex-col justify-between"
                      >
                        <div>
                          <div className="h-1.5 bg-[var(--brand-primary)]" />
                          <div className="p-5 space-y-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-[11px] font-semibold text-slate-500 truncate">
                                  {item.portalLabel}
                                </p>
                                <h3 className="font-display text-base font-bold text-slate-900 mt-0.5 leading-snug">
                                  {item.formTitle}
                                </h3>
                              </div>
                              <span className={`text-xs font-bold shrink-0 ${statusClass}`}>
                                {item.verificationStatus}
                              </span>
                            </div>

                            <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3 space-y-1.5 text-xs">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-slate-500">Gate Pass ID</span>
                                <span className="font-mono-tabular font-bold text-slate-900">
                                  {item.verificationCode}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-slate-500">Venue</span>
                                <span className="font-medium text-slate-800 truncate">
                                  {item.venue}
                                </span>
                              </div>
                              {item.deadline && (
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-slate-500">Date / Deadline</span>
                                  <span className="font-mono-tabular text-slate-800">
                                    {item.deadline}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="px-5 pb-5 pt-1 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            data-testid={`student-qr-pass-btn-${item.recordId}`}
                            onClick={() => setQrModalItem(item)}
                            className="flex-1 min-h-[40px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                          >
                            <QrCode className="w-3.5 h-3.5 shrink-0" />
                            Show Full-Screen Gate QR
                          </button>
                          <a
                            href={item.verificationUrl}
                            className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                            Verify
                          </a>
                        </div>
                      </article>
                    );
                  }

                  const showAttendance = activeTab === 'all' || activeTab === 'attendance';
                  const showPayment = activeTab === 'all' || activeTab === 'payments';
                  const showCertificate = activeTab === 'all' || activeTab === 'certificates';

                  return (
                    <article
                      key={`${item.workspaceId}:${item.recordId}`}
                      data-testid={`student-event-card-${item.recordId}`}
                      className="rounded-2xl bg-white border border-slate-200/90 p-5 shadow-2xs space-y-4"
                    >
                      {/* Top Event Header */}
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-medium">
                            <span className={`font-bold ${statusClass}`}>
                              {item.verificationStatus}
                            </span>
                            <span aria-hidden="true" className="text-slate-400">·</span>
                            <span className="text-slate-600">{item.portalLabel}</span>
                            <span aria-hidden="true" className="text-slate-400">·</span>
                            <span className="text-slate-500">{item.category}</span>
                          </div>
                          <h3 className="font-display text-base sm:text-lg font-bold text-slate-900 mt-0.5">
                            {item.formTitle}
                          </h3>
                          <p className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="w-3.5 h-3.5 shrink-0" />
                              {item.venue}
                            </span>
                            {item.deadline && (
                              <span className="inline-flex items-center gap-1 font-mono-tabular">
                                <CalendarDays className="w-3.5 h-3.5 shrink-0" />
                                {item.deadline}
                              </span>
                            )}
                            <span className="font-mono-tabular text-slate-700 font-semibold">
                              Pass ID: {item.verificationCode}
                            </span>
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            data-testid={`student-qr-pass-btn-${item.recordId}`}
                            onClick={() => setQrModalItem(item)}
                            className="min-h-[38px] px-3.5 rounded-xl border border-slate-200 bg-white hover:border-[var(--brand-primary)] hover:text-[var(--brand-primary)] text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <QrCode className="w-3.5 h-3.5 shrink-0" />
                            QR Entry Pass
                          </button>

                          <a
                            href={buildAskOrganizerHref(item)}
                            data-testid={`student-ask-organizer-btn-${item.recordId}`}
                            className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:border-[var(--brand-primary)] hover:text-[var(--brand-primary)] text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                            Ask Organizer
                          </a>

                          {item.certificate.canDownload && (
                            <button
                              type="button"
                              data-testid={`student-cert-pdf-btn-${item.recordId}`}
                              disabled={downloadingCertId === `${item.recordId}:pdf`}
                              onClick={() => void handleDownloadCertificate(item, 'pdf')}
                              className="min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-55 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <Award className="w-3.5 h-3.5 shrink-0" />
                              {downloadingCertId === `${item.recordId}:pdf`
                                ? 'Generating…'
                                : 'Download Certificate'}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Attendance & Multi-Session Eligibility Tracker */}
                      {showAttendance && (
                        <div className="rounded-xl bg-slate-50/80 border border-slate-200/75 p-3.5 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="font-bold text-slate-800 inline-flex items-center gap-1.5">
                              <CheckCircle2
                                className={`w-4 h-4 shrink-0 ${
                                  item.attendance.attendancePct > 0
                                    ? 'text-emerald-600'
                                    : 'text-slate-400'
                                }`}
                              />
                              {item.attendance.isMultiSession
                                ? `Multi-Session Attendance: ${item.attendance.attendedCount}/${item.attendance.totalSessions} (${item.attendance.attendancePct}%)`
                                : item.attendance.attendedCount > 0
                                  ? 'Attendance Marked Present'
                                  : 'Attendance Not Yet Marked'}
                            </span>

                            {item.attendance.isMultiSession && (
                              <span
                                className={`font-semibold ${
                                  item.attendance.eligible ? 'text-emerald-700' : 'text-amber-700'
                                }`}
                              >
                                {item.attendance.eligible
                                  ? `Eligible (≥${item.attendance.thresholdPct}%)`
                                  : `Needs ${item.attendance.remainingNeeded} more for ${item.attendance.thresholdPct}% threshold`}
                              </span>
                            )}
                          </div>

                          {item.attendance.isMultiSession && (
                            <>
                              <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
                                <div
                                  className={`h-full rounded-full transition-all ${
                                    item.attendance.eligible ? 'bg-emerald-600' : 'bg-amber-500'
                                  }`}
                                  style={{ width: `${Math.min(100, item.attendance.attendancePct)}%` }}
                                />
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                                {item.attendance.sessionBreakdown.map((sb) => (
                                  <div
                                    key={sb.session.id}
                                    className="flex items-center justify-between gap-2 rounded-lg bg-white border border-slate-200/80 px-3 py-2 text-xs"
                                  >
                                    <div className="min-w-0">
                                      <p className="font-semibold text-slate-900 truncate">
                                        {sb.session.label}
                                      </p>
                                      <p className="text-[11px] text-slate-500 flex items-center gap-1">
                                        <Clock className="w-3 h-3 shrink-0" />
                                        {formatSessionWindow(sb.session)}
                                      </p>
                                    </div>
                                    <span
                                      className={`text-[11px] font-bold shrink-0 ${
                                        sb.status === 'Present'
                                          ? 'text-emerald-700'
                                          : 'text-slate-400'
                                      }`}
                                    >
                                      {sb.status === 'Present'
                                        ? `Present${
                                            sb.checkedInAt
                                              ? ` · ${new Date(sb.checkedInAt).toLocaleTimeString([], {
                                                  hour: '2-digit',
                                                  minute: '2-digit',
                                                })}`
                                              : ''
                                          }`
                                        : 'Absent'}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </>
                          )}
                        </div>
                      )}

                      {/* Payment & Certificate Status Footer */}
                      {(showPayment || showCertificate) && (
                        <div
                          className={`grid grid-cols-1 ${
                            showPayment && showCertificate ? 'md:grid-cols-2' : ''
                          } gap-3 text-xs`}
                        >
                          {/* Payment Receipt Card */}
                          {showPayment && (
                            <div className="rounded-xl border border-slate-200/80 p-3 flex items-start justify-between gap-2">
                              <div className="flex items-start gap-2 min-w-0">
                                <CreditCard className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                                <div className="min-w-0">
                                  <p className="font-semibold text-slate-800">Fee &amp; Receipt Status</p>
                                  <p className="text-[11px] text-slate-500 mt-0.5">
                                    {!item.payment.feeRequired
                                      ? 'Free Event · No fee required'
                                      : item.payment.status === 'Paid'
                                        ? `Paid ${item.payment.currency} ${item.payment.amountPaid.toLocaleString()}${
                                            item.payment.paymentReference
                                              ? ` · Ref ${item.payment.paymentReference}`
                                              : ''
                                          }`
                                        : item.payment.status === 'Refunded'
                                          ? `Refunded ${item.payment.currency} ${(
                                              item.payment.refundAmount || item.payment.amountPaid
                                            ).toLocaleString()}`
                                          : `Unpaid · Due ${item.payment.currency} ${item.payment.requiredAmount.toLocaleString()}`}
                                  </p>
                                </div>
                              </div>
                              {item.payment.feeRequired && (
                                <span
                                  className={`font-bold shrink-0 ${
                                    item.payment.status === 'Paid'
                                      ? 'text-emerald-700'
                                      : item.payment.status === 'Refunded'
                                        ? 'text-sky-700'
                                        : 'text-amber-700'
                                  }`}
                                >
                                  {item.payment.status}
                                </span>
                              )}
                            </div>
                          )}

                          {/* Certificate Eligibility Status Card */}
                          {showCertificate && (
                            <div className="rounded-xl border border-slate-200/80 p-3 flex items-start justify-between gap-2">
                              <div className="flex items-start gap-2 min-w-0">
                                {item.certificate.canDownload ? (
                                  <Award className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                                ) : (
                                  <Lock className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                                )}
                                <div className="min-w-0">
                                  <p className="font-semibold text-slate-800">Official Certificate</p>
                                  <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                                    {item.certificate.canDownload
                                      ? 'Verified & eligible — ready for instant PDF or PNG download.'
                                      : item.certificate.blockedReason || 'Not yet available.'}
                                  </p>
                                </div>
                              </div>
                              {item.certificate.canDownload && (
                                <button
                                  type="button"
                                  disabled={downloadingCertId === `${item.recordId}:png`}
                                  onClick={() => void handleDownloadCertificate(item, 'png')}
                                  className="text-[11px] font-semibold text-[var(--brand-primary)] hover:underline whitespace-nowrap shrink-0"
                                >
                                  PNG
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>

      <footer className="py-5 border-t border-slate-200/80 bg-white/70">
        <StudioCreditBadge context="form" align="center" />
      </footer>

      {/* QR Entry Pass Modal */}
      {qrModalItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Student QR Entry Pass"
          data-testid="student-qr-pass-modal"
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setQrModalItem(null)}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-[var(--brand-primary)] text-white px-5 py-4 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10.5px] uppercase tracking-wider text-white/80 font-semibold">
                  Official Gate Entry Pass
                </p>
                <p className="text-sm font-bold truncate mt-0.5">{qrModalItem.formTitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setQrModalItem(null)}
                aria-label="Close QR pass"
                className="w-8 h-8 rounded-lg hover:bg-white/15 flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 text-center space-y-4">
              <div>
                <p className="text-base font-extrabold text-slate-900">{qrModalItem.studentName}</p>
                <p className="text-xs text-slate-500 mt-0.5 font-mono-tabular">
                  {qrModalItem.regNo ? `${qrModalItem.regNo} · ` : ''}{qrModalItem.verificationCode}
                </p>
              </div>

              <div className="w-56 h-56 mx-auto rounded-2xl border border-slate-200 bg-white p-3 flex items-center justify-center shadow-2xs">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`QR Pass for ${qrModalItem.studentName}`}
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <QrCode className="w-12 h-12 text-slate-300" />
                )}
              </div>

              <p className="text-[11px] text-slate-500">
                Present this QR code at the event gate for instant attendance check-in.
              </p>

              <button
                type="button"
                onClick={() => void handleDownloadQrPng(qrModalItem)}
                className="w-full min-h-[42px] rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                Save QR Pass to Device
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
