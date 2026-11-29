/**
 * GET  /api/demo — { enabled }
 * POST /api/demo — eigene Demo-Firma anlegen und als Demo-Admin anmelden.
 *                  Begrenzt auf 5 Demos je IP und Stunde.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createSession } from '@/lib/auth-server';
import { DemoError, createDemo, demoEnabled } from '@/lib/demo';
import { takeRateLimit } from '@/lib/rate-limit';
import { writeAuditLog } from '@/lib/audit';
import { getRequestIp, getUserAgent } from '@/lib/request-context';

export const maxDuration = 60;

export async function GET() {
  return NextResponse.json({ enabled: demoEnabled() });
}

export async function POST(req: NextRequest) {
  const ip = getRequestIp(req) ?? 'unknown';
  if (!demoEnabled()) return NextResponse.json({ error: 'Die Live-Demo ist derzeit nicht verfügbar.' }, { status: 404 });
  if (!takeRateLimit(`demo:${ip}`, 5, 60 * 60 * 1000)) {
    return NextResponse.json({ error: 'Sie haben in der letzten Stunde schon mehrere Demos gestartet. Bitte später erneut versuchen.' }, { status: 429 });
  }
  try {
    const { companyId, user } = await createDemo();
    await createSession({ userId: user.id, companyId, role: 'ADMIN', name: user.name, email: user.email });
    await writeAuditLog({ companyId, action: 'demo.started', entityType: 'companies', entityId: companyId, ipAddress: ip, userAgent: getUserAgent(req) });
    return NextResponse.json({ data: { next: '/dashboard' } });
  } catch (error) {
    if (error instanceof DemoError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('[demo]', error);
    return NextResponse.json({ error: 'Die Demo konnte nicht gestartet werden.' }, { status: 500 });
  }
}
