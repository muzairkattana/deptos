import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Calendar,
  Check,
  Clock,
  Copy,
  CornerDownLeft,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  History,
  Mail,
  MapPin,
  Phone,
  Pin,
  Plus,
  QrCode,
  Search,
  Settings,
  SlidersHorizontal,
  StickyNote,
  Trash2,
  UserCheck,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type {
  DepartmentPortalAccount,
  DeptContact,
  DeptForm,
  DeptNote,
  FormRecord,
  TabId,
} from '../types';
import {
  buildHighlightSegments,
  pushRecentSearch,
  runWorkspaceSearch,
  type SearchResultItem,
  type SearchScope,
  type WorkspaceFeatureItem,
} from '../utils/workspaceSearch';

export interface InlineHeaderSearchProps {
  open: boolean;
  onOpenChange: (nextOpen: boolean) => void;
  query: string;
  onQueryChange: (q: string) => void;
  shortcutLabel: string;
  workspaceId: string;
  portalLabel: string;
  features?: WorkspaceFeatureItem[];
  forms: DeptForm[];
  records: FormRecord[];
  contacts: DeptContact[];
  notes: DeptNote[];
  departments?: DepartmentPortalAccount[];
  isUniversityAdmin?: boolean;
  onSelectFeature?: (feature: WorkspaceFeatureItem) => void;
  onSelectForm: (formId: string, targetTab?: 'forms' | 'records') => void;
  onSelectRecord: (record: FormRecord) => void;
  onSelectContact: (contact: DeptContact) => void;
  onSelectNote: (note: DeptNote) => void;
  onSelectDepartment?: (department: DepartmentPortalAccount) => void;
  onNavigateTab: (tab: TabId) => void;
  onOpenQrScanner: () => void;
  onOpenFileImporter?: () => void;
  onToast?: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

interface QuickActionEntry {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  icon: 'form' | 'qr' | 'attendance' | 'import' | 'contacts' | 'settings' | 'university';
  run: () => void;
}

type IdleNavItem =
  | { kind: 'action'; id: string; action: QuickActionEntry }
  | { kind: 'suggested-form'; id: string; form: DeptForm; responseCount: number };

const RECENT_STORAGE_PREFIX = 'deptos_recent_searches_v1_';

function loadRecentSearches(workspaceId: string): string[] {
  try {
    const raw = window.localStorage.getItem(`${RECENT_STORAGE_PREFIX}${workspaceId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, 6)
      : [];
  } catch {
    return [];
  }
}

function saveRecentSearches(workspaceId: string, items: string[]): void {
  try {
    window.localStorage.setItem(`${RECENT_STORAGE_PREFIX}${workspaceId}`, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

function HighlightedText({ text, tokens }: { text: string; tokens: string[] }) {
  const segments = useMemo(() => buildHighlightSegments(text, tokens), [text, tokens]);
  return (
    <>
      {segments.map((seg, idx) =>
        seg.matched ? (
          <mark
            key={`${idx}-${seg.text}`}
            className="bg-[var(--brand-primary)]/12 text-[var(--brand-primary)] font-bold rounded-[2px]"
          >
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={`${idx}-${seg.text}`}>{seg.text}</React.Fragment>
        )
      )}
    </>
  );
}

function ActionIcon({ kind, className }: { kind: QuickActionEntry['icon']; className?: string }) {
  switch (kind) {
    case 'form':
      return <Plus className={className} />;
    case 'qr':
      return <QrCode className={className} />;
    case 'attendance':
      return <UserCheck className={className} />;
    case 'import':
      return <FileSpreadsheet className={className} />;
    case 'contacts':
      return <Users className={className} />;
    case 'university':
      return <Building2 className={className} />;
    case 'settings':
    default:
      return <Settings className={className} />;
  }
}

function ResultTypeIcon({
  kind,
  active,
}: {
  kind: SearchResultItem['kind'];
  active: boolean;
}) {
  const baseClass = `w-8 h-8 sm:w-9 sm:h-9 rounded-xl flex items-center justify-center shrink-0 border transition-colors ${
    active
      ? 'bg-[var(--brand-primary)] border-[var(--brand-primary)] text-white shadow-2xs'
      : 'bg-slate-50 border-slate-200/80 text-slate-600'
  }`;

  return (
    <span className={baseClass} aria-hidden="true">
      {kind === 'feature' && <Zap className="w-4 h-4" />}
      {kind === 'form' && <FileText className="w-4 h-4" />}
      {kind === 'record' && <UserCheck className="w-4 h-4" />}
      {kind === 'contact' && <Users className="w-4 h-4" />}
      {kind === 'note' && <StickyNote className="w-4 h-4" />}
      {kind === 'department' && <Building2 className="w-4 h-4" />}
    </span>
  );
}

/**
 * Inline Header Search Bar + Anchored Results Dropdown.
 * - Medium & Large screens (>= 640px): Live editable search input directly inside the top header;
 *   clicking/focusing opens a sleek anchored dropdown panel right beneath the bar (no separate modal).
 * - Small screens (< 640px): Tapping the header search icon smoothly expands the search input inline
 *   across the top header bar and drops results directly beneath the header.
 */
export const InlineHeaderSearch: React.FC<InlineHeaderSearchProps> = ({
  open,
  onOpenChange,
  query,
  onQueryChange,
  shortcutLabel,
  workspaceId,
  portalLabel,
  features = [],
  forms,
  records,
  contacts,
  notes,
  departments = [],
  isUniversityAdmin = false,
  onSelectFeature,
  onSelectForm,
  onSelectRecord,
  onSelectContact,
  onSelectNote,
  onSelectDepartment,
  onNavigateTab,
  onOpenQrScanner,
  onOpenFileImporter,
  onToast,
}) => {
  const [scope, setScope] = useState<SearchScope>('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const desktopInputRef = useRef<HTMLInputElement | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);

  const focusVisibleInput = useCallback(() => {
    const isSmall = window.matchMedia('(max-width: 639px)').matches;
    if (isSmall) {
      mobileInputRef.current?.focus();
    } else {
      desktopInputRef.current?.focus();
    }
  }, []);

  const closeSearch = useCallback(
    (clearQuery = false) => {
      onOpenChange(false);
      if (clearQuery) onQueryChange('');
      desktopInputRef.current?.blur();
      mobileInputRef.current?.blur();
    },
    [onOpenChange, onQueryChange]
  );

  // Sync recent searches & focus inline input whenever opened via shortcut or button
  useEffect(() => {
    if (!open) return;
    setRecentSearches(loadRecentSearches(workspaceId));
    setActiveIndex(0);
    const raf = window.requestAnimationFrame(() => {
      focusVisibleInput();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, workspaceId, focusVisibleInput]);

  // Close dropdown cleanly when clicking/tapping outside the search container
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (rootRef.current && rootRef.current.contains(target)) return;
      // Don't double-toggle if clicking the mobile header search icon button
      const triggerEl = (target as HTMLElement).closest?.('[data-testid="header-search-icon-btn"]');
      if (triggerEl) return;
      onOpenChange(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
    };
  }, [open, onOpenChange]);

  // Reset scope if department scope is active outside University Admin
  useEffect(() => {
    if (!isUniversityAdmin && scope === 'departments') {
      setScope('all');
    }
  }, [isUniversityAdmin, scope]);

  const recordCountByForm = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of records) {
      map.set(r.formId, (map.get(r.formId) || 0) + 1);
    }
    return map;
  }, [records]);

  const searchResult = useMemo(
    () =>
      runWorkspaceSearch({
        query,
        scope,
        features,
        forms,
        records,
        contacts,
        notes,
        departments,
        includeDepartments: isUniversityAdmin && departments.length > 0,
      }),
    [query, scope, features, forms, records, contacts, notes, departments, isUniversityAdmin]
  );

  const hasQuery = searchResult.tokens.length > 0;

  // Allow browsing items inside any chosen category tab even before typing
  const browseScopeItems = useMemo<SearchResultItem[]>(() => {
    if (hasQuery || scope === 'all') return [];
    if (scope === 'features') {
      return features.map((feature) => ({
        kind: 'feature',
        id: feature.id,
        title: feature.title,
        subtitle: feature.subtitle,
        meta: feature.locationLabel || feature.category,
        score: 1,
        feature,
      }));
    }
    if (scope === 'departments' && isUniversityAdmin) {
      return departments.map((dept) => ({
        kind: 'department',
        id: dept.id,
        title: dept.departmentName,
        subtitle: [dept.shortCode, dept.coordinatorName || dept.hodName || dept.email]
          .filter(Boolean)
          .join(' · '),
        meta: dept.active ? 'Active Portal' : 'Paused',
        score: 1,
        department: dept,
      }));
    }
    if (scope === 'forms') {
      return forms.slice(0, 20).map((form) => {
        const count = recordCountByForm.get(form.id) || 0;
        return {
          kind: 'form',
          id: form.id,
          title: form.title,
          subtitle: [form.category, form.venue].filter(Boolean).join(' · ') || 'Department form',
          meta: `${form.status} · ${count} ${count === 1 ? 'record' : 'records'}`,
          score: 1,
          form,
          responseCount: count,
        };
      });
    }
    if (scope === 'records') {
      const formTitles = new Map(forms.map((f) => [f.id, f.title]));
      return records.slice(0, 20).map((record) => {
        const name =
          record.data.fullName?.trim() ||
          record.data.name?.trim() ||
          Object.values(record.data || {})
            .find((v) => typeof v === 'string' && v.trim())
            ?.trim() ||
          `Participant ${record.id.slice(0, 6)}`;
        const regNo = record.data.regNo?.trim() || record.verificationCode || '';
        const formTitle = formTitles.get(record.formId) || 'Form Record';
        return {
          kind: 'record',
          id: record.id,
          title: name,
          subtitle: [regNo, formTitle].filter(Boolean).join(' · '),
          meta: record.status,
          score: 1,
          record,
          formTitle,
          regNo,
          email: record.data.email?.trim() || record.lastEmailRecipient || '',
          phone: record.data.phone?.trim() || record.data.whatsapp?.trim() || '',
        };
      });
    }
    if (scope === 'contacts') {
      return contacts.slice(0, 20).map((contact) => ({
        kind: 'contact',
        id: contact.id,
        title: contact.name,
        subtitle: [contact.role, contact.category].filter(Boolean).join(' · '),
        meta: contact.email || contact.whatsapp || contact.category,
        score: 1,
        contact,
      }));
    }
    if (scope === 'notes') {
      return notes.slice(0, 20).map((note) => {
        const snippet = note.content.replace(/\s+/g, ' ').trim();
        return {
          kind: 'note',
          id: note.id,
          title: note.title || 'Untitled Note',
          subtitle:
            snippet.length > 76
              ? `${snippet.slice(0, 76).trimEnd()}…`
              : snippet || `${note.checklist.length} checklist items`,
          meta: note.pinned ? 'Pinned note' : note.dueDate ? `Due ${note.dueDate}` : 'Note',
          score: 1,
          note,
        };
      });
    }
    return [];
  }, [
    contacts,
    departments,
    features,
    forms,
    hasQuery,
    isUniversityAdmin,
    notes,
    recordCountByForm,
    records,
    scope,
  ]);

  const isBrowsingCategory = !hasQuery && scope !== 'all';

  const quickActions = useMemo<QuickActionEntry[]>(() => {
    const actions: QuickActionEntry[] = [
      {
        id: 'qa-forms',
        title: 'Forms & Builder',
        subtitle: 'Create or edit department forms',
        description:
          'Jump straight to the Form Builder to create a new registration form, manage deadlines, or configure certificates.',
        icon: 'form',
        run: () => {
          onNavigateTab('forms');
          closeSearch(true);
        },
      },
      {
        id: 'qa-qr',
        title: 'Scan QR Pass',
        subtitle: 'Verify participant entry pass',
        description:
          'Launch the instant QR Verification Scanner to validate participant passes and check attendance status.',
        icon: 'qr',
        run: () => {
          onOpenQrScanner();
          closeSearch(true);
        },
      },
      {
        id: 'qa-attendance',
        title: 'Attendance Sessions',
        subtitle: 'Track live participant check-ins',
        description:
          'Open Attendance tracking to start a check-in session, review present rosters, or export attendance sheets.',
        icon: 'attendance',
        run: () => {
          onNavigateTab('attendance');
          closeSearch(true);
        },
      },
    ];

    if (onOpenFileImporter) {
      actions.push({
        id: 'qa-import',
        title: 'Import Spreadsheet',
        subtitle: 'CSV or Excel bulk participant import',
        description:
          'Upload a CSV or Excel sheet to create a new table or append participant rows to an existing form.',
        icon: 'import',
        run: () => {
          closeSearch(true);
          onOpenFileImporter();
        },
      });
    }

    if (isUniversityAdmin) {
      actions.push({
        id: 'qa-university',
        title: 'University Portal',
        subtitle: 'Manage departments & credentials',
        description:
          'Open University Super Administration to create department portals, update credentials, or manage branding.',
        icon: 'university',
        run: () => {
          onNavigateTab('university');
          closeSearch(true);
        },
      });
    } else {
      actions.push({
        id: 'qa-settings',
        title: 'Portal Settings',
        subtitle: 'Branding, staff roles & backups',
        description:
          'Configure department identity, logos, staff access accounts, and local or cloud workspace sync.',
        icon: 'settings',
        run: () => {
          onNavigateTab('settings');
          closeSearch(true);
        },
      });
    }

    return actions;
  }, [closeSearch, isUniversityAdmin, onNavigateTab, onOpenFileImporter, onOpenQrScanner]);

  const suggestedForms = useMemo(() => {
    const activeFirst = [...forms].sort((a, b) => {
      if (a.status === 'Active' && b.status !== 'Active') return -1;
      if (a.status !== 'Active' && b.status === 'Active') return 1;
      return (recordCountByForm.get(b.id) || 0) - (recordCountByForm.get(a.id) || 0);
    });
    return activeFirst.slice(0, 4);
  }, [forms, recordCountByForm]);

  const idleItems = useMemo<IdleNavItem[]>(() => {
    const list: IdleNavItem[] = quickActions.map((action) => ({
      kind: 'action',
      id: action.id,
      action,
    }));
    for (const form of suggestedForms) {
      list.push({
        kind: 'suggested-form',
        id: `suggested-${form.id}`,
        form,
        responseCount: recordCountByForm.get(form.id) || 0,
      });
    }
    return list;
  }, [quickActions, suggestedForms, recordCountByForm]);

  const activeListLength = hasQuery
    ? searchResult.flat.length
    : isBrowsingCategory
      ? browseScopeItems.length
      : idleItems.length;

  useEffect(() => {
    setActiveIndex(0);
  }, [query, scope]);

  useEffect(() => {
    if (activeIndex >= activeListLength && activeListLength > 0) {
      setActiveIndex(activeListLength - 1);
    }
  }, [activeIndex, activeListLength]);

  useEffect(() => {
    if (!open) return;
    const container = listContainerRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>('[data-search-active="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open, hasQuery, isBrowsingCategory]);

  const rememberQuery = useCallback(
    (q: string) => {
      const updated = pushRecentSearch(recentSearches, q);
      setRecentSearches(updated);
      saveRecentSearches(workspaceId, updated);
    },
    [recentSearches, workspaceId]
  );

  const handleOpenResult = useCallback(
    (item: SearchResultItem, formTargetTab: 'forms' | 'records' = 'forms') => {
      if (query.trim().length >= 2) {
        rememberQuery(query);
      }
      if (item.kind === 'feature') {
        onSelectFeature?.(item.feature);
      } else if (item.kind === 'form') {
        onSelectForm(item.form.id, formTargetTab);
      } else if (item.kind === 'record') {
        onSelectRecord(item.record);
      } else if (item.kind === 'contact') {
        onSelectContact(item.contact);
      } else if (item.kind === 'note') {
        onSelectNote(item.note);
      } else if (item.kind === 'department') {
        onSelectDepartment?.(item.department);
      }
      closeSearch(true);
    },
    [
      closeSearch,
      onSelectContact,
      onSelectDepartment,
      onSelectFeature,
      onSelectForm,
      onSelectNote,
      onSelectRecord,
      query,
      rememberQuery,
    ]
  );

  const handleOpenIdleItem = useCallback(
    (item: IdleNavItem) => {
      if (item.kind === 'action') {
        item.action.run();
      } else {
        onSelectForm(item.form.id, 'forms');
        closeSearch(true);
      }
    },
    [closeSearch, onSelectForm]
  );

  const handleCopyText = useCallback(
    async (value: string, key: string, label: string) => {
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        setCopiedKey(key);
        onToast?.(`${label} copied to clipboard.`, 'success');
        window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
      } catch {
        onToast?.('Unable to copy to clipboard.', 'warning');
      }
    },
    [onToast]
  );

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open && e.key !== 'Escape' && e.key !== 'Tab') {
      onOpenChange(true);
    }
    if (e.key === 'ArrowDown') {
      if (activeListLength === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % activeListLength);
      return;
    }
    if (e.key === 'ArrowUp') {
      if (activeListLength === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + activeListLength) % activeListLength);
      return;
    }
    if (e.key === 'Enter') {
      if (hasQuery) {
        const selected = searchResult.flat[activeIndex];
        if (selected) {
          e.preventDefault();
          handleOpenResult(selected);
        }
      } else if (isBrowsingCategory) {
        const selectedBrowse = browseScopeItems[activeIndex];
        if (selectedBrowse) {
          e.preventDefault();
          handleOpenResult(selectedBrowse);
        }
      } else {
        const selectedIdle = idleItems[activeIndex];
        if (selectedIdle) {
          e.preventDefault();
          handleOpenIdleItem(selectedIdle);
        }
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSearch(false);
    }
  };

  const scopeTabs = useMemo(() => {
    const deptCount = isUniversityAdmin ? departments.length : 0;
    const idleTotal =
      features.length + forms.length + records.length + contacts.length + notes.length + deptCount;
    const base: Array<{ id: SearchScope; label: string; count: number }> = [
      { id: 'all', label: 'All', count: hasQuery ? searchResult.counts.all : idleTotal },
      { id: 'features', label: 'Features', count: hasQuery ? searchResult.counts.features : features.length },
      { id: 'forms', label: 'Forms', count: hasQuery ? searchResult.counts.forms : forms.length },
      { id: 'records', label: 'Records', count: hasQuery ? searchResult.counts.records : records.length },
      { id: 'contacts', label: 'Contacts', count: hasQuery ? searchResult.counts.contacts : contacts.length },
      { id: 'notes', label: 'Notes', count: hasQuery ? searchResult.counts.notes : notes.length },
    ];
    if (isUniversityAdmin && departments.length > 0) {
      base.splice(1, 0, {
        id: 'departments',
        label: 'Portals',
        count: hasQuery ? searchResult.counts.departments : departments.length,
      });
    }
    return base;
  }, [
    contacts.length,
    departments.length,
    features.length,
    forms.length,
    hasQuery,
    isUniversityAdmin,
    notes.length,
    records.length,
    searchResult.counts,
  ]);

  const activeResult: SearchResultItem | null = hasQuery
    ? searchResult.flat[activeIndex] || null
    : isBrowsingCategory
      ? browseScopeItems[activeIndex] || null
      : null;
  const activeIdle: IdleNavItem | null =
    !hasQuery && !isBrowsingCategory ? idleItems[activeIndex] || null : null;

  const activeFlatList = hasQuery ? searchResult.flat : browseScopeItems;
  const flatIndexByKey = new Map<string, number>();
  activeFlatList.forEach((item, idx) => {
    flatIndexByKey.set(`${item.kind}:${item.id}`, idx);
  });

  const renderGroup = (title: string, items: SearchResultItem[]) => {
    if (items.length === 0) return null;
    return (
      <section aria-label={title} className="space-y-1">
        <div className="flex items-center justify-between px-2.5 pt-1.5 pb-0.5">
          <h3 className="text-[11px] font-semibold tracking-wide text-slate-500">{title}</h3>
          <span className="font-mono-tabular text-[11px] text-slate-400">{items.length}</span>
        </div>
        <div className="space-y-0.5">
          {items.map((item) => {
            const idx = flatIndexByKey.get(`${item.kind}:${item.id}`) ?? -1;
            const isActive = idx === activeIndex;
            return (
              <button
                key={`${item.kind}:${item.id}`}
                type="button"
                data-search-active={isActive ? 'true' : 'false'}
                data-testid={`search-result-${item.kind}-${item.id}`}
                onMouseEnter={() => {
                  if (idx >= 0) setActiveIndex(idx);
                }}
                onClick={() => handleOpenResult(item)}
                className={`group w-full min-h-[50px] sm:min-h-[46px] px-2.5 py-2 rounded-xl flex items-center gap-3 text-left transition-colors duration-150 ${
                  isActive
                    ? 'bg-[var(--brand-soft-bg)] text-slate-950'
                    : 'bg-transparent text-slate-800 hover:bg-slate-50'
                }`}
              >
                <ResultTypeIcon kind={item.kind} active={isActive} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13.5px] font-semibold text-slate-900 truncate">
                      <HighlightedText text={item.title} tokens={searchResult.tokens} />
                    </span>
                    <span className="hidden sm:inline font-mono-tabular text-[11px] text-slate-500 shrink-0 whitespace-nowrap">
                      {item.meta}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[12px] text-slate-500 truncate mt-0.5">
                    <span className="truncate">
                      <HighlightedText text={item.subtitle} tokens={searchResult.tokens} />
                    </span>
                    <span className="sm:hidden text-slate-300" aria-hidden="true">
                      ·
                    </span>
                    <span className="sm:hidden font-mono-tabular text-[11px] text-slate-500 shrink-0">
                      {item.meta}
                    </span>
                  </div>
                </div>
                <span
                  aria-hidden="true"
                  className={`shrink-0 transition-opacity duration-150 ${
                    isActive
                      ? 'opacity-100 text-[var(--brand-primary)]'
                      : 'opacity-40 sm:opacity-0 group-hover:opacity-75 text-slate-400'
                  }`}
                >
                  <CornerDownLeft className="hidden sm:block w-3.5 h-3.5" />
                  <ArrowRight className="sm:hidden w-4 h-4" />
                </span>
              </button>
            );
          })}
        </div>
      </section>
    );
  };

  return (
    <div
      ref={rootRef}
      className="contents sm:block sm:flex-1 sm:max-w-[300px] md:max-w-[390px] lg:max-w-[460px]"
    >
      {/* MEDIUM & LARGE SCREENS: Real Live Editable Search Input Inside the Top Header */}
      <div className="hidden sm:block">
        <div
          data-testid="header-search-shell"
          className={`search-input-shell w-full h-10 px-3 sm:px-3.5 rounded-xl border transition-all duration-150 flex items-center gap-2.5 ${
            open
              ? 'bg-white border-[var(--brand-primary)] shadow-[0_0_0_3px_rgba(var(--brand-primary-rgb),0.12)]'
              : 'border-[var(--brand-border)] bg-white/90 hover:bg-white hover:border-[var(--brand-primary)]/50 shadow-[0_1px_2px_rgba(15,23,42,0.04)]'
          }`}
        >
          <Search
            className={`w-4 h-4 shrink-0 transition-colors ${
              open ? 'text-[var(--brand-primary)]' : 'text-[var(--brand-primary)]/80'
            }`}
            aria-hidden="true"
          />
          <input
            ref={desktopInputRef}
            data-testid="header-search-input"
            type="text"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            role="combobox"
            aria-expanded={open}
            aria-controls="inline-header-search-dropdown"
            aria-autocomplete="list"
            aria-label="Search records, forms, features, tools, and settings"
            value={query}
            onFocus={() => onOpenChange(true)}
            onClick={() => onOpenChange(true)}
            onChange={(e) => {
              onQueryChange(e.target.value);
              if (!open) onOpenChange(true);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder="Search records, forms, features, or settings…"
            className="search-command-input flex-1 min-w-0 bg-transparent text-[13.5px] font-medium text-slate-900 placeholder:text-slate-400 placeholder:font-normal"
          />
          {query.length > 0 ? (
            <button
              type="button"
              data-testid="header-search-clear-btn"
              onClick={() => {
                onQueryChange('');
                desktopInputRef.current?.focus();
              }}
              aria-label="Clear search query"
              className="w-6 h-6 rounded-md flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : open ? (
            <button
              type="button"
              data-testid="header-search-close-btn"
              onClick={() => closeSearch(false)}
              aria-label="Close search dropdown"
              className="w-6 h-6 rounded-md flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <kbd className="hidden lg:inline-flex items-center font-mono-tabular text-[11px] font-medium text-slate-400 px-1.5 py-0.5 rounded-md bg-slate-50 border border-slate-200/80 shrink-0 whitespace-nowrap pointer-events-none">
              {shortcutLabel}
            </kbd>
          )}
        </div>
      </div>

      {/* SMALL MOBILE SCREENS (< 640px): Inline Header Expansion (Replaces Header Row In-Place, No Separate Modal) */}
      {open && (
        <div
          data-testid="mobile-inline-search-bar"
          className="sm:hidden absolute inset-0 z-20 bg-white px-3 flex items-center gap-2 border-b border-slate-200/80"
        >
          <button
            type="button"
            data-testid="mobile-search-back-btn"
            onClick={() => closeSearch(false)}
            aria-label="Close search"
            className="min-h-[42px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 active:scale-95 transition-all shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="search-input-shell flex-1 min-w-0 h-10 px-3 rounded-xl bg-slate-50 border border-[var(--brand-primary)] shadow-[0_0_0_2.5px_rgba(var(--brand-primary-rgb),0.12)] flex items-center gap-2">
            <Search className="w-4 h-4 text-[var(--brand-primary)] shrink-0" aria-hidden="true" />
            <input
              ref={mobileInputRef}
              data-testid="mobile-header-search-input"
              type="text"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              role="combobox"
              aria-expanded={open}
              aria-controls="inline-header-search-dropdown"
              aria-label="Search records, forms, features, tools, and settings"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder="Search records, forms, features, settings…"
              className="search-command-input flex-1 min-w-0 bg-transparent text-[15px] font-medium text-slate-900 placeholder:text-slate-400 placeholder:font-normal"
            />
            {query.length > 0 && (
              <button
                type="button"
                data-testid="mobile-search-clear-btn"
                onClick={() => {
                  onQueryChange('');
                  mobileInputRef.current?.focus();
                }}
                aria-label="Clear search query"
                className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* ANCHORED INLINE DROPDOWN RESULTS PANEL (Drops Directly Beneath Header Search Bar) */}
      {open && (
        <div
          id="inline-header-search-dropdown"
          data-testid="inline-search-dropdown"
          role="region"
          aria-label="Workspace search results"
          className="absolute top-full left-0 right-0 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:mt-2 z-30 w-full sm:w-[min(calc(100vw-2rem),640px)] md:w-[min(calc(100vw-3rem),700px)] lg:w-[min(calc(100%-3rem),820px)] max-h-[calc(100dvh-64px)] sm:max-h-[min(74dvh,580px)] flex flex-col bg-white sm:rounded-2xl border-b sm:border border-slate-200/95 shadow-[0_22px_50px_-14px_rgba(15,23,42,0.28)] overflow-hidden animate-search-enter"
        >
          {/* Scope Filter Bar */}
          <div className="px-3 sm:px-4 py-2.5 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between gap-3 shrink-0">
            <div className="relative flex-1 min-w-0 sm:flex-initial">
              <div
                role="tablist"
                aria-label="Filter search category"
                className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 pr-6 sm:pr-0 -mx-0.5 px-0.5"
              >
                {scopeTabs.map((tab) => {
                  const selected = scope === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      data-testid={`search-scope-${tab.id}`}
                      onClick={() => {
                        setScope(tab.id);
                        focusVisibleInput();
                      }}
                      className={`min-h-[34px] sm:min-h-[30px] px-2.5 sm:px-3 rounded-lg text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                        selected
                          ? 'bg-[var(--brand-primary)] text-white shadow-2xs'
                          : 'bg-white border border-slate-200/80 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={`font-mono-tabular text-[11px] ${
                          selected ? 'text-white/80' : 'text-slate-400'
                        }`}
                      >
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div
                aria-hidden="true"
                className="sm:hidden pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-slate-50 via-slate-50/85 to-transparent"
              />
            </div>

            <div className="hidden lg:flex items-center gap-1.5 text-[11.5px] text-slate-400 min-w-0 shrink">
              <span className="truncate max-w-[200px]" title={portalLabel}>
                {portalLabel}
              </span>
            </div>
          </div>

          {/* Results Body: Single-column on Small & Medium; Two-pane Split Inspector on Large */}
          <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[minmax(0,1.25fr)_minmax(275px,0.85fr)] overflow-hidden">
            <div
              ref={listContainerRef}
              className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-2.5 sm:px-3.5 py-2 sm:py-2.5 space-y-2.5"
            >
              {isBrowsingCategory ? (
                browseScopeItems.length > 0 ? (
                  <div className="space-y-1.5 pb-1.5">
                    {renderGroup(
                      scope === 'departments'
                        ? 'Department Portals'
                        : scope === 'features'
                          ? 'Features, Tools & Settings'
                          : scope === 'forms'
                            ? 'All Forms'
                            : scope === 'records'
                              ? 'Recent Participant Records'
                              : scope === 'contacts'
                                ? 'Directory Contacts'
                                : 'Workspace Notes',
                      browseScopeItems
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center text-center px-6 py-10">
                    <div className="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200/80 flex items-center justify-center text-slate-400 mb-2.5">
                      <Search className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <p className="font-display text-[14px] font-bold text-slate-900">
                      No {scope} in this portal yet
                    </p>
                    <p className="text-[12px] text-slate-500 mt-1 max-w-xs">
                      Switch back to All to use quick actions or search across other sections.
                    </p>
                    <button
                      type="button"
                      onClick={() => setScope('all')}
                      className="mt-3 min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors"
                    >
                      Back to All
                    </button>
                  </div>
                )
              ) : !hasQuery ? (
                <>
                  {recentSearches.length > 0 && (
                    <section aria-label="Recent searches" className="space-y-1.5 pb-0.5">
                      <div className="flex items-center justify-between px-2 pt-0.5">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-slate-500">
                          <History className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                          Recent Searches
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setRecentSearches([]);
                            saveRecentSearches(workspaceId, []);
                          }}
                          className="text-[11px] font-medium text-slate-400 hover:text-slate-700 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md hover:bg-slate-100 transition-colors"
                        >
                          <Trash2 className="w-3 h-3" aria-hidden="true" />
                          Clear
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5 px-1.5">
                        {recentSearches.map((term) => (
                          <button
                            key={term}
                            type="button"
                            onClick={() => {
                              onQueryChange(term);
                              focusVisibleInput();
                            }}
                            className="min-h-[32px] sm:min-h-[28px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-[var(--brand-soft-bg)] hover:border-[var(--brand-border)] text-[12px] font-medium text-slate-700 hover:text-[var(--brand-text-on-soft)] inline-flex items-center gap-1.5 transition-colors max-w-full"
                          >
                            <Clock className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
                            <span className="truncate max-w-[170px]">{term}</span>
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  <section aria-label="Quick actions" className="space-y-1">
                    <div className="flex items-center justify-between px-2.5 pt-0.5 pb-0.5">
                      <h3 className="text-[11px] font-semibold tracking-wide text-slate-500">
                        Quick Actions
                      </h3>
                      <span className="font-mono-tabular text-[11px] text-slate-400">
                        {quickActions.length}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-0.5 sm:gap-1">
                      {quickActions.map((action, idx) => {
                        const isActive = activeIndex === idx;
                        return (
                          <button
                            key={action.id}
                            type="button"
                            data-search-active={isActive ? 'true' : 'false'}
                            data-testid={`search-quick-action-${action.id}`}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => action.run()}
                            className={`group w-full min-h-[48px] sm:min-h-[44px] px-2.5 py-1.5 rounded-xl flex items-center gap-3 text-left transition-colors duration-150 ${
                              isActive
                                ? 'bg-[var(--brand-soft-bg)] text-slate-950'
                                : 'hover:bg-slate-50 text-slate-800'
                            }`}
                          >
                            <span
                              className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 border transition-colors ${
                                isActive
                                  ? 'bg-[var(--brand-primary)] border-[var(--brand-primary)] text-white'
                                  : 'bg-slate-50 border-slate-200/80 text-slate-600'
                              }`}
                              aria-hidden="true"
                            >
                              <ActionIcon kind={action.icon} className="w-4 h-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="text-[13px] font-semibold text-slate-900 truncate">
                                {action.title}
                              </div>
                              <div className="text-[11.5px] text-slate-500 truncate">
                                {action.subtitle}
                              </div>
                            </div>
                            <ArrowRight
                              className={`w-3.5 h-3.5 shrink-0 transition-opacity ${
                                isActive
                                  ? 'opacity-100 text-[var(--brand-primary)]'
                                  : 'opacity-35 sm:opacity-0 group-hover:opacity-70 text-slate-400'
                              }`}
                              aria-hidden="true"
                            />
                          </button>
                        );
                      })}
                    </div>
                  </section>

                  {suggestedForms.length > 0 && (
                    <section aria-label="Portal forms" className="space-y-1">
                      <div className="flex items-center justify-between px-2.5 pt-1.5 pb-0.5">
                        <h3 className="text-[11px] font-semibold tracking-wide text-slate-500">
                          Jump to Form
                        </h3>
                        <span className="font-mono-tabular text-[11px] text-slate-400">
                          {forms.length} total
                        </span>
                      </div>
                      <div className="space-y-0.5">
                        {suggestedForms.map((form, i) => {
                          const idx = quickActions.length + i;
                          const isActive = activeIndex === idx;
                          const count = recordCountByForm.get(form.id) || 0;
                          return (
                            <button
                              key={form.id}
                              type="button"
                              data-search-active={isActive ? 'true' : 'false'}
                              onMouseEnter={() => setActiveIndex(idx)}
                              onClick={() => {
                                onSelectForm(form.id, 'forms');
                                closeSearch(true);
                              }}
                              className={`group w-full min-h-[48px] sm:min-h-[44px] px-2.5 py-1.5 rounded-xl flex items-center gap-3 text-left transition-colors duration-150 ${
                                isActive
                                  ? 'bg-[var(--brand-soft-bg)] text-slate-950'
                                  : 'hover:bg-slate-50 text-slate-800'
                              }`}
                            >
                              <ResultTypeIcon kind="form" active={isActive} />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[13px] font-semibold text-slate-900 truncate">
                                    {form.title}
                                  </span>
                                  <span className="font-mono-tabular text-[11px] text-slate-500 shrink-0 whitespace-nowrap">
                                    {count} {count === 1 ? 'record' : 'records'}
                                  </span>
                                </div>
                                <div className="text-[11.5px] text-slate-500 truncate mt-0.5">
                                  {[form.status, form.category, form.venue]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </>
              ) : searchResult.flat.length > 0 ? (
                <div className="space-y-2 pb-1.5">
                  {renderGroup('Department Portals', searchResult.departments)}
                  {renderGroup('Features, Tools & Settings', searchResult.features)}
                  {renderGroup('Forms', searchResult.forms)}
                  {renderGroup('Participant Records', searchResult.records)}
                  {renderGroup('Contacts', searchResult.contacts)}
                  {renderGroup('Notes', searchResult.notes)}
                </div>
              ) : (
                <div
                  data-testid="search-no-results"
                  className="flex flex-col items-center justify-center text-center px-6 py-10"
                >
                  <div className="w-11 h-11 rounded-2xl bg-slate-100 border border-slate-200/80 flex items-center justify-center text-slate-400 mb-3">
                    <Search className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <p className="font-display text-[14.5px] font-bold text-slate-900">
                    No matching results for “{searchResult.query}”
                  </p>
                  <p className="text-[12px] text-slate-500 mt-1 max-w-xs leading-relaxed">
                    {scope !== 'all' && searchResult.counts.all > 0
                      ? `There ${searchResult.counts.all === 1 ? 'is' : 'are'} ${
                          searchResult.counts.all
                        } ${searchResult.counts.all === 1 ? 'match' : 'matches'} in other categories.`
                      : 'Try searching by form title, participant name, registration number, or contact email.'}
                  </p>
                  <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
                    {scope !== 'all' && searchResult.counts.all > 0 && (
                      <button
                        type="button"
                        onClick={() => setScope('all')}
                        className="min-h-[34px] px-3 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        Show all {searchResult.counts.all} matches
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onQueryChange('');
                        setScope('all');
                        focusVisibleInput();
                      }}
                      className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors"
                    >
                      Clear search
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Right Pane: Live Contextual Detail Inspector (Large Screens >= 1024px) */}
            <aside
              aria-label="Selected item preview"
              className="hidden lg:flex flex-col border-l border-slate-100 bg-slate-50/55 p-4 overflow-y-auto"
            >
              {activeResult ? (
                <div className="flex flex-col h-full justify-between gap-4">
                  <div className="space-y-3.5">
                    <div className="flex items-start gap-2.5">
                      <ResultTypeIcon kind={activeResult.kind} active />
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-semibold text-[var(--brand-text-on-soft)]">
                          {activeResult.kind === 'feature'
                            ? `${activeResult.feature.category} · ${activeResult.feature.locationLabel}`
                            : activeResult.kind === 'form'
                              ? 'Department Form'
                              : activeResult.kind === 'record'
                                ? 'Participant Record'
                                : activeResult.kind === 'contact'
                                  ? 'Directory Contact'
                                  : activeResult.kind === 'note'
                                    ? 'Workspace Note'
                                    : 'Department Portal'}
                        </p>
                        <h4 className="font-display text-[15px] font-bold text-slate-900 leading-snug mt-0.5 break-words">
                          {activeResult.title}
                        </h4>
                      </div>
                    </div>

                    <div className="space-y-2 pt-3 border-t border-slate-200/80 text-[12px]">
                      {activeResult.kind === 'feature' && (
                        <div className="space-y-2.5">
                          <p className="text-slate-600 leading-relaxed">
                            {activeResult.feature.subtitle}
                          </p>
                          <div className="space-y-1.5 pt-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-500">Section</span>
                              <span className="font-semibold text-slate-900">
                                {activeResult.feature.locationLabel}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-500">Type</span>
                              <span className="font-medium text-slate-800">
                                {activeResult.feature.category}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                      {activeResult.kind === 'form' && (
                        <>
                          {activeResult.form.description && (
                            <p className="text-slate-600 leading-relaxed line-clamp-3">
                              {activeResult.form.description}
                            </p>
                          )}
                          <div className="space-y-1.5 pt-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-500">Status</span>
                              <span className="font-semibold text-slate-900">
                                {activeResult.form.status}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-500">Submissions</span>
                              <span className="font-mono-tabular font-semibold text-slate-900">
                                {activeResult.responseCount}
                              </span>
                            </div>
                            {activeResult.form.venue && (
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-slate-500 inline-flex items-center gap-1">
                                  <MapPin className="w-3 h-3" /> Venue
                                </span>
                                <span className="font-medium text-slate-800 truncate max-w-[165px]">
                                  {activeResult.form.venue}
                                </span>
                              </div>
                            )}
                            {activeResult.form.deadline && (
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-slate-500 inline-flex items-center gap-1">
                                  <Calendar className="w-3 h-3" /> Deadline
                                </span>
                                <span className="font-mono-tabular font-medium text-slate-800">
                                  {activeResult.form.deadline}
                                </span>
                              </div>
                            )}
                          </div>
                        </>
                      )}

                      {activeResult.kind === 'record' && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500">Form</span>
                            <span className="font-medium text-slate-900 truncate max-w-[170px]">
                              {activeResult.formTitle}
                            </span>
                          </div>
                          {activeResult.regNo && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-500">ID / Reg No</span>
                              <span className="font-mono-tabular font-semibold text-slate-900">
                                {activeResult.regNo}
                              </span>
                            </div>
                          )}
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500">Status</span>
                            <span className="font-semibold text-slate-900">
                              {activeResult.record.status}
                            </span>
                          </div>
                          {activeResult.email && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-500 inline-flex items-center gap-1">
                                <Mail className="w-3 h-3" /> Email
                              </span>
                              <span className="font-medium text-slate-800 truncate max-w-[165px]">
                                {activeResult.email}
                              </span>
                            </div>
                          )}
                          {activeResult.phone && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-500 inline-flex items-center gap-1">
                                <Phone className="w-3 h-3" /> Phone
                              </span>
                              <span className="font-mono-tabular font-medium text-slate-800">
                                {activeResult.phone}
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {activeResult.kind === 'contact' && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500">Role</span>
                            <span className="font-medium text-slate-900 truncate max-w-[170px]">
                              {activeResult.contact.role}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500">Category</span>
                            <span className="font-medium text-slate-800">
                              {activeResult.contact.category}
                            </span>
                          </div>
                          {activeResult.contact.email && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-500">Email</span>
                              <span className="font-medium text-slate-800 truncate max-w-[170px]">
                                {activeResult.contact.email}
                              </span>
                            </div>
                          )}
                          {activeResult.contact.whatsapp && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-500">WhatsApp</span>
                              <span className="font-mono-tabular font-medium text-slate-800">
                                {activeResult.contact.whatsapp}
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {activeResult.kind === 'note' && (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2 text-[11px] text-slate-500">
                            {activeResult.note.pinned && (
                              <span className="inline-flex items-center gap-1 font-semibold text-[var(--brand-text-on-soft)]">
                                <Pin className="w-3 h-3" /> Pinned
                              </span>
                            )}
                            {activeResult.note.dueDate && (
                              <span className="font-mono-tabular">
                                Due {activeResult.note.dueDate}
                              </span>
                            )}
                          </div>
                          <p className="text-slate-600 leading-relaxed whitespace-pre-line line-clamp-5">
                            {activeResult.note.content || 'Checklist note'}
                          </p>
                        </div>
                      )}

                      {activeResult.kind === 'department' && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500">Code</span>
                            <span className="font-mono-tabular font-semibold text-slate-900">
                              {activeResult.department.shortCode}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500">Portal Status</span>
                            <span className="font-semibold text-slate-900">
                              {activeResult.department.active ? 'Active' : 'Paused'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500">Admin Email</span>
                            <span
                              className={`truncate max-w-[165px] ${
                                activeResult.department.email
                                  ? 'font-medium text-slate-800'
                                  : 'text-slate-400 italic'
                              }`}
                            >
                              {activeResult.department.email || 'Not assigned'}
                            </span>
                          </div>
                          {activeResult.department.hodName && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-500">Head / Chair</span>
                              <span className="font-medium text-slate-800 truncate max-w-[165px]">
                                {activeResult.department.hodName}
                              </span>
                            </div>
                          )}
                          {activeResult.department.coordinatorName && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-500">Coordinator</span>
                              <span className="font-medium text-slate-800 truncate max-w-[165px]">
                                {activeResult.department.coordinatorName}
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5 pt-3 border-t border-slate-200/80">
                    <button
                      type="button"
                      onClick={() => handleOpenResult(activeResult, 'forms')}
                      className="w-full min-h-[38px] px-3 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-[12px] font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>
                        {activeResult.kind === 'feature'
                          ? activeResult.feature.actionLabel || `Open ${activeResult.feature.title}`
                          : activeResult.kind === 'form'
                            ? 'Open Form Builder'
                            : activeResult.kind === 'record'
                              ? 'Open Participant Details'
                              : activeResult.kind === 'contact'
                                ? 'Open in Directory'
                                : activeResult.kind === 'note'
                                  ? 'Open in Notes'
                                  : 'Switch to Department Portal'}
                      </span>
                    </button>

                    {activeResult.kind === 'form' && (
                      <button
                        type="button"
                        onClick={() => handleOpenResult(activeResult, 'records')}
                        className="w-full min-h-[34px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[12px] font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                      >
                        <Users className="w-3.5 h-3.5" />
                        View {activeResult.responseCount}{' '}
                        {activeResult.responseCount === 1 ? 'Record' : 'Records'}
                      </button>
                    )}

                    {activeResult.kind === 'record' && activeResult.regNo && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyText(
                            activeResult.regNo,
                            `rec-${activeResult.id}`,
                            'Registration ID'
                          )
                        }
                        className="w-full min-h-[34px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[12px] font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                      >
                        {copiedKey === `rec-${activeResult.id}` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        Copy ID ({activeResult.regNo})
                      </button>
                    )}

                    {activeResult.kind === 'contact' &&
                      (activeResult.contact.email || activeResult.contact.whatsapp) && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText(
                              activeResult.contact.email || activeResult.contact.whatsapp,
                              `cnt-${activeResult.id}`,
                              activeResult.contact.email ? 'Email' : 'WhatsApp'
                            )
                          }
                          className="w-full min-h-[34px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[12px] font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                        >
                          {copiedKey === `cnt-${activeResult.id}` ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          {activeResult.contact.email ? 'Copy Email' : 'Copy WhatsApp'}
                        </button>
                      )}
                  </div>
                </div>
              ) : activeIdle ? (
                <div className="flex flex-col h-full justify-between gap-4">
                  <div className="space-y-3">
                    <div className="w-9 h-9 rounded-xl bg-[var(--brand-primary)] text-white flex items-center justify-center shadow-2xs">
                      {activeIdle.kind === 'action' ? (
                        <ActionIcon kind={activeIdle.action.icon} className="w-4 h-4" />
                      ) : (
                        <FileText className="w-4 h-4" />
                      )}
                    </div>
                    <div>
                      <p className="text-[11px] font-semibold text-[var(--brand-text-on-soft)]">
                        {activeIdle.kind === 'action' ? 'Workspace Shortcut' : 'Active Portal Form'}
                      </p>
                      <h4 className="font-display text-[15px] font-bold text-slate-900 leading-snug mt-0.5">
                        {activeIdle.kind === 'action'
                          ? activeIdle.action.title
                          : activeIdle.form.title}
                      </h4>
                    </div>
                    <p className="text-[12px] text-slate-600 leading-relaxed">
                      {activeIdle.kind === 'action'
                        ? activeIdle.action.description
                        : activeIdle.form.description ||
                          `${activeIdle.form.status} form with ${activeIdle.responseCount} submitted records.`}
                    </p>
                  </div>

                  <div className="space-y-1.5 pt-3 border-t border-slate-200/80">
                    <button
                      type="button"
                      onClick={() => handleOpenIdleItem(activeIdle)}
                      className="w-full min-h-[38px] px-3 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-[12px] font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      <span>
                        {activeIdle.kind === 'action' ? 'Open Shortcut' : 'Open Form Builder'}
                      </span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    {activeIdle.kind === 'suggested-form' && (
                      <button
                        type="button"
                        onClick={() => {
                          onSelectForm(activeIdle.form.id, 'records');
                          closeSearch(true);
                        }}
                        className="w-full min-h-[34px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[12px] font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                      >
                        View {activeIdle.responseCount}{' '}
                        {activeIdle.responseCount === 1 ? 'Record' : 'Records'}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="my-auto text-center px-3 space-y-1.5">
                  <p className="font-display text-sm font-bold text-slate-800">
                    Instant Workspace Search
                  </p>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Type a form title, participant name, registration number, or contact right in
                    the header search bar.
                  </p>
                </div>
              )}
            </aside>
          </div>

          {/* Desktop & Tablet Keyboard Footer */}
          <div className="hidden sm:flex items-center justify-between gap-4 px-4 py-2 border-t border-slate-100 bg-slate-50/75 text-[11px] text-slate-500 shrink-0">
            <div className="flex items-center gap-3.5">
              <span className="inline-flex items-center gap-1.5">
                <kbd className="font-mono-tabular px-1.5 py-0.5 rounded-md bg-white border border-slate-200 text-[10px] text-slate-600 shadow-2xs">
                  ↑↓
                </kbd>
                <span>Navigate</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <kbd className="font-mono-tabular px-1.5 py-0.5 rounded-md bg-white border border-slate-200 text-[10px] text-slate-600 shadow-2xs">
                  ↵
                </kbd>
                <span>Open</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <kbd className="font-mono-tabular px-1.5 py-0.5 rounded-md bg-white border border-slate-200 text-[10px] text-slate-600 shadow-2xs">
                  Esc
                </kbd>
                <span>Close</span>
              </span>
            </div>

            <div className="font-mono-tabular text-[11px] text-slate-400">
              {hasQuery
                ? `${searchResult.counts.all} ${searchResult.counts.all === 1 ? 'match' : 'matches'}`
                : `${forms.length} forms · ${records.length} records · ${contacts.length} contacts`}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
