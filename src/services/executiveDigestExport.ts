import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { UniversityBrandingConfig } from '../types';
import {
  buildExecutiveDigestCsv,
  type UniversityExecutiveDigest,
} from '../utils/universityExecutiveDigest';
import { saveOrShareBlob } from '../utils/mobileFileShare';

export async function downloadUniversityExecutiveDigestPdf(
  digest: UniversityExecutiveDigest,
  branding: UniversityBrandingConfig
): Promise<string> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 36;

  // Institutional Top Accent Strip
  doc.setFillColor(27, 59, 140);
  doc.rect(0, 0, pageWidth, 8, 'F');

  // Header Typography
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(
    branding.universityName || 'University Central Administration',
    margin,
    38
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `University-Wide Cross-Department Executive Digest & Schedule Report · Generated ${new Date(
      digest.generatedAt
    ).toLocaleString()}`,
    margin,
    54
  );

  // Executive KPI Summary Row
  const kpis = [
    ['Portals Tracked', String(digest.totals.totalPortals)],
    ['Events (Active)', `${digest.totals.totalForms} (${digest.totals.activeForms})`],
    ['Registrations', `${digest.totals.totalRegistrations} (${digest.totals.verificationRatePct}% verified)`],
    ['Checked In', `${digest.totals.totalPresentCheckIns} (${digest.totals.avgAttendanceRatePct}%)`],
    ['Fees Collected', `${digest.totals.primaryCurrency} ${digest.totals.totalFeeCollected.toLocaleString()}`],
    ['Conflicts', `${digest.totals.totalConflictCount} (${digest.totals.highConflictCount} high)`],
  ];

  const boxW = (pageWidth - margin * 2 - 10 * (kpis.length - 1)) / kpis.length;
  kpis.forEach(([label, val], idx) => {
    const x = margin + idx * (boxW + 10);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(x, 68, boxW, 44, 6, 6, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(label.toUpperCase(), x + 8, 83);

    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(val, x + 8, 101);
  });

  // Table 1: Department Performance Scorecard
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('Department & Portal Performance Summary', margin, 132);

  autoTable(doc, {
    startY: 140,
    margin: { left: margin, right: margin },
    styles: { fontSize: 8.5, cellPadding: 5, textColor: [30, 41, 59] },
    headStyles: { fillColor: [27, 59, 140], textColor: [255, 255, 255], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    head: [[
      'Portal / Department',
      'Code',
      'Events',
      'Active',
      'Registrations',
      'Verified %',
      'Attendance %',
      `Fees (${digest.totals.primaryCurrency})`,
      'Certificates',
      'Conflicts',
    ]],
    body: digest.departmentScorecards.map((sc) => [
      sc.departmentName,
      sc.shortCode,
      String(sc.totalForms),
      String(sc.activeForms),
      String(sc.totalRegistrations),
      `${sc.verificationRatePct}%`,
      `${sc.attendanceRatePct}%`,
      sc.feeCollected.toLocaleString(),
      String(sc.certificatesIssued),
      String(sc.conflictCount),
    ]),
  });

  // Table 2: Detected Schedule Conflicts (if any)
  const afterScorecardY =
    ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY || 260) + 22;

  if (digest.conflicts.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(185, 28, 28);
    doc.text(`Detected Schedule & Venue Conflicts (${digest.conflicts.length})`, margin, afterScorecardY);

    autoTable(doc, {
      startY: afterScorecardY + 8,
      margin: { left: margin, right: margin },
      styles: { fontSize: 8.5, cellPadding: 5, textColor: [30, 41, 59] },
      headStyles: { fillColor: [185, 28, 28], textColor: [255, 255, 255], fontStyle: 'bold' },
      head: [['Severity', 'Date', 'Venue', 'Conflict Details', 'Recommended Action']],
      body: digest.conflicts.map((c) => [
        c.severity === 'high' ? 'HIGH · Venue Overlap' : 'MEDIUM · Same-Day',
        c.date,
        c.venue,
        c.detail,
        c.recommendation,
      ]),
    });
  }

  const fileName = `University_Executive_Digest_${new Date(digest.generatedAt).toISOString().slice(0, 10)}.pdf`;
  const pdfBlob = doc.output('blob');
  await saveOrShareBlob(pdfBlob, fileName, 'application/pdf');
  return fileName;
}

export async function downloadUniversityExecutiveDigestCsv(
  digest: UniversityExecutiveDigest
): Promise<string> {
  const csv = buildExecutiveDigestCsv(digest);
  const fileName = `University_Executive_Digest_${new Date(digest.generatedAt).toISOString().slice(0, 10)}.csv`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  await saveOrShareBlob(blob, fileName, 'text/csv');
  return fileName;
}
