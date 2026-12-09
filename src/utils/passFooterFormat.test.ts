import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPassInstitutionLabel,
  isExcludedVerifiedExportColumn,
  truncateTextToMaxWidth,
} from './passFooterFormat';

describe('passFooterFormat', () => {
  it('deduplicates university name when department name already contains it', () => {
    const label = formatPassInstitutionLabel(
      'University of Engineering and Technology Mardan — Central Portal',
      'University of Engineering and Technology Mardan'
    );
    assert.equal(label, 'University of Engineering and Technology Mardan — Central Portal');
  });

  it('joins distinct department and university names cleanly', () => {
    const label = formatPassInstitutionLabel(
      'Department of Computer Science',
      'UET Mardan'
    );
    assert.equal(label, 'Department of Computer Science · UET Mardan');
  });

  it('truncates long footer text cleanly to fit inside maxWidth without overflow', () => {
    const measure = (s: string) => s.length * 10;
    const result = truncateTextToMaxWidth(
      'University of Engineering and Technology Mardan — Central Portal',
      300,
      measure
    );
    assert.ok(measure(result) <= 300);
    assert.ok(result.endsWith('…'));
  });

  it('identifies Verified / Record Status columns to exclude from exports', () => {
    assert.equal(isExcludedVerifiedExportColumn('Verified'), true);
    assert.equal(isExcludedVerifiedExportColumn('Record Status'), true);
    assert.equal(isExcludedVerifiedExportColumn('Verification Status'), true);
    assert.equal(isExcludedVerifiedExportColumn('Attendance Status'), false);
    assert.equal(isExcludedVerifiedExportColumn('Full Name'), false);
  });
});
