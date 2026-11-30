/**
 * Plattform-Verwaltung (Betreiber von Hausmeister Pro).
 *
 * Zugriff nur, wenn BEIDES gilt:
 *   1. Rolle SUPER_ADMIN (kann nur ein SUPER_ADMIN vergeben), und
 *   2. die E-Mail steht in PLATFORM_ADMIN_EMAILS (kommagetrennt).
 * Ohne die Umgebungsvariable ist die Plattform-Verwaltung abgeschaltet.
 *
 * Abfragen laufen ohne Mandanten-Kontext (RLS erlaubt dann alle Firmen) –
 * deshalb ausschließlich über diese Funktionen.
 */
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { systemSql, type Db } from '@/lib/db';
import type { SessionPayload } from '@/lib/auth-server';
import { issueToken } from '@/lib/auth-tokens';
import { trialDays } from '@/lib/billing/pricing';
import { getEntitlement, type Entitlement } from '@/lib/billing/entitlement';
import { seedSampleData } from '@/lib/sample-data';
import { companyIdFromName, EMAIL_RE } from '@/lib/signup';
import { appUrl, mailEnabled } from '@/lib/mail';
import { sendInvite } from '@/lib/account-mail';
import { retentionStatus, type RetentionStatus } from '@/lib/data-lifecycle';

