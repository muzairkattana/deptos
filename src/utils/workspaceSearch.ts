import type {
  DepartmentPortalAccount,
  DeptContact,
  DeptForm,
  DeptNote,
  FormRecord,
} from '../types';

export type SearchScope =
  | 'all'
  | 'features'
  | 'forms'
  | 'records'
  | 'contacts'
  | 'notes'
  | 'departments';

export interface WorkspaceFeatureItem {
  id: string;
  title: string;
  subtitle: string;
  category: 'Feature' | 'Setting' | 'Action' | 'Tool' | 'Portal';
  locationLabel: string;
  keywords: string[];
  actionLabel?: string;
}

export type SearchResultItem =
  | {
      kind: 'feature';
      id: string;
      title: string;
      subtitle: string;
      meta: string;
      score: number;
      feature: WorkspaceFeatureItem;
    }
  | {
      kind: 'form';
      id: string;
      title: string;
      subtitle: string;
      meta: string;
      score: number;
      form: DeptForm;
      responseCount: number;
    }
  | {
      kind: 'record';
      id: string;
      title: string;
      subtitle: string;
      meta: string;
      score: number;
      record: FormRecord;
      formTitle: string;
      regNo: string;
      email: string;
      phone: string;
    }
  | {
      kind: 'contact';
      id: string;
      title: string;
      subtitle: string;
      meta: string;
      score: number;
      contact: DeptContact;
    }
  | {
      kind: 'note';
      id: string;
      title: string;
      subtitle: string;
      meta: string;
      score: number;
      note: DeptNote;
    }
  | {
      kind: 'department';
      id: string;
      title: string;
      subtitle: string;
      meta: string;
      score: number;
      department: DepartmentPortalAccount;
    };

export interface WorkspaceSearchInput {
  query: string;
  scope: SearchScope;
  features?: WorkspaceFeatureItem[];
  forms: DeptForm[];
  records: FormRecord[];
  contacts: DeptContact[];
  notes: DeptNote[];
  departments?: DepartmentPortalAccount[];
  includeDepartments?: boolean;
  limitPerGroup?: number;
}

export interface WorkspaceSearchCounts {
  all: number;
  features: number;
  forms: number;
  records: number;
  contacts: number;
  notes: number;
  departments: number;
}

export interface WorkspaceSearchResponse {
  query: string;
  tokens: string[];
  counts: WorkspaceSearchCounts;
  features: Extract<SearchResultItem, { kind: 'feature' }>[];
  forms: Extract<SearchResultItem, { kind: 'form' }>[];
  records: Extract<SearchResultItem, { kind: 'record' }>[];
  contacts: Extract<SearchResultItem, { kind: 'contact' }>[];
  notes: Extract<SearchResultItem, { kind: 'note' }>[];
  departments: Extract<SearchResultItem, { kind: 'department' }>[];
  flat: SearchResultItem[];
}

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

export const MAX_RECENT_SEARCHES = 6;

