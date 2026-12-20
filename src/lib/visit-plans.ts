/**
 * Dauerplan (serverseitig): legt wiederkehrende Einsätze zwei Wochen im Voraus
 * an und hält sie aktuell.
 *
 *  - Je Termin: Leistungen „bei jedem Besuch“ plus „einmal im Monat“, soweit sie
 *    am Objekt für diesen Monat eingetragen sind. Ist nichts fällig, entsteht
 *    kein Einsatz (z. B. Rasen im Winter).
 *  - Monatliche Leistungen kommen in den ersten Besuch des Monats, sofern sie
 *    nicht schon in einem anderen Einsatz dieses Objekts im Monat stehen.
 *  - Geändert oder entfernt wird nur, was noch genau so dasteht, wie der
 *    Dauerplan es angelegt hat, und erst ab morgen. Alles von Hand Geänderte,
 *    Begonnene oder Gelöschte bleibt, wie es ist.
 *  - An Feiertagen entsteht nichts; das Büro entscheidet (verlegen, trotzdem, ausfallen).
 */
import { normalizeMonth, GERMAN_MONTHS } from '@/ai/flows/parse-excel-plan-shared';
import { systemSql, withTenant, type Db } from '@/lib/db';
import { getEntitlement } from '@/lib/billing/entitlement';
import { berlinDate, dateOnly, isEmployedOn, type EmploymentDates } from '@/lib/employment';
import { createNotifications, notifyAssignmentChanges, scheduleDelivery } from '@/lib/notifications';
import { SYSTEM_CODES, type SiteService } from '@/lib/services';
import { STATES, addDays, holidayName, isDate, occurrences, type State } from '@/lib/visit-plan-dates';

/** So viele Tage im Voraus (heute eingeschlossen) stehen die Einsätze im Tourplan. */
export const HORIZON_DAYS = 14;
const MOVE_LIMIT_DAYS = 60;

export class PlanError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'PlanError';
  }
}

export interface VisitPlan {
  id: string;
  siteId: string;
  weekdays: number[];
  intervalWeeks: number;
  startDate: string;
  endDate: string | null;
  workerIds: string[];
  serviceCodes: string[];
  monthlyCodes: string[];
  state: State;
  isActive: boolean;
}
export type PlanInput = Omit<VisitPlan, 'id'>;

export interface SyncResult { created: number; updated: number; removed: number }

const toPlan = (r: Record<string, any>): VisitPlan => ({
  id: r.id, siteId: r.job_site_id, weekdays: r.weekdays.map(Number), intervalWeeks: Number(r.interval_weeks),
  startDate: dateOnly(r.start_date)!, endDate: dateOnly(r.end_date), workerIds: r.worker_ids,
  serviceCodes: r.service_codes, monthlyCodes: r.monthly_codes, state: r.state, isActive: r.is_active,
});

const monthOf = (date: string) => date.slice(0, 7);
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x));
const visitId = (planId: string, date: string) => `plan-${planId}-${date}`;

function dueInMonth(service: SiteService | undefined, date: string): boolean {
  const month = GERMAN_MONTHS[Number(date.slice(5, 7)) - 1];
  return !!service?.isActive && (service.months ?? []).some(m => normalizeMonth(m) === month);
}

interface Context {
  site: { id: string; name: string; services: Record<string, SiteService> };
  staff: Map<string, EmploymentDates>;
}

async function loadContext(db: Db, companyId: string, plan: VisitPlan): Promise<Context> {
  const [site] = await db`SELECT id, name, services FROM job_sites WHERE id = ${plan.siteId} AND company_id = ${companyId}`;
  if (!site) throw new PlanError('Objekt nicht gefunden', 404);
  const users = await db`
    SELECT id::text AS id, contract_start, contract_end FROM users
     WHERE company_id = ${companyId} AND id::text = ANY(${db.array(plan.workerIds)}::text[])
  `;
  return {
    site: { id: site.id, name: site.name, services: site.services ?? {} },
    staff: new Map(users.map(u => [u.id as string, u as EmploymentDates])),
  };
}

