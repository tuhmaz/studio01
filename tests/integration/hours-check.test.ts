/**
 * Stundenprüfung: abgerechnete Stunden gegen die Zeiterfassung
 * (nachgetragene Zeiten, alter Fahrtabzug, fehlende Monate, Buchung).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as payroll } from '@/app/api/payroll/route';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;
const dec = { year: 2026, month: 12 };
let n = 0;

async function entry(day: string, minutes: number, o: { stored?: number; site?: string; created?: string; company?: 'a' | 'b' } = {}) {
  const c = fx[o.company ?? 'a'];
  await sql`
    INSERT INTO time_entries (id, company_id, employee_id, job_site_id, status, clock_in_datetime, clock_out_datetime,
                              actual_work_minutes, travel_bonus_minutes, created_at)
    VALUES (${`hc-${n++}`}, ${c.id}, ${c.users.WORKER.id}, ${o.site ?? c.jobSiteId}, 'SUBMITTED', ${`${day}T06:00:00Z`}, ${`${day}T15:00:00Z`},
            ${minutes}, ${o.stored ?? 0}, ${o.created ?? `${day}T16:00:00Z`})
  `;
}
async function settlement(start: string, end: string, total: number, prev: number, paid: number, status = 'SETTLED') {
  await sql`
    INSERT INTO payroll_settlements (company_id, employee_id, period_start, period_end, total_minutes, prev_rollover_minutes, net_minutes,
                                     minijob_minutes, cash_minutes, rollover_minutes, status, settled_at)
    VALUES (${fx.a.id}, ${fx.a.users.WORKER.id}, ${start}, ${end}, ${total}, ${prev}, ${total + prev}, ${paid}, 0, ${total + prev - paid},
            ${status}, ${`${end}T20:00:00Z`})
  `;
}
const admin = () => tokenFor(fx.a, 'ADMIN');
const post = async (body: Record<string, unknown>, token?: string) => call(payroll, '/api/payroll', token ?? await admin(), body);
const check = async () => (await post({ action: 'hours_check' })).json.data.employees as any[];
const account = async () => (await post({ action: 'zeitkonten', ...dec })).json.data.accounts.find((a: any) => a.id === fx.a.users.WORKER.id);
const book = (items: any[], extra: Record<string, unknown> = {}) => post({
  action: 'hours_check_book', employeeId: fx.a.users.WORKER.id, ...dec, mode: 'book',
  items: items.map(i => ({ periodStart: i.periodStart, minutes: i.open })), ...extra,
});

/** Zwei Monate: im ersten ein falscher Fahrtabzug, im zweiten zwei nachgetragene Tage. */
beforeEach(async () => {
  fx = await seed();
  await sql`DELETE FROM payroll_settlements`;
  await sql`DELETE FROM time_entries`;
  await sql`
    UPDATE users SET contract_type = 'MINIJOB', pay_type = 'HOURLY', hourly_rate = 15, contract_start = '2025-01-01',
                     monthly_target_hours = 40, steuer_id = '86095742719', sv_nr = '65180539W001', iban = 'DE89370400440532013000',
                     street = 'Weg 1', postal_code = '39104', city = 'Magdeburg', birth_date = '1990-01-01'
     WHERE id = ${fx.a.users.WORKER.id}`;
  await sql`INSERT INTO job_sites (id, company_id, name, address, city, is_remote, distance_from_hq) VALUES ('far-a', ${fx.a.id}, 'Fern', 'S 1', 'X', true, 120)`;
  await entry('2026-09-01', 480);
  await entry('2026-09-02', 480, { stored: -60 });          // nahes Objekt, früher −60
  await entry('2026-09-03', 480, { site: 'far-a' });        // Fernobjekt, zu Recht −60
  await settlement('2026-08-21', '2026-09-20', 1320, 600, 300);     // Übertrag 1620
  await entry('2026-10-01', 480);
  await entry('2026-10-19', 210, { created: '2026-10-25T10:00:00Z' });
  await entry('2026-10-20', 195, { created: '2026-10-25T10:00:00Z' });
  await settlement('2026-09-21', '2026-10-20', 480, 1620, 300);     // Übertrag 1800
  await sql`UPDATE users SET zeitkonto_start_minutes = 1800 WHERE id = ${fx.a.users.WORKER.id}`;
});

