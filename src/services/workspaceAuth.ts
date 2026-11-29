import { onAuthStateChanged, type User } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  auth,
  signInWithFirebaseGoogle,
  WORKSPACE_SCOPES,
  type GoogleSignInOptions,
} from '../firebase';
import type { DeptContact, DeptForm, FieldType, FormField, FormRecord } from '../types';
import {
  mapGoogleFormResponsesToRecords,
  type GoogleFormResponseItem,
  type GoogleFormSchemaResponse,
} from '../utils/formSync';

export { WORKSPACE_SCOPES };

export const CLOUD_PROJECT_ID = firebaseConfig.projectId;
export const CHAT_CONSOLE_CONFIG_URL = `https://console.cloud.google.com/apis/api/chat.googleapis.com/hangouts-chat?project=${CLOUD_PROJECT_ID}`;

// Strict in-memory token cache (never stored in localStorage or sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;
const tokenListeners = new Set<(token: string | null) => void>();

export function setWorkspaceAccessToken(token: string | null): void {
  cachedAccessToken = token && token.trim() ? token.trim() : null;
  tokenListeners.forEach((fn) => fn(cachedAccessToken));
}

export function subscribeWorkspaceToken(listener: (token: string | null) => void): () => void {
  tokenListeners.add(listener);
  return () => {
    tokenListeners.delete(listener);
  };
}

export function initWorkspaceAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        setWorkspaceAccessToken(null);
        onAuthFailure?.();
      }
    } else {
      setWorkspaceAccessToken(null);
      onAuthFailure?.();
    }
  });
}

export async function signInWithGoogleWorkspace(
  opts?: GoogleSignInOptions
): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningIn = true;
    const { user, accessToken } = await signInWithFirebaseGoogle(opts);
    if (!accessToken) {
      throw new Error('Google sign-in succeeded but no Workspace access token was returned.');
    }
    setWorkspaceAccessToken(accessToken);
    return { user, accessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getWorkspaceAccessToken(): string | null {
  return cachedAccessToken;
}

export async function signOutWorkspace(): Promise<void> {
  setWorkspaceAccessToken(null);
  await auth.signOut();
}

// 1. Google Forms API: Create a live Google Form and populate questions
export async function createLiveGoogleForm(
  form: DeptForm,
  accessToken: string
): Promise<{ formId: string; responderUri: string }> {
  const createRes = await fetch('https://forms.googleapis.com/v1/forms', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      info: {
        title: form.title,
        documentTitle: form.title,
      },
    }),
  });
  const created = await createRes.json();
  if (!createRes.ok) {
    throw new Error(created?.error?.message || 'Failed to create Google Form.');
  }

  const formId = encodeURIComponent(String(created.formId).trim());

  const requests: unknown[] = [];
  if (form.description) {
    requests.push({
      updateFormInfo: {
        info: { description: `${form.description}${form.venue ? `\nVenue: ${form.venue}` : ''}` },
        updateMask: 'description',
      },
    });
  }

  form.fields.forEach((field, index) => {
    const isChoice = (field.type === 'dropdown' || field.type === 'radio') && field.options && field.options.length > 0;
    const questionItem = isChoice
      ? {
          question: {
            required: field.required,
            choiceQuestion: {
              type: field.type === 'dropdown' ? 'DROP_DOWN' : 'RADIO',
              options: field.options!.map((opt) => ({ value: opt })),
            },
          },
        }
      : field.type === 'date'
        ? {
            question: {
              required: field.required,
              dateQuestion: { includeTime: false, includeYear: true },
            },
          }
        : {
            question: {
              required: field.required,
              textQuestion: { paragraph: false },
            },
          };

    requests.push({
      createItem: {
        item: {
          title: field.label,
          questionItem,
        },
        location: { index },
      },
    });
  });

  if (requests.length > 0) {
    const batchRes = await fetch(`https://forms.googleapis.com/v1/forms/${formId}:batchUpdate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ requests }),
    });
    if (!batchRes.ok) {
      const errJson = await batchRes.json().catch(() => ({}));
      throw new Error(errJson?.error?.message || 'Google Form created, but adding fields failed.');
    }
  }

  return {
    formId: created.formId,
    responderUri: created.responderUri || `https://docs.google.com/forms/d/${created.formId}/viewform`,
  };
}

