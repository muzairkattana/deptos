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

test('reconstructGridFromPositionedTokens locks exact column headers and blank cells with gridline dividers & headerBandY', () => {
  const tokens: PositionedToken[] = [
    // Sheet tab chrome above table (y=5..18)
    { text: 'Form_Responses', x0: 45, y0: 5, x1: 155, y1: 18, confidence: 95 },

    // Spreadsheet A/B/C/D letters (y=26..38)
    { text: 'A', x0: 90, y0: 26, x1: 100, y1: 38, confidence: 95 },
    { text: 'B', x0: 260, y0: 26, x1: 270, y1: 38, confidence: 95 },
    { text: 'C', x0: 450, y0: 26, x1: 460, y1: 38, confidence: 95 },
    { text: 'D', x0: 620, y0: 26, x1: 630, y1: 38, confidence: 95 },

    // Colored Header Row (y=50..66) with filter chevron "v" artifacts
    { text: '1', x0: 12, y0: 50, x1: 22, y1: 66, confidence: 95 },
    { text: 'Email', x0: 46, y0: 50, x1: 88, y1: 66, confidence: 97 },
    { text: 'Address', x0: 94, y0: 50, x1: 155, y1: 66, confidence: 97 },
    { text: 'v', x0: 175, y0: 52, x1: 184, y1: 64, confidence: 90 },
    { text: 'Full', x0: 208, y0: 50, x1: 238, y1: 66, confidence: 97 },
    { text: 'Name', x0: 244, y0: 50, x1: 290, y1: 66, confidence: 97 },
    { text: 'v', x0: 365, y0: 52, x1: 374, y1: 64, confidence: 90 },
    { text: 'Registration', x0: 392, y0: 50, x1: 478, y1: 66, confidence: 97 },
    { text: 'No', x0: 484, y0: 50, x1: 506, y1: 66, confidence: 97 },
    { text: 'Payment', x0: 562, y0: 50, x1: 625, y1: 66, confidence: 97 },
    { text: 'Status', x0: 630, y0: 50, x1: 676, y1: 66, confidence: 97 },

    // Data row 1 with ALL cells present (y=85..100)
    { text: '2', x0: 12, y0: 85, x1: 22, y1: 100, confidence: 95 },
    { text: 'uzair@gmail.com', x0: 46, y0: 85, x1: 170, y1: 100, confidence: 95 },
    { text: 'Muhammad', x0: 208, y0: 85, x1: 288, y1: 100, confidence: 95 },
    { text: 'Uzair', x0: 294, y0: 85, x1: 334, y1: 100, confidence: 95 },
    { text: '23MDBCS488', x0: 392, y0: 85, x1: 492, y1: 100, confidence: 95 },
    { text: 'Paid', x0: 565, y0: 85, x1: 602, y1: 100, confidence: 95 },

    // Data row 2 with BLANK Registration No cell — Payment Status MUST NOT shift left! (y=120..135)
    { text: '3', x0: 12, y0: 120, x1: 22, y1: 135, confidence: 95 },
    { text: 'ali@gmail.com', x0: 46, y0: 120, x1: 152, y1: 135, confidence: 95 },
    { text: 'Ali', x0: 208, y0: 120, x1: 230, y1: 135, confidence: 95 },
    { text: 'Hassan', x0: 236, y0: 120, x1: 290, y1: 135, confidence: 95 },
    { text: 'Paid', x0: 565, y0: 120, x1: 602, y1: 135, confidence: 95 },
  ];

  const grid = reconstructGridFromPositionedTokens(tokens, {
    colDividers: [5, 36, 195, 382, 550, 700],
    headerBandY: [46, 70],
  });

  assert.equal(grid.length, 3);
  assert.deepEqual(grid[0], ['Email Address', 'Full Name', 'Registration No', 'Payment Status']);
  assert.deepEqual(grid[1], ['uzair@gmail.com', 'Muhammad Uzair', '23MDBCS488', 'Paid']);
  assert.deepEqual(grid[2], ['ali@gmail.com', 'Ali Hassan', '', 'Paid']);
});

