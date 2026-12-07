import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Copy,
  Inbox,
  Mail,
  MessageCircle,
  MessageSquarePlus,
  Phone,
  Reply,
  Search,
  Send,
  Settings2,
  Trash2,
  ExternalLink,
  Check,
  X,
} from 'lucide-react';
import type { DeptForm, DeptSettings } from '../types';
import type { FormEmailThread } from '../utils/formEmailInbox';
import {
  appendFormReferenceToSubject,
  buildFormQueryPortalUrl,
  buildGmailForwarderAppsScript,
  computeFormEmailStats,
} from '../utils/formEmailInbox';
import {
  buildBrandedEmailHtml,
  buildEmailWhatsAppUrl,
  isValidEmailAddress,
} from '../utils/brevoEmailEngine';
import { sendBrevoSingleEmail } from '../services/brevoClient';
import { ConfirmDialog } from './ConfirmDialog';

interface FormEmailInboxPanelProps {
  forms: DeptForm[];
  settings: DeptSettings;
  threads: FormEmailThread[];
  defaultFormId?: string;
  initialThreadId?: string;
  onSelectForm?: (formId: string) => void;
  senderName: string;
  senderEmail: string;
  replyToEmail: string;
  queryPhone?: string;
  queryWhatsApp?: string;
  mailConnected: boolean;
  onUpsertThread: (thread: FormEmailThread, isNew?: boolean) => Promise<void> | void;
  onDeleteThread: (threadId: string) => Promise<void> | void;
  onClearThreads?: (scope: 'sent' | 'resolved' | 'all') => Promise<number | void> | number | void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const FormEmailInboxPanel: React.FC<FormEmailInboxPanelProps> = ({
  forms,
  settings,
  threads,
  defaultFormId,
  initialThreadId,
  onSelectForm,
  senderName,
  senderEmail,
  replyToEmail,
  queryPhone,
  queryWhatsApp,
  mailConnected,
  onUpsertThread,
  onDeleteThread,
  onClearThreads,
  onToast,
}) => {
  const [selectedFormId, setSelectedFormId] = useState<string>(defaultFormId || 'ALL');
  const [filterTab, setFilterTab] = useState<'all' | 'queries' | 'resolved' | 'sent'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [activeThreadId, setActiveThreadId] = useState<string>(initialThreadId || '');
  const [replyDraft, setReplyDraft] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const [clearMenuOpen, setClearMenuOpen] = useState(false);
  const [pendingClearScope, setPendingClearScope] = useState<'sent' | 'resolved' | 'all' | null>(null);

  // Keep local form filter synchronized with the global selected form
  useEffect(() => {
    if (!defaultFormId) return;
    if (defaultFormId === 'ALL' || forms.some((f) => f.id === defaultFormId)) {
      setSelectedFormId(defaultFormId);
    }
  }, [defaultFormId, forms]);

  // Auto-focus a specific thread when jumped to from Home Dashboard or Notifications
  useEffect(() => {
    if (!initialThreadId) return;
    const match = threads.find((t) => t.id === initialThreadId);
    if (match) {
      setSelectedFormId(
        match.formId && forms.some((f) => f.id === match.formId) ? match.formId : 'ALL'
      );
      setFilterTab(match.direction === 'inbound' ? 'queries' : 'all');
      setActiveThreadId(match.id);
    }
  }, [initialThreadId, threads, forms]);

  // Manual query log modal & Auto-Sync setup drawer
  const [showManualModal, setShowManualModal] = useState(false);
  const [manualFormId, setManualFormId] = useState(
    (defaultFormId && defaultFormId !== 'ALL' ? defaultFormId : '') || forms[0]?.id || 'general-portal'
  );
  const [manualName, setManualName] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [manualSubject, setManualSubject] = useState('');
  const [manualBody, setManualBody] = useState('');

  useEffect(() => {
    if (forms.length > 0 && (!manualFormId || manualFormId === 'general-portal')) {
      setManualFormId(
        defaultFormId && defaultFormId !== 'ALL' && forms.some((f) => f.id === defaultFormId)
          ? defaultFormId
          : forms[0].id
      );
    }
  }, [forms, defaultFormId, manualFormId]);

  const [showSyncDrawer, setShowSyncDrawer] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const webhookUrl = `${origin}/api/brevo/inbound`;

  const scopedThreads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return threads
      .filter((t) => {
        if (selectedFormId !== 'ALL' && t.formId !== selectedFormId) return false;
        if (filterTab === 'queries' && !(t.direction === 'inbound' && t.status !== 'resolved')) {
          return false;
        }
        if (filterTab === 'resolved' && !(t.direction === 'inbound' && t.status === 'resolved')) {
          return false;
        }
        if (filterTab === 'sent' && t.direction !== 'outbound') return false;
        if (q) {
          const hay = `${t.senderName} ${t.senderEmail} ${t.recipientEmail} ${t.subject} ${t.bodyText} ${t.formTitle}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [threads, selectedFormId, filterTab, searchTerm]);

  const stats = useMemo(
    () => computeFormEmailStats(threads, selectedFormId === 'ALL' ? undefined : selectedFormId),
    [threads, selectedFormId]
  );

  const activeThread = useMemo(() => {
    if (scopedThreads.length === 0) return null;
    return scopedThreads.find((t) => t.id === activeThreadId) || scopedThreads[0];
  }, [scopedThreads, activeThreadId]);

  const activeForm = useMemo(() => {
    const targetId = selectedFormId !== 'ALL' ? selectedFormId : forms[0]?.id || '';
    return forms.find((f) => f.id === targetId) || null;
  }, [forms, selectedFormId]);

  const activeQueryPortalUrl = useMemo(() => {
    if (!activeForm) return '';
    return buildFormQueryPortalUrl({
      formId: activeForm.id,
      origin,
      orgId: settings.departmentId,
    });
  }, [activeForm, origin, settings.departmentId]);

  const handleCopy = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      onToast(`${label} copied.`, 'success');
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      onToast(`Unable to copy ${label}.`, 'warning');
    }
  };

  const handleSendReply = async () => {
    if (!activeThread) return;
    const text = replyDraft.trim();
    if (!text) {
      onToast('Write a reply message first.', 'warning');
      return;
    }
    const targetEmail =
      activeThread.direction === 'inbound' ? activeThread.senderEmail : activeThread.recipientEmail;
    const targetName =
      activeThread.direction === 'inbound'
        ? activeThread.senderName
        : activeThread.recipientName || 'Participant';

    if (!isValidEmailAddress(targetEmail)) {
      onToast('Recipient email address is not valid.', 'error');
      return;
    }

    setSendingReply(true);
    try {
      const replySubject = appendFormReferenceToSubject(
        activeThread.subject.toLowerCase().startsWith('re:')
          ? activeThread.subject
          : `Re: ${activeThread.subject}`,
        activeThread.formId
      );
      const queryLink = buildFormQueryPortalUrl({
        formId: activeThread.formId,
        origin,
        orgId: settings.departmentId,
        studentName: targetName,
        studentEmail: targetEmail,
      });
      const htmlContent = buildBrandedEmailHtml({
        subject: replySubject,
        bodyText: `Dear ${targetName},\n\n${text}\n\nRegards,\n${senderName || settings.departmentName}`,
        settings,
        recipient: {
          id: activeThread.id,
          sourceType: 'contact',
          email: targetEmail,
          name: targetName,
          regNo: '',
          formId: activeThread.formId,
          formTitle: activeThread.formTitle,
          formCategory: 'General',
          certificateId: '',
          verificationCode: '',
          verificationUrl: '',
          formUrl: origin ? `${origin}/?form=${encodeURIComponent(activeThread.formId)}` : '',
        },
        includeSummaryCard: false,
        includeVerificationBox: false,
        categoryLabel: 'Query Response',
        replyToEmail: replyToEmail || senderEmail,
        queryPhone,
        queryWhatsApp,
        queryPortalUrl: queryLink,
        origin,
        forDelivery: true,
      });

      let messageId = '';
      if (mailConnected) {
        const res = await sendBrevoSingleEmail({
          to: { email: targetEmail, name: targetName },
          sender: { name: senderName || settings.departmentName, email: senderEmail || undefined },
          replyTo: replyToEmail ? { email: replyToEmail, name: senderName } : undefined,
          subject: replySubject,
          htmlContent,
          textContent: text,
          tags: ['form-query-reply', activeThread.formId],
        });
        if (!res.ok) {
          onToast(res.error || 'Could not send email reply.', 'error');
          setSendingReply(false);
          return;
        }
        messageId = res.messageId || '';
      } else {
        onToast('Mail service is offline — reply saved locally in thread.', 'warning');
      }

      const nowIso = new Date().toISOString();
      const updated: FormEmailThread = {
        ...activeThread,
        status: activeThread.direction === 'inbound' ? 'replied' : activeThread.status,
        updatedAt: nowIso,
        replies: [
          ...activeThread.replies,
          {
            id: `rep-${Date.now()}`,
            direction: 'outbound',
            senderName: senderName || settings.departmentName || 'Department Coordinator',
            senderEmail: senderEmail || replyToEmail || 'coordinator@uetmardan.edu.pk',
            text,
            sentAt: nowIso,
            messageId: messageId || undefined,
          },
        ],
      };
      await onUpsertThread(updated, false);
      setReplyDraft('');
      if (mailConnected) {
        onToast(`Email reply sent to ${targetEmail}.`, 'success');
      }
    } finally {
      setSendingReply(false);
    }
  };

  const handleToggleResolved = async (thread: FormEmailThread) => {
    const nextStatus = thread.status === 'resolved' ? 'open' : 'resolved';
    await onUpsertThread({ ...thread, status: nextStatus, updatedAt: new Date().toISOString() }, false);
    onToast(nextStatus === 'resolved' ? 'Marked query as resolved.' : 'Reopened query.', 'info');
  };

  const handleSaveManualQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    const matchedForm =
      manualFormId === 'general-portal'
        ? null
        : forms.find((f) => f.id === manualFormId) || forms[0] || null;
    const resolvedFormId = matchedForm?.id || 'general-portal';
    const resolvedFormTitle =
      matchedForm?.title || `${settings.departmentName || 'Department'} — General Inquiries`;
    if (!manualName.trim() || !isValidEmailAddress(manualEmail.trim()) || !manualBody.trim()) {
      onToast('Enter student name, valid email, and message.', 'warning');
      return;
    }
    const nowIso = new Date().toISOString();
    const newThread: FormEmailThread = {
      id: `fmail-in-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      formId: resolvedFormId,
      formTitle: resolvedFormTitle,
      workspaceId: settings.departmentId,
      direction: 'inbound',
      source: 'manual-log',
      status: 'open',
      senderName: manualName.trim(),
      senderEmail: manualEmail.trim().toLowerCase(),
      senderPhone: manualPhone.trim() || undefined,
      recipientEmail: replyToEmail || senderEmail || 'coordinator@uetmardan.edu.pk',
      subject: manualSubject.trim() || `Query regarding ${resolvedFormTitle}`,
      bodyText: manualBody.trim(),
      replies: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    setSelectedFormId(matchedForm ? matchedForm.id : 'ALL');
    setActiveThreadId(newThread.id);
    setShowManualModal(false);
    setManualName('');
    setManualEmail('');
    setManualPhone('');
    setManualSubject('');
    setManualBody('');
    onToast(`Logged student query under "${resolvedFormTitle}".`, 'success');
    void onUpsertThread(newThread, true);
  };

  return (
    <div data-testid="form-email-inbox-panel" className="space-y-4">
      {/* Top Toolbar: Specific Form Selector + Stats + Quick Actions */}
      <div className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-2">
              <Inbox className="w-4 h-4 text-[var(--brand-primary)]" />
              Form Emails &amp; Student Queries Inbox
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              View sent emails and incoming student queries organized by each specific form, and reply directly.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {activeQueryPortalUrl && (
              <button
                type="button"
                data-testid="copy-form-query-link-btn"
                onClick={() => handleCopy('query-link', activeQueryPortalUrl, 'Student Query Link')}
                className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
              >
                {copiedKey === 'query-link' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-slate-500" />
                )}
                Copy Query Form Link
              </button>
            )}
            <button
              type="button"
              data-testid="open-manual-query-btn"
              onClick={() => {
                setManualFormId(selectedFormId !== 'ALL' ? selectedFormId : forms[0]?.id || '');
                setShowManualModal(true);
              }}
              className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
            >
              <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
              Log Query
            </button>
            <button
              type="button"
              data-testid="toggle-email-sync-setup-btn"
              onClick={() => setShowSyncDrawer((prev) => !prev)}
              className={`h-8 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                showSyncDrawer
                  ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-[var(--brand-primary)]'
                  : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" />
              Auto-Sync Replies
            </button>
            {onClearThreads && threads.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  data-testid="inbox-clear-logs-menu-btn"
                  onClick={() => setClearMenuOpen((prev) => !prev)}
                  className="h-8 px-3 rounded-lg border border-red-200 bg-red-50/70 hover:bg-red-100/80 text-xs font-semibold text-red-700 inline-flex items-center gap-1.5 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear Logs
                </button>
                {clearMenuOpen && (
                  <div
                    data-testid="inbox-clear-logs-menu"
                    className="absolute right-0 mt-1.5 w-56 rounded-xl bg-white border border-slate-200 shadow-lg py-1.5 z-30"
                  >
                    <button
                      type="button"
                      data-testid="inbox-clear-sent-btn"
                      onClick={() => {
                        setClearMenuOpen(false);
                        setPendingClearScope('sent');
                      }}
                      className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center justify-between"
                    >
                      <span>Clear Sent Email Logs</span>
                      <span className="font-mono-tabular text-[11px] text-slate-400">
                        {threads.filter((t) => t.direction === 'outbound').length}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="inbox-clear-resolved-btn"
                      onClick={() => {
                        setClearMenuOpen(false);
                        setPendingClearScope('resolved');
                      }}
                      className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center justify-between"
                    >
                      <span>Clear Resolved Queries</span>
                      <span className="font-mono-tabular text-[11px] text-slate-400">
                        {threads.filter((t) => t.direction === 'inbound' && t.status === 'resolved').length}
                      </span>
                    </button>
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      data-testid="inbox-clear-all-btn"
                      onClick={() => {
                        setClearMenuOpen(false);
                        setPendingClearScope('all');
                      }}
                      className="w-full px-3.5 py-2 text-left text-xs font-semibold text-red-700 hover:bg-red-50 flex items-center justify-between"
                    >
                      <span>Clear All Inbox Logs</span>
                      <span className="font-mono-tabular text-[11px] text-red-500">
                        {threads.length}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Specific Form Picker + Filter Tabs */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-5">
            <label htmlFor="inbox-form-select" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Filter by Specific Form
            </label>
            <select
              id="inbox-form-select"
              data-testid="inbox-form-select"
              value={selectedFormId}
              onChange={(e) => {
                const nextVal = e.target.value;
                setSelectedFormId(nextVal);
                setActiveThreadId('');
                if (nextVal !== 'ALL' && onSelectForm) {
                  onSelectForm(nextVal);
                }
              }}
              className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-900 bg-white"
            >
              <option value="ALL">All Forms ({threads.length} emails &amp; queries)</option>
              {forms.map((f) => {
                const fStats = computeFormEmailStats(threads, f.id);
                return (
                  <option key={f.id} value={f.id}>
                    {f.title} — {fStats.openQueries} open · {fStats.total} total
                  </option>
                );
              })}
            </select>
          </div>

          <div className="md:col-span-4">
            <label htmlFor="inbox-search-input" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Search Student, Email, or Subject
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="inbox-search-input"
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search queries or sent mail..."
                className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-200 text-xs text-slate-900"
              />
            </div>
          </div>

          <div className="md:col-span-3 flex items-center gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200/80">
            {(
              [
                { id: 'all', label: `All (${stats.total})` },
                { id: 'queries', label: `Queries (${stats.openQueries + stats.repliedQueries})` },
                { id: 'sent', label: `Sent (${stats.sentEmails})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFilterTab(t.id)}
                className={`flex-1 h-7 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap px-1.5 ${
                  filterTab === t.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Collapsible Auto-Sync Email Replies Helper */}
        {showSyncDrawer && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3.5 space-y-3 text-xs text-slate-700">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-bold text-slate-900">
                  How Student Queries Arrive Automatically for Each Form
                </p>
                <p className="text-slate-600 mt-0.5">
                  1) Every outgoing email includes a <strong>Submit Query Online</strong> link tied to that form — student questions land here immediately.
                  2) To also auto-import direct email replies sent to <strong>{replyToEmail || senderEmail || 'your university inbox'}</strong>, copy the script below into Google Apps Script.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSyncDrawer(false)}
                aria-label="Close auto-sync setup"
                className="p-1 rounded-md text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <div className="rounded-lg bg-white border border-slate-200 p-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Inbound Receiver Endpoint
                  </div>
                  <div className="font-mono text-[11px] text-slate-800 truncate">{webhookUrl}</div>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy('webhook', webhookUrl, 'Inbound Endpoint URL')}
                  className="shrink-0 h-7 px-2.5 rounded-md border border-slate-200 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                >
                  {copiedKey === 'webhook' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  Copy
                </button>
              </div>
              <div className="rounded-lg bg-white border border-slate-200 p-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Gmail Auto-Forwarder Script
                  </div>
                  <div className="text-[11px] text-slate-600 truncate">
                    Forwards replies tagged with [REF:formId] every 5 mins
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy('apps-script', buildGmailForwarderAppsScript(webhookUrl), 'Gmail Sync Script')
                  }
                  className="shrink-0 h-7 px-2.5 rounded-md bg-[var(--brand-primary)] text-white text-[11px] font-semibold hover:opacity-95 inline-flex items-center gap-1"
                >
                  {copiedKey === 'apps-script' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  Copy Script
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Split Master-Detail Inbox View */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Thread List */}
        <div className="lg:col-span-5 rounded-2xl bg-white border border-slate-200 overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-700">
              {scopedThreads.length} {scopedThreads.length === 1 ? 'Message' : 'Messages'}
            </span>
            {stats.openQueries > 0 && (
              <span className="text-[11px] font-semibold text-amber-700">
                {stats.openQueries} awaiting reply
              </span>
            )}
          </div>

          {scopedThreads.length === 0 ? (
            <div className="p-8 text-center space-y-2.5">
              <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 mx-auto flex items-center justify-center">
                <Mail className="w-5 h-5" />
              </div>
              <p className="text-sm font-semibold text-slate-800">No form emails or queries yet</p>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">
                Sent broadcasts for this form and incoming student queries submitted via the form query link will appear here automatically.
              </p>
              {activeQueryPortalUrl && (
                <a
                  href={activeQueryPortalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--brand-primary)] hover:underline pt-1"
                >
                  Preview Student Query Page <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
              {scopedThreads.map((t) => {
                const isSelected = activeThread?.id === t.id;
                const isInbound = t.direction === 'inbound';
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveThreadId(t.id)}
                    className={`w-full text-left px-4 py-3 transition-colors block ${
                      isSelected ? 'bg-[var(--brand-soft-bg)]/60' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 truncate">
                        {isInbound ? t.senderName : `To: ${t.recipientName || t.recipientEmail}`}
                      </span>
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wide shrink-0 px-1.5 py-0.5 rounded ${
                          isInbound
                            ? t.status === 'resolved'
                              ? 'bg-slate-100 text-slate-600'
                              : t.status === 'replied'
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-amber-100 text-amber-800'
                            : 'bg-blue-50 text-blue-700'
                        }`}
                      >
                        {isInbound ? t.status : t.recipientCount && t.recipientCount > 1 ? `Sent (${t.recipientCount})` : 'Sent'}
                      </span>
                    </div>
                    <div className="text-xs font-semibold text-slate-800 truncate mt-0.5">
                      {t.subject}
                    </div>
                    <div className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">
                      {t.bodyText}
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1.5 text-[10px] text-slate-400">
                      <span className="truncate font-medium text-slate-500">{t.formTitle}</span>
                      <span className="shrink-0">
                        {new Date(t.updatedAt).toLocaleDateString('en-US', {
                          month: 'short',
                          day: 'numeric',
                        })}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Thread Detail & Inline Email Reply Composer */}
        <div className="lg:col-span-7 rounded-2xl bg-white border border-slate-200 overflow-hidden">
          {!activeThread ? (
            <div className="p-10 text-center text-xs text-slate-500">
              Select a form email or student query on the left to inspect details and reply.
            </div>
          ) : (
            <div className="flex flex-col">
              {/* Thread Header */}
              <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/60 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--brand-primary)]">
                      {activeThread.formTitle}
                    </div>
                    <h4 className="text-sm font-bold text-slate-900 mt-0.5 break-words">
                      {activeThread.subject}
                    </h4>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {activeThread.direction === 'inbound' && (
                      <button
                        type="button"
                        onClick={() => handleToggleResolved(activeThread)}
                        className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        {activeThread.status === 'resolved' ? 'Reopen' : 'Mark Resolved'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void onDeleteThread(activeThread.id);
                        setActiveThreadId('');
                      }}
                      aria-label="Delete message thread"
                      className="h-7 w-7 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:text-rose-600 text-slate-400 inline-flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Participant Contact Bar */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                  <span>
                    <strong className="text-slate-800">From:</strong> {activeThread.senderName} ({activeThread.senderEmail})
                  </span>
                  {activeThread.senderPhone && (
                    <>
                      <a
                        href={`tel:${activeThread.senderPhone.replace(/[^+\d]/g, '')}`}
                        className="inline-flex items-center gap-1 text-[var(--brand-primary)] font-semibold hover:underline"
                      >
                        <Phone className="w-3 h-3" /> {activeThread.senderPhone}
                      </a>
                      {buildEmailWhatsAppUrl(activeThread.senderPhone) && (
                        <a
                          href={buildEmailWhatsAppUrl(activeThread.senderPhone)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-emerald-700 font-semibold hover:underline"
                        >
                          <MessageCircle className="w-3 h-3" /> WhatsApp
                        </a>
                      )}
                    </>
                  )}
                  <span className="inline-flex items-center gap-1 text-slate-400">
                    <Clock className="w-3 h-3" />
                    {new Date(activeThread.createdAt).toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Conversation Body */}
              <div className="p-5 space-y-3 max-h-[340px] overflow-y-auto bg-white">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs text-slate-800 whitespace-pre-wrap leading-relaxed">
                  {activeThread.bodyText}
                </div>

                {activeThread.replies.map((rep) => (
                  <div
                    key={rep.id}
                    className={`rounded-xl border p-3.5 text-xs space-y-1 ${
                      rep.direction === 'outbound'
                        ? 'border-blue-100 bg-blue-50/50 ml-4'
                        : 'border-amber-100 bg-amber-50/50 mr-4'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-700">
                      <span>
                        {rep.senderName} ({rep.senderEmail})
                      </span>
                      <span className="text-slate-400 font-normal">
                        {new Date(rep.sentAt).toLocaleString()}
                      </span>
                    </div>
                    <div className="text-slate-800 whitespace-pre-wrap leading-relaxed">
                      {rep.text}
                    </div>
                  </div>
                ))}
              </div>

              {/* Direct Reply Composer */}
              <div className="p-4 border-t border-slate-100 bg-slate-50/50 space-y-2.5">
                <label htmlFor="inbox-reply-textarea" className="block text-xs font-bold text-slate-700 inline-flex items-center gap-1.5">
                  <Reply className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                  Reply Directly by Email to{' '}
                  {activeThread.direction === 'inbound'
                    ? activeThread.senderEmail
                    : activeThread.recipientEmail}
                </label>
                <textarea
                  id="inbox-reply-textarea"
                  data-testid="inbox-reply-textarea"
                  rows={3}
                  value={replyDraft}
                  onChange={(e) => setReplyDraft(e.target.value)}
                  placeholder="Write your official response — it will be emailed with your department/university branding and saved in this thread..."
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500">
                    Automatically tagged with [REF:{activeThread.formId}] for form tracking
                  </span>
                  <button
                    type="button"
                    data-testid="inbox-send-reply-btn"
                    disabled={sendingReply || !replyDraft.trim()}
                    onClick={handleSendReply}
                    className="h-9 px-4 rounded-xl bg-[var(--brand-primary)] text-white text-xs font-bold inline-flex items-center gap-1.5 hover:opacity-95 disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sendingReply ? 'Sending...' : 'Send Email Reply'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Manual Query Log Modal */}
      {showManualModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveManualQuery}
            className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-xl p-5 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">Log Student Email / Query</h4>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Specific Form</label>
              <select
                value={manualFormId}
                onChange={(e) => setManualFormId(e.target.value)}
                className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs bg-white"
              >
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title}
                  </option>
                ))}
                <option value="general-portal">General Department Inquiry</option>
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Student Name</label>
                <input
                  type="text"
                  required
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  placeholder="Ayesha Khan"
                  className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Student Email</label>
                <input
                  type="email"
                  required
                  value={manualEmail}
                  onChange={(e) => setManualEmail(e.target.value)}
                  placeholder="student@uetmardan.edu.pk"
                  className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Phone / WhatsApp (Optional)</label>
                <input
                  type="tel"
                  value={manualPhone}
                  onChange={(e) => setManualPhone(e.target.value)}
                  placeholder="0300 1234567"
                  className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Subject</label>
                <input
                  type="text"
                  value={manualSubject}
                  onChange={(e) => setManualSubject(e.target.value)}
                  placeholder="Question about certificate"
                  className="w-full h-9 rounded-lg border border-slate-200 px-3 text-xs"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Query Message</label>
              <textarea
                rows={3}
                required
                value={manualBody}
                onChange={(e) => setManualBody(e.target.value)}
                placeholder="Paste the student's email or question..."
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="h-9 px-3.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-9 px-4 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-bold"
              >
                Save to Form Inbox
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={pendingClearScope !== null}
        title={
          pendingClearScope === 'all'
            ? 'Clear All Inbox & Email Logs?'
            : pendingClearScope === 'sent'
            ? 'Clear Sent Email Logs?'
            : 'Clear Resolved Student Queries?'
        }
        description={
          pendingClearScope === 'all'
            ? 'This removes every student query thread and outbound email log from this workspace (both local storage and cloud sync) to free up storage.'
            : pendingClearScope === 'sent'
            ? 'This removes all outbound broadcast email log entries while keeping incoming student queries intact.'
            : 'This removes only student queries already marked as Resolved. Open and replied queries will remain untouched.'
        }
        confirmLabel={
          pendingClearScope === 'all'
            ? 'Clear All Logs'
            : pendingClearScope === 'sent'
            ? 'Clear Sent Logs'
            : 'Clear Resolved'
        }
        destructive
        onCancel={() => setPendingClearScope(null)}
        onConfirm={() => {
          const scope = pendingClearScope;
          setPendingClearScope(null);
          if (!scope || !onClearThreads) return;
          void Promise.resolve(onClearThreads(scope)).then((removed) => {
            setActiveThreadId('');
            const count = typeof removed === 'number' ? removed : 0;
            onToast(
              count > 0
                ? `Cleared ${count} inbox log ${count === 1 ? 'entry' : 'entries'} successfully.`
                : 'No matching inbox logs to clear.',
              count > 0 ? 'success' : 'info'
            );
          });
        }}
      />
    </div>
  );
};
