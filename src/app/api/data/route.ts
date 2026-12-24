import { NextRequest, NextResponse } from 'next/server';
import { SiteHistoryError, assertNoSiteHistory } from '@/lib/site-history';
import { SessionPayload } from '@/lib/auth-server';
import sql, { withTenant, type Db } from '@/lib/db';
import { getRequestSession } from '@/lib/request-context';
import { LEAD_ROLES, TeamLeadError, assertMayRecordTime } from '@/lib/team-lead';
import { notifyAssignmentChanges, snapshotAssignments } from '@/lib/notifications';
import { BillingError, assertSeatLimit, assertWritable } from '@/lib/billing/entitlement';
import {
  EmploymentError, assertAssignmentStaffEmployed, assertNoEmployeeHistory, normalizeContractFields, removeFromAssignmentsAfterExit,
} from '@/lib/employment-server';
import { hasPermission, normalizeRole, Role } from '@/lib/permissions';
import { ALWAYS_FORBIDDEN_WRITE_FIELDS } from '@/lib/security';
import { MediaError, externalizeWorkLogMedia } from '@/lib/media';
import { isValidBic, isValidIban, normalizeIban, normalizeSvNr } from '@/lib/payroll/validate';
import { writeAuditLog } from '@/lib/audit';
import { endPlansOfSites } from '@/lib/visit-plans';

type FilterValue = string | number | boolean | null;
type Filters = Record<string, FilterValue>;

// Lohn- und Personalstammdaten: nur Admin, Lohnbuchhaltung und die Person selbst.
const PAYROLL_USER_COLUMNS = [
  'personal_nr', 'birth_date', 'street', 'postal_code', 'city', 'pay_type', 'monthly_salary',
  'weekly_hours', 'kinderfreibetraege', 'pv_kinder', 'pv_elternschaft', 'konfession', 'krankenkasse',
  'kv_art', 'pkv_beitrag', 'minijob_rv_befreit', 'payment_method', 'iban', 'bic', 'account_holder',
  'zeitkonto_start_minutes', 'zeitkonto_enabled',
] as const;
// Was die Lohnbuchhaltung (payroll.manage) auch ohne users.update ändern darf.
const PAYROLL_WRITABLE_USER_COLUMNS = new Set<string>([
  ...PAYROLL_USER_COLUMNS, 'hourly_rate', 'contract_type', 'tax_class', 'kinder', 'has_church_tax',
  'bundesland', 'monthly_target_hours', 'sv_nr', 'steuer_id', 'status_taetigkeit', 'kv_zusatz_rate',
]);

const TABLE_COLUMNS = {
  account_invites: new Set(['id', 'company_id', 'email', 'role', 'created_by', 'created_at']),
  companies: new Set([
    'id', 'name', 'site_name', 'address', 'city', 'postal_code', 'tax_number',
    'phone', 'email', 'website', 'logo_data', 'created_at',
    'hq_lat', 'hq_lng', 'remote_threshold_km', 'remote_bonus_minutes',
    'winter_auto_plan', 'winter_plan_min_temp_c', 'portal_show_worker_names',
    'betriebsnummer', 'payroll_u1_rate', 'payroll_u2_rate', 'payroll_overtime_pct',
    'payroll_iban', 'payroll_bic', 'payroll_account_holder',
    'masterplan_year', 'masterplan_loaded_at',
  ]),
  job_assignments: new Set([
    'id', 'company_id', 'job_site_id', 'title', 'scheduled_date', 'status',
    'assigned_worker_ids', 'categories', 'is_plan_published', 'created_by', 'created_at',
  ]),
  job_sites: new Set([
    'id', 'company_id', 'name', 'address', 'city', 'postal_code', 'region',
    'route_code', 'is_remote', 'distance_from_hq', 'travel_time_from_hq',
    'estimated_travel_time_minutes_from_hq', 'lat', 'lng', 'services', 'created_at',
    'winter_service_enabled', 'winter_areas', 'winter_notes',
  ]),
  time_entries: new Set([
    'id', 'company_id', 'employee_id', 'job_assignment_id', 'job_site_id',
    'clock_in_datetime', 'clock_out_datetime', 'actual_work_minutes',
    'travel_bonus_minutes', 'status', 'gps_verified', 'lat', 'lng',
    'is_manual_entry', 'submission_datetime', 'created_at',
  ]),
  users: new Set([
    'id', 'company_id', 'name', 'email', 'role', 'avatar_url',
    'hourly_rate', 'contract_type', 'tax_class', 'kinder', 'has_church_tax',
    'bundesland', 'monthly_target_hours', 'auth_provider', 'can_login_with_password',
    'invite_id', 'last_login', 'sv_nr', 'steuer_id', 'status_taetigkeit',
    'kv_zusatz_rate', 'signature_data', 'created_at', 'updated_at',
    'contract_start', 'contract_end', 'exit_reason',
    ...PAYROLL_USER_COLUMNS,
  ]),
  work_log_entries: new Set([
    'id', 'company_id', 'time_entry_id', 'job_site_id', 'job_assignment_id',
    'employee_id', 'type', 'content', 'author_name', 'duration', 'created_at',
  ]),
} as const;

type TableName = keyof typeof TABLE_COLUMNS;

