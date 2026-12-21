import { initializeApp, getApps, onLog } from 'firebase/app';
import {
  browserSessionPersistence,
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import {
  disableNetwork,
  enableNetwork,
  getFirestore,
  initializeFirestore,
  setLogLevel as setFirestoreLogLevel,
  type Firestore,
} from 'firebase/firestore';
import {
  isFirestoreQuotaError,
  isFirestoreQuotaPaused,
  subscribeQuotaGuard,
  tripFirestoreQuotaGuard,
} from './utils/firestoreQuotaGuard';

import firebaseAppletConfig from '../firebase-applet-config.json';

type FirebaseAppletConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
  firestoreDatabaseId?: string;
};

const rawAppletConfig = firebaseAppletConfig as FirebaseAppletConfig;
const viteEnv =
  typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env as Record<string, string | undefined>)
    : {};

const envOrConfig = (envKey: string, fallback?: string): string => {
  const envVal = viteEnv[envKey]?.trim();
  return envVal || fallback?.trim() || '';
};

export const FIREBASE_CONFIG = {
  apiKey: envOrConfig('VITE_FIREBASE_API_KEY', rawAppletConfig.apiKey),
  authDomain: envOrConfig('VITE_FIREBASE_AUTH_DOMAIN', rawAppletConfig.authDomain),
  projectId: envOrConfig('VITE_FIREBASE_PROJECT_ID', rawAppletConfig.projectId),
  storageBucket: envOrConfig('VITE_FIREBASE_STORAGE_BUCKET', rawAppletConfig.storageBucket),
  messagingSenderId: envOrConfig(
    'VITE_FIREBASE_MESSAGING_SENDER_ID',
    rawAppletConfig.messagingSenderId
  ),
  appId: envOrConfig('VITE_FIREBASE_APP_ID', rawAppletConfig.appId),
  ...(envOrConfig('VITE_FIREBASE_MEASUREMENT_ID', rawAppletConfig.measurementId)
    ? { measurementId: envOrConfig('VITE_FIREBASE_MEASUREMENT_ID', rawAppletConfig.measurementId) }
    : {}),
} as const;

export const FIREBASE_PROJECT_ID = FIREBASE_CONFIG.projectId;
const FIRESTORE_DATABASE_ID =
  envOrConfig('VITE_FIREBASE_DATABASE_ID', rawAppletConfig.firestoreDatabaseId) || undefined;

const isNewApp = getApps().length === 0;
const app = isNewApp ? initializeApp(FIREBASE_CONFIG) : getApps()[0];

function createResilientFirestore(): Firestore {
  if (isNewApp && typeof window !== 'undefined') {
    try {
      return initializeFirestore(
        app,
        { experimentalAutoDetectLongPolling: true },
        FIRESTORE_DATABASE_ID
      );
    } catch {
      return FIRESTORE_DATABASE_ID ? getFirestore(app, FIRESTORE_DATABASE_ID) : getFirestore(app);
    }
  }
  return FIRESTORE_DATABASE_ID ? getFirestore(app, FIRESTORE_DATABASE_ID) : getFirestore(app);
}

export const isFirestoreConfigured = Boolean(FIREBASE_CONFIG.projectId && FIREBASE_CONFIG.apiKey);
export const db: Firestore | null = isFirestoreConfigured ? createResilientFirestore() : null;
export const auth = getAuth(app);
export const firebaseApp = app;

let firestoreNetworkDisabled = false;
let quotaLogSilencedUntil = 0;

function syncFirestoreNetworkForQuota(paused: boolean): void {
  if (!db) return;
  if (paused && !firestoreNetworkDisabled) {
    firestoreNetworkDisabled = true;
    void disableNetwork(db).catch(() => {});
  } else if (!paused && firestoreNetworkDisabled) {
    firestoreNetworkDisabled = false;
    void enableNetwork(db).catch(() => {});
  }
}

