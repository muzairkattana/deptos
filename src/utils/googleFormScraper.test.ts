import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSafeGoogleFormEmbedUrl,
  parseCsvRows,
  parseCsvToTitledResponses,
  parseGoogleFormPublicHtml,
  validateGoogleFormUrl,
  validateGoogleSheetUrl,
} from './googleFormScraper';
import { mapTitledResponsesToRecords } from './formSync';
import { createDemoWorkspaceData } from '../data/seedData';

test('validateGoogleFormUrl accepts valid Google Form & forms.gle URLs and rejects SSRF / non-Google hosts', () => {
  const editUrl = validateGoogleFormUrl('https://docs.google.com/forms/d/1FAIpQLScExampleFormId12345/edit');
  assert.equal(editUrl.ok, true);
  assert.equal(editUrl.apiFormId, '1FAIpQLScExampleFormId12345');
  assert.equal(
    editUrl.normalizedUrl,
    'https://docs.google.com/forms/d/1FAIpQLScExampleFormId12345/viewform'
  );

  const pubUrl = validateGoogleFormUrl('https://docs.google.com/forms/d/e/1FAIpQLSePublicFormKey99999/viewform?usp=sf_link');
  assert.equal(pubUrl.ok, true);
  assert.equal(pubUrl.publicResponderId, '1FAIpQLSePublicFormKey99999');

  const shortUrl = validateGoogleFormUrl('https://forms.gle/AbCdEf12345');
  assert.equal(shortUrl.ok, true);
  assert.equal(shortUrl.isShortLink, true);

  // Security rejections
  assert.equal(validateGoogleFormUrl('http://docs.google.com/forms/d/123456789012/viewform').ok, false);
  assert.equal(validateGoogleFormUrl('https://127.0.0.1/forms/d/123456789012/viewform').ok, false);
  assert.equal(validateGoogleFormUrl('https://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validateGoogleFormUrl('https://evil.example.com/forms/d/123456789012/viewform').ok, false);
  assert.equal(validateGoogleFormUrl('javascript:alert(1)').ok, false);
});

test('validateGoogleSheetUrl extracts spreadsheetId, gid, and builds safe CSV export URL', () => {
  const sheet = validateGoogleSheetUrl(
    'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=123456'
  );
  assert.equal(sheet.ok, true);
  assert.equal(sheet.spreadsheetId, '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
  assert.equal(sheet.gid, '123456');
  assert.equal(
    sheet.csvExportUrl,
    'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/export?format=csv&gid=123456'
  );

  assert.equal(validateGoogleSheetUrl('https://localhost/spreadsheets/d/123456789012/edit').ok, false);
});

test('buildSafeGoogleFormEmbedUrl returns ?embedded=true only for validated docs.google.com forms', () => {
  assert.equal(
    buildSafeGoogleFormEmbedUrl('https://docs.google.com/forms/d/e/1FAIpQLSePublicFormKey99999/viewform'),
    'https://docs.google.com/forms/d/e/1FAIpQLSePublicFormKey99999/viewform?embedded=true'
  );
  assert.equal(buildSafeGoogleFormEmbedUrl('https://evil.example.com/phish'), null);
  assert.equal(buildSafeGoogleFormEmbedUrl('javascript:alert(1)'), null);
});

test('parseGoogleFormPublicHtml extracts form title, description, fields, types, required flags, and options', () => {
  const sampleFbData = [
    null,
    [
      'Official CS Department Hackathon Registration Form',
      [
        [101, 'Full Name', null, 0, [[1111, null, 1]]],
        [102, 'Email Address', null, 0, [[1112, null, 1]]],
        [103, 'WhatsApp Number', null, 0, [[1113, null, 0]]],
        [104, 'Semester', null, 3, [[1114, [['4th'], ['6th'], ['8th']], 1]]],
        [105, 'Track Selection', null, 2, [[1115, [['Web & Cloud'], ['Cyber Security']], 1]]],
        [106, 'Preferred Date', null, 9, [[1116, null, 0]]],
        [107, 'Section Header', null, 8, null],
      ],
      null,
      null,
      null,
      null,
      null,
      null,
      'Annual Computing Hackathon 2026',
    ],
  ];

  const html = `<!doctype html><html><head><title>Annual Computing Hackathon 2026 - Google Forms</title></head><body><script>var FB_PUBLIC_LOAD_DATA_ = ${JSON.stringify(
    sampleFbData
  )};</script></body></html>`;

  const scraped = parseGoogleFormPublicHtml(
    html,
    'https://docs.google.com/forms/d/1FAIpQLScHackathon2026Id/edit'
  );

  assert.equal(scraped.title, 'Annual Computing Hackathon 2026');
  assert.equal(scraped.description, 'Official CS Department Hackathon Registration Form');
  assert.equal(scraped.apiFormId, '1FAIpQLScHackathon2026Id');
  assert.equal(scraped.fields.length, 6);
  assert.equal(scraped.fields[0].id, 'fullName');
  assert.equal(scraped.fields[0].required, true);
  assert.equal(scraped.fields[1].type, 'email');
  assert.equal(scraped.fields[2].type, 'phone');
  assert.equal(scraped.fields[3].type, 'dropdown');
  assert.deepEqual(scraped.fields[3].options, ['4th', '6th', '8th']);
  assert.equal(scraped.fields[4].type, 'radio');
  assert.deepEqual(scraped.fields[4].options, ['Web & Cloud', 'Cyber Security']);
  assert.equal(scraped.fields[5].type, 'date');
});

test('parseCsvRows and parseCsvToTitledResponses map Google Form response CSV into deduplicated DeptOS records', () => {
  const csv = [
    'Timestamp,Full Name,Registration No,Semester,Section,WhatsApp Number,Email Address',
    '"2026-11-26 10:15:00","Ayesha, Khan",CS-2026-101,6th,A,+92 300 5551122,ayesha@uetm.edu.pk',
    '2026-11-26 10:20:00,Bilal Tariq,CS-2026-102,4th,B,+92 321 5553344,bilal@uetm.edu.pk',
  ].join('\n');

  const rows = parseCsvRows(csv);
  assert.equal(rows.length, 3);
  assert.equal(rows[1][1], 'Ayesha, Khan');

  const titled = parseCsvToTitledResponses(csv);
  assert.equal(titled.length, 2);
  assert.equal(titled[0].respondentEmail, 'ayesha@uetm.edu.pk');

  const demo = createDemoWorkspaceData();
  const mapped1 = mapTitledResponsesToRecords(demo.forms[0], titled, [], demo.settings.refPrefix);
  assert.equal(mapped1.length, 2);
  assert.equal(mapped1[0].data.fullName, 'Ayesha, Khan');
  assert.equal(mapped1[1].data.regNo, 'CS-2026-102');

  // Re-importing the exact same CSV produces 0 duplicates
  const mapped2 = mapTitledResponsesToRecords(demo.forms[0], titled, mapped1, demo.settings.refPrefix);
  assert.equal(mapped2.length, 0);
});
