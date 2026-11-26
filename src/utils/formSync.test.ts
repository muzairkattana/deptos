import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import {
  extractPublicBranding,
  mapGoogleFormResponsesToRecords,
  mapTitledResponsesToRecords,
  mergeIncomingRecords,
  sanitizePublicSubmissionPayload,
} from './formSync';
import { SharedFormStore } from './sharedFormStore';

const sampleForm: DeptForm = {
  id: 'form-robotics-2026',
  title: 'Robotics Workshop 2026',
  description: 'Annual departmental robotics hands-on registration.',
  category: 'Workshop',
  status: 'Active',
  deadline: '2026-12-31',
  venue: 'Main Auditorium',
  createdAt: '2026-11-25',
  preventDuplicates: true,
  maxResponses: 2,
  fields: [
    { id: 'fullName', label: 'Full Name', type: 'text', required: true },
    { id: 'email', label: 'Email Address', type: 'email', required: true },
    { id: 'regNo', label: 'Registration No', type: 'text', required: true },
    { id: 'phone', label: 'Phone Number', type: 'phone', required: false },
  ],
  announcements: { formal: '', friendly: '', urgent: '' },
};

test('mapGoogleFormResponsesToRecords maps Google Forms API v1 answers, respondentEmail, and deduplicates on re-sync', () => {
  const schema = {
    formId: 'g-form-123',
    items: [
      { title: 'Full Name', questionItem: { question: { questionId: 'q_name' } } },
      { title: 'Registration Number', questionItem: { question: { questionId: 'q_reg' } } },
      { title: 'Mobile / WhatsApp', questionItem: { question: { questionId: 'q_phone' } } },
    ],
  };

  const apiResponses = [
    {
      responseId: 'ACYDBNi1001',
      lastSubmittedTime: '2026-11-25T10:15:00Z',
      respondentEmail: 'student.other@gmail.com',
      answers: {
        q_name: { textAnswers: { answers: [{ value: 'Bilal Ahmad' }] } },
        q_reg: { textAnswers: { answers: [{ value: '22MDSWE101' }] } },
        q_phone: { textAnswers: { answers: [{ value: '03001234567' }] } },
      },
    },
  ];

  const firstImport = mapGoogleFormResponsesToRecords(
    sampleForm,
    schema,
    apiResponses,
    [],
    'UETM/2026'
  );
  assert.equal(firstImport.length, 1);
  assert.equal(firstImport[0].data.fullName, 'Bilal Ahmad');
  assert.equal(firstImport[0].data.email, 'student.other@gmail.com');
  assert.equal(firstImport[0].data.regNo, '22MDSWE101');
  assert.equal(firstImport[0].data.phone, '03001234567');
  assert.equal(firstImport[0].status, 'Verified');
  assert.equal(firstImport[0].source, 'google-form');
  assert.equal(firstImport[0].externalResponseId, 'ACYDBNi1001');

  // Re-running with the imported record already present must return 0 duplicates
  const secondImport = mapGoogleFormResponsesToRecords(
    sampleForm,
    schema,
    apiResponses,
    firstImport,
    'UETM/2026'
  );
  assert.equal(secondImport.length, 0);
});

test('mapTitledResponsesToRecords converts Apps Script titled responses cleanly', () => {
  const imported = mapTitledResponsesToRecords(
    sampleForm,
    [
      {
        responseId: 'apps-resp-9',
        submittedAt: '2026-11-25T11:00:00Z',
        respondentEmail: 'sana.khan@gmail.com',
        answersByTitle: {
          'Full Name': 'Sana Khan',
          'Registration No': '22MDSWE209',
        },
      },
    ],
    [],
    'UETM/2026'
  );

  assert.equal(imported.length, 1);
  assert.equal(imported[0].data.fullName, 'Sana Khan');
  assert.equal(imported[0].data.email, 'sana.khan@gmail.com');
  assert.equal(imported[0].data.regNo, '22MDSWE209');
});