const USER_ADMIN_COLUMNS = TABLE_COLUMNS.users;
const USER_ACCOUNTANT_COLUMNS = new Set([
  'id', 'company_id', 'name', 'email', 'role', 'avatar_url',
  'hourly_rate', 'contract_type', 'tax_class', 'kinder', 'has_church_tax',
  'bundesland', 'monthly_target_hours', 'sv_nr', 'steuer_id', 'status_taetigkeit',
  'kv_zusatz_rate', 'signature_data', 'last_login', 'created_at', 'updated_at',
  'contract_start', 'contract_end', 'exit_reason', ...PAYROLL_USER_COLUMNS,
]);
const USER_MANAGER_COLUMNS = new Set([
  'id', 'company_id', 'name', 'email', 'role', 'avatar_url',
  'hourly_rate', 'contract_type', 'tax_class', 'kinder', 'has_church_tax',
  'bundesland', 'monthly_target_hours', 'status_taetigkeit',
  'kv_zusatz_rate', 'last_login', 'created_at', 'updated_at',
  'contract_start', 'contract_end', 'exit_reason', 'pay_type', 'weekly_hours',
]);
// Teamleiter u. a.: nur, was für die Einsatzplanung nötig ist (Ein-/Austritt ohne Grund).
const USER_DIRECTORY_COLUMNS = new Set([
  'id', 'company_id', 'name', 'email', 'role', 'avatar_url',
  'contract_type', 'status_taetigkeit', 'created_at',
  'contract_start', 'contract_end',
]);
const USER_SELF_COLUMNS = new Set([
  'id', 'company_id', 'name', 'email', 'role', 'avatar_url',
  'hourly_rate', 'contract_type', 'tax_class', 'kinder', 'has_church_tax',
  'bundesland', 'monthly_target_hours', 'sv_nr', 'steuer_id', 'status_taetigkeit',
  'kv_zusatz_rate', 'signature_data', 'last_login', 'created_at', 'updated_at',
  'contract_start', 'contract_end', ...PAYROLL_USER_COLUMNS,
]);

const COMPANY_SCOPED_TABLES = new Set<TableName>([
  'account_invites',
  'companies',
  'job_assignments',
  'job_sites',
  'time_entries',
  'users',
  'work_log_entries',
]);

// Tables whose rows belong to one employee (employee_id). Workers only ever see and write their own.
const EMPLOYEE_SCOPED_TABLES = new Set<TableName>(['time_entries', 'work_log_entries']);

// Status values a non-approver (worker/leader) may set on their own time entries.
// Setting 'APPROVED' or 'REJECTED' requires the 'time_entries.approve' permission.
const SELF_SETTABLE_TIME_ENTRY_STATUSES = new Set(['OPEN', 'PENDING', 'SUBMITTED']);

// Roles that may be assigned via the data API. SUPER_ADMIN is intentionally
// excluded — only an existing SUPER_ADMIN may grant it (see assertRoleAssignment).
const ASSIGNABLE_ROLES = new Set<Role>(['ADMIN', 'MANAGER', 'ACCOUNTANT', 'LEADER', 'WORKER']);

const WRITE_ACTIONS = new Set(['insert', 'upsert', 'update', 'delete']);

class PayrollFieldError extends Error {}

/** Lohnstammdaten serverseitig prüfen und vereinheitlichen. */
function normalizePayrollFields(row: Record<string, unknown>) {
  const blankToNull = (k: string) => { if (k in row && (row[k] === '' || row[k] === undefined)) row[k] = null; };
  ['iban', 'bic', 'account_holder', 'krankenkasse', 'konfession', 'personal_nr', 'street', 'postal_code',
    'city', 'birth_date', 'monthly_salary', 'weekly_hours', 'pkv_beitrag', 'sv_nr', 'steuer_id'].forEach(blankToNull);
  if (row.iban != null) {
    const iban = normalizeIban(String(row.iban));
    if (!isValidIban(iban)) throw new PayrollFieldError('Ungültige IBAN (Prüfsumme stimmt nicht).');
    row.iban = iban;
  }
  if (row.bic != null) {
    const bic = String(row.bic).replace(/\s+/g, '').toUpperCase();
    if (!isValidBic(bic)) throw new PayrollFieldError('Ungültige BIC.');
    row.bic = bic;
  }
  if (row.sv_nr != null) row.sv_nr = normalizeSvNr(String(row.sv_nr));
  if (row.steuer_id != null) row.steuer_id = String(row.steuer_id).replace(/\s+/g, '');
  if (row.steuer_id != null && !/^\d{11}$/.test(String(row.steuer_id))) {
    throw new PayrollFieldError('Die Steuer-ID hat 11 Ziffern.');
  }
  if ('kinderfreibetraege' in row && row.kinderfreibetraege != null) {
    const k = Number(row.kinderfreibetraege);
    if (!Number.isFinite(k) || k < 0 || k > 20 || Math.round(k * 2) !== k * 2) {
      throw new PayrollFieldError('Kinderfreibeträge nur in Schritten von 0,5.');
    }
  }
  if (row.pay_type === 'MONTHLY' && 'monthly_salary' in row && !(Number(row.monthly_salary) > 0)) {
    throw new PayrollFieldError('Bitte ein Monatsgehalt angeben.');
  }
  if ('zeitkonto_start_minutes' in row) {
    const m = Number(row.zeitkonto_start_minutes ?? 0);
    if (!Number.isInteger(m) || m < 0 || m > 744 * 60) {
      throw new PayrollFieldError('Anfangsbestand des Arbeitszeitkontos: 0 bis 744 Stunden.');
    }
    row.zeitkonto_start_minutes = m;
  }
  // Kirchensteuerpflicht ergibt sich aus der Konfession.
  if ('konfession' in row) row.has_church_tax = !!row.konfession;
}

