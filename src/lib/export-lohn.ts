/**
 * PDF Export: Arbeitszeitnachweis
 * Abrechnungszeitraum: 21. des Vormonats — 20. des aktuellen Monats
 *
 * Dokument:
 *  - generateArbeitszeitnachweis(): Stundennachweis (keine Geldbeträge)
 *  (Lohnzettel: siehe src/lib/payroll/payslip-pdf.ts – Entgeltbescheinigung nach EBV)
 */

import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface LohnExportEntry {
  date: string;               // ISO date of clock-in
  clockIn: string;            // ISO datetime
  clockOut: string;           // ISO datetime
  workMinutes: number;
  siteName: string;
  siteAddress: string;
  region: string;
  isRemote: boolean;
  distanceKm: number;
  travelBonusMinutes: number; // 60 if remote, else 0
  categories: string[];
}

export interface LohnExportWorker {
  id: string;
  name: string;
  contractType?: string;
  hourlyRate?: number;
  monthlyTargetHours?: number;
  taxClass?: number;
  hasChurchTax?: boolean;
  kinder?: number;
  svNr?: string;
  steuerId?: string;
  statusTaetigkeit?: string;
  kvZusatzRate?: number;
  signatureData?: string; // base64 PNG data-URL (nach SVG→PNG Konvertierung im Browser)
}

export interface CompanySettings {
  name: string;
  siteName?: string;
  address?: string;
  city?: string;
  postalCode?: string;
  taxNumber?: string;
  phone?: string;
  email?: string;
  website?: string;
  logoData?: string; // base64 data-URL
}

