/** POST /api/billing/resume — Kündigung zurücknehmen (solange die Laufzeit läuft). */
import { NextRequest, NextResponse } from 'next/server';
import { resume } from '@/lib/billing/service';
import { billingFail, billingSession } from '@/lib/billing/route-helpers';

export async function POST(req: NextRequest) {
  const session = await billingSession(req, 'manage');
  if (session instanceof NextResponse) return session;
  try {
    return NextResponse.json({ data: await resume(session) });
  } catch (error) {
    return billingFail(error, 'resume');
  }
}
