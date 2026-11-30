/**
 * Welcher Lohnsteuer-PAP gilt für ein Jahr – und wie neue Fassungen ohne
 * Deployment in die Anwendung kommen.
 *
 *  - Mitgeliefert: src/lib/payroll/pap/xml (gebündelt in bundled.ts).
 *  - Nachgeladen: Tabelle tax_programs – automatisch vom BMF abgerufen
 *    (Cron, ab Oktober auch das Folgejahr) oder vom Plattformbetreiber
 *    hochgeladen. Jede Fassung wird beim Import vollständig übersetzt, mit
 *    Plausibilitätsfällen gerechnet und – wenn erreichbar – gegen die
 *    externe Schnittstelle des BMF-Steuerrechners geprüft.
 *
 * Gelten mehrere aktive Fassungen für ein Jahr, gewinnt die mit dem jüngsten
 * „Stand“ (so ersetzt ein geänderter PAP im laufenden Jahr den alten).
 */
import { createHash } from 'node:crypto';
import { systemSql, type Db } from '@/lib/db';
import { BUNDLED_PAPS } from './bundled';
import { PapError, loadPap, type PapProgram } from './interpreter';
import { bundledPap, compilePap, runKnown, type PapSource, type ResolvedPap } from './programs';

export { bundledPap, runKnown, type PapSource, type ResolvedPap };

export interface PapVerification {
  at: string;
  checked: number;
  matched: number;
  mismatches?: string[];
  error?: string;
}

export const normalizePapXml = (xml: string) => xml.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** „2025-10-23 12:40“ – lexikografisch vergleichbar; fehlend = ältester. */
const standKey = (s: string | null) => s ?? '';

export async function resolvePap(year: number, db: Db = systemSql): Promise<ResolvedPap | null> {
  const rows = await db`
    SELECT sha256, stand, source, xml FROM tax_programs WHERE year = ${year} AND active ORDER BY created_at DESC
  `;
  let best = bundledPap(year);
  for (const r of rows) {
    if (best && standKey(r.stand as string | null) < standKey(best.stand)) continue;
    if (best && standKey(r.stand as string | null) === standKey(best.stand) && best.source !== 'bundled') continue;
    try {
      const program = compilePap(r.sha256 as string, r.xml as string);
      best = { program, source: r.source as PapSource, sha256: r.sha256 as string, stand: program.stand };
    } catch (error) {
      // Sollte nie passieren (beim Import geprüft) – dann lieber die mitgelieferte Fassung.
      console.error('[pap] gespeicherte Fassung unbrauchbar', r.sha256, error);
    }
  }
  return best;
}

/* ------------------------------------------------------------ Prüfung */

/** Fälle für Plausibilität und BMF-Vergleich: alle Steuerklassen, typische Monatslöhne. */
export const CHECK_CASES: Record<string, number>[] = [
  { LZZ: 2, RE4: 0, STKL: 1 },
  { LZZ: 2, RE4: 60_300, STKL: 1 },
  { LZZ: 2, RE4: 150_000, STKL: 1, KVZ: 2.9, PVZ: 1 },
  { LZZ: 2, RE4: 300_000, STKL: 1, KVZ: 2.9 },
  { LZZ: 2, RE4: 450_000, STKL: 3, KVZ: 2.5, ZKF: 2, R: 1 },
  { LZZ: 2, RE4: 450_000, STKL: 4, KVZ: 2.9, ZKF: 1 },
  { LZZ: 2, RE4: 250_000, STKL: 5, KVZ: 2.9 },
  { LZZ: 2, RE4: 120_000, STKL: 6, KVZ: 2.9 },
  { LZZ: 2, RE4: 850_000, STKL: 2, KVZ: 1.9, ZKF: 1, R: 1, PVA: 1 },
  { LZZ: 2, RE4: 1_200_000, STKL: 1, PKV: 1, PKPV: 60_000, PKPVAGZ: 30_000 },
  { LZZ: 4, RE4: 9_000, STKL: 1, KVZ: 2.9 },
  { LZZ: 1, RE4: 6_000_000, STKL: 1, KVZ: 2.9, PVS: 1 },
];