function err(msg: string, status = 400) {
  return NextResponse.json({ error: msg }, { status });
}

function safeDataError(error: unknown): { message: string; status: number } {
  if (error instanceof MediaError) return { message: error.message, status: 400 };
  if (error instanceof TeamLeadError) return { message: error.message, status: 403 };
  if (error instanceof EmploymentError) return { message: error.message, status: 400 };
  if (error instanceof SiteHistoryError) return { message: error.message, status: 409 };
  if (error instanceof BillingError) return { message: error.message, status: error.status };
  if (error instanceof PayrollFieldError) return { message: error.message, status: 400 };
  if (error instanceof TimeEntryLockedError) return { message: error.message, status: 403 };
  // A database CHECK constraint rejected a value (e.g. an out-of-range setting).
  if ((error as { code?: string })?.code === '23514') return { message: 'Ungültiger Wert', status: 400 };
  const message = error instanceof Error ? error.message : String(error);
  if (message === 'Keine Berechtigung' || message.startsWith('Keine Berechtigung fuer Spalte')) return { message: 'Keine Berechtigung', status: 403 };
  if (
    message === 'select must be a string' ||
    message === 'rangeFilters must be an array' ||
    message === 'data must be an object' ||
    message === 'update requires at least one filter' ||
    message === 'delete requires at least one filter' ||
    message.startsWith('Unbekannte Spalte:')
  ) {
    return { message, status: 400 };
  }
  return { message: 'Serverfehler', status: 500 };
}

function roleOf(session: SessionPayload): Role {
  return normalizeRole(session.role);
}

function tableName(value: unknown): TableName | null {
  return typeof value === 'string' && value in TABLE_COLUMNS ? value as TableName : null;
}

function assertColumn(table: TableName, column: string) {
  if (!TABLE_COLUMNS[table].has(column as never)) {
    throw new Error(`Unbekannte Spalte: ${column}`);
  }
}

function normalizeFilters(table: TableName, input: unknown): Filters {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out: Filters = {};
  for (const [column, value] of Object.entries(input as Record<string, unknown>)) {
    assertColumn(table, column);
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      out[column] = value;
    }
  }
  return out;
}

function isSelfUserRead(table: TableName, filters: Filters | undefined, session: SessionPayload) {
  return table === 'users' && filters?.id === session.userId;
}

// Bankverbindung und Lohn-Einstellungen der Firma: nur, wer Lohn sieht oder die Firma pflegt.
const COMPANY_PAYROLL_COLUMNS = new Set([
  'betriebsnummer', 'payroll_u1_rate', 'payroll_u2_rate', 'payroll_overtime_pct',
  'payroll_iban', 'payroll_bic', 'payroll_account_holder',
]);
const COMPANY_BASIC_COLUMNS = new Set([...TABLE_COLUMNS.companies].filter(c => !COMPANY_PAYROLL_COLUMNS.has(c)));

function readableColumns(table: TableName, session: SessionPayload, filters?: Filters): Set<string> {
  if (table === 'companies') {
    return hasPermission(session, 'companies.update') || hasPermission(session, 'payroll.view')
      ? TABLE_COLUMNS.companies as Set<string>
      : COMPANY_BASIC_COLUMNS;
  }
  if (table !== 'users') return TABLE_COLUMNS[table] as Set<string>;
  if (isSelfUserRead(table, filters, session)) return USER_SELF_COLUMNS;

  const role = roleOf(session);
  if (role === 'SUPER_ADMIN' || role === 'ADMIN') return USER_ADMIN_COLUMNS as Set<string>;
  if (role === 'ACCOUNTANT') return USER_ACCOUNTANT_COLUMNS;
  if (role === 'MANAGER') return USER_MANAGER_COLUMNS;
  if (role === 'WORKER') return USER_SELF_COLUMNS;
  return USER_DIRECTORY_COLUMNS;
}

function selectFragment(table: TableName, select: unknown, session: SessionPayload, filters?: Filters) {
  const readable = readableColumns(table, session, filters);
  if (!select || select === '*') {
    if (table !== 'users' && table !== 'companies') return sql`*`;
    return Array.from(readable)
      .map(column => sql`${sql(column)}`)
      .reduce((a, b) => sql`${a}, ${b}`);
  }
  if (typeof select !== 'string') throw new Error('select must be a string');

  const columns = select.split(',').map(s => s.trim()).filter(Boolean);
  if (!columns.length) return sql`*`;
  columns.forEach(column => assertColumn(table, column));
  columns.forEach(column => {
    if (!readable.has(column)) throw new Error(`Keine Berechtigung fuer Spalte: ${column}`);
  });
  return columns.map(column => sql`${sql(column)}`).reduce((a, b) => sql`${a}, ${b}`);
}

/**
 * Filter, Sortierung und Bereichsabfragen nur über Spalten, die die Rolle auch
 * lesen darf – sonst ließen sich verborgene Werte (Gehalt, IBAN, Geburtsdatum)
 * per Ja/Nein-Abfrage oder Sortierung erraten.
 */
function assertReadableColumn(table: TableName, column: string, session: SessionPayload, filters?: Filters) {
  assertColumn(table, column);
  if (!readableColumns(table, session, filters).has(column)) throw new Error(`Keine Berechtigung fuer Spalte: ${column}`);
}

