import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckSquare,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Link2,
  Mail,
  MessageSquare,
  Pin as PinIcon,
  Plus,
  QrCode,
  ScanText,
  Search,
  Share2,
  Square,
  StickyNote,
  Table,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type {
  AutomationLogEntry,
  ContactCategory,
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  EventAutomationConfig,
  FormRecord,
  NoteColor,
} from '../types';
import {
  buildParticipantMailtoUrl,
  buildShareableFormUrl,
  buildWhatsAppChatUrl,
  extractParticipantName,
  extractRecordPhone,
  formatAnnouncementPost,
} from '../utils/deptLogic';
import { preserveExactPhoneString } from '../utils/phoneFormat';
import {
  exportParticipantContactsToCsv,
  exportParticipantContactsToExcel,
  exportParticipantContactsToPdf,
  type ParticipantContactExportRow,
} from '../services/exports';
import {
  buildInternalShortFormUrl,
  readCachedShortLink,
  shortenFormShareUrl,
} from '../utils/linkShortener';
import { QrVerificationScanner } from './QrVerificationScanner';
import { LivePageDataScanner } from './LivePageDataScanner';
import { AutomationCenterPanel } from './AutomationCenterPanel';

export type ToolSubTab = 'automation' | 'qr-scanner' | 'page-scanner' | 'contacts' | 'notes';

interface ToolsViewProps {
  activeSubTab: ToolSubTab;
  onChangeSubTab: (tab: ToolSubTab) => void;
  workspaceId?: string;
  forms: DeptForm[];
  records: FormRecord[];
  contacts: DeptContact[];
  notes: DeptNote[];
  settings: DeptSettings;
  selectedFormId?: string;
  onSelectForm?: (formId: string) => void;
  automationLogs?: AutomationLogEntry[];
  isRunningAutomationSweep?: boolean;
  onUpdateAutomationConfig?: (patch: Partial<EventAutomationConfig>) => void;
  onRunAutomationSweepNow?: () => void;
  onClearAutomationLogs?: () => void;
  onOpenScannedRecord: (record: FormRecord, verificationCode: string) => void;
  onCommitNewTable: (form: DeptForm, records: FormRecord[]) => void;
  onAppendToExistingForm: (formId: string, records: FormRecord[]) => void;
  onAddContact: (contact: DeptContact) => void;
  onUpdateContact: (contact: DeptContact) => void;
  onDeleteContact: (id: string) => void;
  onAddNote: (note: DeptNote) => void;
  onUpdateNote: (note: DeptNote) => void;
  onDeleteNote: (id: string) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const NOTE_BG_MAP: Record<NoteColor, string> = {
  white: 'bg-white border-slate-200',
  sage: 'bg-[#F4FAF0] border-[#CFE6BE]',
  amber: 'bg-amber-50/80 border-amber-200',
  sky: 'bg-sky-50/80 border-sky-200',
  rose: 'bg-rose-50/80 border-rose-200',
};

export const ToolsView: React.FC<ToolsViewProps> = ({
  activeSubTab,
  onChangeSubTab,
  workspaceId = 'default',
  forms,
  records,
  contacts,
  notes,
  settings,
  selectedFormId,
  onSelectForm,
  automationLogs = [],
  isRunningAutomationSweep = false,
  onUpdateAutomationConfig,
  onRunAutomationSweepNow,
  onClearAutomationLogs,
  onOpenScannedRecord,
  onCommitNewTable,
  onAppendToExistingForm,
  onAddContact,
  onUpdateContact,
  onDeleteContact,
  onAddNote,
  onUpdateNote,
  onDeleteNote,
  onToast,
}) => {
  const isSocietyPortal = settings.portalType === 'society';

  // === 1. Contacts & Broadcast State ===
  const [contactSearch, setContactSearch] = useState('');
  const [contactCategory, setContactCategory] = useState<'All' | ContactCategory>('All');
  const [contactExportFormId, setContactExportFormId] = useState<string>('ALL');
  const [exportingContactsKind, setExportingContactsKind] = useState<'pdf' | 'csv' | 'xlsx' | null>(null);
  const [contactFormOpen, setContactFormOpen] = useState(false);

  useEffect(() => {
    setContactCategory('All');
  }, [isSocietyPortal]);

  const exportableParticipantContacts = useMemo<ParticipantContactExportRow[]>(() => {
    const formMap = new Map(forms.map((f) => [f.id, f]));
    const scopedRecords =
      contactExportFormId === 'ALL'
        ? records
        : records.filter((r) => r.formId === contactExportFormId);

    const seen = new Set<string>();
    const rows: ParticipantContactExportRow[] = [];

    for (const rec of scopedRecords) {
      const form = formMap.get(rec.formId);
      const name = (extractParticipantName(rec, form) || '').trim();
      const phone = preserveExactPhoneString(extractRecordPhone(rec, form));
      if (!name && !phone) continue;
      const dedupeKey = `${name.toLowerCase()}|${phone.replace(/\s+/g, '')}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      rows.push({
        name: name || 'Participant',
        phone,
        sourceLabel: form?.title,
      });
    }

    // If exporting All forms and no participant rows exist yet, include saved directory contacts with phones
    if (contactExportFormId === 'ALL') {
      for (const c of contacts) {
        const name = (c.name || '').trim();
        const phone = preserveExactPhoneString(c.whatsapp);
        if (!phone) continue;
        const dedupeKey = `${name.toLowerCase()}|${phone.replace(/\s+/g, '')}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        rows.push({ name: name || 'Contact', phone });
      }
    }

    rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return rows;
  }, [forms, records, contacts, contactExportFormId]);

