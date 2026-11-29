/**
 * POST /api/billing/webhook — Mollie meldet eine Zahlung (Formular: id=tr_…).
 * Öffentlich; der Inhalt wird nie geglaubt: der Status kommt per API von Mollie.
 * 200 = verarbeitet (oder unbekannt), 500 = Mollie versucht es später erneut.
 */
import { NextRequest, NextResponse } from 'next/server';
import { processPayment } from '@/lib/billing/service';
import { MollieError } from '@/lib/billing/mollie';

export async function POST(req: NextRequest) {
  let id = '';
  const type = req.headers.get('content-type') ?? '';
  if (type.includes('application/json')) id = String((await req.json().catch(() => ({})))?.id ?? '');
  else id = String((await req.formData().catch(() => null))?.get('id') ?? '');
  if (!/^tr_\w{4,64}$/.test(id)) return new NextResponse(null, { status: 200 });
  try {
    await processPayment(id);
    return new NextResponse(null, { status: 200 });
  } catch (error) {
    // Unbekannte ID (gefälschte Anfrage oder anderes Konto): nicht erneut versuchen lassen.
    if (error instanceof MollieError && error.status === 404) return new NextResponse(null, { status: 200 });
    console.error('[billing/webhook]', id, error);
    return new NextResponse(null, { status: 500 });
  }
}
