/**
 * Beschäftigungszeitraum eines Mitarbeiters (Ein- und Austritt).
 * Beschäftigt ist, wer am Tag X zwischen contract_start und contract_end
 * (jeweils einschließlich) liegt; leere Grenzen sind offen.
 * Gemeinsam für Browser und Server, Datumswerte als YYYY-MM-DD.
 */
export interface EmploymentDates {
  contract_start?: string | Date | null;
  contract_end?: string | Date | null;
}

export const EXIT_REASONS = [
  'Kündigung durch Arbeitgeber',
  'Kündigung durch Arbeitnehmer',
  'Aufhebungsvertrag',
  'Befristung abgelaufen',
  'Rente',
  'Sonstiges',
] as const;

export function dateOnly(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(value);
  }
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

export function berlinDate(at = new Date()): string {
  return dateOnly(at)!;
}

export function isEmployedOn(user: EmploymentDates, date: string): boolean {
  const start = dateOnly(user.contract_start);
  const end = dateOnly(user.contract_end);
  return (!start || start <= date) && (!end || end >= date);
}

/** Beschäftigt in irgendeinem Teil des Zeitraums [from, to] (z. B. Lohnmonat). */
export function isEmployedDuring(user: EmploymentDates, from: string, to: string): boolean {
  const start = dateOnly(user.contract_start);
  const end = dateOnly(user.contract_end);
  return (!start || start <= to) && (!end || end >= from);
}

export type EmploymentStatus = 'active' | 'leaving' | 'ended' | 'upcoming';

/** active · leaving (Austritt steht fest) · ended (ausgeschieden) · upcoming (Eintritt in der Zukunft) */
export function employmentStatus(user: EmploymentDates, today = berlinDate()): EmploymentStatus {
  const start = dateOnly(user.contract_start);
  const end = dateOnly(user.contract_end);
  if (end && end < today) return 'ended';
  if (start && start > today) return 'upcoming';
  if (end) return 'leaving';
  return 'active';
}

export const fmtDate = (value: string | Date | null | undefined) => {
  const d = dateOnly(value);
  return d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '';
};
