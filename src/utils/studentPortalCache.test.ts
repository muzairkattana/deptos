import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hydratePortalItemFromCloudEntry,
  matchesCloudEntryQuery,
  mergeStudentPortalItems,
  stripSensitiveRecordData,
  type StudentPortalCloudEntry,
} from './studentPortalCache';

function makeEntry(overrides: Partial<StudentPortalCloudEntry> = {}): StudentPortalCloudEntry {
  return {
    recordId: 'rec-101',
    formId: 'form-ai-2026',
    workspaceId: 'ws-cs',
    portalLabel: 'Department of Computer Science',
    formTitle: 'AI & Cloud Summit 2026',
    category: 'Seminar',
    venue: 'Main Auditorium',
    deadline: '2026-12-20',
    submittedAt: '2026-12-06T09:00:00.000Z',
    studentName: 'Bilal Ahmad',
    regNo: '23MDBCS468',
    email: '23mdbcs468@uetmardan.edu.pk',
    department: 'Computer Science',
    semester: '5th',
    verificationStatus: 'Verified',
    verificationCode: 'UETM/2026-REC101',
    safeData: { fullName: 'Bilal Ahmad', regNo: '23MDBCS468' },
    ...overrides,
  };
}

test('stripSensitiveRecordData removes CNIC, password, and base64 blobs while preserving safe fields', () => {
  const cleaned = stripSensitiveRecordData({
    fullName: 'Bilal Ahmad',
    cnic: '16101-1234567-1',
    national_id: '16101-1234567-1',
    photo: 'data:image/png;base64,AAAA',
    department: 'Computer Science',
  });
  assert.equal(cleaned.fullName, 'Bilal Ahmad');
  assert.equal(cleaned.department, 'Computer Science');
  assert.equal('cnic' in cleaned, false);
  assert.equal('national_id' in cleaned, false);
  assert.equal('photo' in cleaned, false);
});

test('matchesCloudEntryQuery matches exact email, normalized regNo, or verification code only', () => {
  const entry = makeEntry();
  assert.equal(matchesCloudEntryQuery(entry, '23mdbcs468@uetmardan.edu.pk'), true);
  assert.equal(matchesCloudEntryQuery(entry, '23-mdbcs-468'), true);
  assert.equal(matchesCloudEntryQuery(entry, 'UETM/2026-REC101'), true);
  assert.equal(matchesCloudEntryQuery(entry, '23mdbcs999'), false);
  assert.equal(matchesCloudEntryQuery(entry, '23'), false);
});

test('mergeStudentPortalItems deduplicates across sources and prefers Verified live records', () => {
  const pendingItem = hydratePortalItemFromCloudEntry({
    entry: makeEntry({ verificationStatus: 'Pending' }),
  });
  const verifiedItem = hydratePortalItemFromCloudEntry({
    entry: makeEntry({ verificationStatus: 'Verified' }),
  });
  const merged = mergeStudentPortalItems([pendingItem], [verifiedItem]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].verificationStatus, 'Verified');
});

test('SharedFormStore.lookupStudentRegistrations finds fresh public submissions by email or regNo while stripping CNIC and notes', async () => {
  const os = await import('os');
  const fs = await import('fs');
  const path = await import('path');
  const { SharedFormStore } = await import('./sharedFormStore');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deptos-student-lookup-'));
  try {
    const store = new SharedFormStore(tmpDir);
    store.upsertPublicForm({
      workspaceId: 'ws-cs',
      form: {
        id: 'form-welcome-2026',
        title: 'CS Welcome Seminar',
        description: 'Open registration',
        category: 'Seminar',
        status: 'Active',
        deadline: '2026-12-30',
        venue: 'CS Hall',
        createdAt: '2026-12-01T08:00:00.000Z',
        announcements: { formal: '', friendly: '', urgent: '' },
        fields: [
          { id: 'f_name', label: 'Full Name', type: 'text', required: true },
          { id: 'f_cms', label: 'Registration No', type: 'text', required: true },
          { id: 'f_mail', label: 'Email Address', type: 'email', required: true },
          { id: 'f_cnic', label: 'CNIC', type: 'text', required: false },
        ],
      },
      branding: {
        universityName: 'University of Engineering and Technology Mardan',
        departmentName: 'Department of Computer Science',
        tagline: '',
        address: '',
        logoDataUrl: '',
        universityLogoDataUrl: '',
        refPrefix: 'UETM/2026',
        accentColor: '#1B3B8C',
      },
    });

    const sub = store.submitPublicEntry({
      formId: 'form-welcome-2026',
      orgId: 'ws-cs',
      data: {
        f_name: 'Uzair Khan',
        f_cms: '23MDBCS-468',
        f_mail: 'kmuzairkhan123@gmail.com',
        f_cnic: '16101-1234567-1',
      },
    });
    assert.equal(sub.ok, true);

    const byEmail = store.lookupStudentRegistrations('kmuzairkhan123@gmail.com', 'https://deptos.app');
    assert.equal(byEmail.length, 1);
    assert.equal(byEmail[0].entry.studentName, 'Uzair Khan');
    assert.equal(byEmail[0].entry.regNo, '23MDBCS-468');
    assert.equal('f_cnic' in byEmail[0].entry.safeData, false);

    const byReg = store.lookupStudentRegistrations('23mdbcs468', 'https://deptos.app');
    assert.equal(byReg.length, 1);
    assert.equal(byReg[0].entry.email, 'kmuzairkhan123@gmail.com');

    // CNIC and short queries must return empty
    assert.equal(store.lookupStudentRegistrations('16101-1234567-1').length, 0);
    assert.equal(store.lookupStudentRegistrations('23').length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SharedFormStore.upsertStudentIndexEntries persists synced Admin/Department entries across reloads and matches email, regNo, and phone', async () => {
  const os = await import('os');
  const fs = await import('fs');
  const path = await import('path');
  const { SharedFormStore } = await import('./sharedFormStore');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deptos-student-sync-idx-'));
  try {
    const store1 = new SharedFormStore(tmpDir);
    const upserted = store1.upsertStudentIndexEntries([
      makeEntry({
        recordId: 'rec-sync-1',
        formId: 'form--4lvjx-welcome',
        studentName: 'Uzair Khan',
        regNo: '23/MDBCS/468',
        email: 'uzairkattana@gmail.com',
        safeData: {
          fullName: 'Uzair Khan',
          whatsapp: '+92 343 3885835',
          cnic: '16101-1234567-1',
        },
      }),
    ]);
    assert.equal(upserted, 1);

    // Reload from disk to prove persistence
    const store2 = new SharedFormStore(tmpDir);
    const byEmail = store2.lookupStudentRegistrations('uzairkattana@gmail.com');
    assert.equal(byEmail.length, 1);
    assert.equal('cnic' in byEmail[0].entry.safeData, false);

    const byReg = store2.lookupStudentRegistrations('23mdbcs468');
    assert.equal(byReg.length, 1);

    const byPhone = store2.lookupStudentRegistrations('03433885835');
    assert.equal(byPhone.length, 1);

    // CNIC must remain stripped & unsearchable
    assert.equal(store2.lookupStudentRegistrations('16101-1234567-1').length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