export class PlatformError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export function platformAdminEmails(): string[] {
  return (process.env.PLATFORM_ADMIN_EMAILS ?? '')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

export function isPlatformAdmin(session: Pick<SessionPayload, 'role' | 'email'> | null | undefined): boolean {
  if (!session || session.role !== 'SUPER_ADMIN') return false;
  return platformAdminEmails().includes(String(session.email ?? '').toLowerCase());
}

export interface PlatformCompany {
  id: string;
  name: string;
  createdAt: string;
  createdVia: string | null;
  isDemo: boolean;
  signupPending: boolean;
  billingExempt: boolean;
  trialEndsAt: string | null;
  admins: { id: string; name: string; email: string; verified: boolean; hasLoggedIn: boolean }[];
  users: number;
  lastLogin: string | null;
  entitlement: Pick<Entitlement, 'state' | 'readOnly' | 'seatsUsed' | 'seatLimit' | 'periodEnd' | 'interval' | 'cancelAtPeriodEnd'>;
  retention: RetentionStatus;
}

export async function listCompanies(opts: { includeDemos?: boolean } = {}): Promise<PlatformCompany[]> {
  const rows = await systemSql`
    SELECT c.id, c.name, c.created_at, c.created_via, c.is_demo, c.signup_pending, c.billing_exempt, c.trial_ends_at,
           (SELECT count(*)::int FROM users u WHERE u.company_id = c.id AND u.role <> 'CLIENT') AS users,
           (SELECT max(u.last_login) FROM users u WHERE u.company_id = c.id) AS last_login,
           COALESCE((
             SELECT json_agg(json_build_object(
                      'id', u.id, 'name', u.name, 'email', u.email,
                      'verified', u.email_verified_at IS NOT NULL, 'hasLoggedIn', u.last_login IS NOT NULL)
                    ORDER BY u.created_at)
               FROM users u WHERE u.company_id = c.id AND u.role IN ('ADMIN', 'SUPER_ADMIN')
           ), '[]'::json) AS admins
      FROM companies c
     ${opts.includeDemos ? systemSql`` : systemSql`WHERE NOT c.is_demo`}
     ORDER BY c.created_at DESC
     LIMIT 500
  `;
  const out: PlatformCompany[] = [];
  for (const r of rows) {
    const e = await getEntitlement(r.id as string, systemSql);
    const retention = await retentionStatus(r.id as string, systemSql);
    out.push({
      id: r.id, name: r.name,
      createdAt: new Date(r.created_at).toISOString(),
      createdVia: r.created_via, isDemo: r.is_demo, signupPending: r.signup_pending, billingExempt: r.billing_exempt,
      trialEndsAt: r.trial_ends_at ? new Date(r.trial_ends_at).toISOString() : null,
      admins: r.admins, users: r.users, lastLogin: r.last_login ? new Date(r.last_login).toISOString() : null,
      entitlement: {
        state: e.state, readOnly: e.readOnly, seatsUsed: e.seatsUsed, seatLimit: e.seatLimit,
        periodEnd: e.periodEnd, interval: e.interval, cancelAtPeriodEnd: e.cancelAtPeriodEnd,
      },
      retention,
    });
  }
  return out;
}

async function requireCompany(db: Db, companyId: unknown) {
  if (typeof companyId !== 'string' || !companyId) throw new PlatformError('companyId fehlt');
  const [c] = await db`SELECT id, name, is_demo FROM companies WHERE id = ${companyId}`;
  if (!c) throw new PlatformError('Firma nicht gefunden', 404);
  if (c.is_demo) throw new PlatformError('Demo-Firmen werden automatisch verwaltet.', 409);
  return c as { id: string; name: string };
}

/** Einladungslink (7 Tage) – per E-Mail, oder zum Weitergeben, wenn kein Versand eingerichtet ist. */
async function inviteAdmin(userId: string, companyId: string, actor: SessionPayload, origin: string) {
  if (mailEnabled()) {
    await sendInvite(userId, { userId: actor.userId, name: actor.name });
    return { mailed: true, link: null as string | null };
  }
  const token = await issueToken({ companyId, userId, purpose: 'invite', createdBy: actor.userId });
  return { mailed: false, link: `${appUrl() || origin}/einladung?token=${encodeURIComponent(token)}` };
}

export interface CreateCompanyInput {
  companyName: string;
  adminName: string;
  adminEmail: string;
  plan: 'trial' | 'exempt';
  trialDays?: number;
  withSampleData?: boolean;
}

export async function createCompany(input: CreateCompanyInput, actor: SessionPayload, origin: string) {
  const companyName = String(input.companyName ?? '').trim();
  const adminName = String(input.adminName ?? '').trim();
  const adminEmail = String(input.adminEmail ?? '').trim().toLowerCase();
  if (companyName.length < 2 || companyName.length > 120) throw new PlatformError('Bitte einen Firmennamen angeben.');
  if (adminName.length < 2) throw new PlatformError('Bitte den Namen des Administrators angeben.');
  if (!EMAIL_RE.test(adminEmail)) throw new PlatformError('Bitte eine gültige E-Mail-Adresse angeben.');
  const plan = input.plan === 'exempt' ? 'exempt' : 'trial';
  const days = Math.round(Number(input.trialDays ?? trialDays()));
  if (plan === 'trial' && !(days >= 1 && days <= 365)) throw new PlatformError('Testphase: 1–365 Tage.');

  const [taken] = await systemSql`SELECT 1 FROM users WHERE lower(email) = ${adminEmail} LIMIT 1`;
  if (taken) throw new PlatformError('Diese E-Mail-Adresse hat bereits ein Konto (ggf. in einer anderen Firma).', 409);

  const companyId = companyIdFromName(companyName);
  // Unbrauchbares Passwort: Der Admin legt es über den Einladungslink selbst fest.
  const passwordHash = await bcrypt.hash(randomBytes(32).toString('base64url'), 12);
  const admin = await systemSql.begin(async tx => {
    await tx`SELECT set_config('app.company_id', ${companyId}, true)`;
    await tx`
      INSERT INTO companies (id, name, email, billing_email, billing_exempt, trial_ends_at, created_via)
      VALUES (${companyId}, ${companyName}, ${adminEmail}, ${adminEmail}, ${plan === 'exempt'},
              ${plan === 'trial' ? tx`NOW() + make_interval(days => ${days})` : null}, 'platform')
    `;
    const [u] = await tx`
      INSERT INTO users (company_id, name, email, password_hash, role, contract_type, hourly_rate)
      VALUES (${companyId}, ${adminName}, ${adminEmail}, ${passwordHash}, 'ADMIN', 'VOLLZEIT', 0)
      RETURNING id::text AS id
    `;
    if (input.withSampleData) await seedSampleData(tx as unknown as Db, { companyId, actorId: u.id as string });
    return u as { id: string };
  });
  let invite: { mailed: boolean; link: string | null; error?: string };
  try {
    invite = await inviteAdmin(admin.id, companyId, actor, origin);
  } catch (error) {
    console.error('[platform] invite', error);
    invite = { mailed: false, link: null, error: 'Firma angelegt, aber die Einladung konnte nicht gesendet werden. Bitte erneut senden.' };
  }
  return { companyId, adminId: admin.id, invite };
}

export async function extendTrial(companyId: unknown, days: unknown) {
  const d = Math.round(Number(days));
  if (!(d >= 1 && d <= 365)) throw new PlatformError('1–365 Tage');
  const c = await requireCompany(systemSql, companyId);
  // Ab heute oder ab bisherigem Ende – je nachdem, was später liegt.
  const [row] = await systemSql`
    UPDATE companies
       SET trial_ends_at = GREATEST(NOW(), COALESCE(trial_ends_at, created_at + make_interval(days => ${trialDays()})))
                           + make_interval(days => ${d}),
           signup_pending = FALSE
     WHERE id = ${c.id}
    RETURNING trial_ends_at
  `;
  return { trialEndsAt: new Date(row.trial_ends_at).toISOString() };
}

export async function setExempt(companyId: unknown, exempt: unknown) {
  const c = await requireCompany(systemSql, companyId);
  await systemSql`UPDATE companies SET billing_exempt = ${exempt === true}, signup_pending = FALSE WHERE id = ${c.id}`;
  return { exempt: exempt === true };
}

/** Registrierung ohne E-Mail-Bestätigung freischalten (z. B. nach Telefonat). */
export async function activateSignup(companyId: unknown) {
  const c = await requireCompany(systemSql, companyId);
  const [row] = await systemSql`
    UPDATE companies SET signup_pending = FALSE, trial_ends_at = NOW() + make_interval(days => ${trialDays()})
     WHERE id = ${c.id} AND signup_pending
    RETURNING id
  `;
  if (!row) throw new PlatformError('Die Firma ist bereits freigeschaltet.', 409);
  return { activated: true };
}

/** Einladung erneut senden – an den ersten Administrator, der sich noch nie angemeldet hat. */
export async function resendInvite(companyId: unknown, actor: SessionPayload, origin: string) {
  const c = await requireCompany(systemSql, companyId);
  const [admin] = await systemSql`
    SELECT id::text AS id FROM users
     WHERE company_id = ${c.id} AND role IN ('ADMIN', 'SUPER_ADMIN') AND last_login IS NULL
     ORDER BY created_at LIMIT 1
  `;
  if (!admin) throw new PlatformError('Alle Administratoren haben sich bereits angemeldet – bitte „Passwort vergessen“ nutzen.', 409);
  return inviteAdmin(admin.id, c.id, actor, origin);
}
