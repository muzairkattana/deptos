/**
 * Pure server-side helpers for AI response JSON extraction, model fallback selection,
 * and strict outbound URL validation (SSRF prevention).
 */

export const GROQ_MODELS = {
  reasoning: 'openai/gpt-oss-120b',
  versatile: 'llama-3.3-70b-versatile',
  fast: 'llama-3.1-8b-instant',
  vision: 'meta-llama/llama-4-scout-17b-16e-instruct',
  visionFallback: 'meta-llama/llama-4-maverick-17b-128e-instruct',
  whisper: 'whisper-large-v3-turbo',
} as const;

export type AiProvider = 'groq' | 'gemini' | 'none';

export function resolveActiveProvider(env: {
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
}): AiProvider {
  if (env.GROQ_API_KEY && env.GROQ_API_KEY.trim().length > 0) return 'groq';
  if (env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 0) return 'gemini';
  return 'none';
}

/**
 * Strips optional <think>...</think> reasoning blocks and markdown code fences
 * before parsing JSON returned by open-weight reasoning models.
 */
export function parseJsonFromModelText<T = Record<string, unknown>>(rawText: string): T {
  let cleaned = (rawText || '').trim();
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  return JSON.parse(cleaned) as T;
}

/**
 * Strictly validates that an outbound Apps Script webhook URL uses HTTPS on
 * script.google.com under /macros/ to prevent SSRF or host-confusion bypasses.
 */
export function isAllowedAppsScriptUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'script.google.com' &&
      parsed.pathname.startsWith('/macros/') &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

/**
 * Strictly validates universal external connector URLs (Webhook / Firebase REST / Supabase REST)
 * to ensure HTTPS only and block loopback, private RFC1918, link-local metadata, and internal hosts.
 */
export function isSafeExternalConnectorUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;

    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
      return false;
    }
    // Block IPv6 literals / loopback
    if (host.includes(':') || host.startsWith('[')) {
      return false;
    }
    // Block IPv4 loopback, private, CGNAT, link-local, metadata, and reserved ranges
    const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4Match) {
      const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
      if (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 0) ||
        (a === 192 && b === 168) ||
        (a === 198 && (b === 18 || b === 19)) ||
        a >= 224
      ) {
        return false;
      }
    }
    // Require at least one dot in public hostname
    return host.includes('.');
  } catch {
    return false;
  }
}

/**
 * Validates allowed image MIME types for multimodal vision requests.
 */
export function sanitizeImageMimeType(mimeType: unknown): string {
  const allowed = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
  if (typeof mimeType === 'string' && allowed.has(mimeType.toLowerCase())) {
    return mimeType.toLowerCase();
  }
  return 'image/jpeg';
}

/**
 * Remaps gateway/availability HTTP status codes (502, 503, 504) to proxy-safe JSON error codes
 * so reverse proxies do not intercept API JSON errors and replace them with an HTML fallback page.
 */
export function sanitizeProxySafeHttpStatus(status: number): number {
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    return 500;
  }
  if (status === 503) return 429;
  if (status === 502 || status === 504) return 500;
  return status;
}

