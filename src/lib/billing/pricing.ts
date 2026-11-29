/**
 * Preise des Abos (netto, zzgl. 19 % USt). Beträge immer in Cent.
 *
 *   Monatlich: 45 € inkl. 4 Mitarbeiter, jeder weitere 6 € / Monat
 *   Jährlich:  810 € inkl. 10 Mitarbeiter, jeder weitere 60 € / Jahr
 *              (= 10 Monate zum Monatspreis: zwei Monate geschenkt)
 *
 * Über Umgebungsvariablen änderbar (gilt für neue Abschlüsse und Verlängerungen):
 *   BILLING_MONTH_BASE_CENTS, BILLING_MONTH_INCLUDED, BILLING_MONTH_EXTRA_CENTS,
 *   BILLING_YEAR_BASE_CENTS,  BILLING_YEAR_INCLUDED,  BILLING_YEAR_EXTRA_CENTS,
 *   BILLING_VAT_RATE (Prozent), BILLING_TRIAL_DAYS
 * Gemeinsam für Browser (Preisvorschau) und Server (verbindlich).
 */
export type BillingInterval = 'month' | 'year';

export interface Plan {
  interval: BillingInterval;
  baseCents: number;
  includedSeats: number;
  extraSeatCents: number;
}

const env = (key: string, fallback: number) => {
  const raw = typeof process !== 'undefined' ? process.env[key] : undefined;
  const n = Number(raw);
  return raw && Number.isFinite(n) && n >= 0 ? n : fallback;
};

export function plans(): Record<BillingInterval, Plan> {
  return {
    month: {
      interval: 'month',
      baseCents: env('BILLING_MONTH_BASE_CENTS', 4500),
      includedSeats: env('BILLING_MONTH_INCLUDED', 4),
      extraSeatCents: env('BILLING_MONTH_EXTRA_CENTS', 600),
    },
    year: {
      interval: 'year',
      baseCents: env('BILLING_YEAR_BASE_CENTS', 81000),
      includedSeats: env('BILLING_YEAR_INCLUDED', 10),
      extraSeatCents: env('BILLING_YEAR_EXTRA_CENTS', 6000),
    },
  };
}

export const vatRate = () => env('BILLING_VAT_RATE', 19);
export const trialDays = () => env('BILLING_TRIAL_DAYS', 14);
export const MAX_SEATS = 1000;

export interface Price {
  netCents: number;
  vatCents: number;
  grossCents: number;
  vatRate: number;
  extraSeats: number;
}

export function withVat(netCents: number): Price {
  const rate = vatRate();
  const vatCents = Math.round((netCents * rate) / 100);
  return { netCents, vatCents, grossCents: netCents + vatCents, vatRate: rate, extraSeats: 0 };
}

/** Preis einer ganzen Laufzeit für ein Paket mit `seats` Mitarbeitern. */
export function periodPrice(interval: BillingInterval, seats: number): Price {
  const plan = plans()[interval];
  const extraSeats = Math.max(0, seats - plan.includedSeats);
  const net = plan.baseCents + extraSeats * plan.extraSeatCents;
  return { ...withVat(net), extraSeats };
}

/** Kleinstes sinnvolles Paket: die enthaltenen Plätze, mindestens aber die aktuelle Belegung. */
export function minSeats(interval: BillingInterval, used: number): number {
  return Math.max(plans()[interval].includedSeats, used, 1);
}

/* ------------------------------------------------------------ Laufzeiten */

export function addInterval(date: string, interval: BillingInterval): string {
  const d = new Date(`${date}T12:00:00Z`);
  const day = d.getUTCDate();
  if (interval === 'year') d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  // 31. Jan + 1 Monat → 28./29. Feb statt 3. März
  if (d.getUTCDate() !== day) d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

/**
 * Aufpreis für ein größeres Paket mitten in der Laufzeit: Differenz der
 * Laufzeitpreise, anteilig für die restlichen Tage (ab heute bis Laufzeitende).
 */
export function upgradeCharge(
  interval: BillingInterval, fromSeats: number, toSeats: number, today: string, periodStart: string, periodEnd: string,
): Price & { days: number; totalDays: number } {
  const totalDays = Math.max(1, daysBetween(periodStart, periodEnd));
  const days = Math.min(totalDays, Math.max(0, daysBetween(today, periodEnd)));
  const diff = periodPrice(interval, toSeats).netCents - periodPrice(interval, fromSeats).netCents;
  const net = Math.max(0, Math.round((diff * days) / totalDays));
  return { ...withVat(net), days, totalDays };
}

export const euro = (cents: number) =>
  (cents / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

/** Mollie erwartet Beträge als String mit zwei Nachkommastellen. */
export const mollieAmount = (cents: number) => ({ currency: 'EUR', value: (cents / 100).toFixed(2) });
