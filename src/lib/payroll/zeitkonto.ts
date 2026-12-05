/**
 * Arbeitszeitkonto: Verlauf je Monat und Herkunft des Guthabens.
 *
 * Mehrstunden dürfen nach § 2 Abs. 2 MiLoG auf ein Arbeitszeitkonto, müssen
 * aber spätestens zwölf Kalendermonate nach dem Monat, in dem sie
 * angefallen sind, durch bezahlte Freizeit oder Auszahlung ausgeglichen
 * sein. Dafür wird das Guthaben in „Posten“ je Entstehungsmonat zerlegt;
 * Auszahlungen verbrauchen den ältesten Posten zuerst (FIFO).
 *
 * Grundlage sind nur abgeschlossene Abrechnungen, der Anfangsbestand und
 * Korrekturbuchungen – Entwürfe ändern den Kontostand nicht.
 */
import type { Db } from '@/lib/db';

export interface LedgerMonth {
  year: number;
  month: number;
  before: number;
  worked: number;
  paid: number;
  /** Summe der Korrekturbuchungen, die in diesem Monat wirksam wurden */
  adjustments: number;
  after: number;
  planned: boolean;
}

export interface LedgerAdjustment {
  id: string;
  year: number;
  month: number;
  minutes: number;
  reason: string;
  createdAt: string;
  createdBy: string | null;
}

export interface ZeitkontoLot {
  /** Entstehungsmonat */
  year: number;
  month: number;
  minutes: number;
  /** Letzter Monat für den Ausgleich (Entstehung + 12) */
  dueYear: number;
  dueMonth: number;
  label: string;
}

export interface ZeitkontoLedger {
  /** Führt die Person ein Arbeitszeitkonto (Minijob/Stundenlohn oder eingeschaltet)? */
  active: boolean;
  start: number;
  balance: number;
  months: LedgerMonth[];
  adjustments: LedgerAdjustment[];
  lots: ZeitkontoLot[];
}

const ym = (y: number, m: number) => y * 12 + (m - 1);
const fromYm = (v: number) => ({ year: Math.floor(v / 12), month: (v % 12) + 1 });

/** Monate bis zum Ausgleichstermin (0 = in diesem Monat fällig, < 0 = überfällig). */
export function monthsUntilDue(lot: ZeitkontoLot, year: number, month: number): number {
  return ym(lot.dueYear, lot.dueMonth) - ym(year, month);
}

export async function zeitkontoLedger(db: Db, companyId: string, employeeId: string): Promise<ZeitkontoLedger> {
  const [user] = await db`
    SELECT zeitkonto_start_minutes, zeitkonto_start_date::text AS start_date, contract_start, created_at, contract_type, pay_type, zeitkonto_enabled FROM users
     WHERE company_id = ${companyId} AND id::text = ${employeeId}
  `;
  const start = Number(user?.zeitkonto_start_minutes ?? 0);
  const slips = await db`
    SELECT year, month, worked_minutes, paid_minutes, zeitkonto_before, zeitkonto_after,
           COALESCE((data->'calc'->'hours'->>'planned')::boolean, FALSE) AS planned,
           COALESCE((data->'calc'->'hours'->>'usesZeitkonto')::boolean, FALSE) AS uses
      FROM payslips
     WHERE company_id = ${companyId} AND employee_id::text = ${employeeId} AND status = 'FINAL'
     ORDER BY year, month
  `;
  const adjRows = await db`
    SELECT a.id, a.year, a.month, a.minutes, a.reason, a.created_at, u.name AS created_by
      FROM zeitkonto_adjustments a LEFT JOIN users u ON u.id = a.created_by
     WHERE a.company_id = ${companyId} AND a.employee_id::text = ${employeeId}
     ORDER BY a.year, a.month, a.created_at
  `;
  const adjustments: LedgerAdjustment[] = adjRows.map(a => ({
    id: a.id as string, year: Number(a.year), month: Number(a.month), minutes: Number(a.minutes),
    reason: a.reason as string, createdAt: new Date(a.created_at).toISOString(), createdBy: (a.created_by as string) ?? null,
  }));

  // Posten (FIFO)
  const lots: { at: number; minutes: number; label: string }[] = [];
  const add = (at: number, minutes: number, label: string) => {
    if (minutes > 0) lots.push({ at, minutes, label });
  };
  const consume = (minutes: number) => {
    let rest = minutes;
    while (rest > 0 && lots.length) {
      const l = lots[0];
      const take = Math.min(l.minutes, rest);
      l.minutes -= take;
      rest -= take;
      if (l.minutes === 0) lots.shift();
    }
  };
  const total = () => lots.reduce((s, l) => s + l.minutes, 0);
  const applyAdjustment = (a: LedgerAdjustment) => {
    if (a.minutes > 0) add(ym(a.year, a.month), a.minutes, 'Korrektur');
    else consume(-a.minutes);
  };

  const firstSlip = slips.length ? ym(Number(slips[0].year), Number(slips[0].month)) : null;
  // Frist des Anfangsbestands ab dem Erfassungsmonat; ältere Daten ohne Datum wie bisher.
  const startAt = user?.start_date ? ym(Number(user.start_date.slice(0, 4)), Number(user.start_date.slice(5, 7)))
    : firstSlip != null ? firstSlip - 1 : (() => {
    const d = new Date(user?.contract_start ?? user?.created_at ?? Date.now());
    return ym(d.getUTCFullYear(), d.getUTCMonth() + 1);
  })();
  add(startAt, start, 'Anfangsbestand');

  const months: LedgerMonth[] = [];
  let ai = 0;
  for (const s of slips) {
    const at = ym(Number(s.year), Number(s.month));
    let adjSum = 0;
    while (ai < adjustments.length && ym(adjustments[ai].year, adjustments[ai].month) <= at) {
      applyAdjustment(adjustments[ai]);
      adjSum += adjustments[ai].minutes;
      ai++;
    }
    const worked = Number(s.worked_minutes);
    const paid = Number(s.paid_minutes);
    const before = Number(s.zeitkonto_before);
    const after = Number(s.zeitkonto_after);
    if (s.uses) {
      if (paid >= worked) consume(paid - worked);
      else add(at, worked - paid, 'Mehrstunden');
    }
    // Mit dem gespeicherten Stand abgleichen (ältere Abrechnungen, Rundung).
    const diff = after - total();
    if (diff > 0) add(at, diff, 'Abgleich');
    else if (diff < 0) consume(-diff);
    months.push({ year: Number(s.year), month: Number(s.month), before, worked, paid, adjustments: adjSum, after, planned: !!s.planned });
  }
  // Korrekturen nach der letzten abgeschlossenen Abrechnung
  for (; ai < adjustments.length; ai++) applyAdjustment(adjustments[ai]);

  const active = user?.pay_type !== 'MONTHLY' && (user?.contract_type === 'MINIJOB' || !!user?.zeitkonto_enabled);
  return {
    active,
    start,
    balance: total(),
    months: months.reverse(),
    adjustments: adjustments.slice().reverse(),
    lots: lots.map(l => {
      const due = fromYm(l.at + 12);
      const born = fromYm(l.at);
      return { year: born.year, month: born.month, minutes: l.minutes, dueYear: due.year, dueMonth: due.month, label: l.label };
    }),
  };
}
