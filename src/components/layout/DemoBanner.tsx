"use client";

/** Hinweis in der Live-Demo: Beispieldaten, Löschzeitpunkt, Weg zum eigenen Testkonto. */
import { Sparkles } from 'lucide-react';
import { useAuth } from '@/db/provider';

export function DemoBanner() {
  const { userProfile } = useAuth();
  const demo = userProfile?.demo;
  if (!demo) return null;
  const until = new Date(demo.expiresAt).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="bg-violet-50 border-b border-violet-200 px-6 py-2.5 flex flex-wrap items-center gap-3 text-sm text-violet-950">
      <Sparkles className="w-4 h-4 shrink-0" />
      <span className="flex-1">
        <b>Live-Demo</b> mit Beispieldaten – alles darf ausprobiert werden. Wird am {until} gelöscht; E-Mails werden nicht versendet.
      </span>
      <button
        className="font-bold underline underline-offset-2"
        onClick={async () => {
          // Aus der Demo abmelden, sonst leitet die App von der Registrierung weg.
          await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
          window.location.href = '/register';
        }}
      >
        14 Tage kostenlos mit eigenen Daten testen
      </button>
    </div>
  );
}
