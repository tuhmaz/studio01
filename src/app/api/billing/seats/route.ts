/**
 * POST /api/billing/seats { seats } — Paket ändern.
 * Größer: sofort, Aufpreis anteilig über das Mandat. Kleiner: ab der nächsten Laufzeit.
 */
import { NextRequest, NextResponse } from 'next/server';
import { changeSeats } from '@/lib/billing/service';
import { billingFail, billingSession } from '@/lib/billing/route-helpers';

export async function POST(req: NextRequest) {
  const session = await billingSession(req, 'manage');
  if (session instanceof NextResponse) return session;
  const body = await req.json().catch(() => ({}));
  try {
    return NextResponse.json({ data: await changeSeats(session, body ?? {}) });
  } catch (error) {
    return billingFail(error, 'seats');
  }
}
