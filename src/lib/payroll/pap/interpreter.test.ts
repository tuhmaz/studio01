/**
 * Der Interpreter muss die amtlichen PAP-Dateien centgenau so rechnen wie der
 * BMF-Steuerrechner. Die Vergleichswerte (tests/fixtures/pap/bmf-<Jahr>.json)
 * sind Antworten der externen BMF-Schnittstelle (aus dem Projekt
 * canida-software/lohnsteuer, MIT-Lizenz).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PapError, loadPap } from './interpreter';

const xml = (year: number) => readFileSync(join(import.meta.dirname, 'xml', `Lohnsteuer${year}.xml`), 'utf8');
const fixtures = (year: number) =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../../../../tests/fixtures/pap', `bmf-${year}.json`), 'utf8')) as
    { inputs: Record<string, number>; expected: Record<string, number> }[];

describe.each([2025, 2026])('PAP %i', year => {
  const pap = loadPap(xml(year));

  it('liest Kopf, Eingaben und Ausgaben', () => {
    expect(pap.name).toBe(`Lohnsteuer${year}`);
    expect(pap.year).toBe(year);
    expect(pap.stand).toMatch(/^\d{4}-\d{2}-\d{2}/);
    expect(pap.inputs.map(i => i.name)).toEqual(expect.arrayContaining(['LZZ', 'RE4', 'STKL', 'KVZ', 'PVZ', 'R', 'ZKF']));
    expect(pap.outputs.map(o => o.name)).toEqual(expect.arrayContaining(['LSTLZZ', 'SOLZLZZ', 'BK', 'STS']));
  });

  it.runIf(year === 2026)('rechnet alle BMF-Vergleichsfälle centgenau', () => {
    const cases = fixtures(year);
    expect(cases.length).toBeGreaterThan(200);
    const mismatches: string[] = [];
    for (const c of cases) {
      const out = pap.run(c.inputs);
      for (const [k, v] of Object.entries(c.expected)) {
        if (out[k] !== v) mismatches.push(`${JSON.stringify(c.inputs)} ${k}: ${out[k]} ≠ ${v}`);
      }
    }
    expect(mismatches.slice(0, 10)).toEqual([]);
  });
});

describe('Sicherheit und Fehler', () => {
  const wrap = (methods: string, vars = '<INTERNAL name="X" type="BigDecimal" default="BigDecimal.ZERO"/>') => `
    <PAP name="Lohnsteuer2099" version="1.0">
      <VARIABLES><INPUTS><INPUT name="RE4" type="BigDecimal"/></INPUTS>
        <OUTPUTS type="STANDARD"><OUTPUT name="LSTLZZ" type="BigDecimal" default="BigDecimal.ZERO"/></OUTPUTS>
        <INTERNALS>${vars}</INTERNALS></VARIABLES>
      <CONSTANTS/>
      <METHODS><MAIN>${methods}</MAIN></METHODS>
    </PAP>`;

  it('rechnet ein Mini-Programm', () => {
    const p = loadPap(wrap('<EVAL exec="LSTLZZ = RE4.multiply(BigDecimal.valueOf(0.1)).setScale(0, BigDecimal.ROUND_DOWN)"/>'));
    expect(p.run({ RE4: 12345 }).LSTLZZ).toBe(1234);
  });

  it.each([
    ['<EVAL exec="LSTLZZ = RE4.getClass()"/>', /nicht erlaubt/],
    ['<EVAL exec="LSTLZZ = System.exit(0)"/>', /Unbekannter Bezeichner System/],
    ['<EVAL exec="LSTLZZ = RE4; foo()"/>', /Unerwartetes Zeichen/],
    ['<EXECUTE method="NICHTDA"/>', /Unbekannte Methode/],
    ['<EVAL exec="NICHTDA = RE4"/>', /Unbekannte Variable/],
    ['<SCRIPT/>', /Unbekannte Anweisung/],
  ])('lehnt %s ab', (methods, error) => {
    expect(() => loadPap(wrap(methods))).toThrow(error);
  });

  it('verlangt den Namen Lohnsteuer<Jahr>', () => {
    expect(() => loadPap('<PAP name="Evil"><VARIABLES/><METHODS><MAIN/></METHODS></PAP>')).toThrow(PapError);
  });

  it('BigDecimal-Vergleich nur über compareTo', () => {
    const p = loadPap(wrap('<IF expr="RE4 &gt; BigDecimal.ZERO"><THEN/></IF>'));
    expect(() => p.run({ RE4: 1 })).toThrow(/nur für int\/double/);
  });
});

/**
 * Gegenprobe mit einer unabhängigen Umsetzung (npm „lohnsteuerrechner“, von
 * Hand aus demselben PAP übertragen und gegen die BMF-Schnittstelle geprüft):
 * 3.000 Zufallsfälle je Jahr über alle Eingaben, die die Abrechnung nutzt –
 * und einige, die sie (noch) nicht nutzt.
 */
