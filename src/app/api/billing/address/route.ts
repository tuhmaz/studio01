/**
 * PATCH /api/billing/address — Rechnungsadresse (erscheint auf künftigen
 * Rechnungen; bereits ausgestellte bleiben unverändert). Auch im Nur-Lesen-Modus.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenant } from '@/lib/db';
import { billingSession } from '@/lib/billing/route-helpers';

const text = (v: unknown, max: number) => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s.slice(0, max) : null;
};

export async function PATCH(req: NextRequest) {
  const session = await billingSession(req, 'manage');
  if (session instanceof NextResponse) return session;
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: 'Ungültige Anfrage' }, { status: 400 });
  const name = text(body.name, 200);
  const postalCode = text(body.postalCode, 10);
  const billingEmail = text(body.billingEmail, 254);
  const vatId = text(body.vatId, 20)?.replace(/\s/g, '').toUpperCase() ?? null;
  if (!name) return NextResponse.json({ error: 'Firmenname fehlt' }, { status: 400 });
  if (postalCode && !/^\d{4,5}$/.test(postalCode)) return NextResponse.json({ error: 'PLZ ungültig' }, { status: 400 });
  if (billingEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billingEmail)) return NextResponse.json({ error: 'E-Mail ungültig' }, { status: 400 });
  if (vatId && !/^[A-Z]{2}[A-Z0-9]{2,13}$/.test(vatId)) return NextResponse.json({ error: 'USt-IdNr. ungültig (z. B. DE123456789)' }, { status: 400 });

  await withTenant(session.companyId, db => db`
    UPDATE companies SET name = ${name}, address = ${text(body.street, 200)}, postal_code = ${postalCode},
           city = ${text(body.city, 100)}, vat_id = ${vatId}, billing_email = ${billingEmail}
     WHERE id = ${session.companyId}
  `);
  return NextResponse.json({ data: { ok: true } });
}