export function tokenizeSearchQuery(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Multi-token weighted relevance scorer.
 * Every token in the query must appear across the primary or secondary fields.
 * Exact / prefix matches in primary fields rank highest.
 */
export function scoreSearchMatch(
  tokens: string[],
  primaryFields: string[],
  secondaryFields: string[] = []
): number {
  if (tokens.length === 0) return 0;

  const primaryNorm = primaryFields
    .filter(Boolean)
    .map((v) => v.toLowerCase().trim());
  const secondaryNorm = secondaryFields
    .filter(Boolean)
    .map((v) => v.toLowerCase().trim());

  const combinedPrimary = primaryNorm.join(' ');
  const combinedAll = `${combinedPrimary} ${secondaryNorm.join(' ')}`.trim();
  if (!combinedAll) return 0;

  let totalScore = 0;

  for (const token of tokens) {
    if (!combinedAll.includes(token)) {
      return 0;
    }

    let tokenScore = 0;

    for (const field of primaryNorm) {
      if (field === token) {
        tokenScore = Math.max(tokenScore, 120);
      } else if (field.startsWith(token)) {
        tokenScore = Math.max(tokenScore, 90);
      } else if (field.split(/[\s\-_/.,]+/).some((word) => word.startsWith(token))) {
        tokenScore = Math.max(tokenScore, 70);
      } else if (field.includes(token)) {
        tokenScore = Math.max(tokenScore, 48);
      }
    }

    if (tokenScore === 0) {
      for (const field of secondaryNorm) {
        if (field === token) {
          tokenScore = Math.max(tokenScore, 42);
        } else if (field.startsWith(token)) {
          tokenScore = Math.max(tokenScore, 32);
        } else if (field.includes(token)) {
          tokenScore = Math.max(tokenScore, 20);
        }
      }
    }

    totalScore += tokenScore;
  }

  // Phrase bonus when the full multi-token phrase matches contiguously in primary text
  if (tokens.length > 1) {
    const phrase = tokens.join(' ');
    if (combinedPrimary.includes(phrase)) {
      totalScore += 35;
    }
  }

  return totalScore;
}

export function extractRecordSummary(record: FormRecord): {
  displayName: string;
  regNo: string;
  email: string;
  phone: string;
} {
  const data = record.data || {};
  const entries = Object.entries(data);

  const findByPattern = (pattern: RegExp): string => {
    for (const [k, v] of entries) {
      if (pattern.test(k) && typeof v === 'string' && v.trim()) {
        return v.trim();
      }
    }
    return '';
  };

  const displayName =
    data.fullName?.trim() ||
    data.name?.trim() ||
    data.participantName?.trim() ||
    findByPattern(/name|student|participant/i) ||
    Object.values(data).find((v) => typeof v === 'string' && v.trim())?.trim() ||
    `Participant ${record.id.slice(0, 6)}`;

  const regNo =
    data.regNo?.trim() ||
    data.registrationNo?.trim() ||
    data.rollNo?.trim() ||
    findByPattern(/reg|roll|id|cms|studentid/i) ||
    record.verificationCode ||
    '';

  const email =
    data.email?.trim() ||
    record.lastEmailRecipient?.trim() ||
    findByPattern(/email|mail/i) ||
    '';

  const phone =
    data.phone?.trim() ||
    data.whatsapp?.trim() ||
    findByPattern(/phone|mobile|whatsapp|contact/i) ||
    '';

  return { displayName, regNo, email, phone };
}

export function runWorkspaceSearch(input: WorkspaceSearchInput): WorkspaceSearchResponse {
  const tokens = tokenizeSearchQuery(input.query);
  const emptyCounts: WorkspaceSearchCounts = {
    all: 0,
    features: 0,
    forms: 0,
    records: 0,
    contacts: 0,
    notes: 0,
    departments: 0,
  };

  if (tokens.length === 0) {
    return {
      query: input.query.trim(),
      tokens: [],
      counts: emptyCounts,
      features: [],
      forms: [],
      records: [],
      contacts: [],
      notes: [],
      departments: [],
      flat: [],
    };
  }

  const limit = input.limitPerGroup ?? (input.scope === 'all' ? 6 : 24);

  const formTitleById = new Map<string, string>();
  const recordCountByFormId = new Map<string, number>();

  for (const form of input.forms) {
    formTitleById.set(form.id, form.title);
  }
  for (const rec of input.records) {
    recordCountByFormId.set(rec.formId, (recordCountByFormId.get(rec.formId) || 0) + 1);
  }

  const allForms: Extract<SearchResultItem, { kind: 'form' }>[] = [];
  for (const form of input.forms) {
    const score = scoreSearchMatch(
      tokens,
      [form.title, form.category],
      [form.description, form.venue, form.status, form.deadline]
    );
    if (score > 0) {
      const responseCount = recordCountByFormId.get(form.id) || 0;
      allForms.push({
        kind: 'form',
        id: form.id,
        title: form.title,
        subtitle: [form.category, form.venue].filter(Boolean).join(' · ') || 'Department form',
        meta: `${form.status} · ${responseCount} ${responseCount === 1 ? 'record' : 'records'}`,
        score,
        form,
        responseCount,
      });
    }
  }
  allForms.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

  const allRecords: Extract<SearchResultItem, { kind: 'record' }>[] = [];
  for (const record of input.records) {
    const { displayName, regNo, email, phone } = extractRecordSummary(record);
    const formTitle = formTitleById.get(record.formId) || 'Form Record';
    const rawValues = Object.values(record.data || {}).filter((v) => typeof v === 'string');

    const score = scoreSearchMatch(
      tokens,
      [displayName, regNo, record.verificationCode || ''],
      [email, phone, formTitle, record.status, record.notes || '', ...rawValues]
    );

    if (score > 0) {
      allRecords.push({
        kind: 'record',
        id: record.id,
        title: displayName,
        subtitle: [regNo, formTitle].filter(Boolean).join(' · '),
        meta: record.status,
        score,
        record,
        formTitle,
        regNo,
        email,
        phone,
      });
    }
  }
  allRecords.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

  const allContacts: Extract<SearchResultItem, { kind: 'contact' }>[] = [];
  for (const contact of input.contacts) {
    const score = scoreSearchMatch(
      tokens,
      [contact.name, contact.role],
      [
        contact.category,
        contact.email,
        contact.whatsapp,
        contact.semester || '',
        contact.section || '',
        contact.chatHandle || '',
      ]
    );
    if (score > 0) {
      allContacts.push({
        kind: 'contact',
        id: contact.id,
        title: contact.name,
        subtitle: [contact.role, contact.category].filter(Boolean).join(' · '),
        meta: contact.email || contact.whatsapp || contact.category,
        score,
        contact,
      });
    }
  }
  allContacts.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

  const allNotes: Extract<SearchResultItem, { kind: 'note' }>[] = [];
  for (const note of input.notes) {
    const checklistText = (note.checklist || []).map((c) => c.text).join(' ');
    const score = scoreSearchMatch(
      tokens,
      [note.title],
      [note.content, checklistText, note.dueDate || '']
    );
    if (score > 0) {
      const cleanSnippet = note.content.replace(/\s+/g, ' ').trim();
      allNotes.push({
        kind: 'note',
        id: note.id,
        title: note.title || 'Untitled Note',
        subtitle:
          cleanSnippet.length > 76
            ? `${cleanSnippet.slice(0, 76).trimEnd()}…`
            : cleanSnippet || `${note.checklist.length} checklist items`,
        meta: note.pinned ? 'Pinned note' : note.dueDate ? `Due ${note.dueDate}` : 'Note',
        score,
        note,
      });
    }
  }
  allNotes.sort((a, b) => b.score - a.score || Number(b.note.pinned) - Number(a.note.pinned));

  const allDepartments: Extract<SearchResultItem, { kind: 'department' }>[] = [];
  if (input.includeDepartments && Array.isArray(input.departments)) {
    for (const dept of input.departments) {
      const score = scoreSearchMatch(
        tokens,
        [dept.departmentName, dept.shortCode],
        [dept.email, dept.hodName || '', dept.coordinatorName || '', dept.refPrefix || '']
      );
      if (score > 0) {
        allDepartments.push({
          kind: 'department',
          id: dept.id,
          title: dept.departmentName,
          subtitle: [dept.shortCode, dept.coordinatorName || dept.hodName || dept.email]
            .filter(Boolean)
            .join(' · '),
          meta: dept.active ? 'Active Portal' : 'Paused',
          score,
          department: dept,
        });
      }
    }
    allDepartments.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  }

  const allFeatures: Extract<SearchResultItem, { kind: 'feature' }>[] = [];
  if (Array.isArray(input.features)) {
    for (const feature of input.features) {
      const score = scoreSearchMatch(
        tokens,
        [feature.title, feature.locationLabel],
        [feature.subtitle, feature.category, ...feature.keywords]
      );
      if (score > 0) {
        allFeatures.push({
          kind: 'feature',
          id: feature.id,
          title: feature.title,
          subtitle: feature.subtitle,
          meta: feature.locationLabel || feature.category,
          score,
          feature,
        });
      }
    }
    allFeatures.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  }

  const counts: WorkspaceSearchCounts = {
    all:
      allFeatures.length +
      allForms.length +
      allRecords.length +
      allContacts.length +
      allNotes.length +
      allDepartments.length,
    features: allFeatures.length,
    forms: allForms.length,
    records: allRecords.length,
    contacts: allContacts.length,
    notes: allNotes.length,
    departments: allDepartments.length,
  };

  const features =
    input.scope === 'all' || input.scope === 'features' ? allFeatures.slice(0, limit) : [];
  const forms =
    input.scope === 'all' || input.scope === 'forms' ? allForms.slice(0, limit) : [];
  const records =
    input.scope === 'all' || input.scope === 'records' ? allRecords.slice(0, limit) : [];
  const contacts =
    input.scope === 'all' || input.scope === 'contacts' ? allContacts.slice(0, limit) : [];
  const notes =
    input.scope === 'all' || input.scope === 'notes' ? allNotes.slice(0, limit) : [];
  const departments =
    input.scope === 'all' || input.scope === 'departments' ? allDepartments.slice(0, limit) : [];

  const flat: SearchResultItem[] = [
    ...departments,
    ...features,
    ...forms,
    ...records,
    ...contacts,
    ...notes,
  ];

  return {
    query: input.query.trim(),
    tokens,
    counts,
    features,
    forms,
    records,
    contacts,
    notes,
    departments,
    flat,
  };
}

/**
 * Splits text into plain and matched segments for safe React highlighting (no raw HTML).
 */
export function buildHighlightSegments(text: string, tokens: string[]): HighlightSegment[] {
  if (!text) return [];
  const validTokens = Array.from(
    new Set(tokens.map((t) => t.trim()).filter((t) => t.length > 0))
  ).sort((a, b) => b.length - a.length);

  if (validTokens.length === 0) {
    return [{ text, matched: false }];
  }

  const escaped = validTokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(regex);
  const lowerSet = new Set(validTokens.map((t) => t.toLowerCase()));

  const segments: HighlightSegment[] = [];
  for (const part of parts) {
    if (!part) continue;
    segments.push({
      text: part,
      matched: lowerSet.has(part.toLowerCase()),
    });
  }
  return segments;
}

export function pushRecentSearch(
  existing: string[],
  rawQuery: string,
  maxItems = MAX_RECENT_SEARCHES
): string[] {
  const cleaned = rawQuery.trim().replace(/\s+/g, ' ');
  if (cleaned.length < 2) return existing.slice(0, maxItems);

  const lower = cleaned.toLowerCase();
  const deduped = existing.filter((item) => item.trim().toLowerCase() !== lower);
  return [cleaned, ...deduped].slice(0, maxItems);
}
