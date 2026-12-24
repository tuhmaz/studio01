/**
 * GET /api/billing — Abo-Übersicht: Zustand (Testphase/aktiv/nur Lesen),
 * Paket, Preise, Rechnungsadresse, Rechnungen, offene Zahlungen.
 * Admins und Buchhaltung.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenant } from '@/lib/db';
import { getEntitlement } from '@/lib/billing/entitlement';
import { plans, trialDays, vatRate } from '@/lib/billing/pricing';
import { mollieConfigured } from '@/lib/billing/mollie';
import { billingTestMode, sellerMissing } from '@/lib/billing/invoices';
import { appUrl } from '@/lib/mail';
import { billingSession } from '@/lib/billing/route-helpers';

export async function GET(req: NextRequest) {
  const session = await billingSession(req, 'view');
  if (session instanceof NextResponse) return session;

  const data = await withTenant(session.companyId, async db => {
    const entitlement = await getEntitlement(session.companyId, db);
    const [company] = await db`
      SELECT name, address, postal_code, city, vat_id, tax_number, COALESCE(billing_email, email) AS billing_email
        FROM companies WHERE id = ${session.companyId}
    `;
    const [sub] = await db`
      SELECT interval, seats, pending_seats, status, cancel_at_period_end,
             to_char(current_period_start, 'YYYY-MM-DD') AS period_start,
             to_char(current_period_end, 'YYYY-MM-DD') AS period_end
        FROM subscriptions WHERE company_id = ${session.companyId}
    `;
    const invoices = await db`
      SELECT id, number, issued_at, net_cents, vat_cents, gross_cents, lines
        FROM invoices WHERE company_id = ${session.companyId} ORDER BY issued_at DESC LIMIT 100
    `;
    const openPayments = await db`
      SELECT id, kind, status, gross_cents, description, created_at FROM billing_payments
       WHERE company_id = ${session.companyId} AND status IN ('open', 'pending', 'failed', 'expired')
         AND created_at > NOW() - interval '30 days'
       ORDER BY created_at DESC LIMIT 5
    `;
    return { entitlement, company, subscription: sub ?? null, invoices, openPayments };
  });

  return NextResponse.json({
    data: {
      ...data,
      plans: plans(),
      vatRate: vatRate(),
      trialDays: trialDays(),
      canManage: session.role === 'ADMIN' || session.role === 'SUPER_ADMIN',
      setup: { mollie: mollieConfigured(), testMode: billingTestMode(), appUrl: appUrl(), sellerMissing: sellerMissing() },
    },
  });
}
