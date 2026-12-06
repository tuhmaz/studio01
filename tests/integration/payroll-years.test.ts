/**
 * Neue Abrechnungsjahre: PAP-Fassungen nachladen (BMF-Abruf, Upload),
 * Gegenprobe, vorläufige Werte bestätigen, Abschluss erst bei endgültigem Stand.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as payroll } from '@/app/api/payroll/route';
import { GET as platformPayrollGet, POST as platformPayroll } from '@/app/api/platform/payroll/route';
import { BUNDLED_PAPS } from '@/lib/payroll/pap/bundled';
import { loadPap } from '@/lib/payroll/pap/interpreter';
import { importPap, resolvePap } from '@/lib/payroll/pap/registry';
import { autoUpdatePaps, payrollYearStatus } from '@/lib/payroll/years';
import { mailOutbox } from '@/lib/mail';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;

/** Ein „PAP 2027“ für Tests: der amtliche 2026er unter neuem Namen und Stand. */
const pap2027 = (stand = '2026-11-25 10:00', tweak = (x: string) => x) =>
  tweak(BUNDLED_PAPS[2026].xml.replace('name="Lohnsteuer2026"', 'name="Lohnsteuer2027"').replace(/Stand: [0-9-]+ [0-9:]+/, `Stand: ${stand}`));

/** Nachbildung der BMF-Schnittstelle: rechnet mit der gegebenen Fassung, optional verfälscht. */
function fakeBmf(xmlByYear: Record<number, string | null>, opts: { skew?: number; down?: boolean } = {}): typeof fetch {
  return (async (url: string | URL) => {
    const u = String(url);
    const xmlMatch = /Lohnsteuer(\d{4})\.xml\.xhtml/.exec(u);
    if (xmlMatch) {
      const xml = xmlByYear[Number(xmlMatch[1])];
      return xml ? new Response(xml, { status: 200 }) : new Response('nicht gefunden', { status: 404 });
    }
    if (opts.down) return new Response('down', { status: 503 });
    const m = /interface\/(\d{4})Version1\.xhtml\?[^&]*&(.*)$/.exec(u)!;
    const program = loadPap(xmlByYear[Number(m[1])]!);
    const inputs = Object.fromEntries(new globalThis.URLSearchParams(m[2]).entries());
    const out = program.run(Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, Number(v)])));
    const lst = out.LSTLZZ + (opts.skew ?? 0);
    return new Response(
      `<lohnsteuer><ausgaben><ausgabe name="LSTLZZ" value="${lst}" type="STANDARD"/>` +
      `<ausgabe name="SOLZLZZ" value="${out.SOLZLZZ}" type="STANDARD"/><ausgabe name="BK" value="${out.BK}" type="STANDARD"/></ausgaben></lohnsteuer>`,
      { status: 200 },
    );
  }) as typeof fetch;
}

async function operatorToken() {
  await sql`UPDATE users SET email = 'betreiber@plattform.test' WHERE id = ${fx.a.users.SUPER_ADMIN.id}`;
  return tokenFor(fx.a, 'SUPER_ADMIN', { email: 'betreiber@plattform.test' });
}
const platformPost = async (token: string, body: unknown) => {
  const res = await platformPayroll(new NextRequest('http://localhost/api/platform/payroll', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  }));
  return { status: res.status, json: await res.json() };
};

beforeEach(async () => {
  fx = await seed();
  await sql`DELETE FROM tax_programs`;
  await sql`DELETE FROM payroll_year_confirmations`;
  await sql`DELETE FROM payroll_pap_transitions`;
  mailOutbox.length = 0;
  process.env.PLATFORM_ADMIN_EMAILS = 'betreiber@plattform.test';
});
afterEach(() => {
  delete process.env.PLATFORM_ADMIN_EMAILS;
  delete process.env.NEXT_PUBLIC_APP_URL;
});

