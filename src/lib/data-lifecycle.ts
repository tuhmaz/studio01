/**
 * Was mit den Daten einer Firma nach Vertragsende passiert.
 *
 *  1. Vertrag endet (Testphase abgelaufen, Abo gekündigt oder Zahlung
 *     endgültig ausgefallen): Die Firma kann nur noch lesen – und jederzeit
 *     alles exportieren (/api/company-export).
 *  2. 30 und 7 Tage vor dem Löschtermin: Hinweis-Mail an die Administratoren.
 *  3. DATA_RETENTION_DAYS (Standard 90, mindestens 30) nach Vertragsende:
 *     Alle Firmendaten werden gelöscht, auch Fotos im Speicher. Erhalten
 *     bleiben nur die Firma als unser Kunde, unsere Rechnungen, Zahlungen und
 *     das Abonnement (eigene Aufbewahrungspflicht, § 147 AO).
 *
 * Schließt die Firma vorher wieder ein Abo ab, wird nichts gelöscht. Der
 * Plattformbetreiber kann die Löschung aussetzen (deletion_hold, z. B. bei
 * einem Rechtsstreit) oder – nach Vertragsende – sofort ausführen.
 */
import { systemSql, withTenant, type Db } from '@/lib/db';
import { GRACE_DAYS, getEntitlement } from '@/lib/billing/entitlement';
import { trialDays } from '@/lib/billing/pricing';
import { getStorage } from '@/lib/storage';
import { appUrl, mailEnabled, retentionMail, sendMail } from '@/lib/mail';
import { writeAuditLog } from '@/lib/audit';

/** Tabellen, die beim Löschen bleiben: unsere eigenen Geschäftsunterlagen. */
const KEEP = new Set(['companies', 'invoices', 'billing_payments', 'subscriptions']);
const NOTICE_DAYS = [30, 7] as const;
const DAY = 86_400_000;

export function retentionDays(): number {
  const n = Number(process.env.DATA_RETENTION_DAYS);
  return Number.isFinite(n) && n >= 30 ? Math.floor(n) : 90;
}

export interface RetentionStatus {
  /** Vertragsende, oder null solange der Vertrag läuft bzw. die Firma nie gelöscht wird. */
  endedAt: string | null;
  /** Ab diesem Tag werden die Daten gelöscht. */
  deleteAfter: string | null;
  hold: boolean;
  deletedAt: string | null;
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export async function retentionStatus(companyId: string, db: Db): Promise<RetentionStatus> {
  const [c] = await db`
    SELECT is_demo, billing_exempt, signup_pending, deletion_hold, data_deleted_at,
           COALESCE(trial_ends_at, created_at + make_interval(days => ${trialDays()})) AS trial_ends_at
      FROM companies WHERE id = ${companyId}
  `;
  const none = { endedAt: null, deleteAfter: null, hold: !!c?.deletion_hold, deletedAt: iso(c?.data_deleted_at) };
  // Demos und unbestätigte Registrierungen räumt src/lib/demo.ts auf.
  if (!c || c.is_demo || c.billing_exempt || c.signup_pending || c.data_deleted_at) return none;

  const e = await getEntitlement(companyId, db);
  if (e.state !== 'expired') return none;

  const [sub] = await db`SELECT status, current_period_end, past_due_since FROM subscriptions WHERE company_id = ${companyId}`;
  let ended: Date;
  if (sub?.status === 'past_due' && sub.past_due_since) {
    ended = new Date(new Date(sub.past_due_since).getTime() + GRACE_DAYS * DAY);
  } else if (sub?.current_period_end) {
    ended = new Date(sub.current_period_end);
  } else {
    ended = new Date(c.trial_ends_at);
  }
  return {
    ...none,
    endedAt: ended.toISOString(),
    deleteAfter: new Date(ended.getTime() + retentionDays() * DAY).toISOString(),
  };
}

export class LifecycleError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/**
 * Alle Daten der Firma löschen. Nur nach Vertragsende und ohne Sperre –
 * außer `force` (Plattformbetreiber, schriftlicher Wunsch des Kunden).
 */
export async function purgeCompanyData(
  companyId: string,
  opts: { force?: boolean; actor?: { userId: string; email: string } | null } = {},
): Promise<{ tables: Record<string, number>; media: number }> {
  const status = await retentionStatus(companyId, systemSql);
  if (status.deletedAt) throw new LifecycleError('Die Daten dieser Firma sind bereits gelöscht.', 409);
  if (!opts.force) {
    if (status.hold) throw new LifecycleError('Die Löschung ist für diese Firma ausgesetzt.', 409);
    if (!status.endedAt) throw new LifecycleError('Der Vertrag dieser Firma läuft noch.', 409);
  }

  const counts: Record<string, number> = {};
  const storageKeys = await withTenant(companyId, async db => {
    // Erlaubt den Triggern das Löschen unveränderlicher Einträge – nur in dieser Transaktion.
    await db`SELECT set_config('app.purging', ${companyId}, true)`;
    const [company] = await db`SELECT is_demo, billing_exempt FROM companies WHERE id = ${companyId} FOR UPDATE`;
    if (!company) throw new LifecycleError('Firma nicht gefunden', 404);
    if (company.is_demo) throw new LifecycleError('Demo-Firmen werden automatisch entfernt.', 409);
    if (company.billing_exempt && !opts.force) throw new LifecycleError('Diese Firma ist vom Abo befreit.', 409);

    const keys = (await db`SELECT storage_key FROM media_files WHERE company_id = ${companyId}`)
      .map(r => r.storage_key as string);

    const tables = (await db`
      SELECT c.table_name FROM information_schema.columns c
        JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
       WHERE c.table_schema = 'public' AND c.column_name = 'company_id' AND t.table_type = 'BASE TABLE'
    `).map(r => r.table_name as string).filter(t => !KEEP.has(t));

    // Reihenfolge ergibt sich aus den Fremdschlüsseln: was noch referenziert
    // wird, kommt in der nächsten Runde dran.
    let pending = tables;
    for (let round = 0; pending.length && round < tables.length + 1; round++) {
      const blocked: string[] = [];
      for (const table of pending) {
        try {
          const n = await db.savepoint(sp => sp`DELETE FROM ${sp(table)} WHERE company_id = ${companyId}`);
          counts[table] = (counts[table] ?? 0) + n.count;
        } catch (error) {
          if ((error as { code?: string }).code !== '23503') throw error;
          blocked.push(table);
        }
      }
      if (blocked.length === pending.length) {
        throw new Error(`Löschen blockiert durch Fremdschlüssel: ${blocked.join(', ')}`);
      }
      pending = blocked;
    }

    await db`
      UPDATE companies
         SET data_deleted_at = NOW(), deletion_hold = FALSE, winter_auto_plan = FALSE
       WHERE id = ${companyId}
    `;
    return keys;
  });

  // Erst nach dem Commit: Schlägt das fehl, bleiben nur verwaiste Dateien ohne Bezug.
  let media = 0;
  if (storageKeys.length) {
    const storage = getStorage();
    for (const key of storageKeys) {
      await storage.delete(key).then(() => { media++; }, error => console.error('[purge] media', key, error));
    }
  }

  await writeAuditLog({
    companyId,
    action: 'company.data_deleted',
    entityType: 'companies',
    entityId: companyId,
    newValue: { tables: counts, media, forced: !!opts.force, by: opts.actor?.email ?? 'automatisch (Aufbewahrungsfrist)' },
  });
  return { tables: counts, media };
}

export async function setDeletionHold(companyId: string, hold: boolean): Promise<void> {
  const [row] = await systemSql`UPDATE companies SET deletion_hold = ${hold} WHERE id = ${companyId} AND NOT is_demo RETURNING id`;
  if (!row) throw new LifecycleError('Firma nicht gefunden', 404);
}

const fmtDay = (isoDate: string) =>
  new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(isoDate));

