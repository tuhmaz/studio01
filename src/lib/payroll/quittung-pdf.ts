/**
 * Quittung über eine Barauszahlung von Arbeitsentgelt – im Browser erzeugt
 * (jsPDF), zum Ausdrucken und Unterschreiben. Nachweis der Zahlung für die
 * Lohnunterlagen.
 *
 * Bei Monaten ohne Arbeit zeigt sie, wie viele Stunden aus dem
 * Arbeitszeitkonto ausgezahlt werden und was danach übrig bleibt.
 */
import jsPDF from 'jspdf';

import type { PayslipSnapshot } from './service';
import { pdfText, embedPdfFont } from '../pdf-fonts';
import { payoutSplit } from './engine';

export interface QuittungPdf { blob: Blob; filename: string }

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const PRIMARY: [number, number, number] = [0, 51, 102];
const MUTED: [number, number, number] = [95, 105, 120];
const LINE: [number, number, number] = [150, 158, 170];
const M = 20;
const W = 210;

const eur = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const hrs = (min: number) => {
  const h = Math.floor(Math.abs(min) / 60);
  const m = Math.abs(min) % 60;
  return `${min < 0 ? '−' : ''}${h}:${String(m).padStart(2, '0')} Std.`;
};

// ── Betrag in Worten (deutsch) ──────────────────────────────────────────────
const ONES = ['', 'ein', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn',
  'elf', 'zwölf', 'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn'];
const TENS = ['', '', 'zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig'];

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  let out = h ? `${ONES[h]}hundert` : '';
  if (r < 20) out += ONES[r];
  else {
    const t = Math.floor(r / 10);
    const o = r % 10;
    out += (o ? `${ONES[o]}und` : '') + TENS[t];
  }
  return out;
}

/** 1234 → „eintausendzweihundertvierunddreißig“ (bis 999.999). */
export function zahlInWorten(n: number): string {
  n = Math.floor(Math.abs(n));
  if (n === 0) return 'null';
  if (n >= 1_000_000) return String(n);
  const th = Math.floor(n / 1000);
  const rest = n % 1000;
  let out = th ? `${th === 1 ? 'ein' : below1000(th)}tausend` : '';
  out += below1000(rest);
  return out.endsWith('ein') ? `${out}s` : out; // „eins“ am Ende
}

/** 289,20 → „zweihundertneunundachtzig Euro 20/100“ */
export function betragInWorten(amount: number): string {
  const cents = Math.round(Math.abs(amount) * 100);
  const euros = Math.floor(cents / 100);
  return `${zahlInWorten(euros)} Euro ${String(cents % 100).padStart(2, '0')}/100`;
}

export interface QuittungOptions {
  status: 'DRAFT' | 'FINAL' | 'SUPERSEDED' | 'PREVIEW';
  logoData?: string | null;
}

