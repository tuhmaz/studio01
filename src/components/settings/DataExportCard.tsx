'use client';

/**
 * Datenexport: alle Firmendaten als ZIP (JSON + Excel-CSV + Fotos).
 * Nach Vertragsende steht hier auch, wann die Daten gelöscht werden.
 */
import { useState } from 'react';
import { AlertTriangle, Download, HardDriveDownload, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useAuth } from '@/db/provider';
import { useToast } from '@/hooks/use-toast';

const fmt = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });

export function DataExportCard() {
  const { userProfile } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const deleteAfter = userProfile?.billing?.deleteAfter ?? null;

  const download = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/company-export');
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        throw new Error(j?.error ?? 'Export fehlgeschlagen');
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'datenexport.zip';
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: name });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht möglich', description: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card id="datenexport" className="rounded-3xl border-none shadow-lg scroll-mt-24">
      <CardContent className="p-8 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center gap-5">
          <div className="p-3 rounded-2xl bg-sky-100 text-sky-700 self-start"><HardDriveDownload className="w-6 h-6" /></div>
          <div className="flex-1">
            <p className="font-black text-lg">Datenexport</p>
            <p className="text-sm text-muted-foreground">
              Alle Daten Ihrer Firma in einer ZIP-Datei: Mitarbeiter, Objekte, Einsätze, Zeiten, Abrechnungen,
              Streuprotokolle und Kunden – als JSON und als CSV für Excel – sowie alle Fotos und Sprachnotizen.
              Ihre Daten gehören Ihnen; der Export funktioniert auch ohne laufendes Abonnement.
            </p>
          </div>
          <Button onClick={download} disabled={busy} className="rounded-xl font-bold gap-2 h-11 shrink-0">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            {busy ? 'Wird erstellt …' : 'Alle Daten herunterladen'}
          </Button>
        </div>
        {deleteAfter && (
          <div className="flex gap-3 rounded-2xl bg-red-50 text-red-900 p-4 text-sm">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <p>
              <span className="font-bold">Ihr Abonnement ist beendet.</span> Am {fmt(deleteAfter)} werden alle Firmendaten
              endgültig gelöscht. Bitte laden Sie vorher den Export herunter – oder wählen Sie unter „Abonnement“ wieder ein Paket,
              dann bleibt alles erhalten.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
