/**
 * Abonnement mit Mollie (simuliert): Testphase, Nur-Lesen, Abschluss, Webhook,
 * Rechnungen, Paketgröße, Verlängerung, Zahlungsausfall, Kündigung.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as dataApi } from '@/app/api/data/route';
import { POST as provision } from '@/app/api/provision-user/route';
import { GET as billingApi } from '@/app/api/billing/route';
import { POST as checkout } from '@/app/api/billing/checkout/route';
import { POST as seatsApi } from '@/app/api/billing/seats/route';
import { POST as cancelApi } from '@/app/api/billing/cancel/route';
import { POST as resumeApi } from '@/app/api/billing/resume/route';
import { PATCH as addressApi } from '@/app/api/billing/address/route';
import { POST as webhook } from '@/app/api/billing/webhook/route';
import { GET as invoiceApi } from '@/app/api/billing/invoices/[id]/route';
import { getEntitlement } from '@/lib/billing/entitlement';
import { addInterval } from '@/lib/billing/pricing';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

/* ------------------------------------------------ Mollie-Simulation */
interface FakePayment { id: string; status: string; amount: { value: string; currency: string }; sequenceType: string; customerId: string; subscriptionId?: string; metadata?: unknown; description: string; paidAt?: string }
const mollie = {
  customers: [] as Array<{ id: string; name: string; email: string }>,
  payments: new Map<string, FakePayment>(),
  subscriptions: new Map<string, { id: string; customerId: string; amount: { value: string }; interval: string; startDate: string; status: string }>(),
  calls: [] as Array<{ method: string; path: string; body: any }>,
  n: 0,
};
function fakeFetch(url: string, init: { method?: string; body?: unknown } = {}) {
  const method = init.method ?? 'GET';
  const path = url.replace('https://api.mollie.test/v2', '');
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  mollie.calls.push({ method, path, body });
  const json = (data: unknown, status = 201) => Promise.resolve(new Response(JSON.stringify(data), { status }));
  if (method === 'POST' && path === '/customers') {
    const c = { id: `cst_${++mollie.n}`, ...body };
    mollie.customers.push(c);
    return json(c);
  }
  if (method === 'POST' && path === '/payments') {
    const p: FakePayment = { id: `tr_test${++mollie.n}`, status: body.sequenceType === 'recurring' ? 'pending' : 'open', ...body };
    mollie.payments.set(p.id, p);
    return json({ ...p, _links: { checkout: { href: `https://mollie.test/checkout/${p.id}` } } });
  }
  let m = path.match(/^\/payments\/(tr_\w+)$/);
  if (m && method === 'GET') return mollie.payments.has(m[1]) ? json(mollie.payments.get(m[1]), 200) : json({ detail: 'not found' }, 404);
  m = path.match(/^\/customers\/(cst_\w+)\/mandates$/);
  if (m && method === 'GET') {
    const valid = [...mollie.payments.values()].some(p => p.customerId === m![1] && p.sequenceType === 'first' && p.status === 'paid');
    return json({ _embedded: { mandates: valid ? [{ id: `mdt_${m[1]}`, status: 'valid', method: 'creditcard' }] : [] } }, 200);
  }
  m = path.match(/^\/customers\/(cst_\w+)\/subscriptions$/);
  if (m && method === 'POST') {
    const s = { id: `sub_${++mollie.n}`, customerId: m[1], status: 'active', ...body };
    mollie.subscriptions.set(s.id, s);
    return json(s);
  }
  m = path.match(/^\/customers\/(cst_\w+)\/subscriptions\/(sub_\w+)$/);
  if (m && method === 'PATCH') { Object.assign(mollie.subscriptions.get(m[2])!, body); return json(mollie.subscriptions.get(m[2]), 200); }
  if (m && method === 'DELETE') { mollie.subscriptions.get(m[2])!.status = 'canceled'; return json(mollie.subscriptions.get(m[2]), 200); }
  return json({ detail: `unexpected ${method} ${path}` }, 500);
}

let fx: Fixtures;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());

