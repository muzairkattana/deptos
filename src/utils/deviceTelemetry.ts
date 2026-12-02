import type {
  StaffAccount,
  StaffActiveDevice,
  StaffDeviceTelemetry,
  StaffDeviceType,
} from '../types';
import { normalizeStaffUsername } from './staffRoles';

export const LOCAL_ACTIVE_DEVICES_KEY = 'deptos_active_staff_devices_v1';
export const LOCAL_REVOKED_DEVICES_KEY = 'deptos_revoked_staff_devices_v1';

/** Default active device freshness window (20 minutes without heartbeat = stale) */
export const DEVICE_STALE_WINDOW_MS = 20 * 60 * 1000;

export interface ParsedDeviceUA {
  deviceType: StaffDeviceType;
  deviceLabel: string;
  osName: string;
  browserName: string;
  browserVersion?: string;
}

export function sanitizeTelemetryText(
  value: unknown,
  maxLength = 120,
  fallback = ''
): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLength);
}

export function sanitizeBatteryLevel(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

export function sanitizeBatteryCharging(value: unknown): boolean | null {
  if (value === true || value === 'true' || value === '1') return true;
  if (value === false || value === 'false' || value === '0') return false;
  return null;
}

export function normalizeIpAddress(raw: unknown): string {
  const clean = sanitizeTelemetryText(raw, 80, '');
  if (!clean) return 'Unknown';
  const first = clean.split(',')[0]?.trim() || clean;
  if (first.startsWith('::ffff:')) {
    return first.slice(7);
  }
  if (first === '::1') {
    return '127.0.0.1';
  }
  return first;
}

export function parseDeviceFromUserAgent(uaRaw: string): ParsedDeviceUA {
  const ua = typeof uaRaw === 'string' ? uaRaw : '';
  const lower = ua.toLowerCase();

  // Browser detection (order matters: Edge/Opera/Samsung before Chrome, Chrome before Safari)
  let browserName = 'Browser';
  let browserVersion = '';
  if (/edg\/|edga\/|edgios\//i.test(ua)) {
    browserName = 'Edge';
    browserVersion = ua.match(/(?:edg|edga|edgios)\/([\d.]+)/i)?.[1] || '';
  } else if (/opr\/|opera/i.test(ua)) {
    browserName = 'Opera';
    browserVersion = ua.match(/(?:opr|opera)\/([\d.]+)/i)?.[1] || '';
  } else if (/samsungbrowser\//i.test(ua)) {
    browserName = 'Samsung Internet';
    browserVersion = ua.match(/samsungbrowser\/([\d.]+)/i)?.[1] || '';
  } else if (/firefox\/|fxios\//i.test(ua)) {
    browserName = 'Firefox';
    browserVersion = ua.match(/(?:firefox|fxios)\/([\d.]+)/i)?.[1] || '';
  } else if (/chrome\/|crios\//i.test(ua)) {
    browserName = 'Chrome';
    browserVersion = ua.match(/(?:chrome|crios)\/([\d.]+)/i)?.[1] || '';
  } else if (/safari\//i.test(ua) && !/chrome|crios|android/i.test(ua)) {
    browserName = 'Safari';
    browserVersion = ua.match(/version\/([\d.]+)/i)?.[1] || '';
  }
  const shortBrowserVersion = browserVersion ? browserVersion.split('.').slice(0, 2).join('.') : undefined;

  // OS & device type detection
  let deviceType: StaffDeviceType = 'desktop';
  let osName = 'Unknown OS';
  let deviceLabel = 'Desktop Device';

  if (/ipad/i.test(ua) || (/macintosh/i.test(ua) && /mobile/i.test(ua))) {
    deviceType = 'tablet';
    const verMatch = ua.match(/OS (\d+[_\d]*)/i);
    osName = verMatch ? `iPadOS ${verMatch[1].replace(/_/g, '.')}` : 'iPadOS';
    deviceLabel = 'iPad';
  } else if (/iphone/i.test(ua)) {
    deviceType = 'mobile';
    const verMatch = ua.match(/iPhone OS (\d+[_\d]*)/i);
    osName = verMatch ? `iOS ${verMatch[1].replace(/_/g, '.')}` : 'iOS';
    deviceLabel = 'iPhone';
  } else if (/android/i.test(ua)) {
    const verMatch = ua.match(/Android\s+([0-9.]+)/i);
    osName = verMatch ? `Android ${verMatch[1]}` : 'Android';
    const isMobile = /mobile/i.test(ua);
    deviceType = isMobile ? 'mobile' : 'tablet';

    // Try extracting Android hardware model when present (skip generic "K" from reduced UA)
    const modelMatch = ua.match(/Android[^;]*;\s*([^;)]+?)\s*(?:Build\/|\))/i);
    const candidateModel = modelMatch?.[1]?.trim() || '';
    const isGenericModel =
      !candidateModel ||
      candidateModel === 'K' ||
      /^wv$/i.test(candidateModel) ||
      /^linux$/i.test(candidateModel) ||
      /^mobile$/i.test(candidateModel);

    if (!isGenericModel && candidateModel.length >= 3 && candidateModel.length <= 40) {
      deviceLabel = candidateModel;
    } else {
      deviceLabel = deviceType === 'mobile' ? 'Android Phone' : 'Android Tablet';
    }
  } else if (/windows nt/i.test(ua)) {
    deviceType = 'desktop';
    osName = /windows nt 10\.0/i.test(ua) ? 'Windows 10/11' : 'Windows';
    deviceLabel = 'Windows PC';
  } else if (/mac os x|macintosh/i.test(ua)) {
    deviceType = 'desktop';
    const verMatch = ua.match(/Mac OS X (\d+[_\d]*)/i);
    osName = verMatch ? `macOS ${verMatch[1].replace(/_/g, '.')}` : 'macOS';
    deviceLabel = 'Mac';
  } else if (/cros/i.test(lower)) {
    deviceType = 'desktop';
    osName = 'ChromeOS';
    deviceLabel = 'Chromebook';
  } else if (/linux/i.test(lower)) {
    deviceType = 'desktop';
    osName = 'Linux';
    deviceLabel = 'Linux PC';
  }

  return {
    deviceType,
    deviceLabel,
    osName,
    browserName,
    browserVersion: shortBrowserVersion,
  };
}

