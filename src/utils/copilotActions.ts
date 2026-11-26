import type {
  CopilotAction,
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  FormLifecycleStatus,
  FormRecord,
} from '../types';
import { computeDepartmentStats, detectDuplicateRecords } from './deptLogic';

export interface CopilotFallbackResult {
  reply: string;
  actions: CopilotAction[];
}

function findReferencedForm(text: string, forms: DeptForm[]): DeptForm | null {
  const lower = text.toLowerCase();
  for (const f of forms) {
    const titleLower = f.title.toLowerCase();
    if (lower.includes(titleLower)) return f;
    const words = titleLower.split(/\s+/).filter((w) => w.length >= 4);
    if (words.some((w) => lower.includes(w))) return f;
  }
  return forms[0] || null;
}

/**
 * Parses and executes deterministic local workspace commands & analytics fallback
 * when an external AI API key isn't configured or when the user gives a direct operational command
 * in English or Roman Urdu.
 */
export function evaluateLocalCopilotCommand(
  userText: string,
  state: {
    forms: DeptForm[];
    records: FormRecord[];
    contacts: DeptContact[];
    notes: DeptNote[];
    settings: DeptSettings;
  }
): CopilotFallbackResult | null {
  const text = userText.trim();
  const lower = text.toLowerCase();
  const { forms, records, contacts, notes, settings } = state;

  // 1. Pause / Stop / Close / Start / Reopen a Form
  const wantsPause = /\b(pause|rok|hold)\b/.test(lower) && /\b(form|registration|event|summit|workshop|award)\b/.test(lower);
  const wantsClose = /\b(stop|close|band|end)\b/.test(lower) && /\b(form|registration|event|summit|workshop|award)\b/.test(lower);
  const wantsStart = /\b(start|open|reopen|activate|shuru|chalu)\b/.test(lower) && /\b(form|registration|event|summit|workshop|award)\b/.test(lower);

  if ((wantsPause || wantsClose || wantsStart) && forms.length > 0) {
    const target = findReferencedForm(text, forms);
    if (target) {
      const nextStatus: FormLifecycleStatus = wantsPause
        ? 'Paused'
        : wantsClose
          ? 'Closed'
          : 'Active';
      return {
        reply: `Updated "${target.title}" status to ${nextStatus}. Public form availability has been synced immediately.`,
        actions: [
          {
            type: 'update_form_status',
            label: `Set "${target.title}" -> ${nextStatus}`,
            payload: { formId: target.id, status: nextStatus },
          },
        ],
      };
    }
  }

  // 2. Update Response Limit (Unlimited or numeric cap)
  const limitMatch = lower.match(/\b(?:limit|cap|seats?|max(?:imum)?)\b[^0-9]{0,20}(\d{1,5})\b/);
  const wantsUnlimited = /\b(unlimited|no limit|remove limit)\b/.test(lower) && /\b(form|limit|seat|response)\b/.test(lower);
  if ((limitMatch || wantsUnlimited) && forms.length > 0) {
    const target = findReferencedForm(text, forms);
    if (target) {
      const maxResponses = wantsUnlimited ? null : Number(limitMatch![1]);
      return {
        reply: wantsUnlimited
          ? `Removed the response limit on "${target.title}". It now accepts unlimited participants.`
          : `Set the response limit on "${target.title}" to ${maxResponses} participants. The form will auto-close once ${maxResponses} seats are filled.`,
        actions: [
          {
            type: 'update_form_limit',
            label: wantsUnlimited
              ? `Unlimited seats on "${target.title}"`
              : `Limit "${target.title}" to ${maxResponses}`,
            payload: { formId: target.id, maxResponses },
          },
        ],
      };
    }
  }

  // 3. Filter participants who haven't received certificates yet
  if (
    /\b(certificate|cert)\b/.test(lower) &&
    /\b(pending|not received|haven't received|havent received|unsent|remaining|failed|nahi mila|baki)\b/.test(lower)
  ) {
    const pendingCerts = records.filter((r) => {
      const form = forms.find((f) => f.id === r.formId);
      const status = r.certificateStatus || (form?.certificateConfig?.enabled ? 'Pending' : 'Not Enabled');
      return status === 'Pending' || status === 'Failed';
    });
    const targetForm =
      pendingCerts[0]?.formId ||
      forms.find((f) => f.certificateConfig?.enabled)?.id ||
      forms[0]?.id;

    const names = pendingCerts
      .slice(0, 6)
      .map((r) => `• ${r.data.fullName || Object.values(r.data)[0] || r.id} (${r.certificateStatus || 'Pending'})`)
      .join('\n');

    return {
      reply:
        pendingCerts.length > 0
          ? `Found ${pendingCerts.length} participant(s) awaiting certificates:\n${names}\n\nI've opened the Records tab filtered to Pending certificates so you can send them in one click.`
          : `All enabled form participants have already received their certificates!`,
      actions: [
        {
          type: 'filter_records',
          label: 'Filter Pending Certificates in Records',
          payload: {
            formId: targetForm,
            certificateFilter: 'Pending',
            explanation: 'Participants awaiting certificate delivery',
          },
        },
      ],
    };
  }

  // 4. Find duplicate emails / registrations
  if (/\b(duplicate|duplicates|dupes|double|repeated)\b/.test(lower)) {
    const dupLines: string[] = [];
    let firstDupFormId = forms[0]?.id;
    for (const f of forms) {
      const formRecs = records.filter((r) => r.formId === f.id);
      const groups = detectDuplicateRecords(formRecs);
      if (groups.length > 0) {
        if (!firstDupFormId) firstDupFormId = f.id;
        dupLines.push(
          `• ${f.title}: ${groups.map((g) => `${g.value} (${g.recordIds.length}x)`).join(', ')}`
        );
      }
    }

    return {
      reply:
        dupLines.length > 0
          ? `Detected duplicate submissions in ${settings.departmentName}:\n${dupLines.join('\n')}\n\nOpening Records filtered to duplicate entries.`
          : `No duplicate registrations or emails were found across your ${records.length} record(s).`,
      actions:
        dupLines.length > 0
          ? [
              {
                type: 'filter_records',
                label: 'Show Duplicate Entries in Records',
                payload: {
                  formId: firstDupFormId,
                  duplicatesOnly: true,
                  explanation: 'Duplicate Email / Registration No entries',
                },
              },
            ]
          : [],
    };
  }

  // 5. Create a new form via quick command
  if (
    /\b(create|generate|make|banao|new)\b/.test(lower) &&
    /\b(form|registration|survey|nomination|workshop|seminar|event)\b/.test(lower)
  ) {
    const limitInPrompt = lower.match(/\b(\d{1,4})\s*(?:seats?|participants?|limit|responses?)\b/);
    const maxResponses = limitInPrompt ? Number(limitInPrompt[1]) : null;
    const cleanedTitle = text
      .replace(/^(please\s+)?(create|generate|make|build)\s+(a|an|new)?\s*/i, '')
      .replace(/\s+with\s+.*$/i, '')
      .slice(0, 64)
      .trim();
    const title = cleanedTitle
      ? cleanedTitle.charAt(0).toUpperCase() + cleanedTitle.slice(1)
      : 'New Event Registration Form';

    return {
      reply: `Created "${title}"${maxResponses ? ` with a ${maxResponses}-seat limit` : ' with unlimited responses'} and opened it in the Forms workspace.`,
      actions: [
        {
          type: 'create_form',
          label: `Create "${title}"`,
          payload: {
            title,
            description: `Registration form created via Copilot for ${settings.departmentName}, ${settings.universityName}.`,
            category: 'Event Registration',
            maxResponses,
            deadline: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
            venue: settings.address || 'Main Campus',
          },
        },
      ],
    };
  }

  // 6. Draft an official branded notice or announcement
  if (/\b(draft|write|notice|announcement|whatsapp|email template)\b/.test(lower)) {
    const target = findReferencedForm(text, forms);
    const isRomanUrdu = /\b(urdu|roman|banao|likho)\b/.test(lower);
    const title = target?.title || 'Upcoming Departmental Event';
    const deadline = target?.deadline || 'TBD';
    const venue = target?.venue || settings.address || 'Main Auditorium';

    const notice = isRomanUrdu
      ? `ASSALAM-O-ALAIKUM!\n${settings.departmentName} (${settings.universityName}) ki taraf se "${title}" ke liye registration open ho gayi hai.\n\nVenue: ${venue}\nLast Date: ${deadline}\n\nApni seat abhi reserve karein aur verified certificate hasil karein!\n\n${settings.defaultPostSignature}`
      : `OFFICIAL NOTICE\n${settings.universityName}\n${settings.departmentName}\n\nSubject: Registration Open — ${title}\n\nAll eligible participants are notified that registrations for "${title}" are now open.\n\n• Venue: ${venue}\n• Deadline: ${deadline}${target?.maxResponses ? `\n• Capacity: Limited to ${target.maxResponses} seats` : ''}\n\nPlease submit your entry before the closing deadline.\n\n${settings.defaultPostSignature}`;

    return {
      reply: notice,
      actions: [],
    };
  }

  // 7. Workspace Analytics & Executive Summary
  if (/\b(summary|summarize|analytics|stats|status|report|trend|overview|kitne)\b/.test(lower)) {
    const stats = computeDepartmentStats(forms, records, contacts, notes);
    const sentCerts = records.filter((r) => r.certificateStatus === 'Sent').length;
    const pendingCerts = records.filter((r) => r.certificateStatus === 'Pending').length;
    const formBreakdown = forms
      .map((f) => {
        const count = records.filter((r) => r.formId === f.id).length;
        const cap = f.maxResponses ? `${count}/${f.maxResponses}` : `${count} (Unlimited)`;
        return `• ${f.title} [${f.status}] — ${cap} responses`;
      })
      .join('\n');

    return {
      reply: `Executive Summary — ${settings.departmentName} (${settings.universityName}):\n\n• Forms: ${stats.activeForms} active / ${stats.totalForms} total\n• Submissions: ${stats.totalRecords} total (${stats.verifiedRecords} verified, ${stats.pendingRecords} pending, ${stats.flaggedRecords} flagged)\n• Certificates: ${sentCerts} sent, ${pendingCerts} pending\n• Duplicate Groups: ${stats.duplicateGroups}\n• Contacts & Pinned Notes: ${stats.totalContacts} contacts, ${stats.pinnedNotes} pinned notes\n\nForm Breakdown:\n${formBreakdown || 'No forms created yet.'}`,
      actions: [],
    };
  }

  return null;
}

/**
 * Generates a reliable offline/fallback reply if neither Groq nor Gemini API key is configured.
 */
export function buildOfflineFallbackReply(
  userText: string,
  state: {
    forms: DeptForm[];
    records: FormRecord[];
    contacts: DeptContact[];
    notes: DeptNote[];
    settings: DeptSettings;
  }
): CopilotFallbackResult {
  const localHit = evaluateLocalCopilotCommand(userText, state);
  if (localHit) return localHit;

  const stats = computeDepartmentStats(state.forms, state.records, state.contacts, state.notes);
  return {
    reply: `I'm connected directly to your live ${state.settings.departmentName} workspace (${stats.totalForms} forms, ${stats.totalRecords} records). You can ask me right now to:\n• "Summarize registrations and certificate stats"\n• "Pause [Form Name]" or "Set limit to 50 on [Form Name]"\n• "Show participants who haven't received their certificate yet"\n• "Find duplicate emails"\n• "Create a Workshop Registration form with 100 seats"\n• "Draft an official notice for [Form Name]"`,
    actions: [],
  };
}
