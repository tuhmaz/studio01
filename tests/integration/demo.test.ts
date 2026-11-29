/** Live-Demo und Beispieldaten. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET as demoStatus, POST as demoStart } from '@/app/api/demo/route';
import { NextRequest } from 'next/server';
import { accountEmail, cleanupDemos, createDemo } from '@/lib/demo';
import { deleteSampleData, hasSampleData, seedSampleData } from '@/lib/sample-data';
import { countBillableSeats, getEntitlement } from '@/lib/billing/entitlement';
import { MailDisabledError, sendInvite } from '@/lib/account-mail';
import { withTenant } from '@/lib/db';
import { seed, sql, type Fixtures } from './helpers';

let fx: Fixtures;
beforeEach(async () => {
  fx = await seed();
  process.env.DEMO_ENABLED = 'true';
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test';
});
afterEach(() => { delete process.env.DEMO_ENABLED; });

describe('Live-Demo', () => {
  it('abschaltbar', async () => {
    delete process.env.DEMO_ENABLED;
    expect(await (await demoStatus()).json()).toEqual({ enabled: false });
    const res = await demoStart(new NextRequest('http://localhost/api/demo', { method: 'POST' }));
    expect(res.status).toBe(404);
  });

  it('eigene Firma mit Beispieldaten, befreit, ohne E-Mails, 24 h', async () => {
    const { companyId, user } = await createDemo();
    expect(companyId).toMatch(/^demo-[0-9a-f]{10}$/);
    const [c] = await sql`SELECT is_demo, billing_exempt, demo_expires_at FROM companies WHERE id = ${companyId}`;
    expect(c).toMatchObject({ is_demo: true, billing_exempt: true });
    expect(new Date(c.demo_expires_at).getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);
    const counts = await sql`
      SELECT (SELECT count(*) FROM job_sites WHERE company_id = ${companyId})::int AS sites,
             (SELECT count(*) FROM users WHERE company_id = ${companyId})::int AS users,
             (SELECT count(*) FROM job_assignments WHERE company_id = ${companyId})::int AS jobs,
             (SELECT count(*) FROM time_entries WHERE company_id = ${companyId})::int AS times,
             (SELECT count(*) FROM service_checks WHERE company_id = ${companyId})::int AS checks,
             (SELECT count(*) FROM clients WHERE company_id = ${companyId})::int AS clients
    `;
    expect(counts[0]).toMatchObject({ sites: 6, users: 7, clients: 2 });
    expect(counts[0].jobs).toBeGreaterThan(20);
    expect(counts[0].times).toBeGreaterThan(20);
    expect(counts[0].checks).toBeGreaterThan(10);
    expect((await getEntitlement(companyId)).state).toBe('exempt');
    await expect(sendInvite(user.id, { userId: user.id, name: 'x' })).rejects.toBeInstanceOf(MailDisabledError);
    expect(await accountEmail(companyId, 'chef@firma.de')).toMatch(/^chef\.firma\.de\.[0-9a-f]{6}@demo\.invalid$/);
    expect(await accountEmail('co-a', 'chef@firma.de')).toBe('chef@firma.de');
  });

  it('abgelaufene Demos werden samt Streuprotokoll gelöscht; echte Protokolle bleiben geschützt', async () => {
    const { companyId } = await createDemo();
    await sql`UPDATE companies SET demo_expires_at = NOW() - interval '1 minute' WHERE id = ${companyId}`;
    expect(await cleanupDemos()).toBe(1);
    expect(await sql`SELECT 1 FROM companies WHERE id = ${companyId}`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM users WHERE company_id = ${companyId}`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM winter_service_logs WHERE company_id = ${companyId}`).toHaveLength(0);

    await withTenant('co-a', db => seedSampleData(db, { companyId: 'co-a', actorId: fx.a.users.ADMIN.id, includeWinterLogs: true }));
    const winter = await sql`SELECT count(*)::int AS n FROM winter_service_logs WHERE company_id = 'co-a'`;
    if (winter[0].n > 0) await expect(sql`DELETE FROM winter_service_logs WHERE company_id = 'co-a'`).rejects.toThrow(/append-only/);
  });
});

describe('Beispieldaten im Testkonto', () => {
  it('zählen nicht als Mitarbeiter und lassen sich ohne eigene Daten zu verlieren löschen', async () => {
    const before = await countBillableSeats(sql, 'co-a');
    await withTenant('co-a', db => seedSampleData(db, { companyId: 'co-a', actorId: fx.a.users.ADMIN.id }));
    expect(await countBillableSeats(sql, 'co-a')).toBe(before);
    expect(await hasSampleData(sql, 'co-a')).toBe(true);
    expect(await sql`SELECT 1 FROM winter_service_logs WHERE company_id = 'co-a'`).toHaveLength(0);

    // Eigener Einsatz an einem Beispiel-Objekt mit eigenem Mitarbeiter → Objekt bleibt.
    const [site] = await sql`SELECT id FROM job_sites WHERE company_id = 'co-a' AND id LIKE 'sample-%' LIMIT 1`;
    await sql`INSERT INTO job_assignments (id, company_id, job_site_id, title, scheduled_date, assigned_worker_ids)
              VALUES ('own-job', 'co-a', ${site.id}, 'Eigener Einsatz', '2026-12-10', ${sql.array([fx.a.users.WORKER.id])})`;
    const removed = await withTenant('co-a', db => deleteSampleData(db, 'co-a'));
    expect(removed).toBeGreaterThan(50);
    expect(await sql`SELECT 1 FROM users WHERE company_id = 'co-a' AND email LIKE '%@beispiel.invalid'`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM job_sites WHERE id = ${site.id}`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM job_assignments WHERE id = 'own-job'`).toHaveLength(1);
    expect(await sql`SELECT count(*)::int AS n FROM job_sites WHERE company_id = 'co-a' AND id LIKE 'sample-%'`).toEqual([{ n: 1 }]);
    expect(await sql`SELECT 1 FROM job_sites WHERE id = ${fx.a.jobSiteId}`).toHaveLength(1);
  });
});
