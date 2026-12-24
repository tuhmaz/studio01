/** Dauerplan: Einsätze anlegen, aktuell halten, Handänderungen schützen, Feiertage, Rechte. Heute = So, 20.12.2026. */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, GET, POST } from '@/app/api/visit-plans/route';
import { POST as dataApi } from '@/app/api/data/route';
import { withTenant } from '@/lib/db';
import type { Role } from '@/lib/permissions';
import { renderNotification } from '@/lib/notification-texts';
import { syncAllPlans, syncPlan } from '@/lib/visit-plans';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;
const at = (date: string) => vi.setSystemTime(new Date(`${date}T10:00:00Z`));
const ALL = ['Jan.', 'Feb. ', 'Mär.', 'Apr.', 'Mai', 'Jun.', 'Jul.', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.'];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at('2026-12-20');
  fx = await seed();
  await sql`DELETE FROM time_entries`;
  await sql`DELETE FROM job_assignments`;
  await sql`DELETE FROM notifications`;
  await setServices({
    AR_Hof: { isActive: true, months: ALL }, Gullis: { isActive: true, months: ['Dez.', 'Jan'] },
    Rasen_Fl1: { isActive: true, months: ['Mai'] }, AR_Laub: { isActive: false, months: ALL },
  });
});
afterEach(() => { vi.useRealTimers(); });

