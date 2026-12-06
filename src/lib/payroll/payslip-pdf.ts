/**
 * Entgeltbescheinigung nach § 108 Abs. 3 Satz 1 GewO in Verbindung mit der
 * Entgeltbescheinigungsverordnung (EBV § 1) – im Browser erzeugt (jsPDF).
 */
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

import type { PayslipSnapshot } from './service';
import { KONFESSIONEN } from './params';
import { maskIban } from './validate';
import { payoutSplit } from './engine';
import { pdfText, embedPdfFont } from '../pdf-fonts';

export interface PayslipPdf { blob: Blob; filename: string }

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const CONTRACT: Record<string, string> = { MINIJOB: 'Minijob (geringfügig entlohnt)', MIDIJOB: 'Midijob', VOLLZEIT: 'Vollzeit', TEILZEIT: 'Teilzeit' };
const PRIMARY: [number, number, number] = [0, 51, 102];
const MUTED: [number, number, number] = [95, 105, 120];
const LINE: [number, number, number] = [205, 210, 218];
const M = 15;
const W = 210;
const CW = W - 2 * M;

const eur = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const num = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctTxt = (n: number) => `${n.toLocaleString('de-DE', { maximumFractionDigits: 2 })} %`;
const dmy = (iso?: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '—');
const hrs = (min: number) => `${(min / 60).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Std.`;

export interface PayslipPdfOptions {
  status: 'DRAFT' | 'FINAL' | 'SUPERSEDED' | 'PREVIEW';
  version?: number;
  logoData?: string | null;
  finalizedAt?: string | null;
}

