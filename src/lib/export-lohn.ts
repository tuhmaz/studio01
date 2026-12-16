/**
 * Arbeitszeitnachweis (PDF, im Browser erzeugt)
 *
 * Tägliche Aufzeichnung von Beginn, Ende und Dauer der Arbeitszeit – für
 * Minijobber als Nachweis nach § 17 Abs. 1 MiLoG. Druckoptimiert: weißer
 * Hintergrund, mind. 8 pt Schrift, Tabellenkopf auf jeder Seite, Summen und
 * Unterschriften auf der letzten Seite, „Seite x von y“.
 *
 * Zeitraum: 21. des Vormonats bis 20. des Abrechnungsmonats (wie die
 * Lohnabrechnung). Lohnzettel: siehe src/lib/payroll/payslip-pdf.ts.
 */
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

import { pdfText, embedPdfFont } from './pdf-fonts';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface LohnExportEntry {
  date: string;               // ISO datetime of clock-in
  clockIn: string;            // ISO datetime
  clockOut: string;           // ISO datetime
  workMinutes: number;
  siteName: string;
  siteAddress: string;
  region: string;
  isRemote: boolean;
  distanceKm: number;
  travelBonusMinutes: number; // negativ = Fahrtabzug
  categories: string[];       // bereits lesbare Bezeichnungen
}

export interface LohnExportWorker {
  id: string;
  name: string;
  personalNr?: string;
  contractType?: string;
  monthlyTargetHours?: number;
  statusTaetigkeit?: string;
  signatureData?: string;     // PNG data-URL (SVG wird vorher im Browser umgewandelt)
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
  logoData?: string;          // base64 data-URL
}

export interface LohnExportParams {
  worker: LohnExportWorker;
  entries: LohnExportEntry[];
  month: number;  // 0-basiert (JS)
  year: number;
  company: CompanySettings;
}

export interface ArbeitszeitPdf { blob: Blob; filename: string }

// ─── Konstanten ──────────────────────────────────────────────────────────────

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const CONTRACT: Record<string, string> = { VOLLZEIT: 'Vollzeit', TEILZEIT: 'Teilzeit', MINIJOB: 'Minijob', MIDIJOB: 'Midijob' };

type RGB = [number, number, number];
const INK: RGB = [25, 30, 40];
const MUTED: RGB = [90, 100, 115];
const PRIMARY: RGB = [0, 51, 102];
const HEAD_BG: RGB = [226, 233, 242];
const ZEBRA: RGB = [247, 249, 252];
const WEEKEND: RGB = [238, 240, 244];
const LINE: RGB = [190, 198, 210];
const RED: RGB = [160, 30, 30];
const DASH = '—';

const W = 210;
const H = 297;
const M = 8;
const CW = W - 2 * M;
const HEADER_BOTTOM = 28;
const FOOTER_TOP = H - 10;

// ─── Hilfen ──────────────────────────────────────────────────────────────────

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Datum/Uhrzeit immer in deutscher Zeit, unabhängig vom Gerät. */
const berlinParts = (iso: string) => {
  const parts = new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
};

const hhmm = (minutes: number) => {
  const a = Math.abs(Math.round(minutes));
  return `${minutes < 0 ? '−' : ''}${Math.floor(a / 60)}:${pad2(a % 60)}`;
};
const dmy = (key: string) => key.split('-').reverse().join('.');
const weekday = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

function period(month: number, year: number) {
  const sm = month === 0 ? 11 : month - 1;
  const sy = month === 0 ? year - 1 : year;
  return { from: `${sy}-${pad2(sm + 1)}-21`, to: `${year}-${pad2(month + 1)}-20` };
}

/** Unterschrift im Feld x..x+w, unten auf der Linie (y+h), Seitenverhältnis des Bildes. */
function addSignature(doc: jsPDF, dataUrl: string, x: number, y: number, w: number, h: number) {
  try {
    const props = doc.getImageProperties(dataUrl);
    const ratio = props.width > 0 && props.height > 0 ? props.width / props.height : 340 / 160;
    const ih = Math.min(h, w / ratio);
    const iw = ih * ratio;
    // PNG mit Transparenz – kein weißer Kasten über Linie oder Text.
    doc.addImage(dataUrl, 'PNG', x + (w - iw) / 2, y + h - ih, iw, ih);
  } catch { /* ohne Bild */ }
}

