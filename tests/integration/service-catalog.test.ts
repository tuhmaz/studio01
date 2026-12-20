/** Leistungskatalog je Firma: Laden, Speichern, Rechte und Wirkung auf Checkliste, Nachweis und Import. */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET, PUT } from '@/app/api/services/route';
import { GET as checksGet } from '@/app/api/checks/route';
import { POST as importApi } from '@/app/api/import/route';
import { withTenant } from '@/lib/db';
import { buildLeistungsnachweis } from '@/lib/leistungsnachweis';
import type { Role } from '@/lib/permissions';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;
beforeEach(async () => { fx = await seed(); });

async function request(handler: (r: NextRequest) => Promise<Response>, method: string, path: string, role: Role | null, body?: unknown, company: 'a' | 'b' = 'a') {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (role) headers.authorization = `Bearer ${await tokenFor(fx[company], role)}`;
  const res = await handler(new NextRequest(`http://localhost${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, json: await res.json() };
}
const get = (role: Role | null = 'ADMIN', company: 'a' | 'b' = 'a', query = '') => request(GET, 'GET', `/api/services${query}`, role, undefined, company);
const put = (version: number, items: unknown, role: Role | null = 'ADMIN') => request(PUT, 'PUT', '/api/services', role, { version, items });
const setSite = (services: unknown) => sql`UPDATE job_sites SET services = ${sql.json(services as never)} WHERE id = ${fx.a.jobSiteId}`;
const find = (json: any, code: string) => json.items.find((i: any) => i.code === code);

describe('Laden', () => {
  it('beginnt mit dem Standardkatalog, ohne interne Codes', async () => {
    const { status, json } = await get('WORKER');
    expect(status).toBe(200);
    expect(json.version).toBe(0);
    expect(json.items).toHaveLength(11);
    expect(json.items.every((i: any) => i.standard && !i.hidden)).toBe(true);
    expect(find(json, 'MAENGEL')).toBeUndefined();
    expect(json.usage).toBeUndefined();
  });

  it('nimmt eigene Leistungen eines Objekts auf, abgeschaltete nicht', async () => {
    await setSite({
      custom_treppenhaus: { isActive: true, label: 'Treppenhaus', months: [] },
      custom_alt: { isActive: false, label: 'Alt' },
      Gullis: { isActive: true },
    });
    const { json } = await get();
    expect(find(json, 'custom_treppenhaus')).toMatchObject({ label: 'Treppenhaus', category: 'Eigene Leistung', fromSite: true, standard: false });
    expect(find(json, 'custom_alt')).toBeUndefined();
    expect(json.items).toHaveLength(12);
  });

  it('nur angemeldet; jede Firma sieht nur ihren Katalog', async () => {
    expect((await get(null)).status).toBe(401);
    const { json } = await get();
    await put(0, [{ ...json.items[0], label: 'Nur Firma A' }]);
    expect((await get('ADMIN', 'b')).json.items).toHaveLength(11);
    expect((await get('ADMIN', 'b')).json.items[0].label).toBe('Außengehwege');
  });
});

describe('Speichern', () => {
  it('umbenennen, sortieren, ausblenden, ergänzen, löschen', async () => {
    const { json } = await get();
    const gullis = find(json, 'Gullis');
    const hof = find(json, 'AR_Hof');
    const res = await put(0, [{ ...hof, label: '  Innenhof  ' }, { ...gullis, hidden: true }, { label: 'Fenster putzen', category: 'Glas', color: 'cyan' }]);
    expect(res.status).toBe(200);
    expect(res.json.version).toBe(1);
    expect(res.json.items).toMatchObject([
      { code: 'AR_Hof', label: 'Innenhof', standard: false, hidden: false },
      { code: 'Gullis', label: 'Gullis', standard: true, hidden: true },
      { code: 'custom_fenster_putzen', label: 'Fenster putzen', category: 'Glas', color: 'cyan' },
    ]);
    expect((await get('WORKER')).json.items).toEqual(res.json.items);
    expect(await sql`SELECT action FROM audit_logs WHERE company_id = ${fx.a.id}`).toMatchObject([{ action: 'company.service_catalog_updated' }]);
  });

  it('gleicher Name nach Umbenennung bekommt einen neuen Code', async () => {
    const first = (await put(0, [{ label: 'Fenster' }])).json;
    const second = await put(1, [{ ...first.items[0], label: 'Rahmen' }, { label: 'Fenster' }]);
    expect(second.json.items.map((i: any) => [i.code, i.label])).toEqual([['custom_fenster', 'Rahmen'], ['custom_fenster_2', 'Fenster']]);
  });

  it('Verwendetes lässt sich nur ausblenden', async () => {
    await setSite({ Gullis: { isActive: true, months: [] } });
    await sql`UPDATE job_assignments SET categories = ARRAY['AR_Hof'] WHERE id = ${fx.a.assignmentId}`;
    const { json } = await get('ADMIN', 'a', '?usage=1');
    expect(json.usage).toEqual({ Gullis: { sites: 1, visits: 0 }, AR_Hof: { sites: 0, visits: 1 } });
    for (const code of ['Gullis', 'AR_Hof']) {
      const res = await put(0, json.items.filter((i: any) => i.code !== code));
      expect(res.status).toBe(409);
      expect(res.json.error).toMatch(/nur ausgeblendet/);
    }
    expect((await put(0, json.items.map((i: any) => ({ ...i, hidden: i.code === 'Gullis' })))).status).toBe(200);
  });

  it('überschreibt keine Änderung von jemand anderem', async () => {
    const { json } = await get();
    const res = await Promise.all([put(0, json.items), put(0, json.items)]);
    expect(res.map(r => r.status).sort()).toEqual([200, 409]);
  });

  it('weist Ungültiges ab', async () => {
    const { json } = await get();
    const bad = async (items: unknown) => (await put(0, items)).status;
    expect(await bad('x')).toBe(400);
    expect(await bad([{ label: ' ' }])).toBe(400);
    expect(await bad([{ label: 'x'.repeat(61) }])).toBe(400);
    expect(await bad([{ label: 'Doppelt' }, { label: 'doppelt' }])).toBe(400);
    expect(await bad([{ code: 'MAENGEL', label: 'M' }])).toBe(409);
    expect(await bad([json.items[0], { ...json.items[0], label: 'Anders' }])).toBe(400);
    expect((await get()).json.version).toBe(0);
  });

  it('nur mit settings.manage', async () => {
    const { json } = await get();
    for (const role of ['WORKER', 'LEADER', 'ACCOUNTANT'] as Role[]) expect((await put(0, json.items, role)).status).toBe(403);
    expect((await put(0, json.items, null)).status).toBe(401);
  });
});

describe('Wirkung', () => {
  it('neuer Name steht in der Checkliste der App und im Leistungsnachweis', async () => {
    await setSite({ custom_treppe: { isActive: true, label: 'Treppe', months: [] } });
    await sql`UPDATE job_assignments SET categories = ARRAY['Gullis', 'custom_treppe'] WHERE id = ${fx.a.assignmentId}`;
    const { json } = await get();
    await put(0, json.items.map((i: any) => ({ ...i, label: { Gullis: 'Abläufe', custom_treppe: 'Treppenhaus nass wischen' }[i.code as string] ?? i.label })));

    const list = await request(checksGet, 'GET', `/api/checks?assignmentId=${fx.a.assignmentId}`, 'WORKER');
    expect(list.json.items.map((i: any) => i.label)).toEqual(['Abläufe', 'Treppenhaus nass wischen']);
    const report = await withTenant(fx.a.id, db => buildLeistungsnachweis(db, fx.a.id, fx.a.jobSiteId, '2026-11', { showWorkerNames: true, mediaUrl: id => id }));
    expect(report!.visits[0].items.map(i => i.label)).toEqual(['Abläufe', 'Treppenhaus nass wischen']);
  });

  it('der Import erkennt die Namen der Firma', async () => {
    const { json } = await get();
    await put(0, [...json.items.map((i: any) => (i.code === 'AR_Hof' ? { ...i, label: 'Innenhof' } : i)), { label: 'Fenster putzen' }]);
    const res = await call(importApi, '/api/import', await tokenFor(fx.a, 'ADMIN'), {
      type: 'sites', dryRun: false, rows: [{ name: 'Neu', address: 'Weg 5', city: 'Ort', services: 'innenhof, Fenster Putzen, Keller' }],
    });
    expect(res.status).toBe(200);
    const [site] = await sql`SELECT services FROM job_sites WHERE company_id = ${fx.a.id} AND address = 'Weg 5'`;
    expect(Object.keys(site.services).sort()).toEqual(['AR_Hof', 'custom_fenster_putzen', 'custom_keller']);
  });
});
