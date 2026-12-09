import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Award,
  Bell,
  Bold,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Eye,
  FileText,
  Image as ImageIcon,
  Inbox,
  Info,
  Link2,
  List,
  Loader2,
  Mail,
  Megaphone,
  MessageCircle,
  Minus,
  Monitor,
  Paperclip,
  Pause,
  Phone,
  Plug,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import type { DeptContact, DeptForm, DeptSettings, FormRecord } from '../types';
import {
  buildBrandedEmailHtml,
  buildPresetEmailTemplate,
  chunkRecipients,
  DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH,
  estimateBase64DecodedBytes,
  hasCustomDepartmentLogo,
  interpolateEmailTokens,
  isValidEmailAddress,
  resolveEmailAudience,
  sanitizeBrevoTags,
  sanitizePublicEmailUrl,
  type BrevoAttachmentInput,
  type EmailAudienceMode,
  type EmailBroadcastPreset,
  type EmailLayoutStyle,
  type EmailRecipientCandidate,
  type EmailStatusFilter,
} from '../utils/brevoEmailEngine';
import {
  auditEmailDeliverability,
  buildPlainTextEmailBody,
  cleanSpammySubject,
  type DeliverabilityFixAction,
} from '../utils/emailDeliverability';
import { buildShareableFormUrl } from '../utils/deptLogic';
import { hasUploadedCertificateTemplate } from '../utils/certificateEngine';
import {
  classifyMailConnectionError,
  DEFAULT_UNIVERSITY_SENDER_EMAIL,
  isNonRetryableMailAuthError,
  VERCEL_MAIL_ENV_TEMPLATE,
} from '../utils/mailTransportConfig';
import {
  buildCertificateAttachmentForRecipient,
  buildVerificationBadgeAttachment,
  createBrevoCampaign,
  fetchBrevoStatus,
  sendBrevoBatchEmails,
  sendBrevoSingleEmail,
  testBrevoConnection,
  type BrevoStatusResponse,
  type MailConnectionTestResponse,
} from '../services/brevoClient';
import {
  buildFormQueryPortalUrl,
  type FormEmailThread,
} from '../utils/formEmailInbox';
import {
  deleteFormEmailThreadFromCloud,
  loadLocalFormEmails,
  saveFormEmailThreadToCloud,
  saveLocalFormEmails,
  subscribeToFormEmails,
  updateFormEmailThreadInCloud,
} from '../services/formEmailSync';
import { FormEmailInboxPanel } from './FormEmailInboxPanel';
import { EmailDeliveryTrackerPanel } from './EmailDeliveryTrackerPanel';

export interface BulkEmailInitialScope {
  mode?: EmailAudienceMode;
  formId?: string;
  preset?: EmailBroadcastPreset;
  selectedRecordIds?: string[];
  nonce?: number;
}

interface BrevoEmailBroadcastHubProps {
  forms: DeptForm[];
  records: FormRecord[];
  contacts: DeptContact[];
  settings: DeptSettings;
  selectedFormId?: string;
  onSelectForm?: (formId: string) => void;
  initialScope?: BulkEmailInitialScope | null;
  externalThreads?: FormEmailThread[];
  onUpsertExternalThread?: (thread: FormEmailThread, isNew?: boolean) => Promise<void> | void;
  onDeleteExternalThread?: (threadId: string) => Promise<void> | void;
  onClearExternalThreads?: (scope: 'sent' | 'resolved' | 'all') => Promise<number | void> | number | void;
  onBrevoStatusChange?: (status: BrevoStatusResponse | null) => void;
  onUpdateRecord?: (recordId: string, patch: Partial<FormRecord>) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const PRESET_OPTIONS: Array<{
  id: EmailBroadcastPreset;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'announcement', label: 'Announcement', subtitle: 'Event / Workshop Update', icon: Megaphone },
  { id: 'verification_badge', label: 'Verification Badge', subtitle: 'QR Pass PNG or Link', icon: QrCode },
  { id: 'certificate', label: 'Certificates', subtitle: 'Personalized PDF + Link', icon: Award },
  { id: 'form_link', label: 'Form Link', subtitle: 'Registration Invite', icon: Link2 },
  { id: 'reminder', label: 'Reminder', subtitle: 'Check-In Notice', icon: Bell },
  { id: 'custom', label: 'Custom Email', subtitle: 'Any Message / File', icon: FileText },
];

const MERGE_TOKENS = [
  '{{Participant Name}}',
  '{{Reg No}}',
  '{{Event Title}}',
  '{{Verification Code}}',
  '{{Verification Link}}',
  '{{Certificate ID}}',
  '{{Form Link}}',
];

