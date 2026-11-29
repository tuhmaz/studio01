/** Ein-/Austritt: Einplanung, Entfernen aus künftigen Einsätzen, Anmeldung, Rechte. */
import { beforeEach, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { NextRequest } from 'next/server';
import { POST as dataApi } from '@/app/api/data/route';
import { POST as mobileLogin } from '@/app/api/auth/mobile/route';
import { getRequestSession } from '@/lib/request-context';
import { berlinDate } from '@/lib/employment';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;
const day = (n: number) => new Date(Date.parse(`${berlinDate()}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeEach(async () => {
  fx = await seed();
  await sql`DELETE FROM time_entries`;
});

const data = async (role: Parameters<typeof tokenFor>[1], body: Record<string, unknown>) =>
  call(dataApi, '/api/data', await tokenFor(fx.a, role), body);

const setEmployment = (userId: string, values: Record<string, unknown>) =>
  data('ADMIN', { action: 'update', table: 'users', filters: { id: userId }, data: values });

async function addAssignment(id: string, date: string, workers: string[], status = 'PENDING') {
  await sql`
    INSERT INTO job_assignments (id, company_id, job_site_id, title, scheduled_date, status, is_plan_published, categories, assigned_worker_ids)
    VALUES (${id}, 'co-a', ${fx.a.jobSiteId}, 'Objekt', ${date}, ${status}, true, '{}', ${sql.array(workers)})
  `;
}
const workersOf = async (id: string) => (await sql`SELECT assigned_worker_ids FROM job_assignments WHERE id = ${id}`)[0].assigned_worker_ids;

describe('Austritt', () => {
  it('entfernt aus geplanten Einsätzen nach dem letzten Arbeitstag, Vergangenes bleibt', async () => {
    const w = fx.a.users.WORKER.id;
    const other = fx.a.users.LEADER.id;
    await addAssignment('job-before', day(1), [w, other]);
    await addAssignment('job-after', day(5), [w, other]);
    await addAssignment('job-after-done', day(6), [w], 'COMPLETED');
    const res = await setEmployment(w, { contract_end: day(2), exit_reason: 'Aufhebungsvertrag' });
    expect(res.status).toBe(200);
    expect(await workersOf('job-before')).toEqual([w, other]);
    expect(await workersOf('job-after')).toEqual([other]);
    expect(await workersOf('job-after-done')).toEqual([w]);
  });

  it('kann nach dem Austritt / vor dem Eintritt nicht eingeplant werden', async () => {
    const w = fx.a.users.WORKER.id;
    await setEmployment(w, { contract_end: day(-1) });
    const insert = (id: string, date: string) => data('MANAGER', {
      action: 'insert', table: 'job_assignments',
      data: { id, company_id: 'co-a', job_site_id: fx.a.jobSiteId, title: 'X', scheduled_date: date, status: 'PENDING', categories: [], assigned_worker_ids: [w] },
    });
    const late = await insert('job-late', day(1));
    expect(late.status).toBe(400);
    expect(late.json.error).toMatch(/ausgeschieden/);
    expect(await sql`SELECT 1 FROM job_assignments WHERE id = 'job-late'`).toHaveLength(0);
    expect((await insert('job-early', day(-3))).status).toBe(200);

    await setEmployment(fx.a.worker2.id, { contract_start: day(10) });
    const tooEarly = await data('MANAGER', {
      action: 'update', table: 'job_assignments', filters: { id: 'job-early' }, data: { assigned_worker_ids: [fx.a.worker2.id] },
    });
    expect(tooEarly.json.error).toMatch(/beginnt erst/);
  });

  it('alte Einsätze mit Ausgeschiedenen bleiben bearbeitbar', async () => {
    const w = fx.a.users.WORKER.id;
    await addAssignment('job-old', day(-10), [w]);
    await setEmployment(w, { contract_end: day(-5) });
    const res = await data('MANAGER', { action: 'update', table: 'job_assignments', filters: { id: 'job-old' }, data: { title: 'Neu' } });
    expect(res.status).toBe(200);
    // Datum in die Zeit nach dem Austritt verschieben geht nicht.
    const moved = await data('MANAGER', { action: 'update', table: 'job_assignments', filters: { id: 'job-old' }, data: { scheduled_date: day(1) } });
    expect(moved.status).toBe(400);
  });

  it('Prüfungen: Reihenfolge der Daten, kein eigener Austritt, nur Verwaltung', async () => {
    expect((await setEmployment(fx.a.users.WORKER.id, { contract_start: day(5), contract_end: day(1) })).json.error).toMatch(/vor dem Eintrittsdatum/);
    expect((await setEmployment(fx.a.users.ADMIN.id, { contract_end: day(1) })).json.error).toMatch(/eigene Austrittsdatum/);
    const self = await call(dataApi, '/api/data', await tokenFor(fx.a, 'WORKER'), {
      action: 'update', table: 'users', filters: { id: fx.a.users.WORKER.id }, data: { contract_end: day(1) },
    });
    expect(self.status).toBeGreaterThanOrEqual(400);
    expect((await sql`SELECT contract_end FROM users WHERE id = ${fx.a.users.WORKER.id}`)[0].contract_end).toBeNull();
  });

  it('Teamleiter sieht Ein-/Austritt, aber nicht den Grund', async () => {
    await setEmployment(fx.a.users.WORKER.id, { contract_end: day(3), exit_reason: 'Kündigung durch Arbeitnehmer' });
    const res = await data('LEADER', { action: 'query', table: 'users', filters: { company_id: 'co-a' } });
    const row = res.json.data.find((u: any) => u.id === fx.a.users.WORKER.id);
    expect(row.contract_end).toBeTruthy();
    expect(row.exit_reason).toBeUndefined();
  });
});

describe('Anmeldung nach dem Austritt', () => {
  it('Sitzung ungültig, Anmeldung mit richtigem Passwort abgelehnt (falsches = 401 wie immer)', async () => {
    const w = fx.a.users.WORKER;
    await sql`UPDATE users SET password_hash = ${await bcrypt.hash('worker-passwort-123', 4)} WHERE id = ${w.id}`;
    const token = await tokenFor(fx.a, 'WORKER');
    const login = (password: string) => mobileLogin(new NextRequest('http://localhost/api/auth/mobile', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: w.email, password }),
    })).then(async r => ({ status: r.status, json: await r.json() }));

    // Letzter Arbeitstag heute → noch zulässig.
    await setEmployment(w.id, { contract_end: day(0) });
    expect((await login('worker-passwort-123')).status).toBe(200);

    await setEmployment(w.id, { contract_end: day(-1) });
    const denied = await login('worker-passwort-123');
    expect(denied.status).toBe(403);
    expect(denied.json.error).toMatch(/Zugang ist beendet/);
    expect((await login('falsch-falsch-falsch')).status).toBe(401);
    const session = await getRequestSession(new NextRequest('http://localhost/x', { headers: { authorization: `Bearer ${token}` } }));
    expect(session).toBeNull();

    // Wieder eingestellt → Zugang wieder möglich.
    await setEmployment(w.id, { contract_end: null, exit_reason: null });
    expect((await login('worker-passwort-123')).status).toBe(200);
  });
});

describe('Löschen', () => {
  it('nur ohne Verlauf; mit Zeiten → Hinweis auf Austritt, nichts gelöscht', async () => {
    await sql`
      INSERT INTO time_entries (id, company_id, employee_id, status, clock_in_datetime, clock_out_datetime)
      VALUES ('te-hist', 'co-a', ${fx.a.users.WORKER.id}, 'SUBMITTED', NOW() - interval '3 hours', NOW() - interval '1 hour')
    `;
    const blocked = await data('ADMIN', { action: 'delete', table: 'users', filters: { id: fx.a.users.WORKER.id } });
    expect(blocked.status).toBe(400);
    expect(blocked.json.error).toMatch(/1 Zeiteinträge.*Austrittsdatum/);
    expect(await sql`SELECT 1 FROM time_entries WHERE id = 'te-hist'`).toHaveLength(1);

    expect((await data('ADMIN', { action: 'delete', table: 'users', filters: { id: fx.a.users.ADMIN.id } })).json.error).toMatch(/eigene Konto/);
    const ok = await data('ADMIN', { action: 'delete', table: 'users', filters: { id: fx.a.worker2.id } });
    expect(ok.status).toBe(200);
  });
});