// 1b. Google Forms API: Pull live responses submitted by any account back into DeptOS
export async function fetchLiveGoogleFormResponses(
  form: DeptForm,
  accessToken: string,
  existingRecords: FormRecord[],
  refPrefix = 'ORG/2026'
): Promise<{ imported: FormRecord[]; totalRemote: number }> {
  const rawFormId = form.googleFormId?.trim();
  if (!rawFormId) {
    throw new Error('This form is not linked to a Google Form yet.');
  }
  const encodedId = encodeURIComponent(rawFormId);

  // Fetch Google Form structure to map questionId -> title accurately
  let schema: GoogleFormSchemaResponse | null = null;
  const schemaRes = await fetch(`https://forms.googleapis.com/v1/forms/${encodedId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (schemaRes.ok) {
    schema = (await schemaRes.json().catch(() => null)) as GoogleFormSchemaResponse | null;
  } else if (schemaRes.status === 401 || schemaRes.status === 403) {
    const errJson = await schemaRes.json().catch(() => ({}));
    const msg = errJson?.error?.message || '';
    throw new Error(
      msg.toLowerCase().includes('insufficient') || schemaRes.status === 403
        ? 'Cannot read Google Form responses. Sign in with the Google account that created this Google Form and allow Forms Responses permission.'
        : msg || 'Google authorization expired. Please sign in with Google again.'
    );
  }

  // Paginate through all Google Form responses
  const allResponses: GoogleFormResponseItem[] = [];
  let pageToken = '';
  let guard = 0;

  do {
    const url = new URL(`https://forms.googleapis.com/v1/forms/${encodedId}/responses`);
    url.searchParams.set('pageSize', '200');
    if (pageToken) {
      url.searchParams.set('pageToken', pageToken);
    }

    const respRes = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const respJson = (await respRes.json().catch(() => ({}))) as {
      responses?: GoogleFormResponseItem[];
      nextPageToken?: string;
      error?: { message?: string };
    };

    if (!respRes.ok) {
      const msg = respJson?.error?.message || `Google Forms API error (${respRes.status}).`;
      if (respRes.status === 403) {
        throw new Error(
          'Permission required to read Google Form responses. Make sure you are signed into the Google account that owns this form.'
        );
      }
      throw new Error(msg);
    }

    if (Array.isArray(respJson.responses)) {
      allResponses.push(...respJson.responses);
    }
    pageToken = typeof respJson.nextPageToken === 'string' ? respJson.nextPageToken : '';
    guard += 1;
  } while (pageToken && guard < 25);

  const imported = mapGoogleFormResponsesToRecords(
    form,
    schema,
    allResponses,
    existingRecords,
    refPrefix
  );

  return {
    imported,
    totalRemote: allResponses.length,
  };
}

// 1c. Google Sheets API: Pull live rows directly from a private or linked Google Sheet
export async function fetchGoogleSheetResponsesViaApi(
  form: DeptForm,
  spreadsheetId: string,
  accessToken: string,
  existingRecords: FormRecord[],
  refPrefix = 'ORG/2026'
): Promise<{ imported: FormRecord[]; totalRemote: number }> {
  const safeId = encodeURIComponent(spreadsheetId.trim());
  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${safeId}?fields=sheets.properties.title`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const meta = await metaRes.json().catch(() => ({}));
  if (!metaRes.ok) {
    throw new Error(meta?.error?.message || 'Unable to inspect linked Google Sheet.');
  }
  const firstTab = meta?.sheets?.[0]?.properties?.title || 'Form Responses 1';
  const encodedRange = encodeURIComponent(`'${firstTab.replace(/'/g, "''")}'!A1:ZZ2000`);
  const valRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${safeId}/values/${encodedRange}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const valJson = await valRes.json().catch(() => ({}));
  if (!valRes.ok) {
    throw new Error(valJson?.error?.message || 'Unable to read Google Sheet rows.');
  }
  const values: string[][] = Array.isArray(valJson.values) ? valJson.values : [];
  if (values.length < 2) {
    return { imported: [], totalRemote: 0 };
  }

  // Convert raw sheet matrix into CSV-style titled rows via shared mapper
  const headers = values[0].map((h) => String(h ?? '').trim());
  const csvEsc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csvText = [
    headers.map(csvEsc).join(','),
    ...values.slice(1).map((row) => headers.map((_, idx) => csvEsc(row[idx] ?? '')).join(',')),
  ].join('\n');

  const { parseCsvToTitledResponses } = await import('../utils/googleFormScraper');
  const { mapTitledResponsesToRecords } = await import('../utils/formSync');
  const titled = parseCsvToTitledResponses(csvText);
  const imported = mapTitledResponsesToRecords(form, titled, existingRecords, refPrefix);
  return { imported, totalRemote: titled.length };
}