function assertReadableFilters(table: TableName, requested: Filters, session: SessionPayload, scoped: Filters) {
  for (const column of Object.keys(requested)) assertReadableColumn(table, column, session, scoped);
}

function filterConditions(table: TableName, filters: Filters) {
  const conditions = Object.entries(filters).map(([column, value]) => (
    value === null ? sql`${sql(column)} IS NULL` : sql`${sql(column)} = ${value}`
  ));
  // Portal-Logins der Hausverwaltungen sind keine Mitarbeiter: sie tauchen weder
  // im Team, in der Lohnabrechnung noch in der Einsatzplanung auf und werden
  // nur über /api/clients verwaltet.
  if (table === 'users') conditions.push(sql`role <> 'CLIENT'`);
  return conditions;
}

function scopedFilters(table: TableName, filters: Filters, session: SessionPayload): Filters {
  const scoped = { ...filters };
  if (COMPANY_SCOPED_TABLES.has(table)) {
    const companyColumn = table === 'companies' ? 'id' : 'company_id';
    scoped[companyColumn] = session.companyId;
  }

  const role = roleOf(session);
  if (role === 'WORKER') {
    if (table === 'users') scoped.id = session.userId;
    if (table === 'time_entries' || table === 'work_log_entries') scoped.employee_id = session.userId;
  }

  return scoped;
}

function canRead(table: TableName, session: SessionPayload) {
  const role = roleOf(session);
  if (table === 'account_invites') return hasPermission(session, 'users.create');
  if (table === 'companies') return hasPermission(session, 'companies.view');
  if (table === 'users') return hasPermission(session, 'users.view') || role === 'WORKER';
  if (table === 'job_sites') return hasPermission(session, 'job_sites.view');
  if (table === 'job_assignments') return hasPermission(session, 'assignments.view');
  if (table === 'time_entries') return hasPermission(session, 'time_entries.view');
  if (table === 'work_log_entries') return hasPermission(session, 'work_logs.view');
  return false;
}

function onlyColumns(data: Record<string, unknown>, allowed: Set<string>) {
  return Object.keys(data).every(key => allowed.has(key));
}

function canWrite(table: TableName, action: string, data: unknown, session: SessionPayload) {
  const role = roleOf(session);
  if (table === 'account_invites') return hasPermission(session, 'users.create');
  // A company can only be edited here. Creating or deleting a tenant is a
  // platform operation, never something a tenant's own API call may do.
  if (table === 'companies') {
    return (action === 'update' || action === 'upsert') && hasPermission(session, 'companies.update');
  }
  if (table === 'users') {
    if (action === 'insert') return hasPermission(session, 'users.create');
    if (action === 'delete') return hasPermission(session, 'users.delete');
    if (hasPermission(session, 'users.update')) return true;
    if (action === 'update' && hasPermission(session, 'payroll.manage') && !!data && typeof data === 'object'
        && !Array.isArray(data) && onlyColumns(data as Record<string, unknown>, PAYROLL_WRITABLE_USER_COLUMNS)) {
      return true;
    }
  }
  if (table === 'job_sites') return hasPermission(session, 'job_sites.manage');
  if (table === 'job_assignments' && hasPermission(session, 'assignments.manage')) return true;
  if (table === 'time_entries' && hasPermission(session, 'time_entries.manage')) return true;
  if (table === 'work_log_entries' && action === 'insert') return hasPermission(session, 'work_logs.create');
  if (table === 'work_log_entries' && action !== 'insert') return hasPermission(session, 'time_entries.manage');

  if (role === 'WORKER' && (table === 'time_entries' || table === 'work_log_entries')) return true;
  if (table === 'users' && action === 'update') {
    return !!data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      onlyColumns(data as Record<string, unknown>, new Set(['signature_data']));
  }
  if (table === 'job_assignments' && action === 'update') {
    return !!data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      onlyColumns(data as Record<string, unknown>, new Set(['status']));
  }

  return false;
}

// Reject privileged time-entry status transitions (e.g. self-approval) for
// writers that lack the approval permission. Called for every time_entries write.
function assertTimeEntryStatusAllowed(rows: Record<string, unknown>[], session: SessionPayload) {
  if (hasPermission(session, 'time_entries.approve')) return;
  for (const row of rows) {
    if (!Object.prototype.hasOwnProperty.call(row, 'status')) continue;
    const status = row.status;
    if (status != null && !SELF_SETTABLE_TIME_ENTRY_STATUSES.has(String(status))) {
      throw new Error('Keine Berechtigung');
    }
  }
}

// Freigegebene oder abgelehnte Zeiten sind Grundlage der Lohnabrechnung: ändern
// oder löschen darf sie nur, wer Zeiten freigeben darf (sonst könnten Teamleiter
// und Mitarbeiter bereits freigegebene Stunden nachträglich verändern).
const LOCKED_TIME_ENTRY_STATUSES = ['APPROVED', 'REJECTED'];

