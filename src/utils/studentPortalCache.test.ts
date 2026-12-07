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
