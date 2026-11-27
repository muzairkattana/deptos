import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNameOnlyCertificateConfig,
  createDefaultCertificateConfig,
  sanitizeCertificateFileName,
} from './certificateEngine';
import { evaluateLocalCopilotCommand } from './copilotActions';
import { GROQ_MODELS } from './aiServerHelpers';
import { createDemoWorkspaceData } from '../data/seedData';

test('buildNameOnlyCertificateConfig enforces strictly participantName only and strips all other fields', () => {
  const demo = createDemoWorkspaceData();
  const form = demo.forms[0];
  const base = createDefaultCertificateConfig(form, demo.settings);

  // Turn on extra fields and inject a legacy qrCode field
  const noisyConfig = {
    ...base,
    fields: [
      ...base.fields.map((f) => ({ ...f, enabled: true })),
      {
        key: 'qrCode' as unknown as 'participantName',
        label: 'QR Code',
        enabled: true,
        x: 85,
        y: 85,
        maxWidth: 15,
        fontSize: 20,
        fontFamily: 'Georgia, serif' as const,
        fontWeight: '700' as const,
        color: '#000000',
        align: 'center' as const,
      },
    ],
  };

  const nameOnly = buildNameOnlyCertificateConfig(noisyConfig, '#1E3A8A');
  const enabledFields = nameOnly.fields.filter((f) => f.enabled);

  assert.equal(enabledFields.length, 1);
  assert.equal(enabledFields[0].key, 'participantName');
  assert.equal(enabledFields[0].color, '#1E3A8A');
  assert.equal(
    nameOnly.fields.some((f) => (f.key as string) === 'qrCode'),
    false
  );
});

test('sanitizeCertificateFileName creates clean deduplicated filenames for bulk ZIP export', () => {
  const used = new Set<string>();
  const f1 = sanitizeCertificateFileName('Zara Mansoor', 0, used);
  const f2 = sanitizeCertificateFileName('Zara Mansoor', 1, used);
  const f3 = sanitizeCertificateFileName('Zara Mansoor!', 2, used);
  const f4 = sanitizeCertificateFileName('   ', 3, used);

  assert.equal(f1, 'zara_mansoor_certificate');
  assert.equal(f2, 'zara_mansoor_2_certificate');
  assert.equal(f3, 'zara_mansoor_3_certificate');
  assert.equal(f4, 'participant_4_certificate');
});

test('evaluateLocalCopilotCommand triggers bulk certificate download (PDF & ZIP)', () => {
  const demo = createDemoWorkspaceData();
  const pdfHit = evaluateLocalCopilotCommand('Download all certificates', demo);
  assert.ok(pdfHit);
  assert.equal(pdfHit.actions.length, 1);
  assert.equal(pdfHit.actions[0].type, 'download_all_certificates');
  assert.equal(pdfHit.actions[0].payload.format, 'pdf');

  const zipHit = evaluateLocalCopilotCommand('Download all certificates as zip', demo);
  assert.ok(zipHit);
  assert.equal(zipHit.actions[0].type, 'download_all_certificates');
  assert.equal(zipHit.actions[0].payload.format, 'zip');
});

test('evaluateLocalCopilotCommand handles verify all pending, add note, add contact, add participant, and deep navigation', () => {
  const demo = createDemoWorkspaceData();

  const verifyHit = evaluateLocalCopilotCommand('Verify all pending records', demo);
  assert.ok(verifyHit);
  assert.equal(verifyHit.actions[0]?.type, 'verify_records');
  assert.equal(verifyHit.actions[0]?.payload.status, 'Verified');

  const noteHit = evaluateLocalCopilotCommand('Add note: Prepare stage audio and podium mics', demo);
  assert.ok(noteHit);
  assert.equal(noteHit.actions[0]?.type, 'add_note');
  assert.equal(noteHit.actions[0]?.payload.content, 'Prepare stage audio and podium mics');

  const contactHit = evaluateLocalCopilotCommand(
    'Add contact Dr. Tariq - Dean +923001234567 tariq@uetm.edu.pk',
    demo
  );
  assert.ok(contactHit);
  assert.equal(contactHit.actions[0]?.type, 'add_contact');
  assert.equal(contactHit.actions[0]?.payload.email, 'tariq@uetm.edu.pk');

  const recHit = evaluateLocalCopilotCommand(
    'Add participant Ali Raza ali@uetm.edu.pk',
    demo
  );
  assert.ok(recHit);
  assert.equal(recHit.actions[0]?.type, 'add_record');
  assert.equal(recHit.actions[0]?.payload.fullName, 'Ali Raza');
  assert.equal(recHit.actions[0]?.payload.email, 'ali@uetm.edu.pk');

  const qrNav = evaluateLocalCopilotCommand('Open QR scanner', demo);
  assert.ok(qrNav);
  assert.equal(qrNav.actions[0]?.type, 'navigate');
  assert.equal(qrNav.actions[0]?.payload.tab, 'tools');
  assert.equal(qrNav.actions[0]?.payload.subTab, 'qr-scanner');

  const certNav = evaluateLocalCopilotCommand('Open certificates', demo);
  assert.ok(certNav);
  assert.equal(certNav.actions[0]?.type, 'navigate');
  assert.equal(certNav.actions[0]?.payload.tab, 'forms');
  assert.equal(certNav.actions[0]?.payload.subTab, 'certificates');
});

test('GROQ_MODELS uses valid active production Groq model identifiers', () => {
  assert.equal(GROQ_MODELS.versatile, 'llama-3.3-70b-versatile');
  assert.equal(GROQ_MODELS.fast, 'llama-3.1-8b-instant');
  assert.equal(GROQ_MODELS.vision, 'meta-llama/llama-4-scout-17b-16e-instruct');
  assert.equal(GROQ_MODELS.whisper, 'whisper-large-v3-turbo');
});