// 1d. Google Forms API: Update title & description of an existing linked Google Form
export async function updateLiveGoogleFormInfo(
  form: DeptForm,
  accessToken: string
): Promise<void> {
  const rawFormId = form.googleFormId?.trim();
  if (!rawFormId) {
    throw new Error('This form does not have a Google Form API ID linked.');
  }
  const encodedId = encodeURIComponent(rawFormId);
  const res = await fetch(`https://forms.googleapis.com/v1/forms/${encodedId}:batchUpdate`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      requests: [
        {
          updateFormInfo: {
            info: {
              title: form.title,
              description: `${form.description || ''}${form.venue ? `\nVenue: ${form.venue}` : ''}`.trim(),
            },
            updateMask: 'title,description',
          },
        },
      ],
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || 'Unable to update Google Form details.');
  }
}

// 2. Google Sheets API: Create or update linked response spreadsheet
export async function syncFormToGoogleSheet(
  form: DeptForm,
  records: FormRecord[],
  accessToken: string
): Promise<{ spreadsheetId: string; spreadsheetUrl: string }> {
  let spreadsheetId = form.googleSheetId;
  let spreadsheetUrl = form.googleSheetUrl;
  let firstSheetTitle = 'Responses';

  if (!spreadsheetId) {
    const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        properties: { title: `${form.title} — DeptOS Responses` },
        sheets: [{ properties: { title: firstSheetTitle } }],
      }),
    });
    const created = await createRes.json();
    if (!createRes.ok) {
      throw new Error(created?.error?.message || 'Failed to create Google Sheet.');
    }
    spreadsheetId = created.spreadsheetId;
    spreadsheetUrl = created.spreadsheetUrl;
  } else {
    // Fetch spreadsheet metadata first so we never hardcode tab names
    const metaRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.title,spreadsheetUrl`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    const meta = await metaRes.json();
    if (!metaRes.ok) {
      throw new Error(meta?.error?.message || 'Failed to inspect Google Sheet metadata.');
    }
    firstSheetTitle = meta?.sheets?.[0]?.properties?.title || 'Sheet1';
    spreadsheetUrl = meta.spreadsheetUrl || spreadsheetUrl;
  }

  const headers = ['Record ID', 'Submitted At', 'Status', ...form.fields.map((f) => f.label)];
  const rows = records.map((r) => [
    r.id,
    new Date(r.submittedAt).toLocaleString(),
    r.status,
    ...form.fields.map((f) => r.data[f.id] ?? ''),
  ]);

  const encodedRange = encodeURIComponent(`'${firstSheetTitle.replace(/'/g, "''")}'!A1`);
  const updateRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId!)}/values/${encodedRange}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        values: [headers, ...rows],
      }),
    }
  );
  if (!updateRes.ok) {
    const err = await updateRes.json().catch(() => ({}));
    throw new Error(err?.error?.message || 'Failed to write rows to Google Sheet.');
  }

  return {
    spreadsheetId: spreadsheetId!,
    spreadsheetUrl: spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
  };
}

