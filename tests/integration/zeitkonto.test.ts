/**
 * Arbeitszeitkonto: Übersicht, Auszahlung festlegen, Korrekturbuchungen,
 * Verlauf mit 12-Monats-Frist, Anfangsbestand, eigene Ansicht (App).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as payroll } from '@/app/api/payroll/route';
import { POST as data } from '@/app/api/data/route';
import { GET as payrollExport } from '@/app/api/payroll/export/route';
import { NextRequest } from 'next/server';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;
const nov = { year: 2026, month: 11 };
const dec = { year: 2026, month: 12 };
const LIMIT = Math.floor((603 / 15) * 60); // 2412 Min. = 40:12 Std.

/** Minijob 15 €/Std., Soll 40 Std.; 45 Std. im November-Zeitraum, 30 Std. im Dezember-Zeitraum. */
async function setup() {
  await sql`
    UPDATE users SET contract_type = 'MINIJOB', pay_type = 'HOURLY', hourly_rate = 15, contract_start = '2025-01-01',
                     monthly_target_hours = 40, steuer_id = '86095742719', sv_nr = '65180539W001',
                     iban = 'DE89370400440532013000', street = 'Weg 1', postal_code = '39104', city = 'Magdeburg',
                     birth_date = '1990-01-01'
     WHERE id = ${fx.a.users.WORKER.id}
  `;
  await sql`DELETE FROM time_entries WHERE company_id = ${fx.a.id}`;
  const add = async (id: string, day: string, minutes: number) => sql`
    INSERT INTO time_entries (id, company_id, employee_id, job_site_id, status, clock_in_datetime, clock_out_datetime, actual_work_minutes)
    VALUES (${id}, ${fx.a.id}, ${fx.a.users.WORKER.id}, ${fx.a.jobSiteId}, 'APPROVED', ${`${day}T07:00:00Z`}, ${`${day}T12:00:00Z`}, ${minutes})
  `;
  for (let d = 0; d < 9; d++) await add(`nov-${d}`, `2026-11-${String(2 + d).padStart(2, '0')}`, 300);   // 45 Std.
  for (let d = 0; d < 6; d++) await add(`dec-${d}`, `2026-12-${String(1 + d).padStart(2, '0')}`, 300);   // 30 Std.
}

beforeEach(async () => {
  fx = await seed();
  await setup();
});

const admin = () => tokenFor(fx.a, 'ADMIN');
const accountOf = async (period: { year: number; month: number }) => {
  const r = await call(payroll, '/api/payroll', await admin(), { action: 'zeitkonten', ...period });
  expect(r.status).toBe(200);
  return r.json.data.accounts.find((a: { id: string }) => a.id === fx.a.users.WORKER.id);
};

async function finalize(period: { year: number; month: number }) {
  const token = await admin();
  const calc = await call(payroll, '/api/payroll', token, { action: 'calculate', ...period, employeeIds: [fx.a.users.WORKER.id] });
  const fin = await call(payroll, '/api/payroll', token, { action: 'finalize', ids: [calc.json.data[0].id] });
  expect(fin.json.data.blocked).toEqual([]);
}

describe('Übersicht', () => {
  it('zeigt Stand vorher, gearbeitet, ausgezahlt, nachher – nur für Konten-Führende', async () => {
    const a = await accountOf(nov);
    expect(a).toMatchObject({ before: 0, worked: 45 * 60, paid: LIMIT, after: 45 * 60 - LIMIT, limit: LIMIT, planned: false, status: 'OPEN' });
    const r = await call(payroll, '/api/payroll', await admin(), { action: 'zeitkonten', ...nov });
    expect(r.json.data.accounts.map((x: { id: string }) => x.id)).not.toContain(fx.a.worker2.id);
  });

  it('Mitarbeiter ohne Lohnrechte sehen die Übersicht nicht', async () => {
    const r = await call(payroll, '/api/payroll', await tokenFor(fx.a, 'WORKER'), { action: 'zeitkonten', ...nov });
    expect(r.status).toBe(403);
  });
});

