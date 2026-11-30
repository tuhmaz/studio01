/**
 * Befunde der Sicherheitsprüfung (Dezember 2026) – damit sie nicht zurückkehren.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { NextRequest } from 'next/server';
import { POST as data } from '@/app/api/data/route';
import { POST as login } from '@/app/api/auth/login/route';
import { resetLoginFailures } from '@/lib/login-guard';
import { getRequestIp } from '@/lib/request-context';
import { lohnjournalCsv } from '@/lib/payroll/exports';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;
beforeEach(async () => {
  fx = await seed();
  resetLoginFailures();
});

describe('Verborgene Spalten lassen sich nicht erraten', () => {
  beforeEach(async () => {
    await sql`UPDATE users SET monthly_salary = 3456, iban = 'DE89370400440532013000' WHERE id = ${fx.a.worker2.id}`;
  });

  it('Teamleiter: kein Filter, keine Sortierung, kein Bereich über Gehalt oder IBAN', async () => {
    const leader = await tokenFor(fx.a, 'LEADER');
    for (const body of [
      { action: 'query', table: 'users', filters: { monthly_salary: 3456 } },
      { action: 'query', table: 'users', filters: { iban: 'DE89370400440532013000' } },
      { action: 'query', table: 'users', orderBy: { column: 'monthly_salary' } },
      { action: 'query_range', table: 'users', rangeFilters: [{ column: 'monthly_salary', gte: '3000' }] },
      { action: 'query_contains', table: 'users', column: 'iban', value: 'DE' },
    ]) {
      const res = await call(data, '/api/data', leader, body);
      expect(res.status, JSON.stringify(body)).toBe(403);
    }
  });

  it('Admin darf weiter nach Gehalt filtern', async () => {
    const res = await call(data, '/api/data', await tokenFor(fx.a, 'ADMIN'), {
      action: 'query', table: 'users', filters: { monthly_salary: 3456 },
    });
    expect(res.json.data.map((r: { id: string }) => r.id)).toEqual([fx.a.worker2.id]);
  });

  it('Mitarbeiter sehen die Bankverbindung der Firma nicht', async () => {
    await sql`UPDATE companies SET payroll_iban = 'DE89370400440532013000', betriebsnummer = '12345678' WHERE id = ${fx.a.id}`;
    const worker = await call(data, '/api/data', await tokenFor(fx.a, 'WORKER'), { action: 'query', table: 'companies' });
    expect(worker.status).toBe(200);
    expect(worker.json.data[0]).toHaveProperty('name');
    expect(worker.json.data[0]).not.toHaveProperty('payroll_iban');
    expect(worker.json.data[0]).not.toHaveProperty('betriebsnummer');
    expect(worker.json.data[0]).not.toHaveProperty('billing_email'); // nie über diese API
    const admin = await call(data, '/api/data', await tokenFor(fx.a, 'ADMIN'), { action: 'query', table: 'companies' });
    expect(admin.json.data[0].payroll_iban).toBe('DE89370400440532013000');
  });
});

describe('Freigegebene Zeiten', () => {
  beforeEach(async () => {
    await sql`UPDATE time_entries SET status = 'APPROVED' WHERE company_id = ${fx.a.id}`;
  });

  it('Teamleiter und Mitarbeiter können freigegebene Zeiten weder ändern noch löschen', async () => {
    for (const role of ['LEADER', 'WORKER'] as const) {
      const token = await tokenFor(fx.a, role);
      const upd = await call(data, '/api/data', token, {
        action: 'update', table: 'time_entries', filters: { id: fx.a.timeEntryId },
        data: { clock_out_datetime: '2026-11-20T18:00:00Z' },
      });
      expect(upd.status, role).toBe(403);
      const del = await call(data, '/api/data', token, { action: 'delete', table: 'time_entries', filters: { id: fx.a.timeEntryId } });
      expect(del.status, role).toBe(403);
      const ups = await call(data, '/api/data', token, {
        action: 'upsert', table: 'time_entries',
        data: { id: fx.a.timeEntryId, employee_id: fx.a.users.WORKER.id, clock_in_datetime: '2026-11-20T01:00:00Z', status: 'SUBMITTED' },
      });
      expect(ups.status, role).toBe(403);
    }
    const [row] = await sql`SELECT clock_out_datetime, status FROM time_entries WHERE id = ${fx.a.timeEntryId}`;
    expect(new Date(row.clock_out_datetime).toISOString()).toBe('2026-11-20T11:00:00.000Z');
    expect(row.status).toBe('APPROVED');
  });

  it('Freigabeberechtigte (Manager) dürfen korrigieren', async () => {
    const res = await call(data, '/api/data', await tokenFor(fx.a, 'MANAGER'), {
      action: 'update', table: 'time_entries', filters: { id: fx.a.timeEntryId },
      data: { clock_out_datetime: '2026-11-20T12:00:00Z' },
    });
    expect(res.status).toBe(200);
  });

  it('offene Zeiten bleiben für den Teamleiter änderbar', async () => {
    await sql`UPDATE time_entries SET status = 'SUBMITTED' WHERE id = ${fx.a.worker2TimeEntryId}`;
    const res = await call(data, '/api/data', await tokenFor(fx.a, 'LEADER'), {
      action: 'update', table: 'time_entries', filters: { id: fx.a.worker2TimeEntryId },
      data: { clock_out_datetime: '2026-11-20T10:00:00Z' },
    });
    expect(res.status).toBe(200);
  });
});

describe('Anmeldung', () => {
  const attempt = (password: string, ip: string) => login(new NextRequest('http://localhost/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip },
    body: JSON.stringify({ email: fx.a.users.ADMIN.email, password }),
  }));

  it('Konto wird auch bei wechselnden IP-Adressen nach 20 Fehlversuchen gesperrt', async () => {
    const hash = await bcrypt.hash('richtiges-passwort-123', 4);
    await sql`UPDATE users SET password_hash = ${hash} WHERE id = ${fx.a.users.ADMIN.id}`;
    for (let i = 0; i < 20; i++) expect((await attempt('falsch', `10.0.0.${i}`)).status).toBe(401);
    expect((await attempt('richtiges-passwort-123', '10.0.1.1')).status).toBe(429);
  }, 30_000);

  it('IP: X-Real-IP bzw. letzter Eintrag von X-Forwarded-For (der erste ist fälschbar)', () => {
    const req = (h: Record<string, string>) => new NextRequest('http://localhost/', { headers: h });
    expect(getRequestIp(req({ 'x-real-ip': '1.2.3.4', 'x-forwarded-for': '9.9.9.9, 1.2.3.4' }))).toBe('1.2.3.4');
    expect(getRequestIp(req({ 'x-forwarded-for': '9.9.9.9, 5.6.7.8' }))).toBe('5.6.7.8');
  });
});

describe('Lohnjournal', () => {
  it('Namen mit Formelzeichen werden entschärft', () => {
    const csv = lohnjournalCsv([{
      year: 2026, month: 11, version: 1, gross: 100, net: 80, payout: 80, employer_total: 20, payment_method: 'BAR',
      data: { employee: { name: '=HYPERLINK("http://x","klick")', personalNr: '+1' }, calc: {
        category: 'REGULAR', hours: { paid: 0, worked: 0 }, abzuege: { lohnsteuer: 0, soli: 0, kirchensteuer: 0, kv: 0, rv: 0, av: 0, pv: 0 },
        arbeitgeber: { kv: 0, rv: 0, av: 0, pv: 0, pauschsteuer: 0, u1: 0, u2: 0, insolvenzgeld: 0, total: 0 },
        steuerbrutto: 0, svBrutto: { kvPv: 0, rvAv: 0 }, summeSteuer: 0, summeSv: 0, netto: 80, pkvZuschuss: 0, auszahlung: 80,
        gesamtbrutto: 100, steuer: { klasse: 1 }, beitragsgruppe: '1111', personengruppe: '101', employed: {},
      } },
    } as never]);
    expect(csv).not.toMatch(/;=HYPERLINK|^=HYPERLINK/m);
    expect(csv).toContain(`'=HYPERLINK`);
  });
});
