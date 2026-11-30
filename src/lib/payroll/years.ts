/**
 * Ist ein Abrechnungsjahr startklar?
 *
 *  - rechenbar:     SV-Rechenwerte hinterlegt (params.ts) und ein Lohnsteuer-PAP
 *                   vorhanden (mitgeliefert oder nachgeladen).
 *  - abschließbar:  zusätzlich keine vorläufigen Werte – oder der
 *                   Plattformbetreiber hat sie nach der Verkündung bestätigt.
 */
import { systemSql, type Db } from '@/lib/db';
import { appUrl, mailEnabled, papUpdateMail, sendMail } from '@/lib/mail';
import { platformAdminEmails } from '@/lib/platform';
import { paramYears, paramsFingerprint, payrollParams, PayrollYearUnsupportedError } from './params';
import { BUNDLED_PAPS } from './pap/bundled';
import {
  PapImportError, fetchPapFromBmf, importPap, resolvePap, sha256, verificationPassed,
  type PapSource, type PapVerification, type ResolvedPap,
} from './pap/registry';

export interface PayrollYearStatus {
  year: number;
  hasParams: boolean;
  /** Minijob-Grenze des Jahres (Anzeige) */
  minijobGrenze: number | null;
  provisional: { field: string; note: string }[];
  confirmed: { by: string; at: string } | null;
  pap: { source: PapSource; stand: string | null; sha256: string } | null;
  /** Entwürfe rechnen möglich */
  ready: boolean;
  /** Abschließen möglich */
  finalizable: boolean;
  /** Was fehlt – für die Anzeige. */
  missing: string[];
}

function paramsHash(year: number): string | null {
  try {
    return sha256(paramsFingerprint(payrollParams(year)));
  } catch {
    return null;
  }
}

export async function payrollYearStatus(year: number, db: Db = systemSql, resolved?: ResolvedPap | null): Promise<PayrollYearStatus> {
  const hash = paramsHash(year);
  const params = hash ? payrollParams(year) : null;
  const pap = resolved === undefined ? await resolvePap(year, db) : resolved;
  const [conf] = await db`SELECT params_hash, confirmed_by, confirmed_at FROM payroll_year_confirmations WHERE year = ${year}`;
  // Eine Freigabe gilt nur für genau die bestätigten Werte.
  const confirmed = conf && conf.params_hash === hash
    ? { by: conf.confirmed_by as string, at: new Date(conf.confirmed_at).toISOString() }
    : null;
  const provisional = Object.entries(params?.provisional ?? {}).map(([field, note]) => ({ field, note }));
  const missing: string[] = [];
  if (!params) missing.push(`Sozialversicherungs-Rechenwerte ${year}`);
  if (!pap) missing.push(`Lohnsteuer-Programmablaufplan ${year} des BMF`);
  if (provisional.length && !confirmed) missing.push(...provisional.map(p => `Bestätigung: ${p.note}`));
  const ready = !!params && !!pap;
  return {
    year,
    hasParams: !!params,
    minijobGrenze: params?.minijobGrenze ?? null,
    provisional,
    confirmed,
    pap: pap ? { source: pap.source, stand: pap.stand, sha256: pap.sha256 } : null,
    ready,
    finalizable: ready && (!provisional.length || !!confirmed),
    missing,
  };
}

/** Für die Abrechnung: PAP des Jahres oder ein verständlicher Fehler. */
export async function requirePap(year: number, db: Db = systemSql): Promise<ResolvedPap> {
  payrollParams(year); // wirft, wenn SV-Werte fehlen
  const pap = await resolvePap(year, db);
  if (!pap) {
    throw new PayrollYearUnsupportedError(
      year,
      `Für ${year} liegt der amtliche Lohnsteuer-Programmablaufplan des BMF noch nicht vor. ` +
      'Er wird automatisch übernommen, sobald das BMF ihn veröffentlicht.',
    );
  }
  return pap;
}