describe('Auszahlung festlegen', () => {
  it('weniger auszahlen → mehr bleibt auf dem Konto; Entwurf wird neu gerechnet', async () => {
    const r = await call(payroll, '/api/payroll', await admin(), {
      action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: 40 * 60, note: 'Absprache 28.11.',
    });
    expect(r.status).toBe(200);
    expect(r.json.data[0].hours).toMatchObject({ paid: 2400, zeitkontoAfter: 45 * 60 - 2400 });
    expect(r.json.data[0].gross).toBe(600);
    const a = await accountOf(nov);
    expect(a).toMatchObject({ paid: 2400, after: 300, planned: true, plan: { minutes: 2400, note: 'Absprache 28.11.' } });
  });

  it('über der Minijob-Grenze oder unter den vereinbarten Stunden: Abschluss gesperrt', async () => {
    const token = await admin();
    let r = await call(payroll, '/api/payroll', token, { action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: 42 * 60 });
    expect(r.json.data[0].warnings.map((w: { code: string }) => w.code)).toContain('plan_over_limit');
    let fin = await call(payroll, '/api/payroll', token, { action: 'finalize', ids: [r.json.data[0].id] });
    expect(fin.json.data.finalized).toHaveLength(0);

    r = await call(payroll, '/api/payroll', token, { action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: 20 * 60 });
    expect(r.json.data[0].warnings.map((w: { code: string }) => w.code)).toContain('plan_below_minimum');
    fin = await call(payroll, '/api/payroll', token, { action: 'finalize', ids: [r.json.data[0].id] });
    expect(fin.json.data.blocked[0].reasons.join(' ')).toMatch(/MiLoG/);
  });

  it('zurück auf automatisch', async () => {
    const token = await admin();
    await call(payroll, '/api/payroll', token, { action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: 2400 });
    const r = await call(payroll, '/api/payroll', token, { action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: null });
    expect(r.json.data[0].hours.paid).toBe(LIMIT);
    expect(await sql`SELECT 1 FROM payroll_hour_plans`).toHaveLength(0);
  });

  it('abgeschlossener Monat lässt sich nicht mehr ändern; Buchhaltung ohne payroll.manage auch nicht', async () => {
    await finalize(nov);
    const r = await call(payroll, '/api/payroll', await admin(), { action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: 2400 });
    expect(r.status).toBe(409);
    const m = await call(payroll, '/api/payroll', await tokenFor(fx.a, 'MANAGER'), { action: 'set_hours', ...dec, employeeId: fx.a.users.WORKER.id, paidMinutes: 2400 });
    expect(m.status).toBe(403);
  });

  it('Guthaben wird im schwächeren Monat ausgezahlt', async () => {
    await call(payroll, '/api/payroll', await admin(), { action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: 2400 });
    await finalize(nov);                    // Konto danach 5 Std.
    const d = await accountOf(dec);
    expect(d).toMatchObject({ before: 300, worked: 30 * 60, paid: 35 * 60, after: 0 });
  });
});

