/** GET /api/platform/export?companyId=… — Datenexport einer Kundenfirma (Rückgabe bei Vertragsende). */
import { NextRequest, NextResponse } from 'next/server';
import { getRequestSession, getRequestIp, getUserAgent } from '@/lib/request-context';
import { writeAuditLog } from '@/lib/audit';
import { isPlatformAdmin } from '@/lib/platform';
import { companyExportStream, exportFileName, readCompanySnapshot } from '@/lib/company-export';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401 });
  if (!isPlatformAdmin(session)) return NextResponse.json({ error: 'Nicht gefunden' }, { status: 404 });
  const companyId = new URL(req.url).searchParams.get('companyId') ?? '';
  if (!companyId) return NextResponse.json({ error: 'companyId fehlt' }, { status: 400 });

  let snapshot;
  try {
    snapshot = await readCompanySnapshot(companyId);
  } catch {
    return NextResponse.json({ error: 'Firma nicht gefunden' }, { status: 404 });
  }
  await writeAuditLog({
    companyId, action: 'platform.export', entityType: 'companies', entityId: companyId,
    newValue: { by: session.email, tables: snapshot.tables.length, media: snapshot.media.length },
    ipAddress: getRequestIp(req), userAgent: getUserAgent(req),
  });
  return new Response(companyExportStream(snapshot), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${exportFileName(snapshot)}"`,
      'Cache-Control': 'no-store',
    },
  });
}
