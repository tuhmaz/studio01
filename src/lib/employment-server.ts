/**
 * Ein-/Austritt auf dem Server:
 *  - Einsätze dürfen niemanden enthalten, der am Einsatztag nicht beschäftigt ist
 *    (nur für neu hinzugefügte Mitarbeiter bzw. bei Datumsänderung – alte
 *    Einsätze bleiben bearbeitbar).
 *  - Austritt gesetzt → aus geplanten Einsätzen nach dem Austritt entfernen.
 *  - Niemand kann seinen eigenen Austritt eintragen (Aussperren).
 */
import type { Db } from '@/lib/db';
import { dateOnly, fmtDate, isEmployedOn } from '@/lib/employment';
import type { AssignmentSnapshot } from '@/lib/notifications';

export class EmploymentError extends Error {}

const DATE_COLUMNS = ['contract_start', 'contract_end'] as const;

/** Datumsfelder normalisieren ('' → null) und prüfen; eigener Austritt ist gesperrt. */
export function normalizeContractFields(rows: Record<string, unknown>[], selfIds: Array<string | null | undefined>, actorId: string) {
  for (const row of rows) {
    for (const col of DATE_COLUMNS) {
      if (!(col in row)) continue;
      const value = row[col];
      if (value === '' || value == null) { row[col] = null; continue; }
      const d = dateOnly(String(value));
      if (!d) throw new EmploymentError(`Ungültiges Datum: ${String(value)}`);
      row[col] = d;
    }
    if ('exit_reason' in row) {
      const reason = String(row.exit_reason ?? '').trim();
      row.exit_reason = reason ? reason.slice(0, 200) : null;
    }
    const start = row.contract_start as string | null | undefined;
    const end = row.contract_end as string | null | undefined;
    if (start && end && end < start) throw new EmploymentError('Das Austrittsdatum liegt vor dem Eintrittsdatum.');
    const target = (row.id as string | undefined) ?? selfIds.find(Boolean);
    if (end && target === actorId) throw new EmploymentError('Das eigene Austrittsdatum kann nicht selbst eingetragen werden.');
  }
}

/** Prüft die Einsätze nach dem Speichern; wirft bei Mitarbeitern außerhalb ihrer Beschäftigung. */
export async function assertAssignmentStaffEmployed(
  db: Db,
  companyId: string,
  before: Map<string, AssignmentSnapshot>,
  afterIds: string[],
): Promise<void> {
  if (!afterIds.length) return;
  const after = await db`
    SELECT id, to_char(scheduled_date, 'YYYY-MM-DD') AS scheduled_date, assigned_worker_ids
      FROM job_assignments WHERE company_id = ${companyId} AND id = ANY(${db.array(afterIds)}::text[])
  `;
  const toCheck = new Map<string, Set<string>>();
  for (const a of after) {
    const prev = before.get(a.id as string);
    const date = a.scheduled_date as string | null;
    if (!date) continue;
    const workers = (a.assigned_worker_ids as string[] | null) ?? [];
    const dateChanged = !prev || dateOnly(prev.scheduled_date) !== date;
    const previous = new Set(prev?.assigned_worker_ids ?? []);
    const added = dateChanged ? workers : workers.filter(w => !previous.has(w));
    if (added.length) toCheck.set(`${a.id}|${date}`, new Set(added));
  }
  if (!toCheck.size) return;
  const ids = [...new Set([...toCheck.values()].flatMap(s => [...s]))];
  const users = await db`
    SELECT id::text AS id, name, contract_start, contract_end FROM users
     WHERE company_id = ${companyId} AND id::text = ANY(${db.array(ids)}::text[])
  `;
  const byId = new Map(users.map(u => [u.id as string, u]));
  for (const [key, workerIds] of toCheck) {
    const date = key.split('|')[1];
    for (const id of workerIds) {
      const u = byId.get(id);
      if (!u || isEmployedOn(u, date)) continue;
      const end = dateOnly(u.contract_end);
      const start = dateOnly(u.contract_start);
      throw new EmploymentError(end && end < date
        ? `${u.name} ist seit ${fmtDate(end)} ausgeschieden und kann am ${fmtDate(date)} nicht eingeplant werden.`
        : `${u.name} beginnt erst am ${fmtDate(start)} und kann am ${fmtDate(date)} nicht eingeplant werden.`);
    }
  }
}

/** Nach einem Austritt: aus offenen Einsätzen nach dem letzten Arbeitstag entfernen. */
export async function removeFromAssignmentsAfterExit(db: Db, companyId: string, userIds: string[]): Promise<number> {
  if (!userIds.length) return 0;
  let removed = 0;
  const users = await db`
    SELECT id::text AS id, to_char(contract_end, 'YYYY-MM-DD') AS contract_end FROM users
     WHERE company_id = ${companyId} AND id::text = ANY(${db.array(userIds)}::text[]) AND contract_end IS NOT NULL
  `;
  for (const u of users) {
    const rows = await db`
      UPDATE job_assignments
         SET assigned_worker_ids = array_remove(assigned_worker_ids, ${u.id})
       WHERE company_id = ${companyId}
         AND scheduled_date > ${u.contract_end}
         AND status <> 'COMPLETED'
         AND ${u.id} = ANY(assigned_worker_ids)
      RETURNING id
    `;
    removed += rows.length;
  }
  return removed;
}

/**
 * Löschen nur ohne Verlauf: Zeiten, Notizen, Lohnabrechnungen, Checklisten und
 * Streuprotokolle müssen aufbewahrt werden (Lohnunterlagen, GoBD) – und würden
 * per CASCADE mitgelöscht. Wer Verlauf hat, bekommt ein Austrittsdatum.
 */
export async function assertNoEmployeeHistory(db: Db, companyId: string, userIds: string[]): Promise<void> {
  if (!userIds.length) return;
  const ids = db.array(userIds);
  const [row] = await db`
    SELECT
      (SELECT count(*) FROM time_entries WHERE company_id = ${companyId} AND employee_id::text = ANY(${ids}::text[]))::int AS times,
      (SELECT count(*) FROM work_log_entries WHERE company_id = ${companyId} AND employee_id::text = ANY(${ids}::text[]))::int AS notes,
      ((SELECT count(*) FROM payroll_settlements WHERE company_id = ${companyId} AND employee_id::text = ANY(${ids}::text[]))
       + (SELECT count(*) FROM payslips WHERE company_id = ${companyId} AND employee_id::text = ANY(${ids}::text[])))::int AS payroll,
      (SELECT count(*) FROM service_checks WHERE company_id = ${companyId} AND employee_id::text = ANY(${ids}::text[]))::int AS checks,
      (SELECT count(*) FROM winter_service_logs WHERE company_id = ${companyId} AND employee_id::text = ANY(${ids}::text[]))::int AS winter
  `;
  const parts = [
    row.times && `${row.times} Zeiteinträge`,
    row.payroll && `${row.payroll} Lohnabrechnungen`,
    row.notes && `${row.notes} Notizen`,
    row.checks && `${row.checks} Checklisten-Einträge`,
    row.winter && `${row.winter} Streuprotokolle`,
  ].filter(Boolean);
  if (parts.length) {
    throw new EmploymentError(
      `Löschen nicht möglich: es gibt ${parts.join(', ')}, die aufbewahrt werden müssen. Bitte stattdessen ein Austrittsdatum eintragen – der Mitarbeiter wird dann nicht mehr eingeplant und kann sich nicht mehr anmelden.`,
    );
  }
}
