'use client';
/** Live-Demo starten: eigene Demo-Firma mit Beispieldaten, ohne Registrierung. */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, PlayCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AuthCard } from '@/components/auth/AuthCard';

const POINTS = [
  'Tourplan und Einsatzplanung mit 6 Objekten und einem Team',
  'Zeiterfassung, Checklisten mit Fotos, Leistungsnachweis für Hausverwaltungen',
  'Winterdienst mit fälschungssicherem Streuprotokoll',
  'Lohnabrechnung (Minijob), Berichte, Kundenportal',
];

export default function DemoPage() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/demo').then(r => r.json()).then(j => setEnabled(!!j.enabled)).catch(() => setEnabled(false));
  }, []);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/demo', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error);
      window.location.href = json.data.next;
    } catch (e: any) {
      setError(e?.message || 'Die Demo konnte nicht gestartet werden.');
      setBusy(false);
    }
  };

  return (
    <AuthCard title="Live-Demo" subtitle="Hausmeister Pro ausprobieren – ohne Registrierung">
      {enabled === null ? (
        <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
      ) : !enabled ? (
        <p className="text-center py-6 text-muted-foreground">Die Live-Demo ist derzeit nicht verfügbar.</p>
      ) : (
        <div className="space-y-5">
          <ul className="space-y-2">
            {POINTS.map(p => (
              <li key={p} className="flex gap-2 text-sm"><CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />{p}</li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            Sie bekommen eine eigene Demo-Firma mit Beispieldaten und sind als Administrator angemeldet. Alles darf ausprobiert
            und geändert werden. Nach 24 Stunden wird die Demo mit allen Daten gelöscht. Es werden keine E-Mails versendet.
          </p>
          {error && <p className="text-sm text-destructive font-medium">{error}</p>}
          <Button className="w-full h-12 font-black text-lg gap-2" onClick={start} disabled={busy}>
            {busy ? <><Loader2 className="w-5 h-5 animate-spin" /> Demo wird vorbereitet …</> : <><PlayCircle className="w-5 h-5" /> Demo starten</>}
          </Button>
          <p className="text-center text-sm text-muted-foreground">
            Bereits Kunde? <Link href="/" className="font-bold text-primary hover:underline">Anmelden</Link>
          </p>
        </div>
      )}
    </AuthCard>
  );
}
