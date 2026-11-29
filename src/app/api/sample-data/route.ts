/**
 * Beispieldaten der eigenen Firma (nur Administratoren).
 *
 *  GET    → { present }
 *  POST   → Beispieldaten laden (nur wenn keine vorhanden und Schreiben erlaubt)
 *  DELETE → Beispieldaten entfernen; eigene Daten bleiben unberührt
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenant } from '@/lib/db';
import { getRequestSession, getRequestIp, getUserAgent } from '@/lib/request-context';
import { isAdminLike } from '@/lib/permissions';
import { writeAuditLog } from '@/lib/audit';
import { billingBlock } from '@/lib/billing/entitlement';
import { deleteSampleData, hasSampleData, seedSampleData } from '@/lib/sample-data';

async function adminSession(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401 });
  if (!isAdminLike(session)) return NextResponse.json({ error: 'Keine Berechtigung' }, { status: 403 });
  return session;
}

export async function GET(req: NextRequest) {
  const session = await adminSession(req);
  if (session instanceof NextResponse) return session;
  const present = await withTenant(session.companyId, db => hasSampleData(db, session.companyId));
  return NextResponse.json({ data: { present } });
}

export async function POST(req: NextRequest) {
  const session = await adminSession(req);
  if (session instanceof NextResponse) return session;
  const blocked = await billingBlock(session.companyId);
  if (blocked) return blocked;
  try {
    const result = await withTenant(session.companyId, async db => {
      if (await hasSampleData(db, session.companyId)) return null;
      return seedSampleData(db, { companyId: session.companyId, actorId: session.userId });
    });
    if (!result) return NextResponse.json({ error: 'Beispieldaten sind bereits vorhanden.' }, { status: 409 });
    await writeAuditLog({
      session, action: 'sample_data.loaded', entityType: 'companies', entityId: session.companyId,
      newValue: result, ipAddress: getRequestIp(req), userAgent: getUserAgent(req),
    });
    return NextResponse.json({ data: result }, { status: 201 });
  } catch (error) {
    console.error('[sample-data] load', error);
    return NextResponse.json({ error: 'Beispieldaten konnten nicht geladen werden.' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const session = await adminSession(req);
  if (session instanceof NextResponse) return session;
  try {
    const { removed, remaining } = await withTenant(session.companyId, async db => ({
      removed: await deleteSampleData(db, session.companyId),
      remaining: await hasSampleData(db, session.companyId),
    }));
    await writeAuditLog({
      session, action: 'sample_data.deleted', entityType: 'companies', entityId: session.companyId,
      newValue: { removed, remaining }, ipAddress: getRequestIp(req), userAgent: getUserAgent(req),
    });
    return NextResponse.json({ data: { removed, remaining } });
  } catch (error) {
    console.error('[sample-data] delete', error);
    return NextResponse.json({ error: 'Beispieldaten konnten nicht gelöscht werden.' }, { status: 500 });
  }
}