async function sendNotice(companyId: string, companyName: string, deleteAfter: string, daysLeft: number): Promise<number> {
  const base = appUrl();
  if (!base || !mailEnabled()) return 0;
  const admins = await systemSql`
    SELECT DISTINCT lower(email) AS email FROM users
     WHERE company_id = ${companyId} AND role IN ('ADMIN', 'SUPER_ADMIN') AND email NOT LIKE '%.invalid'
    UNION
    SELECT lower(billing_email) FROM companies WHERE id = ${companyId} AND billing_email IS NOT NULL
  `;
  let sent = 0;
  for (const { email } of admins) {
    await sendMail(retentionMail({
      to: email as string, companyName, deleteOn: fmtDay(deleteAfter), daysLeft, url: `${base}/settings#datenexport`,
    })).then(() => { sent++; }, error => console.error('[retention] mail', companyId, error));
  }
  return sent;
}

/**
 * Täglicher Lauf (aus /api/cron/notifications): Hinweise verschicken,
 * fällige Firmen löschen, Hinweise zurücksetzen, wenn wieder bezahlt wurde.
 */
export async function runRetention(now = Date.now()): Promise<{ notified: number; deleted: string[] }> {
  const companies = await systemSql`
    SELECT id, name, retention_notices FROM companies
     WHERE NOT is_demo AND NOT billing_exempt AND NOT signup_pending AND data_deleted_at IS NULL
  `;
  let notified = 0;
  const deleted: string[] = [];
  for (const c of companies) {
    const id = c.id as string;
    try {
      const s = await retentionStatus(id, systemSql);
      if (!s.deleteAfter) {
        if (c.retention_notices) await systemSql`UPDATE companies SET retention_notices = 0 WHERE id = ${id}`;
        continue;
      }
      if (s.hold) continue;
      const due = new Date(s.deleteAfter).getTime();
      if (now >= due) {
        await purgeCompanyData(id);
        deleted.push(id);
        continue;
      }
      const daysLeft = Math.ceil((due - now) / DAY);
      // Welcher Hinweis ist dran? 0 = keiner, 1 = 30 Tage, 2 = 7 Tage.
      const level = NOTICE_DAYS.filter(d => daysLeft <= d).length;
      if (level > (c.retention_notices as number)) {
        if (await sendNotice(id, c.name as string, s.deleteAfter, daysLeft)) notified++;
        await systemSql`UPDATE companies SET retention_notices = ${level} WHERE id = ${id}`;
      }
    } catch (error) {
      console.error('[retention]', id, error);
    }
  }
  return { notified, deleted };
}

let lastRun = 0;
/** Höchstens alle 6 Stunden – der Cron läuft alle 5 Minuten. */
export async function runRetentionThrottled(): Promise<{ notified: number; deleted: string[] } | null> {
  if (Date.now() - lastRun < 6 * 3600_000) return null;
  lastRun = Date.now();
  return runRetention();
}