const teamOn = (ids: string[], staff: Map<string, EmploymentDates>, date: string) =>
  ids.filter(id => staff.has(id) && isEmployedOn(staff.get(id)!, date));

/** Leistungen eines Besuchs; merkt sich in `covered`, was im Monat erledigt ist. */
function codesOn(plan: VisitPlan, services: Context['site']['services'], date: string, covered: Set<string>): string[] {
  const each = plan.serviceCodes.filter(c => dueInMonth(services[c], date));
  const monthly = plan.monthlyCodes.filter(c => !each.includes(c) && dueInMonth(services[c], date) && !covered.has(`${monthOf(date)}|${c}`));
  monthly.forEach(c => covered.add(`${monthOf(date)}|${c}`));
  return [...each, ...monthly];
}

/** Monatliche Leistungen, die schon in einem anderen Einsatz des Objekts stehen. */
async function loadCovered(db: Db, companyId: string, plan: VisitPlan, from: string, to: string, exclude: string[]): Promise<Set<string>> {
  if (!plan.monthlyCodes.length) return new Set();
  const rows = await db`
    SELECT DISTINCT to_char(a.scheduled_date, 'YYYY-MM') AS month, c AS code
      FROM job_assignments a, unnest(a.categories) c
     WHERE a.company_id = ${companyId} AND a.job_site_id = ${plan.siteId}
       AND a.scheduled_date >= ${`${monthOf(from)}-01`}::date
       AND a.scheduled_date < (${`${monthOf(to)}-01`}::date + interval '1 month')
       AND c = ANY(${db.array(plan.monthlyCodes)}::text[])
       AND NOT (a.id = ANY(${db.array(exclude)}::text[]))
  `;
  return new Set(rows.map(r => `${r.month}|${r.code}`));
}

/**
 * Steht an dem Tag schon ein von Hand geplanter Einsatz? Winterdienst- und
 * Mängel-Aufgaben zählen nicht, sie laufen neben der Regelreinigung.
 */
async function hasOtherVisit(db: Db, companyId: string, siteId: string, date: string): Promise<boolean> {
  const rows = await db`
    SELECT 1 FROM job_assignments
     WHERE company_id = ${companyId} AND job_site_id = ${siteId} AND scheduled_date = ${date} AND plan_id IS NULL
       AND (cardinality(categories) = 0 OR NOT categories <@ ${db.array([...SYSTEM_CODES])}::text[])
     LIMIT 1
  `;
  return rows.length > 0;
}

async function insertVisit(db: Db, companyId: string, plan: VisitPlan, ctx: Context, planDate: string, date: string, codes: string[], createdBy: string | null) {
  const team = teamOn(plan.workerIds, ctx.staff, date);
  const id = visitId(plan.id, planDate);
  const rows = await db`
    INSERT INTO job_assignments
      (id, company_id, job_site_id, title, scheduled_date, status, assigned_worker_ids, categories, is_plan_published, created_by, plan_id)
    VALUES
      (${id}, ${companyId}, ${plan.siteId}, ${ctx.site.name}, ${date}, 'PENDING', ${db.array(team)}::text[], ${db.array(codes)}::text[],
       ${team.length > 0}, ${createdBy}, ${plan.id})
    ON CONFLICT (id) DO NOTHING RETURNING id
  `;
  return { id, team, inserted: rows.length > 0 };
}

async function saveDay(db: Db, companyId: string, planId: string, date: string, status: string, id: string | null, team: string[], codes: string[]) {
  await db`
    INSERT INTO visit_plan_days (plan_id, company_id, date, status, assignment_id, worker_ids, categories)
    VALUES (${planId}, ${companyId}, ${date}, ${status}, ${id}, ${db.array(team)}::text[], ${db.array(codes)}::text[])
    ON CONFLICT (plan_id, date) DO UPDATE SET
      status = EXCLUDED.status, assignment_id = EXCLUDED.assignment_id, worker_ids = EXCLUDED.worker_ids, categories = EXCLUDED.categories
  `;
}

