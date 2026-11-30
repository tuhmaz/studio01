/**
 * Abonnement: Abschluss, Webhook (Zahlungen), Paketgröße, Kündigung.
 * Preise und Laufzeiten: src/lib/billing/pricing.ts; Mollie: ./mollie.ts.
 *
 * Laufzeit = [current_period_start, current_period_end) – das Ende ist der
 * erste Tag, der nicht mehr bezahlt ist; dort bucht das Mollie-Abo erneut.
 */
import { systemSql, withTenant, type Db } from '@/lib/db';
import { appUrl } from '@/lib/mail';
import {
  addInterval, euro, minSeats, periodPrice, upgradeCharge, vatRate, MAX_SEATS, type BillingInterval,
} from '@/lib/billing/pricing';
import { countBillableSeats } from '@/lib/billing/entitlement';
import { issueInvoice } from '@/lib/billing/invoices';
import {
  cancelSubscription, createCustomer, createPayment, createSubscription, getPayment, getValidMandate, updateSubscriptionAmount,
  type MolliePayment,
} from '@/lib/billing/mollie';

export class SubscriptionError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

const berlinToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
const fmt = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const lastDay = (endExclusive: string) => new Date(Date.parse(`${endExclusive}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const intervalLabel = (i: BillingInterval) => (i === 'year' ? 'jährlich' : 'monatlich');

function urls() {
  const base = appUrl();
  // Im Betrieb nur https (Mollie ruft den Webhook öffentlich auf). Zum lokalen Testen
  // gegen einen Mollie-Simulator: BILLING_ALLOW_HTTP=1.
  const httpAllowed = process.env.NODE_ENV !== 'production' || process.env.BILLING_ALLOW_HTTP === '1';
  if (!base || (!base.startsWith('https://') && !httpAllowed)) {
    throw new SubscriptionError('NEXT_PUBLIC_APP_URL (https) fehlt – Mollie braucht eine öffentliche Adresse für den Webhook.', 503);
  }
  return {
    webhook: `${base}/api/billing/webhook`,
    redirect: `${base}/abonnement?zahlung=zurueck`,
  };
}

interface SubRow {
  company_id: string;
  interval: BillingInterval;
  seats: number;
  pending_seats: number | null;
  status: string;
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  mollie_customer_id: string | null;
  mollie_subscription_id: string | null;
}

async function loadSub(db: Db, companyId: string): Promise<SubRow | null> {
  const [row] = await db`
    SELECT company_id, interval, seats, pending_seats, status,
           to_char(current_period_start, 'YYYY-MM-DD') AS current_period_start,
           to_char(current_period_end, 'YYYY-MM-DD') AS current_period_end,
           cancel_at_period_end, mollie_customer_id, mollie_subscription_id
      FROM subscriptions WHERE company_id = ${companyId}
  `;
  return (row as SubRow) ?? null;
}

const paidThrough = (sub: SubRow | null) => !!sub?.current_period_end && sub.current_period_end > berlinToday();

/* -------------------------------------------------------------- Abschluss */

export async function startCheckout(
  session: { companyId: string; userId: string; email: string },
  input: { interval: unknown; seats: unknown },
): Promise<{ checkoutUrl: string; paymentId: string }> {
  const interval = input.interval === 'year' ? 'year' : input.interval === 'month' ? 'month' : null;
  if (!interval) throw new SubscriptionError('Bitte monatlich oder jährlich wählen.');
  const seats = Number(input.seats);
  const { webhook, redirect } = urls();

  const company = await withTenant(session.companyId, async db => {
    const [c] = await db`
      SELECT id, name, address, postal_code, city, COALESCE(billing_email, email) AS email, billing_exempt,
             COALESCE(trial_ends_at, created_at + interval '14 days') AS trial_ends_at
        FROM companies WHERE id = ${session.companyId}
    `;
    return {
      ...(c as { id: string; name: string; address: string | null; postal_code: string | null; city: string | null;
        email: string | null; billing_exempt: boolean; trial_ends_at: string | Date }),
      used: await countBillableSeats(db, session.companyId),
      sub: await loadSub(db, session.companyId),
    };
  });
  if (company.billing_exempt) throw new SubscriptionError('Ihre Firma ist von der Abrechnung befreit.');
  if (paidThrough(company.sub) && company.sub!.status !== 'canceled') {
    throw new SubscriptionError('Es gibt bereits ein laufendes Abonnement. Paketgröße bitte über „Paket ändern“ anpassen.');
  }
  if (!Number.isInteger(seats) || seats < minSeats(interval, company.used) || seats > MAX_SEATS) {
    throw new SubscriptionError(`Bitte mindestens ${minSeats(interval, company.used)} Mitarbeiter wählen (aktuell ${company.used} beschäftigt).`);
  }
  if (!company.address || !company.postal_code || !company.city) {
    throw new SubscriptionError('Bitte zuerst die Rechnungsadresse (Straße, PLZ, Ort) ausfüllen.');
  }

  // Laufzeit beginnt nach der Testphase (bzw. nach dem bezahlten Ende eines gekündigten Abos) oder heute.
  const today = berlinToday();
  const trialEnd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(company.trial_ends_at));
  const candidates = [today, trialEnd > today ? trialEnd : today, company.sub?.current_period_end && company.sub.current_period_end > today ? company.sub.current_period_end : today];
  const periodStart = candidates.sort().at(-1)!;
  const periodEnd = addInterval(periodStart, interval);
  const price = periodPrice(interval, seats);

  const customerId = company.sub?.mollie_customer_id
    ?? (await createCustomer({ name: company.name, email: company.email ?? session.email, metadata: { companyId: session.companyId } })).id;

  const description = `Hausmeister Pro ${intervalLabel(interval)} · ${seats} Mitarbeiter · ${fmt(periodStart)}–${fmt(lastDay(periodEnd))}`;
  const payment = await createPayment({
    amountCents: price.grossCents,
    description,
    customerId,
    sequenceType: 'first',
    redirectUrl: redirect,
    webhookUrl: webhook,
    metadata: { companyId: session.companyId, kind: 'first', interval, seats, periodStart, periodEnd },
  });
  const checkoutUrl = payment._links?.checkout?.href;
  if (!checkoutUrl) throw new SubscriptionError('Mollie hat keine Bezahlseite geliefert.', 502);

  await withTenant(session.companyId, async db => {
    await db`
      INSERT INTO subscriptions (company_id, interval, seats, status, mollie_customer_id)
      VALUES (${session.companyId}, ${interval}, ${seats}, 'pending', ${customerId})
      ON CONFLICT (company_id) DO UPDATE SET
        mollie_customer_id = EXCLUDED.mollie_customer_id,
        interval = CASE WHEN subscriptions.status IN ('pending', 'canceled') THEN EXCLUDED.interval ELSE subscriptions.interval END,
        seats = CASE WHEN subscriptions.status IN ('pending', 'canceled') THEN EXCLUDED.seats ELSE subscriptions.seats END,
        updated_at = NOW()
    `;
    await db`
      INSERT INTO billing_payments (id, company_id, kind, status, interval, seats, period_start, period_end,
                                    net_cents, vat_cents, gross_cents, description)
      VALUES (${payment.id}, ${session.companyId}, 'first', ${payment.status}, ${interval}, ${seats},
              ${periodStart}, ${periodEnd}, ${price.netCents}, ${price.vatCents}, ${price.grossCents}, ${description})
    `;
  });
  return { checkoutUrl, paymentId: payment.id };
}

/* ---------------------------------------------------------------- Webhook */

const centsOf = (p: MolliePayment) => Math.round(Number(p.amount.value) * 100);

function splitGross(grossCents: number) {
  const rate = vatRate();
  const net = Math.round((grossCents * 100) / (100 + rate));
  return { netCents: net, vatCents: grossCents - net, grossCents, vatRate: rate };
}

/**
 * Verarbeitet eine Zahlung nach Meldung durch Mollie. Idempotent: mehrfache
 * Meldungen derselben Zahlung ändern nichts mehr, sobald sie verbucht ist.
 */
export async function processPayment(paymentId: string): Promise<'ignored' | 'updated' | 'paid'> {
  if (!/^tr_\w+$/.test(paymentId)) return 'ignored';
  const payment = await getPayment(paymentId);

  // Verlängerung durch das Mollie-Abo: lokal noch unbekannt → aus dem Abo ableiten.
  let [local] = await systemSql`SELECT * FROM billing_payments WHERE id = ${payment.id}`;
  if (!local && payment.subscriptionId) {
    const [sub] = await systemSql`
      SELECT company_id, interval, seats, pending_seats,
             to_char(current_period_end, 'YYYY-MM-DD') AS current_period_end
        FROM subscriptions WHERE mollie_subscription_id = ${payment.subscriptionId}
    `;
    if (!sub?.current_period_end) return 'ignored';
    const seats = sub.pending_seats ?? sub.seats;
    const start = sub.current_period_end as string;
    const end = addInterval(start, sub.interval);
    const money = splitGross(centsOf(payment));
    const description = `Hausmeister Pro ${intervalLabel(sub.interval)} · ${seats} Mitarbeiter · ${fmt(start)}–${fmt(lastDay(end))}`;
    await systemSql`
      INSERT INTO billing_payments (id, company_id, kind, status, interval, seats, period_start, period_end,
                                    net_cents, vat_cents, gross_cents, description)
      VALUES (${payment.id}, ${sub.company_id}, 'renewal', 'open', ${sub.interval}, ${seats}, ${start}, ${end},
              ${money.netCents}, ${money.vatCents}, ${money.grossCents}, ${description})
      ON CONFLICT (id) DO NOTHING
    `;
    [local] = await systemSql`SELECT * FROM billing_payments WHERE id = ${payment.id}`;
  }
  if (!local) return 'ignored';

  const companyId = local.company_id as string;
  return withTenant(companyId, async db => {
    // Zeile sperren: parallele Webhooks derselben Zahlung warten aufeinander.
    const [row] = await db`SELECT * FROM billing_payments WHERE id = ${payment.id} FOR UPDATE`;
    const wasPaid = row.status === 'paid';
    await db`
      UPDATE billing_payments SET status = ${payment.status}, paid_at = ${payment.paidAt ?? null}, updated_at = NOW()
       WHERE id = ${payment.id}
    `;
    if (payment.status !== 'paid') {
      // Abbuchung fehlgeschlagen → 7 Tage Kulanz, danach nur Lesen.
      if (['failed', 'expired', 'canceled'].includes(payment.status) && row.kind !== 'first' && !wasPaid) {
        await db`
          UPDATE subscriptions SET status = 'past_due', past_due_since = COALESCE(past_due_since, NOW()), updated_at = NOW()
           WHERE company_id = ${companyId}
        `;
      }
      return 'updated';
    }
    if (wasPaid) return 'updated';

    const periodStart = String(row.period_start instanceof Date ? row.period_start.toISOString() : row.period_start).slice(0, 10);
    const periodEnd = String(row.period_end instanceof Date ? row.period_end.toISOString() : row.period_end).slice(0, 10);
    const sub = await loadSub(db, companyId);

    if (row.kind === 'first') {
      // Abo bei Mollie für die Folgelaufzeiten (Mandat aus dieser Zahlung).
      const price = periodPrice(row.interval, row.seats);
      const created = sub?.mollie_customer_id ? await createSubscription(sub.mollie_customer_id, {
        amountCents: price.grossCents,
        interval: row.interval,
        startDate: periodEnd,
        description: `Hausmeister Pro ${companyId} ${Date.now()}`,
        webhookUrl: urls().webhook,
        metadata: { companyId },
      }) : null;
      await db`
        UPDATE subscriptions SET status = 'active', interval = ${row.interval}, seats = ${row.seats}, pending_seats = NULL,
               current_period_start = ${periodStart}, current_period_end = ${periodEnd},
               cancel_at_period_end = FALSE, past_due_since = NULL,
               mollie_subscription_id = ${created?.id ?? null}, updated_at = NOW()
         WHERE company_id = ${companyId}
      `;
    } else if (row.kind === 'renewal') {
      await db`
        UPDATE subscriptions SET status = 'active', seats = ${row.seats}, pending_seats = NULL,
               current_period_start = ${periodStart}, current_period_end = ${periodEnd},
               past_due_since = NULL, updated_at = NOW()
         WHERE company_id = ${companyId}
      `;
    } else if (row.kind === 'upgrade' && sub?.status === 'past_due') {
      await db`UPDATE subscriptions SET status = 'active', past_due_since = NULL, updated_at = NOW() WHERE company_id = ${companyId}`;
    }

    await issueInvoice(db, {
      companyId,
      paymentId: payment.id,
      lines: [{ description: row.description, period: { from: periodStart, to: lastDay(periodEnd) }, netCents: row.net_cents }],
      netCents: row.net_cents,
      vatRate: vatRate(),
      vatCents: row.vat_cents,
      grossCents: row.gross_cents,
    });
    return 'paid';
  });
}

/* --------------------------------------------------------- Paket ändern */

export async function changeSeats(session: { companyId: string }, input: { seats: unknown }) {
  const seats = Number(input.seats);
  return withTenant(session.companyId, async db => {
    const sub = await loadSub(db, session.companyId);
    if (!sub || !['active', 'past_due'].includes(sub.status) || !paidThrough(sub) || !sub.mollie_customer_id) {
      throw new SubscriptionError('Kein laufendes Abonnement.');
    }
    const used = await countBillableSeats(db, session.companyId);
    const min = minSeats(sub.interval, used);
    if (!Number.isInteger(seats) || seats < min || seats > MAX_SEATS) {
      throw new SubscriptionError(`Mindestens ${min} Mitarbeiter (aktuell ${used} beschäftigt; im Grundpreis enthalten: ${minSeats(sub.interval, 0)}).`);
    }
    const newPrice = periodPrice(sub.interval, seats);

    if (seats > sub.seats) {
      // Sofort mehr Plätze; Aufpreis anteilig für die Resttage über das Mandat.
      const charge = upgradeCharge(sub.interval, sub.seats, seats, berlinToday(), sub.current_period_start!, sub.current_period_end!);
      let paymentId: string | null = null;
      if (charge.grossCents > 0) {
        // Laut Mollie: Abbuchung ohne Bezahlseite nur mit gültigem Mandat.
        const mandate = await getValidMandate(sub.mollie_customer_id);
        if (!mandate) {
          throw new SubscriptionError('Kein gültiges Zahlungsmandat bei Mollie. Bitte das Abo kündigen und mit einer gültigen Zahlungsart neu abschließen.', 409);
        }
        const description = `Hausmeister Pro Paketerweiterung ${sub.seats} → ${seats} Mitarbeiter, anteilig ${fmt(berlinToday())}–${fmt(lastDay(sub.current_period_end!))}`;
        const payment = await createPayment({
          amountCents: charge.grossCents,
          description,
          customerId: sub.mollie_customer_id,
          sequenceType: 'recurring',
          mandateId: mandate.id,
          webhookUrl: urls().webhook,
          metadata: { companyId: session.companyId, kind: 'upgrade', from: sub.seats, to: seats },
        });
        paymentId = payment.id;
        await db`
          INSERT INTO billing_payments (id, company_id, kind, status, interval, seats, period_start, period_end,
                                        net_cents, vat_cents, gross_cents, description)
          VALUES (${payment.id}, ${session.companyId}, 'upgrade', ${payment.status}, ${sub.interval}, ${seats},
                  ${berlinToday()}, ${sub.current_period_end}, ${charge.netCents}, ${charge.vatCents}, ${charge.grossCents}, ${description})
        `;
      }
      if (sub.mollie_subscription_id) await updateSubscriptionAmount(sub.mollie_customer_id, sub.mollie_subscription_id, newPrice.grossCents);
      await db`UPDATE subscriptions SET seats = ${seats}, pending_seats = NULL, updated_at = NOW() WHERE company_id = ${session.companyId}`;
      return { seats, effective: 'now' as const, chargedCents: charge.grossCents, paymentId, nextAmountCents: newPrice.grossCents };
    }

    // Kleiner (oder Rücknahme einer geplanten Verkleinerung): ab der nächsten Laufzeit.
    if (sub.mollie_subscription_id) await updateSubscriptionAmount(sub.mollie_customer_id, sub.mollie_subscription_id, newPrice.grossCents);
    await db`
      UPDATE subscriptions SET pending_seats = ${seats === sub.seats ? null : seats}, updated_at = NOW()
       WHERE company_id = ${session.companyId}
    `;
    return { seats, effective: sub.current_period_end!, chargedCents: 0, paymentId: null, nextAmountCents: newPrice.grossCents };
  });
}

/* ------------------------------------------------------------ Kündigung */

export async function cancel(session: { companyId: string }) {
  return withTenant(session.companyId, async db => {
    const sub = await loadSub(db, session.companyId);
    if (!sub || sub.status === 'canceled' || !sub.mollie_customer_id) throw new SubscriptionError('Kein laufendes Abonnement.');
    if (sub.mollie_subscription_id) await cancelSubscription(sub.mollie_customer_id, sub.mollie_subscription_id);
    await db`
      UPDATE subscriptions SET status = 'canceled', cancel_at_period_end = TRUE, mollie_subscription_id = NULL,
             pending_seats = NULL, updated_at = NOW()
       WHERE company_id = ${session.companyId}
    `;
    return { activeUntil: sub.current_period_end };
  });
}

/** Kündigung zurücknehmen, solange die bezahlte Laufzeit läuft (neues Mollie-Abo ab Laufzeitende). */
export async function resume(session: { companyId: string }) {
  return withTenant(session.companyId, async db => {
    const sub = await loadSub(db, session.companyId);
    if (!sub || sub.status !== 'canceled' || !paidThrough(sub) || !sub.mollie_customer_id) {
      throw new SubscriptionError('Nur ein gekündigtes Abonnement mit laufender Laufzeit kann fortgesetzt werden.');
    }
    const created = await createSubscription(sub.mollie_customer_id, {
      amountCents: periodPrice(sub.interval, sub.seats).grossCents,
      interval: sub.interval,
      startDate: sub.current_period_end!,
      description: `Hausmeister Pro ${session.companyId} ${Date.now()}`,
      webhookUrl: urls().webhook,
      metadata: { companyId: session.companyId },
    });
    await db`
      UPDATE subscriptions SET status = 'active', cancel_at_period_end = FALSE, mollie_subscription_id = ${created.id}, updated_at = NOW()
       WHERE company_id = ${session.companyId}
    `;
    return { nextPayment: sub.current_period_end, amount: euro(periodPrice(sub.interval, sub.seats).grossCents) };
  });
}