export const BrevoEmailBroadcastHub: React.FC<BrevoEmailBroadcastHubProps> = ({
  forms,
  records,
  contacts,
  settings,
  selectedFormId: controlledFormId,
  onSelectForm,
  initialScope,
  externalThreads,
  onUpsertExternalThread,
  onDeleteExternalThread,
  onClearExternalThreads,
  onBrevoStatusChange,
  onUpdateRecord,
  onToast,
}) => {
  // Brevo server connection status & live diagnostics
  const [brevoStatus, setBrevoStatus] = useState<BrevoStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [connectionTest, setConnectionTest] = useState<MailConnectionTestResponse | null>(null);
  const [isTestingConnection, setIsTestingConnection] = useState(false);
  const [showDiagnosticsPanel, setShowDiagnosticsPanel] = useState(false);
  const [lastDispatchError, setLastDispatchError] = useState('');
  const [copiedVercelEnv, setCopiedVercelEnv] = useState(false);
  const [senderName, setSenderName] = useState(settings.departmentName || 'Department Portal');
  const [senderEmail, setSenderEmail] = useState(DEFAULT_UNIVERSITY_SENDER_EMAIL);
  const [replyToEmail, setReplyToEmail] = useState(DEFAULT_UNIVERSITY_SENDER_EMAIL);
  const contactStorageKey = `deptos_email_query_contact_${settings.departmentId || settings.departmentName || 'primary'}`;
  const [queryPhone, setQueryPhone] = useState<string>(() => {
    try {
      const saved = window.localStorage.getItem(contactStorageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as { phone?: string };
        return typeof parsed.phone === 'string' ? parsed.phone : '';
      }
    } catch {
      // Ignore storage read errors
    }
    return '';
  });
  const [queryWhatsApp, setQueryWhatsApp] = useState<string>(() => {
    try {
      const saved = window.localStorage.getItem(contactStorageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as { whatsapp?: string };
        return typeof parsed.whatsapp === 'string' ? parsed.whatsapp : '';
      }
    } catch {
      // Ignore storage read errors
    }
    return '';
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(
        contactStorageKey,
        JSON.stringify({ phone: queryPhone.trim(), whatsapp: queryWhatsApp.trim() })
      );
    } catch {
      // Non-blocking
    }
  }, [contactStorageKey, queryPhone, queryWhatsApp]);

  // Audience targeting state (synced with global selected form when provided)
  const [audienceMode, setAudienceMode] = useState<EmailAudienceMode>(
    forms.length > 0 ? 'specific_form' : 'all_participants'
  );
  const [internalSelectedFormId, setInternalSelectedFormId] = useState<string>(
    controlledFormId || forms[0]?.id || ''
  );
  const selectedFormId =
    controlledFormId && forms.some((f) => f.id === controlledFormId)
      ? controlledFormId
      : internalSelectedFormId;
  const setSelectedFormId = useCallback(
    (nextId: string) => {
      setInternalSelectedFormId(nextId);
      if (nextId && onSelectForm) {
        onSelectForm(nextId);
      }
    },
    [onSelectForm]
  );
  useEffect(() => {
    if (controlledFormId && forms.some((f) => f.id === controlledFormId)) {
      setInternalSelectedFormId(controlledFormId);
    }
  }, [controlledFormId, forms]);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<EmailStatusFilter>('all');
  const [audienceSearch, setAudienceSearch] = useState('');
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set());
  const [lockedRecordIds, setLockedRecordIds] = useState<Set<string> | null>(null);

  // Composer state
  const [preset, setPreset] = useState<EmailBroadcastPreset>('announcement');
  const [emailLayout, setEmailLayout] = useState<EmailLayoutStyle>('executive');
  const [emailCategoryLabel, setEmailCategoryLabel] = useState('Official Announcement');
  const [subject, setSubject] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [ctaLabel, setCtaLabel] = useState('');
  const [ctaUrl, setCtaUrl] = useState('');
  const [bannerImageUrl, setBannerImageUrl] = useState('');
  const [includeVerificationBox, setIncludeVerificationBox] = useState(false);
  const [includeSummaryCard, setIncludeSummaryCard] = useState(true);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Personalized & shared attachments
  const [attachVerificationBadge, setAttachVerificationBadge] = useState(false);
  const [attachCertificatePdf, setAttachCertificatePdf] = useState(false);
  const [sharedAttachment, setSharedAttachment] = useState<BrevoAttachmentInput | null>(null);

  // Preview & campaign mode
  const [composerTab, setComposerTab] = useState<'compose' | 'preview'>('compose');
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [previewRecipientId, setPreviewRecipientId] = useState<string>('');
  const [showCampaignScheduler, setShowCampaignScheduler] = useState(false);
  const [campaignName, setCampaignName] = useState('');
  const [campaignScheduledAt, setCampaignScheduledAt] = useState('');
  const [campaignSending, setCampaignSending] = useState(false);

  // Live batch send progress state
  const [isSending, setIsSending] = useState(false);
  const pauseRequestedRef = useRef(false);
  const [progressTotal, setProgressTotal] = useState(0);
  const [progressProcessed, setProgressProcessed] = useState(0);
  const [sentIds, setSentIds] = useState<Set<string>>(() => new Set());
  const [failedMap, setFailedMap] = useState<Record<string, string>>({});
  const [lastSummary, setLastSummary] = useState<{
    sent: number;
    failed: number;
    retried?: number;
    mode: string;
  } | null>(null);
  const [dispatchStatusNote, setDispatchStatusNote] = useState('');
  const [showReadinessDetails, setShowReadinessDetails] = useState(true);

  // Quick 1-click test email state
  const [showTestEmailBox, setShowTestEmailBox] = useState(false);
  const [testRecipientEmail, setTestRecipientEmail] = useState('');
  const [sendingTestEmail, setSendingTestEmail] = useState(false);

  // Top-level studio mode: Broadcast Composer | Per-Form Email History & Queries | Live Delivery Tracker
  const [hubView, setHubView] = useState<'compose' | 'inbox' | 'tracker'>('compose');
  const workspaceScopeId = settings.departmentId || 'primary';
  const hasExternalThreads = Array.isArray(externalThreads);
  const [internalFormEmailThreads, setInternalFormEmailThreads] = useState<FormEmailThread[]>(() =>
    hasExternalThreads ? [] : loadLocalFormEmails(workspaceScopeId)
  );
  const formEmailThreads = hasExternalThreads ? externalThreads : internalFormEmailThreads;

  const validFormIdSet = useMemo(() => new Set(forms.map((f) => f.id)), [forms]);

  useEffect(() => {
    if (hasExternalThreads) return;
    setInternalFormEmailThreads(loadLocalFormEmails(workspaceScopeId));
  }, [hasExternalThreads, workspaceScopeId]);

  useEffect(() => {
    if (hasExternalThreads) return;
    const unsub = subscribeToFormEmails(validFormIdSet, workspaceScopeId, (cloudThreads) => {
      setInternalFormEmailThreads((prevLocal) => {
        const mergedMap = new Map<string, FormEmailThread>();
        for (const t of prevLocal) mergedMap.set(t.id, t);
        for (const t of cloudThreads) mergedMap.set(t.id, t);
        const merged = Array.from(mergedMap.values()).sort((a, b) =>
          b.updatedAt.localeCompare(a.updatedAt)
        );
        saveLocalFormEmails(merged, workspaceScopeId);
        return merged;
      });
    });
    return () => unsub();
  }, [hasExternalThreads, validFormIdSet, workspaceScopeId]);

  const upsertFormEmailThread = useCallback(
    async (thread: FormEmailThread, isNew = false) => {
      if (onUpsertExternalThread) {
        await onUpsertExternalThread(thread, isNew);
        return;
      }
      setInternalFormEmailThreads((prev) => {
        const next = [thread, ...prev.filter((t) => t.id !== thread.id)].sort((a, b) =>
          b.updatedAt.localeCompare(a.updatedAt)
        );
        saveLocalFormEmails(next, workspaceScopeId);
        return next;
      });
      if (isNew) {
        await saveFormEmailThreadToCloud(thread);
      } else {
        const updated = await updateFormEmailThreadInCloud(thread);
        if (!updated) {
          await saveFormEmailThreadToCloud(thread);
        }
      }
    },
    [onUpsertExternalThread, workspaceScopeId]
  );

  const deleteFormEmailThread = useCallback(
    async (threadId: string) => {
      if (onDeleteExternalThread) {
        await onDeleteExternalThread(threadId);
        return;
      }
      setInternalFormEmailThreads((prev) => {
        const next = prev.filter((t) => t.id !== threadId);
        saveLocalFormEmails(next, workspaceScopeId);
        return next;
      });
      await deleteFormEmailThreadFromCloud(threadId);
    },
    [onDeleteExternalThread, workspaceScopeId]
  );

  const clearFormEmailThreads = useCallback(
    async (scope: 'sent' | 'resolved' | 'all') => {
      if (onClearExternalThreads) {
        return await onClearExternalThreads(scope);
      }
      const toRemove = internalFormEmailThreads.filter((t) => {
        if (scope === 'all') return true;
        if (scope === 'sent') return t.direction === 'outbound';
        return t.direction === 'inbound' && t.status === 'resolved';
      });
      const removeIds = new Set(toRemove.map((t) => t.id));
      const remaining = internalFormEmailThreads.filter((t) => !removeIds.has(t.id));
      setInternalFormEmailThreads(remaining);
      saveLocalFormEmails(remaining, workspaceScopeId);
      await Promise.allSettled(toRemove.map((t) => deleteFormEmailThreadFromCloud(t.id)));
      return toRemove.length;
    },
    [internalFormEmailThreads, onClearExternalThreads, workspaceScopeId]
  );

  const openQueryCount = useMemo(
    () => formEmailThreads.filter((t) => t.direction === 'inbound' && t.status !== 'resolved').length,
    [formEmailThreads]
  );

  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  // Preload active email header logo (department logo if assigned/uploaded, else University Logo)
  // into a base64 data URI so the sandboxed srcDoc preview iframe renders instantaneously with zero cookie issues.
  const [previewLogoDataUri, setPreviewLogoDataUri] = useState<string>('');
  useEffect(() => {
    const isUniversityCentral = settings.departmentId === 'uni-central';
    const rawDeptLogo = (settings.logoDataUrl || '').trim();
    const rawUniLogo = (settings.universityLogoDataUrl || DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH).trim();
    const rawLogo =
      !isUniversityCentral && hasCustomDepartmentLogo(rawDeptLogo) && rawDeptLogo !== rawUniLogo
        ? rawDeptLogo
        : rawUniLogo;

    if (!rawLogo) {
      setPreviewLogoDataUri('');
      return;
    }
    if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(rawLogo)) {
      setPreviewLogoDataUri(rawLogo);
      return;
    }
    if (!rawLogo.startsWith('/') || rawLogo.startsWith('//') || rawLogo.includes('..')) {
      setPreviewLogoDataUri('');
      return;
    }
    let cancelled = false;
    (async () => {
      const candidates =
        rawLogo === DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH
          ? [DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH]
          : [rawLogo, DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH];
      for (const pathCandidate of candidates) {
        try {
          const res = await fetch(pathCandidate, { credentials: 'same-origin' });
          if (!res.ok) continue;
          const blob = await res.blob();
          if (!blob.type.startsWith('image/') || blob.type.includes('svg')) continue;
          const dataUrl = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
            reader.onerror = () => resolve('');
            reader.readAsDataURL(blob);
          });
          if (!cancelled && dataUrl) {
            setPreviewLogoDataUri(dataUrl);
            return;
          }
        } catch {
          // Try next fallback candidate
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [settings.departmentId, settings.logoDataUrl, settings.universityLogoDataUrl]);

  const activeVerifiedSenders = useMemo(
    () => (brevoStatus?.senders || []).filter((s) => s.active),
    [brevoStatus?.senders]
  );

  const loadBrevoStatus = useCallback(async (force = false) => {
    setLoadingStatus(true);
    const st = await fetchBrevoStatus(force);
    setBrevoStatus(st);
    onBrevoStatusChange?.(st);
    setSenderEmail((prev) => {
      const preferredDefault = st.defaultSenderEmail || DEFAULT_UNIVERSITY_SENDER_EMAIL;
      if (!prev) return preferredDefault;
      const activeEmails = (st.senders || []).filter((s) => s.active).map((s) => s.email.toLowerCase());
      if (activeEmails.length > 0 && !activeEmails.includes(prev.trim().toLowerCase())) {
        return st.defaultSenderEmail || activeEmails[0];
      }
      return prev;
    });
    setSenderName((prev) => prev || st.defaultSenderName || settings.departmentName || 'UETMEvents Portal');
    setReplyToEmail(
      (prev) =>
        prev ||
        st.suggestedReplyTo ||
        st.configuredSenderEmail ||
        DEFAULT_UNIVERSITY_SENDER_EMAIL
    );
    setTestRecipientEmail(
      (prev) =>
        prev ||
        st.suggestedReplyTo ||
        st.configuredSenderEmail ||
        DEFAULT_UNIVERSITY_SENDER_EMAIL
    );
    setLoadingStatus(false);
  }, [onBrevoStatusChange, settings.departmentName]);

  useEffect(() => {
    void loadBrevoStatus(false);
  }, [loadBrevoStatus]);

  const handleRunConnectionTest = useCallback(async () => {
    setIsTestingConnection(true);
    setShowDiagnosticsPanel(true);
    try {
      const result = await testBrevoConnection();
      setConnectionTest(result);
      if (result.ok) {
        setLastDispatchError('');
        void loadBrevoStatus(true);
        if (result.overallStatus === 'degraded_failover') {
          onToast(
            `Running on auto-failover via ${result.activeRoute === 'api' ? 'REST API v3' : 'SMTP Relay'}. Review guided fix below to restore full dual-channel backup.`,
            'warning'
          );
        } else {
          onToast(
            result.failoverAvailable
              ? 'Both REST API v3 and SMTP Relay verified. Automatic failover is active.'
              : `${result.activeRoute === 'api' ? 'REST API v3' : 'SMTP Relay'} verified and ready to send.`,
            'success'
          );
        }
      } else {
        onToast(
          result.primaryGuidance?.headline ||
            result.error ||
            'Mail connection blocked. Follow the guided fix steps below.',
          'error'
        );
      }
    } finally {
      setIsTestingConnection(false);
    }
  }, [loadBrevoStatus, onToast]);

  const handleCopyVercelEnvTemplate = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(VERCEL_MAIL_ENV_TEMPLATE);
      setCopiedVercelEnv(true);
      onToast(
        'Copied Vercel .env template (with blank key slots). Paste in Vercel → Settings → Environment Variables → Import .env.',
        'success'
      );
      window.setTimeout(() => setCopiedVercelEnv(false), 2400);
    } catch {
      onToast('Could not access clipboard. Check .env.example in the repository.', 'warning');
    }
  }, [onToast]);

  const activeDispatchGuidance = useMemo(() => {
    if (connectionTest?.primaryGuidance) {
      return connectionTest.primaryGuidance;
    }
    if (lastDispatchError && isNonRetryableMailAuthError(lastDispatchError)) {
      const classified = classifyMailConnectionError(lastDispatchError, 'smtp');
      return {
        channel: classified.code === 'rest_ip_blocked' ? ('api' as const) : ('smtp' as const),
        ...classified,
      };
    }
    return null;
  }, [connectionTest?.primaryGuidance, lastDispatchError]);

  // Apply external navigation scope (e.g. from RecordsView "Email Participants")
  useEffect(() => {
    if (!initialScope) return;
    if (initialScope.mode) setAudienceMode(initialScope.mode);
    if (initialScope.formId) setSelectedFormId(initialScope.formId);
    if (initialScope.selectedRecordIds && initialScope.selectedRecordIds.length > 0) {
      setLockedRecordIds(new Set(initialScope.selectedRecordIds));
    } else {
      setLockedRecordIds(null);
    }
    if (initialScope.preset) {
      applyPreset(initialScope.preset, initialScope.formId || selectedFormId);
    }
    setExcludedIds(new Set());
  }, [initialScope?.nonce]);

  // Ensure selectedFormId stays valid
  useEffect(() => {
    if (forms.length > 0 && !forms.some((f) => f.id === selectedFormId)) {
      setSelectedFormId(forms[0].id);
    }
  }, [forms, selectedFormId]);

  const activeForm = useMemo(
    () => forms.find((f) => f.id === selectedFormId) || forms[0],
    [forms, selectedFormId]
  );

  const formCategories = useMemo(() => {
    const set = new Set<string>();
    forms.forEach((f) => set.add(f.category || 'General'));
    return ['All', ...Array.from(set).sort()];
  }, [forms]);

  const applyPreset = useCallback(
    (nextPreset: EmailBroadcastPreset, targetFormId?: string) => {
      setPreset(nextPreset);
      const formObj = forms.find((f) => f.id === (targetFormId || selectedFormId)) || forms[0];
      const formUrl = formObj ? buildShareableFormUrl(formObj.id, origin) : '';
      const tpl = buildPresetEmailTemplate({
        preset: nextPreset,
        form: formObj,
        settings,
        formUrl,
      });
      setSubject(tpl.subject);
      setBodyText(tpl.body);
      setCtaLabel(tpl.ctaLabel);
      setCtaUrl(tpl.ctaUrl);
      setIncludeVerificationBox(tpl.includeVerificationBox);
      setIncludeSummaryCard(tpl.includeSummaryCard);
      setEmailCategoryLabel(tpl.categoryLabel);
      setAttachVerificationBadge(nextPreset === 'verification_badge');
      setAttachCertificatePdf(nextPreset === 'certificate');
      if (nextPreset === 'certificate') {
        const hasPendingCert = records.some(
          (r) =>
            (!formObj || audienceMode !== 'specific_form' || r.formId === formObj.id) &&
            r.certificateStatus !== 'Sent'
        );
        setStatusFilter(hasPendingCert ? 'cert_pending' : 'all');
      } else if (statusFilter === 'cert_pending') {
        setStatusFilter('all');
      }
    },
    [audienceMode, forms, origin, records, selectedFormId, settings, statusFilter]
  );

  // Initialize default announcement template on first mount
  useEffect(() => {
    if (!subject && !bodyText) {
      applyPreset('announcement');
    }
  }, []);

  // Resolve targeted audience
  const audience = useMemo(
    () =>
      resolveEmailAudience({
        mode: audienceMode,
        forms,
        records,
        contacts,
        settings,
        formId: audienceMode === 'specific_form' ? selectedFormId : undefined,
        category: audienceMode === 'category' ? selectedCategory : undefined,
        statusFilter,
        searchQuery: audienceSearch,
        selectedRecordIds: lockedRecordIds || undefined,
        origin,
      }),
    [
      audienceMode,
      forms,
      records,
      contacts,
      settings,
      selectedFormId,
      selectedCategory,
      statusFilter,
      audienceSearch,
      lockedRecordIds,
      origin,
    ]
  );

  const selectedRecipients = useMemo(
    () => audience.recipients.filter((r) => !excludedIds.has(r.id)),
    [audience.recipients, excludedIds]
  );

  const certReadyRecipientCount = useMemo(
    () =>
      selectedRecipients.filter(
        (r) => r.form && hasUploadedCertificateTemplate(r.form.certificateConfig, r.form.id)
      ).length,
    [selectedRecipients]
  );

  const previewRecipient: EmailRecipientCandidate = useMemo(() => {
    const found =
      audience.recipients.find((r) => r.id === previewRecipientId) ||
      selectedRecipients[0] ||
      audience.recipients[0];
    if (found) return found;
    return {
      id: 'sample',
      sourceType: 'record',
      email: 'participant@university.edu.pk',
      name: 'Muhammad Abdullah Khan',
      regNo: 'FA22-BCS-014',
      formTitle: activeForm?.title || 'Department Symposium 2026',
      formCategory: activeForm?.category || 'Workshop',
      status: 'Verified',
      certificateId: `${settings.refPrefix || 'DEPT'}-CERT-1024`,
      verificationCode: `${settings.refPrefix || 'DEPT'}-VER-8842`,
      verificationUrl: `${origin || 'https://portal.university.edu'}/?verify=sample`,
      formUrl: activeForm ? buildShareableFormUrl(activeForm.id, origin) : '',
    };
  }, [audience.recipients, previewRecipientId, selectedRecipients, activeForm, settings, origin]);

  const previewPool = selectedRecipients.length > 0 ? selectedRecipients : audience.recipients;

  const previewRecipientIndex = useMemo(() => {
    if (previewPool.length === 0) return -1;
    const idx = previewPool.findIndex((r) => r.id === previewRecipient.id);
    return idx >= 0 ? idx : 0;
  }, [previewPool, previewRecipient.id]);

  const handleCyclePreviewRecipient = (delta: -1 | 1) => {
    if (previewPool.length <= 1) return;
    const cur = previewRecipientIndex >= 0 ? previewRecipientIndex : 0;
    const nextIdx = (cur + delta + previewPool.length) % previewPool.length;
    setPreviewRecipientId(previewPool[nextIdx].id);
  };

  const fallbackFormUrl = useMemo(
    () => (activeForm ? buildShareableFormUrl(activeForm.id, origin) : ''),
    [activeForm, origin]
  );

  const previewSubject = useMemo(
    () => interpolateEmailTokens(subject, previewRecipient, settings, fallbackFormUrl),
    [subject, previewRecipient, settings, fallbackFormUrl]
  );

  const computeExpectedAttachmentNames = useCallback(
    (recipient: EmailRecipientCandidate): string[] => {
      const names: string[] = [];
      const refSlug = (recipient.regNo || recipient.verificationCode || 'Participant')
        .replace(/[^A-Za-z0-9_-]+/g, '_')
        .slice(0, 32);
      if (attachVerificationBadge && recipient.sourceType === 'record') {
        names.push(`QR_Verification_Badge_${refSlug}.png`);
      }
      if (attachCertificatePdf && recipient.sourceType === 'record') {
        names.push(`Official_Certificate_${refSlug}.pdf`);
      }
      if (sharedAttachment?.name) {
        names.push(sharedAttachment.name);
      }
      return names;
    },
    [attachVerificationBadge, attachCertificatePdf, sharedAttachment]
  );

  const buildRecipientEmailHtml = useCallback(
    (params: {
      recipient: EmailRecipientCandidate;
      resolvedSubject: string;
      resolvedBody: string;
      resolvedCtaUrl: string;
      attachmentNames?: string[];
      forDelivery?: boolean;
    }) => {
      const activePresetMeta = PRESET_OPTIONS.find((p) => p.id === preset);
      const targetForm = params.recipient.form || activeForm;
      const isDelivery = params.forDelivery ?? true;
      const queryPortalUrl = targetForm
        ? buildFormQueryPortalUrl({
            origin: origin || 'https://deptos-uetm.vercel.app',
            formId: targetForm.id,
            orgId: settings.departmentId,
            studentName: isDelivery ? params.recipient.name : undefined,
            studentEmail: isDelivery ? params.recipient.email : undefined,
          })
        : '';
      return buildBrandedEmailHtml({
        subject: params.resolvedSubject,
        bodyText: params.resolvedBody,
        settings,
        recipient: params.recipient,
        bannerImageUrl,
        ctaLabel,
        ctaUrl: params.resolvedCtaUrl,
        includeVerificationBox,
        includeSummaryCard,
        subtitle: activePresetMeta?.subtitle || settings.universityName,
        categoryLabel: emailCategoryLabel || activePresetMeta?.label || 'Official Communication',
        layoutStyle: emailLayout,
        eventVenue: targetForm?.venue,
        eventDeadline: targetForm?.deadline,
        hasCertificateAttachment: attachCertificatePdf && params.recipient.sourceType === 'record',
        hasVerificationBadgeAttachment: attachVerificationBadge && params.recipient.sourceType === 'record',
        attachmentNames: params.attachmentNames ?? computeExpectedAttachmentNames(params.recipient),
        replyToEmail,
        queryPhone,
        queryWhatsApp,
        queryPortalUrl,
        formReferenceId: targetForm?.id,
        origin,
        forDelivery: isDelivery,
        previewLogoDataUri: isDelivery ? undefined : previewLogoDataUri,
      });
    },
    [
      activeForm,
      attachCertificatePdf,
      attachVerificationBadge,
      bannerImageUrl,
      computeExpectedAttachmentNames,
      ctaLabel,
      emailCategoryLabel,
      emailLayout,
      includeSummaryCard,
      includeVerificationBox,
      origin,
      preset,
      previewLogoDataUri,
      queryPhone,
      queryWhatsApp,
      replyToEmail,
      settings,
    ]
  );

  const buildRecipientPlainText = useCallback(
    (params: {
      recipient: EmailRecipientCandidate;
      resolvedSubject: string;
      resolvedBody: string;
      resolvedCtaUrl: string;
      attachmentNames?: string[];
    }) => {
      const targetForm = params.recipient.form || activeForm;
      const queryPortalUrl = targetForm
        ? buildFormQueryPortalUrl({
            origin: origin || 'https://deptos-uetm.vercel.app',
            formId: targetForm.id,
            orgId: settings.departmentId,
            studentName: params.recipient.name,
            studentEmail: params.recipient.email,
          })
        : '';
      return buildPlainTextEmailBody({
        subject: params.resolvedSubject,
        bodyText: params.resolvedBody,
        settings,
        recipient: params.recipient,
        ctaLabel,
        ctaUrl: params.resolvedCtaUrl,
        includeVerificationBox,
        includeSummaryCard,
        eventVenue: targetForm?.venue,
        eventDeadline: targetForm?.deadline,
        attachmentNames: params.attachmentNames ?? computeExpectedAttachmentNames(params.recipient),
        replyToEmail,
        queryPhone,
        queryWhatsApp,
        queryPortalUrl,
        formReferenceId: targetForm?.id,
      });
    },
    [
      activeForm,
      computeExpectedAttachmentNames,
      ctaLabel,
      includeSummaryCard,
      includeVerificationBox,
      origin,
      queryPhone,
      queryWhatsApp,
      replyToEmail,
      settings,
    ]
  );

  const deliverabilityAudit = useMemo(
    () =>
      auditEmailDeliverability({
        senderEmail: senderEmail.trim() || brevoStatus?.defaultSenderEmail || '',
        replyToEmail: replyToEmail.trim(),
        authenticatedDomains: brevoStatus?.authenticatedDomains || [],
        subject,
        bodyText,
        ctaUrl,
        recipients: selectedRecipients,
        skippedNoEmail: audience.skippedNoEmail,
        skippedDuplicateEmail: audience.skippedDuplicateEmail,
        hasSharedAttachment: Boolean(sharedAttachment),
        sharedAttachmentBytes: sharedAttachment
          ? estimateBase64DecodedBytes(sharedAttachment.content)
          : 0,
        hasCertificatePdf: attachCertificatePdf,
        hasVerificationBadge: attachVerificationBadge,
      }),
    [
      senderEmail,
      brevoStatus?.defaultSenderEmail,
      brevoStatus?.authenticatedDomains,
      replyToEmail,
      subject,
      bodyText,
      ctaUrl,
      selectedRecipients,
      audience.skippedNoEmail,
      audience.skippedDuplicateEmail,
      sharedAttachment,
      attachCertificatePdf,
      attachVerificationBadge,
    ]
  );

  const suspectedTypoByRecipientId = useMemo(() => {
    const map = new Map<string, { suggestedEmail: string; reason: string }>();
    for (const item of deliverabilityAudit.suspectedTypos) {
      map.set(item.recipientId, {
        suggestedEmail: item.suggestedEmail,
        reason: item.reason,
      });
    }
    return map;
  }, [deliverabilityAudit.suspectedTypos]);

  const handleDeliverabilityFix = useCallback(
    (action: DeliverabilityFixAction) => {
      if (action === 'align_reply_to') {
        const effectiveSender = senderEmail.trim() || brevoStatus?.defaultSenderEmail || '';
        if (effectiveSender) {
          setReplyToEmail(effectiveSender);
          onToast(`Aligned Reply-To with sender (${effectiveSender}) for stronger Gmail inbox placement.`, 'success');
        }
        return;
      }
      if (action === 'clean_subject') {
        const cleaned = cleanSpammySubject(subject);
        if (cleaned) {
          setSubject(cleaned);
          onToast('Cleaned subject line for better Primary inbox placement.', 'success');
        }
      }
    },
    [brevoStatus?.defaultSenderEmail, onToast, senderEmail, subject]
  );

  const previewAttachmentNames = useMemo(
    () => computeExpectedAttachmentNames(previewRecipient),
    [computeExpectedAttachmentNames, previewRecipient]
  );

  const previewHtml = useMemo(() => {
    const resolvedBody = interpolateEmailTokens(bodyText, previewRecipient, settings, fallbackFormUrl);
    const resolvedCtaUrl = interpolateEmailTokens(ctaUrl, previewRecipient, settings, fallbackFormUrl);
    return buildRecipientEmailHtml({
      recipient: previewRecipient,
      resolvedSubject: previewSubject,
      resolvedBody,
      resolvedCtaUrl,
      attachmentNames: previewAttachmentNames,
      forDelivery: false,
    });
  }, [
    bodyText,
    ctaUrl,
    previewRecipient,
    previewSubject,
    previewAttachmentNames,
    settings,
    fallbackFormUrl,
    buildRecipientEmailHtml,
  ]);

  const toggleRecipient = (id: string) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAllVisible = () => {
    setExcludedIds(new Set());
  };

  const handleClearSelection = () => {
    setExcludedIds(new Set(audience.recipients.map((r) => r.id)));
  };

  const insertAtBodyCursor = (snippet: string) => {
    const el = bodyTextareaRef.current;
    if (!el) {
      setBodyText((prev) => `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}${snippet}`);
      return;
    }
    const start = el.selectionStart ?? bodyText.length;
    const end = el.selectionEnd ?? bodyText.length;
    const next = `${bodyText.slice(0, start)}${snippet}${bodyText.slice(end)}`;
    setBodyText(next);
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + snippet.length;
      el.setSelectionRange(caret, caret);
    });
  };

  const handleInsertToken = (token: string) => {
    insertAtBodyCursor(token);
  };

  const handleInsertStructure = (kind: 'bullets' | 'note' | 'bold' | 'divider') => {
    const el = bodyTextareaRef.current;
    if (kind === 'bold') {
      if (el && el.selectionStart !== el.selectionEnd) {
        const selected = bodyText.slice(el.selectionStart, el.selectionEnd);
        const next = `${bodyText.slice(0, el.selectionStart)}**${selected}**${bodyText.slice(el.selectionEnd)}`;
        setBodyText(next);
        return;
      }
      insertAtBodyCursor('**Important Highlight**');
      return;
    }
    if (kind === 'bullets') {
      insertAtBodyCursor('\n\n**Key Highlights:**\n- First key detail or requirement\n- Second important instruction\n');
      return;
    }
    if (kind === 'note') {
      insertAtBodyCursor('\n\nImportant: Please arrive 15 minutes before the session begins.\n');
      return;
    }
    insertAtBodyCursor('\n\n---\n\n');
  };

  const handleUploadSharedAttachment = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2.5 * 1024 * 1024) {
      onToast(
        'Attachment must be 2.5 MB or smaller for reliable cloud email delivery (especially when combining with certificates or QR badges).',
        'warning'
      );
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const base64 = dataUrl.replace(/^data:[^;]+;base64,/, '');
      if (!base64) {
        onToast('Could not read file attachment.', 'error');
        return;
      }
      setSharedAttachment({ name: file.name, content: base64 });
      onToast(`Attached ${file.name} to broadcast.`, 'success');
    };
    reader.readAsDataURL(file);
  };

  const runBulkSend = async (targets: EmailRecipientCandidate[]) => {
    if (targets.length === 0) {
      onToast('Select at least one recipient with a valid email address.', 'warning');
      return;
    }
    if (!subject.trim() || !bodyText.trim()) {
      onToast('Enter both an email subject and message body before sending.', 'warning');
      return;
    }
    if (!brevoStatus?.configured) {
      onToast('Email delivery service is not configured yet. Contact your system administrator.', 'warning');
      return;
    }

    const senderObj = {
      name: senderName.trim() || settings.departmentName || 'Department Portal',
      email: senderEmail.trim() || brevoStatus.defaultSenderEmail || undefined,
    };
    const replyToObj = isValidEmailAddress(replyToEmail)
      ? { email: replyToEmail.trim(), name: senderObj.name }
      : undefined;

    const needsUniquePerRecipientAttachment =
      (attachVerificationBadge || attachCertificatePdf) &&
      targets.some((t) => t.sourceType === 'record');

    setIsSending(true);
    pauseRequestedRef.current = false;
    setProgressTotal(targets.length);
    setProgressProcessed(0);
    setLastSummary(null);
    setDispatchStatusNote('');

    let sentCount = 0;
    let failedCount = 0;
    let retriedCount = 0;
    const nextFailed: Record<string, string> = {};

    try {
      if (!needsUniquePerRecipientAttachment) {
        // Timeout-safe paced batch mode (8 recipients/chunk + 450ms inter-chunk pacing + auto-retry)
        const chunks = chunkRecipients(targets, 8);
        for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx += 1) {
          if (pauseRequestedRef.current) break;
          const chunk = chunks[chunkIdx];
          setDispatchStatusNote(
            chunks.length > 1
              ? `Paced chunk ${chunkIdx + 1} of ${chunks.length} (${chunk.length} recipients)`
              : `Sending to ${chunk.length} recipient${chunk.length === 1 ? '' : 's'} with plain-text parity`
          );

          const batchFormRef =
            (audienceMode === 'specific_form' ? activeForm?.id : chunk[0]?.formId) || activeForm?.id;

          const versions = chunk.map((recipient) => {
            const sub = interpolateEmailTokens(subject, recipient, settings, fallbackFormUrl);
            const body = interpolateEmailTokens(bodyText, recipient, settings, fallbackFormUrl);
            const resolvedCta = interpolateEmailTokens(ctaUrl, recipient, settings, fallbackFormUrl);
            const attNames = sharedAttachment ? [sharedAttachment.name] : [];
            const html = buildRecipientEmailHtml({
              recipient,
              resolvedSubject: sub,
              resolvedBody: body,
              resolvedCtaUrl: resolvedCta,
              attachmentNames: attNames,
              forDelivery: true,
            });
            const plainText = buildRecipientPlainText({
              recipient,
              resolvedSubject: sub,
              resolvedBody: body,
              resolvedCtaUrl: resolvedCta,
              attachmentNames: attNames,
            });
            return {
              email: recipient.email,
              name: recipient.name,
              subject: sub,
              htmlContent: html,
              textContent: plainText,
            };
          });

          const res = await sendBrevoBatchEmails({
            sender: senderObj,
            replyTo: replyToObj,
            defaultSubject: versions[0].subject,
            defaultHtmlContent: versions[0].htmlContent,
            defaultTextContent: versions[0].textContent,
            formReferenceId: batchFormRef,
            versions,
            attachments: sharedAttachment ? [sharedAttachment] : undefined,
            tags: sanitizeBrevoTags(['uetmevents', preset, activeForm?.category || 'broadcast']),
            onRetry: (attempt) => {
              retriedCount += 1;
              setDispatchStatusNote(
                `Chunk ${chunkIdx + 1}/${chunks.length} — transient delay detected, auto-retrying (attempt ${attempt}/2)…`
              );
            },
          });

          if (res.retried) {
            retriedCount += 1;
          }

          if (Array.isArray(res.results) && res.results.length > 0) {
            const byEmail = new Map(
              res.results.map((item) => [item.email.toLowerCase(), item])
            );
            const succeededInChunk: EmailRecipientCandidate[] = [];
            for (const recipient of chunk) {
              const row = byEmail.get(recipient.email.toLowerCase());
              if (row?.ok) {
                sentCount += 1;
                if (row.retried) retriedCount += 1;
                succeededInChunk.push(recipient);
                if (recipient.record && onUpdateRecord) {
                  onUpdateRecord(recipient.record.id, {
                    lastEmailSentAt: new Date().toISOString(),
                    lastEmailRecipient: recipient.email,
                  });
                }
              } else {
                failedCount += 1;
                nextFailed[recipient.id] =
                  row?.error || res.error || 'Could not deliver to this email address.';
              }
            }
            if (succeededInChunk.length > 0) {
              setSentIds((prev) => {
                const copy = new Set(prev);
                succeededInChunk.forEach((r) => copy.add(r.id));
                return copy;
              });
            }
          } else if (res.ok) {
            sentCount += chunk.length;
            setSentIds((prev) => {
              const copy = new Set(prev);
              chunk.forEach((r) => copy.add(r.id));
              return copy;
            });
            chunk.forEach((recipient) => {
              if (recipient.record && onUpdateRecord) {
                onUpdateRecord(recipient.record.id, {
                  lastEmailSentAt: new Date().toISOString(),
                  lastEmailRecipient: recipient.email,
                });
              }
            });
          } else {
            failedCount += chunk.length;
            chunk.forEach((r) => {
              nextFailed[r.id] = res.error || 'Batch delivery failed';
            });
          }
          setProgressProcessed((prev) => prev + chunk.length);
          if (chunkIdx < chunks.length - 1 && !pauseRequestedRef.current) {
            await new Promise((resolve) => setTimeout(resolve, 450));
          }
        }
      } else {
        // Paced per-recipient attachment mode (350ms pacing + auto-retry on transient drops)
        for (let rIdx = 0; rIdx < targets.length; rIdx += 1) {
          if (pauseRequestedRef.current) break;
          const recipient = targets[rIdx];
          setDispatchStatusNote(`Preparing & sending to ${recipient.name} (${rIdx + 1}/${targets.length})…`);
          try {
            const attachments: BrevoAttachmentInput[] = [];
            if (sharedAttachment) attachments.push(sharedAttachment);

            let certAttached = false;
            if (attachVerificationBadge && recipient.form && recipient.record) {
              const badgeAtt = await buildVerificationBadgeAttachment(
                recipient.form,
                recipient.record,
                settings,
                origin
              );
              attachments.push(badgeAtt);
            }

            if (attachCertificatePdf && recipient.form && recipient.record) {
              const certRes = await buildCertificateAttachmentForRecipient(
                recipient.form,
                recipient.record,
                settings,
                origin
              );
              if (!certRes.ok) {
                throw new Error(certRes.error);
              }
              attachments.push(certRes.attachment);
              certAttached = true;
            }

            const sub = interpolateEmailTokens(subject, recipient, settings, fallbackFormUrl);
            const formRefId = recipient.formId || (audienceMode === 'specific_form' ? activeForm?.id : undefined);
            const body = interpolateEmailTokens(bodyText, recipient, settings, fallbackFormUrl);
            const resolvedCta = interpolateEmailTokens(ctaUrl, recipient, settings, fallbackFormUrl);
            const attNames = attachments.map((a) => a.name);
            const html = buildRecipientEmailHtml({
              recipient,
              resolvedSubject: sub,
              resolvedBody: body,
              resolvedCtaUrl: resolvedCta,
              attachmentNames: attNames,
              forDelivery: true,
            });
            const plainText = buildRecipientPlainText({
              recipient,
              resolvedSubject: sub,
              resolvedBody: body,
              resolvedCtaUrl: resolvedCta,
              attachmentNames: attNames,
            });

            const estimatedPayloadBytes =
              html.length +
              plainText.length +
              attachments.reduce((acc, att) => acc + att.content.length + att.name.length + 64, 0);
            if (estimatedPayloadBytes > 4_100_000) {
              throw new Error(
                'Combined attachments exceed the 4.5 MB cloud transfer limit. Remove or compress the extra flyer PDF, or send certificates and flyers separately.'
              );
            }

            const res = await sendBrevoSingleEmail({
              to: { email: recipient.email, name: recipient.name },
              sender: senderObj,
              replyTo: replyToObj,
              subject: sub,
              htmlContent: html,
              textContent: plainText,
              formReferenceId: formRefId,
              attachments: attachments.length > 0 ? attachments : undefined,
              tags: sanitizeBrevoTags(['uetmevents', preset, recipient.formCategory || 'event']),
              onRetry: (attempt) => {
                setDispatchStatusNote(
                  `Transient delay for ${recipient.email} — auto-retrying (attempt ${attempt}/2)…`
                );
              },
            });

            if (res.ok) {
              sentCount += 1;
              if (res.retried) retriedCount += 1;
              setSentIds((prev) => {
                const copy = new Set(prev);
                copy.add(recipient.id);
                return copy;
              });
              if (recipient.record && onUpdateRecord) {
                const nowIso = new Date().toISOString();
                onUpdateRecord(recipient.record.id, {
                  lastEmailSentAt: nowIso,
                  lastEmailRecipient: recipient.email,
                  ...(certAttached
                    ? {
                        certificateStatus: 'Sent',
                        certificateId: recipient.certificateId,
                        certificateSentAt: nowIso,
                      }
                    : {}),
                });
              }
            } else {
              failedCount += 1;
              nextFailed[recipient.id] = res.error || 'Delivery failed';
            }
          } catch (err) {
            failedCount += 1;
            nextFailed[recipient.id] = err instanceof Error ? err.message : 'Failed to prepare email';
          }
          setProgressProcessed((prev) => prev + 1);
          if (rIdx < targets.length - 1 && !pauseRequestedRef.current) {
            await new Promise((resolve) => setTimeout(resolve, 350));
          }
        }
      }

      setFailedMap(nextFailed);
      setDispatchStatusNote('');
      setLastSummary({
        sent: sentCount,
        failed: failedCount,
        retried: retriedCount,
        mode: needsUniquePerRecipientAttachment ? 'Paced Attachments' : 'Paced Batch (8/chunk)',
      });

      if (sentCount > 0) {
        const logForm =
          (audienceMode === 'specific_form' ? activeForm : targets[0]?.form) || activeForm;
        const nowIso = new Date().toISOString();
        const recipientSummary =
          sentCount === 1
            ? targets[0]?.email || 'participant'
            : `${sentCount} recipients (${targets
                .slice(0, 2)
                .map((t) => t.email)
                .join(', ')}${sentCount > 2 ? ', ...' : ''})`;
        void upsertFormEmailThread(
          {
            id: `fmail-out-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            formId: logForm?.id || 'general-portal',
            formTitle: logForm?.title || settings.departmentName || 'General Broadcast',
            workspaceId: workspaceScopeId,
            direction: 'outbound',
            source: 'email-hub',
            status: 'sent',
            senderName: senderObj.name,
            senderEmail: senderObj.email || replyToEmail || 'portal@uetmardan.edu.pk',
            recipientName: sentCount === 1 ? targets[0]?.name : `${sentCount} Participants`,
            recipientEmail: recipientSummary,
            subject: subject.trim(),
            bodyText: bodyText.trim(),
            recipientCount: sentCount,
            replies: [],
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          true
        );
      }

      if (sentCount > 0 && failedCount === 0) {
        setLastDispatchError('');
        onToast(
          `Sent ${sentCount} email${sentCount === 1 ? '' : 's'} successfully${retriedCount > 0 ? ` (${retriedCount} auto-recovered via retry)` : ''}.`,
          'success'
        );
      } else if (sentCount > 0) {
        onToast(`Sent ${sentCount}, ${failedCount} failed. Review errors below and retry.`, 'warning');
      } else if (failedCount > 0) {
        const firstErr = Object.values(nextFailed)[0] || 'Check sender configuration and recipient email addresses.';
        setLastDispatchError(firstErr);
        const failForm =
          (audienceMode === 'specific_form' ? activeForm : targets[0]?.form) || activeForm;
        const nowIso = new Date().toISOString();
        void upsertFormEmailThread(
          {
            id: `fmail-fail-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            formId: failForm?.id || 'general-portal',
            formTitle: failForm?.title || settings.departmentName || 'General Broadcast',
            workspaceId: workspaceScopeId,
            direction: 'outbound',
            source: 'email-hub',
            status: 'failed',
            senderName: senderObj.name,
            senderEmail: senderObj.email || replyToEmail || '23mdbcs468@uetmardan.edu.pk',
            recipientName: `${failedCount} Failed Recipient${failedCount === 1 ? '' : 's'}`,
            recipientEmail: targets.slice(0, 2).map((t) => t.email).join(', '),
            subject: subject.trim(),
            bodyText: `Delivery failed (${firstErr})\n\n${bodyText.trim()}`,
            recipientCount: failedCount,
            replies: [],
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          true
        );
        if (isNonRetryableMailAuthError(firstErr)) {
          setShowDiagnosticsPanel(true);
        }
        onToast(`Email dispatch failed: ${firstErr}`, 'error');
      }
    } finally {
      setIsSending(false);
    }
  };

  const handleSendTestEmail = async () => {
    const cleanTarget = testRecipientEmail.trim();
    if (!isValidEmailAddress(cleanTarget)) {
      onToast('Enter a valid test email address first.', 'warning');
      return;
    }
    if (!subject.trim() || !bodyText.trim()) {
      onToast('Enter both an email subject and message body first.', 'warning');
      return;
    }
    if (!brevoStatus?.configured) {
      onToast('Email delivery service is not configured yet.', 'warning');
      return;
    }
    setSendingTestEmail(true);
    try {
      const attachments: BrevoAttachmentInput[] = [];
      if (sharedAttachment) attachments.push(sharedAttachment);
      if (attachVerificationBadge && previewRecipient.form && previewRecipient.record) {
        const badgeAtt = await buildVerificationBadgeAttachment(
          previewRecipient.form,
          previewRecipient.record,
          settings,
          origin
        );
        attachments.push(badgeAtt);
      }
      if (attachCertificatePdf && previewRecipient.form && previewRecipient.record) {
        const certRes = await buildCertificateAttachmentForRecipient(
          previewRecipient.form,
          previewRecipient.record,
          settings,
          origin
        );
        if (certRes.ok) {
          attachments.push(certRes.attachment);
        }
      }

      const resolvedBody = interpolateEmailTokens(bodyText, previewRecipient, settings, fallbackFormUrl);
      const resolvedCtaUrl = interpolateEmailTokens(ctaUrl, previewRecipient, settings, fallbackFormUrl);
      const attNames = attachments.map((a) => a.name);
      const deliveryHtml = buildRecipientEmailHtml({
        recipient: previewRecipient,
        resolvedSubject: previewSubject,
        resolvedBody,
        resolvedCtaUrl,
        attachmentNames: attNames,
        forDelivery: true,
      });
      const deliveryPlainText = buildRecipientPlainText({
        recipient: previewRecipient,
        resolvedSubject: previewSubject,
        resolvedBody,
        resolvedCtaUrl,
        attachmentNames: attNames,
      });

      const estimatedTestBytes =
        deliveryHtml.length +
        deliveryPlainText.length +
        attachments.reduce((acc, att) => acc + att.content.length + att.name.length + 64, 0);
      if (estimatedTestBytes > 4_100_000) {
        onToast(
          'Combined test attachments exceed the 4.5 MB cloud transfer limit. Use a smaller flyer file or send certificates separately.',
          'error'
        );
        return;
      }

      const res = await sendBrevoSingleEmail({
        to: { email: cleanTarget, name: 'Test Recipient' },
        sender: {
          name: senderName.trim() || settings.departmentName || 'Department Portal',
          email: senderEmail.trim() || brevoStatus.defaultSenderEmail || undefined,
        },
        replyTo: isValidEmailAddress(replyToEmail)
          ? { email: replyToEmail.trim(), name: senderName.trim() || settings.departmentName }
          : undefined,
        subject: `Test Preview — ${previewSubject}`,
        htmlContent: deliveryHtml,
        textContent: deliveryPlainText,
        formReferenceId: previewRecipient.formId || activeForm?.id,
        attachments: attachments.length > 0 ? attachments : undefined,
        tags: sanitizeBrevoTags(['uetmevents', 'test-email', preset]),
      });

      if (res.ok) {
        setLastDispatchError('');
        onToast(
          `Test email sent to ${cleanTarget}${res.failoverApplied ? ' (delivered via automatic failover)' : ''}.`,
          'success'
        );
      } else {
        const errText = res.error || 'Delivery error';
        setLastDispatchError(errText);
        if (isNonRetryableMailAuthError(errText)) {
          setShowDiagnosticsPanel(true);
        }
        onToast(`Test email failed: ${errText}`, 'error');
      }
    } finally {
      setSendingTestEmail(false);
    }
  };

  const handleRetryFailed = () => {
    const retryList = selectedRecipients.filter((r) => Boolean(failedMap[r.id]));
    void runBulkSend(retryList);
  };

  const handleCreateBrevoCampaign = async (sendNow: boolean) => {
    if (selectedRecipients.length === 0) {
      onToast('Select at least one recipient for the email campaign.', 'warning');
      return;
    }
    if (!subject.trim() || !bodyText.trim()) {
      onToast('Subject and message content are required.', 'warning');
      return;
    }
    if (!brevoStatus?.configured) {
      onToast('Email delivery service is not configured yet.', 'warning');
      return;
    }
    setCampaignSending(true);
    try {
      const resolvedCampaignBody = interpolateEmailTokens(bodyText, previewRecipient, settings, fallbackFormUrl);
      const resolvedCampaignCta = interpolateEmailTokens(ctaUrl, previewRecipient, settings, fallbackFormUrl);
      const campaignDeliveryHtml = buildRecipientEmailHtml({
        recipient: previewRecipient,
        resolvedSubject: previewSubject,
        resolvedBody: resolvedCampaignBody,
        resolvedCtaUrl: resolvedCampaignCta,
        attachmentNames: [],
        forDelivery: true,
      });

      const res = await createBrevoCampaign({
        name:
          campaignName.trim() ||
          `${activeForm?.title || settings.departmentName} — ${preset} (${new Date().toISOString().slice(0, 10)})`,
        subject: subject.trim(),
        sender: {
          name: senderName.trim() || settings.departmentName,
          email: senderEmail.trim() || brevoStatus.defaultSenderEmail || undefined,
        },
        htmlContent: campaignDeliveryHtml,
        recipients: selectedRecipients.map((r) => ({ email: r.email, name: r.name })),
        scheduledAt: !sendNow && campaignScheduledAt.trim() ? campaignScheduledAt.trim().replace('T', ' ') + ':00' : undefined,
        sendNow,
      });
      if (!res.ok) {
        onToast(res.error || 'Could not create email campaign.', 'error');
      } else {
        const nowIso = new Date().toISOString();
        void upsertFormEmailThread(
          {
            id: `fmail-out-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            formId: activeForm?.id || 'general-portal',
            formTitle: activeForm?.title || settings.departmentName || 'Email Campaign',
            workspaceId: workspaceScopeId,
            direction: 'outbound',
            source: 'email-hub',
            status: 'sent',
            senderName: senderName.trim() || settings.departmentName,
            senderEmail: senderEmail.trim() || brevoStatus.defaultSenderEmail || replyToEmail || '',
            recipientName: `${selectedRecipients.length} Campaign Recipients`,
            recipientEmail: `${selectedRecipients.length} recipients`,
            subject: subject.trim(),
            bodyText: bodyText.trim(),
            recipientCount: selectedRecipients.length,
            replies: [],
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          true
        );
        onToast(
          res.dispatchedNow
            ? `Campaign sent to ${selectedRecipients.length} recipients.`
            : `Campaign scheduled${res.scheduledAt ? ` for ${res.scheduledAt}` : ' as draft'} for ${selectedRecipients.length} recipients.`,
          'success'
        );
        setShowCampaignScheduler(false);
      }
    } finally {
      setCampaignSending(false);
    }
  };

  const failedCount = Object.keys(failedMap).length;
  const progressPct = progressTotal > 0 ? Math.round((progressProcessed / progressTotal) * 100) : 0;

  return (
    <div data-testid="brevo-email-hub" className="space-y-5">
      {/* Top Brevo Connection & Verified Sender Header */}
      <section className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-primary)] flex items-center justify-center shrink-0">
              <Mail className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Bulk Email &amp; Participant Broadcast Studio
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Send announcements, event flyers, registration links, QR verification badges, and personalized PDF certificates to hundreds or thousands of participants.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {loadingStatus ? (
              <span className="text-xs text-slate-500 inline-flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Checking Mail Service…
              </span>
            ) : brevoStatus?.connected ? (
              <span
                data-testid="brevo-status-connected"
                className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Mail Service Ready
                {typeof brevoStatus.creditsRemaining === 'number' && (
                  <span className="font-mono-tabular text-slate-500 font-normal">
                    · {brevoStatus.creditsRemaining.toLocaleString()} credits
                  </span>
                )}
              </span>
            ) : (
              <span
                data-testid="brevo-status-unconfigured"
                className="text-xs font-semibold text-amber-700 inline-flex items-center gap-1.5"
              >
                <AlertCircle className="w-4 h-4 text-amber-600" />
                {brevoStatus?.configured ? 'Verify Mail Setup' : 'Setup Required'}
              </span>
            )}
            <button
              type="button"
              data-testid="test-mail-connection-btn"
              onClick={() => void handleRunConnectionTest()}
              disabled={isTestingConnection}
              className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
            >
              {isTestingConnection ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--brand-primary)]" />
              ) : (
                <Plug className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
              )}
              {isTestingConnection ? 'Testing…' : 'Test Connection'}
            </button>
            <button
              type="button"
              onClick={() => void loadBrevoStatus(true)}
              className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Actionable Account-Switch or Sender-Verification Notice */}
        {!loadingStatus && brevoStatus?.senderWarning && (
          <div
            data-testid="brevo-sender-warning-banner"
            className="rounded-xl border border-amber-200 bg-amber-50/85 px-4 py-3.5 space-y-3"
          >
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="min-w-0 space-y-1.5">
                  <p className="text-xs font-bold text-amber-950">
                    {brevoStatus.accountMismatch
                      ? 'Brevo API Key Still Connected to Old Account — Switch Server Secrets'
                      : 'University Sender Email Pending Verification (Emails Still Send Automatically)'}
                  </p>
                  <p className="text-[11.5px] text-amber-900 leading-relaxed break-words">
                    {brevoStatus.senderWarning}
                  </p>

                  {brevoStatus.accountMismatch ? (
                    <div className="pt-1 space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                        <div className="rounded-lg bg-white/90 border border-amber-200/80 px-2.5 py-1.5">
                          <span className="text-amber-700 font-semibold block">
                            Current Server Key Account
                          </span>
                          <span className="font-mono-tabular font-bold text-slate-900 break-all">
                            {brevoStatus.accountEmail || brevoStatus.defaultSenderEmail}
                          </span>
                        </div>
                        <div className="rounded-lg bg-white/90 border border-emerald-200/90 px-2.5 py-1.5">
                          <span className="text-emerald-700 font-semibold block">
                            Target University Account
                          </span>
                          <span className="font-mono-tabular font-bold text-slate-900 break-all">
                            {brevoStatus.unverifiedRequestedEmail ||
                              brevoStatus.configuredSenderEmail ||
                              DEFAULT_UNIVERSITY_SENDER_EMAIL}
                          </span>
                        </div>
                      </div>
                      <ol className="list-decimal list-inside text-[11px] text-amber-900/95 space-y-1 leading-relaxed">
                        <li>
                          Sign into{' '}
                          <a
                            href="https://app.brevo.com/settings/keys/api"
                            target="_blank"
                            rel="noreferrer"
                            className="underline font-semibold text-amber-950 hover:text-amber-800"
                          >
                            Brevo → SMTP &amp; API → API Keys
                          </a>{' '}
                          using{' '}
                          <strong className="font-mono-tabular">
                            {brevoStatus.unverifiedRequestedEmail || DEFAULT_UNIVERSITY_SENDER_EMAIL}
                          </strong>{' '}
                          and generate a new REST API v3 key (<code className="font-mono-tabular">xkeysib-...</code>).
                        </li>
                        <li>
                          Open the <strong>SMTP</strong> tab in that same Brevo account, copy the new{' '}
                          <strong>Login</strong> (<code className="font-mono-tabular">...@smtp-brevo.com</code>), and generate an SMTP key (<code className="font-mono-tabular">xsmtpsib-...</code>).
                        </li>
                        <li>
                          Open{' '}
                          <a
                            href="https://app.brevo.com/security/authorised_ips"
                            target="_blank"
                            rel="noreferrer"
                            className="underline font-semibold text-amber-950 hover:text-amber-800"
                          >
                            Brevo → Security → Authorized IPs
                          </a>{' '}
                          and click <strong>Deactivate</strong> on <em>Blocking of unknown IP addresses</em>.
                        </li>
                        <li>
                          Replace <code className="font-mono-tabular">BREVO_API_KEY</code>,{' '}
                          <code className="font-mono-tabular">BREVO_SMTP_USER</code>, and{' '}
                          <code className="font-mono-tabular">BREVO_SMTP_KEY</code> in{' '}
                          <strong>AI Studio → Settings → Secrets</strong> (and{' '}
                          <strong>Vercel → Settings → Environment Variables</strong>, then Redeploy), then click{' '}
                          <strong>Recheck Status</strong>.
                        </li>
                      </ol>
                    </div>
                  ) : (
                    <p className="text-[11px] text-amber-800/90 leading-relaxed">
                      <strong>How to verify permanently:</strong> Open{' '}
                      <a
                        href="https://app.brevo.com/senders/list"
                        target="_blank"
                        rel="noreferrer"
                        className="underline font-semibold text-amber-950 hover:text-amber-800"
                      >
                        Brevo Dashboard → Senders
                      </a>
                      , click <strong>Add a Sender</strong>, enter your university email address, and click the confirmation link sent to that inbox. Then click <strong>Recheck Status</strong>.
                    </p>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap sm:flex-col items-center sm:items-end gap-1.5 shrink-0 self-start">
                <button
                  type="button"
                  data-testid="recheck-sender-verification-btn"
                  onClick={() => void loadBrevoStatus(true)}
                  className="min-h-[34px] px-3 rounded-lg border border-amber-300 bg-white hover:bg-amber-100/60 text-xs font-semibold text-amber-900 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
                  Recheck Status
                </button>
                {brevoStatus.accountMismatch && (
                  <button
                    type="button"
                    data-testid="copy-brevo-switch-env-btn"
                    onClick={() => void handleCopyVercelEnvTemplate()}
                    className="min-h-[32px] px-3 rounded-lg border border-amber-200 bg-white/90 hover:bg-white text-[11px] font-semibold text-amber-900 inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {copiedVercelEnv ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-amber-700" />
                    )}
                    {copiedVercelEnv ? 'Copied Env Template' : 'Copy Env Template'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Live Connection Diagnostics & Guided Fix Panel */}
        {showDiagnosticsPanel && (
          <div
            data-testid="mail-connection-diagnostics-panel"
            className="rounded-xl border border-slate-200 bg-slate-50/50 overflow-hidden"
          >
            <div className="px-4 py-3 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0">
                {isTestingConnection ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--brand-primary)] shrink-0" />
                ) : connectionTest?.overallStatus === 'ready' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : connectionTest?.overallStatus === 'degraded_failover' ? (
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                )}
                <div className="text-xs leading-snug">
                  <span className="font-bold text-slate-900">Connection Status</span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span
                    data-testid="diag-overall-status"
                    className={`font-semibold ${
                      isTestingConnection
                        ? 'text-slate-600'
                        : connectionTest?.overallStatus === 'ready'
                          ? 'text-emerald-700'
                          : connectionTest?.overallStatus === 'degraded_failover'
                            ? 'text-amber-700'
                            : 'text-rose-700'
                    }`}
                  >
                    {isTestingConnection
                      ? 'Probing REST API v3 and SMTP Relay…'
                      : connectionTest
                        ? connectionTest.overallStatus === 'ready'
                          ? connectionTest.failoverAvailable
                            ? 'Ready · Auto-Failover Active'
                            : 'Ready'
                          : connectionTest.overallStatus === 'degraded_failover'
                            ? 'Running on Auto-Failover'
                            : connectionTest.overallStatus === 'unconfigured'
                              ? 'Not Configured'
                              : 'Action Required — Connection Blocked'
                        : 'Action Required — Delivery Blocked'}
                  </span>
                  {connectionTest && connectionTest.activeRoute !== 'none' && !isTestingConnection && (
                    <span className="text-slate-500 ml-2">
                      Active route: {connectionTest.activeRoute === 'api' ? 'REST API v3' : 'SMTP Relay'}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
                <button
                  type="button"
                  data-testid="copy-vercel-env-btn"
                  onClick={() => void handleCopyVercelEnvTemplate()}
                  className="min-h-[30px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  {copiedVercelEnv ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-slate-500" />
                  )}
                  {copiedVercelEnv ? 'Copied Template' : 'Copy Vercel Env'}
                </button>
                <button
                  type="button"
                  data-testid="retest-mail-connection-btn"
                  onClick={() => void handleRunConnectionTest()}
                  disabled={isTestingConnection}
                  className="min-h-[30px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                >
                  <RefreshCw className={`w-3 h-3 ${isTestingConnection ? 'animate-spin' : ''}`} />
                  Re-Test Connection
                </button>
                <button
                  type="button"
                  data-testid="hide-mail-diagnostics-btn"
                  onClick={() => {
                    setShowDiagnosticsPanel(false);
                    setLastDispatchError('');
                  }}
                  className="min-h-[30px] px-2.5 rounded-lg border border-transparent text-[11px] font-semibold text-slate-500 hover:text-slate-800 hover:bg-slate-100 whitespace-nowrap"
                >
                  Hide
                </button>
              </div>
            </div>

            {connectionTest && (
              <div className="divide-y divide-slate-200/80">
                {/* REST API v3 Channel Row */}
                <div
                  data-testid="diag-rest-row"
                  className="px-4 py-2.5 flex items-start justify-between gap-3 bg-white/60"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    {connectionTest.rest.ok ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : connectionTest.rest.configured ? (
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    ) : (
                      <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0 text-xs">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="font-semibold text-slate-900">REST API v3</span>
                        <span
                          className={`text-[11px] font-semibold ${
                            connectionTest.rest.ok
                              ? 'text-emerald-700'
                              : connectionTest.rest.configured
                                ? 'text-rose-700'
                                : 'text-slate-500'
                          }`}
                        >
                          {connectionTest.rest.ok
                            ? 'Connected'
                            : connectionTest.rest.configured
                              ? connectionTest.rest.code === 'rest_ip_blocked'
                                ? 'Blocked (Authorized IP)'
                                : 'Rejected'
                              : 'Not Configured'}
                        </span>
                        {connectionTest.activeRoute === 'api' && (
                          <span className="text-[11px] font-medium text-[var(--brand-primary)]">
                            · Primary active route
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                        {connectionTest.rest.ok
                          ? connectionTest.rest.explanation
                          : connectionTest.rest.headline}
                      </p>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono-tabular text-slate-500 shrink-0 mt-0.5">
                    {connectionTest.rest.configured ? `${connectionTest.rest.latencyMs} ms` : '—'}
                  </span>
                </div>

                {/* SMTP Relay Channel Row */}
                <div
                  data-testid="diag-smtp-row"
                  className="px-4 py-2.5 flex items-start justify-between gap-3 bg-white/60"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    {connectionTest.smtp.ok ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : connectionTest.smtp.configured ? (
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    ) : (
                      <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0 text-xs">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="font-semibold text-slate-900">SMTP Relay</span>
                        <span
                          className={`text-[11px] font-semibold ${
                            connectionTest.smtp.ok
                              ? 'text-emerald-700'
                              : connectionTest.smtp.configured
                                ? 'text-rose-700'
                                : 'text-slate-500'
                          }`}
                        >
                          {connectionTest.smtp.ok
                            ? 'Connected'
                            : connectionTest.smtp.configured
                              ? connectionTest.smtp.code === 'ip_blocked_525'
                                ? 'Blocked (525 5.7.1 IP)'
                                : connectionTest.smtp.code === 'smtp_unactivated_502'
                                  ? 'Pending Activation (502)'
                                  : connectionTest.smtp.code === 'invalid_login_535'
                                    ? 'Invalid Login (535)'
                                    : 'Rejected'
                              : 'Not Configured'}
                        </span>
                        {connectionTest.smtp.loginHint && (
                          <span className="text-[11px] font-mono-tabular text-slate-500">
                            · {connectionTest.smtp.loginHint}
                          </span>
                        )}
                        {connectionTest.activeRoute === 'smtp' && (
                          <span className="text-[11px] font-medium text-[var(--brand-primary)]">
                            · Primary active route
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                        {connectionTest.smtp.ok
                          ? connectionTest.smtp.explanation
                          : connectionTest.smtp.headline}
                      </p>
                      {connectionTest.smtp.smtpUserFallbackWarning && (
                        <p className="text-[11px] text-amber-800 mt-1 leading-relaxed">
                          <span className="font-semibold">Account switch notice:</span>{' '}
                          {connectionTest.smtp.smtpUserFallbackWarning}
                        </p>
                      )}
                    </div>
                  </div>
                  <span className="text-[11px] font-mono-tabular text-slate-500 shrink-0 mt-0.5">
                    {connectionTest.smtp.configured ? `${connectionTest.smtp.latencyMs} ms` : '—'}
                  </span>
                </div>
              </div>
            )}

            {/* Guided Fix Steps (shown whenever a channel is blocked or a dispatch auth/IP error occurred) */}
            {activeDispatchGuidance && activeDispatchGuidance.fixSteps.length > 0 && (
              <div
                data-testid="mail-guided-fix-section"
                className="px-4 py-3 border-t border-slate-200 bg-amber-50/50 space-y-2"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-xs font-bold text-slate-900">
                    Guided Fix: {activeDispatchGuidance.headline}
                  </p>
                  {activeDispatchGuidance.extractedIp && (
                    <span className="text-[11px] font-mono-tabular text-slate-600">
                      Detected IP: {activeDispatchGuidance.extractedIp}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-700 leading-relaxed">
                  {activeDispatchGuidance.explanation}
                </p>
                <ol className="space-y-1.5 pt-0.5">
                  {activeDispatchGuidance.fixSteps.map((step, index) => (
                    <li
                      key={index}
                      className="text-[11px] text-slate-800 leading-relaxed flex items-start gap-2"
                    >
                      <span className="font-mono-tabular font-bold text-slate-500 shrink-0">
                        {index + 1}.
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        )}

        {!loadingStatus && !brevoStatus?.connected && !showDiagnosticsPanel && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-900 flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold">Email service setup needed:</span>{' '}
                {brevoStatus?.message ||
                  'Email delivery service is not active yet. Click Test Connection for guided diagnostics.'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleRunConnectionTest()}
              className="min-h-[28px] px-2.5 rounded-lg border border-amber-300 bg-white hover:bg-amber-50 text-[11px] font-semibold text-amber-900 whitespace-nowrap shrink-0"
            >
              Diagnose
            </button>
          </div>
        )}

        {/* Sender Identity Row */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          <div>
            <label htmlFor="brevo-sender-name" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Sender Display Name
            </label>
            <input
              id="brevo-sender-name"
              type="text"
              value={senderName}
              onChange={(e) => setSenderName(e.target.value)}
              placeholder="Department of Computer Science"
              className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="brevo-sender-email" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Verified Sender Email
            </label>
            {activeVerifiedSenders.length >= 1 ? (
              <select
                id="brevo-sender-email"
                value={senderEmail}
                onChange={(e) => setSenderEmail(e.target.value)}
                className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs text-slate-900 bg-white"
              >
                {activeVerifiedSenders.map((s) => (
                  <option key={s.email} value={s.email}>
                    {s.email} (Verified)
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="brevo-sender-email"
                type="email"
                value={senderEmail}
                onChange={(e) => setSenderEmail(e.target.value)}
                placeholder="Auto-uses your verified sender"
                className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
              />
            )}
          </div>
          <div>
            <label htmlFor="brevo-reply-to" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Reply-To Email (Queries Email)
            </label>
            <input
              id="brevo-reply-to"
              type="email"
              value={replyToEmail}
              onChange={(e) => setReplyToEmail(e.target.value)}
              placeholder="coordinator@university.edu.pk"
              className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
            />
          </div>
        </div>

        {/* Queries Phone & WhatsApp Contact Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="brevo-query-phone" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Queries Phone Number (Optional)
            </label>
            <div className="relative">
              <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="brevo-query-phone"
                data-testid="brevo-query-phone-input"
                type="tel"
                value={queryPhone}
                onChange={(e) => setQueryPhone(e.target.value)}
                placeholder="+92 937 9230295 or 0300 1234567"
                className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-200 text-xs text-slate-900"
              />
            </div>
          </div>
          <div>
            <label htmlFor="brevo-query-whatsapp" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Queries WhatsApp Number (Optional — Clickable Link)
            </label>
            <div className="relative">
              <MessageCircle className="w-3.5 h-3.5 text-emerald-600 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="brevo-query-whatsapp"
                data-testid="brevo-query-whatsapp-input"
                type="tel"
                value={queryWhatsApp}
                onChange={(e) => setQueryWhatsApp(e.target.value)}
                placeholder="+92 300 1234567"
                className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-200 text-xs text-slate-900"
              />
            </div>
          </div>
        </div>

        {/* Mode Switcher: Broadcast Composer | Form Emails & Queries | Live Delivery Tracker */}
        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1 gap-1">
            <button
              type="button"
              data-testid="email-hub-tab-compose"
              onClick={() => setHubView('compose')}
              className={`min-h-[34px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                hubView === 'compose'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Send className="w-3.5 h-3.5" />
              Compose &amp; Broadcast
            </button>
            <button
              type="button"
              data-testid="email-hub-tab-inbox"
              onClick={() => setHubView('inbox')}
              className={`min-h-[34px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                hubView === 'inbox'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Inbox className="w-3.5 h-3.5" />
              Form Emails &amp; Queries
              {openQueryCount > 0 && (
                <span className="ml-0.5 text-[11px] font-bold tabular-nums text-amber-700">
                  ({openQueryCount})
                </span>
              )}
            </button>
            <button
              type="button"
              data-testid="email-hub-tab-tracker"
              onClick={() => setHubView('tracker')}
              className={`min-h-[34px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                hubView === 'tracker'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Activity className="w-3.5 h-3.5" />
              Delivery Tracker
            </button>
          </div>
          <span className="text-[11px] text-slate-500">
            {hubView === 'inbox'
              ? 'View emails & student queries organized by specific form and reply directly.'
              : hubView === 'tracker'
              ? 'Verify delivered, opened, deferred, bounced, and blocked/spam server outcomes.'
              : 'Paced delivery with matching plain-text & clean subject hygiene for stronger inbox placement.'}
          </span>
        </div>
      </section>

      {hubView === 'inbox' ? (
        <FormEmailInboxPanel
          forms={forms}
          settings={settings}
          threads={formEmailThreads}
          defaultFormId={selectedFormId || 'ALL'}
          onSelectForm={(fid) => {
            if (fid && fid !== 'ALL') setSelectedFormId(fid);
          }}
          senderName={senderName.trim() || settings.departmentName || 'Department Portal'}
          senderEmail={senderEmail.trim() || brevoStatus?.defaultSenderEmail || ''}
          replyToEmail={replyToEmail.trim()}
          queryPhone={queryPhone.trim()}
          queryWhatsApp={queryWhatsApp.trim()}
          mailConnected={Boolean(brevoStatus?.configured)}
          onUpsertThread={upsertFormEmailThread}
          onDeleteThread={deleteFormEmailThread}
          onClearThreads={clearFormEmailThreads}
          onToast={onToast}
        />
      ) : hubView === 'tracker' ? (
        <EmailDeliveryTrackerPanel
          onLocateRecipientInComposer={(email) => {
            setHubView('compose');
            setAudienceMode('all_participants');
            setAudienceSearch(email);
            onToast(`Filtered recipient list to ${email} for quick resend.`, 'info');
          }}
          onToast={onToast}
        />
      ) : (
      /* Main 2-Column Workspace: Left Audience Targeting | Right Composer & Preview */
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN: AUDIENCE TARGETING */}
        <section className="lg:col-span-5 rounded-2xl bg-white border border-slate-200 p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-2">
              <Users className="w-4 h-4 text-[var(--brand-primary)]" />
              1. Target Audience
            </h3>
            <span className="text-xs font-mono-tabular font-semibold text-[var(--brand-primary)]">
              {selectedRecipients.length} selected
            </span>
          </div>

          {lockedRecordIds && lockedRecordIds.size > 0 && (
            <div className="rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/60 px-3 py-2 flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-800">
                Filtered to {lockedRecordIds.size} hand-picked record{lockedRecordIds.size === 1 ? '' : 's'}
              </span>
              <button
                type="button"
                onClick={() => setLockedRecordIds(null)}
                className="text-[var(--brand-primary)] font-semibold hover:underline"
              >
                Show All
              </button>
            </div>
          )}

          {/* Audience Scope Selector */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 border border-slate-200/80">
            {(
              [
                { id: 'specific_form', label: 'Specific Form' },
                { id: 'all_participants', label: 'All Participants' },
                { id: 'category', label: 'Event / Workshop' },
                { id: 'contacts', label: 'Contacts Dir.' },
              ] as Array<{ id: EmailAudienceMode; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-testid={`audience-mode-${tab.id}`}
                onClick={() => {
                  setAudienceMode(tab.id);
                  setLockedRecordIds(null);
                  setExcludedIds(new Set());
                }}
                className={`min-h-[34px] px-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  audienceMode === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Conditional Form or Category Dropdown */}
          {audienceMode === 'specific_form' && (
            <div>
              <label htmlFor="brevo-target-form" className="block text-[11px] font-semibold text-slate-600 mb-1">
                Select Form / Event / Workshop
              </label>
              <select
                id="brevo-target-form"
                value={selectedFormId}
                onChange={(e) => {
                  setSelectedFormId(e.target.value);
                  setExcludedIds(new Set());
                }}
                className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs text-slate-900 bg-white"
              >
                {forms.length === 0 ? (
                  <option value="">No forms created yet</option>
                ) : (
                  forms.map((f) => {
                    const count = records.filter((r) => r.formId === f.id).length;
                    return (
                      <option key={f.id} value={f.id}>
                        {f.title} ({f.category || 'General'} · {count})
                      </option>
                    );
                  })
                )}
              </select>
            </div>
          )}

          {audienceMode === 'category' && (
            <div>
              <label htmlFor="brevo-target-category" className="block text-[11px] font-semibold text-slate-600 mb-1">
                Filter by Category (Workshops, Events, Seminars, etc.)
              </label>
              <select
                id="brevo-target-category"
                value={selectedCategory}
                onChange={(e) => {
                  setSelectedCategory(e.target.value);
                  setExcludedIds(new Set());
                }}
                className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs text-slate-900 bg-white"
              >
                {formCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat === 'All' ? 'All Categories' : cat}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Participant Status Filter */}
          {audienceMode !== 'contacts' && (
            <div>
              <label htmlFor="brevo-status-filter" className="block text-[11px] font-semibold text-slate-600 mb-1">
                Participant Group Filter
              </label>
              <select
                id="brevo-status-filter"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as EmailStatusFilter);
                  setExcludedIds(new Set());
                }}
                className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs text-slate-900 bg-white"
              >
                <option value="all">All Registered Participants</option>
                <option value="verified">Verified Participants Only</option>
                <option value="pending">Pending Verification Only</option>
                <option value="checked_in">Checked-In / Attended Only</option>
                <option value="cert_pending">Certificate Not Sent Yet</option>
              </select>
            </div>
          )}

          {/* Audience Quality Summary Strip */}
          <div className="grid grid-cols-3 gap-2 pt-0.5 text-center">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 py-2 px-2">
              <div className="text-sm font-bold font-mono-tabular text-slate-900">
                {audience.recipients.length}
              </div>
              <div className="text-[10px] font-medium text-slate-500">Valid Emails</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 py-2 px-2">
              <div className="text-sm font-bold font-mono-tabular text-amber-700">
                {audience.skippedNoEmail}
              </div>
              <div className="text-[10px] font-medium text-slate-500">No Email</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 py-2 px-2">
              <div className="text-sm font-bold font-mono-tabular text-slate-600">
                {audience.skippedDuplicateEmail}
              </div>
              <div className="text-[10px] font-medium text-slate-500">Deduped</div>
            </div>
          </div>

          {/* Search & Select Controls */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={audienceSearch}
                onChange={(e) => setAudienceSearch(e.target.value)}
                placeholder="Search name, email, reg no…"
                aria-label="Search target recipients"
                className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-200 text-xs text-slate-900"
              />
            </div>
            <button
              type="button"
              onClick={handleSelectAllVisible}
              className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 whitespace-nowrap"
            >
              All
            </button>
            <button
              type="button"
              onClick={handleClearSelection}
              className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 whitespace-nowrap"
            >
              None
            </button>
          </div>

          {/* Scrollable Recipient Roster */}
          <div className="max-h-[360px] overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-200">
            {audience.recipients.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No recipients with valid email addresses match this filter.
              </div>
            ) : (
              audience.recipients.slice(0, 250).map((recipient) => {
                const checked = !excludedIds.has(recipient.id);
                const isSent = sentIds.has(recipient.id);
                const failReason = failedMap[recipient.id];
                const typoHint = suspectedTypoByRecipientId.get(recipient.id);
                const isPreviewed = previewRecipient.id === recipient.id;
                return (
                  <div
                    key={recipient.id}
                    className={`px-3 py-2.5 flex items-center gap-2.5 text-xs transition-colors ${
                      isPreviewed ? 'bg-[var(--brand-soft-bg)]/50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleRecipient(recipient.id)}
                      aria-label={`Select ${recipient.name}`}
                      className="w-3.5 h-3.5 accent-[var(--brand-primary)] shrink-0"
                    />
                    <button
                      type="button"
                      onClick={() => setPreviewRecipientId(recipient.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 truncate">
                          {recipient.name}
                        </span>
                        {isSent ? (
                          <span className="text-[10px] font-semibold text-emerald-700 shrink-0">
                            Sent
                          </span>
                        ) : failReason ? (
                          <span className="text-[10px] font-semibold text-red-600 shrink-0" title={failReason}>
                            Failed
                          </span>
                        ) : typoHint ? (
                          <span className="text-[10px] font-semibold text-amber-700 shrink-0" title={typoHint.reason}>
                            Typo?
                          </span>
                        ) : (
                          <span className="text-[10px] font-mono-tabular text-slate-400 shrink-0">
                            {recipient.regNo || recipient.status}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {recipient.email} · {recipient.formTitle}
                      </div>
                      {typoHint && !failReason && (
                        <div className="text-[10px] text-amber-700 mt-0.5">
                          Did they mean {typoHint.suggestedEmail}?
                        </div>
                      )}
                      {failReason && (
                        <div className="text-[10px] text-red-600 mt-0.5 line-clamp-2">
                          {failReason}
                        </div>
                      )}
                    </button>
                  </div>
                );
              })
            )}
            {audience.recipients.length > 250 && (
              <div className="px-3 py-2 bg-slate-50 text-[11px] text-slate-500 text-center">
                Showing first 250 in roster — all {selectedRecipients.length.toLocaleString()} selected recipients will be emailed in paced batches.
              </div>
            )}
          </div>
        </section>

        {/* RIGHT COLUMN: COMPOSER, ATTACHMENTS & LIVE PREVIEW */}
        <section className="lg:col-span-7 rounded-2xl bg-white border border-slate-200 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--brand-primary)]" />
              2. Compose Email &amp; Attachments
            </h3>
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5 border border-slate-200/80">
              <button
                type="button"
                onClick={() => setComposerTab('compose')}
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                  composerTab === 'compose'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Edit Content
              </button>
              <button
                type="button"
                data-testid="brevo-preview-tab-btn"
                onClick={() => setComposerTab('preview')}
                className={`px-3 py-1 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                  composerTab === 'preview'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                Inbox Preview
              </button>
            </div>
          </div>

          {/* 6 One-Click Email Mode Presets */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {PRESET_OPTIONS.map((item) => {
              const Icon = item.icon;
              const active = preset === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`email-preset-${item.id}`}
                  onClick={() => applyPreset(item.id)}
                  className={`p-2.5 rounded-xl border text-left transition-colors ${
                    active
                      ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)]/60'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <Icon
                      className={`w-3.5 h-3.5 shrink-0 ${
                        active ? 'text-[var(--brand-primary)]' : 'text-slate-500'
                      }`}
                    />
                    <span className="text-xs font-bold text-slate-900 truncate">{item.label}</span>
                  </div>
                  <span className="block text-[10px] text-slate-500 mt-0.5 truncate">
                    {item.subtitle}
                  </span>
                </button>
              );
            })}
          </div>

          {composerTab === 'compose' ? (
            <div className="space-y-4">
              {/* Visual Email Style Selector */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-1 border-b border-slate-100">
                <div>
                  <span className="block text-[11px] font-semibold text-slate-700">Email Design Style</span>
                  <span className="block text-[10px] text-slate-500">
                    Responsive layout tested for Gmail, Outlook, Apple Mail &amp; mobile
                  </span>
                </div>
                <div className="inline-flex rounded-lg bg-slate-100 p-0.5 border border-slate-200/80 self-start">
                  {(
                    [
                      { id: 'executive', label: 'Executive' },
                      { id: 'editorial', label: 'Editorial' },
                      { id: 'minimal', label: 'Minimal' },
                    ] as Array<{ id: EmailLayoutStyle; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`email-layout-${opt.id}`}
                      onClick={() => setEmailLayout(opt.id)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        emailLayout === opt.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Subject */}
              <div>
                <label htmlFor="brevo-email-subject" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Email Subject
                </label>
                <input
                  id="brevo-email-subject"
                  data-testid="brevo-subject-input"
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Enter email subject (supports {{Participant Name}}, {{Event Title}})"
                  className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs text-slate-900 font-medium"
                />
              </div>

              {/* Message Body + Formatting & Personalization Merge Toolbar */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="brevo-email-body" className="text-[11px] font-semibold text-slate-600">
                    Email Message
                  </label>
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleInsertStructure('bold')}
                      title="Make text bold (**text**)"
                      className="px-2 py-0.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[10px] font-semibold text-slate-700 inline-flex items-center gap-1"
                    >
                      <Bold className="w-3 h-3" />
                      Bold
                    </button>
                    <button
                      type="button"
                      onClick={() => handleInsertStructure('bullets')}
                      title="Insert structured bullet list"
                      className="px-2 py-0.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[10px] font-semibold text-slate-700 inline-flex items-center gap-1"
                    >
                      <List className="w-3 h-3" />
                      Bullets
                    </button>
                    <button
                      type="button"
                      onClick={() => handleInsertStructure('note')}
                      title="Insert highlighted Important callout card"
                      className="px-2 py-0.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[10px] font-semibold text-slate-700 inline-flex items-center gap-1"
                    >
                      <Info className="w-3 h-3" />
                      Callout
                    </button>
                    <button
                      type="button"
                      onClick={() => handleInsertStructure('divider')}
                      title="Insert horizontal section divider"
                      className="px-2 py-0.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[10px] font-semibold text-slate-700 inline-flex items-center gap-1"
                    >
                      <Minus className="w-3 h-3" />
                      Divider
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 mb-2">
                  <span className="text-[10px] font-medium text-slate-400 mr-0.5">Personalize:</span>
                  {MERGE_TOKENS.map((tok) => (
                    <button
                      key={tok}
                      type="button"
                      onClick={() => handleInsertToken(tok)}
                      className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[10px] font-mono-tabular font-semibold text-slate-700"
                    >
                      {tok}
                    </button>
                  ))}
                </div>
                <textarea
                  ref={bodyTextareaRef}
                  id="brevo-email-body"
                  data-testid="brevo-body-input"
                  rows={8}
                  value={bodyText}
                  onChange={(e) => setBodyText(e.target.value)}
                  placeholder="Write your personalized message... Supports **bold**, - bullet lists, Important: callouts, and Venue:/Deadline: rows."
                  className="w-full rounded-xl border border-slate-200 p-3 text-xs text-slate-900 leading-relaxed"
                />
              </div>

              {/* CTA Link & Hosted Banner Image Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="brevo-cta-label" className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Action Button Label (Optional)
                  </label>
                  <input
                    id="brevo-cta-label"
                    type="text"
                    value={ctaLabel}
                    onChange={(e) => setCtaLabel(e.target.value)}
                    placeholder="e.g., Open Live Verification Pass"
                    className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="brevo-cta-url" className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Action Button URL / Token
                  </label>
                  <input
                    id="brevo-cta-url"
                    type="text"
                    value={ctaUrl}
                    onChange={(e) => setCtaUrl(e.target.value)}
                    placeholder="{{Verification Link}} or https://..."
                    className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="brevo-banner-url" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Event Flyer / Banner Image URL (Optional HTTPS Image)
                </label>
                <div className="relative">
                  <ImageIcon className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="brevo-banner-url"
                    type="url"
                    value={bannerImageUrl}
                    onChange={(e) => setBannerImageUrl(e.target.value)}
                    placeholder="https://example.edu/workshop-banner.jpg"
                    className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-200 text-xs text-slate-900"
                  />
                </div>
                {bannerImageUrl.trim() && !sanitizePublicEmailUrl(bannerImageUrl) && (
                  <p className="text-[11px] text-red-600 mt-1">
                    Banner URL must start with https:// or http://.
                  </p>
                )}
              </div>

              {/* Personalized Attachments & Structured Email Sections */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
                <div className="text-[11px] font-bold text-slate-700 uppercase tracking-wide">
                  Attachments &amp; Structured Email Sections
                </div>

                {audienceMode !== 'contacts' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={attachVerificationBadge}
                        onChange={(e) => setAttachVerificationBadge(e.target.checked)}
                        className="w-3.5 h-3.5 mt-0.5 accent-[var(--brand-primary)]"
                      />
                      <div>
                        <span className="block text-xs font-semibold text-slate-800">
                          Attach QR Verification Badge (PNG)
                        </span>
                        <span className="block text-[10px] text-slate-500">
                          Generates each participant&apos;s unique QR badge
                        </span>
                      </div>
                    </label>

                    <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={attachCertificatePdf}
                        onChange={(e) => setAttachCertificatePdf(e.target.checked)}
                        className="w-3.5 h-3.5 mt-0.5 accent-[var(--brand-primary)]"
                      />
                      <div>
                        <span className="block text-xs font-semibold text-slate-800">
                          Attach Personalized Certificate (PDF)
                        </span>
                        <span className="block text-[10px] text-slate-500">
                          {certReadyRecipientCount}/{selectedRecipients.length} have uploaded template
                        </span>
                      </div>
                    </label>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeSummaryCard}
                        onChange={(e) => setIncludeSummaryCard(e.target.checked)}
                        className="w-3.5 h-3.5 accent-[var(--brand-primary)]"
                      />
                      Event &amp; Registration Summary Card
                    </label>
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeVerificationBox}
                        onChange={(e) => setIncludeVerificationBox(e.target.checked)}
                        className="w-3.5 h-3.5 accent-[var(--brand-primary)]"
                      />
                      Verification Code &amp; Link Card
                    </label>
                  </div>

                  <div className="flex items-center gap-2">
                    {sharedAttachment ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--brand-primary)] bg-white border border-[var(--brand-border)] rounded-lg px-2.5 py-1">
                        <Paperclip className="w-3.5 h-3.5" />
                        <span className="max-w-[160px] truncate">{sharedAttachment.name}</span>
                        <button
                          type="button"
                          onClick={() => setSharedAttachment(null)}
                          aria-label="Remove attachment"
                          className="text-slate-400 hover:text-red-600"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    ) : (
                      <label className="min-h-[32px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
                        <Paperclip className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                        Attach Flyer / PDF
                        <input
                          type="file"
                          accept=".pdf,.png,.jpg,.jpeg,.webp,.csv"
                          onChange={handleUploadSharedAttachment}
                          className="hidden"
                        />
                      </label>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* FLAGSHIP LIVE INBOX CLIENT PREVIEW */
            <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
              {/* Preview Controls Bar */}
              <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                {/* Participant Switcher */}
                <div className="flex items-center gap-1.5 min-w-0">
                  <button
                    type="button"
                    data-testid="email-preview-prev-recipient"
                    disabled={previewPool.length <= 1}
                    onClick={() => handleCyclePreviewRecipient(-1)}
                    aria-label="Previous recipient preview"
                    className="w-7 h-7 rounded-md border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 flex items-center justify-center text-slate-700 shrink-0"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    data-testid="email-preview-next-recipient"
                    disabled={previewPool.length <= 1}
                    onClick={() => handleCyclePreviewRecipient(1)}
                    aria-label="Next recipient preview"
                    className="w-7 h-7 rounded-md border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 flex items-center justify-center text-slate-700 shrink-0"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                  <span className="text-[11px] font-mono-tabular font-semibold text-slate-600 pl-1 whitespace-nowrap">
                    {previewPool.length > 0
                      ? `${previewRecipientIndex + 1} / ${previewPool.length}`
                      : 'Sample'}
                  </span>
                </div>

                {/* Live Layout Switcher */}
                <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5">
                  {(
                    [
                      { id: 'executive', label: 'Executive' },
                      { id: 'editorial', label: 'Editorial' },
                      { id: 'minimal', label: 'Minimal' },
                    ] as Array<{ id: EmailLayoutStyle; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`preview-layout-${opt.id}`}
                      onClick={() => setEmailLayout(opt.id)}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        emailLayout === opt.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {/* Desktop / Mobile Viewport Toggle */}
                <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5">
                  <button
                    type="button"
                    data-testid="email-preview-desktop-btn"
                    onClick={() => setPreviewViewport('desktop')}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                      previewViewport === 'desktop'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Monitor className="w-3 h-3" />
                    Desktop
                  </button>
                  <button
                    type="button"
                    data-testid="email-preview-mobile-btn"
                    onClick={() => setPreviewViewport('mobile')}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                      previewViewport === 'mobile'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Smartphone className="w-3 h-3" />
                    Mobile
                  </button>
                </div>
              </div>

              {/* Realistic Inbox Envelope Header */}
              <div className="px-4 py-3 bg-white border-b border-slate-200 space-y-2">
                <div className="text-sm font-bold text-slate-900 leading-snug">
                  {previewSubject || '(No subject)'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-[11px]">
                  <div className="truncate">
                    <span className="text-slate-400 font-medium">From: </span>
                    <span className="font-semibold text-slate-800">
                      {senderName.trim() || settings.departmentName}
                    </span>{' '}
                    <span className="text-slate-500">
                      &lt;{senderEmail.trim() || brevoStatus?.defaultSenderEmail || 'verified-sender'}&gt;
                    </span>
                  </div>
                  <div className="truncate">
                    <span className="text-slate-400 font-medium">To: </span>
                    <span className="font-semibold text-slate-800">{previewRecipient.name}</span>{' '}
                    <span className="text-slate-500">&lt;{previewRecipient.email}&gt;</span>
                  </div>
                  {replyToEmail.trim() && (
                    <div className="truncate sm:col-span-2">
                      <span className="text-slate-400 font-medium">Reply-To: </span>
                      <span className="text-slate-700 font-medium">{replyToEmail.trim()}</span>
                    </div>
                  )}
                </div>
                {previewAttachmentNames.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {previewAttachmentNames.map((fileName) => (
                      <span
                        key={fileName}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-mono-tabular font-medium text-slate-700"
                      >
                        <Paperclip className="w-3 h-3 text-[var(--brand-primary)] shrink-0" />
                        <span className="max-w-[220px] truncate">{fileName}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Responsive Rendered Email Viewport */}
              <div
                className={
                  previewViewport === 'mobile'
                    ? 'bg-slate-100 py-5 px-3 flex justify-center overflow-x-auto'
                    : 'bg-[#F1F5F9] p-0 flex justify-center overflow-hidden'
                }
              >
                <div
                  className={
                    previewViewport === 'mobile'
                      ? 'w-[375px] max-w-full rounded-[26px] border-[6px] border-slate-800 bg-[#F1F5F9] shadow-lg overflow-hidden'
                      : 'w-full bg-[#F1F5F9] overflow-hidden'
                  }
                >
                    <iframe
                      title="Live email HTML preview"
                      data-testid="brevo-email-preview-iframe"
                      sandbox=""
                      srcDoc={previewHtml}
                      className="w-full h-[660px] block border-0 bg-[#F1F5F9]"
                    />
                </div>
              </div>
            </div>
          )}

          {/* Pre-Send Deliverability & Domain Alignment Readiness Check */}
          <div
            data-testid="deliverability-readiness-card"
            className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                {deliverabilityAudit.warningCount > 0 ? (
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                ) : (
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                )}
                <span className="text-xs font-bold text-slate-900">
                  Pre-Send Deliverability Check
                </span>
                <span className="text-[11px] text-slate-500 truncate">
                  {deliverabilityAudit.warningCount > 0
                    ? `${deliverabilityAudit.warningCount} warning${deliverabilityAudit.warningCount === 1 ? '' : 's'} · ${deliverabilityAudit.passCount} passed`
                    : deliverabilityAudit.advisoryCount > 0
                    ? `Ready to send · ${deliverabilityAudit.passCount} passed · ${deliverabilityAudit.advisoryCount} advisory`
                    : `All ${deliverabilityAudit.passCount} inbox checks passed`}
                </span>
              </div>
              <button
                type="button"
                data-testid="deliverability-toggle-btn"
                onClick={() => setShowReadinessDetails((v) => !v)}
                className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                {showReadinessDetails ? 'Hide' : 'Details'}
                {showReadinessDetails ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            {showReadinessDetails && (
              <div className="divide-y divide-slate-200/80 border-t border-slate-200/80 pt-1">
                {deliverabilityAudit.checks.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`deliverability-check-${item.id}`}
                    className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      {item.severity === 'pass' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      ) : item.severity === 'warning' ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                      ) : (
                        <Info className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-800">{item.label}</span>
                        <span className="text-slate-400 mx-1.5" aria-hidden="true">·</span>
                        <span className="text-slate-600">{item.detail}</span>
                      </div>
                    </div>
                    {item.fixAction && item.fixLabel && (
                      <button
                        type="button"
                        data-testid={`deliverability-fix-${item.fixAction}`}
                        onClick={() => handleDeliverabilityFix(item.fixAction!)}
                        className="min-h-[28px] px-2.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-semibold text-slate-800 whitespace-nowrap shrink-0 self-start sm:self-center"
                      >
                        {item.fixLabel}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Live Send Progress Bar */}
          {(isSending || lastSummary) && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800">
                  {isSending
                    ? `Sending emails… ${progressProcessed} / ${progressTotal}`
                    : `Completed (${lastSummary?.mode}): ${lastSummary?.sent} sent, ${lastSummary?.failed} failed${
                        lastSummary?.retried ? ` · ${lastSummary.retried} recovered via auto-retry` : ''
                      }`}
                </span>
                <span className="font-mono-tabular font-bold text-[var(--brand-primary)] shrink-0">
                  {isSending ? `${progressPct}%` : 'Done'}
                </span>
              </div>
              {isSending && dispatchStatusNote && (
                <div className="text-[11px] text-slate-600">{dispatchStatusNote}</div>
              )}
              <div className="h-2 w-full rounded-full bg-slate-200 overflow-hidden">
                <div
                  className="h-full bg-[var(--brand-primary)] transition-all duration-200"
                  style={{ width: `${isSending ? progressPct : 100}%` }}
                />
              </div>
            </div>
          )}

          {/* Visible Failure Diagnostics Summary */}
          {!isSending && failedCount > 0 && (
            <div className="rounded-xl border border-red-200 bg-red-50/75 px-3.5 py-2.5 text-xs text-red-900 space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                {failedCount} recipient{failedCount === 1 ? '' : 's'} could not be delivered:
              </div>
              <div className="text-[11px] text-red-800">
                {Array.from(new Set(Object.values(failedMap)))
                  .slice(0, 3)
                  .join(' · ')}
              </div>
            </div>
          )}

          {/* Quick 1-Click Test Email Strip */}
          {showTestEmailBox && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900">
                  Send Single Test Email (Verifies Inbox Delivery)
                </span>
                <button
                  type="button"
                  onClick={() => setShowTestEmailBox(false)}
                  aria-label="Close test email box"
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  type="email"
                  value={testRecipientEmail}
                  onChange={(e) => setTestRecipientEmail(e.target.value)}
                  placeholder="your-email@gmail.com"
                  aria-label="Test recipient email address"
                  className="flex-1 h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900"
                />
                <button
                  type="button"
                  data-testid="brevo-send-test-confirm-btn"
                  disabled={sendingTestEmail || !testRecipientEmail.trim()}
                  onClick={() => void handleSendTestEmail()}
                  className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  {sendingTestEmail ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  {sendingTestEmail ? 'Sending Test…' : 'Send Test Now'}
                </button>
              </div>
            </div>
          )}

          {/* Optional Brevo Campaign Scheduler Drawer */}
          {showCampaignScheduler && (
            <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/40 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-xs font-bold text-slate-900">
                    Create Scheduled Email Campaign
                  </h4>
                  <p className="text-[11px] text-slate-600">
                    Prepares the {selectedRecipients.length} selected recipients into a contact list and creates a scheduled or instant email campaign.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCampaignScheduler(false)}
                  aria-label="Close campaign scheduler"
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="brevo-camp-name" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Campaign Name
                  </label>
                  <input
                    id="brevo-camp-name"
                    type="text"
                    value={campaignName}
                    onChange={(e) => setCampaignName(e.target.value)}
                    placeholder={`${activeForm?.title || settings.departmentName} Broadcast`}
                    className="w-full h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="brevo-camp-schedule" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Schedule Date &amp; Time (Optional)
                  </label>
                  <input
                    id="brevo-camp-schedule"
                    type="datetime-local"
                    value={campaignScheduledAt}
                    onChange={(e) => setCampaignScheduledAt(e.target.value)}
                    className="w-full h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={campaignSending || selectedRecipients.length === 0}
                  onClick={() => void handleCreateBrevoCampaign(false)}
                  className="min-h-[36px] px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {campaignSending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CalendarClock className="w-3.5 h-3.5" />}
                  {campaignScheduledAt ? 'Schedule Campaign' : 'Save Campaign Draft'}
                </button>
                <button
                  type="button"
                  disabled={campaignSending || selectedRecipients.length === 0}
                  onClick={() => void handleCreateBrevoCampaign(true)}
                  className="min-h-[36px] px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {campaignSending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  Create &amp; Send Campaign Now
                </button>
              </div>
            </div>
          )}

          {/* Primary Action Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="brevo-send-bulk-btn"
                disabled={isSending || selectedRecipients.length === 0}
                onClick={() => void runBulkSend(selectedRecipients)}
                className="min-h-[42px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shadow-xs transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {isSending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Send className="w-4 h-4" />
                )}
                <span>
                  {isSending
                    ? 'Sending…'
                    : `Send to ${selectedRecipients.length.toLocaleString()} Recipient${selectedRecipients.length === 1 ? '' : 's'}`}
                </span>
              </button>

              {isSending && (
                <button
                  type="button"
                  onClick={() => {
                    pauseRequestedRef.current = true;
                  }}
                  className="min-h-[42px] px-3.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-xs font-semibold text-amber-900 inline-flex items-center gap-1.5"
                >
                  <Pause className="w-3.5 h-3.5" />
                  Stop
                </button>
              )}

              {!isSending && failedCount > 0 && (
                <button
                  type="button"
                  onClick={handleRetryFailed}
                  className="min-h-[42px] px-3.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 inline-flex items-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Retry Failed ({failedCount})
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="brevo-test-toggle-btn"
                onClick={() => setShowTestEmailBox((prev) => !prev)}
                className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Mail className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                Send Test
              </button>
              <button
                type="button"
                data-testid="brevo-campaign-toggle-btn"
                onClick={() => setShowCampaignScheduler((prev) => !prev)}
                className="min-h-[38px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <CalendarClock className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                Schedule Campaign
              </button>
            </div>
          </div>
        </section>
      </div>
      )}
    </div>
  );
};
