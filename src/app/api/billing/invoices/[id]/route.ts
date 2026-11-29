/** GET /api/billing/invoices/:id — Rechnungsdaten (PDF entsteht im Browser). Admins und Buchhaltung. */
import { NextRequest, NextResponse } from 'next/server';
import { withTenant } from '@/lib/db';
import { billingSession } from '@/lib/billing/route-helpers';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await billingSession(req, 'view');
  if (session instanceof NextResponse) return session;
  const { id } = await params;
  const [invoice] = await withTenant(session.companyId, db => db`
    SELECT i.id, i.number, i.issued_at, i.seller, i.buyer, i.lines, i.net_cents, i.vat_rate, i.vat_cents, i.gross_cents,
           p.status AS payment_status, p.paid_at
      FROM invoices i LEFT JOIN billing_payments p ON p.id = i.payment_id
     WHERE i.id = ${id} AND i.company_id = ${session.companyId}
  `);
  if (!invoice) return NextResponse.json({ error: 'Rechnung nicht gefunden' }, { status: 404 });
  return NextResponse.json({ data: invoice });
}
