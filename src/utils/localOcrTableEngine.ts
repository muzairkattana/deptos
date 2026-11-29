import { createWorker, PSM } from 'tesseract.js';
import type { ExtractedColumn, ExtractedTableDataset } from './documentTableExtractor';

export interface PositionedToken {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  confidence?: number;
}

export interface TableStructureHints {
  /** Exact horizontal pixel x-positions of vertical column boundaries (sorted ascending) */
  colDividers?: number[];
  /** Vertical pixel range [y0, y1] of a detected colored/dark header strip */
  headerBandY?: [number, number];
}

export type ExtractionProgressCallback = (status: string, percent?: number) => void;

const CHROME_SYMBOLS = new Set([
  '|',
  '¦',
  '▾',
  '▼',
  '⌄',
  '⌃',
  '•',
  '·',
  '—',
  '–',
  '―',
  '_',
  '«',
  '»',
  '▲',
  '▴',
  '△',
  '▽',
]);

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function cleanTokenText(raw: string): string {
  return raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[▾▼⌄⌃▲▴△▽¦]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Cleans trailing spreadsheet UI filter/dropdown chevron artifacts from column headers
 * (e.g., Google Sheets/Excel filter arrows often OCR as a trailing " v", " Y", " |", or " ^").
 */
export function cleanHeaderCellLabel(raw: string): string {
  let cleaned = cleanTokenText(raw)
    .replace(/^[|¦•·\-_]+\s*/, '')
    .replace(/\s*[|¦•·_]+$/, '')
    .trim();

  // Strip isolated trailing dropdown-arrow OCR artifacts like "Full Name v" or "Email Address Y"
  // only when preceded by an actual header word of length >= 2
  cleaned = cleaned.replace(/^(.{2,}?)\s+(?:v|V|\^|\/\\|\\\/)$/, '$1').trim();
  return cleaned;
}

function isSpreadsheetColumnHeaderRow(cells: string[]): boolean {
  const nonEmpty = cells.map((c) => c.trim()).filter(Boolean);
  if (nonEmpty.length < 3) return false;
  const singleLetters = nonEmpty.filter((c) => /^[A-Z]{1,2}$/.test(c));
  return singleLetters.length / nonEmpty.length >= 0.65;
}

function looksLikeDataValue(val: string): boolean {
  const v = val.trim();
  if (!v) return false;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return true; // Email
  if (/\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/.test(v)) return true; // Date / Timestamp
  if (/\d{1,2}:\d{2}(:\d{2})?/.test(v)) return true; // Time
  if (/^\+?\d[\d\s\-()]{8,}$/.test(v)) return true; // Phone / CNIC / long ID
  if (/^\d{2,4}[A-Za-z]{2,6}\d{2,5}$/.test(v)) return true; // Reg No like 23MDBCS488
  if (/^\d+(\.\d+)?$/.test(v)) return true; // Pure number
  return false;
}

function looksLikeHeaderLabel(val: string): boolean {
  const v = cleanHeaderCellLabel(val);
  if (!v || v.length > 48) return false;
  if (looksLikeDataValue(v)) return false;
  // Must contain at least two letters
  const letterCount = (v.match(/[A-Za-z]/g) || []).length;
  return letterCount >= 2;
}

function isPureRowNumberColumn(grid: string[][], headerRowIdx: number): boolean {
  if (grid.length < headerRowIdx + 3 || (grid[0]?.length ?? 0) < 3) return false;
  let numericCount = 0;
  let checked = 0;
  for (let r = headerRowIdx + 1; r < grid.length; r++) {
    const val = (grid[r]?.[0] ?? '').trim();
    if (!val) continue;
    checked++;
    if (/^\d{1,4}\.?$/.test(val)) {
      numericCount++;
    }
  }
  const headerCell = cleanHeaderCellLabel(grid[headerRowIdx]?.[0] ?? '')
    .replace(/[\[\]()#|]/g, '')
    .trim();
  const headerLooksBlankOrIndex =
    headerCell === '' ||
    /^\d{1,2}$/.test(headerCell) ||
    headerCell.length <= 2;
  return checked >= 2 && numericCount / checked >= 0.82 && headerLooksBlankOrIndex;
}

/**
 * Scores candidate top rows to locate the true column-header row while skipping
 * sheet title tabs (e.g. "Form_Responses"), spreadsheet column letters (A, B, C),
 * and avoiding promoting data rows (emails, timestamps, CNICs) into headers.
 */
export function selectTrueHeaderRowIndex(
  grid: string[][],
  rowCentersY?: number[],
  headerBandY?: [number, number]
): number {
  if (grid.length <= 1) return 0;

  const colCount = Math.max(...grid.map((r) => r.length));
  const maxCandidate = Math.min(grid.length - 1, 6);
  let bestIdx = 0;
  let bestScore = -Infinity;

  for (let r = 0; r < maxCandidate; r++) {
    const row = grid[r];
    const nonEmpty = row.map((c) => c.trim()).filter(Boolean);
    if (nonEmpty.length === 0) continue;

    // Disqualify spreadsheet letter bars (A, B, C, D...)
    if (isSpreadsheetColumnHeaderRow(row)) continue;

    // Disqualify 1-cell banner rows (e.g. "Form_Responses" or document heading) when table has >= 3 cols
    if (colCount >= 3 && nonEmpty.length <= 1 && r < maxCandidate - 1) {
      continue;
    }

    const fillRatio = nonEmpty.length / Math.max(1, colCount);
    const labelLikeCount = nonEmpty.filter((c) => looksLikeHeaderLabel(c)).length;
    const dataLikeCount = nonEmpty.filter((c) => looksLikeDataValue(c)).length;
    const labelRatio = labelLikeCount / nonEmpty.length;
    const dataRatio = dataLikeCount / nonEmpty.length;

    let score = fillRatio * 45 + labelRatio * 55 - dataRatio * 75 - r * 3;

    // Strong boost if this row sits inside the visually detected colored header strip
    if (rowCentersY && headerBandY && typeof rowCentersY[r] === 'number') {
      const cy = rowCentersY[r];
      const pad = Math.max(8, (headerBandY[1] - headerBandY[0]) * 0.35);
      if (cy >= headerBandY[0] - pad && cy <= headerBandY[1] + pad) {
        score += 65;
      }
    }

    // Bonus if the NEXT row looks like actual tabular data (classic header -> data transition)
    const nextRow = grid[r + 1];
    if (nextRow) {
      const nextNonEmpty = nextRow.map((c) => c.trim()).filter(Boolean);
      if (nextNonEmpty.length >= Math.max(2, Math.floor(colCount * 0.4))) {
        const nextDataCount = nextNonEmpty.filter((c) => looksLikeDataValue(c)).length;
        if (nextDataCount >= 1) {
          score += 18;
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = r;
    }
  }

  return bestIdx;
}

/**
 * Pure, deterministic 2D spatial table reconstructor.
 * Locks every individual word token into its exact column interval (from visual gridlines
 * or valley-seeking ink projection + header anchor splitting) so column titles and column
 * cell values stay strictly aligned under the same column.
 */
export function reconstructGridFromPositionedTokens(
  rawTokens: PositionedToken[],
  hints?: TableStructureHints
): string[][] {
  const tokens = rawTokens
    .map((t) => ({
      ...t,
      text: cleanTokenText(t.text),
    }))
    .filter((t) => {
      if (!t.text) return false;
      if (CHROME_SYMBOLS.has(t.text)) return false;
      if (typeof t.confidence === 'number' && t.confidence < 18 && t.text.length <= 2) {
        return false;
      }
      return t.x1 > t.x0 && t.y1 > t.y0;
    });

  if (tokens.length === 0) return [];

  const heights = tokens.map((t) => t.y1 - t.y0).filter((h) => h > 2);
  const medianH = Math.max(8, median(heights) || 14);
  const rowTolerance = Math.max(6, medianH * 0.62);

  // 1. Group tokens into horizontal rows by vertical midpoint
  const sortedByY = [...tokens].sort((a, b) => {
    const cyA = (a.y0 + a.y1) / 2;
    const cyB = (b.y0 + b.y1) / 2;
    if (Math.abs(cyA - cyB) <= rowTolerance * 0.35) return a.x0 - b.x0;
    return cyA - cyB;
  });

  const rowsOfTokens: Array<{ avgCy: number; tokens: PositionedToken[] }> = [];
  for (const tok of sortedByY) {
    const cy = (tok.y0 + tok.y1) / 2;
    let bestRow: { avgCy: number; tokens: PositionedToken[] } | null = null;
    let bestDist = Infinity;
    for (const row of rowsOfTokens) {
      const dist = Math.abs(cy - row.avgCy);
      if (dist <= rowTolerance && dist < bestDist) {
        bestDist = dist;
        bestRow = row;
      }
    }
    if (bestRow) {
      bestRow.tokens.push(tok);
      const count = bestRow.tokens.length;
      bestRow.avgCy = (bestRow.avgCy * (count - 1) + cy) / count;
    } else {
      rowsOfTokens.push({ avgCy: cy, tokens: [tok] });
    }
  }

  rowsOfTokens.sort((a, b) => a.avgCy - b.avgCy);
  for (const row of rowsOfTokens) {
    row.tokens.sort((a, b) => a.x0 - b.x0);
  }

  const charWidths = tokens
    .filter((t) => t.text.length >= 2)
    .map((t) => (t.x1 - t.x0) / t.text.length);
  const medianCharW = Math.max(4, median(charWidths) || medianH * 0.55);

  const minX = Math.floor(Math.min(...tokens.map((t) => t.x0)));
  const maxX = Math.ceil(Math.max(...tokens.map((t) => t.x1)));

  // 2. Determine column intervals: prefer exact visual gridline dividers when present
  let columnIntervals: Array<{ x0: number; x1: number }> = [];

  if (hints?.colDividers && hints.colDividers.length >= 3) {
    const sortedDivs = [...hints.colDividers].sort((a, b) => a - b);
    const deduped: number[] = [];
    for (const d of sortedDivs) {
      if (deduped.length === 0 || d - deduped[deduped.length - 1] >= Math.max(18, medianCharW * 2.2)) {
        deduped.push(d);
      }
    }
    if (deduped.length >= 3) {
      for (let i = 0; i < deduped.length - 1; i++) {
        columnIntervals.push({ x0: deduped[i], x1: deduped[i + 1] });
      }
    }
  }

  // Fallback for borderless tables: valley-seeking horizontal ink projection on individual tokens
  if (columnIntervals.length < 2) {
    // Only bridge very tight normal word spaces (<= 1.15 char widths) when computing occupancy
    // so multi-word cells stay together while adjacent columns never fuse
    const tightWordGap = Math.max(medianH * 0.55, medianCharW * 1.15);
    const spanX = Math.max(1, maxX - minX);
    const binSize = Math.max(2, Math.round(medianCharW * 0.5));
    const numBins = Math.min(2400, Math.ceil(spanX / binSize) + 2);
    const binOccupancy = new Array<number>(numBins).fill(0);

    // Exclude sparse 1-token banner rows from polluting the column occupancy profile
    const denseRows =
      rowsOfTokens.filter((r) => r.tokens.length >= 2).length >= 2
        ? rowsOfTokens.filter((r) => r.tokens.length >= 2)
        : rowsOfTokens;

    for (const row of denseRows) {
      const mergedWords: Array<{ x0: number; x1: number }> = [];
      for (const tok of row.tokens) {
        const prev = mergedWords[mergedWords.length - 1];
        if (prev && tok.x0 - prev.x1 <= tightWordGap) {
          prev.x1 = Math.max(prev.x1, tok.x1);
        } else {
          mergedWords.push({ x0: tok.x0, x1: tok.x1 });
        }
      }
      const seen = new Set<number>();
      for (const seg of mergedWords) {
        const startBin = Math.max(0, Math.floor((seg.x0 - minX) / binSize));
        const endBin = Math.min(numBins - 1, Math.floor((seg.x1 - minX) / binSize));
        for (let b = startBin; b <= endBin; b++) {
          seen.add(b);
        }
      }
      for (const b of seen) {
        binOccupancy[b] += 1;
      }
    }

    const totalRows = denseRows.length;
    // Allow 1-2 overflowing rows without fusing two columns together
    const valleyThreshold = totalRows >= 6 ? Math.max(2, Math.floor(totalRows * 0.16)) : 1;

    const rawBands: Array<{ x0: number; x1: number }> = [];
    let bandStart = -1;
    for (let b = 0; b < numBins; b++) {
      const active = binOccupancy[b] >= valleyThreshold;
      if (active && bandStart === -1) {
        bandStart = b;
      } else if (!active && bandStart !== -1) {
        rawBands.push({
          x0: minX + bandStart * binSize,
          x1: minX + b * binSize,
        });
        bandStart = -1;
      }
    }
    if (bandStart !== -1) {
      rawBands.push({
        x0: minX + bandStart * binSize,
        x1: minX + numBins * binSize,
      });
    }

    // Merge tiny gaps narrower than ~1.25 char widths (intra-cell spaces like "Full Name" or "Computer Science")
    const mergedBands: Array<{ x0: number; x1: number }> = [];
    for (const band of rawBands) {
      const prev = mergedBands[mergedBands.length - 1];
      if (prev && band.x0 - prev.x1 < medianCharW * 1.25) {
        prev.x1 = band.x1;
      } else {
        mergedBands.push({ ...band });
      }
    }

    // Refine bands using header-row anchor splits: if a detected header row has two distinct
    // phrases separated by a wide gutter inside a single band, split that band at the gutter
    const candidateHeaderRow =
      hints?.headerBandY
        ? rowsOfTokens.find((r) => {
            const pad = Math.max(8, (hints.headerBandY![1] - hints.headerBandY![0]) * 0.35);
            return r.avgCy >= hints.headerBandY![0] - pad && r.avgCy <= hints.headerBandY![1] + pad;
          })
        : denseRows[0];

    if (candidateHeaderRow && candidateHeaderRow.tokens.length >= 2) {
      const headerPhrases: Array<{ x0: number; x1: number }> = [];
      const headerPhraseGap = Math.max(medianH * 0.85, medianCharW * 1.85);
      for (const tok of candidateHeaderRow.tokens) {
        const prev = headerPhrases[headerPhrases.length - 1];
        if (prev && tok.x0 - prev.x1 <= headerPhraseGap) {
          prev.x1 = Math.max(prev.x1, tok.x1);
        } else {
          headerPhrases.push({ x0: tok.x0, x1: tok.x1 });
        }
      }

      const refinedBands: Array<{ x0: number; x1: number }> = [];
      for (const band of mergedBands) {
        const insideHeaders = headerPhrases.filter(
          (hp) => hp.x1 > band.x0 && hp.x0 < band.x1
        );
        if (insideHeaders.length >= 2) {
          let currentStart = band.x0;
          for (let h = 0; h < insideHeaders.length - 1; h++) {
            const gapLeft = insideHeaders[h].x1;
            const gapRight = insideHeaders[h + 1].x0;
            if (gapRight - gapLeft >= medianCharW * 1.6) {
              // Pick the lowest-occupancy bin inside [gapLeft, gapRight] as the exact split x
              const bStart = Math.max(0, Math.floor((gapLeft - minX) / binSize));
              const bEnd = Math.min(numBins - 1, Math.ceil((gapRight - minX) / binSize));
              let bestBin = Math.floor((bStart + bEnd) / 2);
              let minOcc = Infinity;
              for (let b = bStart; b <= bEnd; b++) {
                if (binOccupancy[b] < minOcc) {
                  minOcc = binOccupancy[b];
                  bestBin = b;
                }
              }
              const splitX = minX + bestBin * binSize;
              refinedBands.push({ x0: currentStart, x1: splitX });
              currentStart = splitX;
            }
          }
          refinedBands.push({ x0: currentStart, x1: band.x1 });
        } else {
          refinedBands.push(band);
        }
      }
      columnIntervals = refinedBands;
    } else {
      columnIntervals = mergedBands;
    }
  }

  // 3. Assign EVERY individual word token directly to its exact column interval
  let grid: string[][];
  let rowCenters: number[] = [];

  if (columnIntervals.length >= 2 && columnIntervals.length <= 40) {
    // Expand column boundaries halfway into the inter-column gutters so tokens near edges snap cleanly
    const expandedIntervals = columnIntervals.map((band, idx) => {
      const prev = columnIntervals[idx - 1];
      const next = columnIntervals[idx + 1];
      return {
        x0: prev ? (prev.x1 + band.x0) / 2 : Math.min(minX - 10, band.x0 - 10),
        x1: next ? (band.x1 + next.x0) / 2 : Math.max(maxX + 10, band.x1 + 10),
        coreX0: band.x0,
        coreX1: band.x1,
      };
    });

    grid = rowsOfTokens.map((row) => {
      const buckets: PositionedToken[][] = Array.from(
        { length: expandedIntervals.length },
        () => []
      );
      for (const tok of row.tokens) {
        const tokCenter = (tok.x0 + tok.x1) / 2;
        let bestCol = 0;
        let bestScore = -Infinity;

        for (let c = 0; c < expandedIntervals.length; c++) {
          const iv = expandedIntervals[c];
          const overlap = Math.max(0, Math.min(tok.x1, iv.x1) - Math.max(tok.x0, iv.x0));
          const tokenW = Math.max(1, tok.x1 - tok.x0);
          const overlapRatio = overlap / tokenW;
          const centerInside = tokCenter >= iv.x0 && tokCenter <= iv.x1;
          const distToCore = Math.abs(tokCenter - (iv.coreX0 + iv.coreX1) / 2);
          const score =
            (centerInside ? 2000 : 0) + overlapRatio * 1000 - distToCore * 0.05;
          if (score > bestScore) {
            bestScore = score;
            bestCol = c;
          }
        }
        buckets[bestCol].push(tok);
      }

      return buckets.map((bucket) =>
        bucket
          .sort((a, b) => a.x0 - b.x0)
          .map((t) => t.text)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
      );
    });
    rowCenters = rowsOfTokens.map((r) => r.avgCy);
  } else {
    // Single-column or fallback segment alignment
    const intraCellGap = Math.max(medianH * 0.95, medianCharW * 2.0);
    const rowSegs = rowsOfTokens.map((row) => {
      const segs: string[] = [];
      let prevX1 = -Infinity;
      for (const tok of row.tokens) {
        if (segs.length > 0 && tok.x0 - prevX1 <= intraCellGap) {
          segs[segs.length - 1] = `${segs[segs.length - 1]} ${tok.text}`.trim();
        } else {
          segs.push(tok.text);
        }
        prevX1 = Math.max(prevX1, tok.x1);
      }
      return segs;
    });
    const maxCols = Math.min(40, Math.max(...rowSegs.map((s) => s.length)));
    grid = rowSegs.map((segs) =>
      Array.from({ length: maxCols }, (_, i) => segs[i] ?? '')
    );
    rowCenters = rowsOfTokens.map((r) => r.avgCy);
  }

  // 4. Drop empty rows while keeping rowCenters aligned
  const filteredGrid: string[][] = [];
  const filteredCenters: number[] = [];
  for (let r = 0; r < grid.length; r++) {
    if (grid[r].some((cell) => cell.trim().length > 0)) {
      filteredGrid.push(grid[r]);
      filteredCenters.push(rowCenters[r] ?? 0);
    }
  }
  grid = filteredGrid;
  rowCenters = filteredCenters;

  if (grid.length === 0) return [];

  // 5. Locate the TRUE column header row (skips sheet title tabs & A/B/C letter chrome)
  const headerIdx = selectTrueHeaderRowIndex(grid, rowCenters, hints?.headerBandY);
  if (headerIdx > 0) {
    grid = grid.slice(headerIdx);
  }

  // Strip pure spreadsheet gutter row-index column (1, 2, 3...) on the far left
  if (isPureRowNumberColumn(grid, 0)) {
    grid = grid.map((r) => r.slice(1));
  }

  // 6. Clean dropdown/filter icon artifacts from the header row
  if (grid.length > 0) {
    grid[0] = grid[0].map((cell) => cleanHeaderCellLabel(cell));
  }

  // 7. Prune completely empty or phantom noise-sliver columns (e.g. stray header fragment with zero data)
  const numCols = grid[0]?.length ?? 0;
  if (numCols > 1) {
    const dataRowCount = Math.max(0, grid.length - 1);
    const keepColIndices: number[] = [];
    for (let c = 0; c < numCols; c++) {
      const headerText = (grid[0]?.[c] ?? '').trim();
      const nonEmptyDataCount = grid
        .slice(1)
        .filter((r) => (r[c] ?? '').trim().length > 0).length;
      const isPhantomSliver =
        dataRowCount >= 2 &&
        nonEmptyDataCount === 0 &&
        headerText.length <= 4;
      if ((headerText.length > 0 || nonEmptyDataCount >= 1) && !isPhantomSliver) {
        keepColIndices.push(c);
      }
    }
    if (keepColIndices.length > 0 && keepColIndices.length < numCols) {
      grid = grid.map((r) => keepColIndices.map((c) => r[c] ?? ''));
    }
  }

  return grid;
}

/**
 * Fallback parser for unstructured OCR plain text (when spatial clustering finds only 1 column).
 */
export function parsePlainTextFallbackToGrid(rawText: string): string[][] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return [];

  const multiSpaceCount = lines.filter((l) => /\s{2,}|\t|\|/.test(l)).length;
  if (multiSpaceCount >= Math.max(2, Math.floor(lines.length * 0.45))) {
    return lines.map((l) =>
      l
        .split(/\t|\||\s{2,}/)
        .map((c) => c.trim())
        .filter((c) => c.length > 0)
    );
  }

  const kvLines = lines.filter((l) => /^[^:]{2,40}:\s+.+$/.test(l));
  if (kvLines.length >= 2) {
    const keys: string[] = [];
    const vals: string[] = [];
    for (const l of kvLines) {
      const idx = l.indexOf(':');
      keys.push(l.slice(0, idx).trim());
      vals.push(l.slice(idx + 1).trim());
    }
    return [keys, vals];
  }

  return [['Extracted Content'], ...lines.map((l) => [l])];
}

interface HeaderCellCrop {
  dataUrl: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

interface PreprocessedImageResult {
  fullImageDataUrl: string;
  headerCellCrops?: HeaderCellCrop[];
  headerStripDataUrl?: string;
  headerStripOffset?: { x: number; y: number; scale: number; pad: number };
  hints: TableStructureHints;
}

/**
 * Computer-vision image preprocessor for tables & spreadsheets:
 * 1. Auto-crops dark letterbox borders (e.g. phone screenshots with black framing).
 * 2. Upscales dense tables up to ~2800px wide for crisp OCR of small spreadsheet cells.
 * 3. Detects dark/colored header bars (purple, navy, green, charcoal with white text)
 *    and cleanly inverts them to crisp black-on-white so Tesseract reads EVERY header title!
 * 4. Detects vertical column gridlines directly from pixels and gently whitens gridlines
 *    so borders never get misread as "|" or "I" while locking column boundaries exactly.
 */
async function preprocessImageAndDetectStructure(
  source: File | string
): Promise<PreprocessedImageResult> {
  const dataUrl =
    typeof source === 'string'
      ? source
      : await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Could not read the selected image file.'));
          reader.readAsDataURL(source);
        });

  return new Promise<PreprocessedImageResult>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const rawW = img.naturalWidth || img.width;
      const rawH = img.naturalHeight || img.height;
      if (!rawW || !rawH) {
        resolve({ fullImageDataUrl: dataUrl, hints: {} });
        return;
      }

      // Step 1: Analyze raw image on a small probe canvas to auto-crop solid dark letterbox frames
      const probeCanvas = document.createElement('canvas');
      probeCanvas.width = rawW;
      probeCanvas.height = rawH;
      const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
      if (!probeCtx) {
        resolve({ fullImageDataUrl: dataUrl, hints: {} });
        return;
      }
      probeCtx.fillStyle = '#FFFFFF';
      probeCtx.fillRect(0, 0, rawW, rawH);
      probeCtx.drawImage(img, 0, 0, rawW, rawH);

      const probeData = probeCtx.getImageData(0, 0, rawW, rawH).data;
      const rowIsDarkBorder = (y: number): boolean => {
        let bright = 0;
        const step = Math.max(1, Math.floor(rawW / 80));
        let count = 0;
        for (let x = 0; x < rawW; x += step) {
          const i = (y * rawW + x) * 4;
          const lum = 0.299 * probeData[i] + 0.587 * probeData[i + 1] + 0.114 * probeData[i + 2];
          if (lum > 42) bright++;
          count++;
        }
        return count > 0 && bright / count < 0.08;
      };
      const colIsDarkBorder = (x: number, y0: number, y1: number): boolean => {
        let bright = 0;
        const step = Math.max(1, Math.floor((y1 - y0) / 80));
        let count = 0;
        for (let y = y0; y < y1; y += step) {
          const i = (y * rawW + x) * 4;
          const lum = 0.299 * probeData[i] + 0.587 * probeData[i + 1] + 0.114 * probeData[i + 2];
          if (lum > 42) bright++;
          count++;
        }
        return count > 0 && bright / count < 0.08;
      };

      let cropTop = 0;
      let cropBottom = rawH;
      while (cropTop < rawH - 30 && rowIsDarkBorder(cropTop)) cropTop++;
      while (cropBottom > cropTop + 30 && rowIsDarkBorder(cropBottom - 1)) cropBottom--;

      let cropLeft = 0;
      let cropRight = rawW;
      while (cropLeft < rawW - 30 && colIsDarkBorder(cropLeft, cropTop, cropBottom)) cropLeft++;
      while (cropRight > cropLeft + 30 && colIsDarkBorder(cropRight - 1, cropTop, cropBottom)) {
        cropRight--;
      }

      // Only accept crop if it leaves a meaningful document region
      if (cropRight - cropLeft < rawW * 0.25 || cropBottom - cropTop < rawH * 0.15) {
        cropLeft = 0;
        cropTop = 0;
        cropRight = rawW;
        cropBottom = rawH;
      }

      const srcW = cropRight - cropLeft;
      const srcH = cropBottom - cropTop;

      // Step 2: Upscale dense screenshots so tiny 9-12px cells become sharp 22-28px characters
      let scale = 1;
      if (srcW < 2600) {
        scale = Math.min(2.8, 2800 / srcW);
      } else if (srcW > 3400) {
        scale = 3400 / srcW;
      }

      const targetW = Math.max(1, Math.round(srcW * scale));
      const targetH = Math.max(1, Math.round(srcH * scale));
      const pad = 28;

      const canvas = document.createElement('canvas');
      canvas.width = targetW + pad * 2;
      canvas.height = targetH + pad * 2;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        resolve({ fullImageDataUrl: dataUrl, hints: {} });
        return;
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, cropLeft, cropTop, srcW, srcH, pad, pad, targetW, targetH);

      const fullW = canvas.width;
      const fullH = canvas.height;
      const imageData = ctx.getImageData(0, 0, fullW, fullH);
      const data = imageData.data;

      // Step 3: Compute horizontal row luminance & colorfulness profile across the table interior
      const sampleX0 = pad + Math.round(targetW * 0.06);
      const sampleX1 = pad + Math.round(targetW * 0.94);
      const rowAvgLum = new Float32Array(fullH);
      const rowAvgSat = new Float32Array(fullH);

      for (let y = pad; y < pad + targetH; y++) {
        let sumLum = 0;
        let sumSat = 0;
        let count = 0;
        for (let x = sampleX0; x < sampleX1; x += 2) {
          const idx = (y * fullW + x) * 4;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          sumLum += 0.299 * r + 0.587 * g + 0.114 * b;
          sumSat += Math.max(r, g, b) - Math.min(r, g, b);
          count++;
        }
        rowAvgLum[y] = count > 0 ? sumLum / count : 255;
        rowAvgSat[y] = count > 0 ? sumSat / count : 0;
      }

      // Compute median body luminance (lower 65% of the table)
      const bodyLums: number[] = [];
      for (let y = pad + Math.round(targetH * 0.35); y < pad + targetH; y += 2) {
        bodyLums.push(rowAvgLum[y]);
      }
      const bodyMedianLum = median(bodyLums) || 245;

      // Detect dark/colored header band in the top 38% of the table (white text on dark/purple/navy bar)
      let headerBandY: [number, number] | undefined;
      if (bodyMedianLum > 175) {
        const searchEndY = pad + Math.round(targetH * 0.38);
        let runStart = -1;
        const darkBands: Array<[number, number, number]> = [];

        for (let y = pad; y < searchEndY; y++) {
          const isColoredHeaderRow =
            rowAvgLum[y] < 165 || (rowAvgLum[y] < 195 && rowAvgSat[y] > 38);
          if (isColoredHeaderRow) {
            if (runStart === -1) runStart = y;
          } else if (runStart !== -1) {
            const h = y - runStart;
            if (h >= Math.max(14, Math.round(10 * scale)) && h <= targetH * 0.22) {
              // Average luminance inside this band
              let avgL = 0;
              for (let yy = runStart; yy < y; yy++) avgL += rowAvgLum[yy];
              darkBands.push([runStart, y - 1, avgL / h]);
            }
            runStart = -1;
          }
        }
        if (runStart !== -1) {
          const h = searchEndY - runStart;
          if (h >= Math.max(14, Math.round(10 * scale)) && h <= targetH * 0.22) {
            let avgL = 0;
            for (let yy = runStart; yy < searchEndY; yy++) avgL += rowAvgLum[yy];
            darkBands.push([runStart, searchEndY - 1, avgL / h]);
          }
        }

        // If multiple colored strips exist (e.g. a narrow title tab + main header bar), pick the widest/main header band
        if (darkBands.length > 0) {
          // Prefer the lowest band in the top header zone (closest to the data rows)
          const chosen = darkBands[darkBands.length - 1];
          headerBandY = [chosen[0], chosen[1]];
        }
      }

      // Step 4: Detect vertical column gridlines in the table body BEFORE altering pixel colors
      const bodyStartY = headerBandY
        ? Math.min(pad + targetH - 10, headerBandY[1] + Math.max(6, Math.round(4 * scale)))
        : pad + Math.round(targetH * 0.12);
      const bodyEndY = pad + targetH - 4;
      const bodyHeight = Math.max(1, bodyEndY - bodyStartY);
      const colDividers: number[] = [];

      if (bodyHeight >= 40 && bodyMedianLum > 170) {
        const lineScore = new Float32Array(fullW);
        const yStep = Math.max(1, Math.floor(bodyHeight / 180));
        const neighborOffset = Math.max(4, Math.round(scale * 2.5));
        let sampledRows = 0;

        for (let y = bodyStartY; y < bodyEndY; y += yStep) {
          sampledRows++;
          for (let x = pad + neighborOffset; x < pad + targetW - neighborOffset; x++) {
            const i = (y * fullW + x) * 4;
            const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            const iL = (y * fullW + (x - neighborOffset)) * 4;
            const iR = (y * fullW + (x + neighborOffset)) * 4;
            const lumL = 0.299 * data[iL] + 0.587 * data[iL + 1] + 0.114 * data[iL + 2];
            const lumR = 0.299 * data[iR] + 0.587 * data[iR + 1] + 0.114 * data[iR + 2];
            // A true gridline pixel is consistently darker than the white cell interiors on BOTH sides
            if (lum < 236 && lumL - lum >= 8 && lumR - lum >= 8) {
              lineScore[x] += 1;
            }
          }
        }

        // Peak-pick continuous vertical lines present in >= 52% of sampled body rows
        const minLineHits = sampledRows * 0.52;
        const rawDividers: number[] = [];
        let runX = -1;
        for (let x = pad + neighborOffset; x < pad + targetW - neighborOffset; x++) {
          if (lineScore[x] >= minLineHits) {
            if (runX === -1) runX = x;
          } else if (runX !== -1) {
            const width = x - runX;
            if (width <= Math.max(10, Math.round(5 * scale))) {
              rawDividers.push(Math.round((runX + x - 1) / 2));
            }
            runX = -1;
          }
        }

        // Deduplicate closely spaced double-edges so a single border never creates a tiny sliver column
        const minColWidthPx = Math.max(36, Math.round(28 * scale));
        for (const d of rawDividers) {
          if (colDividers.length === 0 || d - colDividers[colDividers.length - 1] >= minColWidthPx) {
            colDividers.push(d);
          }
        }

        // Add left & right outer edges of the table if inner gridlines were found
        if (colDividers.length >= 2) {
          if (colDividers[0] - pad >= minColWidthPx * 0.75) {
            colDividers.unshift(pad);
          }
          if (pad + targetW - colDividers[colDividers.length - 1] >= minColWidthPx * 0.75) {
            colDividers.push(pad + targetW);
          }
        } else {
          colDividers.length = 0;
        }
      }

      // Step 5: Invert dark/colored header band to crisp black-on-white (or invert whole dark-mode image)
      if (bodyMedianLum < 115) {
        // Whole image is dark mode -> invert everything to black-on-white
        for (let i = 0; i < data.length; i += 4) {
          const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          const inv = Math.max(0, Math.min(255, Math.round((255 - lum) * 1.15 - 12)));
          data[i] = inv;
          data[i + 1] = inv;
          data[i + 2] = inv;
        }
      } else {
        // Invert ONLY the detected colored header strip (white text on purple/navy -> crisp black on white!)
        if (headerBandY) {
          const [hy0, hy1] = headerBandY;
          const bandLums: number[] = [];
          for (let y = hy0; y <= hy1; y += 2) {
            for (let x = sampleX0; x < sampleX1; x += 4) {
              const i = (y * fullW + x) * 4;
              bandLums.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
            }
          }
          bandLums.sort((a, b) => a - b);
          const bgLum = bandLums[Math.floor(bandLums.length * 0.3)] ?? 70;
          const fgLum = bandLums[Math.floor(bandLums.length * 0.96)] ?? 240;
          const span = Math.max(35, fgLum - bgLum);

          for (let y = hy0; y <= hy1; y++) {
            for (let x = pad; x < pad + targetW; x++) {
              const i = (y * fullW + x) * 4;
              const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
              const t = Math.max(0, Math.min(1, (lum - bgLum) / span));
              const out = Math.round((1 - Math.pow(t, 0.85)) * 255);
              data[i] = out;
              data[i + 1] = out;
              data[i + 2] = out;
            }
          }

          // Cleanly erase top/bottom border edges of the inverted header strip so no horizontal line bleeds
          const edgeTrim = Math.max(2, Math.round(scale * 1.1));
          for (let y = hy0; y < Math.min(hy1, hy0 + edgeTrim); y++) {
            for (let x = pad; x < pad + targetW; x++) {
              const i = (y * fullW + x) * 4;
              data[i] = data[i + 1] = data[i + 2] = 255;
            }
          }
          for (let y = Math.max(hy0, hy1 - edgeTrim + 1); y <= hy1; y++) {
            for (let x = pad; x < pad + targetW; x++) {
              const i = (y * fullW + x) * 4;
              data[i] = data[i + 1] = data[i + 2] = 255;
            }
          }
        }

        // Lightly enhance contrast across body cells while preserving text sharpness
        for (let y = pad; y < pad + targetH; y++) {
          if (headerBandY && y >= headerBandY[0] && y <= headerBandY[1]) continue;
          for (let x = pad; x < pad + targetW; x++) {
            const i = (y * fullW + x) * 4;
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            if (lum > 218) {
              data[i] = 255;
              data[i + 1] = 255;
              data[i + 2] = 255;
            } else {
              const stretched = Math.max(0, Math.min(255, Math.round((lum - 18) * 1.18)));
              data[i] = stretched;
              data[i + 1] = stretched;
              data[i + 2] = stretched;
            }
          }
        }

        // Erase detected vertical gridlines: unconditionally inside the inverted header band (where
        // gray gridlines inverted to black bars!) and for light/medium strokes in the body
        if (colDividers.length >= 2) {
          const bodyHalfThick = Math.max(1, Math.round(scale * 0.8));
          const headerHalfThick = Math.max(3, Math.round(scale * 2.0));
          for (const gx of colDividers) {
            for (let y = pad; y < pad + targetH; y++) {
              const inHeaderBand = Boolean(headerBandY && y >= headerBandY[0] && y <= headerBandY[1]);
              const halfThick = inHeaderBand ? headerHalfThick : bodyHalfThick;
              for (let dx = -halfThick; dx <= halfThick; dx++) {
                const x = gx + dx;
                if (x < pad || x >= pad + targetW) continue;
                const i = (y * fullW + x) * 4;
                if (inHeaderBand || data[i] > 115) {
                  data[i] = 255;
                  data[i + 1] = 255;
                  data[i + 2] = 255;
                }
              }
            }
          }
        }
      }

      ctx.putImageData(imageData, 0, 0);

      // Step 6: Build crisp header crops when a colored header strip was detected:
      // - If vertical column dividers are known -> crop EACH individual column header cell cleanly!
      // - Otherwise -> crop the full header strip for PSM.SPARSE_TEXT!
      let headerCellCrops: HeaderCellCrop[] | undefined;
      let headerStripDataUrl: string | undefined;
      let headerStripOffset: { x: number; y: number; scale: number; pad: number } | undefined;

      if (headerBandY) {
        const [hy0, hy1] = headerBandY;
        const hHeight = Math.max(10, hy1 - hy0 + 1);
        const insetX = Math.max(4, Math.round(scale * 2.5));

        if (colDividers.length >= 3) {
          const crops: HeaderCellCrop[] = [];
          const cellScale = hHeight < 48 ? 1.6 : 1.25;
          const cellPad = 24;

          for (let c = 0; c < colDividers.length - 1; c++) {
            const cx0 = Math.min(pad + targetW, colDividers[c] + insetX);
            const cx1 = Math.max(cx0 + 4, colDividers[c + 1] - insetX);
            const cw = cx1 - cx0;
            if (cw < 16) continue;

            // Skip cells that are completely blank white inside the header band (e.g. left row-number gutter)
            let darkPixels = 0;
            for (let y = hy0 + 2; y < hy1 - 2; y += 2) {
              for (let x = cx0; x < cx1; x += 2) {
                const i = (y * fullW + x) * 4;
                if (data[i] < 170) darkPixels++;
              }
            }
            if (darkPixels < 6) continue;

            const cellCanvas = document.createElement('canvas');
            cellCanvas.width = Math.round(cw * cellScale) + cellPad * 2;
            cellCanvas.height = Math.round(hHeight * cellScale) + cellPad * 2;
            const cCtx = cellCanvas.getContext('2d');
            if (!cCtx) continue;
            cCtx.fillStyle = '#FFFFFF';
            cCtx.fillRect(0, 0, cellCanvas.width, cellCanvas.height);
            cCtx.imageSmoothingEnabled = true;
            cCtx.imageSmoothingQuality = 'high';
            cCtx.drawImage(
              canvas,
              cx0,
              hy0,
              cw,
              hHeight,
              cellPad,
              cellPad,
              Math.round(cw * cellScale),
              Math.round(hHeight * cellScale)
            );
            crops.push({
              dataUrl: cellCanvas.toDataURL('image/png'),
              x0: cx0,
              x1: cx1,
              y0: hy0,
              y1: hy1,
            });
          }

          if (crops.length >= 2) {
            headerCellCrops = crops;
          }
        }

        if (!headerCellCrops) {
          const extraScale = hHeight < 42 ? 1.6 : 1.25;
          const stripPad = 24;
          const stripCanvas = document.createElement('canvas');
          stripCanvas.width = Math.round(targetW * extraScale) + stripPad * 2;
          stripCanvas.height = Math.round(hHeight * extraScale) + stripPad * 2;
          const sCtx = stripCanvas.getContext('2d');
          if (sCtx) {
            sCtx.fillStyle = '#FFFFFF';
            sCtx.fillRect(0, 0, stripCanvas.width, stripCanvas.height);
            sCtx.imageSmoothingEnabled = true;
            sCtx.imageSmoothingQuality = 'high';
            sCtx.drawImage(
              canvas,
              pad,
              hy0,
              targetW,
              hHeight,
              stripPad,
              stripPad,
              Math.round(targetW * extraScale),
              Math.round(hHeight * extraScale)
            );
            headerStripDataUrl = stripCanvas.toDataURL('image/png');
            headerStripOffset = { x: pad, y: hy0, scale: extraScale, pad: stripPad };
          }
        }
      }

      resolve({
        fullImageDataUrl: canvas.toDataURL('image/png'),
        headerCellCrops,
        headerStripDataUrl,
        headerStripOffset,
        hints: {
          colDividers: colDividers.length >= 3 ? colDividers : undefined,
          headerBandY,
        },
      });
    };
    img.onerror = () => reject(new Error('Could not decode this image for OCR scanning.'));
    img.src = dataUrl;
  });
}