// 3. Google Drive API: Archive PDF/Excel/JSON report into Drive folder
export async function archiveBlobToGoogleDrive(
  fileName: string,
  mimeType: string,
  blob: Blob,
  folderName: string,
  accessToken: string
): Promise<{ fileId: string; webViewLink: string }> {
  // Locate or create folder
  const escapedFolder = folderName.replace(/'/g, "\\'");
  const searchQuery = encodeURIComponent(
    `name='${escapedFolder}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${searchQuery}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const searchJson = await searchRes.json();
  let folderId: string | undefined = searchJson?.files?.[0]?.id;

  if (!folderId) {
    const createFolderRes = await fetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    });
    const folderJson = await createFolderRes.json();
    if (!createFolderRes.ok) {
      throw new Error(folderJson?.error?.message || 'Failed to create Google Drive folder.');
    }
    folderId = folderJson.id;
  }

  const metadata = {
    name: fileName,
    mimeType,
    parents: folderId ? [folderId] : undefined,
  };

  const formData = new FormData();
  formData.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  formData.append('file', blob);

  const uploadRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      body: formData,
    }
  );
  const uploadJson = await uploadRes.json();
  if (!uploadRes.ok) {
    throw new Error(uploadJson?.error?.message || 'Failed to upload file to Google Drive.');
  }

  return {
    fileId: uploadJson.id,
    webViewLink: uploadJson.webViewLink || `https://drive.google.com/file/d/${uploadJson.id}/view`,
  };
}

// 4. Google Chat API: List spaces & dispatch announcement
export interface GoogleChatSpace {
  name: string;
  displayName?: string;
  spaceType?: string;
}

export async function listGoogleChatSpaces(accessToken: string): Promise<GoogleChatSpace[]> {
  const res = await fetch('https://chat.googleapis.com/v1/spaces', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await res.json();
  if (!res.ok) {
    const msg = data?.error?.message || `Google Chat API error (${res.status}).`;
    if (res.status === 404 || msg.toLowerCase().includes('chat app not found')) {
      throw new Error(
        `Google Chat app not found. To use Google Chat, sign in with a Business/Enterprise Google Workspace account and configure the Chat app in Google Cloud Console (${CHAT_CONSOLE_CONFIG_URL}).`
      );
    }
    throw new Error(msg);
  }
  return Array.isArray(data.spaces) ? data.spaces : [];
}

export async function sendGoogleChatMessage(
  spaceName: string,
  text: string,
  accessToken: string
): Promise<void> {
  const safePath = spaceName
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
  const res = await fetch(`https://chat.googleapis.com/v1/${safePath}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `Failed to send Google Chat message (${res.status}).`;
    if (res.status === 404 || msg.toLowerCase().includes('chat app not found')) {
      throw new Error(
        `Google Chat app not found. Configure the Chat app in Google Cloud Console (${CHAT_CONSOLE_CONFIG_URL}) with a Business/Enterprise Workspace account.`
      );
    }
    throw new Error(msg);
  }
}

// 5. Google People API: Fetch contacts
export async function importGoogleWorkspaceContacts(accessToken: string): Promise<DeptContact[]> {
  const res = await fetch(
    'https://people.googleapis.com/v1/people/me/connections?personFields=names,emailAddresses,phoneNumbers,organizations&pageSize=30',
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || 'Failed to fetch Google Contacts.');
  }
  const connections = Array.isArray(data.connections) ? data.connections : [];
  return connections
    .filter((p: { names?: Array<{ displayName?: string }> }) => p.names?.[0]?.displayName)
    .map((p: {
      resourceName?: string;
      names?: Array<{ displayName?: string }>;
      emailAddresses?: Array<{ value?: string }>;
      phoneNumbers?: Array<{ value?: string }>;
      organizations?: Array<{ title?: string }>;
    }, idx: number) => ({
      id: `gcnt-${Date.now()}-${idx}`,
      name: p.names?.[0]?.displayName || 'Unnamed Contact',
      role: p.organizations?.[0]?.title || 'Google Workspace Contact',
      category: 'Faculty' as const,
      whatsapp: p.phoneNumbers?.[0]?.value || '',
      email: p.emailAddresses?.[0]?.value || '',
    }));
}

// 6. Gmail API: Send official entry verification email with embedded QR code and PDF pass
export async function sendVerificationEmailViaGmail(
  rawBase64Url: string,
  accessToken: string
): Promise<{ id: string; threadId?: string }> {
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw: rawBase64Url }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `Gmail send failed (${res.status}).`;
    if (res.status === 403 || msg.toLowerCase().includes('insufficient')) {
      throw new Error(
        'Gmail sending permission is required. Please sign out and Sign in with Google again to grant Gmail send access.'
      );
    }
    throw new Error(msg);
  }
  return { id: String(data.id || ''), threadId: data.threadId };
}

// 7. Google Drive API: List user's Google Drive files (all files or Google Forms only)
export interface GoogleDriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  webViewLink: string;
  modifiedTime?: string;
  size?: string;
}

export async function listMyGoogleDriveFiles(
  accessToken: string,
  opts?: { query?: string; mimeFilter?: 'all' | 'forms' | 'sheets' | 'docs' | 'pdf'; pageSize?: number }
): Promise<GoogleDriveFileItem[]> {
  const parts: string[] = ['trashed = false'];
  if (opts?.mimeFilter === 'forms') {
    parts.push("mimeType = 'application/vnd.google-apps.form'");
  } else if (opts?.mimeFilter === 'sheets') {
    parts.push("mimeType = 'application/vnd.google-apps.spreadsheet'");
  } else if (opts?.mimeFilter === 'docs') {
    parts.push("mimeType = 'application/vnd.google-apps.document'");
  } else if (opts?.mimeFilter === 'pdf') {
    parts.push("mimeType = 'application/pdf'");
  }
  if (opts?.query && opts.query.trim()) {
    const escaped = opts.query.trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    parts.push(`name contains '${escaped}'`);
  }

  const params = new URLSearchParams({
    q: parts.join(' and '),
    pageSize: String(Math.min(Math.max(opts?.pageSize ?? 25, 1), 50)),
    orderBy: 'modifiedTime desc',
    fields: 'files(id,name,mimeType,webViewLink,modifiedTime,size)',
  });

  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error?.message || `Unable to list Google Drive files (${res.status}).`);
  }

  const files = Array.isArray(json.files) ? json.files : [];
  return files.map(
    (f: {
      id?: string;
      name?: string;
      mimeType?: string;
      webViewLink?: string;
      modifiedTime?: string;
      size?: string;
    }) => ({
      id: String(f.id || ''),
      name: String(f.name || 'Untitled'),
      mimeType: String(f.mimeType || 'application/octet-stream'),
      webViewLink:
        f.webViewLink ||
        (f.mimeType === 'application/vnd.google-apps.form'
          ? `https://docs.google.com/forms/d/${encodeURIComponent(String(f.id || ''))}/edit`
          : `https://drive.google.com/file/d/${encodeURIComponent(String(f.id || ''))}/view`),
      modifiedTime: f.modifiedTime,
      size: f.size,
    })
  );
}

