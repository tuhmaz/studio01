/** POST /api/billing/checkout { interval: 'month'|'year', seats } → { checkoutUrl } (Mollie-Bezahlseite). */
import { NextRequest, NextResponse } from 'next/server';
import { getEntitlement } from '@/lib/billing/entitlement';
import { startCheckout } from '@/lib/billing/service';
import { billingFail, billingSession } from '@/lib/billing/route-helpers';

export async function POST(req: NextRequest) {
  const session = await billingSession(req, 'manage');
  if (session instanceof NextResponse) return session;
  const body = await req.json().catch(() => ({}));
  try {
    // Erst nach Bestätigung der E-Mail-Adresse buchbar (Missbrauchsschutz).
    const e = await getEntitlement(session.companyId);
    if (e.state === 'unverified') {
      return NextResponse.json({ error: 'Bitte bestätigen Sie zuerst Ihre E-Mail-Adresse.', code: 'UNVERIFIED' }, { status: 409 });
    }
    return NextResponse.json({ data: await startCheckout(session, body ?? {}) });
  } catch (error) {
    return billingFail(error, 'checkout');
  }
}