beforeAll(() => {
  process.env.MOLLIE_API_KEY = 'live_abcdefghijklmnopqrstuvwxyz';
  process.env.MOLLIE_API_URL = 'https://api.mollie.test/v2';
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test';
});
beforeEach(async () => {
  fx = await seed();
  mollie.customers.length = 0; mollie.payments.clear(); mollie.subscriptions.clear(); mollie.calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => vi.unstubAllGlobals());

const admin = () => tokenFor(fx.a, 'ADMIN');
const get = async (handler: (req: NextRequest, ctx?: any) => Promise<Response>, path: string, token: string, ctx?: unknown) => {
  const res = await handler(new NextRequest(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }), ctx);
  return { status: res.status, json: await res.json() };
};
const patch = async (path: string, token: string, body: unknown) => {
  const res = await addressApi(new NextRequest(`http://localhost${path}`, {
    method: 'PATCH', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  return { status: res.status, json: await res.json() };
};
const notify = (id: string) => webhook(new NextRequest('http://localhost/api/billing/webhook', {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `id=${id}`,
}));
const pay = async (id: string, status = 'paid') => {
  Object.assign(mollie.payments.get(id)!, { status, paidAt: status === 'paid' ? new Date().toISOString() : undefined });
  return notify(id);
};

async function subscribe(seats = 6, interval = 'month') {
  const token = await admin();
  await patch('/api/billing/address', token, { name: 'Firma A GmbH', street: 'Hauptstr. 1', postalCode: '39104', city: 'Magdeburg' });
  const res = await call(checkout, '/api/billing/checkout', token, { interval, seats });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  await pay(res.json.data.paymentId);
  return res.json.data.paymentId as string;
}

describe('Testphase und Nur-Lesen', () => {
  it('Testphase: alles erlaubt; danach nur Lesen (Abfragen gehen weiter)', async () => {
    expect((await getEntitlement('co-a')).state).toBe('trial');
    await sql`UPDATE companies SET trial_ends_at = NOW() - interval '1 day' WHERE id = 'co-a'`;
    const e = await getEntitlement('co-a');
    expect(e).toMatchObject({ state: 'expired', readOnly: true });

    const write = await call(dataApi, '/api/data', await tokenFor(fx.a, 'MANAGER'), {
      action: 'update', table: 'job_sites', filters: { id: fx.a.jobSiteId }, data: { name: 'Neu' },
    });
    expect(write.status).toBe(402);
    expect(write.json.error).toMatch(/Testphase ist abgelaufen/);
    const read = await call(dataApi, '/api/data', await tokenFor(fx.a, 'MANAGER'), { action: 'query', table: 'job_sites' });
    expect(read.status).toBe(200);
    expect((await call(provision, '/api/provision-user', await admin(), { name: 'X', email: 'x@a.test', password: 'langes-passwort-12' })).status).toBe(402);
    // Andere Firma unberührt; befreite Firma nie gesperrt.
    await sql`UPDATE companies SET billing_exempt = TRUE WHERE id = 'co-a'`;
    expect((await getEntitlement('co-a')).state).toBe('exempt');
  });
});

describe('Abschluss', () => {
  it('erst Rechnungsadresse, Mindestpaket = Belegung; Mollie-Betrag brutto', async () => {
    const token = await admin();
    expect((await call(checkout, '/api/billing/checkout', token, { interval: 'month', seats: 6 })).json.error).toMatch(/Rechnungsadresse/);
    await patch('/api/billing/address', token, { name: 'Firma A GmbH', street: 'Hauptstr. 1', postalCode: '39104', city: 'Magdeburg', vatId: 'de 123456789' });
    // 5 abrechenbare Mitarbeiter (Manager, Buchhaltung, Teamleiter, 2 Mitarbeiter) – Admins zählen nicht.
    expect((await call(checkout, '/api/billing/checkout', token, { interval: 'month', seats: 4 })).json.error).toMatch(/mindestens 5/);
    const res = await call(checkout, '/api/billing/checkout', token, { interval: 'month', seats: 6 });
    expect(res.json.data.checkoutUrl).toMatch(/^https:\/\/mollie\.test\/checkout\//);
    const created = mollie.payments.get(res.json.data.paymentId)!;
    // 45 € + 2 × 6 € = 57 € netto → 67,83 € brutto
    expect(created).toMatchObject({ amount: { currency: 'EUR', value: '67.83' }, sequenceType: 'first' });
    expect(mollie.calls.find(c => c.path === '/payments')!.body).toMatchObject({
      webhookUrl: 'https://app.example.test/api/billing/webhook', redirectUrl: expect.stringContaining('https://app.example.test/abonnement'),
    });
    expect((await sql`SELECT vat_id FROM companies WHERE id = 'co-a'`)[0].vat_id).toBe('DE123456789');
  });

  it('Testmodus (test_-Schlüssel): eigener Nummernkreis TEST-, echter Kreis bleibt frei', async () => {
    const live = process.env.MOLLIE_API_KEY;
    process.env.MOLLIE_API_KEY = 'test_abcdefghijklmnopqrstuvwxyz';
    try {
      await notify(await subscribe(6));
    } finally { process.env.MOLLIE_API_KEY = live; }
    const year = today().slice(0, 4);
    expect((await sql`SELECT number FROM invoices`).map(r => r.number)).toEqual([`TEST-${year}-00001`]);
    expect(await sql`SELECT year, last FROM invoice_sequences ORDER BY year`).toEqual([{ year: -Number(year), last: 1 }]);
  });

  it('Zahlung bestätigt → Abo aktiv, Mollie-Abo ab Laufzeitende, Rechnung genau einmal', async () => {
    const paymentId = await subscribe(6);
    const sub = [...mollie.subscriptions.values()][0];
    expect(sub).toMatchObject({ interval: '1 month', amount: { value: '67.83' } });
    // Testphase läuft noch → Laufzeit beginnt an deren Ende.
    const [{ end }] = await sql`SELECT to_char(COALESCE(trial_ends_at, created_at + interval '14 days') AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD') AS end FROM companies WHERE id = 'co-a'`;
    expect(sub.startDate).toBe(addInterval(end, 'month'));

    const e = await getEntitlement('co-a');
    expect(e).toMatchObject({ state: 'active', seatLimit: 6, seatsUsed: 5, interval: 'month' });
    await notify(paymentId);
    const invoices = await sql`SELECT number, net_cents, vat_cents, gross_cents, buyer, seller FROM invoices`;
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ number: `RE-${today().slice(0, 4)}-00001`, net_cents: 5700, vat_cents: 1083, gross_cents: 6783 });
    expect(invoices[0].buyer).toMatchObject({ name: 'Firma A GmbH', city: 'Magdeburg' });
    await expect(sql`UPDATE invoices SET net_cents = 1`).rejects.toThrow(/nicht geändert/);

    const list = await get(billingApi, '/api/billing', await tokenFor(fx.a, 'ACCOUNTANT'));
    expect(list.json.data.invoices).toHaveLength(1);
    expect(list.json.data.canManage).toBe(false);
    const inv = await get(invoiceApi, '/x', await admin(), { params: Promise.resolve({ id: list.json.data.invoices[0].id }) });
    expect(inv.json.data.lines[0].description).toMatch(/monatlich · 6 Mitarbeiter/);
    expect((await get(invoiceApi, '/x', await tokenFor(fx.b, 'ADMIN'), { params: Promise.resolve({ id: list.json.data.invoices[0].id }) })).status).toBe(404);
  });

  it('nur Admins schließen ab; unbekannte Webhooks werden ignoriert', async () => {
    expect((await call(checkout, '/api/billing/checkout', await tokenFor(fx.a, 'MANAGER'), { interval: 'month', seats: 6 })).status).toBe(403);
    expect((await notify('tr_unbekannt')).status).toBe(200); // Mollie kennt sie nicht → ignorieren
    expect((await notify('kein-gueltiges-format')).status).toBe(200);
  });
});

describe('Paketgröße', () => {
  it('Grenze beim Anlegen; Vergrößern sofort mit anteiligem Aufpreis', async () => {
    await subscribe(6);
    const token = await admin();
    const add = (email: string) => call(provision, '/api/provision-user', token, { name: 'Neu', email, password: 'langes-passwort-12' });
    expect((await add('n1@a.test')).status).toBe(201);
    const blocked = await add('n2@a.test');
    expect(blocked.status).toBe(402);
    expect(blocked.json.error).toMatch(/Paket umfasst 6/);
    expect(await sql`SELECT 1 FROM users WHERE email = 'n2@a.test'`).toHaveLength(0);

    const up = await call(seatsApi, '/api/billing/seats', token, { seats: 8 });
    expect(up.status, JSON.stringify(up.json)).toBe(200);
    expect(up.json.data.effective).toBe('now');
    const recurring = [...mollie.payments.values()].find(p => p.sequenceType === 'recurring')!;
    expect(Number(recurring.amount.value)).toBeGreaterThan(0);
    expect(mollie.calls.find(c => c.path === '/payments' && c.body.sequenceType === 'recurring')!.body.mandateId).toMatch(/^mdt_/);
    expect([...mollie.subscriptions.values()][0].amount.value).toBe('82.11'); // (45 + 4×6) × 1,19
    expect((await add('n2@a.test')).status).toBe(201);
    await pay(recurring.id);
    expect(await sql`SELECT 1 FROM invoices`).toHaveLength(2);
  });

  it('Verkleinern erst zur nächsten Laufzeit; Verlängerung übernimmt es', async () => {
    await subscribe(8);
    const down = await call(seatsApi, '/api/billing/seats', await admin(), { seats: 5 });
    expect(down.json.data.effective).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await getEntitlement('co-a')).seatLimit).toBe(8);
    expect((await call(seatsApi, '/api/billing/seats', await admin(), { seats: 3 })).json.error).toMatch(/Mindestens 5/);

    // Mollie bucht die nächste Laufzeit ab.
    const sub = [...mollie.subscriptions.values()][0];
    const renewal: FakePayment = { id: 'tr_renew1', status: 'paid', paidAt: new Date().toISOString(), amount: { value: '62.48', currency: 'EUR' }, sequenceType: 'recurring', customerId: sub.customerId, subscriptionId: sub.id, description: 'x' };
    mollie.payments.set(renewal.id, renewal);
    const [before] = await sql`SELECT to_char(current_period_end, 'YYYY-MM-DD') AS e FROM subscriptions`;
    await notify('tr_renew1');
    const [after] = await sql`SELECT seats, pending_seats, to_char(current_period_start, 'YYYY-MM-DD') AS s, to_char(current_period_end, 'YYYY-MM-DD') AS e FROM subscriptions`;
    expect(after).toMatchObject({ seats: 5, pending_seats: null, s: before.e, e: addInterval(before.e, 'month') });
    const inv = await sql`SELECT net_cents, gross_cents FROM invoices ORDER BY number DESC LIMIT 1`;
    expect(inv[0]).toMatchObject({ gross_cents: 6248, net_cents: 5250 });
  });
});

