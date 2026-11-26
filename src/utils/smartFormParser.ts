/**
 * Deterministic Natural-Language Form Parser (English & Roman Urdu).
 * Used as an instant offline / high-demand fallback so AI Form Creation NEVER fails
 * with HTTP 503/429 or poor mobile connectivity.
 */

import type { FieldType } from '../types';

export interface ParsedGeneratedField {
  label: string;
  type: FieldType;
  required: boolean;
  placeholder: string;
  options?: string[];
}

export interface ParsedGeneratedForm {
  title: string;
  description: string;
  category: string;
  deadline: string;
  maxResponses: number | null;
  venue: string;
  fields: ParsedGeneratedField[];
  announcements: {
    formal: string;
    friendly: string;
    urgent: string;
  };
  generatedBy?: 'groq' | 'gemini' | 'local-fallback';
}

const COMMON_TYPO_FIXES: Array<[RegExp, string]> = [
  [/\bdepartmetn\b/gi, 'Department'],
  [/\bdepartemnt\b/gi, 'Department'],
  [/\bdept\b/gi, 'Department'],
  [/\buniversty\b/gi, 'University'],
  [/\bunivarsity\b/gi, 'University'],
  [/\bregestration\b/gi, 'Registration'],
  [/\bregistraion\b/gi, 'Registration'],
  [/\badress\b/gi, 'Address'],
  [/\bnumbr\b/gi, 'Number'],
  [/\bphne\b/gi, 'Phone'],
  [/\bemial\b/gi, 'Email'],
  [/\bsemster\b/gi, 'Semester'],
  [/\bsecton\b/gi, 'Section'],
];