/** Plausibilität: rechnet ohne Fehler, Steuer ≥ 0, steigt mit dem Lohn. Wirft PapError. */
export function sanityCheck(program: PapProgram): void {
  const known = new Set(program.inputs.map(i => i.name));
  for (const req of ['LZZ', 'RE4', 'STKL', 'KVZ', 'PVZ', 'PVS', 'PVA', 'PKV', 'PKPV', 'R', 'ZKF']) {
    if (!known.has(req)) throw new PapError(`Eingabe ${req} fehlt – die Abrechnung kann diesen PAP nicht verwenden.`);
  }
  const outs = new Set(program.outputs.map(o => o.name));
  for (const req of ['LSTLZZ', 'SOLZLZZ', 'BK']) {
    if (!outs.has(req)) throw new PapError(`Ausgabe ${req} fehlt – die Abrechnung kann diesen PAP nicht verwenden.`);
  }
  for (const c of CHECK_CASES) {
    const r = runKnown(program, c);
    for (const k of ['LSTLZZ', 'SOLZLZZ', 'BK']) {
      if (!Number.isInteger(r[k]) || r[k] < 0) throw new PapError(`Unplausibles Ergebnis ${k}=${r[k]} für ${JSON.stringify(c)}`);
    }
  }
  if (runKnown(program, { LZZ: 2, RE4: 0, STKL: 1 }).LSTLZZ !== 0) throw new PapError('Lohnsteuer auf 0 € ist nicht 0.');
  for (const stkl of [1, 3, 6]) {
    let prev = -1;
    for (let re4 = 0; re4 <= 2_000_000; re4 += 25_000) {
      const t = runKnown(program, { LZZ: 2, RE4: re4, STKL: stkl, KVZ: 2.9 }).LSTLZZ;
      if (t < prev) throw new PapError(`Lohnsteuer fällt bei steigendem Lohn (StKl ${stkl}, ${re4 / 100} €).`);
      prev = t;
    }
  }
}

const BMF_INTERFACE = (year: number) =>
  process.env.PAP_BMF_INTERFACE_URL?.replace('{year}', String(year))
  ?? `https://www.bmf-steuerrechner.de/interface/${year}Version1.xhtml?code=LSt${year}ext`;

/**
 * Gegenprobe mit der externen Programmierschnittstelle des BMF-Steuerrechners
 * (zur Qualitätssicherung eigener Programme gedacht). Netzfehler → error, kein Wurf.
 */
