import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import type { DeptForm, FieldType, FormField, FormRecord } from '../types';
import { getRecordVerificationCode } from './deptLogic';
import {
  extractTableFromImageLocally,
  extractTableFromPdfLocally,
  parsePlainTextFallbackToGrid,
  type ExtractionProgressCallback,
} from './localOcrTableEngine';

export type { ExtractionProgressCallback };

export interface ExtractedColumn {
  label: string;
  type: FieldType;
}

export interface ExtractedTableDataset {
  tableTitle: string;
  category: string;
  sourceLabel: string;
  confidenceNote?: string;
  columns: ExtractedColumn[];
  rows: string[][];
}

const VALID_FIELD_TYPES: FieldType[] = [
  'text',
  'number',
  'email',
  'phone',
  'dropdown',
  'radio',
  'date',
  'file',
  'location',
];

export function inferColumnType(header: string, sampleValues: string[]): FieldType {
  const h = header.toLowerCase();
  if (/email|e-mail|mail/.test(h)) return 'email';
  if (/phone|whatsapp|mobile|cell|contact|tel/.test(h)) return 'phone';
  if (/date|dob|deadline|submitted/.test(h)) return 'date';
  if (/venue|room|hall|location|address|campus/.test(h)) return 'location';

  const nonEmpty = sampleValues.map((v) => v.trim()).filter(Boolean).slice(0, 25);
  if (nonEmpty.length > 0) {
    const emailRatio = nonEmpty.filter((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)).length / nonEmpty.length;
    if (emailRatio >= 0.7) return 'email';

    const phoneRatio =
      nonEmpty.filter((v) => /^[+]?[\d\s\-()]{8,18}$/.test(v) && !/^\d{4}-\d{2}-\d{2}$/.test(v)).length /
      nonEmpty.length;
    if (phoneRatio >= 0.7 && !/reg|roll|id|cnic|marks|score|cgpa|gpa|fee|amount/.test(h)) {
      return 'phone';
    }

    const numericRatio =
      nonEmpty.filter((v) => /^-?\d+(\.\d+)?$/.test(v)).length / nonEmpty.length;
    if (numericRatio >= 0.85 && !/phone|mobile|whatsapp|reg|roll|id|cnic/.test(h)) {
      return 'number';
    }
  }

  return 'text';
}

function cleanFileTitle(fileName: string): string {
  return (
    fileName
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'Imported Table'
  );
}

function normalizeGridRows(rawGrid: string[][]): { columns: ExtractedColumn[]; rows: string[][] } {
  const nonEmptyRows = rawGrid
    .map((row) => row.map((cell) => String(cell ?? '').trim()))
    .filter((row) => row.some((c) => c.length > 0));

  if (nonEmptyRows.length === 0) {
    return { columns: [], rows: [] };
  }

  const maxCols = Math.min(
    40,
    Math.max(...nonEmptyRows.map((r) => r.length))
  );

  // Pick the first row with >=2 filled cells (or row 0) as the header row
  let headerIdx = 0;
  for (let i = 0; i < Math.min(nonEmptyRows.length, 5); i++) {
    const filled = nonEmptyRows[i].filter((c) => c.length > 0).length;
    if (filled >= Math.min(2, maxCols)) {
      headerIdx = i;
      break;
    }
  }

  const rawHeaders = Array.from({ length: maxCols }, (_, cIdx) => {
    const val = (nonEmptyRows[headerIdx]?.[cIdx] ?? '').trim();
    return val || `Column ${cIdx + 1}`;
  });

  const dataRows = nonEmptyRows
    .slice(headerIdx + 1, headerIdx + 501)
    .map((row) => Array.from({ length: maxCols }, (_, cIdx) => (row[cIdx] ?? '').trim().slice(0, 1000)))
    .filter((row) => row.some((c) => c.length > 0));

  // Trim trailing completely empty columns
  let activeColCount = maxCols;
  while (activeColCount > 1) {
    const c = activeColCount - 1;
    const headerIsDefault = rawHeaders[c] === `Column ${c + 1}`;
    const hasData = dataRows.some((r) => r[c].length > 0);
    if (headerIsDefault && !hasData) {
      activeColCount--;
    } else {
      break;
    }
  }

  const columns: ExtractedColumn[] = rawHeaders.slice(0, activeColCount).map((label, cIdx) => ({
    label: label.slice(0, 120),
    type: inferColumnType(
      label,
      dataRows.map((r) => r[cIdx] || '')
    ),
  }));

  const trimmedRows = dataRows.map((r) => r.slice(0, activeColCount));
  return { columns, rows: trimmedRows };
}