interface Day {
  key: string;
  sites: string[];
  tasks: Set<string>;
  start: string;
  end: string;
  work: number;
  travel: number;
}

function groupByDay(entries: LohnExportEntry[], from: string, to: string): Day[] {
  const days = new Map<string, Day & { startIso: string; endIso: string }>();
  for (const e of entries) {
    if (!e.clockIn || !e.clockOut) continue;
    const key = berlinParts(e.clockIn).date;
    if (key < from || key > to) continue;
    const site = [e.siteName, e.siteAddress].map(v => pdfText(v)).filter(Boolean).join(' – ');
    const d = days.get(key);
    if (!d) {
      days.set(key, {
        key, sites: site ? [site] : [], tasks: new Set(e.categories.map(c => pdfText(c)).filter(Boolean)),
        start: '', end: '', startIso: e.clockIn, endIso: e.clockOut,
        work: e.workMinutes || 0, travel: Math.max(-60, e.travelBonusMinutes || 0),
      });
      continue;
    }
    if (site && !d.sites.includes(site)) d.sites.push(site);
    e.categories.forEach(c => { const t = pdfText(c); if (t) d.tasks.add(t); });
    if (e.clockIn < d.startIso) d.startIso = e.clockIn;
    if (e.clockOut > d.endIso) d.endIso = e.clockOut;
    d.work += e.workMinutes || 0;
    d.travel = Math.max(-60, d.travel + (e.travelBonusMinutes || 0)); // höchstens 60 Min. je Tag
  }
  return Array.from(days.values())
    .map(d => ({ ...d, start: berlinParts(d.startIso).time, end: berlinParts(d.endIso).time }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

// ─── PDF ─────────────────────────────────────────────────────────────────────

interface Layout {
  fontSize: number;
  padY: number;      // Zellenabstand oben/unten in mm
  site: number;      // Spaltenbreite Objekt/Adresse; site + tasks = 109 mm
  tasks: number;
  reserve: number;   // zusätzlich freier Platz unter der Tabelle in mm
}

const NORMAL: Layout = { fontSize: 8.5, padY: 1, site: 62.5, tasks: 46.5, reserve: 0 };
/** Vom lesbarsten zum kompaktesten Layout; nie unter 8 pt in den Spalten mit Zeiten. */
const LAYOUTS: Layout[] = [
  NORMAL,
  { ...NORMAL, fontSize: 8, padY: 0.6 },
  { ...NORMAL, fontSize: 8, padY: 0.6, site: 74, tasks: 35 },
  { ...NORMAL, fontSize: 8, padY: 0.35, site: 74, tasks: 35 },
];

/**
 * Nimmt das erste Layout, das auf eine Seite passt. Gelingt das nicht, bleibt
 * es beim normalen Layout – dann stehen Summen und Unterschriften nie allein
 * auf der letzten Seite, sondern immer zusammen mit den letzten Arbeitstagen.
 */
export async function buildArbeitszeitnachweis(params: LohnExportParams): Promise<ArbeitszeitPdf> {
  for (const layout of LAYOUTS) {
    const r = await render(params, layout);
    if (r.pages === 1) return r.pdf;
  }
  const normal = await render(params, NORMAL);
  if (!normal.summaryAlone) return normal.pdf;
  return (await render(params, { ...NORMAL, reserve: 46 })).pdf;
}

async function render(params: LohnExportParams, layout: Layout): Promise<{ pdf: ArbeitszeitPdf; pages: number; summaryAlone: boolean }> {
  const { worker, month, year, company } = params;
  const { from, to } = period(month, year);
  const days = groupByDay(params.entries, from, to);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const font = await embedPdfFont(doc);
  const t = (v: string | null | undefined) => pdfText(v, font);
  const monthLabel = `${MONTHS[month]} ${year}`;
  const companyLine = [company.address, [company.postalCode, company.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ');

  const totalWork = days.reduce((s, d) => s + d.work, 0);
  const totalTravel = days.reduce((s, d) => s + d.travel, 0);
  const totalPaid = totalWork + totalTravel;
  const target = Math.max(0, Number(worker.monthlyTargetHours ?? 0)) * 60;
  const isMinijob = worker.contractType === 'MINIJOB';

  // ── Kopf auf jeder Seite ───────────────────────────────────────────────────
  const drawHeader = () => {
    let x = M;
    if (company.logoData) {
      try {
        doc.addImage(company.logoData, company.logoData.startsWith('data:image/png') ? 'PNG' : 'JPEG', M, 9, 14, 14);
        x = M + 17;
      } catch { /* ohne Logo */ }
    }
    doc.setFont(font, 'bold').setFontSize(11).setTextColor(...INK);
    doc.text(t(company.name), x, 14, { maxWidth: 95 });
    doc.setFont(font, 'normal').setFontSize(8).setTextColor(...MUTED);
    if (companyLine) doc.text(t(companyLine), x, 19, { maxWidth: 95 });
    const contact = [company.phone, company.email].filter(Boolean).join(' · ');
    if (contact) doc.text(t(contact), x, 23, { maxWidth: 95 });

    doc.setFont(font, 'bold').setFontSize(14).setTextColor(...PRIMARY);
    doc.text('Arbeitszeitnachweis', W - M, 14, { align: 'right' });
    doc.setFontSize(10).setTextColor(...INK);
    doc.text(monthLabel, W - M, 19.5, { align: 'right' });
    doc.setFont(font, 'normal').setFontSize(8).setTextColor(...MUTED);
    doc.text(`Erfasster Zeitraum ${dmy(from)} – ${dmy(to)}`, W - M, 24, { align: 'right' });
    doc.setDrawColor(...PRIMARY).setLineWidth(0.5).line(M, HEADER_BOTTOM - 2, W - M, HEADER_BOTTOM - 2);
  };

  drawHeader();

  // ── Stammdaten (nur erste Seite) ───────────────────────────────────────────
  const info: [string, string][] = [
    ['Mitarbeiter/in', t(worker.name)],
    ['Beschäftigung', CONTRACT[worker.contractType ?? ''] ?? '—'],
    ['Personalnummer', t(worker.personalNr) || '—'],
    ['Arbeitstage', String(days.length)],
  ];
  autoTable(doc, {
    startY: HEADER_BOTTOM + 1,
    margin: { left: M, right: M },
    body: [[info[0][0], info[0][1], info[1][0], info[1][1]], [info[2][0], info[2][1], info[3][0], info[3][1]]],
    theme: 'plain',
    styles: { font, fontSize: 9, cellPadding: { top: 0.9, bottom: 0.9, left: 0, right: 2 }, textColor: INK },
    columnStyles: {
      0: { textColor: MUTED, cellWidth: 32 }, 1: { fontStyle: 'bold', cellWidth: CW / 2 - 32 },
      2: { textColor: MUTED, cellWidth: 36 }, 3: { fontStyle: 'bold' },
    },
  });
  let y = (doc as any).lastAutoTable.finalY + 1;
  if (isMinijob) {
    doc.setFont(font, 'normal').setFontSize(8).setTextColor(...MUTED);
    doc.text('Aufzeichnung von Beginn, Ende und Dauer der täglichen Arbeitszeit nach § 17 Abs. 1 MiLoG.', M, y + 3);
    y += 5;
  }

  // ── Tagesliste ─────────────────────────────────────────────────────────────
  const body = days.map(d => {
    const wd = weekday(d.key);
    return [
      { content: `${WEEKDAYS[wd]} ${dmy(d.key).slice(0, 6)}`, styles: { fontStyle: (wd === 0 || wd === 6 ? 'bold' : 'normal') as 'bold' | 'normal' } },
      d.sites.join('\n') || DASH,
      Array.from(d.tasks).join(', ') || DASH,
      d.start,
      d.end,
      hhmm(d.work),
      d.travel ? { content: hhmm(d.travel), styles: { textColor: RED } } : DASH,
      { content: hhmm(d.work + d.travel), styles: { fontStyle: 'bold' as const } },
    ];
  });
  if (!body.length) {
    body.push([{ content: 'Keine abgegebenen oder genehmigten Zeiten in diesem Zeitraum.', colSpan: 8, styles: { halign: 'center' as const, textColor: MUTED } } as any]);
  }

  const weekendRows = new Set(days.map((d, i) => ([0, 6].includes(weekday(d.key)) ? i : -1)).filter(i => i >= 0));
  autoTable(doc, {
    startY: y + 2,
    margin: { left: M, right: M, top: HEADER_BOTTOM + 2, bottom: H - FOOTER_TOP + 4 + layout.reserve },
    head: [['Datum', 'Objekt / Adresse', 'Tätigkeiten', 'Beginn', 'Ende', 'Arbeit', 'Fahrt', 'Vergütet']],
    body,
    foot: days.length ? [[
      { content: 'Summe', colSpan: 5, styles: { halign: 'left' as const } },
      hhmm(totalWork),
      totalTravel ? hhmm(totalTravel) : '—',
      hhmm(totalPaid),
    ]] : undefined,
    showHead: 'everyPage',
    showFoot: 'lastPage',
    rowPageBreak: 'avoid',
    theme: 'grid',
    styles: {
      font, fontSize: layout.fontSize, cellPadding: { top: layout.padY, bottom: layout.padY, left: 1.5, right: 1.5 },
      textColor: INK, lineColor: LINE, lineWidth: 0.15, valign: 'middle', overflow: 'linebreak',
    },
    headStyles: { font, fillColor: HEAD_BG, textColor: PRIMARY, fontStyle: 'bold', fontSize: 8, halign: 'center', overflow: 'visible', cellPadding: { top: 1.6, bottom: 1.6, left: 1, right: 1 } },
    footStyles: { font, fillColor: HEAD_BG, textColor: INK, fontStyle: 'bold', fontSize: 9, halign: 'right' },
    alternateRowStyles: { fillColor: ZEBRA },
    columnStyles: {
      // Summe = CW (194 mm). Datum breit genug für „Mo 23.11.“ in einer Zeile.
      0: { cellWidth: 18.5, halign: 'left' },
      1: { cellWidth: layout.site },
      2: { cellWidth: layout.tasks, fontSize: 7.8, textColor: [55, 65, 85] },
      3: { cellWidth: 12.5, halign: 'center' },
      4: { cellWidth: 12.5, halign: 'center' },
      5: { cellWidth: 13, halign: 'right' },
      6: { cellWidth: 13, halign: 'right' },
      7: { cellWidth: 15.5, halign: 'right' },
    },
    didParseCell: data => {
      if (data.section === 'body' && weekendRows.has(data.row.index)) data.cell.styles.fillColor = WEEKEND;
    },
    didDrawPage: data => {
      if (data.pageNumber > 1) drawHeader();
    },
  });

  // ── Zusammenfassung + Bestätigung (letzte Seite) ───────────────────────────
  y = (doc as any).lastAutoTable.finalY + 4;
  const blockH = 44;
  const summaryAlone = y + blockH > FOOTER_TOP - 2;
  if (summaryAlone) {
    doc.addPage();
    drawHeader();
    y = HEADER_BOTTOM + 2;
  }

  const summary: [string, string][] = [
    ['Arbeitszeit gesamt', `${hhmm(totalWork)} Std.`],
    ['Fahrtabzug (Fernobjekte, max. 1 Std./Tag)', totalTravel ? `${hhmm(totalTravel)} Std.` : '—'],
    ['Vergütete Arbeitszeit', `${hhmm(totalPaid)} Std.`],
  ];
  if (target) summary.push([`Differenz zur Sollzeit (${hhmm(target)} Std.)`, `${totalPaid - target >= 0 ? '+' : ''}${hhmm(totalPaid - target)} Std.`]);
  autoTable(doc, {
    startY: y,
    margin: { left: M, right: W / 2 + 4 },
    head: [[{ content: 'Zusammenfassung', colSpan: 2 }]],
    body: summary,
    theme: 'plain',
    styles: { font, fontSize: 9, cellPadding: 0.9, textColor: INK },
    headStyles: { font, fontStyle: 'bold', textColor: PRIMARY, fontSize: 9.5 },
    columnStyles: { 0: { textColor: MUTED }, 1: { halign: 'right', fontStyle: 'bold' } },
    didParseCell: data => {
      if (data.section === 'body' && data.row.index === 2) data.cell.styles.fillColor = HEAD_BG;
    },
  });

  // Bestätigung rechts
  const bx = W / 2 + 4;
  const bw = W - M - bx;
  doc.setFont(font, 'bold').setFontSize(9.5).setTextColor(...PRIMARY);
  doc.text('Bestätigung', bx, y + 4);
  doc.setFont(font, 'normal').setFontSize(8.5).setTextColor(...INK);
  doc.text(doc.splitTextToSize('Die oben aufgeführten Arbeitszeiten sind vollständig und richtig erfasst.', bw), bx, y + 9.5);

  // Unterschriftszeile immer unterhalb der Zusammenfassung (die Unterschrift
  // steht darüber und darf die Summen nicht überdecken).
  const summaryEnd = (doc as any).lastAutoTable.finalY as number;
  const sigY = Math.max(y + 26, summaryEnd + 15);
  doc.setDrawColor(...INK).setLineWidth(0.2);
  const cols = [
    { x: M, w: 54, label: 'Ort, Datum' },
    { x: M + 62, w: 62, label: 'Unterschrift Mitarbeiter/in' },
    { x: M + 132, w: CW - 132, label: 'Unterschrift Arbeitgeber' },
  ];
  cols.forEach(c => {
    doc.line(c.x, sigY, c.x + c.w, sigY);
    doc.setFont(font, 'normal').setFontSize(8).setTextColor(...MUTED);
    doc.text(c.label, c.x, sigY + 4);
  });
  if (worker.signatureData) addSignature(doc, worker.signatureData, cols[1].x, sigY - 14, cols[1].w, 13.5);
  if (company.city) {
    doc.setFontSize(9).setTextColor(...INK);
    doc.text(t(company.city), cols[0].x, sigY - 2);
  }

  // ── Fußzeile + Seitenzahlen ────────────────────────────────────────────────
  const pages = doc.getNumberOfPages();
  const created = new Date().toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...LINE).setLineWidth(0.2).line(M, FOOTER_TOP, W - M, FOOTER_TOP);
    doc.setFont(font, 'normal').setFontSize(7.5).setTextColor(...MUTED);
    doc.text(t([company.name, `Arbeitszeitnachweis ${worker.name}`, monthLabel].filter(Boolean).join(' · ')), M, FOOTER_TOP + 4.5, { maxWidth: CW - 50 });
    doc.text(`Erstellt am ${created} · Seite ${p} von ${pages}`, W - M, FOOTER_TOP + 4.5, { align: 'right' });
  }

  doc.setProperties({ title: `Arbeitszeitnachweis ${monthLabel} – ${worker.name}`, subject: 'Arbeitszeitnachweis', author: company.name });
  const safe = worker.name.replace(/[^\p{L}\p{N}-]+/gu, '_').slice(0, 40);
  return {
    pdf: { blob: doc.output('blob'), filename: `Arbeitszeitnachweis_${year}-${pad2(month + 1)}_${safe}.pdf` },
    pages,
    summaryAlone,
  };
}

/** Kompatibel zur Berichtsseite: liefert eine Blob-URL mit Dateinamen. */
export async function generateArbeitszeitnachweis(params: LohnExportParams): Promise<string> {
  const pdf = await buildArbeitszeitnachweis(params);
  return `${URL.createObjectURL(pdf.blob)}#filename=${encodeURIComponent(pdf.filename)}`;
}

export function save(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
