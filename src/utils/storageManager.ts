export interface StorageBucketInfo {
  id: 'local_cache' | 'email_inbox' | 'activity_logs' | 'cert_cache' | 'offline_queue';
  label: string;
  description: string;
  bytes: number;
  itemCount: number;
}

export interface StorageUsageSnapshot {
  totalLocalBytes: number;
  estimatedQuotaBytes: number | null;
  estimatedUsageBytes: number | null;
  buckets: StorageBucketInfo[];
}

export function formatStorageBytes(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) return `${Math.round(safe)} B`;
  const kb = safe / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 100 ? 0 : 2)} MB`;
}

function measureStringBytes(value: string): number {
  return value.length * 2;
}

/**
 * Computes a categorized breakdown of browser localStorage usage across DeptOS buckets
 * so admins can safely clear logs, email inbox history, temporary caches, or offline queues
 * without ever touching forms or student registration records.
 */
export function inspectLocalStorageBuckets(params: {
  emailThreadsCount: number;
  activityLogsCount: number;
  offlineQueueCount: number;
}): StorageUsageSnapshot {
  let emailBytes = 0;
  let logBytes = 0;
  let certCacheBytes = 0;
  let certCacheKeys = 0;
  let queueBytes = 0;
  let otherCacheBytes = 0;
  let otherCacheKeys = 0;

  if (typeof window !== 'undefined') {
    try {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (!key) continue;
        const val = window.localStorage.getItem(key) || '';
        const size = measureStringBytes(key) + measureStringBytes(val);

        if (key.startsWith('deptos_form_emails_')) {
          emailBytes += size;
        } else if (
          key.startsWith('deptos_staff_audit') ||
          key.startsWith('deptos_active_devices') ||
          key.startsWith('deptos_revoked_')
        ) {
          logBytes += size;
        } else if (
          key.includes('cert') ||
          key.includes('short_link') ||
          key.includes('recent_search') ||
          key.startsWith('deptos_notif_state_')
        ) {
          certCacheBytes += size;
          certCacheKeys += 1;
        } else if (key.includes('offline_checkin') || key.includes('offline_queue')) {
          queueBytes += size;
        } else {
          otherCacheBytes += size;
          otherCacheKeys += 1;
        }
      }
    } catch {
      // Ignore storage access errors in private contexts
    }
  }

  const buckets: StorageBucketInfo[] = [
    {
      id: 'activity_logs',
      label: 'Activity & Device Logs',
      description: 'Portal audit history, check-in actions, and active device heartbeats.',
      bytes: logBytes,
      itemCount: params.activityLogsCount,
    },
    {
      id: 'email_inbox',
      label: 'Email & Student Query Inbox',
      description: 'Sent broadcast logs, query portal messages, and reply threads.',
      bytes: emailBytes,
      itemCount: params.emailThreadsCount,
    },
    {
      id: 'cert_cache',
      label: 'Temporary Cache & Search History',
      description: 'Short-link cache, notification history, and recent search queries.',
      bytes: certCacheBytes,
      itemCount: certCacheKeys,
    },
    {
      id: 'offline_queue',
      label: 'Offline Gate Check-In Queue',
      description: 'Pending attendance check-ins waiting for Wi-Fi sync.',
      bytes: queueBytes,
      itemCount: params.offlineQueueCount,
    },
    {
      id: 'local_cache',
      label: 'Workspace Preferences & Session Metadata',
      description: 'Saved form selection, query contacts, and UI state.',
      bytes: otherCacheBytes,
      itemCount: otherCacheKeys,
    },
  ];

  const totalLocalBytes = buckets.reduce((sum, b) => sum + b.bytes, 0);

  return {
    totalLocalBytes,
    estimatedQuotaBytes: null,
    estimatedUsageBytes: null,
    buckets,
  };
}

/**
 * Clears safe non-destructive caches (short-link cache, recent searches, notification read history)
 * while preserving all forms, student records, branding, and credentials.
 */
export function clearSafeTemporaryCaches(): number {
  if (typeof window === 'undefined') return 0;
  const keysToRemove: string[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      if (
        key.includes('short_link') ||
        key.includes('recent_search') ||
        key.startsWith('deptos_notif_state_') ||
        key.includes('cert_preview_cache')
      ) {
        keysToRemove.push(key);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    return 0;
  }
  return keysToRemove.length;
}