export function generateStaffSessionId(): string {
  const bytes = new Uint8Array(10);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `sess_${hex}`;
}

export function isSessionRevoked(params: {
  sessionId?: string;
  signedInAt?: string;
  revokedSessionIds?: string[];
  revokedBeforeIso?: string;
}): boolean {
  const sid = (params.sessionId || '').trim();
  if (sid && Array.isArray(params.revokedSessionIds) && params.revokedSessionIds.includes(sid)) {
    return true;
  }
  if (params.revokedBeforeIso && params.signedInAt) {
    const revokedMs = new Date(params.revokedBeforeIso).getTime();
    const signedMs = new Date(params.signedInAt).getTime();
    if (Number.isFinite(revokedMs) && Number.isFinite(signedMs) && signedMs <= revokedMs) {
      return true;
    }
  }
  return false;
}

export interface MergeDevicesOptions {
  nowMs?: number;
  staleWindowMs?: number;
  revokedSessionIds?: Set<string> | string[];
  revokedBeforeByStaff?: Record<string, string>;
}

/**
 * Merges active staff device records from Express server, Cloud Firestore heartbeats,
 * and local browser fallback into a single deduplicated list sorted by most recent heartbeat.
 */
export function mergeActiveStaffDevices(
  sources: StaffActiveDevice[][],
  options: MergeDevicesOptions = {}
): StaffActiveDevice[] {
  const nowMs = options.nowMs ?? Date.now();
  const staleWindowMs = options.staleWindowMs ?? DEVICE_STALE_WINDOW_MS;
  const revokedSet =
    options.revokedSessionIds instanceof Set
      ? options.revokedSessionIds
      : new Set(options.revokedSessionIds || []);
  const revokedBeforeMap = options.revokedBeforeByStaff || {};

  const bySession = new Map<string, StaffActiveDevice>();

  for (const list of sources) {
    if (!Array.isArray(list)) continue;
    for (const dev of list) {
      if (!dev || !dev.sessionId) continue;
      const existing = bySession.get(dev.sessionId);
      if (!existing) {
        bySession.set(dev.sessionId, { ...dev });
        continue;
      }

      const existingMs = new Date(existing.lastSeenAt || existing.signedInAt || 0).getTime();
      const incomingMs = new Date(dev.lastSeenAt || dev.signedInAt || 0).getTime();

      // If either record explicitly marked offline and is newer or equal, keep offline status
      if (incomingMs >= existingMs) {
        bySession.set(dev.sessionId, {
          ...existing,
          ...dev,
          // Preserve real IP or battery if newer record lacked it
          ipAddress:
            dev.ipAddress && dev.ipAddress !== 'Unknown'
              ? dev.ipAddress
              : existing.ipAddress,
          batteryLevel:
            dev.batteryLevel !== null && dev.batteryLevel !== undefined
              ? dev.batteryLevel
              : existing.batteryLevel,
          batteryCharging:
            dev.batteryCharging !== null && dev.batteryCharging !== undefined
              ? dev.batteryCharging
              : existing.batteryCharging,
        });
      } else {
        // Fill missing IP/battery from older source if missing on newer
        bySession.set(dev.sessionId, {
          ...existing,
          ipAddress:
            existing.ipAddress && existing.ipAddress !== 'Unknown'
              ? existing.ipAddress
              : dev.ipAddress,
          batteryLevel:
            existing.batteryLevel !== null && existing.batteryLevel !== undefined
              ? existing.batteryLevel
              : dev.batteryLevel,
          batteryCharging:
            existing.batteryCharging !== null && existing.batteryCharging !== undefined
              ? existing.batteryCharging
              : dev.batteryCharging,
        });
      }
    }
  }

  const active: StaffActiveDevice[] = [];
  for (const dev of bySession.values()) {
    if (dev.status === 'offline') continue;
    if (revokedSet.has(dev.sessionId)) continue;

    const normUser = normalizeStaffUsername(dev.staffUsername || '');
    const revokedBefore =
      revokedBeforeMap[dev.staffId] || (normUser ? revokedBeforeMap[normUser] : undefined);
    if (
      isSessionRevoked({
        sessionId: dev.sessionId,
        signedInAt: dev.signedInAt,
        revokedBeforeIso: revokedBefore,
      })
    ) {
      continue;
    }

    const lastSeenMs = new Date(dev.lastSeenAt || dev.signedInAt || 0).getTime();
    if (Number.isFinite(lastSeenMs) && nowMs - lastSeenMs > staleWindowMs) {
      continue;
    }

    active.push(dev);
  }

  return active.sort(
    (a, b) =>
      new Date(b.lastSeenAt || b.signedInAt).getTime() -
      new Date(a.lastSeenAt || a.signedInAt).getTime()
  );
}

