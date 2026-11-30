/**
 * Daten für die Produktseite (Marketing-Domain): Links in die App, Preise
 * aus der Abrechnung (eine Quelle für Seite und Abo) und Anbieterangaben
 * fürs Impressum aus SELLER_*.
 */
import { plans, trialDays, vatRate, type BillingInterval } from '@/lib/billing/pricing';

export function marketingHost(): string | null {
  return process.env.MARKETING_HOST?.trim().toLowerCase() || null;
}

/** Kanonische Adresse der Produktseite. */
export function marketingUrl(path = '/'): string {
  const host = marketingHost();
  return host ? `https://${host}${path}` : path;
}

/** Absolute Adresse in die App (Anmeldung, Demo, Registrierung). */
export function appLink(path: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/$/, '');
  return `${base}${path}`;
}

export interface PlanView {
  interval: BillingInterval;
  baseEuro: number;
  includedSeats: number;
  extraSeatEuro: number;
}

export function pricing() {
  const p = plans();
  const view = (i: BillingInterval): PlanView => ({
    interval: i,
    baseEuro: p[i].baseCents / 100,
    includedSeats: p[i].includedSeats,
    extraSeatEuro: p[i].extraSeatCents / 100,
  });
  return { month: view('month'), year: view('year'), vatRate: vatRate(), trialDays: trialDays() };
}

export interface Seller {
  name: string;
  street: string;
  postalCode: string;
  city: string;
  managingDirector: string;
  register: string;
  vatId: string;
  email: string;
  phone: string;
}

export function seller(): Seller {
  const e = (k: string) => process.env[k]?.trim() ?? '';
  return {
    name: e('SELLER_NAME'),
    street: e('SELLER_STREET'),
    postalCode: e('SELLER_POSTAL_CODE'),
    city: e('SELLER_CITY'),
    managingDirector: e('SELLER_MANAGING_DIRECTOR'),
    register: e('SELLER_REGISTER'),
    vatId: e('SELLER_VAT_ID'),
    email: e('SELLER_EMAIL'),
    phone: e('SELLER_PHONE'),
  };
}

export const euroFmt = (n: number, digits = 0) =>
  new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', minimumFractionDigits: digits, maximumFractionDigits: 2 }).format(n);
