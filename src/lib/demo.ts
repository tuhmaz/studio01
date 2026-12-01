/**
 * Live-Demo: jeder Besucher bekommt eine eigene Firma mit Beispieldaten,
 * angemeldet als Admin, für 24 Stunden. Danach wird alles gelöscht
 * (Cron /api/cron/notifications). Keine E-Mails, kein Abo, keine echten
 * E-Mail-Adressen (angelegte Konten bekommen eine .invalid-Adresse).
 *
 *   DEMO_ENABLED=true        – Demo anbieten
 *   DEMO_MAX_ACTIVE=300      – Obergrenze gleichzeitiger Demos
 */
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { systemSql, withTenant } from '@/lib/db';
import { seedSampleData } from '@/lib/sample-data';

export const DEMO_HOURS = 24;
export const DEMO_EMAIL_DOMAIN = 'demo.invalid';

export const demoEnabled = () => process.env.DEMO_ENABLED === 'true';
const maxActive = () => Number(process.env.DEMO_MAX_ACTIVE) || 300;

export class DemoError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export async function isDemoCompany(companyId: string): Promise<boolean> {
  const [row] = await systemSql`SELECT is_demo FROM companies WHERE id = ${companyId}`;
  return !!row?.is_demo;
}

/** In Demo-Firmen keine echten Adressen belegen: max@firma.de → max.firma.de.k3f9@demo.invalid */
export function demoEmail(companyId: string, email: string): string {
  const local = email.toLowerCase().replace(/@/, '.').replace(/[^a-z0-9.+-]/g, '').slice(0, 40);
  return `${local}.${companyId.slice(-6)}@${DEMO_EMAIL_DOMAIN}`;
}

export async function createDemo(): Promise<{ companyId: string; user: { id: string; name: string; email: string } }> {
  if (!demoEnabled()) throw new DemoError('Die Live-Demo ist derzeit nicht verfügbar.', 404);
  const [{ n }] = await systemSql`SELECT count(*)::int AS n FROM companies WHERE is_demo AND demo_expires_at > NOW()`;
  if (n >= maxActive()) throw new DemoError('Gerade nutzen sehr viele Besucher die Demo. Bitte in einigen Minuten erneut versuchen.', 503);

  const companyId = `demo-${randomBytes(5).toString('hex')}`;
  const email = `admin@${companyId}.${DEMO_EMAIL_DOMAIN}`;
  const unusable = await bcrypt.hash(randomBytes(24).toString('hex'), 4);

  const user = await withTenant(companyId, async db => {
    await db`
      INSERT INTO companies (id, name, email, address, postal_code, city, hq_lat, hq_lng, is_demo, billing_exempt, demo_expires_at,
                             winter_auto_plan, portal_show_worker_names)
      VALUES (${companyId}, 'Demo Hausmeisterdienst GmbH', ${email}, 'Breiter Weg 1', '39104', 'Magdeburg', 52.1276, 11.6334,
              TRUE, TRUE, NOW() + make_interval(hours => ${DEMO_HOURS}), FALSE, TRUE)
    `;
    const [row] = await db`
      INSERT INTO users (company_id, name, email, password_hash, role, contract_type, hourly_rate, can_login_with_password, email_verified_at)
      VALUES (${companyId}, 'Demo Admin', ${email}, ${unusable}, 'ADMIN', 'VOLLZEIT', 0, FALSE, NOW())
      RETURNING id::text AS id, name, email
    `;
    await seedSampleData(db, { companyId, actorId: row.id, includeWinterLogs: true });
    return row as { id: string; name: string; email: string };
  });
  return { companyId, user };
}

/** Abgelaufene Demos samt allen Daten löschen. */
export async function cleanupDemos(limit = 50): Promise<number> {
  const expired = await systemSql`
    SELECT id FROM companies WHERE is_demo AND demo_expires_at < NOW() ORDER BY demo_expires_at LIMIT ${limit}
  `;
  for (const { id } of expired) await purgeCompany(id as string, 'demo');
  return expired.length;
}

/**
 * Firma vollständig entfernen – nur für Demo-Firmen und nie bestätigte
 * Selbstregistrierungen (der Trigger erlaubt das Löschen von
 * Streuprotokollen ausschließlich für Demo-Firmen; unbestätigte Firmen
 * konnten keine anlegen, da sie nur lesen dürfen).
 */
export async function purgeCompany(id: string, kind: 'demo' | 'unverified'): Promise<void> {
  await withTenant(id, async db => {
    const guard = kind === 'demo' ? db`is_demo` : db`signup_pending`;
    const [ok] = await db`SELECT 1 FROM companies WHERE id = ${id} AND ${guard}`;
    if (!ok) return;
    // Unveränderliche Nachweise (Trigger) dürfen in diesem Löschlauf entfernt werden.
    await db`SELECT set_config('app.purging', ${id}, true)`;
    // Tabellen, die ohne CASCADE auf Konten verweisen, zuerst leeren.
    if (kind === 'demo') await db`DELETE FROM winter_service_logs WHERE company_id = ${id}`;
    await db`DELETE FROM payslips WHERE company_id = ${id}`;
    await db`DELETE FROM payroll_settlements WHERE company_id = ${id}`;
    await db`DELETE FROM users WHERE company_id = ${id}`;
    await db`DELETE FROM companies WHERE id = ${id} AND ${guard}`;
  });
}

/** Selbstregistrierungen, deren E-Mail nach 7 Tagen nicht bestätigt ist, löschen. */
export async function cleanupUnverifiedSignups(days = 7, limit = 50): Promise<number> {
  const stale = await systemSql`
    SELECT id FROM companies
     WHERE signup_pending AND created_at < NOW() - make_interval(days => ${days})
     ORDER BY created_at LIMIT ${limit}
  `;
  for (const { id } of stale) await purgeCompany(id as string, 'unverified');
  return stale.length;
}

/** E-Mail für ein neues Konto: in Demo-Firmen nicht zustellbar umschreiben, sonst unverändert. */
export async function accountEmail(companyId: string, email: string): Promise<string> {
  if (!email || !email.includes('@')) return email;
  return (await isDemoCompany(companyId)) ? demoEmail(companyId, email) : email;
}