function cleanFieldLabel(raw: string): string {
  let text = raw
    .replace(/^[\s"'`•*\-–—\d.)]+/, '')
    .replace(/[\s"'`.,;:!?]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  for (const [pattern, replacement] of COMMON_TYPO_FIXES) {
    text = text.replace(pattern, replacement);
  }

  // Title-case ALL-CAPS or all-lowercase labels cleanly while keeping acronyms like ID, CNIC, GPA, FYP, ZIP
  const acronyms = new Set(['ID', 'NO', 'CNIC', 'GPA', 'CGPA', 'FYP', 'URL', 'QR', 'ZIP', 'DOB']);
  const isUniformCase = text === text.toUpperCase() || text === text.toLowerCase();
  if (isUniformCase) {
    text = text
      .split(' ')
      .filter(Boolean)
      .map((word) => {
        const upper = word.toUpperCase();
        if (acronyms.has(upper)) return upper === 'NO' ? 'No' : upper;
        return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
      })
      .join(' ');
  }

  return text;
}

function inferFieldType(label: string): { type: FieldType; placeholder: string; options?: string[] } {
  const lower = label.toLowerCase();
  if (/\b(email|e-mail|mail)\b/.test(lower)) {
    return { type: 'email', placeholder: 'name@example.edu' };
  }
  if (/\b(phone|mobile|whatsapp|contact|cell|tel)\b/.test(lower)) {
    return { type: 'phone', placeholder: '+92 300 0000000' };
  }
  if (/\b(date|dob|birthday|schedule|deadline|time)\b/.test(lower)) {
    return { type: 'date', placeholder: '' };
  }
  if (/\b(semester|sem)\b/.test(lower)) {
    return {
      type: 'dropdown',
      placeholder: 'Select semester',
      options: ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'],
    };
  }
  if (/\b(gender)\b/.test(lower)) {
    return { type: 'radio', placeholder: '', options: ['Male', 'Female', 'Prefer not to say'] };
  }
  if (/\b(venue|map|location|campus pin|gps)\b/.test(lower)) {
    return { type: 'location', placeholder: 'Enter campus room or location' };
  }
  if (/\b(upload|file|resume|cv|receipt|screenshot|photo|document|id card|attachment)\b/.test(lower)) {
    return { type: 'file', placeholder: '' };
  }
  if (/\b(zip|postal|age|gpa|cgpa|count|quantity|amount|fee|marks|score)\b/.test(lower)) {
    return { type: 'number', placeholder: `Enter ${label.toLowerCase()}` };
  }
  return { type: 'text', placeholder: `Enter ${label.toLowerCase()}` };
}

function extractExplicitFieldTokens(prompt: string): string[] {
  // 1. Prefer quoted list of fields if present: e.g. "NAME, REGISTRATION NO, DEPARTMENT, ..."
  const quotedMatches = [...prompt.matchAll(/["“'`]([^"”'`]{4,600})["”'`]/g)];
  for (const match of quotedMatches) {
    const inner = match[1]?.trim() || '';
    if (inner.includes(',') || inner.includes(';') || inner.includes('\n')) {
      const items = inner
        .split(/[,;\n]+/)
        .map((part) => part.replace(/^\band\b\s+/i, '').trim())
        .filter((part) => part.length >= 2 && part.length <= 64);
      if (items.length >= 2) return items;
    }
  }

  // 2. Match phrases like "with Full Name, Reg No, Semester, Section, and Venue Map" or "fields: a, b, c"
  const afterKeyword = prompt.match(
    /(?:fields?\s*(?:in it|are|:)?|with|including|having|columns?\s*:?)\s+([^\n.?!]{6,500})/i
  );
  if (afterKeyword?.[1]) {
    const rawList = afterKeyword[1]
      .replace(/\b(?:should be|must be|is|are)\s+(?:mandatory|required|compulsory|optional).*$/i, '')
      .replace(/\band\b/gi, ',');
    const items = rawList
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 60);
    if (items.length >= 2) return items;
  }

  // 3. Fallback: split comma-separated prompt chunks if user typed raw fields
  const rawParts = prompt
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 50 && s.split(' ').length <= 5);
  if (rawParts.length >= 3) return rawParts;

  return [];
}

function extractMandatoryHints(prompt: string): string[] {
  const hints: string[] = [];
  const patterns = [
    /(?:the\s+)?([a-z0-9 /&-]{2,40}?)\s+(?:field\s+)?(?:should|must|needs to|has to)\s+be\s+(?:mandatory|required|compulsory)/gi,
    /(?:make|keep|set)\s+(?:the\s+)?([a-z0-9 /&-]{2,40}?)\s+(?:mandatory|required|compulsory)/gi,
    /(?:mandatory|required|compulsory)\s*(?:fields?)?\s*[:=-]\s*([a-z0-9 ,/&-]{2,120})/gi,
  ];

  for (const regex of patterns) {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(prompt)) !== null) {
      const captured = (m[1] || '').trim();
      captured
        .split(/[,;&]|\band\b/i)
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length >= 2)
        .forEach((s) => hints.push(s));
    }
  }
  return hints;
}

function inferTitleAndCategory(
  prompt: string,
  deptName: string
): { title: string; category: string } {
  const lower = prompt.toLowerCase();

  if (/\bfyp\b|proposal|defense|thesis/.test(lower)) {
    return { title: 'FYP Proposal & Defense Registration', category: 'Academic' };
  }
  if (/\blab\b|equipment|hardware|requisition|gpu/.test(lower)) {
    return { title: 'Lab Equipment Requisition Form', category: 'Laboratory' };
  }
  if (/\bseminar\b|workshop|conference|webinar|symposium|hackathon/.test(lower)) {
    const topicMatch = prompt.match(/for\s+([A-Za-z0-9 &/-]{3,45}?)(?:\s+with|\s+having|\s+in|\.|,|$)/i);
    const topic = topicMatch?.[1]?.trim();
    return {
      title: topic ? `${topic} Registration Form` : 'Event & Seminar Registration Form',
      category: 'Event Registration',
    };
  }
  if (/\battendance\b|check-?in/.test(lower)) {
    return { title: 'Attendance & Check-In Form', category: 'Attendance' };
  }
  if (/\bfeedback\b|survey|evaluation/.test(lower)) {
    return { title: 'Departmental Feedback Survey', category: 'Feedback' };
  }
  if (/\bscholarship\b|admission|enrollment|internship/.test(lower)) {
    return { title: 'Student Application Form', category: 'Admissions' };
  }

  const forMatch = prompt.match(/(?:form|survey)\s+(?:for|of)\s+([A-Za-z0-9 &/-]{3,45}?)(?:\s+with|\s+having|\.|,|$)/i);
  if (forMatch?.[1]) {
    return { title: `${cleanFieldLabel(forMatch[1])} Form`, category: 'Registration' };
  }

  return {
    title: deptName ? `${deptName} Registration Form` : 'Student Registration Form',
    category: 'Registration',
  };
}

export function parseFormPromptLocally(params: {
  prompt: string;
  deptName?: string;
  universityName?: string;
}): ParsedGeneratedForm {
  const prompt = (params.prompt || '').trim();
  const deptName = params.deptName?.trim() || 'Department';
  const universityName = params.universityName?.trim() || 'Organization';

  const { title, category } = inferTitleAndCategory(prompt, deptName);

  // Extract optional response limit ("max 50", "limit 100", "50 seats")
  const limitMatch = prompt.match(/(?:max(?:imum)?|limit|cap|up to)\s*(?:of\s*)?(\d{1,5})|(\d{1,5})\s*(?:seats?|participants?|responses?|students?)/i);
  const parsedLimit = limitMatch ? Number(limitMatch[1] || limitMatch[2]) : NaN;
  const maxResponses = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : null;

  const explicitTokens = extractExplicitFieldTokens(prompt);
  const mandatoryHints = extractMandatoryHints(prompt);
  const hasExplicitMandatoryRule = mandatoryHints.length > 0;

  let fields: ParsedGeneratedField[] = [];

  if (explicitTokens.length > 0) {
    const seen = new Set<string>();
    fields = explicitTokens
      .map((raw) => cleanFieldLabel(raw))
      .filter((label) => {
        const key = label.toLowerCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((label) => {
        const inferred = inferFieldType(label);
        const lower = label.toLowerCase();
        const matchesMandatoryHint = mandatoryHints.some(
          (hint) => lower.includes(hint) || hint.includes(lower)
        );
        // Always mark Name, Registration No, and Email required by default; also respect any explicit mandatory rule
        const defaultRequired = /\b(name|reg|roll|email)\b/.test(lower);
        const required = matchesMandatoryHint || (hasExplicitMandatoryRule ? defaultRequired : true);
        return {
          label,
          type: inferred.type,
          required,
          placeholder: inferred.placeholder,
          options: inferred.options,
        };
      });
  } else {
    fields = [
      { label: 'Full Name', type: 'text', required: true, placeholder: 'Enter full name' },
      { label: 'Registration No', type: 'text', required: true, placeholder: 'e.g., CS-2026-001' },
      { label: 'Email Address', type: 'email', required: true, placeholder: 'name@example.edu' },
      { label: 'Phone Number', type: 'phone', required: true, placeholder: '+92 300 0000000' },
      {
        label: 'Semester',
        type: 'dropdown',
        required: false,
        placeholder: 'Select semester',
        options: ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'],
      },
    ];
  }

  const deadline = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);

  return {
    title,
    description: `Official ${title.toLowerCase()} managed by ${deptName}, ${universityName}. Please fill in accurate details before the deadline.`,
    category,
    deadline,
    maxResponses,
    venue: deptName,
    fields,
    announcements: {
      formal: `OFFICIAL NOTICE — ${title}\n${deptName}, ${universityName}\nDeadline: ${deadline}\nPlease complete your registration here: {{FORM_URL}}`,
      friendly: `Hi everyone! Registrations for ${title} (${deptName}) are now open. Submit your details here: {{FORM_URL}}`,
      urgent: `REMINDER: Please submit your ${title} entry before ${deadline}. Register now: {{FORM_URL}}`,
    },
    generatedBy: 'local-fallback',
  };
}
