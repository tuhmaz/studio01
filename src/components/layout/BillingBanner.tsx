"use client";

/**
 * Hinweis zum Abo oben in der App: Testphase endet bald, Zahlung offen,
 * oder nur noch Lesen. Admins kommen per Klick zum Abonnement.
 */
import Link from 'next/link';
import { AlertTriangle, Clock } from 'lucide-react';
import { useAuth } from '@/db/provider';

export function BillingBanner() {
  const { userProfile } = useAuth();
  const b = userProfile?.billing;
  // „unverified“ zeigt der VerifyEmailBanner (mit Button zum erneuten Senden).
  if (!b || b.state === 'exempt' || b.state === 'active' || b.state === 'unverified') return null;
  const role = String(userProfile?.role ?? '');
  const isAdmin = role === 'ADMIN' || role === 'SUPER_ADMIN';
  const action = isAdmin
    ? <Link href="/abonnement" className="font-bold underline underline-offset-2">Zum Abonnement</Link>
    : <span>Bitte wenden Sie sich an Ihren Administrator.</span>;

  if (b.readOnly) {
    return (
      <div className="bg-red-50 border-b border-red-200 px-6 py-2.5 flex flex-wrap items-center gap-3 text-sm text-red-900">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span className="flex-1">Nur Lesen: {b.state === 'expired' && b.trialEndsAt && Date.parse(b.trialEndsAt) < Date.now() ? 'Die Testphase ist abgelaufen' : 'Das Abonnement ist nicht bezahlt'}. Daten bleiben sichtbar, Neues wird nicht gespeichert.</span>
        {action}
      </div>
    );
  }
  if (b.state === 'past_due') {
    return (
      <div className="bg-amber-50 border-b border-amber-200 px-6 py-2.5 flex flex-wrap items-center gap-3 text-sm text-amber-900">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span className="flex-1">Die letzte Abbuchung ist fehlgeschlagen. Nach 7 Tagen ohne Zahlung können nur noch Daten gelesen werden.</span>
        {action}
      </div>
    );
  }
  if (b.state === 'trial' && b.trialEndsAt) {
    const days = Math.max(0, Math.ceil((Date.parse(b.trialEndsAt) - Date.now()) / 86_400_000));
    if (days > 5 && !isAdmin) return null;
    return (
      <div className="bg-primary/5 border-b border-primary/15 px-6 py-2.5 flex flex-wrap items-center gap-3 text-sm">
        <Clock className="w-4 h-4 shrink-0 text-primary" />
        <span className="flex-1">Testphase: noch {days} {days === 1 ? 'Tag' : 'Tage'}.{days <= 5 ? ' Danach können Daten nur noch gelesen werden.' : ''}</span>
        {isAdmin && <Link href="/abonnement" className="font-bold text-primary underline underline-offset-2">Paket wählen</Link>}
      </div>
    );
  }
  return null;
}
