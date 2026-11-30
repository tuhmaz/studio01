import { NextRequest, NextResponse } from 'next/server';
import { fmtDate } from '@/lib/employment';
import { systemSql } from '@/lib/db';
import { createSession } from '@/lib/auth-server';
import { getRequestIp, getUserAgent } from '@/lib/request-context';
import { writeAuditLog } from '@/lib/audit';
import { checkPassword, clearLoginFailures, loginBlocked, recordLoginFailure } from '@/lib/login-guard';

export async function POST(req: NextRequest) {
  const ipAddress = getRequestIp(req);
  const userAgent = getUserAgent(req);

  try {
    const { email, password } = await req.json();
    const normalizedEmail = String(email ?? '').toLowerCase().trim();

    if (!normalizedEmail || !password) {
      return NextResponse.json({ error: 'E-Mail und Passwort erforderlich' }, { status: 400 });
    }

    if (loginBlocked(ipAddress, normalizedEmail)) {
      await writeAuditLog({
        companyId: 'unknown',
        action: 'login.rate_limited',
        entityType: 'auth',
        entityId: normalizedEmail,
        ipAddress,
        userAgent,
      });
      return NextResponse.json({ error: 'Zu viele Anmeldeversuche. Bitte später erneut versuchen.' }, { status: 429 });
    }

    const [user] = await systemSql`
      SELECT id, company_id, name, email, password_hash, role, can_login_with_password,
             contract_end, (contract_end IS NOT NULL AND contract_end < (NOW() AT TIME ZONE 'Europe/Berlin')::date) AS exited
      FROM public.users
      WHERE email = ${normalizedEmail}
      LIMIT 1
    `;

    // Gleiche Rechenzeit mit und ohne Konto (keine Rückschlüsse auf registrierte Adressen).
    const valid = await checkPassword(String(password), user?.can_login_with_password !== false ? user?.password_hash : null);
    if (!user || !valid) {
      recordLoginFailure(ipAddress, normalizedEmail);
      await writeAuditLog({
        companyId: user?.company_id ?? 'unknown',
        action: 'login.failed',
        entityType: 'auth',
        entityId: normalizedEmail,
        ipAddress,
        userAgent,
      });
      return NextResponse.json({ error: 'Ungültige Anmeldedaten' }, { status: 401 });
    }

    clearLoginFailures(ipAddress, normalizedEmail);
    if (user.exited) {
      // Erst nach korrektem Passwort, damit niemand Austritte abfragen kann.
      return NextResponse.json(
        { error: `Ihr Zugang ist beendet (Austritt am ${fmtDate(user.contract_end)}). Bitte wenden Sie sich an das Büro.` },
        { status: 403 },
      );
    }

    await systemSql`UPDATE public.users SET last_login = NOW() WHERE id = ${user.id}`;

    await createSession({
      userId:    user.id,
      companyId: user.company_id,
      role:      user.role,
      name:      user.name,
      email:     user.email,
    });

    await writeAuditLog({
      companyId: user.company_id,
      action: 'login.success',
      entityType: 'auth',
      entityId: user.id,
      ipAddress,
      userAgent,
    });

    return NextResponse.json({
      id:        user.id,
      companyId: user.company_id,
      role:      user.role,
      name:      user.name,
      email:     user.email,
    });
  } catch (err) {
    console.error('[auth/login]', err);
    return NextResponse.json({ error: 'Serverfehler' }, { status: 500 });
  }
}
