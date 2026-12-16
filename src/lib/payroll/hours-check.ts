/**
 * Stundenprüfung: abgerechnete Stunden gegen die heutige Zeiterfassung.
 *
 * Eine Abrechnung hält die Stunden vom Tag der Abrechnung fest. Nachgetragene
 * oder geänderte Zeiten und der frühere falsche Fahrtabzug (siehe lib/travel)
 * fehlen dadurch im Übertrag. Hier wird jeder Zeitraum neu gerechnet:
 *
 *  - Archiv (payroll_settlements): richtiger Übertrag = erster Übertrag
 *    + gearbeitete − ausgezahlte Stunden aller abgerechneten Zeiträume
 *  - abgeschlossene Abrechnungen (payslips FINAL) mit Arbeitszeitkonto
 *
 * Bereits erledigte Abweichungen stehen in hours_check_items.
 */
import type { Db } from '@/lib/db';
import { isFarSite, TRAVEL_DEDUCTION_PER_DAY } from '@/lib/travel';

export type CheckKind =
  | 'ARCHIV'   // altes Minijob-Archiv
  | 'LOHN'     // abgeschlossene Abrechnung
  | 'FEHLT';   // gearbeitet, aber im Archiv nicht abgerechnet – von Hand prüfen

export interface CheckItem {
  kind: CheckKind;
  /** 21. des Vormonats */
  periodStart: string;
  periodEnd: string;
  /** Stunden laut Abrechnung / laut Zeiterfassung heute */
  recorded: number;
  actual: number;
  /** Noch nicht erledigte Abweichung des Kontostands (±) */
  open: number;
  reasons: string[];
}

export interface EmployeeCheck {
  id: string;
  name: string;
  items: CheckItem[];
  hints: string[];
}

export interface HoursCheck {
  employees: EmployeeCheck[];
  /** Richtiger Übertrag je Archiv-Zeile (payroll_settlements.id) */
  archive: Record<string, number>;
}

const pad = (n: number) => String(n).padStart(2, '0');
const hm = (m: number) => `${m < 0 ? '−' : '+'}${Math.floor(Math.abs(m) / 60)}:${pad(Math.abs(m) % 60)}`;
const dm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;

/** Index des Abrechnungsmonats; Zeitraum = 21. des Vormonats bis 20. */
const monthIndexOfDay = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return y * 12 + (m - 1) + (d >= 21 ? 1 : 0);
};
const startOf = (i: number) => `${Math.floor((i - 1) / 12)}-${pad(((i - 1) % 12) + 1)}-21`;
const endOf = (i: number) => `${Math.floor(i / 12)}-${pad((i % 12) + 1)}-20`;

interface Entry { employee_id: string; day: string; minutes: number; stored: number; is_remote: boolean; distance: number; created_at: Date }

/** Vergütete Minuten eines Zeitraums, gleiche Regel wie loadWorkedMinutes. */
function evaluate(entries: Entry[], closedAt: Date | null) {
  const days = new Map<string, { work: number; far: boolean; old: number }>();
  const lateDays = new Map<string, number>();
  for (const e of entries) {
    const d = days.get(e.day) ?? { work: 0, far: false, old: 0 };
    const far = isFarSite({ isRemote: e.is_remote, distanceFromHQ: e.distance });
    d.work += e.minutes;
    d.far ||= far;
    d.old = Math.max(TRAVEL_DEDUCTION_PER_DAY, d.old + (e.stored !== 0 ? e.stored : far ? TRAVEL_DEDUCTION_PER_DAY : 0));
    days.set(e.day, d);
    if (closedAt && e.created_at > closedAt) lateDays.set(e.day, (lateDays.get(e.day) ?? 0) + e.minutes);
  }
  let actual = 0;
  let travel = 0;
  for (const d of days.values()) {
    const now = d.far ? TRAVEL_DEDUCTION_PER_DAY : 0;
    actual += d.work + now;
    travel += now - d.old;
  }
  return { actual: Math.max(0, actual), travel, lateDays };
}