export async function buildQuittungPdf(s: PayslipSnapshot, opts: QuittungOptions): Promise<QuittungPdf> {
  const { calc: c, employee: e, company } = s;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const font = await embedPdfFont(doc);
  const t = (v: string | null | undefined) => pdfText(v, font);
  const monthLabel = `${MONTHS[c.month - 1]} ${c.year}`;
  const split = payoutSplit(c, e);
  const amount = split.bar;
  const mixed = split.bar > 0 && split.ueberweisung > 0;

  // ── Kopf ───────────────────────────────────────────────────────────────────
  let x0 = M;
  if (opts.logoData) {
    try {
      doc.addImage(opts.logoData, opts.logoData.startsWith('data:image/png') ? 'PNG' : 'JPEG', M, 14, 16, 16);
      x0 = M + 19;
    } catch { /* ohne Logo */ }
  }
  doc.setTextColor(...PRIMARY).setFont(font, 'bold').setFontSize(11).text(t(company.name), x0, 19);
  const compAddr = [company.address, [company.postalCode, company.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  if (compAddr) doc.setFont(font, 'normal').setFontSize(8).setTextColor(...MUTED).text(t(compAddr), x0, 24);

  doc.setTextColor(0, 0, 0).setFont(font, 'bold').setFontSize(20).text('Quittung', M, 48);
  doc.setFont(font, 'normal').setFontSize(10).setTextColor(...MUTED)
    .text(t(`Barauszahlung Arbeitsentgelt · ${monthLabel}`), M, 55);

  if (opts.status !== 'FINAL') {
    doc.setFillColor(254, 243, 199).roundedRect(M, 60, W - 2 * M, 9, 1.5, 1.5, 'F');
    doc.setTextColor(146, 64, 14).setFontSize(8.5)
      .text(t('Entwurf – die Abrechnung ist noch nicht abgeschlossen; der Betrag kann sich ändern.'), M + 3, 65.8);
  }

  // ── Betrag ─────────────────────────────────────────────────────────────────
  let y = 80;
  doc.setDrawColor(...PRIMARY).setLineWidth(0.6).roundedRect(M, y, W - 2 * M, 26, 2, 2, 'S');
  doc.setTextColor(...MUTED).setFontSize(8.5).text(mixed ? 'BAR AUSGEZAHLTER BETRAG (NETTO)' : 'AUSGEZAHLTER BETRAG (NETTO)', M + 5, y + 7);
  doc.setTextColor(0, 0, 0).setFont(font, 'bold').setFontSize(22).text(eur(amount), M + 5, y + 18);
  doc.setFont(font, 'normal').setFontSize(9).setTextColor(...MUTED)
    .text(t(`in Worten: ${betragInWorten(amount)}`), W - M - 5, y + 18, { align: 'right' });

  // ── Angaben ────────────────────────────────────────────────────────────────
  y += 38;
  const row = (label: string, value: string) => {
    doc.setFont(font, 'normal').setFontSize(10).setTextColor(...MUTED).text(t(label), M, y);
    doc.setTextColor(0, 0, 0).text(t(value), M + 62, y);
    y += 7;
  };
  row('Empfänger', e.name + (e.personalNr ? ` (Personal-Nr. ${e.personalNr})` : ''));
  const addr = [e.street, [e.postalCode, e.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  if (addr) row('Anschrift', addr);
  row('Abrechnungsmonat', monthLabel);
  row('Bruttoentgelt', eur(c.gesamtbrutto));
  if (mixed) {
    row('Auszahlung gesamt (netto)', eur(c.auszahlung));
    row('davon per Überweisung', eur(split.ueberweisung));
    row('davon bar (diese Quittung)', eur(split.bar));
  }
  const h = c.hours;
  if (h) {
    row('Bezahlte Stunden', hrs(h.paid) + (split.barMinutes != null && mixed ? ` (davon bar ${hrs(split.barMinutes)})` : ''));
    if (h.usesZeitkonto) {
      const fromAccount = Math.max(0, h.paid - h.worked);
      row('davon gearbeitet', hrs(Math.min(h.worked, h.paid)));
      if (fromAccount > 0) row('davon aus Arbeitszeitkonto', hrs(fromAccount));
      row('Arbeitszeitkonto danach', hrs(h.zeitkontoAfter));
    }
  }

  // ── Bestätigung + Unterschriften ───────────────────────────────────────────
  y += 8;
  doc.setFont(font, 'normal').setFontSize(10.5).setTextColor(0, 0, 0);
  const text = doc.splitTextToSize(
    t(`Ich bestätige, den oben genannten Betrag von ${eur(amount)} als Arbeitsentgelt für ${monthLabel} in bar erhalten zu haben.`),
    W - 2 * M,
  );
  doc.text(text, M, y);
  y += text.length * 5.5 + 24;

  const colW = (W - 2 * M - 12) / 2;
  const sign = (x: number, label: string, sub: string) => {
    doc.setDrawColor(...LINE).setLineWidth(0.3).line(x, y, x + colW, y);
    doc.setFontSize(8.5).setTextColor(...MUTED).text(t(label), x, y + 4.5);
    doc.text(t(sub), x, y + 9);
  };
  sign(M, 'Ort, Datum', '');
  y += 26;
  sign(M, 'Unterschrift Empfänger', e.name);
  sign(M + colW + 12, 'Ausgezahlt durch (Arbeitgeber)', company.name);

  doc.setFontSize(7.5).setTextColor(...MUTED)
    .text(t('Diese Quittung gehört zu den Lohnunterlagen und ist aufzubewahren.'), M, 285);

  const safe = e.name.replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '');
  return {
    blob: doc.output('blob'),
    filename: `Quittung_${safe}_${c.year}-${String(c.month).padStart(2, '0')}.pdf`,
  };
}