export async function verifyAgainstBmf(program: PapProgram, fetchImpl: typeof fetch = fetch): Promise<PapVerification> {
  const result: PapVerification = { at: new Date().toISOString(), checked: 0, matched: 0, mismatches: [] };
  try {
    for (const c of CHECK_CASES) {
      const known = Object.fromEntries(Object.entries(c).filter(([k]) => program.inputs.some(i => i.name === k)));
      const query = new globalThis.URLSearchParams(Object.entries(known).map(([k, v]) => [k, String(v)]));
      const res = await fetchImpl(`${BMF_INTERFACE(program.year)}&${query}`, { signal: globalThis.AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`BMF-Schnittstelle antwortet ${res.status}`);
      const body = await res.text();
      const expected: Record<string, number> = {};
      for (const m of body.matchAll(/<ausgabe\s+name="([^"]+)"\s+value="([^"]*)"/g)) expected[m[1]] = Number(m[2]);
      if (expected.LSTLZZ === undefined) throw new Error('Antwort der BMF-Schnittstelle ohne LSTLZZ');
      const ours = program.run(known);
      result.checked++;
      const diff = ['LSTLZZ', 'SOLZLZZ', 'BK'].filter(k => expected[k] !== undefined && expected[k] !== ours[k]);
      if (diff.length) result.mismatches!.push(`${JSON.stringify(known)}: ${diff.map(k => `${k} ${ours[k]}≠${expected[k]}`).join(', ')}`);
      else result.matched++;
    }
  } catch (error) {
    result.error = (error as Error).message;
  }
  if (!result.mismatches!.length) delete result.mismatches;
  return result;
}

export const verificationPassed = (v: PapVerification | null | undefined) =>
  !!v && !v.error && v.checked > 0 && v.matched === v.checked;

/* ------------------------------------------------------------ Import */

export class PapImportError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export interface ImportResult {
  id: string;
  year: number;
  stand: string | null;
  sha256: string;
  active: boolean;
  duplicate: boolean;
  verification: PapVerification | null;
}

/**
 * Neue Fassung übernehmen. Aktiv wird sie, wenn die BMF-Gegenprobe bestanden
 * ist – oder der Betreiber sie ausdrücklich freigibt (activate: true).
 */
export async function importPap(
  xmlRaw: string,
  opts: { source: 'bmf' | 'upload'; by: string; activate?: boolean; verify?: boolean; fetchImpl?: typeof fetch; expectYear?: number },
): Promise<ImportResult> {
  const xml = normalizePapXml(xmlRaw);
  const sha = sha256(xml);
  let program: PapProgram;
  try {
    program = loadPap(xml);
    sanityCheck(program);
  } catch (error) {
    throw new PapImportError(`Die Datei ist kein verwendbarer Lohnsteuer-PAP: ${(error as Error).message}`);
  }
  if (opts.expectYear && program.year !== opts.expectYear) {
    throw new PapImportError(`Die Datei ist der PAP ${program.year}, erwartet war ${opts.expectYear}.`);
  }
  if (BUNDLED_PAPS[program.year]?.sha256 === sha) {
    return { id: 'bundled', year: program.year, stand: program.stand, sha256: sha, active: true, duplicate: true, verification: null };
  }
  const [existing] = await systemSql`SELECT id, active, verification FROM tax_programs WHERE sha256 = ${sha}`;
  if (existing) {
    if (opts.activate && !existing.active) {
      await systemSql`UPDATE tax_programs SET active = TRUE, activated_at = NOW() WHERE id = ${existing.id}`;
    }
    return {
      id: existing.id as string, year: program.year, stand: program.stand, sha256: sha,
      active: !!existing.active || !!opts.activate, duplicate: true, verification: existing.verification as PapVerification | null,
    };
  }
  const verification = opts.verify === false ? null : await verifyAgainstBmf(program, opts.fetchImpl);
  // Bei Abweichung oder ohne Gegenprobe: speichern (zur Ansicht), aber erst nach Freigabe verwenden.
  const active = !!opts.activate || verificationPassed(verification);
  const [row] = await systemSql`
    INSERT INTO tax_programs (year, sha256, stand, xml, source, active, verification, created_by, activated_at)
    VALUES (${program.year}, ${sha}, ${program.stand}, ${xml}, ${opts.source}, ${active},
            ${verification ? systemSql.json(verification as never) : null}, ${opts.by}, ${active ? new Date() : null})
    RETURNING id
  `;
  return { id: row.id as string, year: program.year, stand: program.stand, sha256: sha, active, duplicate: false, verification };
}

export async function setPapActive(id: string, active: boolean): Promise<void> {
  const [row] = await systemSql`
    UPDATE tax_programs SET active = ${active}, activated_at = CASE WHEN ${active} THEN NOW() ELSE activated_at END
     WHERE id = ${id} RETURNING id
  `;
  if (!row) throw new PapImportError('PAP-Fassung nicht gefunden', 404);
}

const BMF_XML = (year: number) =>
  process.env.PAP_BMF_XML_URL?.replace('{year}', String(year))
  ?? `https://www.bmf-steuerrechner.de/javax.faces.resource/daten/xmls/Lohnsteuer${year}.xml.xhtml`;

/** XML vom BMF holen; null, wenn es den Jahrgang dort (noch) nicht gibt. */
export async function fetchPapFromBmf(year: number, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const res = await fetchImpl(BMF_XML(year), { signal: globalThis.AbortSignal.timeout(30_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`BMF antwortet ${res.status}`);
  const text = await res.text();
  if (!/<PAP\s/.test(text)) return null; // z. B. Fehlerseite statt XML
  return text;
}