export function getDevicesForStaffAccount(
  devices: StaffActiveDevice[],
  account: Pick<StaffAccount, 'id' | 'username'>
): StaffActiveDevice[] {
  const normUser = normalizeStaffUsername(account.username);
  return devices.filter(
    (d) =>
      d.staffId === account.id ||
      (normUser && normalizeStaffUsername(d.staffUsername) === normUser)
  );
}

export function formatRelativeSeen(iso: string, nowMs = Date.now()): string {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return 'Active';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 15) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ago`;
}

// ---------------------------------------------------------------------------
// Browser Live Telemetry Collector (Real Battery, Network, Screen, Server IP)
// ---------------------------------------------------------------------------

interface NavigatorBatteryManager {
  level: number;
  charging: boolean;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

interface NavigatorConnectionInfo {
  effectiveType?: string;
  type?: string;
  downlink?: number;
  rtt?: number;
}

let cachedClientIp: string | null = null;

export async function fetchClientIpAddress(): Promise<string> {
  if (cachedClientIp) return cachedClientIp;
  if (typeof window === 'undefined' || typeof fetch !== 'function') return 'Unknown';
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch('/api/client-device-info', {
      signal: controller.signal,
      cache: 'no-store',
    });
    if (res.ok) {
      const json = (await res.json()) as { ipAddress?: string };
      const normalized = normalizeIpAddress(json.ipAddress);
      if (normalized && normalized !== 'Unknown') {
        cachedClientIp = normalized;
        return normalized;
      }
    }
  } catch {
    // Non-blocking fallback
  } finally {
    window.clearTimeout(timeout);
  }
  return 'Unknown';
}

export async function readBrowserBatteryInfo(): Promise<{
  batteryLevel: number | null;
  batteryCharging: boolean | null;
}> {
  if (typeof navigator === 'undefined') {
    return { batteryLevel: null, batteryCharging: null };
  }
  const nav = navigator as Navigator & {
    getBattery?: () => Promise<NavigatorBatteryManager>;
  };
  if (typeof nav.getBattery !== 'function') {
    return { batteryLevel: null, batteryCharging: null };
  }
  try {
    const battery = await nav.getBattery();
    const pct =
      typeof battery.level === 'number' && Number.isFinite(battery.level)
        ? Math.max(0, Math.min(100, Math.round(battery.level * 100)))
        : null;
    const charging = typeof battery.charging === 'boolean' ? battery.charging : null;
    return { batteryLevel: pct, batteryCharging: charging };
  } catch {
    return { batteryLevel: null, batteryCharging: null };
  }
}

export async function collectCurrentDeviceTelemetry(
  knownIp?: string
): Promise<StaffDeviceTelemetry> {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const parsed = parseDeviceFromUserAgent(ua);
  const [battery, ip] = await Promise.all([
    readBrowserBatteryInfo(),
    knownIp && knownIp !== 'Unknown' ? Promise.resolve(knownIp) : fetchClientIpAddress(),
  ]);

  let networkType = '';
  let networkDownlinkMbps: number | null = null;
  let networkRttMs: number | null = null;
  if (typeof navigator !== 'undefined') {
    const conn = (navigator as Navigator & { connection?: NavigatorConnectionInfo }).connection;
    if (conn) {
      const rawType = conn.type && conn.type !== 'unknown' ? conn.type : conn.effectiveType;
      if (rawType) {
        networkType = rawType.toUpperCase();
      }
      if (typeof conn.downlink === 'number' && Number.isFinite(conn.downlink) && conn.downlink > 0) {
        networkDownlinkMbps = Math.round(conn.downlink * 10) / 10;
      }
      if (typeof conn.rtt === 'number' && Number.isFinite(conn.rtt) && conn.rtt >= 0) {
        networkRttMs = Math.round(conn.rtt);
      }
    }
  }

  let screenResolution = '';
  let physicalScreen = '';
  let orientation = '';
  if (typeof window !== 'undefined' && window.screen) {
    const vw = window.innerWidth || window.screen.width;
    const vh = window.innerHeight || window.screen.height;
    if (vw && vh) {
      screenResolution = `${Math.round(vw)}×${Math.round(vh)}`;
      orientation = vw >= vh ? 'Landscape' : 'Portrait';
    }
    const sw = window.screen.width;
    const sh = window.screen.height;
    const dpr = typeof window.devicePixelRatio === 'number' && Number.isFinite(window.devicePixelRatio)
      ? Math.round(window.devicePixelRatio * 100) / 100
      : 1;
    if (sw && sh) {
      physicalScreen = dpr > 1 ? `${Math.round(sw)}×${Math.round(sh)} @${dpr}x` : `${Math.round(sw)}×${Math.round(sh)}`;
    }
  }

  let timezone = '';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    timezone = '';
  }

  const language = typeof navigator !== 'undefined' ? navigator.language || '' : '';
  const platform = typeof navigator !== 'undefined' ? navigator.platform || '' : '';
  const onlineStatus = typeof navigator !== 'undefined' ? Boolean(navigator.onLine) : true;
  const cpuCores =
    typeof navigator !== 'undefined' &&
    typeof navigator.hardwareConcurrency === 'number' &&
    navigator.hardwareConcurrency > 0
      ? Math.round(navigator.hardwareConcurrency)
      : null;
  const rawMemory =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
      : undefined;
  const deviceMemoryGb =
    typeof rawMemory === 'number' && Number.isFinite(rawMemory) && rawMemory > 0
      ? rawMemory
      : null;
  const touchPoints =
    typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number'
      ? Math.max(0, Math.round(navigator.maxTouchPoints))
      : 0;
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)').matches ||
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
  const appMode: 'PWA Installed' | 'Web Browser' = isStandalone ? 'PWA Installed' : 'Web Browser';

  return {
    deviceLabel: parsed.deviceLabel,
    deviceType: parsed.deviceType,
    osName: parsed.osName,
    browserName: parsed.browserName,
    browserVersion: parsed.browserVersion,
    ipAddress: normalizeIpAddress(ip),
    batteryLevel: battery.batteryLevel,
    batteryCharging: battery.batteryCharging,
    networkType: sanitizeTelemetryText(networkType, 24) || undefined,
    networkDownlinkMbps,
    networkRttMs,
    onlineStatus,
    screenResolution: sanitizeTelemetryText(screenResolution, 32) || undefined,
    physicalScreen: sanitizeTelemetryText(physicalScreen, 36) || undefined,
    orientation: sanitizeTelemetryText(orientation, 16) || undefined,
    cpuCores,
    deviceMemoryGb,
    touchPoints,
    appMode,
    timezone: sanitizeTelemetryText(timezone, 64) || undefined,
    language: sanitizeTelemetryText(language, 24) || undefined,
    platform: sanitizeTelemetryText(platform, 48) || undefined,
    userAgent: sanitizeTelemetryText(ua, 240) || undefined,
  };
}

// ---------------------------------------------------------------------------
// Same-Browser Local Registry (Instant multi-tab / offline / ?autostart sync)
// ---------------------------------------------------------------------------

interface LocalRevocationState {
  revokedSessionIds: string[];
  revokedBeforeByStaff: Record<string, string>;
}

export function readLocalActiveDevices(): StaffActiveDevice[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_ACTIVE_DEVICES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StaffActiveDevice[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalActiveDevice(device: StaffActiveDevice): void {
  if (typeof window === 'undefined' || !device.sessionId) return;
  try {
    const current = readLocalActiveDevices().filter((d) => d.sessionId !== device.sessionId);
    const next = [{ ...device, source: 'local' as const }, ...current].slice(0, 60);
    window.localStorage.setItem(LOCAL_ACTIVE_DEVICES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

export function removeLocalActiveDevice(sessionId: string): void {
  if (typeof window === 'undefined' || !sessionId) return;
  try {
    const next = readLocalActiveDevices().filter((d) => d.sessionId !== sessionId);
    window.localStorage.setItem(LOCAL_ACTIVE_DEVICES_KEY, JSON.stringify(next));
  } catch {
    // Ignore
  }
}

export function readLocalRevocationState(): LocalRevocationState {
  if (typeof window === 'undefined') {
    return { revokedSessionIds: [], revokedBeforeByStaff: {} };
  }
  try {
    const raw = window.localStorage.getItem(LOCAL_REVOKED_DEVICES_KEY);
    if (!raw) return { revokedSessionIds: [], revokedBeforeByStaff: {} };
    const parsed = JSON.parse(raw) as Partial<LocalRevocationState>;
    return {
      revokedSessionIds: Array.isArray(parsed.revokedSessionIds)
        ? parsed.revokedSessionIds.filter((s): s is string => typeof s === 'string')
        : [],
      revokedBeforeByStaff:
        parsed.revokedBeforeByStaff && typeof parsed.revokedBeforeByStaff === 'object'
          ? (parsed.revokedBeforeByStaff as Record<string, string>)
          : {},
    };
  } catch {
    return { revokedSessionIds: [], revokedBeforeByStaff: {} };
  }
}

export function markLocalSessionRevoked(sessionId: string): void {
  if (typeof window === 'undefined' || !sessionId) return;
  try {
    const state = readLocalRevocationState();
    const nextIds = Array.from(new Set([sessionId, ...state.revokedSessionIds])).slice(0, 80);
    window.localStorage.setItem(
      LOCAL_REVOKED_DEVICES_KEY,
      JSON.stringify({ ...state, revokedSessionIds: nextIds })
    );
    removeLocalActiveDevice(sessionId);
  } catch {
    // Ignore
  }
}

export function markLocalAllSessionsRevokedForStaff(
  staffId: string,
  username: string,
  revokedBeforeIso: string
): void {
  if (typeof window === 'undefined') return;
  try {
    const state = readLocalRevocationState();
    const normUser = normalizeStaffUsername(username);
    const nextMap = { ...state.revokedBeforeByStaff };
    if (staffId) nextMap[staffId] = revokedBeforeIso;
    if (normUser) nextMap[normUser] = revokedBeforeIso;
    window.localStorage.setItem(
      LOCAL_REVOKED_DEVICES_KEY,
      JSON.stringify({ ...state, revokedBeforeByStaff: nextMap })
    );
    const remaining = readLocalActiveDevices().filter(
      (d) =>
        d.staffId !== staffId &&
        (!normUser || normalizeStaffUsername(d.staffUsername) !== normUser)
    );
    window.localStorage.setItem(LOCAL_ACTIVE_DEVICES_KEY, JSON.stringify(remaining));
  } catch {
    // Ignore
  }
}

export function isSessionLocallyRevoked(
  sessionId: string | undefined,
  staffId: string,
  username: string,
  signedInAt: string
): boolean {
  const state = readLocalRevocationState();
  const normUser = normalizeStaffUsername(username);
  const revokedBefore =
    state.revokedBeforeByStaff[staffId] ||
    (normUser ? state.revokedBeforeByStaff[normUser] : undefined);
  return isSessionRevoked({
    sessionId,
    signedInAt,
    revokedSessionIds: state.revokedSessionIds,
    revokedBeforeIso: revokedBefore,
  });
}