  const activeExportContactsTitle = useMemo(() => {
    if (contactExportFormId === 'ALL') return 'All Participant Contacts';
    const f = forms.find((item) => item.id === contactExportFormId);
    return f ? `${f.title} Contacts` : 'Participant Contacts';
  }, [contactExportFormId, forms]);

  const handleExportParticipantContacts = async (kind: 'pdf' | 'csv' | 'xlsx') => {
    if (exportableParticipantContacts.length === 0) {
      onToast('No participant contacts with phone numbers available for export.', 'warning');
      return;
    }
    setExportingContactsKind(kind);
    try {
      if (kind === 'csv') {
        const fileName = exportParticipantContactsToCsv(
          exportableParticipantContacts,
          activeExportContactsTitle
        );
        onToast(
          `Downloaded ${exportableParticipantContacts.length} contacts as CSV (${fileName}).`,
          'success'
        );
      } else if (kind === 'xlsx') {
        const fileName = exportParticipantContactsToExcel(
          exportableParticipantContacts,
          settings,
          activeExportContactsTitle
        );
        onToast(
          `Downloaded ${exportableParticipantContacts.length} contacts as Excel (${fileName}).`,
          'success'
        );
      } else {
        const fileName = await exportParticipantContactsToPdf(
          exportableParticipantContacts,
          settings,
          activeExportContactsTitle
        );
        onToast(
          `Downloaded ${exportableParticipantContacts.length} contacts as PDF (${fileName}).`,
          'success'
        );
      }
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Unable to export participant contacts.',
        'error'
      );
    } finally {
      setExportingContactsKind(null);
    }
  };
  const [editingContact, setEditingContact] = useState<DeptContact | null>(null);
  const [contactDraft, setContactDraft] = useState<Omit<DeptContact, 'id'>>({
    name: '',
    role: '',
    category: 'Faculty',
    semester: '',
    section: '',
    whatsapp: '',
    email: '',
    chatHandle: '',
  });
  const [internalDispatchFormId, setInternalDispatchFormId] = useState(
    selectedFormId || forms[0]?.id || ''
  );
  const dispatchFormId =
    selectedFormId && forms.some((f) => f.id === selectedFormId)
      ? selectedFormId
      : internalDispatchFormId;
  const setDispatchFormId = (nextId: string) => {
    setInternalDispatchFormId(nextId);
    if (nextId && onSelectForm) {
      onSelectForm(nextId);
    }
  };
  useEffect(() => {
    if (selectedFormId && forms.some((f) => f.id === selectedFormId)) {
      setInternalDispatchFormId(selectedFormId);
    }
  }, [selectedFormId, forms]);
  const [copiedLink, setCopiedLink] = useState(false);

  // === 2. Quick Notes State ===
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteColor, setNoteColor] = useState<NoteColor>('sage');
  const [noteDueDate, setNoteDueDate] = useState('');
  const [noteCheckDraft, setNoteCheckDraft] = useState('');
  const [noteSearch, setNoteSearch] = useState('');
  const [noteFilter, setNoteFilter] = useState<'all' | 'pinned' | 'checklist'>('all');

  const filteredNotes = [...notes]
    .filter((n) => {
      if (noteFilter === 'pinned' && !n.pinned) return false;
      if (noteFilter === 'checklist' && n.checklist.length === 0) return false;
      if (noteSearch.trim()) {
        const q = noteSearch.toLowerCase();
        return (
          n.title.toLowerCase().includes(q) ||
          n.content.toLowerCase().includes(q) ||
          n.checklist.some((item) => item.text.toLowerCase().includes(q))
        );
      }
      return true;
    })
    .sort((a, b) => {
      if (Number(b.pinned) !== Number(a.pinned)) {
        return Number(b.pinned) - Number(a.pinned);
      }
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });

  const todayIso = new Date().toISOString().slice(0, 10);

  const filteredContacts = contacts.filter((c) => {
    if (contactCategory !== 'All' && c.category !== contactCategory) return false;
    if (contactSearch.trim()) {
      const q = contactSearch.toLowerCase();
      return (
        c.name.toLowerCase().includes(q) ||
        c.role.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.whatsapp.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const handleSaveContact = (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactDraft.name.trim() || !contactDraft.role.trim()) {
      onToast('Name and role are required.', 'warning');
      return;
    }
    if (editingContact) {
      onUpdateContact({ ...editingContact, ...contactDraft });
      onToast(`Updated ${contactDraft.name} in live directory.`, 'success');
    } else {
      onAddContact({ id: `cnt-${Date.now()}`, ...contactDraft });
      onToast(`Added ${contactDraft.name} to directory.`, 'success');
    }
    setContactFormOpen(false);
    setEditingContact(null);
  };

  const selectedDispatchForm = forms.find((f) => f.id === dispatchFormId) || forms[0] || null;
  const selectedLongShareUrl = selectedDispatchForm
    ? buildShareableFormUrl(selectedDispatchForm.id, window.location.origin)
    : '';
  const instantBroadcastShortUrl = selectedDispatchForm
    ? buildInternalShortFormUrl(selectedDispatchForm.id, window.location.origin)
    : '';
  const [shortBroadcastUrl, setShortBroadcastUrl] = useState<string>('');

  useEffect(() => {
    if (!selectedDispatchForm || !selectedLongShareUrl) {
      setShortBroadcastUrl('');
      return;
    }
    let cancelled = false;
    const cached = readCachedShortLink(selectedLongShareUrl);
    setShortBroadcastUrl(cached?.shortUrl || instantBroadcastShortUrl);

    void shortenFormShareUrl({
      formId: selectedDispatchForm.id,
      longUrl: selectedLongShareUrl,
      origin: window.location.origin,
    })
      .then((res) => {
        if (!cancelled) setShortBroadcastUrl(res.shortUrl);
      })
      .catch(() => {
        if (!cancelled) setShortBroadcastUrl(instantBroadcastShortUrl || selectedLongShareUrl);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedDispatchForm?.id, selectedLongShareUrl, instantBroadcastShortUrl]);

  const selectedShareUrl = shortBroadcastUrl || instantBroadcastShortUrl || selectedLongShareUrl;
  const quickDispatchText = selectedDispatchForm
    ? formatAnnouncementPost(
        selectedDispatchForm,
        'friendly',
        settings,
        window.location.origin,
        selectedShareUrl
      )
    : `Hello from ${settings.departmentName}`;

  const handleCopyBroadcastLink = async () => {
    if (!selectedDispatchForm || !selectedLongShareUrl) return;
    try {
      const res = await shortenFormShareUrl({
        formId: selectedDispatchForm.id,
        longUrl: selectedLongShareUrl,
        origin: window.location.origin,
      });
      setShortBroadcastUrl(res.shortUrl);
      await navigator.clipboard.writeText(res.shortUrl);
      setCopiedLink(true);
      onToast(`Copied short form link (${res.shortUrl}).`, 'success');
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      onToast('Unable to access clipboard.', 'error');
    }
  };

  const handleCopyAnnouncement = async () => {
    try {
      await navigator.clipboard.writeText(quickDispatchText);
      onToast('Copied broadcast message with shortened form link.', 'success');
    } catch {
      onToast('Unable to access clipboard.', 'error');
    }
  };

  // === Notes Handlers ===
  const handleAddNoteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteTitle.trim() && !noteContent.trim()) {
      onToast('Enter a note title or content.', 'warning');
      return;
    }
    const items = noteCheckDraft
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((text, idx) => ({ id: `ck-${Date.now()}-${idx}`, text, done: false }));

    onAddNote({
      id: `note-${Date.now()}`,
      title: noteTitle.trim() || 'Quick Admin Note',
      content: noteContent.trim(),
      color: noteColor,
      pinned: false,
      dueDate: noteDueDate || undefined,
      checklist: items,
      updatedAt: new Date().toISOString(),
    });
    setNoteTitle('');
    setNoteContent('');
    setNoteCheckDraft('');
    setNoteDueDate('');
    onToast(isSocietyPortal ? 'Saved society note live.' : 'Saved departmental note live.', 'success');
  };

  return (
    <div className="space-y-6">
      {/* Sub-navigation Hub */}
      <section className="rounded-[24px] bg-luminous-banner border border-sky-200/80 p-4 sm:p-6 text-slate-900 shadow-[0_14px_34px_-24px_rgba(14,116,144,0.28)]">
        <div className="flex flex-col gap-3.5 sm:gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              {isSocietyPortal ? 'Society Tools Hub' : 'Departmental Tools Hub'}
            </h1>
            <p className="text-xs text-slate-600 mt-1">
              {isSocietyPortal
                ? 'Hands-free event autopilot, live QR verification scanner, camera page-to-table scanner, society cabinet & member directory, and cloud-synced admin notes'
                : 'Hands-free event autopilot, live QR verification scanner, camera page-to-table scanner, faculty & CR directory, and cloud-synced admin notes'}
            </p>
          </div>
          <div
            role="tablist"
            aria-label={isSocietyPortal ? 'Society tools' : 'Departmental tools'}
            className="grid grid-cols-2 sm:inline-flex flex-wrap items-center gap-1.5 sm:gap-1 p-1.5 sm:p-1 rounded-xl bg-white border border-sky-200/85 shadow-2xs w-full sm:w-auto sm:self-start"
          >
            {[
              { id: 'automation', label: 'Automation', icon: Zap },
              { id: 'qr-scanner', label: 'QR Scanner', icon: QrCode },
              { id: 'page-scanner', label: 'Page Scanner', icon: ScanText },
              { id: 'contacts', label: 'Contacts & Share', icon: Users },
              { id: 'notes', label: 'Quick Notes', icon: StickyNote },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  data-testid={`tools-tab-${item.id}`}
                  aria-selected={activeSubTab === item.id}
                  onClick={() => onChangeSubTab(item.id as ToolSubTab)}
                  className={`min-h-[42px] sm:min-h-[38px] px-3 sm:px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    item.id === 'automation' ? 'col-span-2 sm:col-span-1 ' : ''
                  }${
                    activeSubTab === item.id
                      ? 'bg-[var(--brand-primary)] text-white shadow-xs'
                      : 'text-slate-700 hover:text-slate-950 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* === MODULE 0: HANDS-FREE EVENT AUTOMATION (AUTOPILOT) === */}
      {activeSubTab === 'automation' && (
        <AutomationCenterPanel
          workspaceId={workspaceId}
          forms={forms}
          records={records}
          automationConfig={settings.automation}
          automationLogs={automationLogs}
          isRunningSweep={isRunningAutomationSweep}
          onUpdateAutomationConfig={(patch) => onUpdateAutomationConfig?.(patch)}
          onRunSweepNow={() => onRunAutomationSweepNow?.()}
          onClearLogs={() => onClearAutomationLogs?.()}
        />
      )}

      {/* === MODULE 1: LIVE CAMERA QR VERIFICATION SCANNER === */}
      {activeSubTab === 'qr-scanner' && (
        <QrVerificationScanner
          forms={forms}
          records={records}
          settings={settings}
          onNavigateToRecord={onOpenScannedRecord}
          onToast={onToast}
        />
      )}

      {/* === MODULE 1B: LIVE PAGE DATA SCANNER (CAMERA -> SEPARATE TABLE) === */}
      {activeSubTab === 'page-scanner' && (
        <LivePageDataScanner
          forms={forms}
          settings={settings}
          onCommitNewTable={onCommitNewTable}
          onAppendToExistingForm={onAppendToExistingForm}
          onToast={onToast}
        />
      )}

      {/* === MODULE 2: DEPARTMENT CONTACTS & LIVE LINK SHARE === */}
      {activeSubTab === 'contacts' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Directory */}
          <section className="lg:col-span-8 rounded-2xl bg-white border border-slate-200 p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2
                  data-testid={isSocietyPortal ? 'society-directory-heading' : 'dept-directory-heading'}
                  className="text-base font-bold text-slate-900"
                >
                  {isSocietyPortal
                    ? 'Society Cabinet & Member Directory'
                    : 'Faculty, CR & Participant Directory'}
                </h2>
                <p className="text-xs text-slate-500">
                  {isSocietyPortal
                    ? 'Manage executive cabinet, faculty advisors, active members, volunteers & auto-saved event participants — tap any number for WhatsApp or email'
                    : 'Participant phone numbers from form entries are automatically saved here — tap any number for WhatsApp chat or email to message directly'}
                </p>
              </div>
              <button
                type="button"
                data-testid="add-directory-contact-btn"
                onClick={() => {
                  setEditingContact(null);
                  setContactDraft({
                    name: '',
                    role: '',
                    category: isSocietyPortal ? 'Executive Cabinet' : 'Class Rep (CR)',
                    semester: '',
                    section: '',
                    whatsapp: '',
                    email: '',
                    chatHandle: '',
                  });
                  setContactFormOpen(true);
                }}
                className="w-full sm:w-auto min-h-[44px] sm:min-h-[40px] px-4 py-2 rounded-xl bg-[var(--dept-accent)] hover:opacity-95 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shadow-xs active:scale-[0.99] transition-all"
              >
                <Plus className="w-4 h-4" />
                {isSocietyPortal ? 'Add Member' : 'Add Contact'}
              </button>
            </div>

            {/* Participant Contacts Download Bar (PDF, CSV, XLSX — Name & Exact Phone) */}
            <div
              data-testid="contacts-export-bar"
              className="rounded-xl border border-slate-200 bg-slate-50/75 p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
            >
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 min-w-0">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900">
                    Download Participant Names &amp; Phone Numbers
                  </p>
                  <p className="text-[11px] text-slate-500">
                    <span className="font-mono-tabular font-semibold text-slate-700">
                      {exportableParticipantContacts.length}
                    </span>{' '}
                    participant contact{exportableParticipantContacts.length === 1 ? '' : 's'} · exact country codes &amp; <code className="font-mono-tabular">+</code> preserved
                  </p>
                </div>
                <select
                  aria-label="Select form scope for contact export"
                  data-testid="contacts-export-scope-select"
                  value={contactExportFormId}
                  onChange={(e) => setContactExportFormId(e.target.value)}
                  className="min-h-[36px] max-w-full sm:max-w-[230px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800 truncate"
                >
                  <option value="ALL">All Forms &amp; Directory</option>
                  {forms.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-3 sm:flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="contacts-export-pdf-btn"
                  disabled={exportingContactsKind !== null || exportableParticipantContacts.length === 0}
                  onClick={() => void handleExportParticipantContacts('pdf')}
                  className="min-h-[36px] px-3 rounded-lg bg-white border border-slate-200 hover:border-red-300 hover:bg-red-50/60 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-45 transition-colors"
                >
                  <FileText className="w-3.5 h-3.5 text-red-600 shrink-0" />
                  <span>{exportingContactsKind === 'pdf' ? 'PDF…' : 'PDF'}</span>
                </button>
                <button
                  type="button"
                  data-testid="contacts-export-csv-btn"
                  disabled={exportingContactsKind !== null || exportableParticipantContacts.length === 0}
                  onClick={() => void handleExportParticipantContacts('csv')}
                  className="min-h-[36px] px-3 rounded-lg bg-white border border-slate-200 hover:border-slate-400 hover:bg-slate-100 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-45 transition-colors"
                >
                  <Table className="w-3.5 h-3.5 text-slate-700 shrink-0" />
                  <span>{exportingContactsKind === 'csv' ? 'CSV…' : 'CSV'}</span>
                </button>
                <button
                  type="button"
                  data-testid="contacts-export-xlsx-btn"
                  disabled={exportingContactsKind !== null || exportableParticipantContacts.length === 0}
                  onClick={() => void handleExportParticipantContacts('xlsx')}
                  className="min-h-[36px] px-3 rounded-lg bg-white border border-slate-200 hover:border-emerald-300 hover:bg-emerald-50/60 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-45 transition-colors"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span>{exportingContactsKind === 'xlsx' ? 'XLSX…' : 'XLSX'}</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={contactSearch}
                  onChange={(e) => setContactSearch(e.target.value)}
                  placeholder={
                    isSocietyPortal
                      ? 'Search president, cabinet, advisors, members, volunteers…'
                      : 'Search faculty, CRs, committees…'
                  }
                  aria-label={
                    isSocietyPortal ? 'Search society cabinet and members' : 'Search department contacts'
                  }
                  className="w-full min-h-[40px] pl-9 pr-3 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>
              <div className="flex items-center gap-1 overflow-x-auto p-1 rounded-xl bg-slate-100">
                {(isSocietyPortal
                  ? (['All', 'Executive Cabinet', 'Faculty Advisor', 'Member', 'Volunteer'] as const)
                  : (['All', 'Faculty', 'Class Rep (CR)', 'Student Committee', 'Admin Staff'] as const)
                ).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setContactCategory(cat)}
                    className={`min-h-[34px] px-2.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                      contactCategory === cat
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2 text-xs bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 overflow-hidden">
              <span className="font-semibold text-slate-700 shrink-0">Quick Share Form:</span>
              <select
                aria-label="Form to attach to WhatsApp or email dispatch"
                value={dispatchFormId}
                onChange={(e) => setDispatchFormId(e.target.value)}
                className="w-full sm:flex-1 min-w-0 min-h-[36px] sm:min-h-0 bg-white sm:bg-transparent border border-slate-200 sm:border-0 rounded-lg sm:rounded-none px-2.5 sm:px-0 font-medium text-slate-900 focus:outline-none truncate"
              >
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="divide-y divide-slate-100">
              {filteredContacts.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">No contacts match your search.</p>
              ) : (
                filteredContacts.map((c) => {
                  const directWaHref = buildWhatsAppChatUrl(c.whatsapp);
                  const waHref =
                    buildWhatsAppChatUrl(c.whatsapp, quickDispatchText) ||
                    `https://wa.me/?text=${encodeURIComponent(quickDispatchText)}`;
                  const directMailHref = buildParticipantMailtoUrl(c.email);
                  const mailHref =
                    buildParticipantMailtoUrl(
                      c.email,
                      selectedDispatchForm?.title || settings.departmentName,
                      quickDispatchText
                    ) || `mailto:${encodeURIComponent(c.email)}`;
                  return (
                    <div
                      key={c.id}
                      className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900">{c.name}</p>
                        <p className="text-xs text-slate-500">
                          {c.role} · {c.category}
                          {c.semester ? ` · ${c.semester} ${c.section || ''}` : ''}
                        </p>
                        <div className="text-[11px] font-mono-tabular text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          {directWaHref ? (
                            <a
                              href={directWaHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={`Open WhatsApp chat with ${c.whatsapp}`}
                              className="inline-flex items-center gap-1 text-emerald-700 hover:text-emerald-800 hover:underline font-medium"
                            >
                              <MessageSquare className="w-3 h-3 shrink-0" />
                              {c.whatsapp}
                            </a>
                          ) : (
                            <span>{c.whatsapp || 'No phone'}</span>
                          )}
                          <span>·</span>
                          {directMailHref ? (
                            <a
                              href={directMailHref}
                              title={`Send email to ${c.email}`}
                              className="inline-flex items-center gap-1 text-[var(--brand-primary)] hover:underline font-medium"
                            >
                              <Mail className="w-3 h-3 shrink-0" />
                              {c.email}
                            </a>
                          ) : (
                            <span>{c.email || 'No email'}</span>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:flex items-center gap-2 sm:gap-1.5 w-full sm:w-auto shrink-0">
                        <a
                          href={directWaHref || waHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={directWaHref ? `Open WhatsApp chat with ${c.name}` : 'Share form on WhatsApp'}
                          className={`min-h-[40px] sm:min-h-[38px] px-3 rounded-xl sm:rounded-lg bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] border border-[var(--brand-border)] hover:opacity-90 text-xs font-semibold inline-flex items-center justify-center gap-1.5 ${
                            !c.email ? 'col-span-2 sm:col-span-1' : ''
                          }`}
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          WhatsApp
                        </a>
                        {c.email && (
                          <a
                            href={directMailHref || mailHref}
                            title={`Send email to ${c.email}`}
                            className="min-h-[40px] sm:min-h-[38px] px-3 rounded-xl sm:rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            Email
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingContact(c);
                            setContactDraft({
                              name: c.name,
                              role: c.role,
                              category: c.category,
                              semester: c.semester || '',
                              section: c.section || '',
                              whatsapp: c.whatsapp,
                              email: c.email,
                              chatHandle: c.chatHandle || '',
                            });
                            setContactFormOpen(true);
                          }}
                          className="min-h-[40px] sm:min-h-[38px] px-3 rounded-xl sm:rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteContact(c.id)}
                          aria-label={`Delete contact ${c.name}`}
                          className="min-h-[40px] sm:min-h-[38px] sm:min-w-[38px] px-3 sm:px-0 inline-flex items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-200/80 sm:border-transparent bg-red-50/70 sm:bg-transparent text-xs font-semibold text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span className="sm:hidden">Delete</span>
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* Quick Live Form Share Card */}
          <section className="lg:col-span-4 rounded-2xl bg-white border border-slate-200 p-5 space-y-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">Quick Form Broadcast</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Share the selected live online form link to student groups so responses appear directly in your dashboard.
              </p>
            </div>

            {selectedDispatchForm ? (
              <div className="space-y-3">
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1.5">
                  <p className="text-xs font-bold text-slate-900">{selectedDispatchForm.title}</p>
                  <p className="text-[11px] font-mono-tabular text-slate-600 break-all">
                    {selectedShareUrl}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleCopyBroadcastLink}
                  className="w-full min-h-[44px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-xs"
                >
                  {copiedLink ? <Check className="w-4 h-4" /> : <Link2 className="w-4 h-4" />}
                  {copiedLink ? 'Short Link Copied' : 'Copy Short Form Link'}
                </button>

                <button
                  type="button"
                  onClick={handleCopyAnnouncement}
                  className="w-full min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-2"
                >
                  <Copy className="w-4 h-4" />
                  Copy Announcement Text
                </button>

                <a
                  href={`https://wa.me/?text=${encodeURIComponent(quickDispatchText)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full min-h-[44px] px-4 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:opacity-90 text-xs font-semibold inline-flex items-center justify-center gap-2"
                >
                  <Share2 className="w-4 h-4" />
                  Share on WhatsApp
                </a>
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                Create a form in the Forms tab to generate a shareable live link.
              </p>
            )}
          </section>
        </div>
      )}

      {/* === MODULE 3: DEPARTMENTAL QUICK NOTES === */}
      {activeSubTab === 'notes' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Create Note Composer Card (Zero-overflow stacked layout) */}
          <form
            onSubmit={handleAddNoteSubmit}
            className="lg:col-span-5 xl:col-span-4 rounded-2xl bg-white border border-slate-200 p-5 space-y-4 overflow-hidden min-w-0"
          >
            <div>
              <h2 className="text-base font-bold text-slate-900">New Admin Note</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Capture meeting minutes, deadlines, and departmental checklists
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="quick-note-title" className="block text-xs font-semibold text-slate-700">
                Title
              </label>
              <input
                id="quick-note-title"
                type="text"
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                placeholder="e.g., Lab Audit Deadlines"
                className="w-full min-w-0 min-h-[42px] rounded-xl border border-slate-200 bg-slate-50/50 focus:bg-white px-3.5 text-sm font-medium text-slate-900 focus:outline-none focus:border-[var(--brand-primary)] transition-colors"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="quick-note-content" className="block text-xs font-semibold text-slate-700">
                Note Details
              </label>
              <textarea
                id="quick-note-content"
                rows={3}
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder="Meeting minutes, reminders, or departmental action items…"
                className="w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50/50 focus:bg-white p-3 text-xs text-slate-800 leading-relaxed focus:outline-none focus:border-[var(--brand-primary)] transition-colors"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="quick-note-checklist" className="block text-xs font-semibold text-slate-700">
                Checklist Items <span className="font-normal text-slate-400">(one per line, optional)</span>
              </label>
              <textarea
                id="quick-note-checklist"
                rows={2}
                value={noteCheckDraft}
                onChange={(e) => setNoteCheckDraft(e.target.value)}
                placeholder={'Verify speaker badges\nConfirm auditorium projector'}
                className="w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50/50 focus:bg-white p-3 text-xs text-slate-800 leading-relaxed focus:outline-none focus:border-[var(--brand-primary)] transition-colors"
              />
            </div>

            {/* Stacked Color Picker & Due Date — prevents horizontal date input overflow on all viewports */}
            <div className="space-y-3 pt-1 border-t border-slate-100">
              <div className="space-y-1.5">
                <span className="block text-xs font-semibold text-slate-700">Card Color</span>
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { id: 'white', label: 'White' },
                      { id: 'sage', label: 'Sage' },
                      { id: 'amber', label: 'Amber' },
                      { id: 'sky', label: 'Sky' },
                      { id: 'rose', label: 'Rose' },
                    ] as const
                  ).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      aria-label={`Set note color ${c.label}`}
                      title={c.label}
                      onClick={() => setNoteColor(c.id)}
                      className={`w-8 h-8 rounded-full border-2 flex items-center justify-center shrink-0 transition-transform active:scale-95 ${
                        NOTE_BG_MAP[c.id]
                      } ${noteColor === c.id ? 'ring-2 ring-slate-900 ring-offset-1' : 'hover:scale-105'}`}
                    >
                      {noteColor === c.id && <Check className="w-3.5 h-3.5 text-slate-900" />}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="quick-note-due-date" className="block text-xs font-semibold text-slate-700">
                    Due Date <span className="font-normal text-slate-400">(optional)</span>
                  </label>
                  {noteDueDate && (
                    <button
                      type="button"
                      onClick={() => setNoteDueDate('')}
                      className="text-[11px] font-semibold text-slate-500 hover:text-slate-900"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <input
                  id="quick-note-due-date"
                  type="date"
                  value={noteDueDate}
                  onChange={(e) => setNoteDueDate(e.target.value)}
                  className="block w-full min-w-0 max-w-full min-h-[40px] rounded-xl border border-slate-200 bg-slate-50/50 focus:bg-white px-3 text-xs font-mono-tabular text-slate-800 focus:outline-none focus:border-[var(--brand-primary)] transition-colors"
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full min-h-[44px] rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-xs transition-colors"
            >
              <Plus className="w-4 h-4" />
              Add Note
            </button>

            <p className="text-[11px] text-slate-500 text-center">
              Notes sync automatically to your live cloud workspace.
            </p>
          </form>

          {/* Notes Board */}
          <div className="lg:col-span-7 xl:col-span-8 min-w-0 space-y-4">
            {/* Search & Filter Toolbar */}
            <div className="rounded-2xl bg-white border border-slate-200 p-3.5 flex flex-col sm:flex-row sm:items-center gap-2.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={noteSearch}
                  onChange={(e) => setNoteSearch(e.target.value)}
                  placeholder="Search notes or checklist tasks…"
                  aria-label="Search departmental notes"
                  className="w-full min-w-0 min-h-[38px] pl-9 pr-3 rounded-xl border border-slate-200 bg-slate-50/60 focus:bg-white text-xs text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                />
              </div>
              <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                <div className="grid grid-cols-3 sm:inline-flex flex-1 sm:flex-none items-center gap-1 p-1 rounded-xl bg-slate-100">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'pinned', label: 'Pinned' },
                      { id: 'checklist', label: 'Checklists' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setNoteFilter(tab.id)}
                      className={`min-h-[38px] sm:min-h-[34px] px-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                        noteFilter === tab.id
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <span className="text-xs font-mono-tabular text-slate-500 whitespace-nowrap">
                  {filteredNotes.length} {filteredNotes.length === 1 ? 'note' : 'notes'}
                </span>
              </div>
            </div>

            {filteredNotes.length === 0 ? (
              <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center space-y-1.5">
                <p className="text-sm font-semibold text-slate-800">
                  {notes.length === 0 ? 'No departmental notes yet' : 'No notes match your filter'}
                </p>
                <p className="text-xs text-slate-500">
                  {notes.length === 0
                    ? 'Add meeting minutes, due dates, or checklists using the form on the left.'
                    : 'Clear your search query or switch filters to see all saved notes.'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredNotes.map((note) => {
                  const totalTasks = note.checklist.length;
                  const doneTasks = note.checklist.filter((c) => c.done).length;
                  const progressPct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
                  const isOverdue = Boolean(note.dueDate && note.dueDate < todayIso && doneTasks < totalTasks || (note.dueDate && note.dueDate < todayIso && totalTasks === 0));

                  return (
                    <article
                      key={note.id}
                      className={`rounded-2xl border p-4 flex flex-col justify-between gap-3 overflow-hidden min-w-0 transition-shadow hover:shadow-sm ${NOTE_BG_MAP[note.color]}`}
                    >
                      <div className="space-y-3 min-w-0">
                        <div className="flex items-start justify-between gap-2 min-w-0">
                          <div className="min-w-0 flex-1">
                            {note.pinned && (
                              <p className="text-[11px] font-semibold text-slate-600 mb-0.5">
                                Pinned
                              </p>
                            )}
                            <h3 className="text-sm font-bold text-slate-900 leading-snug break-words">
                              {note.title}
                            </h3>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => onUpdateNote({ ...note, pinned: !note.pinned })}
                              aria-label={note.pinned ? `Unpin ${note.title}` : `Pin ${note.title}`}
                              title={note.pinned ? 'Unpin note' : 'Pin to top'}
                              className={`min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg transition-colors ${
                                note.pinned
                                  ? 'bg-slate-900 text-white'
                                  : 'text-slate-500 hover:bg-white/80 hover:text-slate-900'
                              }`}
                            >
                              <PinIcon className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteNote(note.id)}
                              aria-label={`Delete note ${note.title}`}
                              title="Delete note"
                              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-red-600 hover:bg-white/80 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        {note.content && (
                          <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line break-words">
                            {note.content}
                          </p>
                        )}

                        {totalTasks > 0 && (
                          <div className="space-y-2 pt-1">
                            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                              <span className="font-semibold text-slate-600">Checklist</span>
                              <span className="font-mono-tabular">
                                {doneTasks}/{totalTasks} done
                              </span>
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-slate-900/10 overflow-hidden">
                              <div
                                className="h-full rounded-full bg-[var(--brand-primary)] transition-all duration-200"
                                style={{ width: `${progressPct}%` }}
                              />
                            </div>
                            <ul className="space-y-1.5 pt-0.5">
                              {note.checklist.map((item) => (
                                <li key={item.id}>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onUpdateNote({
                                        ...note,
                                        checklist: note.checklist.map((c) =>
                                          c.id === item.id ? { ...c, done: !c.done } : c
                                        ),
                                      })
                                    }
                                    className="flex items-start gap-2 text-left text-xs text-slate-800 w-full min-w-0 hover:text-slate-950"
                                  >
                                    {item.done ? (
                                      <CheckSquare className="w-4 h-4 text-[var(--brand-primary)] shrink-0 mt-0.5" />
                                    ) : (
                                      <Square className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                                    )}
                                    <span
                                      className={`break-words min-w-0 ${
                                        item.done ? 'line-through text-slate-400' : ''
                                      }`}
                                    >
                                      {item.text}
                                    </span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>

                      <div className="pt-2.5 border-t border-slate-900/10 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] font-mono-tabular text-slate-500">
                        {note.dueDate ? (
                          <span
                            className={
                              isOverdue ? 'text-red-700 font-semibold' : 'text-slate-700 font-medium'
                            }
                          >
                            {isOverdue ? `Overdue · ${note.dueDate}` : `Due ${note.dueDate}`}
                          </span>
                        ) : (
                          <span>No due date</span>
                        )}
                        <span>Updated {new Date(note.updatedAt).toLocaleDateString()}</span>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Contact Add/Edit Modal */}
      {contactFormOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/45 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="contact-modal-title"
        >
          <form
            onSubmit={handleSaveContact}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 id="contact-modal-title" className="text-base font-bold text-slate-900">
                {editingContact
                  ? isSocietyPortal
                    ? 'Edit Society Member'
                    : 'Edit Contact'
                  : isSocietyPortal
                    ? 'Add Society Member / Cabinet'
                    : 'Add Department Contact'}
              </h3>
              <button
                type="button"
                onClick={() => setContactFormOpen(false)}
                aria-label="Close contact dialog"
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isSocietyPortal && (
              <div>
                <p className="text-[11px] font-semibold text-slate-600 mb-1.5">
                  Quick Society Role Presets
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { label: 'President', category: 'Executive Cabinet' },
                      { label: 'Vice President', category: 'Executive Cabinet' },
                      { label: 'General Secretary', category: 'Executive Cabinet' },
                      { label: 'Treasurer', category: 'Executive Cabinet' },
                      { label: 'Event Lead', category: 'Executive Cabinet' },
                      { label: 'Faculty Advisor', category: 'Faculty Advisor' },
                      { label: 'Active Member', category: 'Member' },
                      { label: 'Volunteer', category: 'Volunteer' },
                    ] as Array<{ label: string; category: ContactCategory }>
                  ).map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() =>
                        setContactDraft((d) => ({
                          ...d,
                          role: preset.label,
                          category: preset.category,
                        }))
                      }
                      className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                        contactDraft.role === preset.label
                          ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)]'
                          : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-3">
              <input
                type="text"
                required
                data-testid="contact-modal-name-input"
                value={contactDraft.name}
                onChange={(e) => setContactDraft((d) => ({ ...d, name: e.target.value }))}
                placeholder="Full Name"
                className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm"
              />
              <input
                type="text"
                required
                data-testid="contact-modal-role-input"
                value={contactDraft.role}
                onChange={(e) => setContactDraft((d) => ({ ...d, role: e.target.value }))}
                placeholder={
                  isSocietyPortal
                    ? 'Role (e.g., President, General Secretary, Volunteer)'
                    : 'Role (e.g., Class Rep BSCS 6A)'
                }
                className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm"
              />
              <select
                aria-label={isSocietyPortal ? 'Society Member Category' : 'Contact Category'}
                data-testid="contact-modal-category-select"
                value={contactDraft.category}
                onChange={(e) =>
                  setContactDraft((d) => ({ ...d, category: e.target.value as ContactCategory }))
                }
                className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-sm"
              >
                {isSocietyPortal ? (
                  <>
                    <option value="Executive Cabinet">Executive Cabinet</option>
                    <option value="Faculty Advisor">Faculty Advisor</option>
                    <option value="Member">Member</option>
                    <option value="Volunteer">Volunteer</option>
                    {['Faculty', 'Class Rep (CR)', 'Student Committee', 'Admin Staff'].includes(
                      contactDraft.category
                    ) && (
                      <option value={contactDraft.category}>{contactDraft.category}</option>
                    )}
                  </>
                ) : (
                  <>
                    <option value="Faculty">Faculty</option>
                    <option value="Class Rep (CR)">Class Rep (CR)</option>
                    <option value="Student Committee">Student Committee</option>
                    <option value="Admin Staff">Admin Staff</option>
                  </>
                )}
              </select>
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  type="text"
                  data-testid="contact-modal-whatsapp-input"
                  value={contactDraft.whatsapp}
                  onChange={(e) => setContactDraft((d) => ({ ...d, whatsapp: e.target.value }))}
                  placeholder="WhatsApp (+92...)"
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm"
                />
                <input
                  type="email"
                  data-testid="contact-modal-email-input"
                  value={contactDraft.email}
                  onChange={(e) => setContactDraft((d) => ({ ...d, email: e.target.value }))}
                  placeholder="Email address"
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:flex sm:justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setContactFormOpen(false)}
                className="min-h-[44px] sm:min-h-[42px] px-4 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="contact-modal-save-btn"
                className="min-h-[44px] sm:min-h-[42px] px-5 rounded-xl bg-[var(--dept-accent)] hover:opacity-95 text-white text-xs font-semibold shadow-xs"
              >
                {isSocietyPortal ? 'Save Member' : 'Save Contact'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