describe('PAP-Fassungen', () => {
  it('ohne PAP 2027: Jahr nicht rechenbar, mit klarer Meldung', async () => {
    const s = await payrollYearStatus(2027);
    expect(s).toMatchObject({ hasParams: true, ready: false, finalizable: false, pap: null });
    expect(s.missing.join(' ')).toMatch(/Programmablaufplan 2027/);
    const res = await call(payroll, '/api/payroll', await tokenFor(fx.a, 'ADMIN'), { action: 'overview', year: 2027, month: 1 });
    expect(res.json.data.unsupported).toMatch(/Programmablaufplan/);
  });

  it('BMF-Abruf ab Oktober: neue Fassung, Gegenprobe bestanden → aktiv, Betreiber per Mail informiert', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test';
    const xml = pap2027();
    const r = await autoUpdatePaps(new Date('2026-11-30T12:00:00Z'), fakeBmf({ 2026: null, 2027: xml }));
    expect(r).toMatchObject({ found: [{ year: 2027, stand: '2026-11-25 10:00', active: true, duplicate: false }], errors: [] });
    expect((await resolvePap(2027))?.source).toBe('bmf');
    expect(mailOutbox.at(-1)).toMatchObject({ to: 'betreiber@plattform.test' });
    expect(mailOutbox.at(-1)!.subject).toMatch(/PAP 2027.*übernommen/);

    // Zweiter Lauf: nichts Neues, keine Mail
    mailOutbox.length = 0;
    const again = await autoUpdatePaps(new Date('2026-12-01T12:00:00Z'), fakeBmf({ 2026: null, 2027: xml }));
    expect(again).toMatchObject({ found: [{ year: 2027, duplicate: true }] });
    expect(mailOutbox).toHaveLength(0);
  });

  it('vor Oktober wird das Folgejahr nicht gesucht; die mitgelieferte Fassung wird nicht doppelt gespeichert', async () => {
    const r = await autoUpdatePaps(new Date('2026-06-01T12:00:00Z'), fakeBmf({ 2026: BUNDLED_PAPS[2026].xml, 2027: pap2027() }));
    expect(r).toMatchObject({ found: [{ year: 2026, duplicate: true }] });
    expect(await sql`SELECT 1 FROM tax_programs`).toHaveLength(0);
  });

  it('Gegenprobe weicht ab → gespeichert, aber nicht aktiv', async () => {
    const xml = pap2027();
    const r = await importPap(xml, { source: 'bmf', by: 'test', fetchImpl: fakeBmf({ 2027: xml }, { skew: 100 }) });
    expect(r.active).toBe(false);
    expect(r.verification?.mismatches?.length).toBeGreaterThan(0);
    expect(await resolvePap(2027)).toBeNull();
  });

  it('BMF-Schnittstelle nicht erreichbar → nicht aktiv, Betreiber gibt frei', async () => {
    const xml = pap2027();
    const r = await importPap(xml, { source: 'bmf', by: 'test', fetchImpl: fakeBmf({ 2027: xml }, { down: true }) });
    expect(r.active).toBe(false);
    expect(r.verification?.error).toMatch(/503/);
    const op = await operatorToken();
    expect((await platformPost(op, { action: 'activate', id: r.id, active: true })).status).toBe(200);
    expect((await resolvePap(2027))?.sha256).toBe(r.sha256);
  });

  it('geänderter PAP im laufenden Jahr (jüngerer Stand) ersetzt den mitgelieferten', async () => {
    const changed = BUNDLED_PAPS[2026].xml.replace(/Stand: [0-9-]+ [0-9:]+/, 'Stand: 2026-02-15 09:00');
    const r = await importPap(changed, { source: 'upload', by: 'test', activate: true, verify: false });
    expect(r.active).toBe(true);
    expect((await resolvePap(2026))).toMatchObject({ source: 'upload', stand: '2026-02-15 09:00' });
    // Älterer Stand verdrängt die mitgelieferte Fassung nicht
    await sql`DELETE FROM tax_programs`;
    const older = BUNDLED_PAPS[2026].xml.replace(/Stand: [0-9-]+ [0-9:]+/, 'Stand: 2025-01-01 00:00');
    await importPap(older, { source: 'upload', by: 'test', activate: true, verify: false });
    expect((await resolvePap(2026))?.source).toBe('bundled');
  });

  it('lehnt unbrauchbare Dateien ab', async () => {
    const op = await operatorToken();
    for (const xml of [
      '<html>Fehlerseite</html>',
      pap2027(undefined, x => x.replace('<EXECUTE method="MPARA"/>', '<EVAL exec="LSTLZZ = RE4.getClass()"/>')),
      pap2027(undefined, x => x.replace('name="Lohnsteuer2027"', 'name="Lohnsteuer2027Test"')),
    ]) {
      const res = await platformPost(op, { action: 'upload', xml });
      expect(res.status).toBe(400);
      expect(res.json.error).toMatch(/kein verwendbarer Lohnsteuer-PAP/);
    }
    expect(await sql`SELECT 1 FROM tax_programs`).toHaveLength(0);
  });

  it('Plattform-Seite nur für den Betreiber', async () => {
    const req = (token: string) => platformPayrollGet(new NextRequest('http://localhost/api/platform/payroll', { headers: { authorization: `Bearer ${token}` } }));
    expect((await req(await tokenFor(fx.a, 'ADMIN'))).status).toBe(404);
    const res = await req(await operatorToken());
    expect(res.status).toBe(200);
    const years = (await res.json()).data.map((y: { year: number }) => y.year);
    expect(years).toEqual(expect.arrayContaining([2027, 2026]));
  });
});