function extractTokensFromTesseractResult(
  blocks: Array<{
    paragraphs?: Array<{
      lines?: Array<{
        words?: Array<{
          text?: string;
          confidence?: number;
          bbox?: { x0: number; y0: number; x1: number; y1: number };
        }>;
      }>;
    }>;
  }> | null | undefined
): PositionedToken[] {
  const tokens: PositionedToken[] = [];
  for (const block of blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        for (const word of line.words || []) {
          if (word.text && word.bbox) {
            tokens.push({
              text: word.text,
              x0: word.bbox.x0,
              y0: word.bbox.y0,
              x1: word.bbox.x1,
              y1: word.bbox.y1,
              confidence: word.confidence,
            });
          }
        }
      }
    }
  }
  return tokens;
}

/**
 * Extracts structured table rows & columns directly in the browser using Tesseract.js v7 OCR
 * plus computer-vision header-band inversion, visual gridline detection, dedicated header-strip OCR,
 * and column-locked 2D geometry reconstruction.
 */
export async function extractTableFromImageLocally(
  source: File | string,
  options: {
    titleHint: string;
    sourceLabel: string;
    category?: string;
    inferColumnType: (header: string, sampleValues: string[]) => ExtractedColumn['type'];
    normalizeGridRows: (rawGrid: string[][]) => { columns: ExtractedColumn[]; rows: string[][] };
    onProgress?: ExtractionProgressCallback;
  }
): Promise<ExtractedTableDataset> {
  options.onProgress?.('Detecting table columns & enhancing header contrast…', 8);
  const prepared = await preprocessImageAndDetectStructure(source);

  options.onProgress?.('Initializing on-device OCR engine…', 18);
  const worker = await createWorker('eng', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        const pct = Math.min(88, Math.round(28 + m.progress * 60));
        options.onProgress?.(`Reading column titles & cell data (${pct}%)…`, pct);
      } else if (m.status === 'loading language traineddata') {
        options.onProgress?.('Loading OCR language dictionary…', 24);
      }
    },
  });

  try {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.AUTO,
      preserve_interword_spaces: '1',
      user_defined_dpi: '300',
    });

    const result = await worker.recognize(
      prepared.fullImageDataUrl,
      {},
      { text: true, blocks: true }
    );

    let tokens = extractTokensFromTesseractResult(result.data.blocks);

    // Dedicated high-res header OCR pass when a colored header bar was detected:
    // - Bordered tables: read EACH column header cell individually with PSM.SINGLE_LINE (zero border interference!)
    // - Borderless tables: read the header strip with PSM.SPARSE_TEXT so wide column gaps never smear words
    if (prepared.headerCellCrops && prepared.headerCellCrops.length >= 2 && prepared.hints.headerBandY) {
      options.onProgress?.('Reading exact title of every column header…', 91);
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });
      const mappedHeaderTokens: PositionedToken[] = [];
      for (const cell of prepared.headerCellCrops) {
        const cellRes = await worker.recognize(cell.dataUrl);
        const label = cleanHeaderCellLabel(cellRes.data.text || '');
        if (label) {
          mappedHeaderTokens.push({
            text: label,
            x0: cell.x0 + 2,
            x1: cell.x1 - 2,
            y0: cell.y0 + 2,
            y1: cell.y1 - 2,
            confidence: cellRes.data.confidence || 95,
          });
        }
      }
      if (mappedHeaderTokens.length >= 2) {
        const [hy0, hy1] = prepared.hints.headerBandY;
        const bandMargin = Math.max(4, (hy1 - hy0) * 0.25);
        const bodyTokensOnly = tokens.filter((t) => {
          const cy = (t.y0 + t.y1) / 2;
          return cy < hy0 - bandMargin || cy > hy1 + bandMargin;
        });
        tokens = [...mappedHeaderTokens, ...bodyTokensOnly];
      }
    } else if (
      prepared.headerStripDataUrl &&
      prepared.headerStripOffset &&
      prepared.hints.headerBandY
    ) {
      options.onProgress?.('Verifying exact column header titles…', 91);
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SPARSE_TEXT,
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });
      const headerRes = await worker.recognize(
        prepared.headerStripDataUrl,
        {},
        { text: true, blocks: true }
      );
      const rawHeaderTokens = extractTokensFromTesseractResult(headerRes.data.blocks);
      if (rawHeaderTokens.length >= 2) {
        const { x: offX, y: offY, scale: s, pad: sPad } = prepared.headerStripOffset;
        const [hy0, hy1] = prepared.hints.headerBandY;
        const mappedHeaderTokens: PositionedToken[] = rawHeaderTokens.map((t) => ({
          text: t.text,
          x0: offX + (t.x0 - sPad) / s,
          x1: offX + (t.x1 - sPad) / s,
          y0: offY + (t.y0 - sPad) / s,
          y1: offY + (t.y1 - sPad) / s,
          confidence: t.confidence,
        }));

        const bandMargin = Math.max(4, (hy1 - hy0) * 0.25);
        const bodyTokensOnly = tokens.filter((t) => {
          const cy = (t.y0 + t.y1) / 2;
          return cy < hy0 - bandMargin || cy > hy1 + bandMargin;
        });
        tokens = [...mappedHeaderTokens, ...bodyTokensOnly];
      }
    }

    options.onProgress?.('Locking column titles & aligning every row…', 96);

    let grid = reconstructGridFromPositionedTokens(tokens, prepared.hints);
    if (grid.length === 0 || (grid[0]?.length ?? 0) === 0) {
      grid = parsePlainTextFallbackToGrid(result.data.text || '');
    }

    const { columns, rows } = options.normalizeGridRows(grid);
    if (columns.length === 0) {
      throw new Error(
        'No readable text or table rows were detected in this image. Try a clearer, well-lit image with sharp text.'
      );
    }

    const avgConf = Math.round(result.data.confidence || 0);
    options.onProgress?.('Table extracted!', 100);

    return {
      tableTitle: options.titleHint || 'Scanned Image Table',
      category: options.category || 'Scanned Table',
      sourceLabel: options.sourceLabel,
      confidenceNote: `Extracted via On-Device OCR (${columns.length} columns, ${rows.length} rows${avgConf > 0 ? ` · ${avgConf}% OCR confidence` : ''}). Review or edit any cell below before saving.`,
      columns: columns.map((c, idx) => ({
        label: c.label,
        type: options.inferColumnType(
          c.label,
          rows.map((r) => r[idx] || '')
        ),
      })),
      rows,
    };
  } finally {
    await worker.terminate().catch(() => {});
  }
}

