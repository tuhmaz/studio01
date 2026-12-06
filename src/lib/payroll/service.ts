/**
 * Serverseitige Entgeltabrechnung: Stammdaten + Zeiterfassung laden,
 * berechnen, Entwürfe speichern, abschließen und korrigieren.
 */
import type { Db } from '@/lib/db';
import { travelDeductionByDay } from '@/lib/travel';

import {
  calculatePayslip,
  payoutMethod,
  payoutSplit,
  type CompanyPayrollSettings,
  type EmployeeMaster,
  type PayslipCalc,
  type PayrollWarning,
} from './engine';
import { payrollYearStatus, requirePap } from './years';

export class PayrollError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

/** Ohne diese Angaben kann eine Abrechnung nicht abgeschlossen werden. */
export const BLOCKING_WARNINGS = new Set(['rate_missing', 'salary_missing', 'kk_missing', 'below_min_wage', 'plan_over_limit', 'plan_below_minimum']);

/** Nicht abgerechnet: Inhaber-/Administrator-Konten und Kundenzugänge. */
const PAYROLL_ROLES = ['WORKER', 'LEADER', 'MANAGER', 'ACCOUNTANT'];

/** Fernobjekt-Regel wie in den Berichten: ab 95 km oder als „remote“ markiert. */

export interface PayslipSnapshot {
  calc: PayslipCalc;
  employee: EmployeeMaster & { email?: string | null };
  company: CompanySnapshot;
  workWindow: { from: string; to: string };
}

export interface CompanySnapshot {
  name: string;
  address?: string | null;
  postalCode?: string | null;
  city?: string | null;
  taxNumber?: string | null;
  betriebsnummer?: string | null;
}

