/**
 * Darf eine Firma die App nutzen – und wie viele Mitarbeiter?
 *
 *   exempt     → befreit (eigene Firma, Bestandskunden), keine Grenzen
 *   unverified → selbst registriert, E-Mail noch nicht bestätigt: nur Lesen
 *   trial      → Testphase (14 Tage ab E-Mail-Bestätigung), keine Grenze bei Mitarbeitern
 *   active    → Abo bezahlt, Grenze = Paketgröße
 *   past_due  → Zahlung fehlgeschlagen: 7 Tage Kulanz, dann nur Lesen
 *   expired   → Testphase vorbei / Abo beendet: nur Lesen
 *
 * Abrechnungsrelevant („Mitarbeiter“) ist jedes Konto außer Admins und
 * Kundenportal-Zugängen, das heute beschäftigt ist (Ein-/Austritt).
 */
import { withTenant, type Db } from '@/lib/db';
import { trialDays, type BillingInterval } from '@/lib/billing/pricing';

export const GRACE_DAYS = 7;
export const NON_BILLABLE_ROLES = ['ADMIN', 'SUPER_ADMIN', 'CLIENT'];

export type BillingState = 'exempt' | 'unverified' | 'trial' | 'active' | 'past_due' | 'expired';

export interface Entitlement {
  state: BillingState;
  readOnly: boolean;
  /** null = keine Grenze */
  seatLimit: number | null;
  seatsUsed: number;
  trialEndsAt: string | null;
  periodEnd: string | null;
  interval: BillingInterval | null;
  cancelAtPeriodEnd: boolean;
  pendingSeats: number | null;
}

export class BillingError extends Error {
  constructor(message: string, public status = 402, public code: 'READ_ONLY' | 'SEAT_LIMIT' | 'BILLING' | 'UNVERIFIED' = 'BILLING') {
    super(message);
  }
}

export async function countBillableSeats(db: Db, companyId: string): Promise<number> {
  const [row] = await db`
    SELECT count(*)::int AS n FROM users
     WHERE company_id = ${companyId}
       AND role NOT IN ${db(NON_BILLABLE_ROLES)}
       AND email NOT LIKE '%@beispiel.invalid'   -- Beispiel-Mitarbeiter zählen nicht
       AND (contract_start IS NULL OR contract_start <= (NOW() AT TIME ZONE 'Europe/Berlin')::date)
       AND (contract_end IS NULL OR contract_end >= (NOW() AT TIME ZONE 'Europe/Berlin')::date)
  `;
  return row.n as number;
}

export async function getEntitlement(companyId: string, db?: Db): Promise<Entitlement> {
  if (!db) return withTenant(companyId, tx => getEntitlement(companyId, tx));
  const [company] = await db`
    SELECT billing_exempt, signup_pending,
           COALESCE(trial_ends_at, created_at + make_interval(days => ${trialDays()})) AS trial_ends_at
      FROM companies WHERE id = ${companyId}
  `;
  const [sub] = await db`
    SELECT interval, seats, pending_seats, status, to_char(current_period_end, 'YYYY-MM-DD') AS period_end,
           cancel_at_period_end, past_due_since
      FROM subscriptions WHERE company_id = ${companyId}
  `;
  const seatsUsed = await countBillableSeats(db, companyId);
  const base = {
    seatsUsed,
    trialEndsAt: company?.trial_ends_at ? new Date(company.trial_ends_at).toISOString() : null,
    periodEnd: sub?.period_end ?? null,
    interval: (sub?.interval as BillingInterval) ?? null,
    cancelAtPeriodEnd: !!sub?.cancel_at_period_end,
    pendingSeats: sub?.pending_seats ?? null,
  };
  if (!company || company.billing_exempt) return { ...base, state: 'exempt', readOnly: false, seatLimit: null };
  if (company.signup_pending) return { ...base, trialEndsAt: null, state: 'unverified', readOnly: true, seatLimit: null };

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
  const paidThrough = sub?.period_end && sub.period_end > today;
  if (sub && (sub.status === 'active' || sub.status === 'canceled') && paidThrough) {
    return { ...base, state: 'active', readOnly: false, seatLimit: sub.seats };
  }
  if (sub?.status === 'past_due') {
    const since = sub.past_due_since ? new Date(sub.past_due_since).getTime() : Date.now();
    const graceOver = Date.now() - since > GRACE_DAYS * 86_400_000;
    return { ...base, state: graceOver ? 'expired' : 'past_due', readOnly: graceOver, seatLimit: sub.seats };
  }
  // Testphase nur, solange noch nie eine bezahlte Laufzeit begonnen hat.
  if (!sub?.period_end && company.trial_ends_at && new Date(company.trial_ends_at).getTime() > Date.now()) {
    return { ...base, state: 'trial', readOnly: false, seatLimit: null };
  }
  return { ...base, state: 'expired', readOnly: true, seatLimit: sub?.seats ?? 0 };
}

/** Schreibzugriff verweigern, wenn nur noch gelesen werden darf. */
export async function assertWritable(companyId: string, db?: Db): Promise<void> {
  const e = await getEntitlement(companyId, db);
  if (e.state === 'unverified') {
    throw new BillingError(
      'Bitte bestätigen Sie zuerst Ihre E-Mail-Adresse (Link in Ihrem Postfach). Danach beginnt die kostenlose Testphase.',
      402, 'UNVERIFIED',
    );
  }
  if (e.readOnly) {
    throw new BillingError(
      e.state === 'expired' && !e.periodEnd
        ? 'Die Testphase ist abgelaufen. Daten bleiben lesbar; zum Weiterarbeiten bitte unter „Abonnement“ ein Paket wählen.'
        : 'Das Abonnement ist nicht bezahlt. Daten bleiben lesbar; zum Weiterarbeiten bitte unter „Abonnement“ die Zahlung erneuern.',
      402, 'READ_ONLY',
    );
  }
}

/** Nach dem Anlegen/Reaktivieren von Mitarbeitern (in derselben Transaktion): Paketgröße eingehalten? */
export async function assertSeatLimit(db: Db, companyId: string): Promise<void> {
  const e = await getEntitlement(companyId, db);
  if (e.seatLimit != null && e.seatsUsed > e.seatLimit) {
    throw new BillingError(
      `Ihr Paket umfasst ${e.seatLimit} Mitarbeiter (Admins zählen nicht). Für weitere Mitarbeiter bitte unter „Abonnement“ das Paket vergrößern.`,
      402, 'SEAT_LIMIT',
    );
  }
}

/**
 * Für Routen: 402-Antwort, wenn die Firma nur lesen darf, sonst null.
 * Antwort mit code, damit Web und App gezielt auf „Abonnement“ hinweisen.
 */
export async function billingBlock(companyId: string): Promise<Response | null> {
  try {
    await assertWritable(companyId);
    return null;
  } catch (error) {
    if (error instanceof BillingError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
    throw error;
  }
}
