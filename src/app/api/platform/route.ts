/**
 * Plattform-Verwaltung – nur SUPER_ADMIN mit E-Mail in PLATFORM_ADMIN_EMAILS.
 *
 *  GET  ?demos=1                                  Firmenliste
 *  POST { action: 'create', companyName, adminName, adminEmail, plan, trialDays?, withSampleData? }
 *       { action: 'extend_trial', companyId, days }
 *       { action: 'set_exempt', companyId, exempt }
 *       { action: 'activate', companyId }         Registrierung ohne E-Mail-Bestätigung freischalten
 *       { action: 'resend_invite', companyId }
 *       { action: 'deletion_hold', companyId, hold }  Löschung nach Vertragsende aussetzen
 *       { action: 'purge', companyId, confirm }      Firmendaten jetzt löschen (confirm = companyId)
 *  GET  /api/platform/export?companyId=…          Datenexport einer Firma (ZIP)
 */
import { NextRequest, NextResponse } from 'next/server';
import { getRequestSession, getRequestIp, getUserAgent } from '@/lib/request-context';
import { writeAuditLog } from '@/lib/audit';
import {
  PlatformError, activateSignup, createCompany, extendTrial, isPlatformAdmin, listCompanies, resendInvite, setExempt,
} from '@/lib/platform';
import { LifecycleError, purgeCompanyData, setDeletionHold } from '@/lib/data-lifecycle';

async function platformSession(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401 });
  // Bewusst 404: die Plattform-Verwaltung soll für andere nicht erkennbar sein.
  if (!isPlatformAdmin(session)) return NextResponse.json({ error: 'Nicht gefunden' }, { status: 404 });
  return session;
}

export async function GET(req: NextRequest) {
  const session = await platformSession(req);
  if (session instanceof NextResponse) return session;
  const includeDemos = new URL(req.url).searchParams.get('demos') === '1';
  return NextResponse.json({ data: await listCompanies({ includeDemos }) });
}

export async function POST(req: NextRequest) {
  const session = await platformSession(req);
  if (session instanceof NextResponse) return session;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Ungültige Anfrage' }, { status: 400 });
  const origin = new URL(req.url).origin;

  try {
    let result: unknown;
    let target: string;
    switch (body.action) {
      case 'create': {
        const r = await createCompany(body, session, origin);
        result = r; target = r.companyId;
        break;
      }
      case 'extend_trial': result = await extendTrial(body.companyId, body.days); target = body.companyId; break;
      case 'set_exempt': result = await setExempt(body.companyId, body.exempt); target = body.companyId; break;
      case 'activate': result = await activateSignup(body.companyId); target = body.companyId; break;
      case 'resend_invite': result = await resendInvite(body.companyId, session, origin); target = body.companyId; break;
      case 'deletion_hold':
        await setDeletionHold(String(body.companyId), body.hold === true);
        result = { hold: body.hold === true }; target = body.companyId;
        break;
      case 'purge': {
        if (typeof body.companyId !== 'string' || body.confirm !== body.companyId) {
          return NextResponse.json({ error: 'Zur Bestätigung bitte die Firmen-ID eingeben.' }, { status: 400 });
        }
        // Das Protokoll schreibt purgeCompanyData selbst (die alten Einträge sind danach gelöscht).
        const r = await purgeCompanyData(body.companyId, { force: true, actor: { userId: session.userId, email: session.email } });
        return NextResponse.json({ data: r });
      }
      default: return NextResponse.json({ error: `Unbekannte Aktion: ${body.action}` }, { status: 400 });
    }
    // Protokoll in der betroffenen Firma (ohne Einladungslink)
    const logged = result && typeof result === 'object' && 'invite' in result
      ? { ...(result as any), invite: { mailed: (result as any).invite.mailed } }
      : result && typeof result === 'object' && 'link' in result ? { mailed: (result as any).mailed } : result;
    await writeAuditLog({
      companyId: target, action: `platform.${body.action}`, entityType: 'companies', entityId: target,
      newValue: { by: session.email, ...(logged as object) }, ipAddress: getRequestIp(req), userAgent: getUserAgent(req),
    });
    return NextResponse.json({ data: result });
  } catch (error) {
    if (error instanceof PlatformError || error instanceof LifecycleError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if ((error as { code?: string }).code === '23505') {
      return NextResponse.json({ error: 'Diese E-Mail-Adresse hat bereits ein Konto.' }, { status: 409 });
    }
    console.error('[api/platform]', error);
    return NextResponse.json({ error: 'Serverfehler' }, { status: 500 });
  }
}
