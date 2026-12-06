/**
 * Entgeltabrechnung (Brutto → Netto → Auszahlung) für einen Kalendermonat.
 *
 * - Lohnsteuer, Solidaritätszuschlag und Kirchensteuer-Bemessung über den
 *   amtlichen BMF-Programmablaufplan (XML-Pseudocode, ./pap).
 * - Sozialversicherung nach SGB IV/V/VI/XI inkl. Übergangsbereich (§ 20 Abs. 2a
 *   SGB IV), Minijob (§ 8 SGB IV) und anteiligen Monaten (SV-Tage).
 * - Arbeitgeberkosten inkl. Umlagen U1/U2 und Insolvenzgeldumlage.
 *
 * Reine Funktion ohne Datenbank, damit sie vollständig testbar ist.
 */
import { bundledPap, runKnown, type ResolvedPap } from './pap/programs';

import {
  KIRCHENSTEUER_SATZ,
  KIRCHENSTEUER_SATZ_STANDARD,
  PayrollYearUnsupportedError,
  payrollParams,
  type PayrollYearParams,
} from './params';

export type ContractType = 'MINIJOB' | 'MIDIJOB' | 'VOLLZEIT' | 'TEILZEIT';
export type PayType = 'HOURLY' | 'MONTHLY';
export type KvArt = 'GKV' | 'PKV';
export type PaymentMethod = 'UEBERWEISUNG' | 'BAR';

export interface EmployeeMaster {
  id: string;
  name: string;
  personalNr?: string | null;
  birthDate?: string | null;          // YYYY-MM-DD
  street?: string | null;
  postalCode?: string | null;
  city?: string | null;
  contractType: ContractType;
  payType: PayType;
  hourlyRate: number;
  monthlySalary?: number | null;
  weeklyHours?: number | null;
  monthlyTargetHours?: number | null;
  contractStart?: string | null;
  contractEnd?: string | null;
  statusTaetigkeit?: string | null;
  taxClass: number;
  kinderfreibetraege: number;         // 0, 0.5, 1, 1.5 …
  konfession?: string | null;         // '' / null = keine
  bundesland: string;                 // Bundesland der Betriebsstätte
  steuerId?: string | null;
  svNr?: string | null;
  krankenkasse?: string | null;
  kvArt: KvArt;
  kvZusatzRate: number;
  pkvBeitrag?: number | null;         // Monatsbeitrag Basis-KV + PV (PKV)
  pvKinder: number;                   // Kinder unter 25 Jahren
  pvElternschaft: boolean;            // Elterneigenschaft nachgewiesen
  minijobRvBefreit: boolean;
  paymentMethod: PaymentMethod;
  iban?: string | null;
  bic?: string | null;
  accountHolder?: string | null;
  /** Arbeitszeitkonto auch ohne Minijob (nur Stundenlohn). Minijob + Stundenlohn führen es immer. */
  zeitkontoEnabled?: boolean;
}

export interface CompanyPayrollSettings {
  u1Rate: number;          // % – Umlage U1 der Krankenkasse (reguläre Beschäftigte)
  u2Rate: number;          // % – Umlage U2
  overtimeSurchargePct: number;
}

export interface PayslipInput {
  year: number;
  month: number;           // 1–12
  employee: EmployeeMaster;
  company: CompanyPayrollSettings;
  /** vergütungsrelevante Arbeitszeit aus der Zeiterfassung (Minuten) */
  workedMinutes: number;
  /** Arbeitszeitkonto vor dieser Abrechnung (Minuten, nur Minijob/Stundenlohn) */
  zeitkontoBefore: number;
  /** Für diesen Monat festgelegte Auszahlung (Minuten); Rest bleibt auf dem Konto. */
  plannedPaidMinutes?: number | null;
  /** Davon bar auszuzahlen (Minuten) – Rest per Überweisung. Nur zusammen mit plannedPaidMinutes. */
  plannedCashMinutes?: number | null;
}

export interface PayLine {
  code: string;
  label: string;
  quantity?: number;       // Stunden
  rate?: number;
  amount: number;
  steuerpflichtig: boolean;
  svPflichtig: boolean;
  laufend: boolean;
}

export interface Deductions {
  lohnsteuer: number;
  soli: number;
  kirchensteuer: number;
  kv: number;
  rv: number;
  av: number;
  pv: number;
}

