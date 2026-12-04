import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CertificateConfig, DeptForm } from '../types';
import {
  bindCertificateConfigToForm,
  computeCertificateCloudBudget,
  isCertificateOwnedByForm,
  markCertificateRemovedForForm,
  MAX_FIRESTORE_CERT_DATA_URL_CHARS,
  mergeRemoteFormPreservingCertificate,
  sanitizeCertificateConfigForCloud,
} from './certificatePersistence';
import { CertificateDiskStore } from './certificateStore';

function makeCert(overrides: Partial<CertificateConfig> = {}): CertificateConfig {
  return {
    enabled: true,
    autoSendOnSubmit: false,
    ownerFormId: 'form-a',
    templateDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(320_000),
    templateFileName: 'workshop-cert.jpg',
    templateWidth: 1600,
    templateHeight: 1131,
    uploadedAt: '2026-12-03T10:00:00.000Z',
    nameFieldId: 'fullName',
    regFieldId: 'regNo',
    emailFieldId: 'email',
    emailSubject: 'Certificate',
    emailBody: 'Body',
    fields: [],
    ...overrides,
  };
}

function makeForm(id: string, certificateConfig?: CertificateConfig): DeptForm {
  return {
    id,
    workspaceId: 'ws-primary',
    title: `Form ${id}`,
    description: '',
    category: 'Workshop',
    status: 'Active',
    deadline: '2026-12-31',
    venue: 'Auditorium',
    maxResponses: null,
    preventDuplicates: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    fields: [],
    announcements: { formal: '', friendly: '', urgent: '' },
    certificateConfig,
  };
}

test('isCertificateOwnedByForm enforces strict single-form isolation', () => {
  const certA = makeCert({ ownerFormId: 'form-a' });
  assert.equal(isCertificateOwnedByForm(certA, 'form-a'), true);
  assert.equal(isCertificateOwnedByForm(certA, 'form-b'), false);
  assert.equal(isCertificateOwnedByForm({ templateDataUrl: '', ownerFormId: 'form-a' }, 'form-a'), false);
});

test('sanitizeCertificateConfigForCloud keeps templates up to 580KB and blocks foreign forms', () => {
  const certA = makeCert({ ownerFormId: 'form-a' });
  const sanitized = sanitizeCertificateConfigForCloud(certA, 'form-a');
  assert.ok(sanitized);
  assert.equal(typeof sanitized.templateDataUrl, 'string');
  assert.equal((sanitized.templateDataUrl as string).length, certA.templateDataUrl.length);
  assert.equal(sanitized.ownerFormId, 'form-a');

  // Must refuse to save Form A's certificate onto Form B
  const foreign = sanitizeCertificateConfigForCloud(certA, 'form-b');
  assert.equal(foreign, undefined);

  // Oversized data URL beyond cloud cap is safely trimmed instead of crashing Firestore
  const huge = makeCert({
    ownerFormId: 'form-a',
    templateDataUrl: 'data:image/png;base64,' + 'B'.repeat(MAX_FIRESTORE_CERT_DATA_URL_CHARS + 5000),
  });
  const trimmed = sanitizeCertificateConfigForCloud(huge, 'form-a');
  assert.ok(trimmed);
  assert.equal('templateDataUrl' in trimmed, false);

  // Dynamic cloud budget reserves safe headroom below 1MB
  assert.equal(computeCertificateCloudBudget(120_000), MAX_FIRESTORE_CERT_DATA_URL_CHARS);
  assert.equal(computeCertificateCloudBudget(600_000), 330_000);
});

test('mergeRemoteFormPreservingCertificate never wipes an uploaded certificate on stale/stripped snapshot', () => {
  const localForm = makeForm('form-a', makeCert({ ownerFormId: 'form-a' }));
  // Simulate an older/stripped Firestore snapshot missing templateDataUrl
  const strippedRemote = makeForm('form-a', {
    ...makeCert({ ownerFormId: 'form-a' }),
    templateDataUrl: '',
  });

  const merged = mergeRemoteFormPreservingCertificate(localForm, strippedRemote, 'ws-primary');
  assert.equal(isCertificateOwnedByForm(merged.certificateConfig, 'form-a'), true);
  assert.equal(merged.certificateConfig?.templateDataUrl, localForm.certificateConfig?.templateDataUrl);

  // When user explicitly removes the certificate with a newer removedAt, merge honors removal
  const explicitRemoval = makeForm(
    'form-a',
    markCertificateRemovedForForm(localForm.certificateConfig!, 'form-a', '2026-12-03T12:00:00.000Z')
  );
  const mergedRemoved = mergeRemoteFormPreservingCertificate(localForm, explicitRemoval, 'ws-primary');
  assert.equal(isCertificateOwnedByForm(mergedRemoved.certificateConfig, 'form-a'), false);
  assert.equal(mergedRemoved.certificateConfig?.removedAt, '2026-12-03T12:00:00.000Z');

  // Foreign certificate arriving on remote for form-b is rejected
  const formBLocal = makeForm('form-b');
  const contaminatedRemote = makeForm('form-b', makeCert({ ownerFormId: 'form-a' }));
  const mergedB = mergeRemoteFormPreservingCertificate(formBLocal, contaminatedRemote, 'ws-primary');
  assert.equal(isCertificateOwnedByForm(mergedB.certificateConfig, 'form-b'), false);
});

test('CertificateDiskStore persists across reloads and strictly isolates forms and workspaces', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cert-store-test-'));
  try {
    const store1 = new CertificateDiskStore(tmpDir);
    const certA = makeCert({
      ownerFormId: 'form-a',
      templateDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    });

    const saveRes = store1.saveCertificate({
      workspaceId: 'ws-cs',
      formId: 'form-a',
      certificateConfig: certA,
    });
    assert.equal(saveRes.ok, true);
    assert.ok(saveRes.savedAt);

    // Reload from disk with a brand new store instance
    const store2 = new CertificateDiskStore(tmpDir);
    const loadedA = store2.getCertificate('ws-cs', 'form-a');
    assert.ok(loadedA);
    assert.equal(loadedA.formId, 'form-a');
    assert.equal(loadedA.certificateConfig.ownerFormId, 'form-a');
    assert.equal(loadedA.certificateConfig.templateDataUrl, certA.templateDataUrl);

    // Must NOT show up on Form B or another workspace
    assert.equal(store2.getCertificate('ws-cs', 'form-b'), null);
    assert.equal(store2.getCertificate('ws-other', 'form-a'), null);

    // Explicit delete removes only Form A
    assert.equal(store2.deleteCertificate('ws-cs', 'form-a'), true);
    const store3 = new CertificateDiskStore(tmpDir);
    assert.equal(store3.getCertificate('ws-cs', 'form-a'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
