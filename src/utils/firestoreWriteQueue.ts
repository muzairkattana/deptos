/**
 * Per-document write serialization and concurrent-create recovery for Firestore.
 *
 * Prevents overlapping `getDoc` + `setDoc` writes on the same document path from
 * colliding with immutable `createdAt == existing().createdAt` security rules.
 */

const activeDocQueues = new Map<string, Promise<unknown>>();

export function isPermissionDeniedError(error: unknown): boolean {
  const msg =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'object' && error !== null
        ? JSON.stringify(error)
        : String(error ?? '');
  return /permission[-_\s]?denied|missing or insufficient permissions/i.test(msg);
}

/**
 * Serializes async write operations targeting the same Firestore document path
 * so two writes to `publicForms/{formId}` never interleave their existence check
 * and `setDoc`/`updateDoc` calls.
 */
export function enqueueSerializedDocWrite<T>(
  docPath: string,
  task: () => Promise<T>
): Promise<T> {
  const prev = activeDocQueues.get(docPath) ?? Promise.resolve();
  const next = prev.then(() => task());
  const tracked = next.then(
    () => undefined,
    () => undefined
  );
  const cleanup = tracked.finally(() => {
    if (activeDocQueues.get(docPath) === cleanup) {
      activeDocQueues.delete(docPath);
    }
  });
  activeDocQueues.set(docPath, cleanup);
  return next;
}

/**
 * Safely creates or updates a Firestore document whose security rules enforce
 * immutable `createdAt` on updates (`incoming().createdAt == existing().createdAt`).
 *
 * - Serializes concurrent writes to the same `docPath` within this client.
 * - If `create()` fails with `permission-denied` because another device/tab created
 *   the document in the same millisecond, re-checks existence once and retries with `update()`.
 */
export async function upsertImmutableCreatedAtDoc(params: {
  docPath: string;
  checkExists: () => Promise<boolean>;
  create: () => Promise<void>;
  update: () => Promise<void>;
}): Promise<'created' | 'updated'> {
  return enqueueSerializedDocWrite(params.docPath, async () => {
    const exists = await params.checkExists();
    if (exists) {
      await params.update();
      return 'updated';
    }
    try {
      await params.create();
      return 'created';
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        const existsNow = await params.checkExists().catch(() => false);
        if (existsNow) {
          await params.update();
          return 'updated';
        }
      }
      throw err;
    }
  });
}