describe('Abrechnung 2027', () => {
  const jan = { year: 2027, month: 1 };

  async function setupWorker() {
    await sql`
      UPDATE users SET contract_type = 'VOLLZEIT', pay_type = 'MONTHLY', monthly_salary = 3000, contract_start = '2024-01-01',
                       steuer_id = '86095742719', sv_nr = '65180539W001', krankenkasse = 'AOK Sachsen-Anhalt', kv_zusatz_rate = 2.9,
                       iban = 'DE89370400440532013000', birth_date = '1985-03-01', street = 'Weg 1', postal_code = '39104', city = 'Magdeburg'
       WHERE id = ${fx.a.worker2.id}
    `;
  }

  it('Entwurf mit vorläufigen Werten; Abschluss erst nach Bestätigung und Neuberechnung', async () => {
    await setupWorker();
    await importPap(pap2027(), { source: 'upload', by: 'test', activate: true, verify: false });
    const admin = await tokenFor(fx.a, 'ADMIN');

    const ov = await call(payroll, '/api/payroll', admin, { action: 'overview', ...jan });
    expect(ov.json.data.unsupported).toBeNull();
    expect(ov.json.data.yearStatus).toMatchObject({ ready: true, finalizable: false });
    expect(ov.json.data.yearStatus.provisional.length).toBeGreaterThan(0);

    const calc = await call(payroll, '/api/payroll', admin, { action: 'calculate', ...jan, employeeIds: [fx.a.worker2.id] });
    expect(calc.status).toBe(200);
    const id = calc.json.data[0].id;
    expect(calc.json.data[0].warnings.map((w: { code: string }) => w.code)).toContain('provisional_values');

    let fin = await call(payroll, '/api/payroll', admin, { action: 'finalize', ids: [id] });
    expect(fin.json.data.finalized).toHaveLength(0);
    expect(fin.json.data.blocked[0].reasons.join(' ')).toMatch(/noch nicht endgültig/);

    // Betreiber bestätigt nach Verkündung
    const op = await operatorToken();
    expect((await platformPost(op, { action: 'confirm', year: 2027 })).status).toBe(200);
    expect((await payrollYearStatus(2027)).finalizable).toBe(true);

    // Alter Entwurf trägt noch den Hinweis → neu berechnen
    fin = await call(payroll, '/api/payroll', admin, { action: 'finalize', ids: [id] });
    expect(fin.json.data.blocked[0].reasons.join(' ')).toMatch(/neu berechnen/);

    const recalc = await call(payroll, '/api/payroll', admin, { action: 'calculate', ...jan, employeeIds: [fx.a.worker2.id] });
    const id2 = recalc.json.data[0].id;
    expect(recalc.json.data[0].warnings.map((w: { code: string }) => w.code)).not.toContain('provisional_values');

    // Inzwischen erscheint ein geänderter PAP → Entwurf veraltet
    await importPap(pap2027('2026-12-20 08:00'), { source: 'upload', by: 'test', activate: true, verify: false });
    fin = await call(payroll, '/api/payroll', admin, { action: 'finalize', ids: [id2] });
    expect(fin.json.data.blocked[0].reasons.join(' ')).toMatch(/neue Fassung des Lohnsteuer-PAP 2027/);

    const recalc2 = await call(payroll, '/api/payroll', admin, { action: 'calculate', ...jan, employeeIds: [fx.a.worker2.id] });
    fin = await call(payroll, '/api/payroll', admin, { action: 'finalize', ids: [recalc2.json.data[0].id] });
    expect(fin.json.data.finalized).toHaveLength(1);
    const [row] = await sql`SELECT data FROM payslips WHERE id = ${recalc2.json.data[0].id}`;
    const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    expect(data.calc.pap).toMatchObject({ name: 'Lohnsteuer2027', stand: '2026-12-20 08:00', source: 'upload' });
  });

  it('Bestätigung gilt nur für die bestätigten Werte', async () => {
    await sql`INSERT INTO payroll_year_confirmations (year, params_hash, confirmed_by) VALUES (2027, 'veraltet', 'x')`;
    await importPap(pap2027(), { source: 'upload', by: 'test', activate: true, verify: false });
    const s = await payrollYearStatus(2027);
    expect(s.confirmed).toBeNull();
    expect(s.finalizable).toBe(false);
  });
});

