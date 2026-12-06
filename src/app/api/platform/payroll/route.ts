/**
 * Plattform: Rechenwerte der Lohnabrechnung je Jahr (nur Plattformbetreiber).
 *
 *  GET                                         Jahre mit Status, PAP-Fassungen
 *  POST { action: 'upload', xml, activate? }   PAP-XML des BMF hochladen
 *       { action: 'fetch', year }              PAP jetzt beim BMF abrufen
 *       { action: 'activate', id, active }     Fassung freigeben / zurücknehmen
 *       { action: 'confirm', year }            vorläufige Werte nach Verkündung bestätigen
 *       { action: 'revoke', year }             Bestätigung zurücknehmen
 *       { action: 'transition', year, papYear, reference }  Übergangsregelung: LSt nach PAP des Vorjahres
 *       { action: 'transition_clear', year }   Übergangsregelung aufheben
 *
 * Protokoll im Audit-Log der Betreiberfirma.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getRequestSession, getRequestIp, getUserAgent } from '@/lib/request-context';
import { writeAuditLog } from '@/lib/audit';
import { isPlatformAdmin } from '@/lib/platform';
import { PapImportError, fetchPapFromBmf, importPap, setPapActive } from '@/lib/payroll/pap/registry';
import { clearPapTransition, confirmPayrollYear, payrollYearsOverview, revokePayrollYear, setPapTransition } from '@/lib/payroll/years';

export const dynamic = 'force-dynamic';

async function operator(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401 });
  if (!isPlatformAdmin(session)) return NextResponse.json({ error: 'Nicht gefunden' }, { status: 404 });
  return session;
}

export async function GET(req: NextRequest) {
  const session = await operator(req);
  if (session instanceof NextResponse) return session;
  return NextResponse.json({ data: await payrollYearsOverview() });
}

const yearOf = (v: unknown) => {
  const y = Number(v);
  if (!Number.isInteger(y) || y < 2020 || y > 2100) throw new PapImportError('Ungültiges Jahr');
  return y;
};

export async function POST(req: NextRequest) {
  const session = await operator(req);
  if (session instanceof NextResponse) return session;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Ungültige Anfrage' }, { status: 400 });

  try {
    let result: unknown;
    switch (body.action) {
      case 'upload': {
        if (typeof body.xml !== 'string' || body.xml.length > 2_000_000) throw new PapImportError('XML-Datei fehlt oder ist zu groß');
        const r = await importPap(body.xml, { source: 'upload', by: session.email, activate: body.activate === true });
        result = r;
        break;
      }
      case 'fetch': {
        const year = yearOf(body.year);
        const xml = await fetchPapFromBmf(year).catch(error => {
          throw new PapImportError(`Abruf beim BMF fehlgeschlagen: ${(error as Error).message}`, 502);
        });
        if (!xml) throw new PapImportError(`Beim BMF gibt es den Programmablaufplan ${year} noch nicht als XML.`, 404);
        result = await importPap(xml, { source: 'bmf', by: session.email, expectYear: year });
        break;
      }
      case 'activate':
        if (typeof body.id !== 'string') throw new PapImportError('id fehlt');
        await setPapActive(body.id, body.active === true);
        result = { id: body.id, active: body.active === true };
        break;
      case 'confirm': {
        const year = yearOf(body.year);
        await confirmPayrollYear(year, session.email);
        result = { year };
        break;
      }
      case 'revoke': {
        const year = yearOf(body.year);
        await revokePayrollYear(year);
        result = { year };
        break;
      }
      case 'transition': {
        const year = yearOf(body.year);
        const papYear = yearOf(body.papYear ?? year - 1);
        if (typeof body.reference !== 'string') throw new PapImportError('Fundstelle fehlt');
        await setPapTransition(year, papYear, body.reference, session.email);
        result = { year, papYear, reference: body.reference.trim() };
        break;
      }
      case 'transition_clear': {
        const year = yearOf(body.year);
        await clearPapTransition(year);
        result = { year };
        break;
      }
      default:
        return NextResponse.json({ error: `Unbekannte Aktion: ${body.action}` }, { status: 400 });
    }
    const logged = result && typeof result === 'object' ? { ...(result as Record<string, unknown>) } : {};
    await writeAuditLog({
      session, action: `platform.payroll_${body.action}`, entityType: 'payroll_years',
      entityId: String((logged as { year?: unknown }).year ?? body.year ?? body.id ?? ''),
      newValue: logged, ipAddress: getRequestIp(req), userAgent: getUserAgent(req),
    });
    return NextResponse.json({ data: result });
  } catch (error) {
    if (error instanceof PapImportError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('[api/platform/payroll]', error);
    return NextResponse.json({ error: 'Serverfehler' }, { status: 500 });
  }
}
