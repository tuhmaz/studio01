/**
 * Übersetzte PAP-Programme (ohne Datenbank, auch in reinen Unit-Tests nutzbar).
 */
import { BUNDLED_PAPS } from './bundled';
import { loadPap, type PapProgram } from './interpreter';

export type PapSource = 'bundled' | 'bmf' | 'upload';

export interface ResolvedPap {
  program: PapProgram;
  source: PapSource;
  sha256: string;
  stand: string | null;
}

const cache = new Map<string, PapProgram>();

/** Übersetzt einmal je Fassung (Schlüssel: SHA-256 des XML). */
export function compilePap(sha: string, xml: string): PapProgram {
  let p = cache.get(sha);
  if (!p) {
    p = loadPap(xml);
    cache.set(sha, p);
  }
  return p;
}

export function bundledPap(year: number): ResolvedPap | null {
  const b = BUNDLED_PAPS[year];
  if (!b) return null;
  const program = compilePap(b.sha256, b.xml);
  return { program, source: 'bundled', sha256: b.sha256, stand: program.stand };
}

/** Eingaben, die dieser Jahrgang nicht kennt, weglassen (z. B. ALV erst ab 2026). */
export function runKnown(program: PapProgram, inputs: Record<string, number>) {
  const known = new Set(program.inputs.map(i => i.name));
  return program.run(Object.fromEntries(Object.entries(inputs).filter(([k]) => known.has(k))));
}
