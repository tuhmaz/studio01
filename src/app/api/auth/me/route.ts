import { NextResponse } from 'next/server';
import { tenantSql, withTenant } from '@/lib/db';
import { getSession } from '@/lib/auth-server';
import { mailEnabled } from '@/lib/mail';
import { getEntitlement } from '@/lib/billing/entitlement';
import { isPlatformAdmin } from '@/lib/platform';
import { retentionStatus } from '@/lib/data-lifecycle';

export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401 });
  }
  const [row] = await tenantSql(session.companyId)`
    SELECT u.email_verified_at, c.is_demo, c.demo_expires_at
      FROM users u JOIN companies c ON c.id = u.company_id WHERE u.id = ${session.userId}
  `;
  const e = await getEntitlement(session.companyId);
  const retention = e.state === 'expired'
    ? await withTenant(session.companyId, tx => retentionStatus(session.companyId, tx))
    : null;
  return NextResponse.json({
    ...session,
    emailVerified: !!row?.email_verified_at,
    // Demo-Firmen senden keine E-Mails (keine Einladungen, kein „Passwort vergessen“).
    mailEnabled: mailEnabled() && !row?.is_demo,
    demo: row?.is_demo ? { expiresAt: row.demo_expires_at } : null,
    platformAdmin: isPlatformAdmin(session),
    billing: { state: e.state, readOnly: e.readOnly, trialEndsAt: e.trialEndsAt, seatsUsed: e.seatsUsed, seatLimit: e.seatLimit,
      deleteAfter: retention && !retention.hold ? retention.deleteAfter : null },
  });
}