export interface LohnExportParams {
  worker: LohnExportWorker;
  entries: LohnExportEntry[];
  month: number;  // 0-based JS month
  year: number;
  /** @deprecated use company.name */
  companyName?: string;
  company?: CompanySettings;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const MONTH_NAMES_DE = [
  'Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
  'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
];

const WEEKDAY_SHORT_DE = ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'];



const PRIMARY  = [0, 51, 102]    as [number, number, number]; // Dark blue - German official color
const LIGHT_BG = [248, 249, 250] as [number, number, number]; // Light gray background
const BORDER   = [200, 200, 200] as [number, number, number]; // Standard gray border

type PdfChromeTheme = {
  background: [number, number, number];
  accent: [number, number, number];
  primaryText: [number, number, number];
  secondaryText: [number, number, number];
  tertiaryText: [number, number, number];
  separator: [number, number, number];
};

const DEFAULT_CHROME_THEME: PdfChromeTheme = {
  background: PRIMARY,
  accent: [0, 30, 70],
  primaryText: [255, 255, 255],
  secondaryText: [200, 215, 240],
  tertiaryText: [160, 185, 220],
  separator: [0, 30, 70],
};

const PRINT_LIGHT_CHROME_THEME: PdfChromeTheme = {
  background: [241, 243, 245],
  accent: [154, 164, 178],
  primaryText: [31, 41, 51],
  secondaryText: [79, 91, 107],
  tertiaryText: [104, 116, 132],
  separator: [190, 196, 204],
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pad2(n: number) { return String(n).padStart(2, '0'); }

function fmtTime(iso: string): string {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtHHMM(minutes: number): string {
  const h = Math.floor(Math.abs(minutes) / 60);
  const m = Math.abs(minutes) % 60;
  return `${pad2(h)}:${pad2(m)}`;
}


function getBillingPeriod(month: number, year: number) {
  let startMonth = month - 1;
  let startYear = year;
  if (startMonth < 0) { startMonth = 11; startYear = year - 1; }
  const start = new Date(startYear, startMonth, 21);
  const end   = new Date(year, month, 20);
  const label = `21. ${MONTH_NAMES_DE[startMonth]} ${startYear} – 20. ${MONTH_NAMES_DE[month]} ${year}`;
  return { start, end, label };
}

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function isInBillingPeriod(entry: LohnExportEntry, start: Date, end: Date): boolean {
  const value = entry.date.split('T')[0];
  return value >= dateKey(start) && value <= dateKey(end);
}

function fmtPeriodRange(start: Date, end: Date): string {
  return `${pad2(start.getDate())}.${pad2(start.getMonth() + 1)}.${start.getFullYear()} - ${pad2(end.getDate())}.${pad2(end.getMonth() + 1)}.${end.getFullYear()}`;
}

function fmtDateKey(value: string): string {
  const [year, month, day] = value.split('-');
  return `${day}.${month}.${year}`;
}

function getWeekdayFromDateKey(value: string): string {
  const [year, month, day] = value.split('-').map(Number);
  return WEEKDAY_SHORT_DE[new Date(year, month - 1, day).getDay()];
}



// ─── Shared PDF utilities ─────────────────────────────────────────────────────

function makeDoc() {
  return new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
}

const W      = 210;
const MARGIN = 8; // Reduced margin for better space utilization
const CW     = W - MARGIN * 2; // content width

function fillRect(doc: jsPDF, x: number, y: number, w: number, h: number, rgb: [number,number,number]) {
  doc.setFillColor(...rgb);
  doc.rect(x, y, w, h, 'F');
}

/**
 * Zeichnet ein Unterschrift-Bild in eine Bounding-Box, unter Beibehaltung des
 * Originalseitenverhältnisses (SignaturPad: 340 × 160 px → Ratio 2.125 : 1).
 */
function addSignatureImage(
  doc: jsPDF, dataUrl: string,
  boxX: number, boxY: number, boxW: number, boxH: number,
) {
  const RATIO = 340 / 160; // PAD_W / PAD_H — Breite ist 2.125× die Höhe
  // Berechne größtmögliche Größe, die in die Box passt
  let imgH = Math.min(boxH, boxW / RATIO);
  let imgW = imgH * RATIO;
  // Zentriert in der Box
  const ox = (boxW - imgW) / 2;
  const oy = (boxH - imgH) / 2;
  try {
    doc.addImage(dataUrl, 'PNG', boxX + ox, boxY + oy, imgW, imgH);
  } catch { /* Bild nicht verfügbar */ }
}

const ARBEITSZEIT_HEADER_H = 22;

function drawFooter(
  doc: jsPDF,
  company: CompanySettings,
  workerName: string,
  periodLabel: string,
  theme: PdfChromeTheme = DEFAULT_CHROME_THEME,
) {
  // Footer band: 14mm tall, starts at y=283 (ends at y=297, within A4 297mm)
  const FY = 283;
  fillRect(doc, 0, FY, W, 14, theme.background);

  // Thin separator line between the two footer rows
  doc.setDrawColor(...theme.separator);
  doc.setLineWidth(0.2);
  doc.line(MARGIN, FY + 7, W - MARGIN, FY + 7);

  doc.setTextColor(...theme.primaryText);
  doc.setFont('helvetica', 'normal');

  // ── Row 1: company name + website  |  page number ──
  doc.setFontSize(7.5);
  const leftText = [company.name, company.website].filter(Boolean).join('  ·  ');
  doc.text(leftText, MARGIN, FY + 5);
  doc.text('Seite 1', W - MARGIN, FY + 5, { align: 'right' });

  // ── Row 2: creation date · worker · period (centered, slightly dimmed) ──
  doc.setFontSize(6.5);
  doc.setTextColor(...theme.secondaryText);
  const centerText = `Erstellt: ${new Date().toLocaleDateString('de-DE')}  ·  ${workerName}  ·  ${periodLabel}`;
  doc.text(centerText, W / 2, FY + 12, { align: 'center' });
}

function drawArbeitszeitHeader(
  doc: jsPDF,
  monthLabel: string,
  periodRange: string,
  company: CompanySettings,
) {
  fillRect(doc, 0, 0, W, ARBEITSZEIT_HEADER_H, PRINT_LIGHT_CHROME_THEME.background);
  fillRect(doc, 0, ARBEITSZEIT_HEADER_H - 1.1, W, 1.1, PRINT_LIGHT_CHROME_THEME.accent);

  const logoSize = 13;
  let textOffsetX = 0;
  if (company.logoData) {
    try {
      const fmt = company.logoData.startsWith('data:image/png') ? 'PNG' : 'JPEG';
      doc.addImage(company.logoData, fmt, MARGIN, 4, logoSize, logoSize);
      textOffsetX = logoSize + 3;
    } catch {
      textOffsetX = 0;
    }
  }

  const leftX = MARGIN + textOffsetX;
  doc.setTextColor(...PRINT_LIGHT_CHROME_THEME.primaryText);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.6);
  doc.text((company.name || '').toUpperCase(), leftX, 7.5);

  const companyLine = [
    company.address,
    [company.postalCode, company.city].filter(Boolean).join(' '),
    company.email,
  ].filter(Boolean).join('  |  ');
  if (companyLine) {
    doc.setTextColor(...PRINT_LIGHT_CHROME_THEME.secondaryText);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.4);
    doc.text(companyLine, leftX, 12.5, { maxWidth: 108 });
  }

  const rightX = W - MARGIN;
  doc.setTextColor(...PRIMARY);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('ARBEITSZEITNACHWEIS', rightX, 7.5, { align: 'right' });

  doc.setTextColor(75, 88, 104);
  doc.setFontSize(7);
  doc.text(monthLabel, rightX, 12.5, { align: 'right' });

  doc.setTextColor(92, 104, 120);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text(`Zeitraum: ${periodRange}`, rightX, 17, { align: 'right' });
}

// ─── 1. ARBEITSZEITNACHWEIS ───────────────────────────────────────────────────
//     Stundennachweis ohne Geldbeträge

export function generateArbeitszeitnachweis(params: LohnExportParams) {
  const { worker, month, year } = params;
  const company: CompanySettings = params.company ?? { name: params.companyName ?? 'Meine Firma' };

  const { start: periodStart, end: periodEnd, label: periodLabel } = getBillingPeriod(month, year);
  const periodRange = fmtPeriodRange(periodStart, periodEnd);
  const entries = params.entries
    .filter(entry => isInBillingPeriod(entry, periodStart, periodEnd))
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  const doc = makeDoc();
  const monthLabel = `${MONTH_NAMES_DE[month].toUpperCase()} ${year}`;

  // ── Header ──
  drawArbeitszeitHeader(doc, monthLabel, periodRange, company);

  // ── Employee info box (no financial data) ──
  let y = ARBEITSZEIT_HEADER_H + 3;
  fillRect(doc, MARGIN, y, CW, 10, LIGHT_BG);
  doc.setDrawColor(...BORDER);
  doc.setLineWidth(0.2);
  doc.rect(MARGIN, y, CW, 10);

  // Group entries by date
  const groupedEntriesMap = new Map<string, {
    dateKey: string;
    date: string;
    siteNames: Set<string>;
    regions: Set<string>;
    categories: Set<string>;
    clockIn: string;
    clockOut: string;
    workMinutes: number;
    travelBonusMinutes: number;
  }>();

  entries.forEach(e => {
    const d = e.date.split('T')[0];
    if (!groupedEntriesMap.has(d)) {
      groupedEntriesMap.set(d, {
        dateKey: d,
        date: e.date, // keep original for display if needed, but wait, fmtDate might expect a valid date string. Let's just use e.date or d
        siteNames: new Set(e.siteName || e.siteAddress
          ? [e.siteAddress ? `${e.siteName} - ${e.siteAddress}` : e.siteName]
          : []),
        regions: new Set(e.region ? [e.region] : []),
        categories: new Set(e.categories),
        clockIn: e.clockIn,
        clockOut: e.clockOut,
        workMinutes: e.workMinutes,
        travelBonusMinutes: Math.max(-60, e.travelBonusMinutes),
      });
    } else {
      const g = groupedEntriesMap.get(d)!;
      if (e.siteName || e.siteAddress) g.siteNames.add(e.siteAddress ? `${e.siteName} - ${e.siteAddress}` : e.siteName);
      if (e.region) g.regions.add(e.region);
      e.categories.forEach(c => g.categories.add(c));

      // Update earliest clockIn and latest clockOut
      if (new Date(e.clockIn) < new Date(g.clockIn)) g.clockIn = e.clockIn;
      if (new Date(e.clockOut) > new Date(g.clockOut)) g.clockOut = e.clockOut;

      g.workMinutes += e.workMinutes;
      // Maximal -60 Minuten Fahrtabzug pro Tag (unabhaengig von Anzahl der Standorte)
      g.travelBonusMinutes = Math.max(-60, g.travelBonusMinutes + e.travelBonusMinutes);
    }
  });

  const groupedEntries = Array.from(groupedEntriesMap.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  const MIN_ROWS = 14;
  const rowCount = Math.max(groupedEntries.length, MIN_ROWS);
  const compactLayout = rowCount >= 24;
  const balancedLayout = rowCount >= 18;
  const rowHeight = balancedLayout
    ? Math.max(6.6, Math.min(8.2, (194 / rowCount)))
    : 0;
  const bodyFontSize = compactLayout ? 6.7 : balancedLayout ? 7.2 : 8;
  const bodyPadding = compactLayout ? 0.85 : balancedLayout ? 1.15 : 2;
  const objectFontSize = compactLayout ? 6.3 : balancedLayout ? 6.9 : 7.5;
  const categoryFontSize = compactLayout ? 5.1 : balancedLayout ? 5.6 : 5.5;

  // Summen aus gruppierten Einträgen — korrekt auf max -60 Min/Tag begrenzt
  const totalWorkMin  = groupedEntries.reduce((s, e) => s + e.workMinutes, 0);
  const totalBonusMin = groupedEntries.reduce((s, e) => s + e.travelBonusMinutes, 0);
  const totalMin      = totalWorkMin + totalBonusMin;

  const fields: Array<{ label: string; value: string }> = [
    { label: 'MITARBEITER', value: worker.name },
    { label: 'ZEITRAUM', value: periodRange },
    { label: 'ARBEITSTAGE', value: String(groupedEntries.length) },
    { label: 'GESAMT ARBEIT', value: `${fmtHHMM(totalWorkMin)} Std.` },
  ];
  fields.forEach((f, i) => {
    const x = MARGIN + 3 + i * (CW / 4);
    doc.setTextColor(80, 90, 110);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.text(`${f.label}:`, x, y + 6.5);
    const labelW = doc.getTextWidth(`${f.label}: `);
    doc.setTextColor(...PRIMARY);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.3);
    doc.text(f.value, x + labelW, y + 6.5, {
      maxWidth: (CW / 4) - labelW - 4,
    });
  });

  y += balancedLayout ? 12 : 14;

  // ── Table ──
  const tableHead = [[
    { content: 'Nr.',             styles: { halign: 'center' as const } },
    { content: 'Datum',           styles: { halign: 'center' as const } },
    { content: 'Tag',             styles: { halign: 'center' as const } },
    { content: 'Objekt / Adresse', styles: { halign: 'left' as const } },
    { content: 'Tätigkeiten',     styles: { halign: 'left' as const } },
    { content: compactLayout ? 'Von' : 'Beginn', styles: { halign: 'center' as const } },
    { content: compactLayout ? 'Bis' : 'Ende', styles: { halign: 'center' as const } },
    { content: compactLayout ? 'Arb.' : 'Std.', styles: { halign: 'center' as const } },
    { content: compactLayout ? 'Fahrt' : 'Fahrtzt.', styles: { halign: 'center' as const } },
    { content: compactLayout ? 'Signatur' : 'Unterschrift', styles: { halign: 'center' as const } },
  ]];

  const tableBody: any[] = groupedEntries.map((e, idx) => {
    const siteStr = Array.from(e.siteNames)
      .map(site => site.replace(/Ø=ÜÍ\s*LR-\s*\d+/g, '').replace(/Ø=ÜÍ\s*LR\s*-\s*\d+/g, '').replace(/Ø=ÜÍ/g, '').replace(/LR\s*-\s*\d+/g, '').trim())
      .filter(Boolean)
      .join(compactLayout ? ', ' : '\n') || '—';
      const objStr = siteStr;
      // Join categories with a comma and space instead of newline to save vertical space
      const catStr = e.categories.size > 0 ? Array.from(e.categories).join(', ') : '—';

    return [
      { content: String(idx + 1), styles: { halign: 'center' as const, textColor: [110,120,140] as [number,number,number] } },
      { content: fmtDateKey(e.dateKey), styles: { halign: 'center' as const } },
      { content: getWeekdayFromDateKey(e.dateKey), styles: { halign: 'center' as const } },
      {
        content: objStr,
        styles: {
          fontSize: objectFontSize,
          cellPadding: bodyPadding,
          overflow: compactLayout ? 'ellipsize' as const : 'linebreak' as const,
        },
      },
      {
        content: catStr,
        styles: {
          fontSize: categoryFontSize,
          textColor: [60, 80, 120] as [number,number,number],
          cellPadding: bodyPadding,
          overflow: compactLayout ? 'ellipsize' as const : 'linebreak' as const,
        },
      },
      { content: fmtTime(e.clockIn),  styles: { halign: 'center' as const, fontStyle: 'bold' as const } },
      { content: fmtTime(e.clockOut), styles: { halign: 'center' as const, fontStyle: 'bold' as const } },
      {
        content: fmtHHMM(e.workMinutes),
        styles: { halign: 'center' as const, fontStyle: 'bold' as const, textColor: PRIMARY },
      },
      {
        content: (e.travelBonusMinutes ?? 0) !== 0 ? `-${fmtHHMM(Math.abs(e.travelBonusMinutes))}` : '—',
        styles: {
          halign: 'center' as const,
          textColor: (e.travelBonusMinutes ?? 0) !== 0 ? ([180, 40, 40] as [number,number,number]) : ([160,165,175] as [number,number,number]),
          fontStyle: (e.travelBonusMinutes ?? 0) !== 0 ? 'bold' as const : 'normal' as const,
        },
      },
      { content: '', styles: { halign: 'center' as const } }, // Unterschrift
    ];
  });

  // Filler rows up to MIN_ROWS
  while (tableBody.length < MIN_ROWS) {
    tableBody.push(
      Array(10).fill(null).map((_, i) =>
        ({ content: '', styles: { halign: (i === 0 || i >= 5) ? 'center' as const : 'left' as const } })
      )
    );
  }

  autoTable(doc, {
    startY: y,
    head: tableHead,
    body: tableBody,
    margin: { left: MARGIN, right: MARGIN },
    tableWidth: CW,
    styles: {
      font: 'helvetica',
      fontSize: bodyFontSize,
      cellPadding: bodyPadding,
      lineColor: BORDER,
      lineWidth: 0.15,
      overflow: compactLayout ? 'ellipsize' : 'linebreak',
      minCellHeight: balancedLayout ? rowHeight : 0,
    },
    headStyles: {
      fillColor: PRIMARY,
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: compactLayout ? 6.7 : balancedLayout ? 7.2 : 8,
      halign: 'center',
      cellPadding: compactLayout ? 1 : balancedLayout ? 1.25 : 2,
    },
    alternateRowStyles: { fillColor: [250, 251, 255] },
    columnStyles: {
        0: { cellWidth: 7,  halign: 'center' },  // Nr.
        1: { cellWidth: 18, halign: 'center' },  // Datum
        2: { cellWidth: 9,  halign: 'center' },  // Tag
        3: { cellWidth: 46 },                    // Objekt / Adresse
        4: { cellWidth: 45 },                    // Tätigkeiten
        5: { cellWidth: 12, halign: 'center' },  // Beginn
        6: { cellWidth: 12, halign: 'center' },  // Ende
        7: { cellWidth: 11, halign: 'center' },  // Std.
        8: { cellWidth: 10, halign: 'center' },  // Fahrtzt.
        9: { cellWidth: 24, halign: 'center' },  // Unterschrift
      },
    didParseCell: (data) => {
      if (data.section === 'body' && data.row.index >= groupedEntries.length) {
        data.cell.styles.fillColor = [248, 249, 252];
        data.cell.styles.textColor = [210, 215, 225];
      }
    },
    didDrawCell: (data) => {
      // Unterschrift-Spalte (Index 9) — Signatur in jede Zeile einzeichnen
      if (
        data.section === 'body' &&
        data.column.index === 9 &&
        data.row.index < groupedEntries.length &&
        worker.signatureData
      ) {
        const { x, y, width, height } = data.cell;
        addSignatureImage(doc, worker.signatureData, x + 1, y + 0.5, width - 2, height - 1);
      }
    },
  });

  // ── Summary (hours only, no money) ──
  const finalY = (doc as any).lastAutoTable.finalY as number;
  const summaryH = compactLayout ? 19 : 22;
  let sy = finalY + (compactLayout ? 1.8 : 4);
  if (sy + summaryH > 283) { doc.addPage(); sy = 20; }

  fillRect(doc, MARGIN, sy, CW, summaryH, LIGHT_BG);
  doc.setDrawColor(...BORDER);
  doc.setLineWidth(0.2);
  doc.rect(MARGIN, sy, CW, summaryH);
  fillRect(doc, MARGIN, sy, 2, summaryH, PRIMARY);

  doc.setTextColor(...PRIMARY);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(compactLayout ? 7 : 7.8);
  doc.text('STUNDEN-ZUSAMMENFASSUNG', MARGIN + 5, sy + 6);

  const signatureX = MARGIN + CW * 0.68;
  const signatureW = MARGIN + CW - signatureX;
  doc.setDrawColor(...BORDER);
  doc.line(signatureX - 4, sy + 2.5, signatureX - 4, sy + summaryH - 2.5);

  const statY = sy + (compactLayout ? 13.5 : 15);
  const drawInlineStat = (label: string, value: string, x: number, accent: [number, number, number] = PRIMARY) => {
    doc.setTextColor(80, 95, 115);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(compactLayout ? 6.2 : 6.7);
    doc.text(label, x, statY);
    doc.setTextColor(...accent);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(compactLayout ? 7.1 : 7.8);
    doc.text(value, x + doc.getTextWidth(label) + 2, statY);
  };

  drawInlineStat('Arbeitszeit:', `${fmtHHMM(totalWorkMin)} Std.`, MARGIN + 5);
  if (totalBonusMin !== 0) {
    drawInlineStat('Fahrt:', `-${fmtHHMM(Math.abs(totalBonusMin))} Std.`, MARGIN + 53, [180, 40, 40]);
  }
  drawInlineStat('Netto:', `${fmtHHMM(totalMin)} Std.`, MARGIN + (totalBonusMin !== 0 ? 93 : 61));

  doc.setTextColor(80, 95, 115);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(compactLayout ? 5.8 : 6.3);
  doc.text('Ort / Datum', signatureX, sy + 5.5);
  doc.line(signatureX + 24, sy + 5.5, signatureX + signatureW - 4, sy + 5.5);
  doc.text('Unterschrift Mitarbeiter', signatureX, sy + (compactLayout ? 13 : 14.5));
  if (worker.signatureData) {
    addSignatureImage(doc, worker.signatureData, signatureX + 38, sy + 8.5, signatureW - 42, compactLayout ? 5.8 : 7);
  }
  doc.line(signatureX + 38, sy + summaryH - 4, signatureX + signatureW - 4, sy + summaryH - 4);

  drawFooter(doc, company, worker.name, periodLabel, PRINT_LIGHT_CHROME_THEME);

  const safeName = worker.name.replace(/\s+/g, '_');
  const monthName = new Date(year, month).toLocaleString('de-DE', { month: 'long' });
  const fileName = `${safeName}_${monthName}_${year}_ARBEITSZEIT.pdf`;
  
  doc.setProperties({
    title: fileName,
    subject: 'Arbeitszeitnachweis',
    author: company.name,
  });

  const blobUrl = URL.createObjectURL(doc.output('blob'));
  return `${blobUrl}#filename=${encodeURIComponent(fileName)}`;
}

// ─── 2. LOHNZETTEL ───────────────────────────────────────────────────────────
//     Gehaltsabrechnung ohne Tagesliste

export function save(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