export interface PayslipRow {
  id: string;
  employee_id: string;
  year: number;
  month: number;
  version: number;
  status: 'DRAFT' | 'FINAL' | 'SUPERSEDED';
  gross: string;
  net: string;
  payout: string;
  employer_total: string;
  payment_method: string;
  data: PayslipSnapshot;
  finalized_at: string | null;
  created_at: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Zeiterfassung für Monat M: 21. des Vormonats bis 20. von M (wie bisher). */
export function workWindow(year: number, month: number) {
  const prevY = month === 1 ? year - 1 : year;
  const prevM = month === 1 ? 12 : month - 1;
  return { from: `${prevY}-${pad(prevM)}-21`, to: `${year}-${pad(month)}-20` };
}

function num(v: unknown, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function dateStr(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

export function toEmployeeMaster(u: Record<string, any>): EmployeeMaster & { email?: string | null } {
  return {
    id: String(u.id),
    name: u.name,
    email: u.email ?? null,
    personalNr: u.personal_nr ?? null,
    birthDate: dateStr(u.birth_date),
    street: u.street ?? null,
    postalCode: u.postal_code ?? null,
    city: u.city ?? null,
    contractType: u.contract_type ?? 'VOLLZEIT',
    payType: u.pay_type === 'MONTHLY' ? 'MONTHLY' : 'HOURLY',
    hourlyRate: num(u.hourly_rate),
    monthlySalary: u.monthly_salary == null ? null : num(u.monthly_salary),
    weeklyHours: u.weekly_hours == null ? null : num(u.weekly_hours),
    monthlyTargetHours: u.monthly_target_hours == null ? null : num(u.monthly_target_hours),
    contractStart: dateStr(u.contract_start),
    contractEnd: dateStr(u.contract_end),
    statusTaetigkeit: u.status_taetigkeit ?? null,
    taxClass: num(u.tax_class, 1),
    kinderfreibetraege: num(u.kinderfreibetraege ?? u.kinder),
    konfession: u.konfession ?? (u.has_church_tax ? 'ev' : null),
    bundesland: u.bundesland || 'ST',
    steuerId: u.steuer_id ?? null,
    svNr: u.sv_nr ?? null,
    krankenkasse: u.krankenkasse ?? null,
    kvArt: u.kv_art === 'PKV' ? 'PKV' : 'GKV',
    kvZusatzRate: num(u.kv_zusatz_rate, 2.9),
    pkvBeitrag: u.pkv_beitrag == null ? null : num(u.pkv_beitrag),
    pvKinder: num(u.pv_kinder ?? u.kinder),
    pvElternschaft: !!u.pv_elternschaft,
    minijobRvBefreit: !!u.minijob_rv_befreit,
    paymentMethod: u.payment_method === 'BAR' ? 'BAR' : 'UEBERWEISUNG',
    iban: u.iban ?? null,
    bic: u.bic ?? null,
    accountHolder: u.account_holder ?? null,
    zeitkontoEnabled: !!u.zeitkonto_enabled,
  };
}

async function loadCompany(db: Db, companyId: string) {
  const [c] = await db`
    SELECT name, address, postal_code, city, tax_number, betriebsnummer,
           payroll_u1_rate, payroll_u2_rate, payroll_overtime_pct
      FROM companies WHERE id = ${companyId}
  `;
  if (!c) throw new PayrollError('Firma nicht gefunden', 404);
  const settings: CompanyPayrollSettings = {
    u1Rate: num(c.payroll_u1_rate),
    u2Rate: num(c.payroll_u2_rate),
    overtimeSurchargePct: num(c.payroll_overtime_pct, 25),
  };
  const snapshot: CompanySnapshot = {
    name: c.name, address: c.address, postalCode: c.postal_code, city: c.city,
    taxNumber: c.tax_number, betriebsnummer: c.betriebsnummer,
  };
  return { settings, snapshot };
}

/** Beschäftigte, die im Monat (teilweise) angestellt sind. */
export async function loadPayrollEmployees(db: Db, companyId: string, year: number, month: number, employeeIds?: string[]) {
  const monthStart = `${year}-${pad(month)}-01`;
  const monthEnd = `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
  return db`
    SELECT * FROM users
     WHERE company_id = ${companyId}
       AND role = ANY(${db.array(PAYROLL_ROLES)}::text[])
       AND (contract_start IS NULL OR contract_start <= ${monthEnd})
       AND (contract_end IS NULL OR contract_end >= ${monthStart})
       ${employeeIds?.length ? db`AND id::text = ANY(${db.array(employeeIds)}::text[])` : db``}
     ORDER BY name
  `;
}

/** Vergütungsrelevante Minuten je Mitarbeiter (Arbeitszeit + Fahrtabzug für Fernobjekte, 60 Min/Tag – siehe lib/travel). */
export async function loadWorkedMinutes(db: Db, companyId: string, from: string, to: string) {
  const rows = await db`
    SELECT t.employee_id::text AS employee_id,
           (t.clock_in_datetime AT TIME ZONE 'Europe/Berlin')::date::text AS day,
           COALESCE(t.actual_work_minutes, 0)::int AS minutes,
           COALESCE(s.is_remote, FALSE) AS is_remote,
           COALESCE(s.distance_from_hq, 0)::float AS distance
      FROM time_entries t
      LEFT JOIN job_sites s ON s.id = t.job_site_id
     WHERE t.company_id = ${companyId}
       AND t.status IN ('SUBMITTED', 'APPROVED')
       AND (t.clock_in_datetime AT TIME ZONE 'Europe/Berlin')::date BETWEEN ${from} AND ${to}
  `;
  const work = new Map<string, number>();
  for (const r of rows) work.set(r.employee_id, (work.get(r.employee_id) ?? 0) + r.minutes);
  const bonusByDay = travelDeductionByDay(rows, r => `${r.employee_id}|${r.day}`, r => ({ isRemote: r.is_remote, distanceFromHQ: r.distance }));
  for (const [key, bonus] of bonusByDay) {
    const id = key.split('|')[0];
    work.set(id, (work.get(id) ?? 0) + bonus);
  }
  for (const [id, m] of work) work.set(id, Math.max(0, m));
  return work;
}

const ym = (y: number, m: number) => y * 12 + (m - 1);

/**
 * Arbeitszeitkonto vor dem Monat: Stand der letzten abgeschlossenen
 * Abrechnung davor (sonst Anfangsbestand) plus Korrekturbuchungen, die danach
 * und spätestens in diesem Monat wirksam werden.
 */
export async function zeitkontoBefore(db: Db, companyId: string, user: Record<string, any>, year: number, month: number) {
  const [last] = await db`
    SELECT zeitkonto_after, year, month FROM payslips
     WHERE company_id = ${companyId} AND employee_id = ${user.id} AND status = 'FINAL'
       AND (year < ${year} OR (year = ${year} AND month < ${month}))
     ORDER BY year DESC, month DESC LIMIT 1
  `;
  const base = last ? Number(last.zeitkonto_after) : Number(user.zeitkonto_start_minutes ?? 0);
  const after = last ? ym(Number(last.year), Number(last.month)) : -Infinity;
  const adj = await db`
    SELECT year, month, minutes FROM zeitkonto_adjustments
     WHERE company_id = ${companyId} AND employee_id = ${user.id}
       AND (year < ${year} OR (year = ${year} AND month <= ${month}))
  `;
  return base + adj.filter(a => ym(Number(a.year), Number(a.month)) > after).reduce((sum, a) => sum + Number(a.minutes), 0);
}

/** Festgelegte Auszahlungen (Minuten) des Monats je Mitarbeiter. */
async function loadHourPlans(db: Db, companyId: string, year: number, month: number) {
  const rows = await db`
    SELECT employee_id::text AS employee_id, paid_minutes, cash_minutes, payment_method FROM payroll_hour_plans
     WHERE company_id = ${companyId} AND year = ${year} AND month = ${month}
  `;
  return new Map(rows.map(r => [r.employee_id as string, {
    minutes: r.paid_minutes == null ? null : Number(r.paid_minutes),
    cashMinutes: r.cash_minutes == null ? null : Number(r.cash_minutes),
    paymentMethod: (r.payment_method as 'BAR' | 'UEBERWEISUNG' | null) ?? null,
  }]));
}

export interface ComputedPayslip {
  employee: EmployeeMaster & { email?: string | null };
  snapshot: PayslipSnapshot;
}

/** Berechnet (ohne zu speichern) die Abrechnungen der angegebenen/aller Beschäftigten. */
export async function computeMonth(db: Db, companyId: string, year: number, month: number, employeeIds?: string[]) {
  const { settings, snapshot: company } = await loadCompany(db, companyId);
  const window = workWindow(year, month);
  const users = await loadPayrollEmployees(db, companyId, year, month, employeeIds);
  const minutes = await loadWorkedMinutes(db, companyId, window.from, window.to);
  const plans = await loadHourPlans(db, companyId, year, month);
  // Amtlicher PAP des Jahres (mitgeliefert oder nachgeladen) und Freigabestand der Werte.
  const tax = await requirePap(year, db);
  const status = await payrollYearStatus(year, db, tax);
  const out: ComputedPayslip[] = [];
  for (const u of users) {
    const plan = plans.get(String(u.id));
    const employee = toEmployeeMaster(u);
    // Zahlungsart nur für diesen Monat abweichend (z. B. bar statt Überweisung)
    if (plan?.paymentMethod) employee.paymentMethod = plan.paymentMethod;
    const calc = calculatePayslip({
      year, month, employee, company: settings,
      workedMinutes: minutes.get(employee.id) ?? 0,
      zeitkontoBefore: await zeitkontoBefore(db, companyId, u, year, month),
      plannedPaidMinutes: plan?.minutes ?? null,
      plannedCashMinutes: plan?.cashMinutes ?? null,
    }, { pap: tax.pap, papTransition: tax.transition, provisionalConfirmed: !!status.confirmed });
    if (!calc) continue;
    out.push({ employee, snapshot: { calc, employee, company, workWindow: window } });
  }
  return out;
}

async function insertPayslip(db: Db, companyId: string, actorId: string, p: ComputedPayslip, version: number) {
  const c = p.snapshot.calc;
  const [row] = await db`
    INSERT INTO payslips (company_id, employee_id, year, month, version, status, work_from, work_to,
                          worked_minutes, paid_minutes, zeitkonto_before, zeitkonto_after,
                          gross, net, payout, employer_total, payment_method, data, created_by)
    VALUES (${companyId}, ${p.employee.id}, ${c.year}, ${c.month}, ${version}, 'DRAFT',
            ${p.snapshot.workWindow.from}, ${p.snapshot.workWindow.to},
            ${c.hours.worked}, ${c.hours.paid}, ${c.hours.zeitkontoBefore}, ${c.hours.zeitkontoAfter},
            ${c.gesamtbrutto}, ${c.netto}, ${c.auszahlung}, ${c.arbeitgeber.total},
            ${payoutMethod(payoutSplit(c, p.employee)) ?? p.employee.paymentMethod}, ${db.json(p.snapshot as any)}, ${actorId})
    RETURNING *
  `;
  return row as unknown as PayslipRow;
}

/**
 * Entwürfe neu berechnen. Abgeschlossene Monate bleiben unberührt, außer es
 * läuft gerade eine Korrektur (dann gibt es einen Entwurf mit höherer Version).
 */
export async function calculateDrafts(db: Db, companyId: string, actorId: string, year: number, month: number, employeeIds?: string[]) {
  const computed = await computeMonth(db, companyId, year, month, employeeIds);
  const existing = await db`
    SELECT employee_id::text AS employee_id, status, version FROM payslips
     WHERE company_id = ${companyId} AND year = ${year} AND month = ${month} AND status IN ('DRAFT', 'FINAL')
  `;
  const byEmployee = new Map<string, { draft?: number; final?: number }>();
  for (const r of existing) {
    const e = byEmployee.get(r.employee_id) ?? {};
    if (r.status === 'DRAFT') e.draft = r.version; else e.final = r.version;
    byEmployee.set(r.employee_id, e);
  }
  const saved: PayslipRow[] = [];
  for (const p of computed) {
    const state = byEmployee.get(p.employee.id) ?? {};
    if (state.final != null && state.draft == null) continue; // abgeschlossen – nur per Korrektur
    if (state.draft != null) {
      await db`DELETE FROM payslips WHERE company_id = ${companyId} AND employee_id = ${p.employee.id}
                 AND year = ${year} AND month = ${month} AND status = 'DRAFT'`;
    }
    const version = state.draft ?? (state.final != null ? state.final + 1 : 1);
    saved.push(await insertPayslip(db, companyId, actorId, p, version));
  }
  return saved;
}

/** Korrektur einer abgeschlossenen Abrechnung: neuer Entwurf mit Version + 1. */
export async function startCorrection(db: Db, companyId: string, actorId: string, payslipId: string) {
  const [final] = await db`
    SELECT employee_id::text AS employee_id, year, month, version FROM payslips
     WHERE company_id = ${companyId} AND id = ${payslipId} AND status = 'FINAL'
  `;
  if (!final) throw new PayrollError('Nur abgeschlossene Abrechnungen können korrigiert werden.', 404);
  const [draft] = await db`
    SELECT 1 FROM payslips WHERE company_id = ${companyId} AND employee_id = ${final.employee_id}
       AND year = ${final.year} AND month = ${final.month} AND status = 'DRAFT'
  `;
  if (draft) throw new PayrollError('Für diesen Monat läuft bereits eine Korrektur.', 409);
  const [p] = await computeMonth(db, companyId, final.year, final.month, [final.employee_id]);
  if (!p) throw new PayrollError('Mitarbeiter war in diesem Monat nicht beschäftigt.', 409);
  return insertPayslip(db, companyId, actorId, p, final.version + 1);
}

export interface FinalizeResult { finalized: PayslipRow[]; blocked: { id: string; name: string; reasons: string[] }[] }

export async function finalizePayslips(db: Db, companyId: string, actorId: string, ids: string[]): Promise<FinalizeResult> {
  const drafts = await db`
    SELECT * FROM payslips WHERE company_id = ${companyId} AND status = 'DRAFT'
       AND id = ANY(${db.array(ids)}::text[])
     ORDER BY year, month
  ` as unknown as PayslipRow[];
  const result: FinalizeResult = { finalized: [], blocked: [] };
  const years = new Map<number, Awaited<ReturnType<typeof payrollYearStatus>>>();
  for (const d of drafts) {
    const reasons = (d.data.calc.warnings as PayrollWarning[])
      .filter(w => BLOCKING_WARNINGS.has(w.code)).map(w => w.text);
    // Rechtsstand des Jahres zum Zeitpunkt des Abschlusses prüfen, nicht der Berechnung.
    const year = Number(d.year);
    if (!years.has(year)) years.set(year, await payrollYearStatus(year, db));
    const status = years.get(year)!;
    if (!status.finalizable) {
      reasons.push(`Rechenwerte ${year} noch nicht endgültig: ${status.missing.join('; ')}.`);
    } else if (status.provisional.length && d.data.calc.warnings.some((w: PayrollWarning) => w.code === 'provisional_values')) {
      reasons.push('Die Rechenwerte wurden inzwischen bestätigt – bitte den Entwurf neu berechnen.');
    }
    const usedSha = d.data.calc.pap?.sha256;
    if (status.pap && usedSha && usedSha !== status.pap.sha256) {
      reasons.push(`Inzwischen gilt eine neue Fassung des Lohnsteuer-PAP ${year} (Stand ${status.pap.stand ?? '—'}) – bitte den Entwurf neu berechnen.`);
    }
    if (reasons.length) {
      result.blocked.push({ id: d.id, name: d.data.employee.name, reasons });
      continue;
    }
    await db`
      UPDATE payslips SET status = 'SUPERSEDED'
       WHERE company_id = ${companyId} AND employee_id = ${d.employee_id}
         AND year = ${d.year} AND month = ${d.month} AND status = 'FINAL'
    `;
    const [row] = await db`
      UPDATE payslips SET status = 'FINAL', finalized_at = NOW(), finalized_by = ${actorId}
       WHERE id = ${d.id} AND status = 'DRAFT'
      RETURNING *
    `;
    if (row) result.finalized.push(row as unknown as PayslipRow);
  }
  return result;
}

export function summarize(row: PayslipRow) {
  const c = row.data.calc;
  return {
    id: row.id,
    employeeId: String(row.employee_id),
    status: row.status,
    version: row.version,
    gross: Number(row.gross),
    net: Number(row.net),
    payout: Number(row.payout),
    employerTotal: Number(row.employer_total),
    paymentMethod: row.payment_method,
    finalizedAt: row.finalized_at,
    ...calcSummary(c),
  };
}

/** Kennzahlen für Übersicht und Beitragsübersicht (ohne personenbezogene Stammdaten). */
export function calcSummary(c: PayslipCalc) {
  return {
    category: c.category,
    hours: c.hours,
    warnings: c.warnings,
    abzuege: c.abzuege,
    arbeitgeber: c.arbeitgeber,
    pkvZuschuss: c.pkvZuschuss,
    einzugsstelle: c.einzugsstelle,
    beitragsgruppe: c.beitragsgruppe,
  };
}
