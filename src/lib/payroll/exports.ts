/** Exporte der abgeschlossenen Entgeltabrechnungen: Lohnjournal (CSV) und SEPA-Überweisung (pain.001). */
import type { PayslipRow } from './service';
import { payoutSplit } from './engine';
import { normalizeIban } from './validate';

const de = (n: number) => n.toFixed(2).replace('.', ',');
const hours = (min: number) => (min / 60).toFixed(2).replace('.', ',');

function csvCell(v: unknown) {
  let s = v == null ? '' : String(v);
  // Text, den Excel als Formel ausführen würde (=, +, -, @ am Anfang), entschärfen – Zahlen bleiben Zahlen.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CONTRACT: Record<string, string> = { MINIJOB: 'Minijob', MIDIJOB: 'Midijob', VOLLZEIT: 'Vollzeit', TEILZEIT: 'Teilzeit' };

/** Lohnjournal für die Steuerberatung – eine Zeile je abgeschlossener Abrechnung. */
export function lohnjournalCsv(rows: PayslipRow[]): string {
  const head = [
    'Personalnr', 'Name', 'Monat', 'Version', 'Beschäftigung', 'Personengruppe', 'Beitragsgruppe', 'Einzugsstelle',
    'Steuerklasse', 'Kinderfreibeträge', 'Konfession', 'Eintritt', 'Austritt', 'Steuertage', 'SV-Tage',
    'Std. gearbeitet', 'Std. bezahlt', 'Zeitkonto vorher (Std.)', 'Zeitkonto nachher (Std.)',
    'Gesamtbrutto', 'Steuerbrutto', 'SV-Brutto KV/PV', 'SV-Brutto RV/AV', 'Übergangsbereich BE AN',
    'Lohnsteuer', 'Solidaritätszuschlag', 'Kirchensteuer', 'KV AN', 'RV AN', 'AV AN', 'PV AN',
    'Netto', 'PKV-Zuschuss', 'Auszahlung', 'Zahlungsart',
    'KV AG', 'RV AG', 'AV AG', 'PV AG', 'Pauschsteuer 2 %', 'U1', 'U2', 'Insolvenzgeldumlage', 'AG-Abgaben gesamt',
  ];
  const lines = rows.map(r => {
    const c = r.data.calc;
    const e = r.data.employee;
    return [
      e.personalNr ?? '', e.name, `${String(r.month).padStart(2, '0')}/${r.year}`, r.version,
      CONTRACT[e.contractType] ?? e.contractType, c.personengruppe, c.beitragsgruppe, c.einzugsstelle,
      c.category === 'MINIJOB' ? 'pauschal' : c.steuer.klasse, String(c.steuer.kinderfreibetraege).replace('.', ','),
      c.steuer.konfession ?? '', e.contractStart ?? '', e.contractEnd ?? '', c.employed.steuerTage, c.employed.svTage,
      hours(c.hours.worked), hours(c.hours.paid), hours(c.hours.zeitkontoBefore), hours(c.hours.zeitkontoAfter),
      de(c.gesamtbrutto), de(c.steuerbrutto), de(c.svBrutto.kvPv), de(c.svBrutto.rvAv),
      c.uebergang ? de(c.uebergang.beArbeitnehmer) : '',
      de(c.abzuege.lohnsteuer), de(c.abzuege.soli), de(c.abzuege.kirchensteuer),
      de(c.abzuege.kv), de(c.abzuege.rv), de(c.abzuege.av), de(c.abzuege.pv),
      de(c.netto), de(c.pkvZuschuss), de(c.auszahlung), zahlungsart(payoutSplit(c, e)),
      de(c.arbeitgeber.kv), de(c.arbeitgeber.rv), de(c.arbeitgeber.av), de(c.arbeitgeber.pv),
      de(c.arbeitgeber.pauschsteuer), de(c.arbeitgeber.u1), de(c.arbeitgeber.u2), de(c.arbeitgeber.insolvenzgeld),
      de(c.arbeitgeber.total),
    ].map(csvCell).join(';');
  });
  return '﻿' + [head.map(csvCell).join(';'), ...lines].join('\r\n') + '\r\n';
}

function zahlungsart(z: { ueberweisung: number; bar: number }) {
  if (z.bar > 0 && z.ueberweisung > 0) return `Überweisung ${de(z.ueberweisung)} / bar ${de(z.bar)}`;
  return z.bar > 0 ? 'bar' : 'Überweisung';
}

/** SEPA erlaubt nur einen eingeschränkten Zeichensatz – Umlaute umschreiben. */
export function sepaText(value: string, max: number) {
  const map: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' };
  return value
    .replace(/[äöüÄÖÜß]/g, ch => map[ch])
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9/?:().,'+\- ]/g, ' ')
    .replace(/\s+/g, ' ').trim()
    .slice(0, max);
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface SepaDebtor { name: string; iban: string; bic?: string | null }

/** SEPA-Sammelüberweisung (pain.001.001.09, Kategorie SALA = Lohn/Gehalt). */
export function sepaSalaryXml(rows: PayslipRow[], debtor: SepaDebtor, executionDate: string, now = new Date()) {
  // Nur der Überweisungsanteil (bei Aufteilung bar/Überweisung)
  const amount = (r: PayslipRow) => payoutSplit(r.data.calc, r.data.employee).ueberweisung;
  const tx = rows.filter(r => amount(r) > 0);
  const total = tx.reduce((s, r) => s + Math.round(amount(r) * 100), 0) / 100;
  const msgId = sepaText(`LOHN-${now.toISOString().replace(/\D/g, '').slice(0, 14)}`, 35);
  const first = tx[0];
  const remittance = first ? `Lohn/Gehalt ${String(first.month).padStart(2, '0')}/${first.year}` : 'Lohn/Gehalt';
  const debtorAgent = debtor.bic
    ? `<DbtrAgt><FinInstnId><BICFI>${xml(debtor.bic)}</BICFI></FinInstnId></DbtrAgt>`
    : '<DbtrAgt><FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId></DbtrAgt>';
  const txXml = tx.map((r, i) => {
    const e = r.data.employee;
    const holder = sepaText(e.accountHolder || e.name, 70);
    const e2e = sepaText(`LOHN-${r.year}${String(r.month).padStart(2, '0')}-${e.personalNr || i + 1}`, 35);
    return `
      <CdtTrfTxInf>
        <PmtId><EndToEndId>${xml(e2e)}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">${amount(r).toFixed(2)}</InstdAmt></Amt>${e.bic ? `
        <CdtrAgt><FinInstnId><BICFI>${xml(e.bic)}</BICFI></FinInstnId></CdtrAgt>` : ''}
        <Cdtr><Nm>${xml(holder)}</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>${xml(normalizeIban(e.iban))}</IBAN></Id></CdtrAcct>
        <Purp><Cd>SALA</Cd></Purp>
        <RmtInf><Ustrd>${xml(sepaText(remittance, 140))}</Ustrd></RmtInf>
      </CdtTrfTxInf>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${xml(msgId)}</MsgId>
      <CreDtTm>${now.toISOString().slice(0, 19)}</CreDtTm>
      <NbOfTxs>${tx.length}</NbOfTxs>
      <CtrlSum>${total.toFixed(2)}</CtrlSum>
      <InitgPty><Nm>${xml(sepaText(debtor.name, 70))}</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>${xml(msgId)}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <BtchBookg>true</BtchBookg>
      <NbOfTxs>${tx.length}</NbOfTxs>
      <CtrlSum>${total.toFixed(2)}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl><CtgyPurp><Cd>SALA</Cd></CtgyPurp></PmtTpInf>
      <ReqdExctnDt><Dt>${executionDate}</Dt></ReqdExctnDt>
      <Dbtr><Nm>${xml(sepaText(debtor.name, 70))}</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>${xml(normalizeIban(debtor.iban))}</IBAN></Id></DbtrAcct>
      ${debtorAgent}
      <ChrgBr>SLEV</ChrgBr>${txXml}
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>
`;
}