interface Day { date: string; status: string; assignmentId: string | null; workerIds: string[]; categories: string[] }

/** Künftige Termine, deren Einsatz noch unverändert so dasteht, wie er angelegt wurde. */
async function loadDays(db: Db, companyId: string, plan: VisitPlan, staff: Map<string, EmploymentDates>, today: string) {
  const rows = await db`
    SELECT to_char(d.date, 'YYYY-MM-DD') AS date, d.status, d.assignment_id, d.worker_ids, d.categories,
           a.id IS NOT NULL AS present, a.status AS visit_status, a.assigned_worker_ids, a.categories AS visit_categories, a.is_plan_published,
           to_char(a.scheduled_date, 'YYYY-MM-DD') AS visit_date, a.job_site_id,
           (EXISTS (SELECT 1 FROM time_entries t WHERE t.company_id = d.company_id AND t.job_assignment_id = a.id)
             OR EXISTS (SELECT 1 FROM service_checks s WHERE s.company_id = d.company_id AND s.job_assignment_id = a.id)
             OR EXISTS (SELECT 1 FROM work_log_entries w WHERE w.company_id = d.company_id AND w.job_assignment_id = a.id)) AS used
      FROM visit_plan_days d
      LEFT JOIN job_assignments a ON a.id = d.assignment_id AND a.company_id = d.company_id
     WHERE d.plan_id = ${plan.id} AND d.company_id = ${companyId} AND d.date >= ${today}
  `;
  const days = new Map<string, Day>();
  const managed = new Set<string>();
  for (const r of rows) {
    const day: Day = { date: r.date, status: r.status, assignmentId: r.assignment_id, workerIds: r.worker_ids, categories: r.categories };
    days.set(day.date, day);
    if (day.status !== 'CREATED' || day.date <= today || !r.present || r.used || r.visit_status !== 'PENDING' || r.visit_date !== day.date) continue;
    // Nach einem Austritt fehlt die Person im Einsatz – das ist keine Änderung von Hand.
    const gone = (id: string) => !staff.has(id) || !isEmployedOn(staff.get(id)!, day.date);
    const expected = day.workerIds.filter(id => r.assigned_worker_ids.includes(id) || !gone(id));
    if (sameSet(expected, r.assigned_worker_ids) && sameSet(day.categories, r.visit_categories)
        && r.is_plan_published === day.workerIds.length > 0) managed.add(day.date);
  }
  return { days, managed };
}

async function removeVisit(db: Db, companyId: string, planId: string, day: Day) {
  if (day.status === 'CREATED' && day.assignmentId) {
    await db`DELETE FROM job_assignments WHERE id = ${day.assignmentId} AND company_id = ${companyId}`;
  }
  await db`DELETE FROM visit_plan_days WHERE plan_id = ${planId} AND company_id = ${companyId} AND date = ${day.date}`;
}