async function extractSpreadsheetFile(file: File): Promise<ExtractedTableDataset> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', raw: false });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error('The uploaded spreadsheet has no readable sheets.');
  }
  const sheet = workbook.Sheets[sheetName];
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: '',
    blankrows: false,
  });

  const grid: string[][] = aoa.map((row) =>
    Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []
  );

  const { columns, rows } = normalizeGridRows(grid);
  if (columns.length === 0) {
    throw new Error('No tabular columns or rows were found in this file.');
  }

  return {
    tableTitle: cleanFileTitle(file.name),
    category: 'Imported Sheet',
    sourceLabel: file.name,
    confidenceNote: `Exact spreadsheet import from "${sheetName}" (${columns.length} columns, ${rows.length} rows).`,
    columns,
    rows,
  };
}

async function extractDocxFile(file: File): Promise<ExtractedTableDataset> {
  const buffer = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buffer);
  const docEntry = zip.file('word/document.xml');
  if (!docEntry) {
    throw new Error('This Word file could not be read. Please save it as standard .docx and retry.');
  }
  const xmlText = await docEntry.async('string');
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, 'application/xml');

  const getNodeText = (node: Element): string => {
    const texts: string[] = [];
    const tNodes = node.getElementsByTagName('*');
    for (let i = 0; i < tNodes.length; i++) {
      const el = tNodes[i];
      if (el.localName === 't' && el.textContent) {
        texts.push(el.textContent);
      } else if (el.localName === 'tab') {
        texts.push(' ');
      } else if (el.localName === 'br') {
        texts.push(' ');
      }
    }
    return texts.join('').replace(/\s+/g, ' ').trim();
  };

  // Look for native Word tables (<w:tbl>) first for 100% exact cell extraction
  const allElements = xmlDoc.getElementsByTagName('*');
  const tables: Element[] = [];
  for (let i = 0; i < allElements.length; i++) {
    if (allElements[i].localName === 'tbl') {
      tables.push(allElements[i]);
    }
  }

  if (tables.length > 0) {
    // Pick the largest table in the Word document
    let bestGrid: string[][] = [];
    for (const tbl of tables) {
      const grid: string[][] = [];
      const children = Array.from(tbl.childNodes).filter(
        (n): n is Element => n.nodeType === 1 && (n as Element).localName === 'tr'
      );
      for (const tr of children) {
        const cells = Array.from(tr.childNodes).filter(
          (n): n is Element => n.nodeType === 1 && (n as Element).localName === 'tc'
        );
        grid.push(cells.map((tc) => getNodeText(tc)));
      }
      if (grid.length > bestGrid.length) {
        bestGrid = grid;
      }
    }

    const { columns, rows } = normalizeGridRows(bestGrid);
    if (columns.length > 0 && rows.length > 0) {
      return {
        tableTitle: cleanFileTitle(file.name),
        category: 'Word Document Table',
        sourceLabel: file.name,
        confidenceNote: `Extracted exact Word table (${columns.length} columns, ${rows.length} rows).`,
        columns,
        rows,
      };
    }
  }

  // Fallback for unstructured Word documents (lists/paragraphs): extract plain text and call server extractor
  const paragraphs: string[] = [];
  for (let i = 0; i < allElements.length; i++) {
    if (allElements[i].localName === 'p') {
      const txt = getNodeText(allElements[i]);
      if (txt) paragraphs.push(txt);
    }
  }
  const combinedText = paragraphs.join('\n').trim();
  if (!combinedText) {
    throw new Error('No text or table data was found in this Word document.');
  }

  return extractTextWithFallback({
    fileName: file.name,
    rawText: combinedText,
    sourceLabel: file.name,
    category: 'Word Document',
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read the selected file.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Keeps page photos sharp (up to 2048px) while ensuring the base64 payload stays comfortably below server limits.
 */
export function prepareHighResScanImageDataUrl(
  fileOrDataUrl: File | string,
  maxDimension = 2048
): Promise<{ dataUrl: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const processSource = (src: string) => {
      const img = new Image();
      img.onload = () => {
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w > maxDimension || h > maxDimension) {
          const ratio = Math.min(maxDimension / w, maxDimension / h);
          w = Math.max(1, Math.round(w * ratio));
          h = Math.max(1, Math.round(h * ratio));
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ dataUrl: src, mimeType: 'image/jpeg' });
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const out = canvas.toDataURL('image/jpeg', 0.88);
        resolve({ dataUrl: out, mimeType: 'image/jpeg' });
      };
      img.onerror = () => reject(new Error('Could not decode the selected image.'));
      img.src = src;
    };

    if (typeof fileOrDataUrl === 'string') {
      processSource(fileOrDataUrl);
    } else {
      readFileAsDataUrl(fileOrDataUrl).then(processSource).catch(reject);
    }
  });
}