describe('Korrekturen, Verlauf, Anfangsbestand', () => {
  it('Korrektur mit Grund; keine Minusstunden; abgeschlossene Monate gesperrt; unveränderlich', async () => {
    const token = await admin();
    const bad = await call(payroll, '/api/payroll', token, { action: 'zeitkonto_adjust', ...nov, employeeId: fx.a.users.WORKER.id, minutes: -60, reason: 'Test' });
    expect(bad.status).toBe(400);
    const noReason = await call(payroll, '/api/payroll', token, { action: 'zeitkonto_adjust', ...nov, employeeId: fx.a.users.WORKER.id, minutes: 60, reason: '' });
    expect(noReason.status).toBe(400);
    const ok = await call(payroll, '/api/payroll', token, {
      action: 'zeitkonto_adjust', ...nov, employeeId: fx.a.users.WORKER.id, minutes: 120, reason: 'Nachtrag 14.10. vergessen',
    });
    expect(ok.json.data).toMatchObject({ balanceBefore: 0, balanceAfter: 120 });
    expect((await accountOf(nov)).before).toBe(120);

    await finalize(nov);
    const late = await call(payroll, '/api/payroll', token, { action: 'zeitkonto_adjust', ...nov, employeeId: fx.a.users.WORKER.id, minutes: 60, reason: 'zu spät' });
    expect(late.status).toBe(409);
    await expect(sql`UPDATE zeitkonto_adjustments SET minutes = 999`).rejects.toThrow(/unveränderlich/);
    await expect(sql`DELETE FROM zeitkonto_adjustments`).rejects.toThrow(/unveränderlich/);
  });

  it('Verlauf: Monate, Posten mit Ausgleichsfrist; Mitarbeiter sieht nur das eigene Konto', async () => {
    await finalize(nov);
    const own = await call(payroll, '/api/payroll', await tokenFor(fx.a, 'WORKER'), { action: 'zeitkonto_ledger', employeeId: fx.a.users.WORKER.id });
    expect(own.status).toBe(200);
    expect(own.json.data).toMatchObject({ active: true, balance: 45 * 60 - LIMIT });
    expect(own.json.data.months[0]).toMatchObject({ year: 2026, month: 11, worked: 2700, paid: LIMIT });
    expect(own.json.data.lots).toEqual([expect.objectContaining({ year: 2026, month: 11, minutes: 2700 - LIMIT, dueYear: 2027, dueMonth: 11 })]);

    const other = await call(payroll, '/api/payroll', await tokenFor(fx.a, 'WORKER'), { action: 'zeitkonto_ledger', employeeId: fx.a.worker2.id });
    expect(other.status).toBe(403);
  });

  it('Posten kurz vor Fristende werden gemeldet', async () => {
    await sql`
      INSERT INTO zeitkonto_adjustments (company_id, employee_id, year, month, minutes, reason)
      VALUES (${fx.a.id}, ${fx.a.users.WORKER.id}, 2025, 12, 300, 'Altbestand')
    `;
    const a = await accountOf(nov);
    expect(a.before).toBe(300);
    expect(a.dueSoon).toEqual([expect.objectContaining({ year: 2025, month: 12, minutes: 300, dueYear: 2026, dueMonth: 12, monthsLeft: 1 })]);
  });

  it('Anfangsbestand über „Mitarbeiter bearbeiten“, validiert und protokolliert', async () => {
    const token = await admin();
    const bad = await call(data, '/api/data', token, {
      action: 'update', table: 'users', filters: { id: fx.a.users.WORKER.id }, data: { zeitkonto_start_minutes: -5 },
    });
    expect(bad.status).toBe(400);
    const ok = await call(data, '/api/data', token, {
      action: 'update', table: 'users', filters: { id: fx.a.users.WORKER.id }, data: { zeitkonto_start_minutes: 600 },
    });
    expect(ok.status).toBe(200);
    expect((await accountOf(nov)).before).toBe(600);
    const [log] = await sql`SELECT old_value, new_value FROM audit_logs WHERE action = 'payroll.zeitkonto_start' AND entity_id = ${fx.a.users.WORKER.id}`;
    const parse = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);
    expect(parse(log.old_value)).toEqual({ minutes: 0 });
    expect(parse(log.new_value)).toEqual({ minutes: 600 });
  });

  it('Arbeitszeitkonto auch für Stundenlöhner ohne Minijob (eingeschaltet)', async () => {
    await sql`
      UPDATE users SET contract_type = 'TEILZEIT', zeitkonto_enabled = TRUE, krankenkasse = 'AOK Sachsen-Anhalt', monthly_target_hours = 40
       WHERE id = ${fx.a.users.WORKER.id}
    `;
    const a = await accountOf(nov);
    expect(a).toMatchObject({ limit: null, worked: 2700, paid: 2400, after: 300, minimum: 2400 });
  });
});

