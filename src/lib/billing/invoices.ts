/**
 * Rechnungen (§ 14 UStG, GoBD): fortlaufende Nummer je Jahr ohne Lücken
 * (RE-2026-00001), Verkäufer und Käufer als Momentaufnahme, unveränderlich
 * (Trigger in Migration 0014). Je Zahlung höchstens eine Rechnung.
 *
 * Verkäufer (Umgebungsvariablen):
 *   SELLER_NAME, SELLER_STREET, SELLER_POSTAL_CODE, SELLER_CITY,
 *   SELLER_VAT_ID (USt-IdNr.) und/oder SELLER_TAX_NUMBER (Steuernummer),
 *   SELLER_REGISTER (z. B. „Amtsgericht Stendal, HRB 12345“),
 *   SELLER_MANAGING_DIRECTOR, SELLER_EMAIL, SELLER_IBAN, SELLER_BANK
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '@/lib/db';

export interface Seller {
  name: string;
  street: string;
  postalCode: string;
  city: string;
  vatId: string | null;
  taxNumber: string | null;
  register: string | null;
  managingDirector: string | null;
  email: string | null;
  iban: string | null;
  bank: string | null;
}

export function seller(): Seller {
  const e = (k: string) => (process.env[k] ?? '').trim() || null;
  return {
    name: e('SELLER_NAME') ?? 'Tuhmaz Hausmeisterservice GmbH',
    street: e('SELLER_STREET') ?? '',
    postalCode: e('SELLER_POSTAL_CODE') ?? '',
    city: e('SELLER_CITY') ?? '',
    vatId: e('SELLER_VAT_ID'),
    taxNumber: e('SELLER_TAX_NUMBER'),
    register: e('SELLER_REGISTER'),
    managingDirector: e('SELLER_MANAGING_DIRECTOR'),
    email: e('SELLER_EMAIL'),
    iban: e('SELLER_IBAN'),
    bank: e('SELLER_BANK'),
  };
}

/** Pflichtangaben, die für eine gültige Rechnung fehlen (leer = vollständig). */
export function sellerMissing(s = seller()): string[] {
  return [
    !s.street && 'SELLER_STREET',
    !s.postalCode && 'SELLER_POSTAL_CODE',
    !s.city && 'SELLER_CITY',
    !s.vatId && !s.taxNumber && 'SELLER_VAT_ID oder SELLER_TAX_NUMBER',
  ].filter(Boolean) as string[];
}

export interface InvoiceLine {
  description: string;
  period: { from: string; to: string };
  netCents: number;
}

export interface InvoiceInput {
  companyId: string;
  paymentId: string;
  lines: InvoiceLine[];
  netCents: number;
  vatRate: number;
  vatCents: number;
  grossCents: number;
}

/** Zahlungen mit einem test_-Schlüssel sind keine echten Umsätze. */
export const billingTestMode = () => (process.env.MOLLIE_API_KEY ?? '').startsWith('test_');

/**
 * Lückenlose Nummer je Jahr (GoBD). Testzahlungen bekommen einen eigenen Kreis
 * (TEST-2026-00001, Zähler unter -Jahr), damit sie den echten Kreis nicht belegen.
 */
async function nextNumber(db: Db, year: number, test: boolean): Promise<string> {
  const key = test ? -year : year;
  const [row] = await db`
    INSERT INTO invoice_sequences (year, last) VALUES (${key}, 1)
    ON CONFLICT (year) DO UPDATE SET last = invoice_sequences.last + 1
    RETURNING last
  `;
  return `${test ? 'TEST' : 'RE'}-${year}-${String(row.last).padStart(5, '0')}`;
}

export const isTestInvoice = (number: string) => number.startsWith('TEST-');

/** Rechnung zu einer bezahlten Zahlung (idempotent: zweiter Aufruf liefert die vorhandene). */
export async function issueInvoice(db: Db, input: InvoiceInput): Promise<{ id: string; number: string }> {
  const [existing] = await db`SELECT id, number FROM invoices WHERE payment_id = ${input.paymentId}`;
  if (existing) return existing as { id: string; number: string };

  const [company] = await db`
    SELECT name, address, postal_code, city, vat_id, tax_number, COALESCE(billing_email, email) AS email
      FROM companies WHERE id = ${input.companyId}
  `;
  const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric' }).format(new Date()));
  const number = await nextNumber(db, year, billingTestMode());
  const id = `inv-${randomUUID()}`;
  await db`
    INSERT INTO invoices (id, company_id, number, payment_id, seller, buyer, lines,
                          net_cents, vat_rate, vat_cents, gross_cents)
    VALUES (${id}, ${input.companyId}, ${number}, ${input.paymentId},
            ${db.json(seller() as never)},
            ${db.json({
              name: company?.name ?? '', street: company?.address ?? '', postalCode: company?.postal_code ?? '',
              city: company?.city ?? '', vatId: company?.vat_id ?? null, taxNumber: company?.tax_number ?? null,
              email: company?.email ?? null,
            } as never)},
            ${db.json(input.lines as never)},
            ${input.netCents}, ${input.vatRate}, ${input.vatCents}, ${input.grossCents})
  `;
  return { id, number };
}