describe.each([2025, 2026])('Gegenprobe %i', year => {
  const pap = loadPap(xml(year));

  it('stimmt in allen Zufallsfällen überein', async () => {
    const { calculate } = await import('lohnsteuerrechner');
    let seed = year;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
    const mismatches: string[] = [];
    for (let n = 0; n < 3000; n++) {
      const stkl = pick([1, 2, 3, 4, 5, 6]);
      const lzz = pick([1, 2, 2, 2, 3, 4]);
      const scale = lzz === 1 ? 12 : lzz === 2 ? 1 : lzz === 3 ? 7 / 30 : 1 / 30;
      const inputs: Record<string, number> = {
        STKL: stkl, LZZ: lzz,
        RE4: Math.round(rnd() ** 2 * 1_500_000 * scale),
        KVZ: pick([0, 1.7, 2.5, 2.9, 3.4]),
        PVZ: pick([0, 1]), PVS: pick([0, 0, 0, 1]), PVA: pick([0, 0, 1, 2, 3, 4]),
        KRV: pick([0, 0, 0, 1]), ALV: pick([0, 0, 1]),
        PKV: pick([0, 0, 0, 0, 1, 2]),
        R: pick([0, 0, 1, 2, 3]),
        ZKF: stkl <= 4 ? pick([0, 0, 0.5, 1, 2, 3.5]) : 0,
        LZZFREIB: pick([0, 0, 0, Math.round(rnd() * 50_000 * scale)]),
        LZZHINZU: pick([0, 0, 0, Math.round(rnd() * 30_000 * scale)]),
      };
      if (inputs.PKV) {
        inputs.PKPV = Math.round(rnd() * 80_000 * scale);
        inputs.PKPVAGZ = Math.round(inputs.PKPV / 2);
      }
      if (rnd() < 0.15) {
        inputs.SONSTB = Math.round(rnd() * 800_000);
        inputs.JRE4 = Math.round(rnd() * 9_000_000);
      }
      if (rnd() < 0.1) {
        inputs.VBEZ = Math.round(inputs.RE4 * rnd());
        inputs.VBEZM = Math.round(rnd() * 300_000);
        inputs.VJAHR = pick([2005, 2015, 2024, year]);
        inputs.ZMVB = pick([1, 6, 12]);
      }
      if (rnd() < 0.1) {
        inputs.ALTER1 = 1;
        inputs.AJAHR = pick([2005, 2010, 2020, year - 1]);
      }
      if (stkl === 4 && rnd() < 0.3) {
        inputs.af = 1;
        inputs.f = pick([0.75, 0.9, 0.999]);
      }
      const known = new Set(pap.inputs.map(i => i.name));
      for (const k of Object.keys(inputs)) if (!known.has(k)) delete inputs[k]; // z. B. ALV erst ab 2026
      const ours = pap.run(inputs);
      const theirs = calculate(year as 2025 | 2026, inputs as never) as unknown as Record<string, number>;
      for (const k of ['LSTLZZ', 'SOLZLZZ', 'BK', 'STS', 'SOLZS', 'BKS', 'VFRB', 'WVFRB']) {
        if (ours[k] !== Number(theirs[k])) mismatches.push(`${JSON.stringify(inputs)} ${k}: ${ours[k]} ≠ ${theirs[k]}`);
      }
    }
    expect(mismatches.slice(0, 5)).toEqual([]);
  });
});

it('gebündelte PAP-Dateien sind aktuell (node scripts/pap-bundle.mjs)', async () => {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['scripts/pap-bundle.mjs', '--check'], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
});