/** Gleicht die Einsätze eines Dauerplans mit der Regel ab. Innerhalb der Mandanten-Transaktion. */
export async function syncPlan(db: Db, companyId: string, planId: string, { today = berlinDate(), actorId = null as string | null } = {}): Promise<SyncResult> {
  const result: SyncResult = { created: 0, updated: 0, removed: 0 };
  // Zeile sperren: Cron und Speichern dürfen sich nicht überholen.
  const [row] = await db`SELECT * FROM visit_plans WHERE id = ${planId} AND company_id = ${companyId} FOR UPDATE`;
  if (!row) return result;
  const plan = toPlan(row);
  const ctx = await loadContext(db, companyId, plan);
  // Auch ehemalige Teammitglieder kennen, um Austritte von Änderungen zu unterscheiden.
  const staffAll = new Map((await db`SELECT id::text AS id, contract_start, contract_end FROM users WHERE company_id = ${companyId}`)
    .map(u => [u.id as string, u as EmploymentDates]));
  const { days, managed } = await loadDays(db, companyId, plan, staffAll, today);

  const until = addDays(today, HORIZON_DAYS - 1);
  const dates = plan.isActive ? occurrences(plan, today, until) : [];
  const own = [...managed].map(d => days.get(d)!.assignmentId!);
  const covered = dates.length ? await loadCovered(db, companyId, plan, dates[0], dates[dates.length - 1], own) : new Set<string>();

  for (const date of dates) {
    const day = days.get(date);
    if (day && day.status !== 'HOLIDAY' && !managed.has(date)) continue; // erledigt, von Hand geändert oder gelöscht

    const holiday = holidayName(date, plan.state);
    const codes = holiday
      // Nur fragen, wenn überhaupt etwas fällig wäre; monatliche Leistungen rücken zum nächsten Besuch.
      ? codesOn(plan, ctx.site.services, date, new Set(covered))
      : codesOn(plan, ctx.site.services, date, covered);

    if (!codes.length) {
      if (day) { await removeVisit(db, companyId, plan.id, day); if (managed.has(date)) result.removed += 1; }
      continue;
    }
    if (holiday) {
      if (managed.has(date)) { await removeVisit(db, companyId, plan.id, day!); result.removed += 1; }
      await saveDay(db, companyId, plan.id, date, 'HOLIDAY', null, [], []);
      continue;
    }
    if (managed.has(date)) {
      const team = teamOn(plan.workerIds, ctx.staff, date);
      if (!sameSet(team, day!.workerIds) || !sameSet(codes, day!.categories)) {
        await db`
          UPDATE job_assignments SET assigned_worker_ids = ${db.array(team)}::text[], categories = ${db.array(codes)}::text[],
                 is_plan_published = ${team.length > 0}
           WHERE id = ${day!.assignmentId} AND company_id = ${companyId}
        `;
        await saveDay(db, companyId, plan.id, date, 'CREATED', day!.assignmentId, team, codes);
        result.updated += 1;
      }
      continue;
    }
    if (await hasOtherVisit(db, companyId, plan.siteId, date)) {
      if (day) await removeVisit(db, companyId, plan.id, day);
      continue;
    }
    const visit = await insertVisit(db, companyId, plan, ctx, date, date, codes, actorId);
    if (visit.inserted) {
      await saveDay(db, companyId, plan.id, date, 'CREATED', visit.id, visit.team, codes);
      result.created += 1;
    }
  }

  // Termine, die es nach der Regel nicht mehr gibt.
  const wanted = new Set(dates);
  for (const day of days.values()) {
    if (wanted.has(day.date)) continue;
    if (managed.has(day.date)) { await removeVisit(db, companyId, plan.id, day); result.removed += 1; }
    else if (day.status === 'HOLIDAY') await removeVisit(db, companyId, plan.id, day);
  }
  return result;
}

/* ------------------------------------------------------------- Bearbeiten */

const strings = (value: unknown, max: number): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string' && !!v && v.length <= 80))].slice(0, max) : [];