// Enforce tab-session persistence and bind Firestore network circuit breaker
if (typeof window !== 'undefined') {
  void setPersistence(auth, browserSessionPersistence).catch(() => {
    // Non-fatal in restricted storage environments
  });

  if (isFirestoreQuotaPaused()) {
    syncFirestoreNetworkForQuota(true);
  }

  subscribeQuotaGuard((state) => {
    syncFirestoreNetworkForQuota(state.paused);
  });

  // Silence default @firebase/firestore console output and route all Firestore logs through onLog
  // so resource-exhausted / backoff storms immediately pause Firestore networking without console errors
  setFirestoreLogLevel('silent');
  onLog(
    (log) => {
      const text = `${log.message || ''} ${(log.args || []).map((a) => String(a ?? '')).join(' ')}`;
      if (isFirestoreQuotaError(text)) {
        const now = Date.now();
        if (!isFirestoreQuotaPaused(now)) {
          tripFirestoreQuotaGuard(text);
        } else {
          syncFirestoreNetworkForQuota(true);
        }
        if (now > quotaLogSilencedUntil) {
          quotaLogSilencedUntil = now + 60_000;
          console.warn(
            'Firestore daily free-tier quota reached; pausing background cloud sync while local storage stays active.'
          );
        }
        return;
      }
      if (log.type === '@firebase/firestore') {
        if (log.level === 'error') {
          console.error(`[${log.type}] ${log.message}`, ...log.args);
        } else if (log.level === 'warn') {
          console.warn(`[${log.type}] ${log.message}`, ...log.args);
        }
      }
    },
    { level: 'warn' }
  );
}

export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/forms.body',
  'https://www.googleapis.com/auth/forms.responses.readonly',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/contacts',
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.messages.create',
] as const;

export interface GoogleSignInOptions {
  loginHint?: string;
  forceAccountPicker?: boolean;
}

export function buildUnifiedGoogleProvider(opts?: GoogleSignInOptions): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of WORKSPACE_SCOPES) {
    provider.addScope(scope);
  }
  const params: Record<string, string> = {};
  if (opts?.loginHint && opts.loginHint.trim()) {
    params.login_hint = opts.loginHint.trim();
  }
  if (opts?.forceAccountPicker || !opts?.loginHint) {
    params.prompt = 'select_account';
  }
  if (Object.keys(params).length > 0) {
    provider.setCustomParameters(params);
  }
  return provider;
}

export const googleAuthProvider = buildUnifiedGoogleProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  if (isFirestoreQuotaError(error)) {
    tripFirestoreQuotaGuard(error);
    console.warn('Firestore quota pause activated:', errInfo.path || errInfo.operationType);
  } else {
    console.error('Firestore Error: ', JSON.stringify(errInfo));
  }
  throw new Error(JSON.stringify(errInfo));
}

export function formatFirebaseAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: string }).code || '')
      : '';
  switch (code) {
    case 'auth/api-key-not-valid':
    case 'auth/api-key-expired':
    case 'auth/invalid-api-key':
      return 'Firebase API key is invalid or expired for the connected project. Update your real Firebase web config in firebase-applet-config.json (or set VITE_FIREBASE_* environment variables on your host) and redeploy.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password. Please check your credentials and try again.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This account has been disabled by the administrator.';
    case 'auth/too-many-requests':
      return 'Too many failed login attempts. Please wait a few minutes and try again.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled yet for this workspace.';
    case 'auth/network-request-failed':
      return 'Network error. Please check your internet connection and try again.';
    default: {
      const msg = error instanceof Error ? error.message : '';
      if (/api[-_\s]?key[-_\s]?not[-_\s]?valid|api[-_\s]?key[-_\s]?expired/i.test(msg)) {
        return 'Firebase API key is invalid or expired for the connected project. Update your real Firebase web config in firebase-applet-config.json (or set VITE_FIREBASE_* environment variables on your host) and redeploy.';
      }
      return msg || 'Sign-in failed. Please try again.';
    }
  }
}

export async function signInWithFirebaseEmailPassword(
  email: string,
  password: string
): Promise<User> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error(
      'An active internet connection is required to sign in and verify credentials with Firebase.'
    );
  }
  const trimmedEmail = email.trim();
  if (!trimmedEmail || !password) {
    throw new Error('Please enter both your email address and password.');
  }
  try {
    await setPersistence(auth, browserSessionPersistence).catch(() => {});
    const credential = await signInWithEmailAndPassword(auth, trimmedEmail, password);
    return credential.user;
  } catch (error) {
    throw new Error(formatFirebaseAuthError(error));
  }
}

export async function signInWithFirebaseGoogle(
  opts?: GoogleSignInOptions
): Promise<{ user: User; accessToken: string | null }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error(
      'An active internet connection is required to sign in and verify credentials with Firebase.'
    );
  }
  await setPersistence(auth, browserSessionPersistence).catch(() => {});
  const provider = buildUnifiedGoogleProvider(opts);
  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  return {
    user: result.user,
    accessToken: credential?.accessToken ?? null,
  };
}

export async function signOutFirebaseUser(): Promise<void> {
  await firebaseSignOut(auth);
}