describe('Übergangsregelung: Lohnsteuer 2027 nach PAP 2026', () => {
  const jan = { year: 2027, month: 1 };
  async function vollzeit() {
    await sql`
      UPDATE users SET contract_type = 'VOLLZEIT', pay_type = 'MONTHLY', monthly_salary = 3000, contract_start = '2024-01-01',
                       steuer_id = '86095742719', sv_nr = '65180539W001', krankenkasse = 'AOK Sachsen-Anhalt', kv_zusatz_rate = 2.9,
                       iban = 'DE89370400440532013000', birth_date = '1985-03-01', pv_kinder = 1,
                       street = 'Weg 1', postal_code = '39104', city = 'Magdeburg'
       WHERE id = ${fx.a.worker2.id}
    `;
  }

  it('freischalten → Januar rechen- und abschließbar; mit PAP 2027 werden die Monate zur Korrektur angeboten', async () => {
    await vollzeit();
    const op = await operatorToken();
    const admin = await tokenFor(fx.a, 'ADMIN');

    // nur der Betreiber, nur mit Fundstelle
    const noRef = await platformPost(op, { action: 'transition', year: 2027, papYear: 2026, reference: '' });
    expect(noRef.status).toBe(400);
    const notOp = await platformPost(admin, { action: 'transition', year: 2027, papYear: 2026, reference: 'BMF-Schreiben vom 04.12.2026' });
    expect(notOp.status).toBe(404);
    const ok = await platformPost(op, { action: 'transition', year: 2027, papYear: 2026, reference: 'BMF-Schreiben vom 04.12.2026' });
    expect(ok.status).toBe(200);

    const s = await payrollYearStatus(2027);
    expect(s).toMatchObject({ ready: true, transition: { papYear: 2026 } });
    expect(s.missing.join(' ')).not.toMatch(/Programmablaufplan/);

    // Rechnen: Lohnsteuer wie mit PAP 2026, vermerkt
    const calc = await call(payroll, '/api/payroll', admin, { action: 'calculate', ...jan, employeeIds: [fx.a.worker2.id] });
    expect(calc.status).toBe(200);
    const [row] = await sql`SELECT id, data FROM payslips WHERE id = ${calc.json.data[0].id}`;
    expect(row.data.calc.pap.transition).toEqual({ papYear: 2026, reference: 'BMF-Schreiben vom 04.12.2026' });
    expect(row.data.calc.pap.sha256).toBe(BUNDLED_PAPS[2026].sha256);
    expect(row.data.calc.warnings.map((w: { code: string }) => w.code)).toContain('pap_transition');
    expect(row.data.calc.abzuege.lohnsteuer).toBeGreaterThan(0);

    // Abschluss: vorläufige SV-Werte 2027 müssen bestätigt sein – dann geht es
    expect((await platformPost(op, { action: 'confirm', year: 2027 })).status).toBe(200);
    await call(payroll, '/api/payroll', admin, { action: 'calculate', ...jan, employeeIds: [fx.a.worker2.id] });
    const [draft] = await sql`SELECT id FROM payslips WHERE employee_id = ${fx.a.worker2.id} AND year = 2027 AND status = 'DRAFT'`;
    const fin = await call(payroll, '/api/payroll', admin, { action: 'finalize', ids: [draft.id] });
    expect(fin.json.data.blocked).toEqual([]);

    // solange kein PAP 2027: nichts zu korrigieren
    let ov = await call(payroll, '/api/payroll', admin, { action: 'overview', ...jan });
    expect(ov.json.data.yearStatus.transition).toMatchObject({ papYear: 2026 });
    expect(ov.json.data.transitionCorrections).toEqual([]);
    expect((await call(payroll, '/api/payroll', admin, { action: 'correct_transition', ...jan })).status).toBe(409);

    // PAP 2027 erscheint → gilt automatisch; abgeschlossene Monate werden zur Korrektur angeboten
    await importPap(pap2027(), { source: 'upload', by: 'test', activate: true });
    ov = await call(payroll, '/api/payroll', admin, { action: 'overview', ...jan });
    expect(ov.json.data.yearStatus.transition).toBeNull();
    expect(ov.json.data.transitionCorrections).toEqual([expect.objectContaining({ month: 1, papYear: 2026 })]);

    const corr = await call(payroll, '/api/payroll', admin, { action: 'correct_transition', ...jan });
    expect(corr.status).toBe(200);
    expect(corr.json.data).toHaveLength(1);
    const [c] = await sql`SELECT data, version FROM payslips WHERE id = ${corr.json.data[0].id}`;
    expect(c.version).toBe(2);
    expect(c.data.calc.pap.transition).toBeUndefined();
    expect(c.data.calc.pap.name).toBe('Lohnsteuer2027');
    // laufende Korrektur → nicht mehr angeboten
    ov = await call(payroll, '/api/payroll', admin, { action: 'overview', ...jan });
    expect(ov.json.data.transitionCorrections).toEqual([]);

    // Betreiber sieht: Regelung hinterlegt, aber beendet
    const s2 = await payrollYearStatus(2027);
    expect(s2.transition).toBeNull();
    expect(s2.transitionConfigured).toMatchObject({ papYear: 2026 });
  });

  it('aufheben → 2027 wieder nicht rechenbar', async () => {
    const op = await operatorToken();
    await platformPost(op, { action: 'transition', year: 2027, papYear: 2026, reference: 'BMF-Schreiben vom 04.12.2026' });
    expect((await payrollYearStatus(2027)).ready).toBe(true);
    expect((await platformPost(op, { action: 'transition_clear', year: 2027 })).status).toBe(200);
    expect((await payrollYearStatus(2027)).ready).toBe(false);
    const bad = await platformPost(op, { action: 'transition', year: 2027, papYear: 2027, reference: 'BMF-Schreiben' });
    expect(bad.status).toBe(400);
  });
});