function explain(diff: number, e: ReturnType<typeof evaluate>, withTravel: boolean): string[] {
  const reasons: string[] = [];
  let rest = diff;
  const late = Array.from(e.lateDays.values()).reduce((s, v) => s + v, 0);
  if (late) {
    const list = Array.from(e.lateDays.keys()).sort().map(dm);
    reasons.push(`nach der Abrechnung eingetragen: ${list.slice(0, 6).join(', ')}${list.length > 6 ? ' …' : ''} (${hm(late)})`);
    rest -= late;
  }
  if (withTravel && e.travel) {
    reasons.push(`früherer falscher Fahrtabzug (${hm(e.travel)})`);
    rest -= e.travel;
  }
  if (rest) reasons.push(`später geänderte Zeiten oder Objekte (${hm(rest)})`);
  return reasons;
}

export async function checkHours(db: Db, companyId: string, employeeId?: string): Promise<HoursCheck> {
  const only = employeeId ? db`AND employee_id::text = ${employeeId}` : db``;
  const settlements = await db`
    SELECT id, employee_id::text AS employee_id, period_start::text AS period_start, status::text AS status, total_minutes,
           prev_rollover_minutes, minijob_minutes, cash_minutes, rollover_minutes, COALESCE(settled_at, updated_at) AS closed_at
      FROM payroll_settlements WHERE company_id = ${companyId} ${only}
     ORDER BY employee_id, period_start
  `;
  const slips = await db`
    SELECT employee_id::text AS employee_id, year, month, worked_minutes, finalized_at,
           COALESCE((data->'calc'->'hours'->>'usesZeitkonto')::boolean, FALSE) AS uses
      FROM payslips WHERE company_id = ${companyId} AND status = 'FINAL' ${only}
     ORDER BY employee_id, year, month
  `;
  const archive: Record<string, number> = {};
  const ids = Array.from(new Set([...settlements, ...slips].map(r => r.employee_id as string)));
  if (!ids.length) return { employees: [], archive };

  const [lastArchive] = await db`
    SELECT max(period_start)::text AS d FROM payroll_settlements WHERE company_id = ${companyId} AND status = 'SETTLED'
  `;
  const users = await db`
    SELECT id::text AS id, name, zeitkonto_start_minutes FROM users
     WHERE company_id = ${companyId} AND id::text = ANY(${db.array(ids)}::text[]) ORDER BY name
  `;
  const entries = await db`
    SELECT t.employee_id::text AS employee_id, (t.clock_in_datetime AT TIME ZONE 'Europe/Berlin')::date::text AS day,
           COALESCE(t.actual_work_minutes, 0)::int AS minutes, COALESCE(t.travel_bonus_minutes, 0)::int AS stored,
           COALESCE(s.is_remote, FALSE) AS is_remote, COALESCE(s.distance_from_hq, 0)::float AS distance, t.created_at
      FROM time_entries t LEFT JOIN job_sites s ON s.id = t.job_site_id
     WHERE t.company_id = ${companyId} AND t.status IN ('SUBMITTED', 'APPROVED') AND t.clock_in_datetime IS NOT NULL
       AND t.employee_id::text = ANY(${db.array(ids)}::text[])
  ` as unknown as Entry[];
  const done = await db`
    SELECT employee_id::text AS employee_id, period_start::text AS period_start, sum(minutes)::int AS minutes
      FROM hours_check_items WHERE company_id = ${companyId} ${only}
     GROUP BY employee_id, period_start
  `;
  const manual = await db`
    SELECT employee_id::text AS employee_id, sum(minutes)::int AS minutes FROM zeitkonto_adjustments a
     WHERE company_id = ${companyId} ${only}
       AND NOT EXISTS (SELECT 1 FROM hours_check_items i WHERE i.adjustment_id = a.id)
     GROUP BY employee_id
  `;

  const entriesBy = new Map<string, Entry[]>();
  for (const e of entries) {
    const key = `${e.employee_id}|${monthIndexOfDay(e.day)}`;
    const list = entriesBy.get(key);
    if (list) list.push(e); else entriesBy.set(key, [e]);
  }
  const doneBy = new Map(done.map(d => [`${d.employee_id}|${d.period_start}`, Number(d.minutes)]));
  const manualBy = new Map(manual.map(m => [m.employee_id as string, Number(m.minutes)]));
  const archiveEnd = lastArchive?.d ? monthIndexOfDay(lastArchive.d as string) : null;

  const employees: EmployeeCheck[] = [];
  for (const u of users) {
    const id = u.id as string;
    const items: CheckItem[] = [];
    const hints: string[] = [];
    const push = (kind: CheckKind, i: number, recorded: number, actual: number, diff: number, reasons: string[]) => {
      const open = diff - (doneBy.get(`${id}|${startOf(i)}`) ?? 0);
      if (open) items.push({ kind, periodStart: startOf(i), periodEnd: endOf(i), recorded, actual, open, reasons });
    };
    const at = (i: number, closed: unknown) => evaluate(entriesBy.get(`${id}|${i}`) ?? [], closed ? new Date(closed as string) : null);

    const own = settlements.filter(s => s.employee_id === id);
    const settled = own.filter(s => s.status === 'SETTLED');
    const finals = slips.filter(s => s.employee_id === id);
    const finalIdx = new Set(finals.map(s => Number(s.year) * 12 + Number(s.month) - 1));

    if (settled.length) {
      let balance = Number(settled[0].prev_rollover_minutes);
      let drift = 0;
      for (const s of settled) {
        const i = monthIndexOfDay(s.period_start as string);
        const e = at(i, s.closed_at);
        const recorded = Number(s.total_minutes);
        balance += e.actual - Number(s.minijob_minutes) - Number(s.cash_minutes);
        archive[s.id as string] = balance;
        const next = balance - Number(s.rollover_minutes);
        const diff = next - drift;
        drift = next;
        const reasons = explain(e.actual - recorded, e, true);
        const chain = diff - (e.actual - recorded);
        if (chain) reasons.push(`Übertrag des Vormonats nicht vollständig übernommen (${hm(chain)})`);
        push('ARCHIV', i, recorded, e.actual, diff, reasons);
        if (finalIdx.has(i)) hints.push(`${startOf(i).slice(0, 7)}: Zeitraum ist im Archiv und in der neuen Lohnabrechnung abgerechnet – die Stunden zählen möglicherweise doppelt.`);
      }
      // Zeiträume dazwischen (oder bis zum Ende des Archivs) ohne Abrechnung
      const first = monthIndexOfDay(settled[0].period_start as string);
      const known = new Set(settled.map(s => monthIndexOfDay(s.period_start as string)));
      for (let i = first; i <= (archiveEnd ?? first); i++) {
        if (known.has(i) || finalIdx.has(i)) continue;
        const draft = own.find(s => monthIndexOfDay(s.period_start as string) === i);
        const paid = draft ? Number(draft.minijob_minutes) + Number(draft.cash_minutes) : 0;
        const { actual } = at(i, null);
        if (actual - paid) {
          push('FEHLT', i, 0, actual, actual - paid, [draft
            ? 'nur als Entwurf gespeichert, nie abgerechnet'
            : 'gearbeitet, aber nie abgerechnet – wurde der Monat anders bezahlt?']);
        }
      }
      const last = Number(settled[settled.length - 1].rollover_minutes);
      const start = Number(u.zeitkonto_start_minutes ?? 0);
      if (items.length && start !== last) {
        hints.push(`Der Anfangsbestand (${hm(start).slice(1)} Std.) entspricht nicht dem letzten Archiv-Übertrag (${hm(last).slice(1)} Std.) – wurde er schon von Hand korrigiert?`);
      }
    }

    for (const s of finals) {
      if (!s.uses) continue;
      const i = Number(s.year) * 12 + Number(s.month) - 1;
      const e = at(i, s.finalized_at);
      const recorded = Number(s.worked_minutes);
      // Zeitraum schon als Archiv geführt: nicht zweimal melden
      if (settled.some(a => monthIndexOfDay(a.period_start as string) === i)) continue;
      push('LOHN', i, recorded, e.actual, e.actual - recorded, explain(e.actual - recorded, e, false));
    }

    const other = manualBy.get(id) ?? 0;
    if (items.length && other) {
      hints.push(`Es gibt bereits Korrekturbuchungen von Hand (${hm(other)} Std.). Falls sie dieselben Stunden betreffen: „Als erledigt markieren“ statt buchen.`);
    }
    if (items.length || hints.length) {
      items.sort((a, b) => a.periodStart.localeCompare(b.periodStart));
      employees.push({ id, name: u.name as string, items, hints });
    }
  }
  return { employees, archive };
}

/** Grund der Korrekturbuchung, z. B. „Stundenprüfung: 21.09.–20.10.2026 (+8:35)“. */
export function bookingReason(items: CheckItem[]): string {
  const text = `Stundenprüfung: ${items.map(i => `${dm(i.periodStart)}–${dm(i.periodEnd)}${i.periodEnd.slice(0, 4)} (${hm(i.open)})`).join(', ')}`;
  return text.length > 500 ? `${text.slice(0, 497)}…` : text;
}
