/** Beschäftigt am Tag X (Ein-/Austritt, jeweils einschließlich; leer = offen). Wie src/lib/employment.ts im Web. */
export function isEmployedOn(user: { contract_start?: string | null; contract_end?: string | null }, date: string): boolean {
  const start = user.contract_start ? String(user.contract_start).slice(0, 10) : null;
  const end = user.contract_end ? String(user.contract_end).slice(0, 10) : null;
  return (!start || start <= date) && (!end || end >= date);
}
