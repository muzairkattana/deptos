import type {
  AuthUser,
  DeptForm,
  FormRecord,
  WorkspaceAccount,
  WorkspacePersistedData,
  WorkspaceRole,
  WorkspaceSession,
} from '../types';
import {
  createBlankWorkspaceData,
  createEmptyWorkspaceData,
  PRIMARY_WORKSPACE_ID,
  stripLegacySampleData,
} from '../data/seedData';

const DB_NAME = 'OrgOS_IndexedDB_v1';
const DB_VERSION = 1;

const STORE_USERS = 'users';
const STORE_WORKSPACES = 'workspaces';
const STORE_DATA = 'workspace_data';
const STORE_META = 'meta';

let dbPromise: Promise<IDBDatabase> | null = null;

function openOrgDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_USERS)) {
        const userStore = db.createObjectStore(STORE_USERS, { keyPath: 'id' });
        userStore.createIndex('email', 'email', { unique: true });
      }
      if (!db.objectStoreNames.contains(STORE_WORKSPACES)) {
        db.createObjectStore(STORE_WORKSPACES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_DATA)) {
        db.createObjectStore(STORE_DATA, { keyPath: 'workspaceId' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open OrgDB.'));
  });
  return dbPromise;
}

function idbGet<T>(storeName: string, key: IDBValidKey): Promise<T | undefined> {
  return openOrgDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result as T | undefined);
        req.onerror = () => reject(req.error);
      })
  );
}

function idbGetAll<T>(storeName: string): Promise<T[]> {
  return openOrgDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve((req.result as T[]) || []);
        req.onerror = () => reject(req.error);
      })
  );
}

function idbPut<T>(storeName: string, value: T): Promise<void> {
  return openOrgDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        const req = tx.objectStore(storeName).put(value);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      })
  );
}

function idbDelete(storeName: string, key: IDBValidKey): Promise<void> {
  return openOrgDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        const req = tx.objectStore(storeName).delete(key);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      })
  );
}

function randomHex(byteLen = 16): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Cryptographic password / recovery-code hashing via Web Crypto PBKDF2-SHA256.
 */