async function validate(db: Db, companyId: string, raw: Record<string, unknown>): Promise<PlanInput> {
  const weekdays = [...new Set((Array.isArray(raw.weekdays) ? raw.weekdays : []).map(Number))].sort((a, b) => a - b);
  if (!weekdays.length || weekdays.some(d => !Number.isInteger(d) || d < 1 || d > 7)) throw new PlanError('Bitte mindestens einen Wochentag wählen.');
  const intervalWeeks = Number(raw.intervalWeeks);
  if (![1, 2, 4].includes(intervalWeeks)) throw new PlanError('Rhythmus: jede Woche, alle 2 oder alle 4 Wochen.');
  if (!isDate(raw.startDate)) throw new PlanError('Bitte ein gültiges Beginndatum angeben.');
  const endDate = raw.endDate == null || raw.endDate === '' ? null : raw.endDate;
  if (endDate !== null && !isDate(endDate)) throw new PlanError('Das Enddatum ist ungültig.');
  if (endDate && endDate < raw.startDate) throw new PlanError('Das Ende liegt vor dem Beginn.');
  if (typeof raw.state !== 'string' || !(raw.state in STATES)) throw new PlanError('Bitte das Bundesland des Objekts wählen (für die Feiertage).');

  const [site] = await db`SELECT services FROM job_sites WHERE id = ${String(raw.siteId ?? '')} AND company_id = ${companyId}`;
  if (!site) throw new PlanError('Bitte ein Objekt wählen.');
  const services = (site.services ?? {}) as Record<string, SiteService>;
  const valid = (codes: string[]) => codes.filter(c => services[c]?.isActive && !SYSTEM_CODES.has(c));
  const serviceCodes = valid(strings(raw.serviceCodes, 100));
  const monthlyCodes = valid(strings(raw.monthlyCodes, 100)).filter(c => !serviceCodes.includes(c));
  if (!serviceCodes.length && !monthlyCodes.length) throw new PlanError('Bitte mindestens eine Leistung wählen, die am Objekt aktiv ist.');

  const asked = strings(raw.workerIds, 50);
  const found = await db`
    SELECT id::text AS id FROM users
     WHERE company_id = ${companyId} AND id::text = ANY(${db.array(asked)}::text[]) AND role IN ('WORKER', 'LEADER')
  `;
  const workerIds = asked.filter(id => found.some(f => f.id === id));
  if (!workerIds.length) throw new PlanError('Bitte mindestens einen Mitarbeiter wählen.');

  return {
    siteId: String(raw.siteId), weekdays, intervalWeeks, startDate: raw.startDate, endDate, workerIds, serviceCodes, monthlyCodes,
    state: raw.state as State, isActive: raw.isActive !== false,
  };
}

/** Eine Nachricht je Person statt einer je Termin. */
async function notifyTeam(db: Db, companyId: string, planId: string, before: VisitPlan | null, after: VisitPlan | null, actorId: string) {
  const running = (p: VisitPlan | null) => new Set(p?.isActive ? p.workerIds : []);
  const was = running(before);
  const now = running(after);
  const changed = !before || !after || before.siteId !== after.siteId || before.intervalWeeks !== after.intervalWeeks
    || !sameSet(before.weekdays.map(String), after.weekdays.map(String)) || before.startDate !== after.startDate;
  const plan = (after ?? before)!;
  const [site] = await db`SELECT name FROM job_sites WHERE id = ${plan.siteId} AND company_id = ${companyId}`;
  const data = { title: (site?.name as string) ?? 'Einsatz', days: plan.weekdays.join(',') };
  const items = [
    ...[...now].filter(id => !was.has(id) || changed).map(userId => ({ userId, kind: 'plan.changed' as const, data, link: '/tracking' })),
    ...[...was].filter(id => !now.has(id)).map(userId => ({ userId, kind: 'plan.ended' as const, data, link: '/tracking' })),
  ].filter(i => i.userId !== actorId);
  if (items.length && await createNotifications(db, companyId, items)) scheduleDelivery();
}