let cachedServerAiAvailable: { value: boolean; checkedAt: number } | null = null;

async function isServerAiExtractorAvailable(): Promise<boolean> {
  const now = Date.now();
  if (cachedServerAiAvailable && now - cachedServerAiAvailable.checkedAt < 30_000) {
    return cachedServerAiAvailable.value;
  }
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch('/api/health', { signal: controller.signal });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !ct.includes('application/json')) {
      cachedServerAiAvailable = { value: false, checkedAt: now };
      return false;
    }
    const data = (await res.json()) as { hasGeminiKey?: boolean };
    const available = Boolean(data?.hasGeminiKey);
    cachedServerAiAvailable = { value: available, checkedAt: now };
    return available;
  } catch {
    cachedServerAiAvailable = { value: false, checkedAt: now };
    return false;
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function extractViaServerApi(payload: {
  mode: 'file' | 'camera-page' | 'text';
  fileName: string;
  mimeType?: string;
  base64Data?: string;
  rawText?: string;
  sourceLabel: string;
}): Promise<ExtractedTableDataset> {
  const response = await fetch('/api/extract/document-table', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: payload.mode,
      fileName: payload.fileName,
      mimeType: payload.mimeType,
      base64Data: payload.base64Data,
      rawText: payload.rawText,
    }),
  });

  const text = await response.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error('The extraction server returned an unexpected response.');
  }

  if (!response.ok) {
    throw new Error(String(json.error || `Extraction failed (HTTP ${response.status}).`));
  }

  const rawCols = Array.isArray(json.columns)
    ? (json.columns as Array<{ label?: string; type?: string }>)
    : [];
  const columns: ExtractedColumn[] = rawCols.map((c, idx) => ({
    label: String(c?.label || `Column ${idx + 1}`).trim(),
    type: VALID_FIELD_TYPES.includes(c?.type as FieldType) ? (c.type as FieldType) : 'text',
  }));
  const rows: string[][] = Array.isArray(json.rows)
    ? (json.rows as unknown[][]).map((row) =>
        Array.from({ length: columns.length }, (_, idx) => String(row?.[idx] ?? '').trim())
      )
    : [];

  if (columns.length === 0) {
    throw new Error('No structured columns or rows could be detected from this document.');
  }

  return {
    tableTitle: String(json.tableTitle || cleanFileTitle(payload.fileName)).trim(),
    category: String(json.category || 'Imported Dataset').trim(),
    sourceLabel: payload.sourceLabel,
    confidenceNote:
      typeof json.confidenceNote === 'string' && json.confidenceNote.trim()
        ? json.confidenceNote.trim()
        : `Extracted ${columns.length} columns and ${rows.length} rows.`,
    columns,
    rows,
  };
}

