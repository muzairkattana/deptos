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

export type ExtractionProgressCallback = (status: string, percent?: number) => void;

const CHROME_SYMBOLS = new Set(['|', '¦', '▾', '▼', '⌄', '⌃', '•', '·', '—', '–', '―', '_']);

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function cleanTokenText(raw: string): string {
  return raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSpreadsheetColumnHeaderRow(cells: string[]): boolean {
  const nonEmpty = cells.map((c) => c.trim()).filter(Boolean);
  if (nonEmpty.length < 3) return false;
  const singleLetters = nonEmpty.filter((c) => /^[A-Z]$/.test(c));
  return singleLetters.length / nonEmpty.length >= 0.65;
}

function isPureRowNumberColumn(grid: string[][]): boolean {
  if (grid.length < 3 || (grid[0]?.length ?? 0) < 3) return false;
  let numericCount = 0;
  let checked = 0;
  for (let r = 1; r < grid.length; r++) {
    const val = (grid[r]?.[0] ?? '').trim();
    if (!val) continue;
    checked++;
    if (/^\d{1,4}$/.test(val)) {
      numericCount++;
    }
  }
  const headerCell = (grid[0]?.[0] ?? '').trim();
  const headerLooksBlankOrNumber =
    headerCell === '' || /^\d{1,2}$/.test(headerCell) || headerCell.length <= 2;
  return checked >= 2 && numericCount / checked >= 0.85 && headerLooksBlankOrNumber;
}

/**
 * Pure, deterministic 2D spatial table reconstructor.
 * Takes positioned OCR or PDF text tokens and clusters them into rows & columns
 * using vertical midpoint grouping + horizontal ink-projection column gutters.
 */
export function reconstructGridFromPositionedTokens(rawTokens: PositionedToken[]): string[][] {
  const tokens = rawTokens
    .map((t) => ({
      ...t,
      text: cleanTokenText(t.text),
    }))
    .filter((t) => {
      if (!t.text) return false;
      if (CHROME_SYMBOLS.has(t.text)) return false;
      // Drop lone low-confidence speckle characters
      if (typeof t.confidence === 'number' && t.confidence < 22 && t.text.length <= 2) {
        return false;
      }
      return t.x1 > t.x0 && t.y1 > t.y0;
    });

  if (tokens.length === 0) return [];

  const heights = tokens.map((t) => t.y1 - t.y0).filter((h) => h > 2);
  const medianH = Math.max(8, median(heights) || 14);
  const rowTolerance = Math.max(6, medianH * 0.62);

  // 1. Group tokens into horizontal rows by vertical center
  const sortedByY = [...tokens].sort((a, b) => {
    const cyA = (a.y0 + a.y1) / 2;
    const cyB = (b.y0 + b.y1) / 2;
    if (Math.abs(cyA - cyB) <= rowTolerance * 0.4) return a.x0 - b.x0;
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

  // Estimate typical inter-word space width inside a cell vs inter-column gutter
  const charWidths = tokens
    .filter((t) => t.text.length >= 2)
    .map((t) => (t.x1 - t.x0) / t.text.length);
  const medianCharW = Math.max(4, median(charWidths) || medianH * 0.55);
  const intraCellGap = Math.max(medianH * 1.05, medianCharW * 2.15);

  // 2. Merge adjacent words within each row into horizontal cell segments
  interface CellSegment {
    text: string;
    x0: number;
    x1: number;
  }

  const rowSegments: CellSegment[][] = rowsOfTokens.map((row) => {
    const segs: CellSegment[] = [];
    for (const tok of row.tokens) {
      const prev = segs[segs.length - 1];
      if (prev && tok.x0 - prev.x1 <= intraCellGap) {
        prev.text = `${prev.text} ${tok.text}`.trim();
        prev.x1 = Math.max(prev.x1, tok.x1);
      } else {
        segs.push({ text: tok.text, x0: tok.x0, x1: tok.x1 });
      }
    }
    return segs;
  });

  // 3. Build horizontal column occupancy profile across all rows to find consistent column bands
  const minX = Math.floor(Math.min(...tokens.map((t) => t.x0)));
  const maxX = Math.ceil(Math.max(...tokens.map((t) => t.x1)));
  const spanX = Math.max(1, maxX - minX);
  const binSize = Math.max(3, Math.round(medianCharW * 0.65));
  const numBins = Math.min(2000, Math.ceil(spanX / binSize) + 2);
  const binOccupancy = new Array<number>(numBins).fill(0);

  for (const segs of rowSegments) {
    // Mark each bin at most once per row
    const seen = new Set<number>();
    for (const seg of segs) {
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

  // A bin belongs to an active column band if occupied by enough rows
  const totalRows = rowSegments.length;
  const activeThreshold = totalRows >= 5 ? Math.max(2, Math.floor(totalRows * 0.14)) : 1;

  const columnBands: Array<{ x0: number; x1: number }> = [];
  let bandStart = -1;
  for (let b = 0; b < numBins; b++) {
    const occupied = binOccupancy[b] >= activeThreshold;
    if (occupied && bandStart === -1) {
      bandStart = b;
    } else if (!occupied && bandStart !== -1) {
      columnBands.push({
        x0: minX + bandStart * binSize,
        x1: minX + b * binSize,
      });
      bandStart = -1;
    }
  }
  if (bandStart !== -1) {
    columnBands.push({
      x0: minX + bandStart * binSize,
      x1: minX + numBins * binSize,
    });
  }

  // Merge tiny slivers separated by less than a character width
  const mergedBands: Array<{ x0: number; x1: number }> = [];
  for (const band of columnBands) {
    const prev = mergedBands[mergedBands.length - 1];
    if (prev && band.x0 - prev.x1 < medianCharW * 0.9) {
      prev.x1 = band.x1;
    } else {
      mergedBands.push({ ...band });
    }
  }

  let grid: string[][];
  const avgSegsPerRow =
    rowSegments.reduce((acc, s) => acc + s.length, 0) / Math.max(1, rowSegments.length);

  if (mergedBands.length >= 2 && mergedBands.length <= 40 && mergedBands.length >= Math.floor(avgSegsPerRow * 0.6)) {
    // Project each row's segments into the detected global column bands
    grid = rowSegments.map((segs) => {
      const rowCells = new Array<string>(mergedBands.length).fill('');
      for (const seg of segs) {
        const segMid = (seg.x0 + seg.x1) / 2;
        let bestCol = 0;
        let bestScore = -Infinity;
        for (let c = 0; c < mergedBands.length; c++) {
          const band = mergedBands[c];
          const overlap = Math.max(0, Math.min(seg.x1, band.x1) - Math.max(seg.x0, band.x0));
          const bandCenter = (band.x0 + band.x1) / 2;
          const distPenalty = Math.abs(segMid - bandCenter) * 0.01;
          const score = overlap > 0 ? overlap + 1000 - distPenalty : -Math.abs(segMid - bandCenter);
          if (score > bestScore) {
            bestScore = score;
            bestCol = c;
          }
        }
        rowCells[bestCol] = rowCells[bestCol]
          ? `${rowCells[bestCol]} ${seg.text}`.trim()
          : seg.text;
      }
      return rowCells;
    });
  } else {
    // Fallback: align by per-row horizontal cell segments
    const maxCols = Math.min(40, Math.max(...rowSegments.map((s) => s.length)));
    grid = rowSegments.map((segs) =>
      Array.from({ length: maxCols }, (_, i) => segs[i]?.text ?? '')
    );
  }

  // Drop empty rows
  grid = grid.filter((r) => r.some((cell) => cell.trim().length > 0));

  // Strip spreadsheet chrome row (A, B, C, D...) if present at top
  while (grid.length > 2 && isSpreadsheetColumnHeaderRow(grid[0])) {
    grid.shift();
  }

  // Strip pure spreadsheet gutter row-index column (1, 2, 3...) when unlabeled
  if (isPureRowNumberColumn(grid)) {
    grid = grid.map((r) => r.slice(1));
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

  // Check for tab, pipe, or multi-space delimited tables
  const multiSpaceCount = lines.filter((l) => /\s{2,}|\t|\|/.test(l)).length;
  if (multiSpaceCount >= Math.max(2, Math.floor(lines.length * 0.45))) {
    return lines.map((l) =>
      l
        .split(/\t|\||\s{2,}/)
        .map((c) => c.trim())
        .filter((c) => c.length > 0)
    );
  }

  // Check for Key: Value pairs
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

  // Plain list fallback: 1 column of extracted lines
  return [['Extracted Content'], ...lines.map((l) => [l])];
}

/**
 * Upscales dense screenshots/photos onto an offscreen canvas with quiet white margins
 * and mild contrast enhancement so Tesseract reads small spreadsheet text accurately.
 */
async function preprocessImageForOcr(source: File | string): Promise<string> {
  const dataUrl =
    typeof source === 'string'
      ? source
      : await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Could not read the selected image file.'));
          reader.readAsDataURL(source);
        });

  return new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const srcW = img.naturalWidth || img.width;
      const srcH = img.naturalHeight || img.height;
      if (!srcW || !srcH) {
        resolve(dataUrl);
        return;
      }

      // Upscale dense screenshots (e.g. 600-1600px wide) up to ~2600px so 9-11px cells become crisp 20px text
      let scale = 1;
      if (srcW < 2400) {
        scale = Math.min(2.5, 2600 / srcW);
      } else if (srcW > 3200) {
        scale = 3200 / srcW;
      }
      const targetW = Math.max(1, Math.round(srcW * scale));
      const targetH = Math.max(1, Math.round(srcH * scale));
      const pad = 28;

      const canvas = document.createElement('canvas');
      canvas.width = targetW + pad * 2;
      canvas.height = targetH + pad * 2;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(dataUrl);
        return;
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.filter = 'contrast(1.16) saturate(0.85)';
      ctx.drawImage(img, pad, pad, targetW, targetH);
      ctx.filter = 'none';

      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('Could not decode this image for OCR scanning.'));
    img.src = dataUrl;
  });
}

/**
 * Extracts structured table rows & columns directly in the browser using Tesseract.js v7 OCR
 * plus 2D word bounding-box geometry reconstruction. Works offline and without any server API key.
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
  options.onProgress?.('Enhancing image sharpness for table OCR…', 8);
  const preparedDataUrl = await preprocessImageForOcr(source);

  options.onProgress?.('Initializing on-device OCR engine…', 18);
  const worker = await createWorker('eng', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        const pct = Math.min(92, Math.round(28 + m.progress * 64));
        options.onProgress?.(`Reading image text & cell positions (${pct}%)…`, pct);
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
      preparedDataUrl,
      {},
      { text: true, blocks: true }
    );

    options.onProgress?.('Reconstructing table columns & rows…', 95);

    const tokens: PositionedToken[] = [];
    for (const block of result.data.blocks || []) {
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

    let grid = reconstructGridFromPositionedTokens(tokens);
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
    options.onProgress?.(`Reading PDF page ${p} of ${maxPages}…`, Math.round(15 + (p / maxPages) * 65));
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

  // Digital PDF path (exact coordinates, 100% crisp text)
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

  // Scanned image-only PDF fallback: render page 1 onto canvas and run Tesseract OCR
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