export async function savePlan(db: Db, companyId: string, actorId: string, raw: Record<string, unknown>, planId?: string) {
  const input = await validate(db, companyId, raw);
  let before: VisitPlan | null = null;
  if (planId) {
    const [row] = await db`SELECT * FROM visit_plans WHERE id = ${planId} AND company_id = ${companyId} FOR UPDATE`;
    if (!row) throw new PlanError('Dauerplan nicht gefunden', 404);
    before = toPlan(row);
    if (before.siteId !== input.siteId) throw new PlanError('Das Objekt eines Dauerplans lässt sich nicht ändern. Bitte einen neuen anlegen.');
  }
  const values = {
    company_id: companyId, job_site_id: input.siteId, weekdays: input.weekdays, interval_weeks: input.intervalWeeks,
    start_date: input.startDate, end_date: input.endDate, worker_ids: input.workerIds, service_codes: input.serviceCodes,
    monthly_codes: input.monthlyCodes, state: input.state, is_active: input.isActive,
  };
  const [row] = planId
    ? await db`UPDATE visit_plans SET ${db(values as never)}, updated_at = NOW() WHERE id = ${planId} AND company_id = ${companyId} RETURNING *`
    : await db`INSERT INTO visit_plans ${db({ ...values, created_by: actorId } as never)} RETURNING *`;
  const after = toPlan(row);
  const sync = await syncPlan(db, companyId, after.id, { actorId });
  await notifyTeam(db, companyId, after.id, before, after, actorId);
  return { plan: after, before, sync };
}

/** Beendet einen Dauerplan: künftige, unveränderte Einsätze verschwinden, alles andere bleibt. */
export async function deletePlan(db: Db, companyId: string, actorId: string | null, planId: string) {
  const [row] = await db`UPDATE visit_plans SET is_active = FALSE WHERE id = ${planId} AND company_id = ${companyId} RETURNING *`;
  if (!row) throw new PlanError('Dauerplan nicht gefunden', 404);
  const sync = await syncPlan(db, companyId, planId);
  await db`DELETE FROM visit_plans WHERE id = ${planId} AND company_id = ${companyId}`;
  const plan = toPlan(row);
  if (actorId) await notifyTeam(db, companyId, planId, { ...plan, isActive: true }, null, actorId);
  return { plan, sync };
}

/** Vor dem Löschen eines Objekts: seine Dauerpläne samt künftiger Einsätze beenden. */
export async function endPlansOfSites(db: Db, companyId: string, siteIds: string[], actorId: string) {
  if (!siteIds.length) return;
  const plans = await db`SELECT id FROM visit_plans WHERE company_id = ${companyId} AND job_site_id = ANY(${db.array(siteIds)}::text[])`;
  for (const p of plans) await deletePlan(db, companyId, actorId, p.id);
}

/** Entscheidung zu einem Feiertagstermin: verlegen (auch auf denselben Tag = trotzdem) oder ausfallen lassen. */
export async function decideHoliday(db: Db, companyId: string, actorId: string, planId: string, date: unknown, newDate: unknown) {
  if (!isDate(date)) throw new PlanError('Ungültiges Datum');
  const [row] = await db`SELECT * FROM visit_plans WHERE id = ${planId} AND company_id = ${companyId} FOR UPDATE`;
  if (!row) throw new PlanError('Dauerplan nicht gefunden', 404);
  const [day] = await db`SELECT status FROM visit_plan_days WHERE plan_id = ${planId} AND company_id = ${companyId} AND date = ${date}`;
  if (day?.status !== 'HOLIDAY') throw new PlanError('Dieser Termin ist schon entschieden.', 409);
  const plan = toPlan(row);

  if (newDate === null) {
    await saveDay(db, companyId, planId, date, 'SKIPPED', null, [], []);
    return { assignmentId: null };
  }
  const today = berlinDate();
  if (!isDate(newDate)) throw new PlanError('Bitte ein gültiges Datum wählen.');
  if (newDate < today || newDate > addDays(today, MOVE_LIMIT_DAYS)) throw new PlanError(`Bitte ein Datum von heute bis in ${MOVE_LIMIT_DAYS} Tagen wählen.`);
  const [taken] = await db`
    SELECT 1 FROM job_assignments WHERE company_id = ${companyId} AND job_site_id = ${plan.siteId} AND scheduled_date = ${newDate}
       AND (cardinality(categories) = 0 OR NOT categories <@ ${db.array([...SYSTEM_CODES])}::text[]) LIMIT 1
  `;
  if (taken || (newDate !== date && occurrences(plan, newDate, newDate).length && !holidayName(newDate, plan.state))) {
    throw new PlanError('An diesem Tag ist das Objekt schon eingeplant.', 409);
  }
  const ctx = await loadContext(db, companyId, plan);
  const covered = await loadCovered(db, companyId, plan, newDate, newDate, []);
  const codes = codesOn(plan, ctx.site.services, newDate, covered);
  if (!codes.length) throw new PlanError('An diesem Tag ist keine Leistung des Dauerplans fällig.');
  const visit = await insertVisit(db, companyId, plan, ctx, date, newDate, codes, actorId);
  if (!visit.team.length) throw new PlanError('An diesem Tag ist niemand aus dem Team beschäftigt.');
  await saveDay(db, companyId, planId, date, 'MOVED', visit.id, visit.team, codes);
  await syncPlan(db, companyId, planId, { actorId });
  await notifyAssignmentChanges(db, companyId, new Map(), [visit.id], actorId);
  return { assignmentId: visit.id };
}