async function hashSecret(secret: string, saltHex: string): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(saltHex),
      iterations: 60000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return Array.from(new Uint8Array(bits))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const OrgDB = {
  async getActiveSession(): Promise<WorkspaceSession | null> {
    try {
      const record = await idbGet<{ key: string; value: WorkspaceSession }>(
        STORE_META,
        'active_session'
      );
      return record?.value || null;
    } catch {
      return null;
    }
  },

  async setActiveSession(session: WorkspaceSession | null): Promise<void> {
    if (!session) {
      await idbDelete(STORE_META, 'active_session');
      return;
    }
    await idbPut(STORE_META, { key: 'active_session', value: session });
  },

  async listWorkspaces(): Promise<WorkspaceAccount[]> {
    return idbGetAll<WorkspaceAccount>(STORE_WORKSPACES);
  },

  async getWorkspaceData(workspaceId: string): Promise<WorkspacePersistedData | null> {
    const data = await idbGet<WorkspacePersistedData>(STORE_DATA, workspaceId);
    return data ? stripLegacySampleData(data) : null;
  },

  async saveWorkspaceData(data: WorkspacePersistedData): Promise<void> {
    await idbPut(STORE_DATA, { ...data, updatedAt: new Date().toISOString() });
    // Keep workspace directory card metadata in sync
    const ws = await idbGet<WorkspaceAccount>(STORE_WORKSPACES, data.workspaceId);
    if (ws) {
      await idbPut(STORE_WORKSPACES, {
        ...ws,
        name: data.settings.universityName || ws.name,
        departmentName: data.settings.departmentName || ws.departmentName,
      });
    }
  },

  /**
   * Creates a brand-new isolated organization workspace + admin account with salted PBKDF2 credentials.
   * Returns a one-time Recovery Code for Forgot Password resets.
   */
  async registerOrganization(params: {
    fullName: string;
    email: string;
    password: string;
    organizationName: string;
    departmentName: string;
    tagline?: string;
    role?: WorkspaceRole;
  }): Promise<{
    session: WorkspaceSession;
    workspace: WorkspaceAccount;
    data: WorkspacePersistedData;
    recoveryCode: string;
  }> {
    const normalizedEmail = params.email.trim().toLowerCase();
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      throw new Error('Please enter a valid email address.');
    }
    if (!params.password || params.password.length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }
    if (!params.organizationName.trim() || !params.departmentName.trim()) {
      throw new Error('Organization name and department/unit name are required.');
    }

    const existingUsers = await idbGetAll<AuthUser>(STORE_USERS);
    if (existingUsers.some((u) => u.email.toLowerCase() === normalizedEmail)) {
      throw new Error('An account with this email already exists. Please sign in instead.');
    }

    const workspaceId = `ws-${Date.now().toString(36)}-${randomHex(3)}`;
    const userId = `usr-${Date.now().toString(36)}-${randomHex(3)}`;
    const salt = randomHex(16);
    const recoveryCode = `ORG-${randomHex(2).toUpperCase()}-${randomHex(2).toUpperCase()}`;

    const passwordHash = await hashSecret(params.password, salt);
    const recoveryCodeHash = await hashSecret(recoveryCode, salt);
    const now = new Date().toISOString();

    const workspace: WorkspaceAccount = {
      id: workspaceId,
      name: params.organizationName.trim(),
      departmentName: params.departmentName.trim(),
      ownerEmail: normalizedEmail,
      createdAt: now,
    };

    const user: AuthUser = {
      id: userId,
      fullName: params.fullName.trim() || 'Administrator',
      email: normalizedEmail,
      passwordHash,
      passwordSalt: salt,
      recoveryCodeHash,
      workspaceId,
      role: params.role || 'Admin',
      createdAt: now,
    };

    const data = createBlankWorkspaceData(workspaceId, {
      universityName: workspace.name,
      departmentName: workspace.departmentName,
      adminName: user.fullName,
      adminEmail: normalizedEmail,
      tagline: params.tagline,
    });

    await idbPut(STORE_WORKSPACES, workspace);
    await idbPut(STORE_USERS, user);
    await idbPut(STORE_DATA, data);

    const session: WorkspaceSession = {
      userId: user.id,
      workspaceId,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      signedInAt: now,
    };
    await this.setActiveSession(session);

    return { session, workspace, data, recoveryCode };
  },

  async login(email: string, password: string): Promise<{
    session: WorkspaceSession;
    data: WorkspacePersistedData;
  }> {
    const normalizedEmail = email.trim().toLowerCase();
    const users = await idbGetAll<AuthUser>(STORE_USERS);
    const user = users.find((u) => u.email.toLowerCase() === normalizedEmail);
    if (!user) {
      throw new Error('No workspace account found for that email.');
    }
    const candidateHash = await hashSecret(password, user.passwordSalt);
    if (candidateHash !== user.passwordHash) {
      throw new Error('Incorrect password. Try again or use Forgot Password.');
    }

    const data = await this.getWorkspaceData(user.workspaceId);
    if (!data) {
      throw new Error('Workspace storage could not be found.');
    }

    const session: WorkspaceSession = {
      userId: user.id,
      workspaceId: user.workspaceId,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      signedInAt: new Date().toISOString(),
    };
    await this.setActiveSession(session);
    return { session, data };
  },

  async resetPasswordWithRecoveryCode(
    email: string,
    recoveryCode: string,
    newPassword: string
  ): Promise<void> {
    const normalizedEmail = email.trim().toLowerCase();
    if (newPassword.length < 6) {
      throw new Error('New password must be at least 6 characters.');
    }
    const users = await idbGetAll<AuthUser>(STORE_USERS);
    const user = users.find((u) => u.email.toLowerCase() === normalizedEmail);
    if (!user) {
      throw new Error('No account found for that email.');
    }
    const candidateRecHash = await hashSecret(recoveryCode.trim().toUpperCase(), user.passwordSalt);
    if (candidateRecHash !== user.recoveryCodeHash) {
      throw new Error('Invalid recovery code.');
    }

    const nextSalt = randomHex(16);
    const nextPasswordHash = await hashSecret(newPassword, nextSalt);
    const nextRecoveryHash = await hashSecret(recoveryCode.trim().toUpperCase(), nextSalt);
    await idbPut(STORE_USERS, {
      ...user,
      passwordSalt: nextSalt,
      passwordHash: nextPasswordHash,
      recoveryCodeHash: nextRecoveryHash,
    });
  },

  /**
   * Launches or resumes the clean production workspace (zero dummy data).
   */
  async enterPrimaryWorkspace(): Promise<{
    session: WorkspaceSession;
    data: WorkspacePersistedData;
  }> {
    let data = await this.getWorkspaceData(PRIMARY_WORKSPACE_ID);
    if (!data) {
      data = createEmptyWorkspaceData(PRIMARY_WORKSPACE_ID);
      const ws: WorkspaceAccount = {
        id: PRIMARY_WORKSPACE_ID,
        name: data.settings.universityName,
        departmentName: data.settings.departmentName,
        ownerEmail: '',
        createdAt: new Date().toISOString(),
      };
      await idbPut(STORE_WORKSPACES, ws);
      await idbPut(STORE_DATA, data);
    }

    const session: WorkspaceSession = {
      userId: 'admin-primary',
      workspaceId: PRIMARY_WORKSPACE_ID,
      email: '',
      fullName: data.settings.adminName,
      role: 'Admin',
      signedInAt: new Date().toISOString(),
    };
    await this.setActiveSession(session);
    return { session, data };
  },

  async enterDemoWorkspace(): Promise<{
    session: WorkspaceSession;
    data: WorkspacePersistedData;
  }> {
    return this.enterPrimaryWorkspace();
  },

  /**
   * Resolves a public shareable link (?form=<id> or ?verify=<recordId>) across stored workspaces
   * so participants opening a shared URL see the correct organization's branding and form.
   */
  async findPublicFormAcrossWorkspaces(
    formId: string,
    preferredWorkspaceId?: string
  ): Promise<{ workspaceData: WorkspacePersistedData; form: DeptForm } | null> {
    if (preferredWorkspaceId) {
      const pref = await this.getWorkspaceData(preferredWorkspaceId);
      const hit = pref?.forms.find((f) => f.id === formId);
      if (pref && hit) return { workspaceData: pref, form: hit };
    }
    const all = await idbGetAll<WorkspacePersistedData>(STORE_DATA);
    for (const wsData of all) {
      const hit = wsData.forms.find((f) => f.id === formId);
      if (hit) return { workspaceData: wsData, form: hit };
    }
    return null;
  },

  async findVerificationRecordAcrossWorkspaces(
    recordId: string,
    preferredWorkspaceId?: string
  ): Promise<{ workspaceData: WorkspacePersistedData; record: FormRecord; form: DeptForm } | null> {
    const check = (wsData: WorkspacePersistedData | null) => {
      if (!wsData) return null;
      const record = wsData.records.find((r) => r.id === recordId);
      if (!record) return null;
      const form = wsData.forms.find((f) => f.id === record.formId);
      if (!form) return null;
      return { workspaceData: wsData, record, form };
    };

    if (preferredWorkspaceId) {
      const hit = check(await this.getWorkspaceData(preferredWorkspaceId));
      if (hit) return hit;
    }
    const all = await idbGetAll<WorkspacePersistedData>(STORE_DATA);
    for (const wsData of all) {
      const hit = check(wsData);
      if (hit) return hit;
    }
    return null;
  },

  async listAllWorkspaceData(): Promise<WorkspacePersistedData[]> {
    try {
      return await idbGetAll<WorkspacePersistedData>(STORE_DATA);
    } catch {
      return [];
    }
  },
};