/** Alle Jahre, zu denen es irgendetwas gibt – für die Plattform-Seite. */
export async function payrollYearsOverview(): Promise<(PayrollYearStatus & {
  programs: { id: string; stand: string | null; source: string; active: boolean; createdAt: string; createdBy: string | null; verification: PapVerification | null }[];
})[]> {
  const stored = await systemSql`
    SELECT id, year, stand, source, active, created_at, created_by, verification
      FROM tax_programs ORDER BY year DESC, created_at DESC
  `;
  const years = new Set<number>([...paramYears(), ...Object.keys(BUNDLED_PAPS).map(Number), ...stored.map(r => Number(r.year))]);
  const current = new Date().getFullYear();
  const out = [];
  for (const year of [...years].filter(y => y >= current - 1).sort((a, b) => b - a)) {
    out.push({
      ...(await payrollYearStatus(year)),
      programs: stored.filter(r => Number(r.year) === year).map(r => ({
        id: r.id as string, stand: r.stand as string | null, source: r.source as string, active: !!r.active,
        createdAt: new Date(r.created_at).toISOString(), createdBy: r.created_by as string | null,
        verification: r.verification as PapVerification | null,
      })),
    });
  }
  return out;
}

export async function confirmPayrollYear(year: number, by: string): Promise<void> {
  const hash = paramsHash(year);
  if (!hash) throw new PapImportError(`Für ${year} sind keine Rechenwerte hinterlegt.`, 404);
  await systemSql`
    INSERT INTO payroll_year_confirmations (year, params_hash, confirmed_by)
    VALUES (${year}, ${hash}, ${by})
    ON CONFLICT (year) DO UPDATE SET params_hash = EXCLUDED.params_hash, confirmed_by = EXCLUDED.confirmed_by, confirmed_at = NOW()
  `;
}

export async function revokePayrollYear(year: number): Promise<void> {
  await systemSql`DELETE FROM payroll_year_confirmations WHERE year = ${year}`;
}

/**
 * Neue PAP-Fassungen beim BMF suchen: das laufende Jahr (geänderter PAP) und
 * ab Oktober das Folgejahr. Bekannte Fassungen werden übersprungen.
 */
export async function autoUpdatePaps(now = new Date(), fetchImpl: typeof fetch = fetch) {
  if (process.env.PAP_AUTO_FETCH === 'false') return { skipped: true as const };
  const year = now.getFullYear();
  const years = now.getMonth() >= 9 ? [year, year + 1] : [year];
  const found: { year: number; stand: string | null; active: boolean; duplicate: boolean }[] = [];
  const errors: string[] = [];
  for (const y of years) {
    try {
      const xml = await fetchPapFromBmf(y, fetchImpl);
      if (!xml) continue;
      const r = await importPap(xml, { source: 'bmf', by: 'automatisch (BMF)', fetchImpl, expectYear: y });
      found.push({ year: y, stand: r.stand, active: r.active, duplicate: r.duplicate });
      if (!r.duplicate) await notifyOperators(r.year, r.stand, r.active, r.verification);
    } catch (error) {
      errors.push(`${y}: ${(error as Error).message}`);
    }
  }
  return { found, errors };
}

async function notifyOperators(year: number, stand: string | null, active: boolean, v: PapVerification | null) {
  const base = appUrl();
  if (!base || !mailEnabled()) return;
  const detail = v
    ? verificationPassed(v)
      ? `Gegenprobe: ${v.matched} von ${v.checked} Fällen centgenau gleich.`
      : v.error ? `Gegenprobe nicht möglich: ${v.error}` : `Gegenprobe: ${v.matched} von ${v.checked} Fällen gleich. ${(v.mismatches ?? []).slice(0, 3).join(' · ')}`
    : '';
  for (const to of platformAdminEmails()) {
    await sendMail(papUpdateMail({ to, year, stand, active, detail, url: `${base}/plattform` }))
      .catch(error => console.error('[pap] Mail', error));
  }
}

let lastRun = 0;
/** Höchstens alle 12 Stunden – der Cron läuft alle 5 Minuten. */
export async function autoUpdatePapsThrottled() {
  if (Date.now() - lastRun < 12 * 3600_000) return null;
  lastRun = Date.now();
  return autoUpdatePaps();
}
