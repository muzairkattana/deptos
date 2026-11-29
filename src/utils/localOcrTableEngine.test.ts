import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePlainTextFallbackToGrid,
  reconstructGridFromPositionedTokens,
  type PositionedToken,
} from './localOcrTableEngine';

test('reconstructGridFromPositionedTokens reconstructs multi-column spreadsheet tables and strips Excel A/B/C & row-index chrome', () => {
  const tokens: PositionedToken[] = [
    // Spreadsheet A/B/C/D column chrome row (y=10..24)
    { text: 'A', x0: 80, y0: 10, x1: 92, y1: 24, confidence: 95 },
    { text: 'B', x0: 240, y0: 10, x1: 252, y1: 24, confidence: 95 },
    { text: 'C', x0: 430, y0: 10, x1: 442, y1: 24, confidence: 95 },
    { text: 'D', x0: 610, y0: 10, x1: 622, y1: 24, confidence: 95 },

    // Real Header row (y=40..54)
    { text: '1', x0: 10, y0: 40, x1: 20, y1: 54, confidence: 95 },
    { text: 'Full', x0: 60, y0: 40, x1: 92, y1: 54, confidence: 96 },
    { text: 'Name', x0: 98, y0: 40, x1: 140, y1: 54, confidence: 96 },
    { text: 'Registration', x0: 210, y0: 40, x1: 295, y1: 54, confidence: 96 },
    { text: 'No', x0: 301, y0: 40, x1: 320, y1: 54, confidence: 96 },
    { text: 'Department', x0: 400, y0: 40, x1: 488, y1: 54, confidence: 96 },
    { text: 'Status', x0: 590, y0: 40, x1: 640, y1: 54, confidence: 96 },

    // Data row 1 (y=75..89)
    { text: '2', x0: 10, y0: 75, x1: 20, y1: 89, confidence: 95 },
    { text: 'MUHAMMAD', x0: 60, y0: 75, x1: 138, y1: 89, confidence: 95 },
    { text: 'UZAIR', x0: 144, y0: 75, x1: 184, y1: 89, confidence: 95 },
    { text: '23MDBCS488', x0: 210, y0: 75, x1: 302, y1: 89, confidence: 95 },
    { text: 'Computer', x0: 400, y0: 75, x1: 468, y1: 89, confidence: 95 },
    { text: 'Science', x0: 474, y0: 75, x1: 530, y1: 89, confidence: 95 },
    { text: 'Paid', x0: 590, y0: 75, x1: 625, y1: 89, confidence: 95 },

    // Data row 2 (y=110..124)
    { text: '3', x0: 10, y0: 110, x1: 20, y1: 124, confidence: 95 },
    { text: 'Ali', x0: 60, y0: 110, x1: 84, y1: 124, confidence: 95 },
    { text: 'Hassan', x0: 90, y0: 110, x1: 142, y1: 124, confidence: 95 },
    { text: '23MDBCS287', x0: 210, y0: 110, x1: 302, y1: 124, confidence: 95 },
    { text: 'Computer', x0: 400, y0: 110, x1: 468, y1: 124, confidence: 95 },
    { text: 'Science', x0: 474, y0: 110, x1: 530, y1: 124, confidence: 95 },
    { text: 'Paid', x0: 590, y0: 110, x1: 625, y1: 124, confidence: 95 },
  ];

  const grid = reconstructGridFromPositionedTokens(tokens);
  assert.equal(grid.length, 3);
  assert.deepEqual(grid[0], ['Full Name', 'Registration No', 'Department', 'Status']);
  assert.deepEqual(grid[1], ['MUHAMMAD UZAIR', '23MDBCS488', 'Computer Science', 'Paid']);
  assert.deepEqual(grid[2], ['Ali Hassan', '23MDBCS287', 'Computer Science', 'Paid']);
});

test('parsePlainTextFallbackToGrid parses multi-space tables and key-value blocks cleanly', () => {
  const kv = parsePlainTextFallbackToGrid('Full Name: Sara Khan\nReg No: 24MDBCS102\nStatus: Verified');
  assert.deepEqual(kv, [
    ['Full Name', 'Reg No', 'Status'],
    ['Sara Khan', '24MDBCS102', 'Verified'],
  ]);

  const spaced = parsePlainTextFallbackToGrid('Name   Roll No   Marks\nBilal   101   94\nAyesha   102   98');
  assert.deepEqual(spaced, [
    ['Name', 'Roll No', 'Marks'],
    ['Bilal', '101', '94'],
    ['Ayesha', '102', '98'],
  ]);
});