export interface EmployerCosts {
  kv: number;
  rv: number;
  av: number;
  pv: number;
  pauschsteuer: number;
  u1: number;
  u2: number;
  insolvenzgeld: number;
  total: number;           // Summe Arbeitgeberabgaben
  gesamtkosten: number;    // Brutto + Abgaben + PKV-Zuschuss
}

export type WarningLevel = 'error' | 'warn' | 'info';
export interface PayrollWarning { level: WarningLevel; code: string; text: string }

export interface PayslipCalc {
  year: number;
  month: number;
  employed: { from: string; to: string; steuerTage: number; svTage: number; fullMonth: boolean };
  category: 'MINIJOB' | 'UEBERGANG' | 'REGULAR';
  personengruppe: string;
  beitragsgruppe: string;
  einzugsstelle: string;
  hours: {
    worked: number;           // Minuten
    paid: number;             // Minuten
    overtime: number;         // Minuten
    zeitkontoBefore: number;
    zeitkontoAfter: number;
    usesZeitkonto: boolean;
    /** Auszahlung von Hand festgelegt (sonst automatisch) */
    planned?: boolean;
    /** Höchstens auszahlbar (Minijob-Grenze), Minuten */
    limit?: number | null;
    /** Mindestens auszuzahlen (vereinbarte Stunden, § 2 Abs. 2 MiLoG), Minuten */
    minimum?: number;
  };
  lines: PayLine[];
  gesamtbrutto: number;
  steuerbrutto: number;
  svBrutto: { kvPv: number; rvAv: number };
  /** beitragspflichtige Einnahme im Übergangsbereich (gesamt / Arbeitnehmer) */
  uebergang?: { beGesamt: number; beArbeitnehmer: number };
  abzuege: Deductions;
  summeSteuer: number;
  summeSv: number;
  netto: number;
  /** steuer- und beitragsfreier Arbeitgeberzuschuss zur privaten KV/PV */
  pkvZuschuss: number;
  auszahlung: number;
  /** Aufteilung der Auszahlung (netto) auf Überweisung und bar; Stunden nur bei Aufteilung */
  zahlung: { ueberweisung: number; bar: number; barMinutes?: number; ueberweisungMinutes?: number };
  arbeitgeber: EmployerCosts;
  steuer: { klasse: number; kinderfreibetraege: number; konfession: string | null; kirchensteuerSatz: number };
  rates: { kvGesamt: number; kvZusatz: number; pvArbeitnehmer: number; rv: number; av: number };
  /** Verwendeter Lohnsteuer-PAP (Nachweis, welche amtliche Fassung gerechnet hat). */
  pap?: { name: string; stand: string | null; source: string; sha256: string; transition?: { papYear: number; reference: string } };
  warnings: PayrollWarning[];
}

export interface CalcOptions {
  /** Lohnsteuer-PAP des Jahres; ohne Angabe der mitgelieferte. */
  pap?: ResolvedPap | null;
  /** Vorläufige Rechenwerte des Jahres vom Plattformbetreiber bestätigt. */
  provisionalConfirmed?: boolean;
  /** Übergangsregelung: Lohnsteuer nach dem PAP eines Vorjahres. */
  papTransition?: { papYear: number; reference: string } | null;
}

// ─── Hilfen ───────────────────────────────────────────────────────────────────

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const pct = (base: number, rate: number) => round2(base * rate / 100);

function pad(n: number) { return String(n).padStart(2, '0'); }
/** Minuten als „h:mm“ */
function fmtMin(m: number) {
  const v = Math.round(m);
  return `${v < 0 ? '−' : ''}${Math.floor(Math.abs(v) / 60)}:${pad(Math.abs(v) % 60)}`;
}
function isoDate(y: number, m: number, d: number) { return `${y}-${pad(m)}-${pad(d)}`; }
export function daysInMonth(year: number, month: number) { return new Date(Date.UTC(year, month, 0)).getUTCDate(); }

