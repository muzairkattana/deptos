export type GeminiChatModelId =
  | 'gemini-4-hydrogen'
  | 'gemini-3.1-flash-lite'
  | 'gemini-4-neon'
  | 'gemini-4-carbon';

export interface GeminiChatModelOption {
  id: GeminiChatModelId;
  label: string;
  badge: string;
  description: string;
  requiresPaidKey?: boolean;
}

export const GEMINI_CHAT_MODELS: GeminiChatModelOption[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    badge: 'General',
    description: 'Balanced intelligence for everyday departmental tasks, drafting, and Q&A.',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite',
    badge: 'Ultra-Fast',
    description: 'Low-latency responses for quick lookups, summaries, and rapid iterations.',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    badge: 'Complex Interactive',
    description: 'Advanced multi-step workflows, STEM analysis, and complex interactive tasks.',
    requiresPaidKey: true,
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    badge: 'Deep Reasoning',
    description: 'Maximum reasoning depth for policy audits, root-cause analysis, and architecture.',
    requiresPaidKey: true,
  },
];

export interface GeminiRolePreset {
  id: string;
  name: string;
  instruction: string;
}

export const GEMINI_CHAT_ROLES: GeminiRolePreset[] = [
  {
    id: 'dept-advisor',
    name: 'Department Operations Advisor',
    instruction:
      'You are the UETMEvents Senior Operations Advisor for a university academic department. Provide clear, practical guidance on event coordination, form workflows, record audits, certificates, and student communications. Support English, Urdu, and Roman Urdu seamlessly.',
  },
  {
    id: 'policy-auditor',
    name: 'Academic Policy & Audit Analyst',
    instruction:
      'You are a meticulous University Academic Policy & Compliance Analyst. Help review registration criteria, detect anomalies, structure accreditation documentation, and produce objective, audit-ready checklists.',
  },
  {
    id: 'notice-writer',
    name: 'Official Notice & Circular Writer',
    instruction:
      'You are an executive university communications specialist. Draft crisp, authoritative official notices, seminar invitations, WhatsApp announcements, and formal departmental letters with polished formatting.',
  },
  {
    id: 'research-architect',
    name: 'Curriculum & STEM Architect',
    instruction:
      'You are an academic curriculum and technical research mentor. Assist faculty and coordinators with lab schedules, FYP rubrics, workshop syllabi, and technical project planning.',
  },
];

export type GeminiLiveVoiceName = 'Zephyr' | 'Puck' | 'Charon' | 'Kore' | 'Fenrir';

export const GEMINI_LIVE_VOICES: Array<{ id: GeminiLiveVoiceName; tone: string }> = [
  { id: 'Zephyr', tone: 'Warm & Clear' },
  { id: 'Puck', tone: 'Upbeat & Conversational' },
  { id: 'Kore', tone: 'Crisp & Professional' },
  { id: 'Charon', tone: 'Deep & Composed' },
  { id: 'Fenrir', tone: 'Energetic & Direct' },
];

export type GeminiImageAspectRatio = '1:1' | '16:9' | '4:3' | '3:4' | '9:16' | '4:1' | '1:4';
export type GeminiImageSize = '1K' | '2K' | '4K';

export const IMAGE_ASPECT_RATIOS: GeminiImageAspectRatio[] = [
  '1:1',
  '16:9',
  '4:3',
  '3:4',
  '9:16',
  '4:1',
  '1:4',
];

export const IMAGE_RESOLUTIONS: GeminiImageSize[] = ['1K', '2K', '4K'];

const VALID_CHAT_MODEL_SET = new Set<string>(GEMINI_CHAT_MODELS.map((m) => m.id));
const VALID_ASPECT_SET = new Set<string>(IMAGE_ASPECT_RATIOS);
const VALID_SIZE_SET = new Set<string>(IMAGE_RESOLUTIONS);
const VALID_VOICE_SET = new Set<string>(GEMINI_LIVE_VOICES.map((v) => v.id));

export function sanitizeChatModel(model: unknown): GeminiChatModelId {
  if (typeof model === 'string' && VALID_CHAT_MODEL_SET.has(model)) {
    return model as GeminiChatModelId;
  }
  return 'gemini-4-hydrogen';
}

export function sanitizeAspectRatio(ratio: unknown): GeminiImageAspectRatio {
  if (typeof ratio === 'string' && VALID_ASPECT_SET.has(ratio)) {
    return ratio as GeminiImageAspectRatio;
  }
  return '1:1';
}