async function extractTextWithFallback(options: {
  fileName: string;
  rawText: string;
  sourceLabel: string;
  category: string;
  onProgress?: ExtractionProgressCallback;
}): Promise<ExtractedTableDataset> {
  if (await isServerAiExtractorAvailable()) {
    try {
      options.onProgress?.('Extracting structured table with AI engine…', 45);
      return await extractViaServerApi({
        mode: 'text',
        fileName: options.fileName,
        rawText: options.rawText,
        sourceLabel: options.sourceLabel,
      });
    } catch {
      // Fall through cleanly to local parser
    }
  }
  options.onProgress?.('Parsing text lines into table structure…', 70);
  const grid = parsePlainTextFallbackToGrid(options.rawText);
  const { columns, rows } = normalizeGridRows(grid);
  if (columns.length === 0) {
    throw new Error('No structured rows or columns could be parsed from this document.');
  }
  options.onProgress?.('Table extracted!', 100);
  return {
    tableTitle: cleanFileTitle(options.fileName),
    category: options.category,
    sourceLabel: options.sourceLabel,
    confidenceNote: `Parsed ${columns.length} columns and ${rows.length} rows directly.`,
    columns,
    rows,
  };
}

/**
 * Universal Enterprise File Extractor:
 * Supports CSV, XLSX/XLS, DOCX (Word), PDF, Images (PNG/JPG/WEBP), and TXT/TSV.
 * Uses Server AI Vision when configured, with automatic real On-Device OCR (Tesseract.js) & PDF.js fallback.
 */
export async function extractTableFromAnyFile(
  file: File,
  onProgress?: ExtractionProgressCallback
): Promise<ExtractedTableDataset> {
  if (file.size > 12 * 1024 * 1024) {
    throw new Error('File is larger than 12 MB. Please upload a file under 12 MB.');
  }

  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const mime = (file.type || '').toLowerCase();

  // 1. Exact client-side Excel & CSV extraction
  if (
    ext === 'csv' ||
    ext === 'xlsx' ||
    ext === 'xls' ||
    ext === 'tsv' ||
    mime.includes('spreadsheet') ||
    mime.includes('excel') ||
    mime === 'text/csv'
  ) {
    onProgress?.('Reading spreadsheet sheets & cells…', 60);
    const res = await extractSpreadsheetFile(file);
    onProgress?.('Spreadsheet imported!', 100);
    return res;
  }

  // 2. Exact client-side Word (.docx) table extraction with smart fallback
  if (
    ext === 'docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    onProgress?.('Reading Word document tables…', 50);
    const res = await extractDocxFile(file);
    onProgress?.('Word document extracted!', 100);
    return res;
  }

  // 3. Plain text files
  if (ext === 'txt' || mime === 'text/plain') {
    const rawText = await file.text();
    if (!rawText.trim()) {
      throw new Error('The uploaded text file is empty.');
    }
    const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const delimiter = lines[0]?.includes('\t') ? '\t' : lines[0]?.includes('|') ? '|' : null;
    if (delimiter && lines.length >= 2) {
      const grid = lines.map((l) => l.split(delimiter).map((c) => c.trim()));
      const { columns, rows } = normalizeGridRows(grid);
      if (columns.length >= 2 && rows.length >= 1) {
        onProgress?.('Text table extracted!', 100);
        return {
          tableTitle: cleanFileTitle(file.name),
          category: 'Imported Text Table',
          sourceLabel: file.name,
          confidenceNote: `Parsed ${columns.length} columns and ${rows.length} rows directly.`,
          columns,
          rows,
        };
      }
    }
    return extractTextWithFallback({
      fileName: file.name,
      rawText,
      sourceLabel: file.name,
      category: 'Imported Text Table',
      onProgress,
    });
  }

  // 4. PDF extraction: Server Gemini Vision when available, else exact local PDF.js + OCR fallback
  if (ext === 'pdf' || mime === 'application/pdf') {
    if (await isServerAiExtractorAvailable()) {
      try {
        onProgress?.('Extracting PDF table via AI Vision…', 45);
        const dataUrl = await readFileAsDataUrl(file);
        const res = await extractViaServerApi({
          mode: 'file',
          fileName: file.name,
          mimeType: 'application/pdf',
          base64Data: dataUrl,
          sourceLabel: file.name,
        });
        onProgress?.('PDF extracted!', 100);
        return res;
      } catch {
        // Gracefully fall back to exact local PDF.js coordinate extractor
      }
    }
    return extractTableFromPdfLocally(file, {
      titleHint: cleanFileTitle(file.name),
      inferColumnType,
      normalizeGridRows,
      onProgress,
    });
  }

  // 5. Image extraction (PNG, JPG, WEBP): Server Gemini Vision when available, else real On-Device OCR
  if (
    mime.startsWith('image/') ||
    ['png', 'jpg', 'jpeg', 'webp'].includes(ext)
  ) {
    if (await isServerAiExtractorAvailable()) {
      try {
        onProgress?.('Extracting image table via AI Vision…', 45);
        const prepared = await prepareHighResScanImageDataUrl(file, 2048);
        const res = await extractViaServerApi({
          mode: 'file',
          fileName: file.name,
          mimeType: prepared.mimeType,
          base64Data: prepared.dataUrl,
          sourceLabel: file.name,
        });
        onProgress?.('Image table extracted!', 100);
        return res;
      } catch {
        // Gracefully fall back to real on-device Tesseract OCR
      }
    }
    return extractTableFromImageLocally(file, {
      titleHint: cleanFileTitle(file.name),
      sourceLabel: file.name,
      category: 'Image Table',
      inferColumnType,
      normalizeGridRows,
      onProgress,
    });
  }

  throw new Error(
    `Unsupported file format (.${ext || 'unknown'}). Please upload CSV, Excel (.xlsx/.xls), PDF, Word (.docx), Image (.png/.jpg/.webp), or TXT.`
  );
}

