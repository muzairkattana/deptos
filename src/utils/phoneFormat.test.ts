import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  enforceExactStringCellsInWorksheet,
  extractExactSpreadsheetCellString,
  formatCsvCellPreservingPhone,
  isPhoneColumnHeader,
  looksLikePhoneValue,
  preserveExactPhoneString,
} from './phoneFormat';

describe('phoneFormat', () => {
  it('identifies phone column headers accurately without matching reg/CNIC numbers', () => {
    assert.equal(isPhoneColumnHeader('Phone Number'), true);
    assert.equal(isPhoneColumnHeader('WhatsApp / Mobile'), true);
    assert.equal(isPhoneColumnHeader('Contact'), true);
    assert.equal(isPhoneColumnHeader('Registration Number'), false);
    assert.equal(isPhoneColumnHeader('CNIC Number'), false);
    assert.equal(isPhoneColumnHeader('Roll No'), false);
  });

  it('preserves leading + and country codes from spreadsheet formatted cells', () => {
    assert.equal(
      extractExactSpreadsheetCellString(
        { t: 'n', v: 923433885835, w: '+92 343 3885835', z: '+00 000 0000000' },
        { isPhoneColumn: true }
      ),
      '+92 343 3885835'
    );

    assert.equal(
      extractExactSpreadsheetCellString(
        { t: 's', v: '+923433885835' },
        { isPhoneColumn: true }
      ),
      '+923433885835'
    );
  });

  it('restores leading + when Excel stored +923433885835 as a formula or custom + format', () => {
    assert.equal(
      extractExactSpreadsheetCellString(
        { t: 'n', v: 923433885835, f: '+923433885835', w: '9.23E+11' },
        { isPhoneColumn: true }
      ),
      '+923433885835'
    );

    assert.equal(
      extractExactSpreadsheetCellString(
        { t: 'n', v: 923001234567, z: '+0', w: '9.23E+11' },
        { isPhoneColumn: true }
      ),
      '+923001234567'
    );
  });

  it('prevents scientific notation on numeric phone cells without +', () => {
    assert.equal(
      extractExactSpreadsheetCellString(
        { t: 'n', v: 923433885835, w: '9.23434E+11' },
        { isPhoneColumn: true }
      ),
      '923433885835'
    );
  });

  it('strips Excel escape apostrophe while preserving leading zero and +', () => {
    assert.equal(preserveExactPhoneString("'+92 343 3885835"), '+92 343 3885835');
    assert.equal(preserveExactPhoneString("'03433885835"), '03433885835');
    assert.equal(preserveExactPhoneString('=+923433885835'), '+923433885835');
  });

  it('exports international phone numbers verbatim in CSV while neutralizing formulas', () => {
    assert.equal(formatCsvCellPreservingPhone('+92 343 3885835'), '"+92 343 3885835"');
    assert.equal(formatCsvCellPreservingPhone('+1-202-555-0194'), '"+1-202-555-0194"');
    assert.equal(formatCsvCellPreservingPhone('=SUM(A1:A2)'), '"\'=SUM(A1:A2)"');
    assert.equal(formatCsvCellPreservingPhone('+CMD|calc'), '"\'+CMD|calc"');
  });

  it('forces Excel worksheet phone cells to string type @ format', () => {
    const ws: Record<string, any> = {
      '!ref': 'A1:B2',
      A1: { t: 's', v: 'Name' },
      B1: { t: 's', v: 'Phone Number' },
      A2: { t: 's', v: 'Ayesha Khan' },
      B2: { t: 's', v: '+92 343 3885835', f: '+923433885835' },
    };
    enforceExactStringCellsInWorksheet(ws, new Set([1]));
    assert.equal(ws.B2.t, 's');
    assert.equal(ws.B2.z, '@');
    assert.equal(ws.B2.f, undefined);
    assert.equal(ws.B2.v, '+92 343 3885835');
    assert.equal(looksLikePhoneValue('+92 343 3885835'), true);
  });
});
