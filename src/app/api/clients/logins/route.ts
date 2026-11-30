/**
 * Portal-Zugänge einer Hausverwaltung — nur ADMIN (users.create / users.delete).
 *
 * POST   /api/clients/logins          — { clientId, name, email, password }
 * DELETE /api/clients/logins?userId=… — Zugang löschen (wirkt sofort: die
 *                                       Sitzung wird beim nächsten Aufruf abgewiesen)
 */
import { accountEmail } from '@/lib/demo';
import { billingBlock } from '@/lib/billing/entitlement';
import bcrypt from 'bcryptjs';
import { mailEnabled } from '@/lib/mail';
import { sendInvite } from '@/lib/account-mail';
import { generatePassword } from '@/lib/import/run';
import { NextRequest, NextResponse } from 'next/server';
import { systemSql, withTenant } from '@/lib/db';
import { hasPermission } from '@/lib/permissions';
import { getRequestIp, getRequestSession, getUserAgent } from '@/lib/request-context';
import { writeAuditLog } from '@/lib/audit';
import { PortalError, cleanText, portalErrorResponse } from '@/lib/portal';
import { isValidEmail } from '@/lib/clients';

const MIN_PASSWORD_LENGTH = 12;

export async function POST(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401 });
  const billing = await billingBlock(session.companyId);
  if (billing) return billing;
  if (!hasPermission(session, 'clients.manage') || !hasPermission(session, 'users.create')) {
    return NextResponse.json({ error: 'Nur Administratoren dürfen Portal-Zugänge anlegen.' }, { status: 403 });
  }

  try {
    const body = await req.json().catch(() => { throw new PortalError('Ungültige Anfrage'); });
    const clientId = typeof body.clientId === 'string' ? body.clientId : '';
    const name = cleanText(body.name, 200);
    const email = await accountEmail(session.companyId, (cleanText(body.email, 200) ?? '').toLowerCase());
    const invite = body.sendInvite === true;
    if (invite && !mailEnabled()) throw new PortalError('E-Mail-Versand ist auf diesem Server nicht eingerichtet.', 503);
    const password = invite ? generatePassword(24) : String(body.password ?? '');
    if (!clientId || !name || !email) throw new PortalError('Name und E-Mail sind erforderlich.');
    if (!isValidEmail(email)) throw new PortalError('Bitte eine gültige E-Mail-Adresse eingeben.');
    if (password.length < MIN_PASSWORD_LENGTH) throw new PortalError(`Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen haben.`);

    // E-Mails sind systemweit eindeutig (Login über die E-Mail).
    const [existing] = await systemSql`SELECT id FROM public.users WHERE lower(email) = ${email} LIMIT 1`;
    if (existing) throw new PortalError('Diese E-Mail-Adresse ist bereits registriert.', 409);

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await withTenant(session.companyId, async db => {
      const [client] = await db`SELECT id FROM clients WHERE id = ${clientId} AND company_id = ${session.companyId}`;
      if (!client) throw new PortalError('Hausverwaltung nicht gefunden', 404);
      const [row] = await db`
        INSERT INTO users (company_id, name, email, password_hash, role, client_id)
        VALUES (${session.companyId}, ${name}, ${email}, ${passwordHash}, 'CLIENT', ${clientId})
        RETURNING id, name, email
      `;
      return row;
    });

    await writeAuditLog({
      session, action: 'client_login.created', entityType: 'users', entityId: user.id,
      newValue: { clientId, email },
      ipAddress: getRequestIp(req), userAgent: getUserAgent(req),
    });
    let inviteError: string | null = null;
    if (invite) {
      try {
        await sendInvite(user.id, { userId: session.userId, name: session.name });
      } catch (error) {
        console.error('[clients/logins] invite', error);
        inviteError = 'Zugang angelegt, aber die Einladung konnte nicht gesendet werden.';
      }
    }
    return NextResponse.json({ id: user.id, invited: invite && !inviteError, inviteError }, { status: 201 });
  } catch (error) {
    if ((error as { code?: string })?.code === '23505') {
      return NextResponse.json({ error: 'Diese E-Mail-Adresse ist bereits registriert.' }, { status: 409 });
    }
    return portalErrorResponse(error, 'clients/logins POST');
  }
}

export async function DELETE(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401 });
  const billing = await billingBlock(session.companyId);
  if (billing) return billing;
  if (!hasPermission(session, 'clients.manage') || !hasPermission(session, 'users.delete')) {
    return NextResponse.json({ error: 'Keine Berechtigung' }, { status: 403 });
  }
  const userId = req.nextUrl.searchParams.get('userId');
  if (!userId) return NextResponse.json({ error: 'userId fehlt' }, { status: 400 });

  try {
    const deleted = await withTenant(session.companyId, async db => {
      const rows = await db`
        DELETE FROM users
         WHERE id::text = ${userId} AND company_id = ${session.companyId} AND role = 'CLIENT'
        RETURNING email
      `;
      return rows[0] ?? null;
    });
    if (!deleted) throw new PortalError('Zugang nicht gefunden', 404);
    await writeAuditLog({
      session, action: 'client_login.deleted', entityType: 'users', entityId: userId,
      oldValue: { email: deleted.email },
      ipAddress: getRequestIp(req), userAgent: getUserAgent(req),
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return portalErrorResponse(error, 'clients/logins DELETE');
  }
}
