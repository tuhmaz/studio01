/**
 * Mehrzeiliges Upsert (z. B. Masterplan erneut laden): jede vorhandene Zeile
 * bekommt ihre eigenen Werte. Früher wurden alle mit den Werten der ersten
 * Zeile überschrieben – alle Objekte hießen dann wie Objekt #01.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/data/route';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;
beforeEach(async () => { fx = await seed(); });

const site = (companyId: string, id: string, city: string, address: string, freq: string) => ({
  id, company_id: companyId, name: `${address}, ${city}`, address, city,
  services: { AR_Hof: { isActive: true, frequency: freq, months: ['Apr.'] } },
});

describe('Upsert mehrerer Zeilen', () => {
  it('erneutes Laden: jede Zeile behält ihre eigenen Werte', async () => {
    const token = await tokenFor(fx.a, 'ADMIN');
    const ids = ['mp-01', 'mp-02', 'mp-03'];
    const first = [
      site(fx.a.id, ids[0], 'Magdeburg', 'Langer Heinrich 5', '5 X Jähr.'),
      site(fx.a.id, ids[1], 'Niederndodeleben', 'Martin Luther Str. 6a', '4 X Jähr.'),
    ];
    expect((await call(POST, '/api/data', token, { action: 'upsert', table: 'job_sites', data: first })).status).toBe(200);

    // zweites Laden: zwei vorhandene (geändert) + eine neue Zeile
    const second = [
      site(fx.a.id, ids[0], 'Magdeburg', 'Langer Heinrich 5', '6 X Jähr.'),
      site(fx.a.id, ids[1], 'Niederndodeleben', 'Martin-Luther-Str. 6a', '4 X Jähr.'),
      site(fx.a.id, ids[2], 'Sülzetal', 'Lange Göhren 7', '6 X Jähr.'),
    ];
    const res = await call(POST, '/api/data', token, { action: 'upsert', table: 'job_sites', data: second });
    expect(res.status).toBe(200);

    const rows = await sql`SELECT id, city, address, services FROM job_sites WHERE id = ANY(${ids}) ORDER BY id`;
    expect(rows.map(r => [r.id, r.city, r.address, r.services.AR_Hof.frequency])).toEqual([
      ['mp-01', 'Magdeburg', 'Langer Heinrich 5', '6 X Jähr.'],
      ['mp-02', 'Niederndodeleben', 'Martin-Luther-Str. 6a', '4 X Jähr.'],
      ['mp-03', 'Sülzetal', 'Lange Göhren 7', '6 X Jähr.'],
    ]);
  });

  it('Spalten, die nicht mitgeschickt werden, bleiben erhalten', async () => {
    const token = await tokenFor(fx.a, 'ADMIN');
    await call(POST, '/api/data', token, { action: 'upsert', table: 'job_sites', data: [site(fx.a.id, 'mp-09', 'Burg', 'Lindenallee 32', '5 X Jähr.')] });
    await sql`UPDATE job_sites SET postal_code = '39288' WHERE id = 'mp-09'`;
    await call(POST, '/api/data', token, { action: 'upsert', table: 'job_sites', data: [site(fx.a.id, 'mp-09', 'Burg', 'Lindenallee 32', '6 X Jähr.')] });
    const [r] = await sql`SELECT postal_code, services FROM job_sites WHERE id = 'mp-09'`;
    expect(r.postal_code).toBe('39288');
    expect(r.services.AR_Hof.frequency).toBe('6 X Jähr.');
  });
});

describe('Objekte löschen', () => {
  it('Objekt mit Einsätzen/Zeiten wird nicht gelöscht – Verbindungen bleiben', async () => {
    const token = await tokenFor(fx.a, 'ADMIN');
    const res = await call(POST, '/api/data', token, { action: 'delete', table: 'job_sites', filters: { company_id: fx.a.id } });
    expect(res.status).toBe(409);
    expect(res.json.error).toMatch(/Löschen nicht möglich/);
    const [a] = await sql`SELECT job_site_id FROM job_assignments WHERE id = ${fx.a.assignmentId}`;
    expect(a.job_site_id).toBe(fx.a.jobSiteId);
  });

  it('Objekt ohne Verlauf kann gelöscht werden', async () => {
    const token = await tokenFor(fx.a, 'ADMIN');
    await sql`INSERT INTO job_sites (id, company_id, name, address, city) VALUES ('leer-1', ${fx.a.id}, 'Leer', 'Weg 1', 'Ort')`;
    const res = await call(POST, '/api/data', token, { action: 'delete', table: 'job_sites', filters: { id: 'leer-1' } });
    expect(res.status).toBe(200);
    expect((await sql`SELECT 1 FROM job_sites WHERE id = 'leer-1'`).length).toBe(0);
  });
});

describe('Objekte löschen – Rollback', () => {
  it('abgelehntes Löschen lässt den Dauerplan bestehen', async () => {
    await sql`INSERT INTO visit_plans (company_id, job_site_id, weekdays, interval_weeks, start_date, service_codes, state)
              VALUES (${fx.a.id}, ${fx.a.jobSiteId}, ARRAY[1]::smallint[], 1, '2026-12-01', ARRAY['AR_Hof'], 'ST')`;
    const before = (await sql`SELECT count(*)::int AS n FROM visit_plans WHERE job_site_id = ${fx.a.jobSiteId}`)[0].n;
    expect(before).toBe(1);
    const res = await call(POST, '/api/data', await tokenFor(fx.a, 'ADMIN'), { action: 'delete', table: 'job_sites', filters: { id: fx.a.jobSiteId } });
    expect(res.status).toBe(409);
    expect((await sql`SELECT count(*)::int AS n FROM visit_plans WHERE job_site_id = ${fx.a.jobSiteId}`)[0].n).toBe(before);
  });
});