/**
 * Extracts structured tables from a PDF file directly in the browser using PDF.js text coordinates,
 * with automatic fallback to rendering scanned PDF pages through the on-device OCR engine.
 */
export async function extractTableFromPdfLocally(
  file: File,
  options: {
    titleHint: string;
    inferColumnType: (header: string, sampleValues: string[]) => ExtractedColumn['type'];
    normalizeGridRows: (rawGrid: string[][]) => { columns: ExtractedColumn[]; rows: string[][] };
    onProgress?: ExtractionProgressCallback;
  }
): Promise<ExtractedTableDataset> {
  options.onProgress?.('Opening PDF document…', 10);
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdf = await loadingTask.promise;

  const maxPages = Math.min(pdf.numPages, 10);
  const allTokens: PositionedToken[] = [];
  let pageYOffset = 0;

  for (let p = 1; p <= maxPages; p++) {
    options.onProgress?.(
      `Reading PDF page ${p} of ${maxPages}…`,
      Math.round(15 + (p / maxPages) * 65)
    );
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 1.5 });
    const textContent = await page.getTextContent();

    for (const rawItem of textContent.items) {
      if (!('str' in rawItem)) continue;
      const str = cleanTokenText(rawItem.str);
      if (!str) continue;
      const tx = pdfjs.Util.transform(viewport.transform, rawItem.transform);
      const x0 = tx[4];
      const fontH = Math.max(8, Math.hypot(tx[2], tx[3]) || (rawItem.height || 10) * 1.5);
      const y1 = tx[5] + pageYOffset;
      const y0 = y1 - fontH;
      const width = Math.max(fontH * 0.5, (rawItem.width || str.length * 5) * 1.5);
      allTokens.push({
        text: str,
        x0,
        y0,
        x1: x0 + width,
        y1,
        confidence: 99,
      });
    }
    pageYOffset += viewport.height + 40;
  }

  if (allTokens.length >= 2) {
    options.onProgress?.('Reconstructing PDF table structure…', 92);
    const grid = reconstructGridFromPositionedTokens(allTokens);
    const { columns, rows } = options.normalizeGridRows(grid);
    if (columns.length > 0 && rows.length > 0) {
      options.onProgress?.('PDF table extracted!', 100);
      return {
        tableTitle: options.titleHint || 'Imported PDF Table',
        category: 'PDF Table',
        sourceLabel: file.name,
        confidenceNote: `Extracted exact text from ${maxPages} PDF page${maxPages === 1 ? '' : 's'} (${columns.length} columns, ${rows.length} rows).`,
        columns: columns.map((c, idx) => ({
          label: c.label,
          type: options.inferColumnType(
            c.label,
            rows.map((r) => r[idx] || '')
          ),
        })),
        rows,
      };
    }
  }

  options.onProgress?.('Scanned PDF detected — running on-device OCR on page 1…', 40);
  const firstPage = await pdf.getPage(1);
  const renderViewport = firstPage.getViewport({ scale: 2.2 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(renderViewport.width);
  canvas.height = Math.round(renderViewport.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not render PDF page for OCR scanning.');
  }
  await firstPage.render({ canvas, canvasContext: ctx, viewport: renderViewport }).promise;
  const pageDataUrl = canvas.toDataURL('image/png');

  return extractTableFromImageLocally(pageDataUrl, {
    titleHint: options.titleHint || 'Scanned PDF Table',
    sourceLabel: file.name,
    category: 'Scanned PDF',
    inferColumnType: options.inferColumnType,
    normalizeGridRows: options.normalizeGridRows,
    onProgress: options.onProgress,
  });
}
