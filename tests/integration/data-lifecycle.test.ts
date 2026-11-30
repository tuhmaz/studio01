/**
 * Datenexport (Art. 20 DSGVO) und Löschung nach Vertragsende.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { NextRequest } from 'next/server';
import { GET as companyExport } from '@/app/api/company-export/route';
import { GET as platformExport } from '@/app/api/platform/export/route';
import { POST as platform } from '@/app/api/platform/route';
import { withTenant } from '@/lib/db';
import { mailOutbox } from '@/lib/mail';
import { seedSampleData } from '@/lib/sample-data';
import { purgeCompanyData, retentionDays, retentionStatus, runRetention } from '@/lib/data-lifecycle';
import { seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;
const DAY = 86_400_000;

const get = (handler: (r: NextRequest) => Promise<Response>, token: string, path = '/api/company-export') =>
  handler(new NextRequest(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }));

async function zipOf(res: Response) {
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/zip');
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  return {
    names: Object.keys(files),
    json: (name: string) => JSON.parse(strFromU8(files[name])) as Record<string, unknown>[],
    text: (name: string) => strFromU8(files[name]),
    raw: (name: string) => files[name],
  };
}

async function operatorToken() {
  await sql`UPDATE users SET email = 'betreiber@plattform.test' WHERE id = ${fx.a.users.SUPER_ADMIN.id}`;
  return tokenFor(fx.a, 'SUPER_ADMIN', { email: 'betreiber@plattform.test' });
}

/** Testphase vor `days` Tagen beendet, kein Abo. */
const endTrial = (companyId: string, days: number) =>
  sql`UPDATE companies SET trial_ends_at = NOW() - make_interval(days => ${days}) WHERE id = ${companyId}`;

beforeEach(async () => {
  fx = await seed();
  mailOutbox.length = 0;
  process.env.PLATFORM_ADMIN_EMAILS = 'betreiber@plattform.test';
});
afterEach(() => {
  delete process.env.PLATFORM_ADMIN_EMAILS;
  delete process.env.NEXT_PUBLIC_APP_URL;
});

