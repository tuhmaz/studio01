/** POST /api/billing/cancel — kündigen zum Ende der bezahlten Laufzeit. */
import { NextRequest, NextResponse } from 'next/server';
import { cancel } from '@/lib/billing/service';
import { writeAuditLog } from '@/lib/audit';
import { billingFail, billingSession } from '@/lib/billing/route-helpers';

export async function POST(req: NextRequest) {
  const session = await billingSession(req, 'manage');
  if (session instanceof NextResponse) return session;
  try {
    const result = await cancel(session);
    await writeAuditLog({ session, action: 'subscription.canceled', entityType: 'subscriptions', entityId: session.companyId });
    return NextResponse.json({ data: result });
  } catch (error) {
    return billingFail(error, 'cancel');
  }
}
