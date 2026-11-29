/** Gemeinsame Prüfungen der /api/billing-Routen. */
import { NextRequest, NextResponse } from 'next/server';
import { getRequestSession } from '@/lib/request-context';
import { isAdminLike, hasRole } from '@/lib/permissions';
import type { SessionPayload } from '@/lib/auth-server';
import { SubscriptionError } from '@/lib/billing/service';
import { MollieError } from '@/lib/billing/mollie';

/** Verwalten nur Admins; Buchhaltung darf Abo und Rechnungen sehen. */
export async function billingSession(req: NextRequest, mode: 'manage' | 'view'): Promise<SessionPayload | NextResponse> {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401 });
  const allowed = isAdminLike(session) || (mode === 'view' && hasRole(session, ['ACCOUNTANT']));
  if (!allowed) return NextResponse.json({ error: 'Keine Berechtigung' }, { status: 403 });
  return session;
}

export function billingFail(error: unknown, tag: string) {
  if (error instanceof SubscriptionError || error instanceof MollieError) {
    return NextResponse.json({ error: error.message }, { status: error.status >= 400 ? (error instanceof MollieError ? 502 : error.status) : 400 });
  }
  console.error(`[billing/${tag}]`, error);
  return NextResponse.json({ error: 'Serverfehler' }, { status: 500 });
}