export function sanitizeImageSize(size: unknown): GeminiImageSize {
  if (typeof size === 'string' && VALID_SIZE_SET.has(size)) {
    return size as GeminiImageSize;
  }
  return '1K';
}

export function sanitizeLiveVoice(voice: unknown): GeminiLiveVoiceName {
  if (typeof voice === 'string' && VALID_VOICE_SET.has(voice)) {
    return voice as GeminiLiveVoiceName;
  }
  return 'Zephyr';
}

/**
 * Sanitizes any identifier to strictly match firebase-blueprint.json pattern `^[a-zA-Z0-9_\-]+$`
 * and maxLength 128.
 */
export function sanitizeFirestoreId(raw: string, fallbackPrefix = 'doc'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 120);
  if (cleaned.length >= 1) return cleaned;
  return `${fallbackPrefix}_${Date.now().toString(36)}`;
}

export function truncateString(value: unknown, maxLength: number, fallback = ''): string {
  const str = typeof value === 'string' ? value.trim() : '';
  if (!str) return fallback.slice(0, maxLength);
  return str.slice(0, maxLength);
}

/**
 * Converts Float32 audio samples [-1.0, 1.0] into 16-bit signed little-endian PCM bytes
 * required by Gemini Live API (`audio/pcm;rate=16000`).
 */
export function float32ToInt16PcmBytes(samples: Float32Array): Uint8Array {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(i * 2, int16, true);
  }
  return new Uint8Array(buffer);
}

/**
 * Converts 16-bit signed little-endian PCM bytes from Gemini Live API (24kHz output)
 * into normalized Float32 audio samples [-1.0, 1.0] for Web Audio playback.
 */
export function int16PcmBytesToFloat32(bytes: Uint8Array): Float32Array {
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface GroundingSourceItem {
  title: string;
  uri: string;
  domain: string;
}

/**
 * Extracts deduplicated, safe HTTP/HTTPS web source citations from Gemini
 * `groundingMetadata.groundingChunks`.
 */
export function extractGroundingSources(groundingMetadata: unknown): {
  sources: GroundingSourceItem[];
  searchQueries: string[];
} {
  if (!groundingMetadata || typeof groundingMetadata !== 'object') {
    return { sources: [], searchQueries: [] };
  }
  const meta = groundingMetadata as {
    groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
    webSearchQueries?: unknown[];
  };

  const seen = new Set<string>();
  const sources: GroundingSourceItem[] = [];

  for (const chunk of meta.groundingChunks ?? []) {
    const uri = typeof chunk?.web?.uri === 'string' ? chunk.web.uri.trim() : '';
    if (!uri) continue;
    try {
      const parsed = new URL(uri);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
      if (seen.has(uri)) continue;
      seen.add(uri);
      const domain = parsed.hostname.replace(/^www\./, '');
      const title =
        typeof chunk?.web?.title === 'string' && chunk.web.title.trim()
          ? chunk.web.title.trim().slice(0, 140)
          : domain;
      sources.push({ title, uri, domain });
    } catch {
      // Skip malformed URLs
    }
  }

  const searchQueries = Array.isArray(meta.webSearchQueries)
    ? meta.webSearchQueries
        .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
        .map((q) => q.trim().slice(0, 160))
        .slice(0, 6)
    : [];

  return { sources, searchQueries };
}

/**
 * Safely parses an API response body so HTML error pages (e.g. proxy fallback)
 * produce a clear actionable message instead of `Unexpected token '<'`.
 */
export async function parseSafeJsonResponse<T = Record<string, unknown>>(
  res: Response,
  fallbackError = 'AI server request failed.'
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await res.text().catch(() => '');

  if (contentType.includes('application/json')) {
    try {
      const parsed = JSON.parse(rawText) as T & { error?: string };
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          data: parsed,
          error: parsed.error || `${fallbackError} (HTTP ${res.status})`,
        };
      }
      return { ok: true, status: res.status, data: parsed };
    } catch {
      return {
        ok: false,
        status: res.status,
        data: null,
        error: `Malformed JSON returned by server (HTTP ${res.status}).`,
      };
    }
  }

  if (rawText.trim().toLowerCase().startsWith('<!doctype') || rawText.trim().startsWith('<html')) {
    return {
      ok: false,
      status: res.status,
      data: null,
      error:
        'AI backend endpoint returned HTML instead of JSON. Refresh the preview or ensure the full-stack server is running.',
    };
  }

  return {
    ok: false,
    status: res.status,
    data: null,
    error: rawText.trim().slice(0, 220) || `${fallbackError} (HTTP ${res.status})`,
  };
}