const setServices = (services: unknown) => sql`UPDATE job_sites SET services = ${sql.json(services as never)} WHERE id = ${fx.a.jobSiteId}`;
async function req(handler: (r: NextRequest) => Promise<Response>, method: string, body?: unknown, role: Role | null = 'ADMIN', company: 'a' | 'b' = 'a') {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (role) headers.authorization = `Bearer ${await tokenFor(fx[company], role)}`;
  const res = await handler(new NextRequest('http://localhost/api/visit-plans', { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, json: await res.json() };
}
const base = (over: Record<string, unknown> = {}) => ({
  siteId: fx.a.jobSiteId, weekdays: [1, 4], intervalWeeks: 1, startDate: '2026-12-01', endDate: null,
  workerIds: [fx.a.users.WORKER.id], serviceCodes: ['AR_Hof'], monthlyCodes: ['Gullis'], state: 'ST', ...over,
});
async function create(over: Record<string, unknown> = {}) {
  const res = await req(POST, 'POST', { plan: base(over) });
  expect(res.json.error).toBeUndefined();
  return res.json.plan.id as string;
}
const visits = async () => (await sql`
  SELECT to_char(scheduled_date, 'YYYY-MM-DD') AS d, categories AS c FROM job_assignments WHERE company_id = ${fx.a.id} ORDER BY scheduled_date, id
`).map(r => `${r.d} ${[...r.c].sort().join('+')}`);
const sync = (id: string, today?: string) => withTenant(fx.a.id, db => syncPlan(db, fx.a.id, id, { today }));
const visit = (id: string, date: string) => `plan-${id}-${date}`;

describe('Anlegen', () => {
  it('zwei Wochen im Voraus, monatliche Leistung nur beim ersten Besuch des Monats', async () => {
    await create();
    expect(await visits()).toEqual(['2026-12-21 AR_Hof+Gullis', '2026-12-24 AR_Hof', '2026-12-28 AR_Hof', '2026-12-31 AR_Hof']);
    const [row] = await sql`SELECT title, is_plan_published, assigned_worker_ids, status FROM job_assignments LIMIT 1`;
    expect(row).toEqual({ title: 'Objekt', is_plan_published: true, assigned_worker_ids: [fx.a.users.WORKER.id], status: 'PENDING' });
  });

  it('der Cron ergänzt neue Tage, ohne etwas zu verdoppeln', async () => {
    await create();
    expect(await syncAllPlans()).toEqual({ created: 0, updated: 0, removed: 0, failed: 0 });
    at('2026-12-27');
    expect(await syncAllPlans()).toMatchObject({ created: 2, updated: 0, removed: 0 });
    expect((await visits()).slice(4)).toEqual(['2027-01-04 AR_Hof+Gullis', '2027-01-07 AR_Hof']);
  });

  it('monatliche Leistung entfällt, wenn sie im Monat schon geplant war', async () => {
    await sql`INSERT INTO job_assignments (id, company_id, job_site_id, title, scheduled_date, categories) VALUES ('alt', ${fx.a.id}, ${fx.a.jobSiteId}, 'x', '2026-12-03', ARRAY['Gullis'])`;
    await create();
    expect((await visits())[1]).toBe('2026-12-21 AR_Hof');
  });

  it('kein zweiter Einsatz neben einem von Hand geplanten; Winterdienst stört nicht', async () => {
    await sql`INSERT INTO job_assignments (id, company_id, job_site_id, title, scheduled_date, categories) VALUES
      ('hand', ${fx.a.id}, ${fx.a.jobSiteId}, 'x', '2026-12-24', ARRAY['AR_Hof']), ('winter', ${fx.a.id}, ${fx.a.jobSiteId}, 'w', '2026-12-28', ARRAY['WINTERDIENST'])`;
    await create({ monthlyCodes: [] });
    expect(await visits()).toEqual(['2026-12-21 AR_Hof', '2026-12-24 AR_Hof', '2026-12-28 AR_Hof', '2026-12-28 WINTERDIENST', '2026-12-31 AR_Hof']);
  });

  it('außerhalb der eingetragenen Monate entsteht nichts', async () => {
    const id = await create({ serviceCodes: ['Rasen_Fl1'], monthlyCodes: [] });
    expect(await visits()).toEqual([]);
    await sync(id, '2027-05-02');
    expect((await visits())[0]).toBe('2027-05-03 Rasen_Fl1');
  });

  it('wer ausgeschieden ist, wird nicht eingeplant; ohne Team bleibt der Einsatz unveröffentlicht', async () => {
    await sql`UPDATE users SET contract_end = '2026-12-26' WHERE id = ${fx.a.users.WORKER.id}`;
    await create();
    expect((await sql`SELECT cardinality(assigned_worker_ids) AS n, is_plan_published AS p FROM job_assignments ORDER BY scheduled_date`).map(r => [r.n, r.p]))
      .toEqual([[1, true], [1, true], [0, false], [0, false]]);
  });
});

describe('Ändern und beenden', () => {
  it('neue Regel gilt ab morgen, Handänderungen und Gelöschtes bleiben', async () => {
    const id = await create();
    await sql`UPDATE job_assignments SET assigned_worker_ids = ARRAY[${fx.a.worker2.id}] WHERE id = ${visit(id, '2026-12-24')}`;
    await sql`DELETE FROM job_assignments WHERE id = ${visit(id, '2026-12-28')}`;
    const res = await req(POST, 'POST', { id, plan: base({ weekdays: [1, 3], workerIds: [fx.a.users.WORKER.id, fx.a.users.LEADER.id] }) });
    expect(res.status).toBe(200);
    // Mo 21. aktualisiert, Mi 23./30. neu, Do 24. von Hand geändert, Mo 28. gelöscht, Do 31. entfällt
    expect(await visits()).toEqual(['2026-12-21 AR_Hof+Gullis', '2026-12-23 AR_Hof', '2026-12-24 AR_Hof', '2026-12-30 AR_Hof']);
    const team = new Map((await sql`SELECT id, assigned_worker_ids AS w FROM job_assignments`).map(r => [r.id, r.w]));
    expect(team.get(visit(id, '2026-12-21'))).toHaveLength(2);
    expect(team.get(visit(id, '2026-12-24'))).toEqual([fx.a.worker2.id]);
  });

  it('begonnene Einsätze und der heutige Tag bleiben beim Beenden stehen', async () => {
    at('2026-12-21');
    const id = await create();
    await sql`INSERT INTO time_entries (id, company_id, employee_id, job_assignment_id, status) VALUES ('t1', ${fx.a.id}, ${fx.a.users.WORKER.id}, ${visit(id, '2026-12-24')}, 'SUBMITTED')`;
    expect((await req(DELETE, 'DELETE', { id })).status).toBe(200);
    expect(await visits()).toEqual(['2026-12-21 AR_Hof+Gullis', '2026-12-24 AR_Hof']);
    expect(await sql`SELECT 1 FROM visit_plans`).toHaveLength(0);
  });

  it('Pause entfernt künftige Einsätze, Fortsetzen legt sie wieder an', async () => {
    const id = await create();
    await req(POST, 'POST', { id, plan: base({ isActive: false }) });
    expect(await visits()).toEqual([]);
    await req(POST, 'POST', { id, plan: base() });
    expect(await visits()).toHaveLength(4);
  });

  it('geänderte Leistungen am Objekt kommen mit dem nächsten Lauf an', async () => {
    const id = await create();
    await setServices({ AR_Hof: { isActive: true, months: ['Dez.'] }, Gullis: { isActive: false, months: ALL } });
    expect(await sync(id)).toEqual({ created: 0, updated: 1, removed: 0 });
    expect((await visits())[0]).toBe('2026-12-21 AR_Hof');
  });

  it('ein Austritt gilt nicht als Handänderung', async () => {
    const id = await create({ workerIds: [fx.a.users.WORKER.id, fx.a.users.LEADER.id] });
    await call(dataApi, '/api/data', await tokenFor(fx.a, 'ADMIN'), {
      action: 'update', table: 'users', filters: { id: fx.a.users.WORKER.id }, data: { contract_end: '2026-12-26' },
    });
    expect(await sync(id)).toMatchObject({ updated: 2 });
    await req(POST, 'POST', { id, plan: base({ weekdays: [1], workerIds: [fx.a.users.LEADER.id] }) });
    expect(await visits()).toEqual(['2026-12-21 AR_Hof+Gullis', '2026-12-28 AR_Hof']);
  });

  it('Objekt löschen beendet den Dauerplan samt künftiger Einsätze', async () => {
    // Objekt ohne erfasste Zeiten/vergangene Einsätze – nur dann darf es gelöscht werden
    await sql`DELETE FROM time_entries WHERE job_site_id = ${fx.a.jobSiteId}`;
    await sql`DELETE FROM job_assignments WHERE job_site_id = ${fx.a.jobSiteId}`;
    await create();
    const res = await call(dataApi, '/api/data', await tokenFor(fx.a, 'ADMIN'), { action: 'delete', table: 'job_sites', filters: { id: fx.a.jobSiteId } });
    expect(res.status).toBe(200);
    expect(await visits()).toEqual([]);
  });

  it('gleichzeitige Läufe legen nichts doppelt an', async () => {
    const id = await create();
    await sql`DELETE FROM job_assignments`;
    await sql`DELETE FROM visit_plan_days`;
    await Promise.all([sync(id), sync(id), sync(id)]);
    expect(await visits()).toHaveLength(4);
  });
});

describe('Feiertage', () => {
  const friday = { weekdays: [5], monthlyCodes: ['Gullis'] };

  it('kein Einsatz am Feiertag, sondern eine offene Entscheidung', async () => {
    const id = await create(friday);
    expect(await visits()).toEqual([]);
    expect((await req(GET, 'GET')).json.holidays).toEqual([
      { planId: id, date: '2026-12-25', name: '1. Weihnachtstag' }, { planId: id, date: '2027-01-01', name: 'Neujahr' },
    ]);
  });

  it('verlegen, ausfallen lassen, nur einmal entscheiden', async () => {
    const id = await create(friday);
    expect((await req(POST, 'POST', { id, holiday: '2026-12-25', newDate: '2026-12-23' })).status).toBe(200);
    expect(await visits()).toEqual(['2026-12-23 AR_Hof+Gullis']);
    expect((await req(POST, 'POST', { id, holiday: '2027-01-01', newDate: null })).status).toBe(200);
    expect((await req(GET, 'GET')).json.holidays).toEqual([]);
    expect((await req(POST, 'POST', { id, holiday: '2026-12-25', newDate: '2026-12-22' })).status).toBe(409);
    await sync(id);
    expect(await visits()).toEqual(['2026-12-23 AR_Hof+Gullis']);
  });

  it('nicht auf einen belegten Tag', async () => {
    const id = await create({ weekdays: [4, 5] });
    expect((await req(POST, 'POST', { id, holiday: '2026-12-25', newDate: '2026-12-24' })).status).toBe(409);
    expect((await req(POST, 'POST', { id, holiday: '2026-12-25', newDate: '2026-12-19' })).status).toBe(400);
  });

  it('je Bundesland: 6. Januar frei in Sachsen-Anhalt, nicht in Niedersachsen', async () => {
    const st = await create({ weekdays: [3], startDate: '2027-01-01', monthlyCodes: [] });
    const ni = await create({ weekdays: [3], startDate: '2027-01-01', monthlyCodes: [], state: 'NI' });
    await sync(st, '2027-01-02');
    await sync(ni, '2027-01-02');
    expect((await sql`SELECT id FROM job_assignments WHERE scheduled_date = '2027-01-06'`).map(r => r.id)).toEqual([visit(ni, '2027-01-06')]);
  });
});

describe('App, Nachrichten, Rechte', () => {
  it('ausgelassene alte Besuche sammeln sich beim Mitarbeiter nicht an', async () => {
    const id = await create();
    const list = async (today: string) => (await call(dataApi, '/api/data', await tokenFor(fx.a, 'WORKER'), {
      action: 'tracking_assignments', table: 'job_assignments', today, workerId: fx.a.users.WORKER.id,
    })).json.data.map((r: any) => r.id).sort();
    expect(await list('2026-12-22')).toEqual([visit(id, '2026-12-21')]);
    expect(await list('2026-12-28')).toEqual([visit(id, '2026-12-28')]);
    await sql`UPDATE job_assignments SET status = 'IN_PROGRESS' WHERE id = ${visit(id, '2026-12-21')}`;
    expect(await list('2026-12-28')).toEqual([visit(id, '2026-12-21'), visit(id, '2026-12-28')]);
  });

  it('eine Nachricht je Person, nicht je Termin', async () => {
    const id = await create();
    const notes = () => sql`SELECT kind, data, user_id::text AS u FROM notifications ORDER BY created_at, kind, u`;
    expect(await notes()).toEqual([{ kind: 'plan.changed', data: { title: 'Objekt', days: '1,4' }, u: fx.a.users.WORKER.id }]);
    expect(renderNotification('plan.changed', { title: 'Objekt', days: '1,4' }, 'de').body).toBe('Objekt: regelmäßig Mo, Do');
    await sql`DELETE FROM notifications`;
    await req(POST, 'POST', { id, plan: base({ monthlyCodes: [] }) });
    expect(await notes()).toEqual([]);
    await req(POST, 'POST', { id, plan: base({ workerIds: [fx.a.worker2.id] }) });
    expect((await notes()).map(n => [n.kind, n.u])).toEqual([['plan.changed', fx.a.worker2.id], ['plan.ended', fx.a.users.WORKER.id]]);
  });

  it('weist Ungültiges ab', async () => {
    for (const bad of [{ weekdays: [] }, { weekdays: [8] }, { intervalWeeks: 3 }, { startDate: 'x' }, { endDate: '2026-01-01' }, { state: 'XX' },
      { workerIds: [] }, { workerIds: [fx.b.users.WORKER.id] }, { siteId: fx.b.jobSiteId }, { serviceCodes: ['AR_Laub'], monthlyCodes: [] }]) {
      expect((await req(POST, 'POST', { plan: base(bad) })).status, JSON.stringify(bad)).toBe(400);
    }
    expect(await sql`SELECT 1 FROM visit_plans`).toHaveLength(0);
  });

  it('nur mit Planungsrecht und nur in der eigenen Firma', async () => {
    const id = await create();
    for (const role of ['WORKER', 'ACCOUNTANT', null] as const) {
      expect((await req(GET, 'GET', undefined, role)).status).toBe(role ? 403 : 401);
      expect((await req(POST, 'POST', { plan: base() }, role)).status).toBe(role ? 403 : 401);
    }
    expect((await req(GET, 'GET', undefined, 'LEADER')).json.plans).toHaveLength(1);
    expect((await req(GET, 'GET', undefined, 'ADMIN', 'b')).json).toEqual({ plans: [], holidays: [] });
    expect((await req(DELETE, 'DELETE', { id }, 'ADMIN', 'b')).status).toBe(404);
    expect(await visits()).toHaveLength(4);
  });
});
