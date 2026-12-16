import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LohnExportEntry } from './export-lohn';

/** Mit der echten Schrift (breiter als Helvetica) wie im Browser, oder ohne (Text im PDF lesbar). */
function stubFonts(available: boolean) {
  vi.stubGlobal('fetch', async (url: string) => (available
    ? new Response(fs.readFileSync(path.join(process.cwd(), 'public', url)))
    : new Response(null, { status: 404 })));
}

beforeEach(() => {
  vi.resetModules(); // Schrift-Cache leeren
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ADDRESSES = ['Musterstraße 10, 39218 Schönebeck', 'Beispielweg 11, 39218 Schönebeck', 'Testallee 12, 38100 Braunschweig'];

function entries(days: number, sitesPerDay: number): LohnExportEntry[] {
  return Array.from({ length: days }).flatMap((_, i) => {
    const day = new Date(Date.UTC(2026, 9, 21 + i)).toISOString().slice(0, 10);
    return Array.from({ length: sitesPerDay }, (_, k) => ({
      date: `${day}T0${6 + k}:00:00Z`, clockIn: `${day}T0${6 + k}:00:00Z`, clockOut: `${day}T0${7 + k}:00:00Z`,
      workMinutes: 60, siteName: `Musterobjekt ${k + 1}`, siteAddress: ADDRESSES[k], region: 'LR-39',
      isRemote: false, distanceKm: 0, travelBonusMinutes: 0, categories: ['Außenreinigung', 'Rasenmähen'],
    }));
  });
}

async function pages(days: number, sitesPerDay: number) {
  const { buildArbeitszeitnachweis } = await import('./export-lohn');
  const { blob } = await buildArbeitszeitnachweis({
    worker: { id: '1', name: 'Max Mustermann', personalNr: '007', contractType: 'MINIJOB', monthlyTargetHours: 40 },
    entries: entries(days, sitesPerDay), month: 10, year: 2026,
    company: { name: 'Muster GmbH', address: 'Musterweg 1', city: 'Schönebeck' },
  });
  const raw = Buffer.from(await blob.arrayBuffer()).toString('latin1');
  // Seiteninhalte sind unkomprimiert.
  return raw.split('/Type /Page\n').slice(1).map(p => p.slice(0, p.indexOf('endstream')));
}

describe('Arbeitszeitnachweis', () => {
  it.each([0, 1, 20, 21, 22, 23, 24, 25])('%i Arbeitstage mit einem Objekt passen auf eine Seite', async days => {
    stubFonts(true);
    expect(await pages(days, 1)).toHaveLength(1);
  });

  it.each([[20, 2], [23, 2], [27, 2], [31, 2], [23, 3], [31, 3]])(
    '%i Tage mit %i Objekten: Unterschrift nie allein auf der letzten Seite', async (days, sites) => {
      stubFonts(false);
      const all = await pages(days, sites);
      const last = all[all.length - 1];
      expect(last).toContain('Unterschrift Mitarbeiter/in');
      expect(last).toContain('Musterobjekt');
    });

  it('nennt die Sollzeit neben der Differenz', async () => {
    stubFonts(false);
    expect((await pages(5, 1)).join('')).toContain('Differenz zur Sollzeit \\(40:00 Std.\\)');
  });
});