export async function buildPayslipPdf(s: PayslipSnapshot, opts: PayslipPdfOptions): Promise<PayslipPdf> {
  const { calc: c, employee: e, company } = s;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const font = await embedPdfFont(doc);
  const t = (v: string | null | undefined) => pdfText(v, font);
  const monthLabel = `${MONTHS[c.month - 1]} ${c.year}`;
  const notFinal = opts.status !== 'FINAL';

  // ── Kopf ───────────────────────────────────────────────────────────────────
  let x0 = M;
  if (opts.logoData) {
    try {
      doc.addImage(opts.logoData, opts.logoData.startsWith('data:image/png') ? 'PNG' : 'JPEG', M, 10, 16, 16);
      x0 = M + 19;
    } catch { /* ohne Logo */ }
  }
  doc.setTextColor(...PRIMARY).setFont(font, 'bold').setFontSize(11);
  doc.text(t(company.name), x0, 15);
  doc.setFont(font, 'normal').setFontSize(8).setTextColor(...MUTED);
  const compAddr = [company.address, [company.postalCode, company.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  if (compAddr) doc.text(t(compAddr), x0, 20);
  const ids = [company.betriebsnummer && `Betriebsnr. ${company.betriebsnummer}`, company.taxNumber && `St.-Nr. ${company.taxNumber}`].filter(Boolean).join(' · ');
  if (ids) doc.text(ids, x0, 24);

  doc.setTextColor(...PRIMARY).setFont(font, 'bold').setFontSize(14);
  doc.text('Entgeltabrechnung', W - M, 15, { align: 'right' });
  doc.setFontSize(11).text(monthLabel, W - M, 21, { align: 'right' });
  doc.setFont(font, 'normal').setFontSize(7).setTextColor(...MUTED);
  doc.text('Bescheinigung nach § 108 Absatz 3 Satz 1 der Gewerbeordnung', W - M, 26, { align: 'right' });
  if ((opts.version ?? 1) > 1) doc.text(`Korrekturabrechnung · Version ${opts.version}`, W - M, 30, { align: 'right' });

  doc.setDrawColor(...PRIMARY).setLineWidth(0.6).line(M, 33, W - M, 33);

  // ── Anschrift Beschäftigte(r) (Fensterposition DIN 5008) ───────────────────
  doc.setFont(font, 'normal').setFontSize(6.5).setTextColor(...MUTED);
  doc.text(t([company.name, compAddr].filter(Boolean).join(' · ')).slice(0, 95), M, 44);
  doc.setFontSize(10).setTextColor(20, 20, 20);
  const addr = [e.name, e.street, [e.postalCode, e.city].filter(Boolean).join(' ')].filter(Boolean).map(v => t(v));
  doc.text(addr, M, 50);

  // ── Stammdaten (EBV § 1 Abs. 1) ────────────────────────────────────────────
  const konf = e.konfession ? (KONFESSIONEN.find(k => k.code === e.konfession)?.label ?? e.konfession) : '—';
  const pvKz = c.category === 'MINIJOB' ? '—'
    : e.pvElternschaft || e.pvKinder > 0 ? `Elternschaft, ${e.pvKinder} Kind(er) < 25` : 'kinderlos (Zuschlag, Kz. 0)';
  const beschaeftigung = [
    CONTRACT[e.contractType] ?? e.contractType,
    c.category === 'UEBERGANG' ? 'Übergangsbereich § 20 Abs. 2 SGB IV' : null,
  ].filter(Boolean).join(' · ');
  const left: [string, string][] = [
    ['Personalnummer', e.personalNr || '—'],
    ['Geburtsdatum', dmy(e.birthDate)],
    ['Versicherungsnummer', e.svNr || '—'],
    ['Steuer-ID', e.steuerId || '—'],
    ['Eintritt', dmy(e.contractStart)],
    ['Austritt', e.contractEnd && e.contractEnd <= c.employed.to ? dmy(e.contractEnd) : '—'],
    ['Tätigkeit', t(e.statusTaetigkeit) || '—'],
    ['Beschäftigung', beschaeftigung],
  ];
  const right: [string, string][] = [
    ['Abrechnungszeitraum', `${dmy(c.employed.from)} – ${dmy(c.employed.to)}`],
    ['Steuertage / SV-Tage', `${c.employed.steuerTage} / ${c.employed.svTage}`],
    ['Steuerklasse', c.category === 'MINIJOB' ? 'Pauschalsteuer 2 % (Arbeitgeber)' : String(['I', 'II', 'III', 'IV', 'V', 'VI'][c.steuer.klasse - 1])],
    ['Kinderfreibeträge', c.steuer.kinderfreibetraege.toLocaleString('de-DE')],
    ['Konfession', konf],
    ['Einzugsstelle', t(c.einzugsstelle)],
    ['Beitragsgruppe / PGR', `${c.beitragsgruppe} / ${c.personengruppe}`],
    ['PV-Kennzeichen', pvKz],
  ];
  const boxY = 66;
  autoTable(doc, {
    startY: boxY,
    margin: { left: M, right: M + CW / 2 + 2 },
    body: left,
    theme: 'plain',
    styles: { font, fontSize: 7.6, cellPadding: 0.8, textColor: [30, 30, 30] },
    columnStyles: { 0: { textColor: MUTED, cellWidth: 32 } },
  });
  const leftEnd = (doc as any).lastAutoTable.finalY as number;
  autoTable(doc, {
    startY: boxY,
    margin: { left: M + CW / 2 + 2, right: M },
    body: right,
    theme: 'plain',
    styles: { font, fontSize: 7.6, cellPadding: 0.8, textColor: [30, 30, 30] },
    columnStyles: { 0: { textColor: MUTED, cellWidth: 34 } },
  });
  let y = Math.max(leftEnd, (doc as any).lastAutoTable.finalY as number) + 3;
  doc.setFont(font, 'normal').setFontSize(7).setTextColor(...MUTED);
  doc.text(`Zeiterfassung ${dmy(s.workWindow.from)} – ${dmy(s.workWindow.to)} · gearbeitet ${hrs(c.hours.worked)} · vergütet ${hrs(c.hours.paid)}`, M, y);
  y += 4;

  // ── Bezüge (EBV § 1 Abs. 2 Nr. 1) ──────────────────────────────────────────
  const head = (t: string) => ({ content: t, styles: { fillColor: PRIMARY, textColor: 255, fontStyle: 'bold' as const } });
  autoTable(doc, {
    startY: y,
    margin: { left: M, right: M },
    head: [[head('Bezüge'), head('Menge'), head('Satz'), head('St'), head('SV'), head('lfd./einm.'), { ...head('Betrag'), styles: { ...head('Betrag').styles, halign: 'right' as const } }]],
    body: c.lines.map(l => [
      t(l.label),
      l.quantity != null ? `${num(l.quantity)} Std.` : '',
      l.rate != null ? eur(l.rate) : '',
      l.steuerpflichtig ? 'L' : 'F',
      l.svPflichtig ? 'L' : 'F',
      l.laufend ? 'laufend' : 'einmalig',
      { content: eur(l.amount), styles: { halign: 'right' as const } },
    ]),
    foot: [[{ content: 'Gesamtbrutto', colSpan: 6, styles: { fontStyle: 'bold' as const } }, { content: eur(c.gesamtbrutto), styles: { halign: 'right' as const, fontStyle: 'bold' as const } }]],
    styles: { font, fontSize: 8, cellPadding: 1.4, lineColor: LINE, lineWidth: 0.1 },
    footStyles: { fillColor: [238, 242, 247], textColor: [20, 20, 20] },
    columnStyles: { 0: { cellWidth: 62 }, 3: { halign: 'center', cellWidth: 9 }, 4: { halign: 'center', cellWidth: 9 } },
  });
  y = (doc as any).lastAutoTable.finalY + 3;

  // ── Bemessungsgrundlagen (EBV § 1 Abs. 2 Nr. 2) ───────────────────────────
  const bases: [string, string][] = [
    ['Steuerbrutto (laufend)', c.category === 'MINIJOB' ? `${eur(c.gesamtbrutto)} (pauschal versteuert)` : eur(c.steuerbrutto)],
    ['SV-Brutto KV/PV (laufend)', eur(c.svBrutto.kvPv)],
    ['SV-Brutto RV/AV (laufend)', eur(c.svBrutto.rvAv)],
  ];
  if (c.uebergang) bases.push(['Beitragspflichtige Einnahme AN (Übergangsbereich)', eur(c.uebergang.beArbeitnehmer)]);
  autoTable(doc, {
    startY: y, margin: { left: M, right: M }, body: bases, theme: 'plain',
    styles: { font, fontSize: 7.8, cellPadding: 0.9 }, columnStyles: { 0: { textColor: MUTED }, 1: { halign: 'right' } },
  });
  y = (doc as any).lastAutoTable.finalY + 3;

  // ── Gesetzliche Abzüge (EBV § 1 Abs. 2 Nr. 3) ──────────────────────────────
  const a = c.abzuege;
  const rows: [string, string, number][] = [];
  if (c.category !== 'MINIJOB') {
    rows.push(['Lohnsteuer', `Steuerklasse ${['I', 'II', 'III', 'IV', 'V', 'VI'][c.steuer.klasse - 1]}`, a.lohnsteuer]);
    rows.push(['Solidaritätszuschlag', '', a.soli]);
    if (c.steuer.kirchensteuerSatz > 0) rows.push(['Kirchensteuer', pctTxt(c.steuer.kirchensteuerSatz), a.kirchensteuer]);
    if (e.kvArt !== 'PKV') {
      rows.push(['Krankenversicherung', `${pctTxt(c.rates.kvGesamt / 2)} (inkl. ½ Zusatzbeitrag ${pctTxt(c.rates.kvZusatz)})`, a.kv]);
      rows.push(['Pflegeversicherung', pctTxt(c.rates.pvArbeitnehmer), a.pv]);
    }
    rows.push(['Rentenversicherung', pctTxt(c.rates.rv), a.rv]);
    rows.push(['Arbeitslosenversicherung', pctTxt(c.rates.av), a.av]);
  } else {
    rows.push(['Rentenversicherung (Eigenanteil)', e.minijobRvBefreit ? 'befreit' : '3,6 %', a.rv]);
  }
  autoTable(doc, {
    startY: y,
    margin: { left: M, right: M },
    head: [[head('Gesetzliche Abzüge'), head('Satz'), { ...head('Betrag'), styles: { ...head('Betrag').styles, halign: 'right' as const } }]],
    body: rows.map(([l, r, v]) => [l, r, { content: `– ${eur(v)}`, styles: { halign: 'right' as const } }]),
    foot: [[
      { content: 'Nettobezug', colSpan: 2, styles: { fontStyle: 'bold' as const } },
      { content: eur(c.netto), styles: { halign: 'right' as const, fontStyle: 'bold' as const } },
    ]],
    styles: { font, fontSize: 8, cellPadding: 1.4, lineColor: LINE, lineWidth: 0.1 },
    footStyles: { fillColor: [238, 242, 247], textColor: [20, 20, 20] },
    columnStyles: { 0: { cellWidth: 62 } },
  });
  y = (doc as any).lastAutoTable.finalY + 2;

  // ── Auszahlung (EBV § 1 Abs. 2 Nr. 5–7) ────────────────────────────────────
  const pay: [string, string][] = [];
  if (c.pkvZuschuss > 0) pay.push(['+ Arbeitgeberzuschuss private Kranken-/Pflegeversicherung (steuerfrei)', eur(c.pkvZuschuss)]);
  autoTable(doc, {
    startY: y, margin: { left: M, right: M }, body: pay, theme: 'plain',
    styles: { font, fontSize: 7.8, cellPadding: 0.9 }, columnStyles: { 1: { halign: 'right' } },
  });
  y = (pay.length ? (doc as any).lastAutoTable.finalY : y) + 1;
  doc.setFillColor(...PRIMARY).rect(M, y, CW, 10, 'F');
  doc.setTextColor(255).setFont(font, 'bold').setFontSize(10);
  doc.text('Auszahlungsbetrag', M + 3, y + 6.5);
  doc.text(eur(c.auszahlung), W - M - 3, y + 6.5, { align: 'right' });
  y += 14;
  doc.setFont(font, 'normal').setFontSize(7.6).setTextColor(40, 40, 40);
  const split = payoutSplit(c, e);
  const transferTxt = `Überweisung an ${t(e.accountHolder || e.name)} · IBAN ${e.iban ? maskIban(e.iban) : '— fehlt —'}`;
  if (split.bar > 0 && split.ueberweisung > 0) {
    doc.text(`${transferTxt}: ${eur(split.ueberweisung)}`, M, y);
    y += 4;
    doc.text(`Barauszahlung gegen Quittung: ${eur(split.bar)}`, M, y);
  } else {
    doc.text(split.bar > 0 ? 'Zahlungsart: Barauszahlung gegen Quittung' : transferTxt, M, y);
  }
  y += 5;

  // ── Arbeitszeitkonto ───────────────────────────────────────────────────────
  if (c.hours.usesZeitkonto) {
    doc.setFontSize(7.6).setTextColor(40, 40, 40);
    doc.text(
      `Arbeitszeitkonto: Vortrag ${hrs(c.hours.zeitkontoBefore)} + gearbeitet ${hrs(c.hours.worked)} – vergütet ${hrs(c.hours.paid)}${c.hours.planned ? ' (festgelegt)' : ''} = neuer Stand ${hrs(c.hours.zeitkontoAfter)}`,
      M, y,
    );
    y += 5;
  }

  // ── Arbeitgeberanteile (nachrichtlich) ─────────────────────────────────────
  const g = c.arbeitgeber;
  const agRows: [string, string][] = c.category === 'MINIJOB'
    ? [
        ['Pauschalbeitrag KV 13 % / RV 15 %', `${eur(g.kv)} / ${eur(g.rv)}`],
        ['Pauschsteuer 2 %', eur(g.pauschsteuer)],
        ['Umlagen U1 / U2 / Insolvenzgeld', `${eur(g.u1)} / ${eur(g.u2)} / ${eur(g.insolvenzgeld)}`],
      ]
    : [
        ['KV / PV', `${eur(g.kv)} / ${eur(g.pv)}`],
        ['RV / AV', `${eur(g.rv)} / ${eur(g.av)}`],
        ['Umlagen U1 / U2 / Insolvenzgeld', `${eur(g.u1)} / ${eur(g.u2)} / ${eur(g.insolvenzgeld)}`],
      ];
  agRows.push(['Arbeitgeberabgaben gesamt', eur(g.total)]);
  autoTable(doc, {
    startY: y, margin: { left: M, right: M + CW / 2 },
    head: [[{ content: 'Arbeitgeberanteile (nachrichtlich)', colSpan: 2, styles: { fillColor: [238, 242, 247], textColor: PRIMARY, fontStyle: 'bold' } }]],
    body: agRows, theme: 'plain',
    styles: { font, fontSize: 7.2, cellPadding: 0.8, textColor: MUTED }, columnStyles: { 1: { halign: 'right' } },
  });

  // ── Hinweise / Fußzeile ────────────────────────────────────────────────────
  const notes = c.warnings.filter(w => w.level !== 'info').map(w => `• ${w.text}`);
  if (notFinal && notes.length) {
    doc.setFontSize(6.8).setTextColor(170, 90, 0);
    doc.text(doc.splitTextToSize(notes.join('\n'), CW), M, 262);
  }
  doc.setDrawColor(...LINE).setLineWidth(0.2).line(M, 280, W - M, 280);
  doc.setFontSize(6.6).setTextColor(...MUTED);
  doc.text(
    (c.pap?.transition
      ? `Lohnsteuer übergangsweise nach Programmablaufplan ${c.pap.transition.papYear} (${c.pap.transition.reference}); Korrektur nach § 41c EStG folgt. SV-Rechengrößen ${c.year}. `
      : `Berechnung nach amtlichem Lohnsteuer-Programmablaufplan ${c.year}${c.pap?.stand ? ` (Stand ${c.pap.stand})` : ''} und den SV-Rechengrößen ${c.year}. `) +
    `L = steuer-/beitragspflichtig, F = frei.`,
    M, 284,
  );
  doc.text(
    opts.status === 'FINAL'
      ? `Abgeschlossen am ${opts.finalizedAt ? new Date(opts.finalizedAt).toLocaleDateString('de-DE') : '—'} · ${t(company.name)}`
      : 'Nicht abgeschlossen – Vorschau',
    M, 288,
  );

  if (notFinal) {
    doc.setTextColor(225, 70, 70);
    doc.setFont(font, 'bold').setFontSize(60);
    const gs = (doc as any).GState ? new (doc as any).GState({ opacity: 0.12 }) : null;
    if (gs) (doc as any).setGState(gs);
    doc.text(opts.status === 'SUPERSEDED' ? 'ERSETZT' : 'ENTWURF', W / 2, 170, { align: 'center', angle: 35 });
    if (gs) (doc as any).setGState(new (doc as any).GState({ opacity: 1 }));
  }

  doc.setProperties({ title: `Entgeltabrechnung ${monthLabel} – ${e.name}`, author: company.name, subject: 'Entgeltbescheinigung' });
  const safe = e.name.replace(/[^\wäöüÄÖÜß-]+/g, '_').slice(0, 40);
  return {
    blob: doc.output('blob'),
    filename: `Entgeltabrechnung_${c.year}-${String(c.month).padStart(2, '0')}_${safe}${notFinal ? '_ENTWURF' : ''}.pdf`,
  };
}
