/**
 * Testphase erst nach E-Mail-Bestätigung, Beispieldaten, Plattform-Verwaltung,
 * Aufräumen unbestätigter Registrierungen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => { cookieJar.set(name, value); },
  }),
}));

import { POST as register } from '@/app/api/auth/register/route';
import { POST as verify } from '@/app/api/auth/verify-email/route';
import { POST as data } from '@/app/api/data/route';
import { DELETE as sampleDelete, GET as sampleGet, POST as sampleLoad } from '@/app/api/sample-data/route';
import { GET as platformList, POST as platform } from '@/app/api/platform/route';
import { POST as checkout } from '@/app/api/billing/checkout/route';
import { cleanupUnverifiedSignups } from '@/lib/demo';
import { mailOutbox } from '@/lib/mail';
import { NextRequest } from 'next/server';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;
const signup = {
  companyName: 'Probe Hausmeister GmbH', name: 'Paula Probe', email: 'paula@probe.test',
  password: 'ein-sicheres-passwort', acceptTerms: true,
};

const send = (handler: (r: NextRequest) => Promise<Response>, method: string, token: string | null, body?: unknown, path = '/api/x') =>
  handler(new NextRequest(`http://localhost${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }));

beforeEach(async () => {
  fx = await seed();
  cookieJar.clear();
  mailOutbox.length = 0;
  globalThis.__signupAttempts?.clear();
  process.env.ALLOW_SIGNUP = 'true';
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test';
  process.env.PLATFORM_ADMIN_EMAILS = 'betreiber@plattform.test';
});
afterEach(() => {
  delete process.env.ALLOW_SIGNUP;
  delete process.env.NEXT_PUBLIC_APP_URL;
  delete process.env.PLATFORM_ADMIN_EMAILS;
});

async function registerAndToken(extra: Record<string, unknown> = {}) {
  const res = await call(register, '/api/auth/register', null, { ...signup, ...extra });
  expect(res.status).toBe(201);
  return { ...res.json, token: [...cookieJar.values()][0] as string };
}

describe('Testphase beginnt mit der E-Mail-Bestätigung', () => {
  it('unbestätigt: nur Lesen; Bestätigung startet 14 Tage', async () => {
    const r = await registerAndToken();
    expect(r.pendingVerification).toBe(true);
    const [c] = await sql`SELECT signup_pending, trial_ends_at, created_via FROM companies WHERE id = ${r.companyId}`;
    expect(c).toMatchObject({ signup_pending: true, trial_ends_at: null, created_via: 'signup' });

    const write = await call(data, '/api/data', r.token, {
      action: 'insert', table: 'job_sites', data: { id: 'site-x', name: 'Objekt', address: 'Weg 1', city: 'Magdeburg' },
    });
    expect(write.status).toBe(402);
    expect(write.json.error).toMatch(/E-Mail-Adresse/);
    expect((await send(checkout, 'POST', r.token, { interval: 'month', seats: 4 })).status).toBe(409);

    const link = mailOutbox.at(-1)!.text.match(/token=([\w-]+)/)![1];
    expect((await send(verify, 'POST', null, { token: link })).status).toBe(200);
    const [after] = await sql`SELECT signup_pending, trial_ends_at FROM companies WHERE id = ${r.companyId}`;
    expect(after.signup_pending).toBe(false);
    const days = (new Date(after.trial_ends_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThanOrEqual(14);
    const ok = await call(data, '/api/data', r.token, { action: 'insert', table: 'job_sites', data: { id: 'site-y', name: 'Objekt', address: 'Weg 1', city: 'Magdeburg' } });
    expect(ok.status).toBe(200);
  });

  it('ohne E-Mail-Versand startet die Testphase sofort', async () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    const r = await registerAndToken();
    expect(r.pendingVerification).toBe(false);
    const [c] = await sql`SELECT signup_pending, trial_ends_at FROM companies WHERE id = ${r.companyId}`;
    expect(c.signup_pending).toBe(false);
    expect(c.trial_ends_at).not.toBeNull();
  });

  it('Honeypot hält Bots ab', async () => {
    const res = await call(register, '/api/auth/register', null, { ...signup, website: 'http://spam.example' });
    expect(res.status).toBe(400);
    expect(await sql`SELECT 1 FROM companies WHERE name = ${signup.companyName}`).toHaveLength(0);
  });

  it('unbestätigte Registrierungen nach 7 Tagen löschen – bestätigte bleiben', async () => {
    const old = await registerAndToken();
    await sql`UPDATE companies SET created_at = NOW() - interval '8 days' WHERE id = ${old.companyId}`;
    cookieJar.clear(); globalThis.__signupAttempts?.clear();
    const fresh = await registerAndToken({ email: 'frisch@probe.test', withSampleData: true });
    expect(await cleanupUnverifiedSignups()).toBe(1);
    expect(await sql`SELECT 1 FROM companies WHERE id = ${old.companyId}`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM users WHERE company_id = ${old.companyId}`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM companies WHERE id = ${fresh.companyId}`).toHaveLength(1);
    // echte Firmen sind nie betroffen
    await sql`UPDATE companies SET created_at = NOW() - interval '30 days' WHERE id = ${fx.a.id}`;
    expect(await cleanupUnverifiedSignups()).toBe(0);
  });
});

describe('Beispieldaten', () => {
  it('beim Registrieren laden, im Lesemodus ansehen, mit einem Klick löschen', async () => {
    delete process.env.NEXT_PUBLIC_APP_URL; // Testphase sofort, damit geschrieben werden darf
    const r = await registerAndToken({ withSampleData: true });
    const sites = await sql`SELECT count(*)::int AS n FROM job_sites WHERE company_id = ${r.companyId}`;
    expect(sites[0].n).toBeGreaterThan(0);
    expect((await send(sampleGet, 'GET', r.token)).json.data.present).toBe(true);
    expect((await send(sampleLoad, 'POST', r.token)).status).toBe(409);

    // eigene Daten bleiben beim Löschen erhalten
    const own = await call(data, '/api/data', r.token, { action: 'insert', table: 'job_sites', data: { id: 'eigenes-objekt', name: 'Eigenes Objekt', address: 'Weg 2', city: 'Magdeburg' } });
    expect(own.status).toBe(200);
    const del = await send(sampleDelete, 'DELETE', r.token);
    expect(del.status).toBe(200);
    expect(del.json.data.remaining).toBe(false);
    expect(await sql`SELECT id FROM job_sites WHERE company_id = ${r.companyId}`).toEqual([{ id: 'eigenes-objekt' }]);
    expect(await sql`SELECT 1 FROM clients WHERE company_id = ${r.companyId}`).toHaveLength(0);
    expect(await sql`SELECT role FROM users WHERE company_id = ${r.companyId}`).toEqual([{ role: 'ADMIN' }]);

    expect((await send(sampleLoad, 'POST', r.token)).status).toBe(201);
  });

  it('nur Administratoren', async () => {
    expect((await send(sampleDelete, 'DELETE', await tokenFor(fx.a, 'MANAGER'))).status).toBe(403);
  });
});

describe('Plattform-Verwaltung', () => {
  async function operatorToken() {
    await sql`UPDATE users SET role = 'SUPER_ADMIN', email = 'betreiber@plattform.test' WHERE id = ${fx.a.users.ADMIN.id}`;
    return tokenFor(fx.a, 'ADMIN', { role: 'SUPER_ADMIN', email: 'betreiber@plattform.test' });
  }

  it('nur SUPER_ADMIN UND E-Mail in PLATFORM_ADMIN_EMAILS – sonst 404', async () => {
    expect((await send(platformList, 'GET', await tokenFor(fx.a, 'ADMIN'))).status).toBe(404);
    const superElse = await tokenFor(fx.b, 'ADMIN', { role: 'SUPER_ADMIN' });
    expect((await send(platformList, 'GET', superElse)).status).toBe(404);
    const op = await operatorToken();
    delete process.env.PLATFORM_ADMIN_EMAILS;
    expect((await send(platformList, 'GET', op)).status).toBe(404);
    process.env.PLATFORM_ADMIN_EMAILS = 'betreiber@plattform.test';
    const list = await send(platformList, 'GET', op);
    expect(list.status).toBe(200);
    expect(list.json.data.map((c: any) => c.id)).toEqual(expect.arrayContaining([fx.a.id, fx.b.id]));
  });

  it('Firma anlegen, Admin einladen, Testphase verlängern, befreien', async () => {
    const op = await operatorToken();
    const created = await send(platform, 'POST', op, {
      action: 'create', companyName: 'Kunde Eins GmbH', adminName: 'Karl Kunde', adminEmail: 'karl@kunde.test',
      plan: 'trial', trialDays: 30, withSampleData: true,
    });
    expect(created.status).toBe(200);
    const id = created.json.data.companyId;
    expect(created.json.data.invite.mailed).toBe(true);
    expect(mailOutbox.at(-1)!.to).toBe('karl@kunde.test');
    const [c] = await sql`SELECT created_via, billing_exempt, signup_pending, trial_ends_at FROM companies WHERE id = ${id}`;
    expect(c).toMatchObject({ created_via: 'platform', billing_exempt: false, signup_pending: false });
    expect((new Date(c.trial_ends_at).getTime() - Date.now()) / 86_400_000).toBeGreaterThan(29.9);

    // Admin kann sich nicht mit unbekanntem Passwort anmelden; nur über den Link
    const [admin] = await sql`SELECT role, last_login FROM users WHERE email = 'karl@kunde.test'`;
    expect(admin).toEqual({ role: 'ADMIN', last_login: null });

    expect((await send(platform, 'POST', op, {
      action: 'create', companyName: 'Doppelt', adminName: 'X Y', adminEmail: fx.b.users.WORKER.email, plan: 'trial',
    })).status).toBe(409);

    const ext = await send(platform, 'POST', op, { action: 'extend_trial', companyId: id, days: 7 });
    expect(ext.status).toBe(200);
    expect((Date.parse(ext.json.data.trialEndsAt) - Date.now()) / 86_400_000).toBeGreaterThan(36.9);

    expect((await send(platform, 'POST', op, { action: 'set_exempt', companyId: id, exempt: true })).status).toBe(200);
    const [after] = await sql`SELECT billing_exempt FROM companies WHERE id = ${id}`;
    expect(after.billing_exempt).toBe(true);

    expect((await send(platform, 'POST', op, { action: 'resend_invite', companyId: id })).status).toBe(200);
    const [audit] = await sql`SELECT count(*)::int AS n FROM audit_logs WHERE company_id = ${id} AND action LIKE 'platform.%'`;
    expect(audit.n).toBe(4);
  });

  it('ohne E-Mail-Versand: Einladungslink zum Weitergeben (nicht im Protokoll)', async () => {
    const op = await operatorToken();
    delete process.env.NEXT_PUBLIC_APP_URL;
    const created = await send(platform, 'POST', op, {
      action: 'create', companyName: 'Kunde Zwei', adminName: 'Zora Zwei', adminEmail: 'zora@kunde.test', plan: 'exempt',
    }, '/api/platform');
    expect(created.json.data.invite).toMatchObject({ mailed: false });
    expect(created.json.data.invite.link).toMatch(/^http:\/\/localhost\/einladung\?token=/);
    const logs = await sql`SELECT new_value::text AS v FROM audit_logs WHERE company_id = ${created.json.data.companyId}`;
    expect(logs.map(l => l.v).join()).not.toContain('token=');
  });

  it('unbestätigte Registrierung manuell freischalten', async () => {
    const r = await registerAndToken();
    const op = await operatorToken();
    expect((await send(platform, 'POST', op, { action: 'activate', companyId: r.companyId })).status).toBe(200);
    const [c] = await sql`SELECT signup_pending, trial_ends_at FROM companies WHERE id = ${r.companyId}`;
    expect(c.signup_pending).toBe(false);
    expect(c.trial_ends_at).not.toBeNull();
    expect((await send(platform, 'POST', op, { action: 'activate', companyId: r.companyId })).status).toBe(409);
  });
});
