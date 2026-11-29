/**
 * Mollie-API v2 (nur die Aufrufe, die das Abo braucht).
 * Schlüssel: MOLLIE_API_KEY (test_… zum Ausprobieren, live_… im Betrieb).
 *
 * Ablauf (Mollie „Recurring“):
 *   1. Kunde anlegen (customers)
 *   2. Erste Zahlung mit sequenceType "first" → Mollie-Checkout; dabei
 *      entsteht ein Mandat (SEPA-Lastschrift, Karte, PayPal …)
 *   3. Abo (subscriptions) startet zum Ende der ersten Laufzeit und bucht
 *      automatisch; jede Abbuchung meldet sich über den Webhook
 *   4. Anteilige Paketerweiterung = einmalige Zahlung sequenceType "recurring"
 *      über dasselbe Mandat (ohne Checkout)
 * Webhooks enthalten nur die ID – der Status wird immer per API abgefragt.
 */
import { mollieAmount } from '@/lib/billing/pricing';

const BASE = () => process.env.MOLLIE_API_URL || 'https://api.mollie.com/v2';

export class MollieError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export const mollieConfigured = () => /^(test|live)_\w{10,}$/.test(process.env.MOLLIE_API_KEY ?? '');

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!mollieConfigured()) throw new MollieError('Zahlungsanbieter ist nicht eingerichtet (MOLLIE_API_KEY).', 503);
  const res = await fetch(`${BASE()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.MOLLIE_API_KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/hal+json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: globalThis.AbortSignal.timeout(20_000),
  });
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = (json as { detail?: string; title?: string }).detail ?? (json as { title?: string }).title ?? `HTTP ${res.status}`;
    throw new MollieError(`Mollie: ${detail}`, res.status);
  }
  return json as T;
}

export interface MolliePayment {
  id: string;
  status: 'open' | 'pending' | 'authorized' | 'paid' | 'canceled' | 'expired' | 'failed';
  amount: { currency: string; value: string };
  sequenceType?: 'oneoff' | 'first' | 'recurring';
  customerId?: string;
  mandateId?: string;
  subscriptionId?: string;
  metadata?: Record<string, unknown> | null;
  paidAt?: string;
  _links?: { checkout?: { href: string } };
}

export interface MollieSubscription {
  id: string;
  status: 'pending' | 'active' | 'canceled' | 'suspended' | 'completed';
  amount: { currency: string; value: string };
  interval: string;
  nextPaymentDate?: string;
}

export const createCustomer = (input: { name: string; email: string; metadata?: Record<string, unknown> }) =>
  call<{ id: string }>('POST', '/customers', input);

/** Gültiges Mandat des Kunden (für Abbuchungen ohne Bezahlseite), sonst null. */
export async function getValidMandate(customerId: string): Promise<{ id: string; method: string } | null> {
  const res = await call<{ _embedded?: { mandates?: Array<{ id: string; status: string; method: string }> } }>(
    'GET', `/customers/${encodeURIComponent(customerId)}/mandates`,
  );
  const mandate = res._embedded?.mandates?.find(m => m.status === 'valid');
  return mandate ? { id: mandate.id, method: mandate.method } : null;
}

export const createPayment = (input: {
  amountCents: number;
  description: string;
  customerId: string;
  sequenceType: 'first' | 'recurring';
  mandateId?: string;
  redirectUrl?: string;
  webhookUrl: string;
  metadata: Record<string, unknown>;
}) => call<MolliePayment>('POST', '/payments', {
  amount: mollieAmount(input.amountCents),
  description: input.description,
  customerId: input.customerId,
  sequenceType: input.sequenceType,
  ...(input.mandateId ? { mandateId: input.mandateId } : {}),
  ...(input.redirectUrl ? { redirectUrl: input.redirectUrl } : {}),
  webhookUrl: input.webhookUrl,
  metadata: input.metadata,
  locale: 'de_DE',
});

export const getPayment = (id: string) => call<MolliePayment>('GET', `/payments/${encodeURIComponent(id)}`);

export const createSubscription = (customerId: string, input: {
  amountCents: number;
  interval: 'month' | 'year';
  startDate: string;
  description: string;
  webhookUrl: string;
  metadata: Record<string, unknown>;
}) => call<MollieSubscription>('POST', `/customers/${encodeURIComponent(customerId)}/subscriptions`, {
  amount: mollieAmount(input.amountCents),
  interval: input.interval === 'year' ? '12 months' : '1 month',
  startDate: input.startDate,
  description: input.description,
  webhookUrl: input.webhookUrl,
  metadata: input.metadata,
});

/** Betrag für künftige Abbuchungen ändern (Paket vergrößert/verkleinert). */
export const updateSubscriptionAmount = (customerId: string, subscriptionId: string, amountCents: number) =>
  call<MollieSubscription>('PATCH', `/customers/${encodeURIComponent(customerId)}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    amount: mollieAmount(amountCents),
  });

export const cancelSubscription = (customerId: string, subscriptionId: string) =>
  call<MollieSubscription>('DELETE', `/customers/${encodeURIComponent(customerId)}/subscriptions/${encodeURIComponent(subscriptionId)}`);
