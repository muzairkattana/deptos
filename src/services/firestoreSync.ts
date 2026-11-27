import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { DeptForm, FormRecord } from '../types';
import {
  sanitizeAspectRatio,
  sanitizeChatModel,
  sanitizeFirestoreId,
  sanitizeImageSize,
  truncateString,
  type GeminiChatModelId,
  type GeminiImageAspectRatio,
  type GeminiImageSize,
} from '../utils/geminiStudioHelpers';

export interface CloudChatThreadDoc {
  id: string;
  ownerId: string;
  threadId: string;
  title: string;
  model: GeminiChatModelId;
  roleName: string;
  systemInstruction?: string;
  messageCount: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CloudChatMessageDoc {
  id: string;
  ownerId: string;
  threadId: string;
  role: 'user' | 'assistant';
  text: string;
  model?: string;
  createdAt?: unknown;
}

export interface CloudImageCreationDoc {
  id: string;
  ownerId: string;
  creationId: string;
  prompt: string;
  mode: 'create' | 'edit';
  model: string;
  aspectRatio: GeminiImageAspectRatio;
  imageSize: GeminiImageSize;
  caption?: string;
  createdAt?: unknown;
}

/**
 * Syncs the authenticated Firebase user's public workspace profile and isolated private PII doc.
 */
export async function syncUserProfileToFirestore(
  user: User,
  departmentName: string,
  universityName: string
): Promise<void> {
  const uid = sanitizeFirestoreId(user.uid, 'user');
  const profilePath = `users/${uid}`;
  const privatePath = `users/${uid}/private/info`;

  try {
    const profileRef = doc(db, 'users', uid);
    const existingSnap = await getDoc(profileRef);
    const displayName = truncateString(user.displayName || user.email?.split('@')[0] || 'Admin', 120, 'Admin');
    const photoUrl = truncateString(user.photoURL || '', 1000);
    const dept = truncateString(departmentName, 160);
    const uni = truncateString(universityName, 160);

    if (existingSnap.exists()) {
      await updateDoc(profileRef, {
        displayName,
        photoUrl,
        departmentName: dept,
        universityName: uni,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(profileRef, {
        uid,
        displayName,
        photoUrl,
        departmentName: dept,
        universityName: uni,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
  }

  if (user.email) {
    try {
      const privateRef = doc(db, 'users', uid, 'private', 'info');
      const existingPrivate = await getDoc(privateRef);
      const safeEmail = truncateString(user.email, 254, 'user@example.com');
      if (existingPrivate.exists()) {
        await updateDoc(privateRef, {
          email: safeEmail,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(privateRef, {
          uid,
          email: safeEmail,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, privatePath);
    }
  }
}

/**
 * Persists the user's departmental forms and candidate records to Firestore, enforcing all
 * firebase-blueprint.json volumetric & relational constraints.
 */
export async function syncWorkspaceToFirestore(
  user: User,
  forms: DeptForm[],
  records: FormRecord[]
): Promise<{ formsSynced: number; recordsSynced: number }> {
  const uid = sanitizeFirestoreId(user.uid, 'user');
  const syncedFormIds = new Set<string>();
  let formsSynced = 0;
  let recordsSynced = 0;

  for (const form of forms.slice(0, 50)) {
    const formId = sanitizeFirestoreId(form.id, 'form');
    const formPath = `users/${uid}/forms/${formId}`;
    try {
      const formRef = doc(db, 'users', uid, 'forms', formId);
      const snap = await getDoc(formRef);
      const validStatus = ['Active', 'Paused', 'Closed', 'Draft'].includes(form.status)
        ? form.status
        : 'Active';
      const baseFields = {
        title: truncateString(form.title, 200, 'Untitled Form'),
        description: truncateString(form.description || '', 2000),
        category: truncateString(form.category || 'General', 80),
        status: validStatus,
        deadline: truncateString(form.deadline || '', 40),
        venue: truncateString(form.venue || '', 200),
        fieldCount: Math.max(0, Math.min(200, Array.isArray(form.fields) ? form.fields.length : 0)),
        updatedAt: serverTimestamp(),
      };

      if (snap.exists()) {
        await updateDoc(formRef, baseFields);
      } else {
        await setDoc(formRef, {
          ownerId: uid,
          formId,
          ...baseFields,
          createdAt: serverTimestamp(),
        });
      }
      syncedFormIds.add(formId);
      formsSynced++;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, formPath);
    }
  }

  for (const rec of records.slice(0, 100)) {
    const formId = sanitizeFirestoreId(rec.formId, 'form');
    if (!syncedFormIds.has(formId)) continue;
    const recordId = sanitizeFirestoreId(rec.id, 'rec');
    const recPath = `users/${uid}/records/${recordId}`;
    try {
      const recRef = doc(db, 'users', uid, 'records', recordId);
      const snap = await getDoc(recRef);
      const validStatus = ['Verified', 'Pending', 'Flagged'].includes(rec.status)
        ? rec.status
        : 'Pending';
      const validCert = ['Sent', 'Pending', 'Failed', 'Not Enabled'].includes(
        rec.certificateStatus || ''
      )
        ? rec.certificateStatus
        : 'Not Enabled';
      const participantName = truncateString(
        rec.data?.fullName || Object.values(rec.data || {})[0] || 'Participant',
        160
      );
      const baseRec = {
        status: validStatus,
        participantName,
        verificationCode: truncateString(rec.verificationCode || '', 80),
        certificateStatus: validCert,
        submittedAt: truncateString(rec.submittedAt || '', 64),
        updatedAt: serverTimestamp(),
      };

      if (snap.exists()) {
        await updateDoc(recRef, baseRec);
      } else {
        await setDoc(recRef, {
          ownerId: uid,
          recordId,
          formId,
          ...baseRec,
          createdAt: serverTimestamp(),
        });
      }
      recordsSynced++;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, recPath);
    }
  }

  return { formsSynced, recordsSynced };
}

export function subscribeToCloudChatThreads(
  userId: string,
  onThreads: (threads: CloudChatThreadDoc[]) => void
): Unsubscribe {
  const uid = sanitizeFirestoreId(userId, 'user');
  const colPath = `users/${uid}/chatThreads`;
  const q = query(
    collection(db, 'users', uid, 'chatThreads'),
    where('ownerId', '==', uid),
    orderBy('updatedAt', 'desc')
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: CloudChatThreadDoc[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          threadId: String(data.threadId || d.id),
          title: String(data.title || 'New Conversation'),
          model: sanitizeChatModel(data.model),
          roleName: String(data.roleName || 'Department Operations Advisor'),
          systemInstruction: typeof data.systemInstruction === 'string' ? data.systemInstruction : '',
          messageCount: typeof data.messageCount === 'number' ? data.messageCount : 0,
          createdAt: data.createdAt,
          updatedAt: data.updatedAt,
        };
      });
      onThreads(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  );
}

export function subscribeToCloudChatMessages(
  userId: string,
  threadId: string,
  onMessages: (messages: CloudChatMessageDoc[]) => void
): Unsubscribe {
  const uid = sanitizeFirestoreId(userId, 'user');
  const safeThreadId = sanitizeFirestoreId(threadId, 'thread');
  const colPath = `users/${uid}/chatThreads/${safeThreadId}/messages`;
  const q = query(
    collection(db, 'users', uid, 'chatThreads', safeThreadId, 'messages'),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'asc')
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: CloudChatMessageDoc[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          threadId: String(data.threadId || safeThreadId),
          role: data.role === 'assistant' ? 'assistant' : 'user',
          text: String(data.text || ''),
          model: typeof data.model === 'string' ? data.model : undefined,
          createdAt: data.createdAt,
        };
      });
      onMessages(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  );
}

export async function createCloudChatThread(params: {
  userId: string;
  threadId: string;
  title: string;
  model: GeminiChatModelId;
  roleName: string;
  systemInstruction: string;
}): Promise<void> {
  const uid = sanitizeFirestoreId(params.userId, 'user');
  const threadId = sanitizeFirestoreId(params.threadId, 'thread');
  const path = `users/${uid}/chatThreads/${threadId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'chatThreads', threadId), {
      ownerId: uid,
      threadId,
      title: truncateString(params.title, 160, 'New Gemini Chat'),
      model: sanitizeChatModel(params.model),
      roleName: truncateString(params.roleName, 100, 'Department Operations Advisor'),
      systemInstruction: truncateString(params.systemInstruction, 2000),
      messageCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudChatThreadMeta(params: {
  userId: string;
  threadId: string;
  title: string;
  model: GeminiChatModelId;
  roleName: string;
  systemInstruction: string;
  messageCount: number;
}): Promise<void> {
  const uid = sanitizeFirestoreId(params.userId, 'user');
  const threadId = sanitizeFirestoreId(params.threadId, 'thread');
  const path = `users/${uid}/chatThreads/${threadId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'chatThreads', threadId), {
      title: truncateString(params.title, 160, 'Gemini Chat'),
      model: sanitizeChatModel(params.model),
      roleName: truncateString(params.roleName, 100, 'Department Operations Advisor'),
      systemInstruction: truncateString(params.systemInstruction, 2000),
      messageCount: Math.max(0, Math.min(5000, Math.floor(params.messageCount))),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function appendCloudChatMessage(params: {
  userId: string;
  threadId: string;
  messageId: string;
  role: 'user' | 'assistant';
  text: string;
  model?: string;
}): Promise<void> {
  const uid = sanitizeFirestoreId(params.userId, 'user');
  const threadId = sanitizeFirestoreId(params.threadId, 'thread');
  const messageId = sanitizeFirestoreId(params.messageId, 'msg');
  const path = `users/${uid}/chatThreads/${threadId}/messages/${messageId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'chatThreads', threadId, 'messages', messageId), {
      ownerId: uid,
      threadId,
      role: params.role === 'assistant' ? 'assistant' : 'user',
      text: truncateString(params.text, 16000, ' '),
      ...(params.model ? { model: truncateString(params.model, 64) } : {}),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteCloudChatThread(userId: string, threadId: string): Promise<void> {
  const uid = sanitizeFirestoreId(userId, 'user');
  const safeThreadId = sanitizeFirestoreId(threadId, 'thread');
  const path = `users/${uid}/chatThreads/${safeThreadId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'chatThreads', safeThreadId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function logCloudImageCreation(params: {
  userId: string;
  creationId: string;
  prompt: string;
  mode: 'create' | 'edit';
  model: string;
  aspectRatio: GeminiImageAspectRatio;
  imageSize: GeminiImageSize;
  caption?: string;
}): Promise<void> {
  const uid = sanitizeFirestoreId(params.userId, 'user');
  const creationId = sanitizeFirestoreId(params.creationId, 'img');
  const path = `users/${uid}/imageCreations/${creationId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'imageCreations', creationId), {
      ownerId: uid,
      creationId,
      prompt: truncateString(params.prompt, 1200, 'Generated image'),
      mode: params.mode === 'edit' ? 'edit' : 'create',
      model: truncateString(params.model, 64, 'gemini-nano-banana-2.1'),
      aspectRatio: sanitizeAspectRatio(params.aspectRatio),
      imageSize: sanitizeImageSize(params.imageSize),
      ...(params.caption ? { caption: truncateString(params.caption, 1000) } : {}),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeToCloudImageCreations(
  userId: string,
  onItems: (items: CloudImageCreationDoc[]) => void
): Unsubscribe {
  const uid = sanitizeFirestoreId(userId, 'user');
  const colPath = `users/${uid}/imageCreations`;
  const q = query(
    collection(db, 'users', uid, 'imageCreations'),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'desc')
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: CloudImageCreationDoc[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          creationId: String(data.creationId || d.id),
          prompt: String(data.prompt || ''),
          mode: data.mode === 'edit' ? 'edit' : 'create',
          model: String(data.model || 'gemini-nano-banana-2.1'),
          aspectRatio: sanitizeAspectRatio(data.aspectRatio),
          imageSize: sanitizeImageSize(data.imageSize),
          caption: typeof data.caption === 'string' ? data.caption : undefined,
          createdAt: data.createdAt,
        };
      });
      onItems(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  );
}