function dayDiff(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** Beschäftigungszeitraum innerhalb des Monats, oder null wenn nicht beschäftigt. */
export function employmentInMonth(year: number, month: number, start?: string | null, end?: string | null) {
  const monthStart = isoDate(year, month, 1);
  const monthEnd = isoDate(year, month, daysInMonth(year, month));
  const from = start && start > monthStart ? start : monthStart;
  const to = end && end < monthEnd ? end : monthEnd;
  if (from > to) return null;
  const steuerTage = dayDiff(from, to);
  const fullMonth = from === monthStart && to === monthEnd;
  // SV: voller Monat = 30 Tage, Teilmonat = Kalendertage
  const svTage = fullMonth ? 30 : Math.min(30, steuerTage);
  return { from, to, steuerTage, svTage, fullMonth };
}

function ageAtEndOfMonth(birthDate: string | null | undefined, year: number, month: number) {
  if (!birthDate) return null;
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const end = { y: year, m: month, d: daysInMonth(year, month) };
  let age = end.y - by;
  if (end.m < bm || (end.m === bm && end.d < bd)) age -= 1;
  return age;
}

const toCents = (v: number) => Math.max(0, Math.round(v * 100));
const fromCents = (v: number) => v / 100;

// ─── Hauptfunktion ────────────────────────────────────────────────────────────

export function calculatePayslip(input: PayslipInput, opts: CalcOptions = {}): PayslipCalc | null {
  const { year, month, employee: e, company } = input;
  const P = payrollParams(year);
  const pap = opts.pap === undefined ? bundledPap(year) : opts.pap;
  if (!pap) throw new PayrollYearUnsupportedError(year, `Für ${year} liegt der amtliche Lohnsteuer-Programmablaufplan des BMF noch nicht vor.`);
  const employed = employmentInMonth(year, month, e.contractStart, e.contractEnd);
  if (!employed) return null;

  const warnings: PayrollWarning[] = [];
  const warn = (level: WarningLevel, code: string, text: string) => warnings.push({ level, code, text });

  const isMinijob = e.contractType === 'MINIJOB';
  const exitInMonth = !!e.contractEnd && e.contractEnd <= employed.to;

  // ── 1. Bezüge ──────────────────────────────────────────────────────────────
  const lines: PayLine[] = [];
  const worked = Math.max(0, Math.round(input.workedMinutes));
  let paid = worked;
  let overtime = 0;
  let zeitkontoAfter = input.zeitkontoBefore;
  const usesZeitkonto = e.payType === 'HOURLY' && (isMinijob || !!e.zeitkontoEnabled);
  let planned = false;
  let limitMinutes: number | null = null;
  let minimumMinutes = 0;

  if (e.payType === 'MONTHLY') {
    const salary = Number(e.monthlySalary ?? 0);
    if (!(salary > 0)) warn('error', 'salary_missing', 'Monatsgehalt fehlt.');
    const amount = employed.fullMonth ? round2(salary) : round2(salary * employed.steuerTage / daysInMonth(year, month));
    lines.push({
      code: 'GEHALT',
      label: employed.fullMonth ? 'Gehalt' : `Gehalt anteilig (${employed.steuerTage}/${daysInMonth(year, month)} Tage)`,
      amount, steuerpflichtig: true, svPflichtig: true, laufend: true,
    });
    zeitkontoAfter = 0;
  } else {
    const rate = Number(e.hourlyRate) || 0;
    if (!(rate > 0)) warn('error', 'rate_missing', 'Stundenlohn fehlt.');
    if (usesZeitkonto) {
      const available = worked + Math.max(0, input.zeitkontoBefore);
      const target = Math.max(0, Number(e.monthlyTargetHours ?? 0)) * 60;
      // Minijob: nie über die Geringfügigkeitsgrenze. Midijob: automatisch nur bis zur
      // Obergrenze des Übergangsbereichs (inkl. Überstundenzuschlag). Sonst ohne Obergrenze.
      const isMidijob = e.contractType === 'MIDIJOB';
      limitMinutes = isMinijob ? (rate > 0 ? Math.floor((P.minijobGrenze / rate) * 60) : 0)
        : isMidijob ? maxMinutesForGross(P.uebergangsbereichBis, rate, target, company.overtimeSurchargePct)
        : null;
      // Vereinbarte Stunden sind im Monat zu vergüten (§ 2 Abs. 2 MiLoG); nur Mehrstunden dürfen aufs Konto.
      minimumMinutes = target > 0 ? Math.min(worked, target) : 0;
      const automatic = isMinijob
        ? Math.min(available, limitMinutes ?? available)
        : Math.min(target > 0 ? Math.min(available, Math.max(target, minimumMinutes)) : available,
          // Midijob: Grenze, aber nie unter den vereinbarten Stunden
          limitMinutes != null ? Math.max(limitMinutes, minimumMinutes) : Infinity);
      const plan = input.plannedPaidMinutes;
      if (exitInMonth) {
        paid = available; // Austritt: Guthaben vollständig auszahlen
      } else if (plan != null && Number.isFinite(plan)) {
        planned = true;
        paid = Math.max(0, Math.min(Math.round(plan), available));
        if (plan > available) {
          warn('warn', 'plan_capped', `Festgelegt waren ${fmtMin(plan)} Std., verfügbar sind nur ${fmtMin(available)} Std. – ausgezahlt wird das Verfügbare.`);
        }
        if (limitMinutes != null && paid > limitMinutes) {
          if (isMinijob) {
            warn('error', 'plan_over_limit',
              `Festgelegte Auszahlung ${fmtMin(paid)} Std. überschreitet die Minijob-Grenze (${fmtMin(limitMinutes)} Std. bei ${rate.toFixed(2).replace('.', ',')} €).`);
          } else {
            warn('warn', 'plan_over_midijob',
              `Festgelegte Auszahlung ${fmtMin(paid)} Std. liegt über der Midijob-Grenze (${fmtMin(limitMinutes)} Std. = ${P.uebergangsbereichBis} €) – ` +
              'in diesem Monat kein Übergangsbereich, volle Sozialversicherungsbeiträge.');
          }
        }
        if (paid < minimumMinutes) {
          warn('error', 'plan_below_minimum',
            `Festgelegte Auszahlung ${fmtMin(paid)} Std. liegt unter den vereinbarten Stunden (${fmtMin(minimumMinutes)} Std.). ` +
            'Vereinbarte Arbeitszeit muss im Monat vergütet werden (§ 2 Abs. 2 MiLoG).');
        }
      } else {
        paid = automatic;
      }
      zeitkontoAfter = available - paid;
      if (exitInMonth && limitMinutes != null && available > limitMinutes) {
        warn('error', 'exit_payout_over_limit',
          'Austritt: Das Zeitguthaben wird ausgezahlt und überschreitet die Minijob-Grenze. Bitte mit dem Steuerberater klären (Wertguthaben/Einmalzahlung).');
      }
    } else {
      paid = worked;
      zeitkontoAfter = 0;
    }
    const target = Math.max(0, Number(e.monthlyTargetHours ?? 0)) * 60;
    overtime = !isMinijob && target > 0 ? Math.max(0, paid - target) : 0;
    const hours = paid / 60;
    lines.push({
      code: 'STUNDENLOHN', label: 'Stundenlohn', quantity: round2(hours), rate,
      amount: round2(hours * rate), steuerpflichtig: true, svPflichtig: true, laufend: true,
    });
    if (overtime > 0 && company.overtimeSurchargePct > 0) {
      const oh = overtime / 60;
      lines.push({
        code: 'UEBERSTD_ZUSCHLAG', label: `Überstundenzuschlag ${company.overtimeSurchargePct} %`,
        quantity: round2(oh), rate: round2(rate * company.overtimeSurchargePct / 100),
        amount: round2(oh * rate * company.overtimeSurchargePct / 100),
        steuerpflichtig: true, svPflichtig: true, laufend: true,
      });
    }
    if (rate > 0 && rate < P.mindestlohn) {
      warn('error', 'below_min_wage', `Stundenlohn ${rate.toFixed(2)} € liegt unter dem Mindestlohn ${P.mindestlohn.toFixed(2)} € (MiLoG).`);
    }
  }

  const gesamtbrutto = round2(lines.reduce((s, l) => s + l.amount, 0));
  const steuerbrutto = round2(lines.filter(l => l.steuerpflichtig).reduce((s, l) => s + l.amount, 0));
  const svPflichtig = round2(lines.filter(l => l.svPflichtig).reduce((s, l) => s + l.amount, 0));

  if (e.payType === 'MONTHLY' && e.weeklyHours && e.weeklyHours > 0) {
    const effective = (Number(e.monthlySalary ?? 0)) / (e.weeklyHours * 13 / 3);
    if (effective > 0 && effective < P.mindestlohn) {
      warn('error', 'below_min_wage', `Gehalt entspricht ca. ${effective.toFixed(2)} €/Std. und liegt unter dem Mindestlohn ${P.mindestlohn.toFixed(2)} €.`);
    }
  }

  // ── 2. Kategorie (Minijob / Übergangsbereich / regulär) ────────────────────
  const svFactor = employed.svTage / 30;
  const ug = round2(P.minijobGrenze * svFactor);
  const og = round2(P.uebergangsbereichBis * svFactor);
  let category: PayslipCalc['category'] = 'REGULAR';
  if (isMinijob) category = 'MINIJOB';
  else if (svPflichtig > ug && svPflichtig <= og) category = 'UEBERGANG';

  if (isMinijob && gesamtbrutto > P.minijobGrenze) {
    warn('error', 'minijob_over_limit',
      `Minijob-Verdienst ${gesamtbrutto.toFixed(2)} € liegt über der Grenze von ${P.minijobGrenze} €. ` +
      'Nur bei gelegentlichem, unvorhersehbarem Überschreiten zulässig (höchstens 2 Monate in 12 Monaten).');
  }
  if (e.contractType === 'MIDIJOB' && category !== 'UEBERGANG' && svPflichtig > 0) {
    warn('warn', 'midijob_out_of_range', `Verdienst liegt außerhalb des Übergangsbereichs (${P.minijobGrenze}–${P.uebergangsbereichBis} €); es wird regulär abgerechnet.`);
  }

  // ── 3. Pflegeversicherung: Kinder / Zuschlag ───────────────────────────────
  const age = ageAtEndOfMonth(e.birthDate, year, month);
  const pvKinder = Math.max(0, Math.floor(e.pvKinder || 0));
  const parent = e.pvElternschaft || pvKinder > 0;
  const kinderlosZuschlag = !parent && (age == null || age >= 23);
  const pvAbschlaege = Math.min(4, Math.max(0, pvKinder - 1));
  const sachsen = (e.bundesland || '').toUpperCase() === 'SN';
  const pvAgSatz = sachsen ? P.pvArbeitgeberSachsen : P.pv / 2;
  const pvAnBasis = P.pv - pvAgSatz; // 1,8 % bzw. 2,3 % in Sachsen
  const pvAnSatz = round2(pvAnBasis + (kinderlosZuschlag ? P.pvKinderlosZuschlag : 0) - pvAbschlaege * P.pvKindAbschlag);
  if (!e.birthDate && !parent) warn('warn', 'birthdate_missing', 'Geburtsdatum fehlt – Kinderlosenzuschlag zur Pflegeversicherung wird angenommen.');

  const gkv = e.kvArt !== 'PKV';
  const kvZusatz = Number.isFinite(e.kvZusatzRate) ? Number(e.kvZusatzRate) : P.kvZusatzDurchschnitt;
  const kvGesamt = round2(P.kvAllgemein + kvZusatz);

  // ── 4. Sozialversicherung ──────────────────────────────────────────────────
  const an: Deductions = { lohnsteuer: 0, soli: 0, kirchensteuer: 0, kv: 0, rv: 0, av: 0, pv: 0 };
  const ag = { kv: 0, rv: 0, av: 0, pv: 0, pauschsteuer: 0, u1: 0, u2: 0, insolvenzgeld: 0 };
  let svBrutto = { kvPv: 0, rvAv: 0 };
  let uebergang: PayslipCalc['uebergang'];
  let pkvZuschuss = 0;

  if (category === 'MINIJOB') {
    svBrutto = { kvPv: gkv ? svPflichtig : 0, rvAv: svPflichtig };
    ag.kv = gkv ? pct(svPflichtig, P.minijob.kvPauschal) : 0;
    ag.rv = pct(svPflichtig, P.minijob.rvPauschal);
    if (!e.minijobRvBefreit && svPflichtig > 0) {
      const base = Math.max(svPflichtig, P.minijob.rvMindestBemessung * svFactor);
      an.rv = round2(pct(base, P.rv) - ag.rv);
    }
    ag.pauschsteuer = pct(steuerbrutto, P.minijob.pauschsteuer);
    ag.u1 = pct(svPflichtig, P.minijob.u1);
    ag.u2 = pct(svPflichtig, P.minijob.u2);
    ag.insolvenzgeld = pct(svPflichtig, P.insolvenzgeldumlage);
  } else {
    let beKvAn: number, beKvGesamt: number, beRvAn: number, beRvGesamt: number;
    if (category === 'UEBERGANG') {
      const F = P.faktorF;
      const beGesamt = round2(F * ug + ((og / (og - ug)) - (ug / (og - ug)) * F) * (svPflichtig - ug));
      const beAn = round2((og / (og - ug)) * (svPflichtig - ug));
      uebergang = { beGesamt, beArbeitnehmer: beAn };
      beKvAn = beRvAn = beAn;
      beKvGesamt = beRvGesamt = beGesamt;
    } else {
      beKvAn = beKvGesamt = round2(Math.min(svPflichtig, P.bbgKvPv * svFactor));
      beRvAn = beRvGesamt = round2(Math.min(svPflichtig, P.bbgRvAv * svFactor));
    }
    svBrutto = { kvPv: gkv ? round2(Math.min(svPflichtig, P.bbgKvPv * svFactor)) : 0, rvAv: round2(Math.min(svPflichtig, P.bbgRvAv * svFactor)) };

    // Arbeitnehmer
    if (gkv) {
      an.kv = pct(beKvAn, kvGesamt / 2);
      an.pv = pct(beKvAn, pvAnSatz);
    }
    an.rv = pct(beRvAn, P.rv / 2);
    an.av = pct(beRvAn, P.av / 2);

    // Arbeitgeber (im Übergangsbereich: Gesamtbeitrag − Arbeitnehmeranteil)
    if (category === 'UEBERGANG') {
      if (gkv) {
        ag.kv = round2(pct(beKvGesamt, kvGesamt) - an.kv);
        ag.pv = round2(pct(beKvGesamt, P.pv) - pct(beKvAn, pvAnBasis));
      }
      ag.rv = round2(pct(beRvGesamt, P.rv) - an.rv);
      ag.av = round2(pct(beRvGesamt, P.av) - an.av);
    } else {
      if (gkv) {
        ag.kv = pct(beKvGesamt, kvGesamt / 2);
        ag.pv = pct(beKvGesamt, pvAgSatz);
      }
      ag.rv = pct(beRvGesamt, P.rv / 2);
      ag.av = pct(beRvGesamt, P.av / 2);
    }
    // Umlagen vom tatsächlichen, RV-pflichtigen Entgelt
    const umlageBasis = round2(Math.min(svPflichtig, P.bbgRvAv * svFactor));
    ag.u1 = pct(umlageBasis, company.u1Rate || 0);
    ag.u2 = pct(umlageBasis, company.u2Rate || 0);
    ag.insolvenzgeld = pct(umlageBasis, P.insolvenzgeldumlage);

    if (!gkv) {
      const beitrag = Math.max(0, Number(e.pkvBeitrag ?? 0));
      pkvZuschuss = round2(Math.min(beitrag / 2, (P.pkvZuschussMaxKv + P.pkvZuschussMaxPv) * svFactor));
      if (!(beitrag > 0)) warn('warn', 'pkv_missing', 'Privat versichert, aber kein PKV-Beitrag hinterlegt (Arbeitgeberzuschuss = 0).');
    }
  }

  // ── 5. Lohnsteuer (amtlicher PAP) ──────────────────────────────────────────
  let taxClass = Math.min(6, Math.max(1, Math.round(e.taxClass || 1)));
  const kistSatz = KIRCHENSTEUER_SATZ[(e.bundesland || '').toUpperCase()] ?? KIRCHENSTEUER_SATZ_STANDARD;
  const kirchenpflichtig = !!(e.konfession && e.konfession.trim());
  if (category !== 'MINIJOB') {
    if (!e.steuerId) {
      warn('error', 'steuerid_missing',
        'Steuer-ID fehlt. Ohne Abruf der ELStAM ist Steuerklasse VI anzuwenden (§ 39c EStG) – so berechnet.');
      taxClass = 6;
    }
    if (steuerbrutto > 0) {
      const daily = !employed.fullMonth;
      const divisor = daily ? employed.steuerTage : 1;
      const inputs: Record<string, number> = {
        LZZ: daily ? 4 : 2,
        RE4: toCents(steuerbrutto / divisor),
        STKL: taxClass,
        ZKF: taxClass >= 5 ? 0 : Math.max(0, e.kinderfreibetraege || 0),
        R: kirchenpflichtig ? 1 : 0,
        KVZ: gkv ? kvZusatz : 0,
        PKV: gkv ? 0 : 1,
        PKPV: gkv ? 0 : toCents(Number(e.pkvBeitrag ?? 0)),
        PKPVAGZ: gkv ? 0 : toCents(pkvZuschuss),
        PVS: sachsen ? 1 : 0,
        PVZ: kinderlosZuschlag ? 1 : 0,
        PVA: pvAbschlaege,
        KRV: 0,
        ALV: 0,
      };
      const r = runKnown(pap.program, inputs);
      if (opts.papTransition) {
        warn('info', 'pap_transition',
          `Lohnsteuer übergangsweise nach dem Programmablaufplan ${opts.papTransition.papYear} (${opts.papTransition.reference}). ` +
          `Sobald der PAP ${year} vorliegt, ist die Lohnsteuer nach § 41c EStG zu korrigieren.`);
      }
      an.lohnsteuer = round2(fromCents(Math.round(r.LSTLZZ)) * divisor);
      an.soli = round2(fromCents(Math.round(r.SOLZLZZ)) * divisor);
      const bk = fromCents(Math.round(r.BK)) * divisor;
      an.kirchensteuer = kirchenpflichtig ? Math.floor(bk * kistSatz) / 100 : 0;
    }
  }

  // ── 6. Netto / Auszahlung ──────────────────────────────────────────────────
  const summeSteuer = round2(an.lohnsteuer + an.soli + an.kirchensteuer);
  const summeSv = round2(an.kv + an.rv + an.av + an.pv);
  const netto = round2(gesamtbrutto - summeSteuer - summeSv);
  const auszahlung = round2(netto + pkvZuschuss);
  // Aufteilung bar / Überweisung: anteilig nach Stunden, Cent-Rest auf die Überweisung.
  let zahlung: PayslipCalc['zahlung'];
  const cashPlan = input.plannedCashMinutes;
  if (planned && cashPlan != null && paid > 0) {
    const barMinutes = Math.max(0, Math.min(Math.round(cashPlan), paid));
    const bar = round2(auszahlung * (barMinutes / paid));
    zahlung = { ueberweisung: round2(auszahlung - bar), bar, barMinutes, ueberweisungMinutes: paid - barMinutes };
  } else {
    zahlung = e.paymentMethod === 'BAR' ? { ueberweisung: 0, bar: auszahlung } : { ueberweisung: auszahlung, bar: 0 };
  }
  const agTotal = round2(ag.kv + ag.rv + ag.av + ag.pv + ag.pauschsteuer + ag.u1 + ag.u2 + ag.insolvenzgeld);

  // ── 7. Schlüssel ───────────────────────────────────────────────────────────
  let beitragsgruppe: string;
  if (category === 'MINIJOB') beitragsgruppe = `${gkv ? 6 : 0}${e.minijobRvBefreit ? 5 : 1}00`;
  else beitragsgruppe = `${gkv ? 1 : 0}11${gkv ? 1 : 0}`;
  const personengruppe = category === 'MINIJOB' ? '109' : '101';
  const einzugsstelle = category === 'MINIJOB'
    ? 'Minijob-Zentrale (Knappschaft-Bahn-See)'
    : (e.krankenkasse?.trim() || '—');

  // ── 8. Plausibilität ───────────────────────────────────────────────────────
  if (P.provisional && !opts.provisionalConfirmed) {
    warn('warn', 'provisional_values',
      `Vorläufige Rechenwerte ${year}: ${Object.values(P.provisional).join('; ')}. ` +
      'Abschließen ist erst möglich, wenn die Werte nach der Verkündung bestätigt sind.');
  }
  if (!e.svNr) warn('warn', 'svnr_missing', 'Sozialversicherungsnummer fehlt (Pflichtangabe nach EBV).');
  if (category !== 'MINIJOB' && !e.krankenkasse) warn('error', 'kk_missing', 'Krankenkasse (Einzugsstelle) fehlt.');
  if (zahlung.ueberweisung > 0 && !e.iban) warn('warn', 'iban_missing', 'IBAN fehlt – Überweisung nicht möglich.');
  if (!e.street || !e.postalCode || !e.city) warn('info', 'address_missing', 'Anschrift fehlt (Pflichtangabe nach EBV).');
  if (!e.contractStart) warn('info', 'start_missing', 'Eintrittsdatum fehlt (Pflichtangabe nach EBV).');
  if (usesZeitkonto && e.monthlyTargetHours && e.monthlyTargetHours > 0
      && zeitkontoAfter > e.monthlyTargetHours * 60 * 0.5) {
    warn('warn', 'zeitkonto_high',
      'Zeitguthaben über 50 % der vereinbarten Monatsarbeitszeit (§ 2 Abs. 2 MiLoG) – innerhalb von 12 Monaten ausgleichen.');
  }
  if (usesZeitkonto && zeitkontoAfter > 0) {
    warn('info', 'zeitkonto_info', 'Mehrstunden werden ins Arbeitszeitkonto übertragen (schriftliche Vereinbarung erforderlich).');
  }

  return {
    year, month,
    employed,
    category,
    personengruppe,
    beitragsgruppe,
    einzugsstelle,
    hours: {
      worked, paid, overtime, zeitkontoBefore: input.zeitkontoBefore, zeitkontoAfter, usesZeitkonto,
      ...(usesZeitkonto ? { planned, limit: limitMinutes, minimum: minimumMinutes } : {}),
    },
    lines,
    gesamtbrutto,
    steuerbrutto: category === 'MINIJOB' ? 0 : steuerbrutto,
    svBrutto,
    uebergang,
    abzuege: an,
    summeSteuer,
    summeSv,
    netto,
    pkvZuschuss,
    auszahlung,
    zahlung,
    arbeitgeber: { ...ag, total: agTotal, gesamtkosten: round2(gesamtbrutto + agTotal + pkvZuschuss) },
    steuer: { klasse: taxClass, kinderfreibetraege: e.kinderfreibetraege || 0, konfession: e.konfession || null, kirchensteuerSatz: kirchenpflichtig ? kistSatz : 0 },
    rates: { kvGesamt, kvZusatz, pvArbeitnehmer: pvAnSatz, rv: P.rv / 2, av: P.av / 2 },
    pap: {
      name: pap.program.name, stand: pap.stand, source: pap.source, sha256: pap.sha256,
      ...(opts.papTransition ? { transition: { papYear: opts.papTransition.papYear, reference: opts.papTransition.reference } } : {}),
    },
    warnings,
  };
}

export type { PayrollYearParams };

/** Auszahlung aufgeteilt nach Zahlungsweg – auch für ältere Abrechnungen ohne `zahlung`. */
export function payoutSplit(c: Pick<PayslipCalc, 'auszahlung'> & { zahlung?: PayslipCalc['zahlung'] }, e: Pick<EmployeeMaster, 'paymentMethod'>): PayslipCalc['zahlung'] {
  if (c.zahlung) return c.zahlung;
  return e.paymentMethod === 'BAR' ? { ueberweisung: 0, bar: c.auszahlung } : { ueberweisung: c.auszahlung, bar: 0 };
}

/** Kurzbezeichnung der Zahlungsart: Überweisung, bar oder gemischt. */
export function payoutMethod(split: PayslipCalc['zahlung']): 'UEBERWEISUNG' | 'BAR' | 'GEMISCHT' | null {
  if (split.bar > 0 && split.ueberweisung > 0) return 'GEMISCHT';
  if (split.bar > 0) return 'BAR';
  if (split.ueberweisung > 0) return 'UEBERWEISUNG';
  return null;
}

/**
 * Höchste Minutenzahl, deren Brutto (Stundenlohn + Überstundenzuschlag über der
 * Sollzeit) die Grenze nicht überschreitet.
 */
export function maxMinutesForGross(cap: number, rate: number, targetMinutes: number, surchargePct: number): number {
  if (!(rate > 0)) return 0;
  const grossAt = (m: number) => {
    const over = targetMinutes > 0 ? Math.max(0, m - targetMinutes) : 0;
    return Math.round(((m / 60) * rate + (over / 60) * rate * (surchargePct / 100)) * 100) / 100;
  };
  let m = Math.floor((cap / rate) * 60);
  while (m > 0 && grossAt(m) > cap) m -= 1;
  return m;
}