// 8. Google Forms API: Fetch schema of any owned/accessible Google Form (including private forms)
export async function fetchGoogleFormStructureViaApi(
  googleFormId: string,
  accessToken: string
): Promise<{
  formId: string;
  title: string;
  description: string;
  responderUri: string;
  linkedSheetId?: string;
  fields: FormField[];
}> {
  const safeId = encodeURIComponent(googleFormId.trim());
  const res = await fetch(`https://forms.googleapis.com/v1/forms/${safeId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error?.message || `Unable to read Google Form (${res.status}).`);
  }

  const items: Array<{
    itemId?: string;
    title?: string;
    questionItem?: {
      question?: {
        questionId?: string;
        required?: boolean;
        choiceQuestion?: { type?: string; options?: Array<{ value?: string }> };
        dateQuestion?: unknown;
        fileUploadQuestion?: unknown;
      };
    };
  }> = Array.isArray(json.items) ? json.items : [];

  const fields: FormField[] = [];
  items.forEach((item, idx) => {
    const q = item.questionItem?.question;
    if (!q) return;
    const label = String(item.title || `Question ${idx + 1}`).trim();
    const lower = label.toLowerCase();
    let type: FieldType = 'text';
    let options: string[] | undefined;

    if (q.choiceQuestion) {
      type = q.choiceQuestion.type === 'DROP_DOWN' ? 'dropdown' : 'radio';
      options = (q.choiceQuestion.options || [])
        .map((o) => String(o.value || '').trim())
        .filter(Boolean);
    } else if (q.dateQuestion) {
      type = 'date';
    } else if (q.fileUploadQuestion) {
      type = 'file';
    } else if (lower.includes('email')) {
      type = 'email';
    } else if (lower.includes('phone') || lower.includes('whatsapp') || lower.includes('mobile')) {
      type = 'phone';
    }

    const baseKey = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 32);

    fields.push({
      id: baseKey ? `${baseKey}_${idx + 1}` : `field_${idx + 1}`,
      label,
      type,
      required: Boolean(q.required),
      options: options && options.length > 0 ? options : undefined,
      placeholder: `Enter ${label.toLowerCase()}`,
    });
  });

  return {
    formId: String(json.formId || googleFormId),
    title: String(json.info?.title || json.info?.documentTitle || 'Imported Google Form').trim(),
    description: String(json.info?.description || '').trim(),
    responderUri:
      String(json.responderUri || '') ||
      `https://docs.google.com/forms/d/${encodeURIComponent(String(json.formId || googleFormId))}/viewform`,
    linkedSheetId: typeof json.linkedSheetId === 'string' ? json.linkedSheetId : undefined,
    fields,
  };
}


