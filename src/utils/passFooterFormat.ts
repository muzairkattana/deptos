/**
 * Verification Pass Footer Formatting & Export Column Guard Utilities
 *
 * Prevents footer text duplication and horizontal overflow on Verification Pass
 * PNG and PDF exports while keeping the QR code payload and layout intact.
 */

/**
 * Deduplicates department and university names for pass headers/footers.
 * Example:
 *  dept = "University of Engineering and Technology Mardan — Central Portal"
 *  uni  = "University of Engineering and Technology Mardan"
 *  -> "University of Engineering and Technology Mardan — Central Portal" (no duplicate!)
 */
export function formatPassInstitutionLabel(
  departmentName?: string | null,
  universityName?: string | null
): string {
  const dept = (departmentName || '').replace(/\s+/g, ' ').trim();
  const uni = (universityName || '').replace(/\s+/g, ' ').trim();

  if (!dept && !uni) return '';
  if (!dept) return uni;
  if (!uni) return dept;

  const deptLower = dept.toLowerCase();
  const uniLower = uni.toLowerCase();

  if (deptLower === uniLower) return dept;
  if (deptLower.includes(uniLower)) return dept;
  if (uniLower.includes(deptLower)) return uni;

  return `${dept} · ${uni}`;
}

/**
 * Truncates text with an ellipsis so its rendered width (via `measureWidth`)
 * strictly fits within `maxWidth`.
 */
export function truncateTextToMaxWidth(
  text: string,
  maxWidth: number,
  measureWidth: (candidate: string) => number
): string {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean || maxWidth <= 0) return '';
  if (measureWidth(clean) <= maxWidth) return clean;

  const ellipsis = '…';
  if (measureWidth(ellipsis) > maxWidth) return '';

  let low = 0;
  let high = clean.length;
  let best = '';
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = `${clean.slice(0, mid).trimEnd()}${ellipsis}`;
    if (measureWidth(candidate) <= maxWidth) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best || ellipsis;
}

/**
 * Returns true if a dynamic form field label corresponds to the internal
 * "Verified" column that must be excluded from exported CSV/XLSX/PDF files.
 */
export function isExcludedVerifiedExportColumn(label?: string | null): boolean {
  if (!label) return false;
  const normalized = label.trim().toLowerCase().replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ');
  return (
    normalized === 'verified' ||
    normalized === 'verification status' ||
    normalized === 'record status' ||
    normalized === 'verified status'
  );
}
