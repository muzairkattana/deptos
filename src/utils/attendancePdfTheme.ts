/**
 * Executive Institutional Color Palette & Typography Helpers for Official Attendance Sheet PDFs.
 *
 * Color-matched directly to the UET Mardan University Crest Dark Navy Blue (#0C2975),
 * paired with Burnished Antique Gold (#BA8E2E) and Warm Archival Ivory (#FAF9F6).
 * Designed for crisp legibility on screen, color laser print, and grayscale office print.
 */

export type RgbTuple = [number, number, number];

export interface AttendancePdfPalette {
  /** Exact UET Mardan Crest Dark Navy Blue (#0C2975) — primary hero banner, table header, primary structural ink */
  forestDeep: RgbTuple;
  /** Deeper Architectural Crest Navy (#081E5C) — subtle secondary right metadata panel on hero banner */
  forestMid: RgbTuple;
  /** Crest Navy Accent (#163E98) — QR scan highlight, progress gauge fill, accent labels */
  forestAccent: RgbTuple;
  /** Burnished Antique Gold — precision header rule, emblem rim, rate card top rule */
  goldAccent: RgbTuple;
  /** Soft Champagne Gold — high-contrast eyebrow & reference text on deep navy header */
  goldChampagne: RgbTuple;
  /** Crisp Mist Silver-Ivory — clean subtitle text on deep navy header */
  headerSubtleText: RgbTuple;
  /** Muted Cool Mist — optional campus address line on deep navy header */
  headerAddressText: RgbTuple;

  /** Crisp paper white */
  paperWhite: RgbTuple;
  /** Archival Warm Ivory — metadata strip, alternate table rows */
  ivorySurface: RgbTuple;
  /** Warm Stone Hairline — table borders, card outlines, divider rules */
  stoneBorder: RgbTuple;
  /** Deeper Stone — strong structural dividers */
  stoneRule: RgbTuple;

  /** Primary deep charcoal text */
  inkPrimary: RgbTuple;
  /** Secondary warm charcoal-slate text */
  inkSecondary: RgbTuple;
  /** Muted metadata & caption text */
  inkMuted: RgbTuple;

  /** Semantic Present state — Refined Sage & Deep Emerald */
  presentBg: RgbTuple;
  presentBorder: RgbTuple;
  presentText: RgbTuple;
  presentDot: RgbTuple;

  /** Semantic Absent state — Refined Terracotta Rose & Deep Crimson */
  absentBg: RgbTuple;
  absentBorder: RgbTuple;
  absentText: RgbTuple;
  absentDot: RgbTuple;

  /** KPI Absent card — Warm Parchment & Burnished Bronze */
  absentCardBg: RgbTuple;
  absentCardBorder: RgbTuple;
  absentCardAccent: RgbTuple;
  absentCardValue: RgbTuple;
}

export const ATTENDANCE_PDF_PALETTE: AttendancePdfPalette = {
  forestDeep: [12, 41, 117],        // #0C2975 — Exact UET Mardan Logo Dark Navy Blue
  forestMid: [8, 30, 92],           // #081E5C — Deep Architectural Crest Navy Panel
  forestAccent: [22, 62, 152],      // #163E98 — Crest Royal Navy Accent
  goldAccent: [186, 142, 46],       // #BA8E2E — Burnished Antique Gold
  goldChampagne: [236, 217, 162],   // #ECD9A2 — Soft Champagne Gold
  headerSubtleText: [216, 226, 246], // #D8E2F6 — Crisp Silver-Ivory Mist
  headerAddressText: [180, 198, 232], // #B4C6E8 — Muted Cool Mist

  paperWhite: [255, 255, 255],      // #FFFFFF
  ivorySurface: [250, 249, 246],    // #FAF9F6 — Archival Warm Ivory
  stoneBorder: [226, 228, 234],     // #E2E4EA — Cool Archival Hairline
  stoneRule: [164, 170, 182],       // #A4AAB6 — Structural Divider Stone

  inkPrimary: [18, 24, 38],         // #121826 — Deep Archival Ink
  inkSecondary: [68, 76, 92],       // #444C5C — Slate Charcoal Ink
  inkMuted: [115, 122, 136],        // #737A88 — Archival Muted Caption

  presentBg: [234, 246, 240],       // #EAF6F0 — Soft Sage Fill
  presentBorder: [162, 217, 192],   // #A2D9C0 — Delicate Emerald Border
  presentText: [11, 91, 63],        // #0B5B3F — Deep Present Ink
  presentDot: [16, 132, 92],        // #10845C — Crisp Status Dot

  absentBg: [253, 240, 242],        // #FDF0F2 — Soft Blush Rose
  absentBorder: [239, 194, 200],    // #EFC2C8 — Muted Rose Border
  absentText: [153, 27, 47],        // #991B2F — Editorial Crimson
  absentDot: [185, 45, 65],         // #B92D41 — Absent Status Dot

  absentCardBg: [253, 248, 242],    // #FDF8F2 — Warm Parchment Tint
  absentCardBorder: [237, 214, 194], // #EDD6C2 — Soft Bronze Border
  absentCardAccent: [166, 92, 34],  // #A65C22 — Burnished Terracotta
  absentCardValue: [138, 66, 20],   // #8A4214 — Deep Bronze Ink
};

/**
 * Formats the secondary department / portal subtitle line beneath the university name
 * in the PDF hero header without repeating the university name when `departmentName`
 * already includes it (e.g., "UET Mardan — University Portal").
 */
export function formatAttendanceDepartmentSubtitle(
  universityName?: string | null,
  departmentName?: string | null,
  tagline?: string | null
): string {
  const uni = String(universityName || '').replace(/\s+/g, ' ').trim();
  let dept = String(departmentName || '').replace(/\s+/g, ' ').trim();
  const tag = String(tagline || '').replace(/\s+/g, ' ').trim();

  if (uni && dept) {
    const uniLower = uni.toLowerCase();
    const deptLower = dept.toLowerCase();
    if (deptLower === uniLower) {
      dept = '';
    } else if (deptLower.startsWith(uniLower)) {
      dept = dept
        .slice(uni.length)
        .replace(/^[\s—–\-|·:,/]+/, '')
        .trim();
    }
  }

  return [dept, tag].filter(Boolean).join('  ·  ');
}