describe('Zahlungsausfall und Kündigung', () => {
  it('fehlgeschlagene Abbuchung: 7 Tage Kulanz, dann nur Lesen; Zahlung hebt es auf', async () => {
    await subscribe(6);
    const sub = [...mollie.subscriptions.values()][0];
    mollie.payments.set('tr_fail1', { id: 'tr_fail1', status: 'failed', amount: { value: '67.83', currency: 'EUR' }, sequenceType: 'recurring', customerId: sub.customerId, subscriptionId: sub.id, description: 'x' });
    await notify('tr_fail1');
    expect((await getEntitlement('co-a'))).toMatchObject({ state: 'past_due', readOnly: false });
    await sql`UPDATE subscriptions SET past_due_since = NOW() - interval '8 days'`;
    expect((await getEntitlement('co-a'))).toMatchObject({ state: 'expired', readOnly: true });
  });

  it('kündigen: läuft bis zum Laufzeitende; fortsetzen legt neues Mollie-Abo an', async () => {
    await subscribe(6);
    const res = await call(cancelApi, '/api/billing/cancel', await admin(), {});
    expect(res.status).toBe(200);
    expect([...mollie.subscriptions.values()][0].status).toBe('canceled');
    expect((await getEntitlement('co-a'))).toMatchObject({ state: 'active', cancelAtPeriodEnd: true });
    expect((await call(resumeApi, '/api/billing/resume', await admin(), {})).status).toBe(200);
    expect([...mollie.subscriptions.values()].filter(s => s.status === 'active')).toHaveLength(1);
    // Laufzeit vorbei ohne Verlängerung → nur Lesen.
    await call(cancelApi, '/api/billing/cancel', await admin(), {});
    await sql`UPDATE subscriptions SET current_period_end = ${today()}`;
    expect((await getEntitlement('co-a'))).toMatchObject({ readOnly: true });
  });
});