describe('Prüfung', () => {
  it('findet Abweichungen je Zeitraum mit Grund', async () => {
    const [e, ...rest] = await check();
    expect(rest).toEqual([]);
    expect(e.hints).toEqual([]);
    expect(e.items).toMatchObject([
      { kind: 'ARCHIV', periodStart: '2026-08-21', periodEnd: '2026-09-20', recorded: 1320, actual: 1380, open: 60 },
      { kind: 'ARCHIV', periodStart: '2026-09-21', periodEnd: '2026-10-20', recorded: 480, actual: 885, open: 405 },
    ]);
    expect(e.items[0].reasons).toEqual(['früherer falscher Fahrtabzug (+1:00)']);
    expect(e.items[1].reasons).toEqual(['nach der Abrechnung eingetragen: 19.10., 20.10. (+6:45)']);
  });

  it('Archiv zeigt den neu berechneten Übertrag neben dem damaligen', async () => {
    const rows = (await post({ action: 'legacy' })).json.data;
    expect(rows.map((r: any) => [r.rollover_minutes, r.correct_rollover_minutes])).toEqual([[1800, 2265], [1620, 1680]]);
  });

  it('meldet gearbeitete, nie abgerechnete Monate getrennt', async () => {
    await entry('2026-11-03', 300);
    await settlement('2026-11-21', '2026-12-20', 0, 1800, 0);
    const [e] = await check();
    expect(e.items.map((i: any) => [i.kind, i.open])).toEqual([['ARCHIV', 60], ['ARCHIV', 405], ['FEHLT', 300]]);
  });

  it('erkennt einen nicht übernommenen Übertrag', async () => {
    await settlement('2026-10-21', '2026-11-20', 0, 1500, 0);
    const last = (await check())[0].items.at(-1);
    expect(last).toMatchObject({ periodStart: '2026-10-21', open: 300 });
    expect(last.reasons.join()).toMatch(/Übertrag des Vormonats/);
  });

  it('ohne Lohnrechte kein Zugriff; andere Firmen sehen nichts', async () => {
    expect((await post({ action: 'hours_check' }, await tokenFor(fx.a, 'WORKER'))).status).toBe(403);
    expect((await book((await check())[0].items, {})).status).toBe(200);
    expect((await post({ action: 'hours_check' }, await tokenFor(fx.b, 'ADMIN'))).json.data.employees).toEqual([]);
  });
});

describe('Buchen', () => {
  it('korrigiert den Kontostand genau einmal', async () => {
    expect((await account()).before).toBe(1800);
    const items = (await check())[0].items;
    const r = await book(items);
    expect(r.json.data).toMatchObject({ minutes: 465, balanceAfter: 2265, ...dec });
    expect((await account()).before).toBe(2265);
    expect(await check()).toEqual([]);
    expect((await book(items)).status).toBe(409);
    expect(await sql`SELECT minutes, reason FROM zeitkonto_adjustments`).toMatchObject([
      { minutes: 465, reason: 'Stundenprüfung: 21.08.–20.09.2026 (+1:00), 21.09.–20.10.2026 (+6:45)' },
    ]);
  });

  it('zwei gleichzeitige Buchungen: nur eine geht durch', async () => {
    const items = (await check())[0].items;
    const res = await Promise.all([book(items), book(items)]);
    expect(res.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await account()).before).toBe(2265);
  });

  it('eine spätere Änderung fällt wieder auf – nur mit dem neuen Rest', async () => {
    await book((await check())[0].items);
    await entry('2026-10-12', 60, { created: '2026-12-01T10:00:00Z' });
    expect((await check())[0].items).toMatchObject([{ periodStart: '2026-09-21', open: 60 }]);
  });

  it('„als erledigt markieren“ lässt den Kontostand unverändert', async () => {
    await post({ action: 'zeitkonto_adjust', employeeId: fx.a.users.WORKER.id, ...dec, minutes: 465, reason: 'von Hand' });
    const [e] = await check();
    expect(e.hints.join()).toMatch(/Korrekturbuchungen von Hand \(\+7:45/);
    expect((await book(e.items, { mode: 'done' })).status).toBe(200);
    expect((await account()).before).toBe(2265);
    expect(await check()).toEqual([]);
  });

  it('prüft abgeschlossene Monate der neuen Lohnabrechnung und bucht in den Folgemonat', async () => {
    await book((await check())[0].items);
    await entry('2026-12-02', 600);
    const token = await admin();
    const calc = await post({ action: 'calculate', ...dec, employeeIds: [fx.a.users.WORKER.id] }, token);
    const fin = await post({ action: 'finalize', ids: [calc.json.data[0].id] }, token);
    expect(fin.json.data.blocked).toEqual([]);
    expect(await check()).toEqual([]);

    await entry('2026-12-03', 120, { created: new Date(Date.now() + 60_000).toISOString() });
    const [e] = await check();
    expect(e.items).toMatchObject([{ kind: 'LOHN', periodStart: '2026-11-21', recorded: 600, actual: 720, open: 120 }]);
    const r = await book(e.items);
    expect(r.json.data).toMatchObject({ year: 2027, month: 1, minutes: 120 });
    expect(await check()).toEqual([]);
  });

  it('nur mit payroll.manage', async () => {
    const items = (await check())[0].items;
    const r = await post({ action: 'hours_check_book', employeeId: fx.a.users.WORKER.id, ...dec, mode: 'book',
      items: items.map((i: any) => ({ periodStart: i.periodStart, minutes: i.open })) }, await tokenFor(fx.a, 'MANAGER'));
    expect(r.status).toBe(403);
  });
});
