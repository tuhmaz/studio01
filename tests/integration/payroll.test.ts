/**
 * Entgeltabrechnung: Berechnung aus der Zeiterfassung, Arbeitszeitkonto,
 * Abschluss (unveränderlich), Korrektur, Exporte und Rechte.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as payroll } from '@/app/api/payroll/route';
import { GET as payrollExport } from '@/app/api/payroll/export/route';
import { POST as data } from '@/app/api/data/route';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;

async function setupWorkers() {
  // Minijobber mit 45 Std. im Zeitraum 21.10.–20.11.2026, davon ein Tag an einem Fernobjekt
  await sql`
    UPDATE users SET contract_type = 'MINIJOB', pay_type = 'HOURLY', hourly_rate = 15, contract_start = '2025-01-01',
                     steuer_id = '86095742719', sv_nr = '65180539W001', iban = 'DE89370400440532013000',
                     street = 'Weg 1', postal_code = '39104', city = 'Magdeburg', birth_date = '1990-01-01'
     WHERE id = ${fx.a.users.WORKER.id}
  `;
  await sql`DELETE FROM time_entries WHERE company_id = ${fx.a.id}`;
  for (let d = 0; d < 9; d++) {
    const day = `2026-11-${String(2 + d).padStart(2, '0')}`;
    await sql`
      INSERT INTO time_entries (id, company_id, employee_id, job_site_id, status, clock_in_datetime, clock_out_datetime, actual_work_minutes)
      VALUES (${`te-mj-${d}`}, ${fx.a.id}, ${fx.a.users.WORKER.id}, ${fx.a.jobSiteId}, 'APPROVED',
              ${`${day}T07:00:00Z`}, ${`${day}T12:00:00Z`}, 300)
    `;
  }
  // nicht abgegebener Eintrag zählt nicht
  await sql`
    INSERT INTO time_entries (id, company_id, employee_id, job_site_id, status, clock_in_datetime, actual_work_minutes)
    VALUES ('te-open', ${fx.a.id}, ${fx.a.users.WORKER.id}, ${fx.a.jobSiteId}, 'OPEN', '2026-11-12T07:00:00Z', 600)
  `;
  // Vollzeit mit Monatsgehalt
  await sql`
    UPDATE users SET contract_type = 'VOLLZEIT', pay_type = 'MONTHLY', monthly_salary = 3000, contract_start = '2024-01-01',
                     steuer_id = '86095742719', krankenkasse = 'AOK Sachsen-Anhalt', kv_zusatz_rate = 2.9,
                     iban = 'DE89370400440532013000', birth_date = '1985-03-01', pv_kinder = 1
     WHERE id = ${fx.a.worker2.id}
  `;
}

beforeEach(async () => {
  fx = await seed();
  await setupWorkers();
});

const admin = () => tokenFor(fx.a, 'ADMIN');
const nov = { year: 2026, month: 11 };

describe('Berechnung', () => {
  it('Übersicht enthält Minijob und Vollzeit, ohne Admin; Zeitkonto statt Barzahlung', async () => {
    const res = await call(payroll, '/api/payroll', await admin(), { action: 'overview', ...nov });
    expect(res.status).toBe(200);
    const names = res.json.data.employees.map((e: any) => e.id);
    expect(names).toContain(fx.a.users.WORKER.id);
    expect(names).toContain(fx.a.worker2.id);
    expect(names).not.toContain(fx.a.users.ADMIN.id);
    const mj = res.json.data.employees.find((e: any) => e.id === fx.a.users.WORKER.id);
    expect(mj.preview.hours.worked).toBe(45 * 60);
    expect(mj.preview.gross).toBe(603);
    expect(mj.preview.hours.zeitkontoAfter).toBe(45 * 60 - 2412);
    const vz = res.json.data.employees.find((e: any) => e.id === fx.a.worker2.id);
    expect(vz.preview.gross).toBe(3000);
    expect(vz.preview.net).toBeLessThan(2400);
  });

  it('Fernobjekt: Fahrtabzug max. 60 Minuten pro Tag', async () => {
    await sql`UPDATE job_sites SET distance_from_hq = 120 WHERE id = ${fx.a.jobSiteId}`;
    const res = await call(payroll, '/api/payroll', await admin(), { action: 'overview', ...nov });
    const mj = res.json.data.employees.find((e: any) => e.id === fx.a.users.WORKER.id);
    expect(mj.preview.hours.worked).toBe(9 * (300 - 60));
  });

  it('Nahes Objekt: kein Fahrtabzug, auch wenn die App beim Ausstempeln −60 gespeichert hat (Teamleiter)', async () => {
    await sql`UPDATE job_sites SET distance_from_hq = 60, is_remote = FALSE WHERE id = ${fx.a.jobSiteId}`;
    await sql`UPDATE time_entries SET travel_bonus_minutes = -60 WHERE employee_id = ${fx.a.users.WORKER.id}`;
    const res = await call(payroll, '/api/payroll', await admin(), { action: 'overview', ...nov });
    const mj = res.json.data.employees.find((e: any) => e.id === fx.a.users.WORKER.id);
    expect(mj.preview.hours.worked).toBe(45 * 60);
  });

  it('Jahr ohne amtliche Werte wird klar abgelehnt', async () => {
    const res = await call(payroll, '/api/payroll', await admin(), { action: 'overview', year: 2031, month: 1 });
    expect(res.status).toBe(200);
    expect(res.json.data.unsupported).toMatch(/noch nicht/);
    const calc = await call(payroll, '/api/payroll', await admin(), { action: 'calculate', year: 2031, month: 1 });
    expect(calc.status).toBe(409);
  });
});

describe('Abschluss, Unveränderlichkeit, Korrektur', () => {
  it('Entwurf → abgeschlossen; Zeitkonto läuft in den Folgemonat', async () => {
    const calc = await call(payroll, '/api/payroll', await admin(), { action: 'calculate', ...nov });
    expect(calc.status).toBe(200);
    const ids = calc.json.data
      .filter((p: any) => [fx.a.users.WORKER.id, fx.a.worker2.id].includes(p.employeeId)).map((p: any) => p.id);
    expect(ids).toHaveLength(2);
    const fin = await call(payroll, '/api/payroll', await admin(), { action: 'finalize', ids });
    expect(fin.status).toBe(200);
    expect(fin.json.data.finalized).toHaveLength(2);

    // Abgeschlossen = unveränderlich, auch direkt in der Datenbank
    await expect(sql`UPDATE payslips SET gross = 1 WHERE id = ${ids[0]}`).rejects.toThrow(/unveränderlich/);
    await expect(sql`DELETE FROM payslips WHERE id = ${ids[0]}`).rejects.toThrow(/nicht gelöscht/);

    // Neuberechnung lässt abgeschlossene Monate in Ruhe
    const again = await call(payroll, '/api/payroll', await admin(), { action: 'calculate', ...nov });
    expect(again.json.data.map((p: any) => p.employeeId)).not.toContain(fx.a.worker2.id);

    // Dezember: Guthaben aus November wird abgebaut
    const dec = await call(payroll, '/api/payroll', await admin(), { action: 'overview', year: 2026, month: 12 });
    const mj = dec.json.data.employees.find((e: any) => e.id === fx.a.users.WORKER.id);
    expect(mj.preview.hours.zeitkontoBefore).toBe(45 * 60 - 2412);
  });

  it('Korrektur erzeugt Version 2 und ersetzt die alte erst beim Abschluss', async () => {
    const calc = await call(payroll, '/api/payroll', await admin(), { action: 'calculate', ...nov, employeeIds: [fx.a.worker2.id] });
    const id = calc.json.data[0].id;
    await call(payroll, '/api/payroll', await admin(), { action: 'finalize', ids: [id] });
    await sql`UPDATE users SET monthly_salary = 3200 WHERE id = ${fx.a.worker2.id}`;

    const corr = await call(payroll, '/api/payroll', await admin(), { action: 'correct', id });
    expect(corr.status).toBe(200);
    expect(corr.json.data).toMatchObject({ version: 2, status: 'DRAFT', gross: 3200 });
    const dup = await call(payroll, '/api/payroll', await admin(), { action: 'correct', id });
    expect(dup.status).toBe(409);

    await call(payroll, '/api/payroll', await admin(), { action: 'finalize', ids: [corr.json.data.id] });
    const rows = await sql`SELECT version, status FROM payslips WHERE employee_id = ${fx.a.worker2.id} ORDER BY version`;
    expect(rows).toEqual([{ version: 1, status: 'SUPERSEDED' }, { version: 2, status: 'FINAL' }]);
  });

  it('fehlende Krankenkasse oder Mindestlohn-Verstoß blockieren den Abschluss', async () => {
    await sql`UPDATE users SET krankenkasse = NULL WHERE id = ${fx.a.worker2.id}`;
    await sql`UPDATE users SET hourly_rate = 12 WHERE id = ${fx.a.users.WORKER.id}`;
    const calc = await call(payroll, '/api/payroll', await admin(), { action: 'calculate', ...nov });
    const ids = calc.json.data
      .filter((p: any) => [fx.a.users.WORKER.id, fx.a.worker2.id].includes(p.employeeId)).map((p: any) => p.id);
    const fin = await call(payroll, '/api/payroll', await admin(), { action: 'finalize', ids });
    expect(fin.json.data.finalized).toHaveLength(0);
    expect(fin.json.data.blocked).toHaveLength(2);
    expect(fin.json.data.blocked.flatMap((b: any) => b.reasons).join(' ')).toMatch(/Krankenkasse.*|Mindestlohn/);
  });
});

describe('Rechte und Mandantentrennung', () => {
  it('Beschäftigte sehen nur eigene abgeschlossene Abrechnungen', async () => {
    const calc = await call(payroll, '/api/payroll', await admin(), { action: 'calculate', ...nov });
    const own = calc.json.data.find((p: any) => p.employeeId === fx.a.users.WORKER.id);
    const other = calc.json.data.find((p: any) => p.employeeId === fx.a.worker2.id);
    const worker = await tokenFor(fx.a, 'WORKER');
    expect((await call(payroll, '/api/payroll', worker, { action: 'get', id: own.id })).status).toBe(403); // Entwurf
    await call(payroll, '/api/payroll', await admin(), { action: 'finalize', ids: [own.id, other.id] });
    expect((await call(payroll, '/api/payroll', worker, { action: 'get', id: own.id })).status).toBe(200);
    expect((await call(payroll, '/api/payroll', worker, { action: 'get', id: other.id })).status).toBe(403);
    expect((await call(payroll, '/api/payroll', worker, { action: 'overview', ...nov })).status).toBe(403);
  });

  it('andere Firma: keine Abrechnungen sichtbar oder änderbar', async () => {
    const calc = await call(payroll, '/api/payroll', await admin(), { action: 'calculate', ...nov });
    const id = calc.json.data[0].id;
    const tokenB = await tokenFor(fx.b, 'ADMIN');
    expect((await call(payroll, '/api/payroll', tokenB, { action: 'get', id })).status).toBe(404);
    expect((await call(payroll, '/api/payroll', tokenB, { action: 'discard', id })).status).toBe(404);
    const fin = await call(payroll, '/api/payroll', tokenB, { action: 'finalize', ids: [id] });
    expect(fin.json.data.finalized).toHaveLength(0);
    expect((await call(payroll, '/api/payroll', tokenB, { action: 'preview', employeeId: fx.a.worker2.id, ...nov })).status).toBe(404);
  });

  it('Lohnbuchhaltung rechnet, darf aber nicht abschließen', async () => {
    const acc = await tokenFor(fx.a, 'ACCOUNTANT');
    const calc = await call(payroll, '/api/payroll', acc, { action: 'calculate', ...nov });
    expect(calc.status).toBe(200);
    expect(calc.json.data.map((p: any) => p.employeeId)).toContain(fx.a.users.ACCOUNTANT.id);
    const fin = await call(payroll, '/api/payroll', acc, { action: 'finalize', ids: [calc.json.data[0].id] });
    expect(fin.status).toBe(403);
  });
});

describe('Stammdaten über /api/data', () => {
  it('IBAN wird geprüft und vereinheitlicht', async () => {
    const bad = await call(data, '/api/data', await admin(), {
      action: 'update', table: 'users', filters: { id: fx.a.worker2.id }, data: { iban: 'DE89370400440532013001' },
    });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/IBAN/);
    const ok = await call(data, '/api/data', await admin(), {
      action: 'update', table: 'users', filters: { id: fx.a.worker2.id }, data: { iban: 'de89 3704 0044 0532 0130 00', konfession: 'rk' },
    });
    expect(ok.status).toBe(200);
    const [row] = await sql`SELECT iban, konfession, has_church_tax FROM users WHERE id = ${fx.a.worker2.id}`;
    expect(row).toEqual({ iban: 'DE89370400440532013000', konfession: 'rk', has_church_tax: true });
  });

  it('Bankdaten: nicht für Teamleiter/Manager lesbar; Lohnbuchhaltung darf sie pflegen', async () => {
    const leader = await call(data, '/api/data', await tokenFor(fx.a, 'LEADER'), {
      action: 'query', table: 'users', filters: { id: fx.a.worker2.id }, select: 'id,iban',
    });
    expect(leader.status).toBe(403);
    const manager = await call(data, '/api/data', await tokenFor(fx.a, 'MANAGER'), {
      action: 'query', table: 'users', filters: { id: fx.a.worker2.id },
    });
    expect(manager.json.data[0]).not.toHaveProperty('iban');
    const acc = await tokenFor(fx.a, 'ACCOUNTANT');
    const write = await call(data, '/api/data', acc, {
      action: 'update', table: 'users', filters: { id: fx.a.worker2.id }, data: { krankenkasse: 'TK', bic: 'COBADEFFXXX' },
    });
    expect(write.status).toBe(200);
    const role = await call(data, '/api/data', acc, {
      action: 'update', table: 'users', filters: { id: fx.a.worker2.id }, data: { role: 'ADMIN' },
    });
    expect(role.status).toBe(403);
  });
});

describe('Exporte', () => {
  async function finalizeAll() {
    const calc = await call(payroll, '/api/payroll', await admin(), { action: 'calculate', ...nov });
    await call(payroll, '/api/payroll', await admin(), { action: 'finalize', ids: calc.json.data.map((p: any) => p.id) });
  }
  const get = async (q: string, token: string) => payrollExport(new NextRequest(`http://localhost/api/payroll/export?${q}`, {
    headers: { authorization: `Bearer ${token}` },
  }));

  it('Lohnjournal nur mit abgeschlossenen Abrechnungen', async () => {
    expect((await get('kind=journal&year=2026&month=11', await admin())).status).toBe(409);
    await finalizeAll();
    const res = await get('kind=journal&year=2026&month=11', await admin());
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv.split('\r\n')[0]).toContain('Gesamtbrutto;Steuerbrutto');
    expect(csv).toContain('603,00');
    expect(csv).toContain('3000,00');
  });

  it('SEPA-Datei braucht das Firmenkonto und enthält die Auszahlungsbeträge', async () => {
    await finalizeAll();
    expect((await get('kind=sepa&year=2026&month=11', await admin())).status).toBe(409);
    await sql`UPDATE companies SET payroll_iban = 'DE02120300000000202051' WHERE id = ${fx.a.id}`;
    const res = await get('kind=sepa&year=2026&month=11', await admin());
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('pain.001.001.09');
    expect(body).toContain('<NbOfTxs>2</NbOfTxs>');
    expect(body).toContain('<Cd>SALA</Cd>');
    expect((await get('kind=sepa&year=2026&month=11', await tokenFor(fx.a, 'MANAGER'))).status).toBe(403);
  });
});
