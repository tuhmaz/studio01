/**
 * GET /api/company-export — alle Daten der eigenen Firma als ZIP.
 *
 * Nur für Administratoren (settings.manage). Funktioniert auch, wenn das
 * Abonnement abgelaufen ist: Die Rückgabe der Daten darf nie am Zahlstatus
 * hängen. Höchstens 3 Exporte pro Stunde und Firma.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getRequestSession, getRequestIp, getUserAgent } from '@/lib/request-context';
import { hasPermission } from '@/lib/permissions';
import { writeAuditLog } from '@/lib/audit';
import { takeRateLimit } from '@/lib/rate-limit';
import { companyExportStream, exportFileName, readCompanySnapshot } from '@/lib/company-export';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401 });
  if (!hasPermission(session, 'settings.manage')) {
    return NextResponse.json({ error: 'Nur Administratoren können alle Firmendaten exportieren.' }, { status: 403 });
  }
  if (!takeRateLimit(`company-export:${session.companyId}`, 3, 60 * 60 * 1000)) {
    return NextResponse.json({ error: 'Bitte etwas warten – höchstens 3 Exporte pro Stunde.' }, { status: 429 });
  }

  const snapshot = await readCompanySnapshot(session.companyId);
  await writeAuditLog({
    session,
    action: 'company.exported',
    entityType: 'companies',
    entityId: session.companyId,
    newValue: { tables: snapshot.tables.length, media: snapshot.media.length },
    ipAddress: getRequestIp(req),
    userAgent: getUserAgent(req),
  });
  return new Response(companyExportStream(snapshot), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${exportFileName(snapshot)}"`,
      'Cache-Control': 'no-store',
    },
  });
}
