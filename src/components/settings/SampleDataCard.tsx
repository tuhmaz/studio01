'use client';

/** Beispieldaten laden oder mit einem Klick entfernen (nur Administratoren). */
import { useEffect, useState } from 'react';
import { FlaskConical, Loader2, Sparkles, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';

export function SampleDataCard() {
  const { toast } = useToast();
  const [present, setPresent] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/sample-data').then(r => r.json()).then(j => setPresent(!!j?.data?.present)).catch(() => setPresent(null));
  }, []);

  if (present === null) return null;

  const run = async (method: 'POST' | 'DELETE') => {
    if (method === 'DELETE' && !window.confirm(
      'Alle Beispieldaten (Beispiel-Objekte, -Mitarbeiter, -Einsätze und -Zeiten) löschen? Ihre eigenen Daten bleiben erhalten.',
    )) return;
    setBusy(true);
    try {
      const res = await fetch('/api/sample-data', { method });
      const j = await res.json().catch(() => null);
      if (!res.ok) throw new Error(j?.error ?? 'Fehlgeschlagen');
      if (method === 'DELETE') {
        setPresent(!!j.data.remaining);
        toast({
          title: 'Beispieldaten gelöscht',
          description: j.data.remaining ? 'Einige Beispiel-Einträge sind mit Ihren eigenen Daten verknüpft und wurden behalten.' : undefined,
        });
      } else {
        setPresent(true);
        toast({ title: 'Beispieldaten geladen', description: `${j.data.sites} Objekte, ${j.data.workers} Mitarbeiter, ${j.data.assignments} Einsätze.` });
      }
      window.dispatchEvent(new window.Event('hp:billing-changed'));
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht möglich', description: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="rounded-3xl border-none shadow-lg">
      <CardContent className="p-8 flex flex-col md:flex-row md:items-center gap-5">
        <div className="p-3 rounded-2xl bg-violet-100 text-violet-700 self-start"><FlaskConical className="w-6 h-6" /></div>
        <div className="flex-1">
          <p className="font-black text-lg">Beispieldaten</p>
          <p className="text-sm text-muted-foreground">
            {present
              ? 'Ihre Firma enthält Beispiel-Objekte, -Mitarbeiter und -Einsätze zum Ausprobieren. Beispiel-Mitarbeiter zählen nicht zum Abo. Vor dem Start mit echten Daten einfach löschen.'
              : 'Keine Beispieldaten vorhanden. Zum Ausprobieren können Sie Beispiel-Objekte, -Mitarbeiter und -Einsätze laden.'}
          </p>
        </div>
        {present ? (
          <Button variant="outline" className="rounded-xl gap-2 text-red-700 border-red-200" disabled={busy} onClick={() => run('DELETE')}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />} Beispieldaten löschen
          </Button>
        ) : (
          <Button variant="outline" className="rounded-xl gap-2" disabled={busy} onClick={() => run('POST')}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} Beispieldaten laden
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