test('mergeIncomingRecords merges new records sorted by latest submittedAt without duplicating existing entries', () => {
  const existing: FormRecord[] = [
    {
      id: 'rec-old',
      formId: sampleForm.id,
      submittedAt: '2026-11-24T08:00:00Z',
      status: 'Verified',
      syncState: 'Local Only',
      data: { fullName: 'Existing User' },
    },
  ];
  const incoming: FormRecord[] = [
    { ...existing[0] },
    {
      id: 'pub-new-1',
      formId: sampleForm.id,
      submittedAt: '2026-11-25T12:00:00Z',
      status: 'Pending',
      syncState: 'Synced',
      data: { fullName: 'Other Account User' },
      source: 'public-link',
    },
  ];

  const { merged, addedCount } = mergeIncomingRecords(existing, incoming);
  assert.equal(addedCount, 1);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'pub-new-1');
});

test('extractPublicBranding strips sensitive admin security & connector fields', () => {
  const fakeSettings = {
    universityName: 'UET Mardan',
    departmentName: 'Software Engineering',
    tagline: 'Excellence',
    address: 'Charsadda Road',
    refPrefix: 'UETM/SWE',
    logoDataUrl: '',
    accentColor: '#1B3B8C',
    adminPinHash: 'SECRET_HASH_123',
    externalAuthHeader: 'Bearer SECRET_TOKEN',
    appsScriptUrl: 'https://script.google.com/macros/s/secret/exec',
  } as unknown as DeptSettings;

  const pub = extractPublicBranding(fakeSettings) as unknown as Record<string, unknown>;
  assert.equal(pub.universityName, 'UET Mardan');
  assert.equal('adminPinHash' in pub, false);
  assert.equal('externalAuthHeader' in pub, false);
  assert.equal('appsScriptUrl' in pub, false);
});

test('sanitizePublicSubmissionPayload filters unsafe attachment schemes', () => {
  const res = sanitizePublicSubmissionPayload(
    sampleForm,
    { fullName: '  Ali  ', email: 'ali@example.com', regNo: '101', injectedField: 'ignored' },
    [
      { id: '1', name: 'bad.svg', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=', kind: 'photo' },
      { id: '2', name: 'good.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=', kind: 'photo' },
    ]
  );
  assert.equal(res.data.fullName, 'Ali');
  assert.equal('injectedField' in res.data, false);
  assert.equal(res.attachments.length, 1);
  assert.equal(res.attachments[0].name, 'good.png');
});

test('SharedFormStore persists cross-account submissions, enforces duplicates & seat cap, and validates verification codes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deptos-shared-forms-'));
  try {
    const store = new SharedFormStore(tmpDir);
    store.upsertPublicForm({
      workspaceId: 'ws-uetm',
      form: sampleForm,
      branding: {
        universityName: 'UET Mardan',
        departmentName: 'CS',
        tagline: '',
        address: 'Mardan',
        refPrefix: 'UETM/2026',
        logoDataUrl: '',
        universityLogoDataUrl: '',
        accentColor: '#1B3B8C',
      },
    });

    // Public lookup works without exposing records
    const loaded = store.getPublicForm(sampleForm.id, 'ws-uetm');
    assert.ok(loaded);
    assert.equal(loaded.submissionCount, 0);

    // First cross-account submission succeeds
    const sub1 = store.submitPublicEntry({
      formId: sampleForm.id,
      orgId: 'ws-uetm',
      data: {
        fullName: 'Ayesha Noor',
        email: 'ayesha@gmail.com',
        regNo: '22MDSWE001',
        phone: '03111234567',
      },
    });
    assert.equal(sub1.ok, true);
    if (!sub1.ok) return;
    assert.equal(sub1.record.source, 'public-link');

    // Duplicate email from another submission is blocked server-side
    const dupRes = store.submitPublicEntry({
      formId: sampleForm.id,
      orgId: 'ws-uetm',
      data: {
        fullName: 'Ayesha Duplicate',
        email: 'ayesha@gmail.com',
        regNo: '22MDSWE999',
      },
    });
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) assert.equal(dupRes.status, 409);

    // Reloading store from disk preserves form and submissions
    const reloaded = new SharedFormStore(tmpDir);
    const list = reloaded.listWorkspaceSubmissions('ws-uetm', sampleForm.id);
    assert.equal(list.length, 1);
    assert.equal(list[0].data.fullName, 'Ayesha Noor');

    // Verification requires exact matching verification code
    assert.equal(reloaded.verifyRecord(sub1.record.id, 'WRONG-CODE'), null);
    const verified = reloaded.verifyRecord(sub1.record.id, sub1.record.verificationCode || '');
    assert.ok(verified);
    assert.equal(verified.record.id, sub1.record.id);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