async function assertTimeEntriesUnlocked(db: Db, session: SessionPayload, where: unknown, ids?: string[]) {
  if (hasPermission(session, 'time_entries.approve')) return;
  const locked = where
    ? await db`SELECT 1 FROM time_entries WHERE ${where as never} AND status IN ${db(LOCKED_TIME_ENTRY_STATUSES)} LIMIT 1`
    : ids && ids.length
      ? await db`SELECT 1 FROM time_entries WHERE company_id = ${session.companyId}
                   AND id = ANY(${db.array(ids)}::text[]) AND status IN ${db(LOCKED_TIME_ENTRY_STATUSES)} LIMIT 1`
      : [];
  if (locked.length) throw new TimeEntryLockedError('Freigegebene Zeiten können nur von der Bürofreigabe geändert werden.');
}

class TimeEntryLockedError extends Error {}

// Prevent privilege escalation via the `role` column on users writes.
// Only a SUPER_ADMIN may assign SUPER_ADMIN; any other value must be a known role.
function assertRoleAssignment(rows: Record<string, unknown>[], session: SessionPayload) {
  for (const row of rows) {
    if (!Object.prototype.hasOwnProperty.call(row, 'role')) continue;
    const target = String(row.role ?? '').toUpperCase();
    if (target === 'SUPER_ADMIN') {
      if (roleOf(session) !== 'SUPER_ADMIN') throw new Error('Keine Berechtigung');
      continue;
    }
    if (!ASSIGNABLE_ROLES.has(target as Role)) throw new Error('Keine Berechtigung');
  }
}

function sanitizeRows(table: TableName, data: unknown, session: SessionPayload) {
  const rows = Array.isArray(data) ? data : [data];
  const role = roleOf(session);

  return rows.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error('data must be an object');
    }
    const clean = { ...(row as Record<string, unknown>) };
    for (const key of Object.keys(clean)) assertColumn(table, key);

    // Strip fields the client may never set directly (audit/ownership columns).
    // company_id is re-applied from the session below for company-scoped tables.
    for (const key of Object.keys(clean)) {
      if (ALWAYS_FORBIDDEN_WRITE_FIELDS.has(key.toLowerCase())) delete clean[key];
    }

    if (COMPANY_SCOPED_TABLES.has(table)) {
      const companyColumn = table === 'companies' ? 'id' : 'company_id';
      clean[companyColumn] = session.companyId;
    }
    if (role === 'WORKER' && (table === 'time_entries' || table === 'work_log_entries')) {
      clean.employee_id = session.userId;
    }
    if (table === 'users') normalizePayrollFields(clean);
    if (table === 'companies' && clean.payroll_iban) {
      const iban = normalizeIban(String(clean.payroll_iban));
      if (!isValidIban(iban)) throw new PayrollFieldError('Ungültige IBAN des Firmenkontos.');
      clean.payroll_iban = iban;
    }
    if ((role === 'LEADER' || role === 'WORKER') && table === 'job_assignments' && !clean.created_by) {
      clean.created_by = session.userId;
    }

    return clean;
  });
}

function roundDateToNearestMinutes(date: Date, intervalMinutes = 5): Date {
  const intervalMs = intervalMinutes * 60 * 1000;
  return new Date(Math.round(date.getTime() / intervalMs) * intervalMs);
}

function roundIsoDateTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return roundDateToNearestMinutes(date).toISOString();
}

function normalizeTimeEntryRow(
  row: Record<string, unknown>,
  existing?: { clock_in_datetime?: string | null; clock_out_datetime?: string | null },
) {
  const hasClockIn = Object.prototype.hasOwnProperty.call(row, 'clock_in_datetime');
  const hasClockOut = Object.prototype.hasOwnProperty.call(row, 'clock_out_datetime');

  if (hasClockIn) {
    const rounded = roundIsoDateTime(row.clock_in_datetime);
    if (rounded) row.clock_in_datetime = rounded;
  }

  if (hasClockOut) {
    const rounded = roundIsoDateTime(row.clock_out_datetime);
    if (rounded) row.clock_out_datetime = rounded;
  }

  const start = typeof row.clock_in_datetime === 'string'
    ? row.clock_in_datetime
    : existing?.clock_in_datetime;
  const end = typeof row.clock_out_datetime === 'string'
    ? row.clock_out_datetime
    : existing?.clock_out_datetime;

  if ((hasClockIn || hasClockOut || Object.prototype.hasOwnProperty.call(row, 'actual_work_minutes')) && start && end) {
    const startMs = new Date(start).getTime();
    const endMs = new Date(end).getTime();
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) {
      row.actual_work_minutes = Math.max(0, Math.round((endMs - startMs) / 60000));
    }
  }

  return row;
}

async function assertAssignedJobAccess(db: Db, filters: Filters, session: SessionPayload) {
  const id = filters.id;
  if (typeof id !== 'string') throw new Error('Keine Berechtigung');

  const rows = await db`
    SELECT id
      FROM job_assignments
     WHERE id = ${id}
       AND company_id = ${session.companyId}
       AND assigned_worker_ids @> ARRAY[${session.userId}]::text[]
     LIMIT 1
  `;
  if (!rows.length) throw new Error('Keine Berechtigung');
}

async function getAuthSession(req: NextRequest) {
  return getRequestSession(req);
}