/* --------------------------------------------------------------- Anzeigen */

export async function listPlans(db: Db, companyId: string) {
  const today = berlinDate();
  const plans = (await db`SELECT * FROM visit_plans WHERE company_id = ${companyId} ORDER BY created_at, id`).map(toPlan);
  const next = await db`
    SELECT plan_id, to_char(scheduled_date, 'YYYY-MM-DD') AS date, categories, cardinality(assigned_worker_ids) AS workers, status
      FROM job_assignments WHERE company_id = ${companyId} AND plan_id IS NOT NULL AND scheduled_date >= ${today}
     ORDER BY scheduled_date
  `;
  const holidays = await db`
    SELECT d.plan_id, to_char(d.date, 'YYYY-MM-DD') AS date FROM visit_plan_days d
     WHERE d.company_id = ${companyId} AND d.status = 'HOLIDAY' AND d.date >= ${today} ORDER BY d.date
  `;
  const byId = new Map(plans.map(p => [p.id, p]));
  return {
    plans: plans.map(p => ({ ...p, visits: next.filter(v => v.plan_id === p.id).map(({ plan_id: _plan, ...v }) => v) })),
    holidays: holidays.filter(h => byId.has(h.plan_id)).map(h => ({
      planId: h.plan_id as string, date: h.date as string, name: holidayName(h.date, byId.get(h.plan_id)!.state) ?? 'Feiertag',
    })),
  };
}

/* ------------------------------------------------------------------- Cron */

/** Alle laufenden Dauerpläne aller Firmen abgleichen. Ein Fehler hält die übrigen nicht auf. */
export async function syncAllPlans(today = berlinDate()): Promise<SyncResult & { failed: number }> {
  const total = { created: 0, updated: 0, removed: 0, failed: 0 };
  // Plattform-Job: erst die Pläne finden, dann je Firma in deren Bereich arbeiten.
  const plans = await systemSql`
    SELECT id, company_id FROM visit_plans
     WHERE is_active AND start_date <= ${addDays(today, HORIZON_DAYS)} AND (end_date IS NULL OR end_date >= ${today})
     ORDER BY company_id, created_at, id
  `;
  const writable = new Map<string, boolean>();
  for (const { id, company_id: companyId } of plans) {
    try {
      if (!writable.has(companyId)) writable.set(companyId, !(await getEntitlement(companyId)).readOnly);
      if (!writable.get(companyId)) continue;
      const r = await withTenant(companyId, db => syncPlan(db, companyId, id, { today }));
      total.created += r.created; total.updated += r.updated; total.removed += r.removed;
    } catch (error) {
      console.error('[visit-plans]', companyId, id, error);
      total.failed += 1;
    }
  }
  return total;
}

let lastRun = 0;
/** Höchstens stündlich – der Cron läuft alle 5 Minuten. */
export async function syncAllPlansThrottled() {
  if (Date.now() - lastRun < 3600_000) return null;
  lastRun = Date.now();
  return syncAllPlans();
}
