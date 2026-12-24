/**
 * Keine Bilder von Fremd-Diensten in der App: ein Bild-Link mit Name oder ID
 * eines Mitarbeiters überträgt personenbezogene Daten an Dritte (DSGVO).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const p = join(dir, name);
  return statSync(p).isDirectory() ? files(p) : /\.(tsx?|css)$/.test(name) && !name.includes('.test.') ? [p] : [];
});

describe('Fremd-Bilder', () => {
  it('kein picsum/gravatar/ui-avatars im Code', () => {
    const hits = files(join(process.cwd(), 'src'))
      .filter(f => /picsum\.photos|gravatar\.com|ui-avatars\.com/.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
});