/**
 * Extracts a table directly from a live camera captured frame or uploaded page picture (JPEG/PNG data URL).
 * Uses Server AI Vision when configured, with automatic real On-Device Tesseract OCR fallback.
 */
export async function extractTableFromCapturedPage(
  capturedDataUrl: string,
  pageTitle = 'Scanned Page Table',
  onProgress?: ExtractionProgressCallback
): Promise<ExtractedTableDataset> {
  if (await isServerAiExtractorAvailable()) {
    try {
      onProgress?.('Extracting page table via AI Vision…', 45);
      const prepared = await prepareHighResScanImageDataUrl(capturedDataUrl, 2048);
      const res = await extractViaServerApi({
        mode: 'camera-page',
        fileName: `${pageTitle}.jpg`,
        mimeType: prepared.mimeType,
        base64Data: prepared.dataUrl,
        sourceLabel: 'Live Page Scan',
      });
      onProgress?.('Page table extracted!', 100);
      return res;
    } catch {
      // Gracefully fall back to real on-device Tesseract OCR
    }
  }

  return extractTableFromImageLocally(capturedDataUrl, {
    titleHint: pageTitle,
    sourceLabel: 'Live Page Scan (On-Device OCR)',
    category: 'Scanned Page',
    inferColumnType,
    normalizeGridRows,
    onProgress,
  });
}

function makeFieldId(label: string, idx: number, used: Set<string>): string {
  const lower = label.toLowerCase().trim();
  let candidate = '';
  if (/^(full\s*)?name$|participant|student\s*name|candidate/.test(lower)) {
    candidate = 'fullName';
  } else if (/reg(\.|istration)?\s*(no|num|number|#)?|roll\s*(no|num)?/.test(lower)) {
    candidate = 'regNo';
  } else if (/^email|e-mail/.test(lower)) {
    candidate = 'email';
  } else if (/phone|whatsapp|mobile|contact/.test(lower)) {
    candidate = 'phone';
  } else if (/^semester$/.test(lower)) {
    candidate = 'semester';
  } else if (/^section$/.test(lower)) {
    candidate = 'section';
  } else {
    candidate =
      lower
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 32) || `col_${idx + 1}`;
  }

  let unique = candidate;
  let counter = 2;
  while (used.has(unique)) {
    unique = `${candidate}_${counter}`;
    counter++;
  }
  used.add(unique);
  return unique;
}