export async function POST(req: NextRequest) {
  const session = await getAuthSession(req);
  if (!session) return err('Nicht authentifiziert', 401);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return err('Ungultiger JSON-Body');
  }

  const table = tableName(body.table);
  if (!table) return err(`Unbekannte Tabelle: ${body.table}`);
  if (!canRead(table, session)) return err('Keine Berechtigung', 403);

  const { action, orderBy } = body;

  try {
    // Nur Lesen, wenn Testphase/Abo abgelaufen ist (Abfragen bleiben erlaubt).
    if (WRITE_ACTIONS.has(String(action))) await assertWritable(session.companyId);
    return await withTenant(session.companyId, async db => {
      switch (action) {
        case 'query': {
          const requested = normalizeFilters(table, body.filters);
          const filters = scopedFilters(table, requested, session);
          assertReadableFilters(table, requested, session, filters);
          const conditions = filterConditions(table, filters);
          let query = db`SELECT ${selectFragment(table, body.select, session, filters)} FROM ${db(table)}`;

          if (conditions.length > 0) {
            query = db`${query} WHERE ${conditions.reduce((a, b) => db`${a} AND ${b}`)}`;
          }
          if (orderBy) {
            assertReadableColumn(table, orderBy.column, session, filters);
            const dir = orderBy.ascending === false ? db`DESC` : db`ASC`;
            query = db`${query} ORDER BY ${db(orderBy.column)} ${dir}`;
          }

          const rows = await query;
          return NextResponse.json({ data: rows });
        }

        case 'tracking_assignments': {
          // This action always reads job_assignments, whatever `table` the client
          // named, so it must be gated on that table's permission.
          if (!canRead('job_assignments', session)) return err('Keine Berechtigung', 403);
          const today = typeof body.today === 'string' ? body.today : null;
          if (!today) return err('today required');

          // team_leads: wer das Team ein-/ausstempelt (Teamleiter-Regel).
          let query = db`
            SELECT a.*,
                   coalesce((SELECT array_agg(u.name ORDER BY u.name) FROM users u
                              WHERE u.company_id = a.company_id
                                AND u.id::text = ANY(a.assigned_worker_ids)
                                AND u.role IN ${db(LEAD_ROLES as unknown as string[])}), '{}') AS team_leads
              FROM job_assignments a
             WHERE company_id = ${session.companyId}
               AND is_plan_published = true
               AND (
                 scheduled_date = ${today}
                 OR (scheduled_date < ${today} AND status != 'COMPLETED')
               )
               -- Dauerplan: nicht begonnene alte Besuche ausblenden, sobald der nächste da ist –
               -- sonst sammelt sich beim Mitarbeiter jede ausgelassene Woche an.
               AND NOT (
                 a.plan_id IS NOT NULL AND a.scheduled_date < ${today} AND a.status = 'PENDING'
                 AND EXISTS (SELECT 1 FROM job_assignments n
                              WHERE n.company_id = a.company_id AND n.plan_id = a.plan_id AND n.is_plan_published
                                AND n.scheduled_date > a.scheduled_date AND n.scheduled_date <= ${today})
               )
          `;

          const requestedWorkerId = typeof body.workerId === 'string' ? body.workerId : null;
          const workerId = roleOf(session) === 'WORKER' ? session.userId : requestedWorkerId;
          if (workerId) {
            query = db`${query} AND assigned_worker_ids @> ARRAY[${workerId}]::text[]`;
          }

          const rows = await query;
          return NextResponse.json({ data: rows });
        }

        case 'query_range': {
          const requested = normalizeFilters(table, body.filters);
          const filters = scopedFilters(table, requested, session);
          assertReadableFilters(table, requested, session, filters);
          const rangeFilters: Array<{ column: string; gte?: string; lte?: string }> = body.rangeFilters ?? [];
          const conditions = filterConditions(table, filters);

          if (!Array.isArray(rangeFilters)) throw new Error('rangeFilters must be an array');
          for (const range of rangeFilters) {
            assertReadableColumn(table, range.column, session, filters);
            if (range.gte !== undefined) conditions.push(db`${db(range.column)} >= ${range.gte}`);
            if (range.lte !== undefined) conditions.push(db`${db(range.column)} <= ${range.lte}`);
          }

          let query = db`SELECT ${selectFragment(table, body.select, session, filters)} FROM ${db(table)}`;
          if (conditions.length > 0) {
            query = db`${query} WHERE ${conditions.reduce((a, b) => db`${a} AND ${b}`)}`;
          }
          if (orderBy) {
            assertReadableColumn(table, orderBy.column, session, filters);
            const dir = orderBy.ascending === false ? db`DESC` : db`ASC`;
            query = db`${query} ORDER BY ${db(orderBy.column)} ${dir}`;
          }

          const rows = await query;
          return NextResponse.json({ data: rows });
        }

        case 'query_contains': {
          const column = String(body.column ?? '');
          const requested = normalizeFilters(table, body.extraFilters);
          const filters = scopedFilters(table, requested, session);
          assertReadableColumn(table, column, session, filters);
          assertReadableFilters(table, requested, session, filters);

          let query = db`SELECT ${selectFragment(table, body.select, session, filters)} FROM ${db(table)} WHERE ${db(column)} @> ${db.array([body.value])}`;
          const conditions = filterConditions(table, filters);
          if (conditions.length > 0) {
            query = db`${query} AND ${conditions.reduce((a, b) => db`${a} AND ${b}`)}`;
          }
          if (orderBy) {
            assertReadableColumn(table, orderBy.column, session, filters);
            const dir = orderBy.ascending === false ? db`DESC` : db`ASC`;
            query = db`${query} ORDER BY ${db(orderBy.column)} ${dir}`;
          }

          const rows = await query;
          return NextResponse.json({ data: rows });
        }

        case 'insert': {
          if (!canWrite(table, action, body.data, session)) return err('Keine Berechtigung', 403);
          const rows = sanitizeRows(table, body.data, session);
          if (table === 'time_entries') {
            assertTimeEntryStatusAllowed(rows, session);
            await assertMayRecordTime(db, session, rows.map(row => row.job_assignment_id as string | null));
            rows.forEach(row => normalizeTimeEntryRow(row));
          }
          if (table === 'users') {
            assertRoleAssignment(rows, session);
            normalizeContractFields(rows, [typeof body.filters?.id === 'string' ? body.filters.id : null], session.userId);
          }
          if (table === 'work_log_entries') await externalizeWorkLogMedia(db, rows, session);
          const beforeInsert = table === 'job_assignments'
            ? await snapshotAssignments(db, session.companyId, rows.map(r => String(r.id ?? '')))
            : null;
          const inserted = await db`INSERT INTO ${db(table)} ${db(rows)} RETURNING *`;
          if (table === 'users') await assertSeatLimit(db, session.companyId);
          if (beforeInsert) await assertAssignmentStaffEmployed(db, session.companyId, beforeInsert, inserted.map(r => r.id as string));
          if (beforeInsert) await notifyAssignmentChanges(db, session.companyId, beforeInsert, inserted.map(r => r.id as string), session.userId);
          return NextResponse.json({ data: inserted });
        }

        case 'upsert': {
          if (!canWrite(table, action, body.data, session)) return err('Keine Berechtigung', 403);
          const rows = sanitizeRows(table, body.data, session);
          if (table === 'time_entries') {
            assertTimeEntryStatusAllowed(rows, session);
            await assertMayRecordTime(db, session, rows.map(row => row.job_assignment_id as string | null));
            await assertTimeEntriesUnlocked(db, session, null, rows.map(row => String(row.id ?? '')).filter(Boolean));
            rows.forEach(row => normalizeTimeEntryRow(row));
          }
          if (table === 'users') {
            assertRoleAssignment(rows, session);
            normalizeContractFields(rows, [typeof body.filters?.id === 'string' ? body.filters.id : null], session.userId);
          }
          if (table === 'work_log_entries') await externalizeWorkLogMedia(db, rows, session);
          const updateColumns = Object.keys(rows[0]).filter(key => key !== 'id');
          // Scope the conflict update so a client can never overwrite (and thereby
          // take over) a row that belongs to a different company.
          const scopeColumn = table === 'companies' ? 'id' : 'company_id';
          // Workers may only overwrite their own rows; without this a worker could
          // upsert a colleague's time entry id and take the entry over.
          const ownRowsOnly = roleOf(session) === 'WORKER' && EMPLOYEE_SCOPED_TABLES.has(table)
            ? db`AND ${db(table)}.employee_id = ${session.userId}`
            : db``;
          const beforeUpsert = table === 'job_assignments'
            ? await snapshotAssignments(db, session.companyId, rows.map(r => String(r.id ?? '')))
            : null;
          // Jede vorhandene Zeile bekommt IHRE Werte (EXCLUDED), nicht die der ersten Zeile.
          // Vorher: SET col = <Wert aus rows[0]> → beim erneuten Laden des Masterplans
          // wurden alle Objekte mit den Daten von Objekt #01 überschrieben.
          if (!updateColumns.length) return err('upsert requires at least one column besides id');
          const setList = updateColumns
            .map(col => db`${db(col)} = EXCLUDED.${db(col)}`)
            .reduce((acc, part) => db`${acc}, ${part}`);
          const upserted = await db`
            INSERT INTO ${db(table)} ${db(rows)}
            ON CONFLICT (id) DO UPDATE SET ${setList}
            WHERE ${db(table)}.${db(scopeColumn)} = ${session.companyId}
            ${ownRowsOnly}
            ${table === 'users' ? db`AND ${db(table)}.role <> 'CLIENT'` : db``}
            RETURNING *
          `;
          if (table === 'users') await assertSeatLimit(db, session.companyId);
          if (beforeUpsert) await assertAssignmentStaffEmployed(db, session.companyId, beforeUpsert, upserted.map(r => r.id as string));
          if (table === 'users' && rows.some(r => r.contract_end)) {
            await removeFromAssignmentsAfterExit(db, session.companyId, upserted.map(r => String(r.id)));
          }
          if (beforeUpsert) await notifyAssignmentChanges(db, session.companyId, beforeUpsert, upserted.map(r => r.id as string), session.userId);
          return NextResponse.json({ data: upserted });
        }

        case 'update': {
          if (!canWrite(table, action, body.data, session)) return err('Keine Berechtigung', 403);
          const filters = scopedFilters(table, normalizeFilters(table, body.filters), session);
          if (table === 'users' && !hasPermission(session, 'users.update')) {
            filters.id = session.userId;
          }
          if (Object.keys(filters).length === 0) return err('update requires at least one filter');
          if (table === 'job_assignments' && !hasPermission(session, 'assignments.manage')) {
            await assertAssignedJobAccess(db, filters, session);
          }
          const rows = sanitizeRows(table, body.data, session);
          if (table === 'users') {
            assertRoleAssignment(rows, session);
            normalizeContractFields(rows, [typeof body.filters?.id === 'string' ? body.filters.id : null], session.userId);
          }
          if (table === 'time_entries') {
            assertTimeEntryStatusAllowed(rows, session);
            const target = await db`
              SELECT DISTINCT job_assignment_id FROM time_entries
               WHERE ${filterConditions(table, filters).reduce((a, b) => db`${a} AND ${b}`)}
            `;
            await assertMayRecordTime(db, session, target.map(r => r.job_assignment_id as string | null));
            await assertTimeEntriesUnlocked(db, session, filterConditions(table, filters).reduce((a, b) => db`${a} AND ${b}`));
            const id = filters.id;
            let existing: { clock_in_datetime?: string | null; clock_out_datetime?: string | null } | undefined;
            if (typeof id === 'string') {
              const existingRows = await db`
                SELECT clock_in_datetime, clock_out_datetime
                  FROM time_entries
                 WHERE id = ${id}
                   AND company_id = ${session.companyId}
                 LIMIT 1
              `;
              existing = existingRows[0];
            }
            rows.forEach(row => normalizeTimeEntryRow(row, existing));
          }
          if (table === 'work_log_entries') await externalizeWorkLogMedia(db, rows, session);
          const conditions = filterConditions(table, filters);
          const whereClause = conditions.reduce((a, b) => db`${a} AND ${b}`);
          const beforeUpdate = table === 'job_assignments'
            ? await snapshotAssignments(db, session.companyId,
                (await db`SELECT id FROM job_assignments WHERE ${whereClause}`).map(r => r.id as string))
            : null;
          // Anfangsbestand des Arbeitszeitkontos: jede Änderung protokollieren (Lohnunterlage).
          const zeitkontoBefore = table === 'users' && 'zeitkonto_start_minutes' in rows[0]
            ? new Map((await db`SELECT id::text AS id, zeitkonto_start_minutes FROM users WHERE ${whereClause}`)
                .map(r => [r.id as string, Number(r.zeitkonto_start_minutes)]))
            : null;
          const updated = await db`
            UPDATE ${db(table)} SET ${db(rows[0])} WHERE ${whereClause} RETURNING *
          `;
          if (zeitkontoBefore) {
            for (const r of updated) {
              const old = zeitkontoBefore.get(String(r.id));
              if (old !== Number(r.zeitkonto_start_minutes)) {
                // Ab dem Erfassungstag läuft die 12-Monats-Frist des Anfangsbestands.
                await db`UPDATE users SET zeitkonto_start_date = (now() AT TIME ZONE 'Europe/Berlin')::date WHERE id = ${r.id}`;
                await writeAuditLog({
                  session, action: 'payroll.zeitkonto_start', entityType: 'users', entityId: String(r.id),
                  oldValue: { minutes: old ?? null }, newValue: { minutes: Number(r.zeitkonto_start_minutes) },
                });
              }
            }
          }
          // Rolle/Ein-/Austritt geändert → Paketgröße noch eingehalten?
          if (table === 'users') await assertSeatLimit(db, session.companyId);
          if (beforeUpdate) await assertAssignmentStaffEmployed(db, session.companyId, beforeUpdate, updated.map(r => r.id as string));
          if (table === 'users' && rows[0]?.contract_end) {
            await removeFromAssignmentsAfterExit(db, session.companyId, updated.map(r => String(r.id)));
          }
          if (beforeUpdate) await notifyAssignmentChanges(db, session.companyId, beforeUpdate, updated.map(r => r.id as string), session.userId);
          return NextResponse.json({ data: updated });
        }

        case 'delete': {
          if (!canWrite(table, action, body.data, session)) return err('Keine Berechtigung', 403);
          const filters = scopedFilters(table, normalizeFilters(table, body.filters), session);
          if (Object.keys(filters).length === 0) return err('delete requires at least one filter');
          const conditions = filterConditions(table, filters);
          const whereClause = conditions.reduce((a, b) => db`${a} AND ${b}`);
          const beforeDelete = table === 'job_assignments'
            ? await snapshotAssignments(db, session.companyId,
                (await db`SELECT id FROM job_assignments WHERE ${whereClause}`).map(r => r.id as string))
            : null;
          if (table === 'time_entries') await assertTimeEntriesUnlocked(db, session, whereClause);
          if (table === 'users') {
            const targets = (await db`SELECT id::text AS id FROM users WHERE ${whereClause}`).map(r => r.id as string);
            if (targets.includes(session.userId)) throw new EmploymentError('Das eigene Konto kann nicht gelöscht werden.');
            await assertNoEmployeeHistory(db, session.companyId, targets);
          }
          if (table === 'job_sites') {
            const sites = (await db`SELECT id FROM job_sites WHERE ${whereClause}`).map(r => r.id as string);
            // Dauerpläne enden samt künftiger Einsätze; was danach noch übrig ist, ist Verlauf.
            // Alles läuft in einer Transaktion – schlägt die Prüfung fehl, bleiben die Pläne erhalten.
            await endPlansOfSites(db, session.companyId, sites, session.userId);
            await assertNoSiteHistory(db, session.companyId, sites);
          }
          await db`DELETE FROM ${db(table)} WHERE ${whereClause}`;
          if (beforeDelete) await notifyAssignmentChanges(db, session.companyId, beforeDelete, [], session.userId);
          return NextResponse.json({ data: null });
        }

        default:
          return err(`Unbekannte Aktion: ${action}`);
      }
    });
  } catch (e: any) {
    const safeError = safeDataError(e);
    console.error(`[api/data] ${action} ${table}:`, e?.message ?? e);
    return NextResponse.json({ error: safeError.message }, { status: safeError.status });
  }
}