describe('Datenexport', () => {
  it('liefert alle Daten der eigenen Firma – und nur diese – ohne Passwort-Hashes', async () => {
    const z = await zipOf(await get(companyExport, await tokenFor(fx.a, 'ADMIN')));
    expect(z.names).toEqual(expect.arrayContaining([
      'LIESMICH.txt', 'daten/companies.json', 'daten/users.json', 'daten/users.csv',
      'daten/job_sites.json', 'daten/time_entries.json', 'daten/work_log_entries.json',
    ]));
    expect(z.names.some(n => n.includes('auth_tokens') || n.includes('push_tokens'))).toBe(false);

    const users = z.json('daten/users.json');
    expect(users.length).toBe(7);
    expect(new Set(users.map(u => u.company_id))).toEqual(new Set([fx.a.id]));
    expect(users.every(u => !('password_hash' in u))).toBe(true);
    expect(z.json('daten/companies.json').map(c => c.id)).toEqual([fx.a.id]);
    expect(z.json('daten/time_entries.json').map(t => t.id).sort()).toEqual([fx.a.timeEntryId, fx.a.worker2TimeEntryId].sort());

    const csv = z.text('daten/users.csv');
    expect([...z.raw('daten/users.csv').slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // BOM für Excel
    expect(csv).not.toContain('password_hash');
    expect(csv).not.toContain('@b.test');

    const [log] = await sql`SELECT action FROM audit_logs WHERE company_id = ${fx.a.id} AND action = 'company.exported'`;
    expect(log).toBeTruthy();
  });

  it('ist nur für Administratoren', async () => {
    for (const role of ['MANAGER', 'ACCOUNTANT', 'WORKER'] as const) {
      expect((await get(companyExport, await tokenFor(fx.a, role))).status).toBe(403);
    }
  });

  it('funktioniert auch nach Vertragsende (nur Lesen)', async () => {
    await endTrial(fx.a.id, 3);
    await zipOf(await get(companyExport, await tokenFor(fx.a, 'ADMIN')));
  });

  it('Plattform-Export nur für den Betreiber', async () => {
    const path = `/api/platform/export?companyId=${fx.b.id}`;
    expect((await get(platformExport, await tokenFor(fx.a, 'ADMIN'), path)).status).toBe(404);
    const op = await operatorToken();
    const z = await zipOf(await get(platformExport, op, path));
    expect(z.json('daten/companies.json').map(c => c.id)).toEqual([fx.b.id]);
  });
});

describe('Löschung nach Vertragsende', () => {
  it('kein Löschtermin, solange der Vertrag läuft oder die Firma befreit ist', async () => {
    expect((await retentionStatus(fx.a.id, sql)).deleteAfter).toBeNull();
    await endTrial(fx.a.id, 3);
    await sql`UPDATE companies SET billing_exempt = TRUE WHERE id = ${fx.a.id}`;
    expect((await retentionStatus(fx.a.id, sql)).deleteAfter).toBeNull();
  });

  it('Löschtermin = Vertragsende + Aufbewahrungsfrist', async () => {
    await endTrial(fx.a.id, 10);
    const s = await retentionStatus(fx.a.id, sql);
    expect(s.endedAt).not.toBeNull();
    expect(Date.parse(s.deleteAfter!) - Date.parse(s.endedAt!)).toBe(retentionDays() * DAY);
  });

  it('lehnt das Löschen bei laufendem Vertrag ab', async () => {
    await expect(purgeCompanyData(fx.a.id)).rejects.toThrow(/läuft noch/);
  });

  it('warnt 30 und 7 Tage vorher je einmal und löscht dann – nur die eine Firma', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test';
    await withTenant(fx.a.id, db => seedSampleData(db, { companyId: fx.a.id, actorId: fx.a.users.ADMIN.id, includeWinterLogs: true }));
    await sql`
      INSERT INTO payslips (company_id, employee_id, year, month, status, work_from, work_to, gross, net, payout, employer_total, payment_method, data)
      VALUES (${fx.a.id}, ${fx.a.users.WORKER.id}, 2026, 10, 'FINAL', '2026-09-21', '2026-10-20', 556, 556, 556, 700, 'UEBERWEISUNG', '{}')
    `;
    await sql`
      INSERT INTO billing_payments (id, company_id, kind, status, interval, seats, period_start, period_end, net_cents, vat_cents, gross_cents, description, paid_at)
      VALUES ('pay-a', ${fx.a.id}, 'first', 'paid', 'month', 3, '2026-01-01', '2026-02-01', 1000, 190, 1190, 'Abo', NOW())
    `;
    await sql`
      INSERT INTO invoices (id, company_id, number, payment_id, seller, buyer, lines, net_cents, vat_rate, vat_cents, gross_cents)
      VALUES ('inv-a', ${fx.a.id}, 'HP-2026-0001', 'pay-a', '{}', '{}', '[]', 1000, 19, 190, 1190)
    `;
    const [{ n: winterBefore }] = await sql`SELECT count(*)::int AS n FROM winter_service_logs WHERE company_id = ${fx.a.id}`;
    expect(winterBefore).toBeGreaterThan(0);

    const ended = retentionDays() - 25; // noch 25 Tage bis zur Löschung
    await endTrial(fx.a.id, ended);
    expect(await runRetention()).toEqual({ notified: 1, deleted: [] });
    expect(mailOutbox.at(-1)!.subject).toMatch(/gelöscht/);
    expect(mailOutbox.at(-1)!.text).toContain('/settings#datenexport');
    expect(await runRetention()).toEqual({ notified: 0, deleted: [] }); // nicht doppelt

    await endTrial(fx.a.id, retentionDays() - 5);
    expect((await runRetention()).notified).toBe(1);

    // Löschung ausgesetzt → nichts passiert
    await sql`UPDATE companies SET deletion_hold = TRUE WHERE id = ${fx.a.id}`;
    await endTrial(fx.a.id, retentionDays() + 1);
    expect((await runRetention()).deleted).toEqual([]);
    await sql`UPDATE companies SET deletion_hold = FALSE WHERE id = ${fx.a.id}`;

    expect((await runRetention()).deleted).toEqual([fx.a.id]);

    for (const table of ['users', 'job_sites', 'job_assignments', 'time_entries', 'work_log_entries', 'payslips', 'winter_service_logs', 'payroll_settlements']) {
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM ${sql(table)} WHERE company_id = ${fx.a.id}`;
      expect(n, table).toBe(0);
    }
    // Unsere eigenen Unterlagen bleiben.
    const [company] = await sql`SELECT data_deleted_at FROM companies WHERE id = ${fx.a.id}`;
    expect(company.data_deleted_at).not.toBeNull();
    expect(await sql`SELECT id FROM invoices WHERE company_id = ${fx.a.id}`).toHaveLength(1);
    expect(await sql`SELECT id FROM billing_payments WHERE company_id = ${fx.a.id}`).toHaveLength(1);
    const [log] = await sql`SELECT new_value FROM audit_logs WHERE company_id = ${fx.a.id} AND action = 'company.data_deleted'`;
    const value = typeof log.new_value === 'string' ? JSON.parse(log.new_value) : log.new_value;
    expect(value.forced).toBe(false);

    // Firma B unberührt
    const [{ n: bUsers }] = await sql`SELECT count(*)::int AS n FROM users WHERE company_id = ${fx.b.id}`;
    expect(bUsers).toBe(7);

    // Abgeschlossene Abrechnungen sind außerhalb des Löschlaufs weiter unlöschbar.
    await sql`
      INSERT INTO payslips (company_id, employee_id, year, month, status, work_from, work_to, gross, net, payout, employer_total, payment_method, data)
      VALUES (${fx.b.id}, ${fx.b.users.WORKER.id}, 2026, 10, 'FINAL', '2026-09-21', '2026-10-20', 556, 556, 556, 700, 'UEBERWEISUNG', '{}')
    `;
    await expect(sql`DELETE FROM payslips WHERE company_id = ${fx.b.id}`).rejects.toThrow(/nicht gelöscht/);
  });

  it('Hinweise werden zurückgesetzt, wenn wieder bezahlt wird', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test';
    await endTrial(fx.a.id, retentionDays() - 20);
    await runRetention();
    expect((await sql`SELECT retention_notices FROM companies WHERE id = ${fx.a.id}`)[0].retention_notices).toBe(1);
    await sql`UPDATE companies SET billing_exempt = TRUE WHERE id = ${fx.a.id}`; // wie ein neues Abo
    await sql`UPDATE companies SET billing_exempt = FALSE, trial_ends_at = NOW() + interval '30 days' WHERE id = ${fx.a.id}`;
    await runRetention();
    expect((await sql`SELECT retention_notices FROM companies WHERE id = ${fx.a.id}`)[0].retention_notices).toBe(0);
  });

  it('Plattform: sofort löschen nur mit Firmen-ID als Bestätigung', async () => {
    const op = await operatorToken();
    const post = (body: unknown) => platform(new NextRequest('http://localhost/api/platform', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${op}` }, body: JSON.stringify(body),
    })).then(async r => ({ status: r.status, json: await r.json() }));

    expect((await post({ action: 'purge', companyId: fx.b.id, confirm: 'falsch' })).status).toBe(400);
    expect((await post({ action: 'deletion_hold', companyId: fx.b.id, hold: true })).status).toBe(200);
    const r = await post({ action: 'purge', companyId: fx.b.id, confirm: fx.b.id });
    expect(r.status).toBe(200);
    expect(r.json.data.tables.users).toBe(7);
    expect((await post({ action: 'purge', companyId: fx.b.id, confirm: fx.b.id })).status).toBe(409);
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM users WHERE company_id = ${fx.a.id}`;
    expect(n).toBe(7);
  });
});