describe('Monate ohne Arbeit', () => {
  it('Auszahlung aus dem Guthaben, wenn im Monat nicht gearbeitet wurde', async () => {
    await sql`DELETE FROM time_entries WHERE company_id = ${fx.a.id} AND clock_in_datetime >= '2026-12-01'`;
    await sql`UPDATE users SET zeitkonto_start_minutes = 100 * 60 WHERE id = ${fx.a.users.WORKER.id}`;
    expect(await accountOf(dec)).toMatchObject({ before: 6000, worked: 0, paid: LIMIT, after: 6000 - LIMIT, minimum: 0 });
    const r = await call(payroll, '/api/payroll', await admin(), { action: 'set_hours', ...dec, employeeId: fx.a.users.WORKER.id, paidMinutes: 20 * 60 });
    expect(r.json.data[0]).toMatchObject({ gross: 300, hours: { worked: 0, paid: 1200, zeitkontoAfter: 4800 } });
  });
});

describe('Zahlungsart je Monat, Datum des Anfangsbestands', () => {
  it('bar nur für diesen Monat; Stunden bleiben automatisch, wenn nur die Zahlungsart geändert wird', async () => {
    const token = await admin();
    const r = await call(payroll, '/api/payroll', token, { action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: null, paymentMethod: 'BAR' });
    expect(r.status).toBe(200);
    expect(r.json.data[0]).toMatchObject({ paymentMethod: 'BAR', hours: { paid: LIMIT, planned: false } });
    expect(await accountOf(nov)).toMatchObject({ paymentMethod: 'BAR', planned: false, plan: { minutes: null, paymentMethod: 'BAR' } });
    // Dezember bleibt bei der Einstellung des Mitarbeiters
    expect((await accountOf(dec)).paymentMethod).toBe('UEBERWEISUNG');

    // Stunden festlegen lässt die Zahlungsart stehen
    const s = await call(payroll, '/api/payroll', token, { action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: 2400 });
    expect(s.json.data[0]).toMatchObject({ paymentMethod: 'BAR', hours: { paid: 2400 } });

    // beides zurück → Eintrag weg
    await call(payroll, '/api/payroll', token, { action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: null, paymentMethod: null });
    expect(await sql`SELECT 1 FROM payroll_hour_plans`).toHaveLength(0);
    const bad = await call(payroll, '/api/payroll', token, { action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paymentMethod: 'SCHECK' });
    expect(bad.status).toBe(400);
  });

  it('Frist des Anfangsbestands läuft ab dem Erfassungsmonat, nicht ab Vertragsbeginn', async () => {
    const ok = await call(data, '/api/data', await admin(), {
      action: 'update', table: 'users', filters: { id: fx.a.users.WORKER.id }, data: { zeitkonto_start_minutes: 600 },
    });
    expect(ok.status).toBe(200);
    const [u] = await sql`SELECT zeitkonto_start_date::text AS d FROM users WHERE id = ${fx.a.users.WORKER.id}`;
    expect(u.d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const led = await call(payroll, '/api/payroll', await admin(), { action: 'zeitkonto_ledger', employeeId: fx.a.users.WORKER.id });
    const lot = led.json.data.lots.find((l: { label: string }) => l.label === 'Anfangsbestand');
    expect(`${lot.year}-${String(lot.month).padStart(2, '0')}`).toBe(u.d.slice(0, 7));
  });
});

describe('Auszahlung aufteilen: Überweisung + bar', () => {
  it('Netto anteilig nach Stunden; SEPA nur mit dem Überweisungsanteil; Journal zeigt beides', async () => {
    const token = await admin();
    const r = await call(payroll, '/api/payroll', token, {
      action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: 2400, cashMinutes: 900,
    });
    expect(r.status).toBe(200);
    const slip = r.json.data[0];
    expect(slip.paymentMethod).toBe('GEMISCHT');
    const [row] = await sql`SELECT payout, data FROM payslips WHERE id = ${slip.id}`;
    const z = row.data.calc.zahlung;
    expect(z.barMinutes).toBe(900);
    expect(z.ueberweisungMinutes).toBe(1500);
    expect(z.bar).toBe(Math.round(Number(row.payout) * 900 / 2400 * 100) / 100);
    expect(Math.round((z.bar + z.ueberweisung) * 100)).toBe(Math.round(Number(row.payout) * 100));

    const acc = await accountOf(nov);
    expect(acc).toMatchObject({ paymentMethod: 'GEMISCHT', paid: 2400, plan: { minutes: 2400, cashMinutes: 900 } });

    // nur Zahlungsart ändern hebt die Aufteilung nicht auf, Baranteil > Stunden ist ungültig
    const bad = await call(payroll, '/api/payroll', token, { action: 'set_hours', ...nov, employeeId: fx.a.users.WORKER.id, paidMinutes: 600 });
    expect(bad.status).toBe(400);

    await finalize(nov);
    await sql`UPDATE companies SET payroll_iban = 'DE02120300000000202051' WHERE id = ${fx.a.id}`;
    const get = async (q: string) => payrollExport(new NextRequest(`http://localhost/api/payroll/export?${q}`, {
      headers: { authorization: `Bearer ${token}` },
    }));
    const sepa = await (await get('kind=sepa&year=2026&month=11')).text();
    expect(sepa).toContain(`<InstdAmt Ccy="EUR">${z.ueberweisung.toFixed(2)}</InstdAmt>`);
    const csv = await (await get('kind=journal&year=2026&month=11')).text();
    expect(csv).toContain(`Überweisung ${z.ueberweisung.toFixed(2).replace('.', ',')} / bar ${z.bar.toFixed(2).replace('.', ',')}`);
  });
});

describe('Arbeitszeitkonto für Teilzeit/Midijob einschalten', () => {
  it('Stundenlöhner ohne Konto erscheinen als Kandidaten und lassen sich einschalten', async () => {
    await sql`
      UPDATE users SET contract_type = 'MIDIJOB', zeitkonto_enabled = FALSE, krankenkasse = 'AOK Sachsen-Anhalt', monthly_target_hours = 0, hourly_rate = 15
       WHERE id = ${fx.a.users.WORKER.id}
    `;
    const token = await admin();
    let r = await call(payroll, '/api/payroll', token, { action: 'zeitkonten', ...nov });
    expect(r.json.data.accounts.map((a: { id: string }) => a.id)).not.toContain(fx.a.users.WORKER.id);
    expect(r.json.data.candidates).toEqual(expect.arrayContaining([expect.objectContaining({ id: fx.a.users.WORKER.id, contractType: 'MIDIJOB' })]));

    const worker = await call(payroll, '/api/payroll', await tokenFor(fx.a, 'WORKER'), { action: 'zeitkonto_enable', employeeId: fx.a.users.WORKER.id, enabled: true });
    expect(worker.status).toBe(403);
    const ok = await call(payroll, '/api/payroll', token, { action: 'zeitkonto_enable', employeeId: fx.a.users.WORKER.id, enabled: true, ...nov });
    expect(ok.status).toBe(200);

    const a = await accountOf(nov);
    expect(a).toMatchObject({ contractType: 'MIDIJOB', limit: Math.floor(2000 / 15 * 60), worked: 2700, paid: 2700 });
    const [log] = await sql`SELECT 1 FROM audit_logs WHERE action = 'payroll.zeitkonto_enable'`;
    expect(log).toBeTruthy();

    // Minijob lässt sich nicht umschalten (führt das Konto immer)
    await sql`UPDATE users SET contract_type = 'MINIJOB' WHERE id = ${fx.a.users.WORKER.id}`;
    const mj = await call(payroll, '/api/payroll', token, { action: 'zeitkonto_enable', employeeId: fx.a.users.WORKER.id, enabled: false });
    expect(mj.status).toBe(409);
  });
});
