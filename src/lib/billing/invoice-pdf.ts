/**
 * Rechnung als PDF (im Browser, jsPDF) aus der gespeicherten Momentaufnahme –
 * dieselbe Rechnung ergibt immer dasselbe Dokument. Pflichtangaben nach
 * § 14 Abs. 4 UStG: Namen/Anschriften, Steuernummer oder USt-IdNr., Datum,
 * fortlaufende Nummer, Leistung und Leistungszeitraum, Entgelt, Steuersatz
 * und Steuerbetrag.
 */
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

export interface InvoiceData {
  number: string;
  issued_at: string;
  seller: {
    name: string; street: string; postalCode: string; city: string;
    vatId: string | null; taxNumber: string | null; register: string | null; managingDirector: string | null;
    email: string | null; iban: string | null; bank: string | null;
  };
  buyer: { name: string; street: string; postalCode: string; city: string; vatId: string | null };
  lines: Array<{ description: string; period: { from: string; to: string }; netCents: number }>;
  net_cents: number;
  vat_rate: string | number;
  vat_cents: number;
  gross_cents: number;
  payment_status?: string | null;
  paid_at?: string | null;
}

const eur = (cents: number) => `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const d = (iso: string) => {
  const s = iso.slice(0, 10);
  return `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}`;
};

export function buildInvoicePdf(inv: InvoiceData): { blob: Blob; filename: string } {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const s = inv.seller;
  const M = 20;
  doc.setProperties({ title: `Rechnung ${inv.number}`, author: s.name, creator: 'Hausmeister Pro' });

  // Absenderzeile + Empfänger (Fensterposition DIN 5008)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(110);
  doc.text(`${s.name} · ${s.street} · ${s.postalCode} ${s.city}`, M, 47);
  doc.setTextColor(20); doc.setFontSize(10.5);
  doc.text([inv.buyer.name, inv.buyer.street, `${inv.buyer.postalCode} ${inv.buyer.city}`].filter(Boolean), M, 54);

  // Kopf rechts
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
  doc.text(s.name, 190, 22, { align: 'right' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(90);
  doc.text([s.street, `${s.postalCode} ${s.city}`, s.email ?? ''].filter(Boolean), 190, 28, { align: 'right' });

  doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(16);
  const test = inv.number.startsWith('TEST-');
  doc.text(test ? 'Testrechnung' : 'Rechnung', M, 92);
  if (test) {
    doc.setTextColor(200, 0, 0); doc.setFontSize(9);
    doc.text('Testzahlung (Mollie-Testmodus) – keine gültige Rechnung, keine Umsatzsteuer geschuldet.', M, 98);
    doc.setTextColor(20); doc.setFontSize(16);
  }
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  const meta: Array<[string, string]> = [
    ['Rechnungsnummer', inv.number],
    ['Rechnungsdatum', d(inv.issued_at)],
    ...(inv.buyer.vatId ? [['USt-IdNr. Kunde', inv.buyer.vatId] as [string, string]] : []),
  ];
  meta.forEach(([k, v], i) => {
    doc.setTextColor(110); doc.text(k, 120, 86 + i * 5.5);
    doc.setTextColor(20); doc.text(v, 190, 86 + i * 5.5, { align: 'right' });
  });

  autoTable(doc, {
    startY: 104,
    head: [['Leistung', 'Leistungszeitraum', 'Netto']],
    body: inv.lines.map(l => [l.description, `${d(l.period.from)} – ${d(l.period.to)}`, eur(l.netCents)]),
    margin: { left: M, right: M },
    styles: { font: 'helvetica', fontSize: 9.5, cellPadding: 2.5, lineColor: [220, 224, 230], lineWidth: 0.15 },
    headStyles: { fillColor: [15, 40, 80], textColor: 255, fontStyle: 'bold' },
    columnStyles: { 0: { cellWidth: 95 }, 2: { halign: 'right' } },
  });
  let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  const rate = Number(inv.vat_rate).toLocaleString('de-DE');
  const sums: Array<[string, string, boolean]> = [
    ['Summe netto', eur(inv.net_cents), false],
    [`zzgl. ${rate} % Umsatzsteuer`, eur(inv.vat_cents), false],
    ['Rechnungsbetrag', eur(inv.gross_cents), true],
  ];
  sums.forEach(([k, v, bold]) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(bold ? 11 : 10);
    doc.text(k, 130, y); doc.text(v, 190, y, { align: 'right' });
    y += 6;
  });

  y += 6;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(60);
  const paid = inv.payment_status === 'paid' && inv.paid_at
    ? `Der Betrag wurde am ${d(inv.paid_at)} über unseren Zahlungsdienstleister (Mollie) beglichen.`
    : 'Der Betrag wird über unseren Zahlungsdienstleister (Mollie) eingezogen.';
  doc.text(doc.splitTextToSize(paid, 170), M, y);

  // Fußzeile mit Pflichtangaben des Verkäufers
  const footer = [
    [s.name, s.street, `${s.postalCode} ${s.city}`].filter(Boolean).join(' · '),
    [s.managingDirector && `Geschäftsführung: ${s.managingDirector}`, s.register].filter(Boolean).join(' · '),
    [s.vatId && `USt-IdNr.: ${s.vatId}`, s.taxNumber && `Steuernummer: ${s.taxNumber}`].filter(Boolean).join(' · '),
    [s.bank, s.iban && `IBAN: ${s.iban}`].filter(Boolean).join(' · '),
  ].filter(Boolean);
  doc.setFontSize(7.5); doc.setTextColor(110);
  doc.line(M, 272, 190, 272);
  doc.text(footer, 105, 277, { align: 'center' });

  return { blob: doc.output('blob'), filename: `Rechnung_${inv.number}.pdf` };
}
