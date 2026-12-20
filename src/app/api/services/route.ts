/**
 * Leistungskatalog der eigenen Firma.
 *
 * GET  /api/services            → { version, items }  (alle Mitarbeitenden, Web und App)
 * GET  /api/services?usage=1    → zusätzlich { usage } (settings.manage)
 * PUT  /api/services { version, items } → speichert den ganzen Katalog (settings.manage)
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenant } from '@/lib/db';
import { billingBlock } from '@/lib/billing/entitlement';
import { hasPermission } from '@/lib/permissions';
import { getRequestIp, getRequestSession, getUserAgent } from '@/lib/request-context';
import { writeAuditLog } from '@/lib/audit';
import { CatalogError, loadCatalog, loadUsage, saveCatalog } from '@/lib/service-catalog';

const err = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function GET(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return err('Nicht authentifiziert', 401);
  const withUsage = req.nextUrl.searchParams.get('usage') === '1' && hasPermission(session, 'settings.manage');
  const data = await withTenant(session.companyId, async db => ({
    ...(await loadCatalog(db, session.companyId)),
    ...(withUsage ? { usage: await loadUsage(db, session.companyId) } : {}),
  }));
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return err('Nicht authentifiziert', 401);
  if (!hasPermission(session, 'settings.manage')) return err('Keine Berechtigung', 403);
  const billing = await billingBlock(session.companyId);
  if (billing) return billing;

  const body = await req.json().catch(() => null);
  try {
    const { before, after } = await withTenant(session.companyId, async db => ({
      before: await loadCatalog(db, session.companyId),
      after: await saveCatalog(db, session.companyId, body?.version, body?.items),
    }));
    const names = (items: typeof after.items) => Object.fromEntries(items.map(i => [i.code, i.hidden ? `${i.label} (ausgeblendet)` : i.label]));
    await writeAuditLog({
      session,
      action: 'company.service_catalog_updated',
      entityType: 'companies',
      entityId: session.companyId,
      oldValue: names(before.items),
      newValue: names(after.items),
      ipAddress: getRequestIp(req),
      userAgent: getUserAgent(req),
    });
    return NextResponse.json(after);
  } catch (error) {
    if (error instanceof CatalogError) return err(error.message, error.status);
    console.error('[services]', error);
    return err('Serverfehler', 500);
  }
}