/**
 * Converts an approved ExtractedTableDataset into a brand-new separate DeptForm table + synced FormRecord[] rows.
 */
export function buildFormAndRecordsFromExtractedTable(
  dataset: ExtractedTableDataset,
  options: {
    refPrefix: string;
    venue?: string;
    description?: string;
  }
): { form: DeptForm; records: FormRecord[] } {
  const nowIso = new Date().toISOString();
  const formId = `form-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
  const usedIds = new Set<string>();

  const fields: FormField[] = dataset.columns.map((col, idx) => ({
    id: makeFieldId(col.label, idx, usedIds),
    label: col.label.trim() || `Column ${idx + 1}`,
    type: VALID_FIELD_TYPES.includes(col.type) ? col.type : 'text',
    required: idx === 0,
    placeholder: '',
  }));

  const form: DeptForm = {
    id: formId,
    title: dataset.tableTitle.trim() || 'Imported Data Table',
    description:
      options.description ||
      `Imported from ${dataset.sourceLabel} (${dataset.rows.length} rows). Manage entries, share as a live form, or export reports.`,
    category: dataset.category.trim() || 'Imported Dataset',
    status: 'Active',
    deadline: '',
    venue: options.venue || '',
    maxResponses: null,
    preventDuplicates: false,
    createdAt: nowIso,
    fields,
    announcements: { formal: '', friendly: '', urgent: '' },
  };

  const baseTs = Date.now();
  const records: FormRecord[] = dataset.rows.map((row, rIdx) => {
    const recId = `rec-${baseTs}-${rIdx}-${Math.random().toString(36).slice(2, 5)}`;
    const data: Record<string, string> = {};
    fields.forEach((f, cIdx) => {
      data[f.id] = (row[cIdx] ?? '').trim();
    });
    return {
      id: recId,
      formId,
      submittedAt: new Date(baseTs - rIdx * 1000).toISOString(),
      status: 'Verified',
      syncState: 'Synced',
      source: 'scanner',
      data,
      verificationCode: getRecordVerificationCode({ id: recId, formId }, options.refPrefix),
    };
  });

  return { form, records };
}

/**
 * Maps extracted rows onto an existing DeptForm's fields (matching by normalized header label or column index).
 */
export function mapExtractedRowsToExistingForm(
  dataset: ExtractedTableDataset,
  targetForm: DeptForm,
  refPrefix: string
): FormRecord[] {
  const baseTs = Date.now();
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

  const fieldIndexByCol = dataset.columns.map((col, cIdx) => {
    const colKey = norm(col.label);
    const exactMatch = targetForm.fields.find((f) => norm(f.label) === colKey);
    if (exactMatch) return exactMatch.id;
    const partialMatch = targetForm.fields.find(
      (f) => norm(f.label).includes(colKey) || colKey.includes(norm(f.label))
    );
    if (partialMatch) return partialMatch.id;
    return targetForm.fields[cIdx]?.id || null;
  });

  return dataset.rows.map((row, rIdx) => {
    const recId = `rec-${baseTs}-${rIdx}-${Math.random().toString(36).slice(2, 5)}`;
    const data: Record<string, string> = {};
    targetForm.fields.forEach((f) => {
      data[f.id] = '';
    });
    row.forEach((cellVal, cIdx) => {
      const targetFieldId = fieldIndexByCol[cIdx];
      if (targetFieldId) {
        data[targetFieldId] = (cellVal ?? '').trim();
      }
    });
    return {
      id: recId,
      formId: targetForm.id,
      submittedAt: new Date(baseTs - rIdx * 1000).toISOString(),
      status: 'Verified',
      syncState: 'Synced',
      source: 'scanner',
      data,
      verificationCode: getRecordVerificationCode({ id: recId, formId: targetForm.id }, refPrefix),
    };
  });
}
