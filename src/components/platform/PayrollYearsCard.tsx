'use client';

/**
 * Plattform: Rechenwerte der Lohnabrechnung je Jahr.
 * Lohnsteuer-PAP (mitgeliefert / vom BMF abgerufen / hochgeladen), vorläufige
 * SV-Werte bestätigen, neue PAP-Fassungen prüfen und freigeben.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, CircleAlert, CloudDownload, FileUp, Landmark, Loader2, ShieldCheck, Undo2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/hooks/use-toast';

interface Verification { at: string; checked: number; matched: number; mismatches?: string[]; error?: string }
interface YearRow {
  year: number;
  hasParams: boolean;
  provisional: { field: string; note: string }[];
  confirmed: { by: string; at: string } | null;
  pap: { source: 'bundled' | 'bmf' | 'upload'; stand: string | null; sha256: string } | null;
  transition: { papYear: number; reference: string; by: string; at: string } | null;
  transitionConfigured: { papYear: number; reference: string; by: string; at: string } | null;
  ready: boolean;
  finalizable: boolean;
  missing: string[];
  programs: { id: string; stand: string | null; source: string; active: boolean; createdAt: string; createdBy: string | null; verification: Verification | null }[];
}

const SOURCE: Record<string, string> = { bundled: 'mitgeliefert', bmf: 'vom BMF abgerufen', upload: 'hochgeladen' };
const fmt = (iso: string) => new Date(iso).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' });
const passed = (v: Verification | null) => !!v && !v.error && v.checked > 0 && v.matched === v.checked;

function verificationText(v: Verification | null) {
  if (!v) return 'ohne Gegenprobe';
  if (v.error) return `Gegenprobe nicht möglich: ${v.error}`;
  return passed(v) ? `Gegenprobe BMF: ${v.matched}/${v.checked} centgenau` : `Gegenprobe BMF: nur ${v.matched}/${v.checked} gleich`;
}

export function PayrollYearsCard() {
  const { toast } = useToast();
  const [rows, setRows] = useState<YearRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [activateUpload, setActivateUpload] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/platform/payroll');
    const j = await res.json().catch(() => null);
    if (res.ok) setRows(j.data);
  }, []);
  useEffect(() => { load(); }, [load]);

  const post = async (key: string, body: Record<string, unknown>, ok: (data: any) => string) => {
    setBusy(key);
    try {
      const res = await fetch('/api/platform/payroll', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => null);
      if (!res.ok) throw new Error(j?.error ?? 'Fehlgeschlagen');
      toast({ title: ok(j.data) });
      await load();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht möglich', description: e.message });
    } finally {
      setBusy(null);
    }
  };

  const upload = async (file: File) => {
    const xml = await file.text();
    await post('upload', { action: 'upload', xml, activate: activateUpload }, d =>
      d.duplicate ? `PAP ${d.year} ist bereits vorhanden` : d.active ? `PAP ${d.year} übernommen und aktiv` : `PAP ${d.year} gespeichert – noch nicht aktiv`);
    if (fileRef.current) fileRef.current.value = '';
  };

  if (!rows) return null;

  return (
    <Card className="rounded-3xl border-none shadow-lg">
      <CardContent className="p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div>
            <p className="font-black text-lg flex items-center gap-2"><Landmark className="w-5 h-5" />Lohnabrechnung: amtliche Rechenwerte</p>
            <p className="text-sm text-muted-foreground max-w-3xl">
              Die Lohnsteuer rechnet der Programmablaufplan (PAP) des BMF. Neue Fassungen werden zweimal täglich beim BMF gesucht
              (ab Oktober auch für das Folgejahr), mit dem BMF-Steuerrechner gegengeprüft und bei Übereinstimmung sofort verwendet.
              Vorläufige Sozialversicherungswerte bestätigen Sie hier, sobald sie verkündet sind – erst dann lassen sich
              Abrechnungen des Jahres abschließen.
            </p>
          </div>
          <div className="flex flex-col items-start gap-2 lg:shrink-0">
            <input ref={fileRef} type="file" accept=".xml,.xhtml,text/xml,application/xml" className="hidden"
              onChange={e => { const f = e.target.files?.[0]; if (f) upload(f); }} />
            <Button variant="outline" className="rounded-xl gap-2" disabled={!!busy} onClick={() => fileRef.current?.click()}>
              {busy === 'upload' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileUp className="w-4 h-4" />}PAP-XML hochladen
            </Button>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox checked={activateUpload} onCheckedChange={v => setActivateUpload(v === true)} />
              auch ohne bestandene Gegenprobe verwenden
            </label>
          </div>
        </div>

        <div className="grid gap-3">
          {rows.map(y => (
            <div key={y.year} className="rounded-2xl border p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xl font-black tabular-nums mr-2">{y.year}</span>
                {y.finalizable ? (
                  <Badge className="bg-emerald-600 hover:bg-emerald-600 gap-1"><CheckCircle2 className="w-3 h-3" />Startklar</Badge>
                ) : y.ready ? (
                  <Badge className="bg-sky-600 hover:bg-sky-600">Entwürfe möglich, Abschluss noch nicht</Badge>
                ) : (
                  <Badge className="bg-amber-500 hover:bg-amber-500 gap-1"><CircleAlert className="w-3 h-3" />Noch nicht rechenbar</Badge>
                )}
                <span className="text-sm text-muted-foreground">
                  Lohnsteuer-PAP: {y.transition
                    ? `noch nicht veröffentlicht – übergangsweise PAP ${y.transition.papYear}`
                    : y.pap ? `${SOURCE[y.pap.source]}${y.pap.stand ? `, Stand ${y.pap.stand}` : ''}` : 'noch nicht veröffentlicht'}
                </span>
                {(!y.pap || y.transition) && (
                  <Button size="sm" variant="outline" className="rounded-xl gap-1 h-8" disabled={!!busy}
                    onClick={() => post(`fetch-${y.year}`, { action: 'fetch', year: y.year }, d =>
                      d.active ? `PAP ${d.year} übernommen` : `PAP ${d.year} gespeichert – bitte prüfen`)}>
                    {busy === `fetch-${y.year}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudDownload className="w-3.5 h-3.5" />}
                    Jetzt beim BMF abrufen
                  </Button>
                )}
              </div>

              {y.transition ? (
                <div className="rounded-xl bg-amber-50 text-amber-950 p-3 text-sm space-y-1">
                  <p className="font-bold">Übergangsregelung aktiv: Lohnsteuer {y.year} nach PAP {y.transition.papYear}</p>
                  <p>{y.transition.reference} · freigeschaltet von {y.transition.by} am {fmt(y.transition.at)}.</p>
                  <p className="text-xs">Sobald der PAP {y.year} vorliegt, gilt automatisch dieser; die Firmen sehen dann die Korrekturen nach § 41c EStG.</p>
                  <Button size="sm" variant="ghost" className="gap-1 h-8" disabled={!!busy}
                    onClick={() => window.confirm(`Übergangsregelung für ${y.year} aufheben? Danach lässt sich ${y.year} erst mit dem eigenen PAP wieder rechnen.`)
                      && post(`tclear-${y.year}`, { action: 'transition_clear', year: y.year }, () => `Übergangsregelung ${y.year} aufgehoben`)}>
                    <Undo2 className="w-3.5 h-3.5" />Aufheben
                  </Button>
                </div>
              ) : y.transitionConfigured ? (
                <p className="text-xs text-muted-foreground">
                  Übergangsregelung (PAP {y.transitionConfigured.papYear}, {y.transitionConfigured.reference}) beendet – es gilt der PAP {y.year}.
                </p>
              ) : !y.pap && y.hasParams && rows.some(r => r.year === y.year - 1 && r.pap) && (
                <div>
                  <Button size="sm" variant="outline" className="rounded-xl gap-1 h-8" disabled={!!busy}
                    onClick={() => {
                      const reference = window.prompt(
                        `Übergangsregelung: Lohnsteuer ${y.year} nach dem PAP ${y.year - 1} berechnen, bis der PAP ${y.year} vorliegt.\n\n` +
                        'Nur freischalten, wenn das BMF das erlaubt hat. Fundstelle:',
                        y.year === 2027 ? 'BMF-Schreiben vom 04.12.2026 (IV C 5 - S 2361/00025/017/034)' : '',
                      );
                      if (reference != null) post(`trans-${y.year}`, { action: 'transition', year: y.year, papYear: y.year - 1, reference },
                        () => `Übergangsregelung ${y.year} freigeschaltet`);
                    }}>
                    Übergangsregelung freischalten (PAP {y.year - 1})
                  </Button>
                </div>
              )}

              {!y.hasParams && <p className="text-sm text-amber-800">Sozialversicherungs-Rechenwerte {y.year} fehlen – sie kommen mit einem Update.</p>}

              {y.provisional.length > 0 && (
                <div className={`rounded-xl p-3 text-sm ${y.confirmed ? 'bg-emerald-50 text-emerald-950' : 'bg-sky-50 text-sky-950'}`}>
                  <p className="font-bold">
                    {y.confirmed
                      ? `Vorläufige Werte bestätigt (${y.confirmed.by}, ${fmt(y.confirmed.at)})`
                      : 'Vorläufige Werte – vor dem Bestätigen mit der Verkündung abgleichen:'}
                  </p>
                  <ul className="list-disc pl-5 mt-1">{y.provisional.map(p => <li key={p.field}>{p.note}</li>)}</ul>
                  <div className="mt-2">
                    {y.confirmed ? (
                      <Button size="sm" variant="ghost" className="gap-1 h-8" disabled={!!busy}
                        onClick={() => post(`revoke-${y.year}`, { action: 'revoke', year: y.year }, () => `Bestätigung ${y.year} zurückgenommen`)}>
                        <Undo2 className="w-3.5 h-3.5" />Bestätigung zurücknehmen
                      </Button>
                    ) : (
                      <Button size="sm" className="gap-1 h-8 rounded-xl" disabled={!!busy}
                        onClick={() => window.confirm(
                          `Bestätigen Sie, dass alle oben genannten Werte für ${y.year} genau so verkündet wurden?\n\n` +
                          'Weicht ein Wert ab, bitte nicht bestätigen – dann ist ein Update der Software nötig.',
                        ) && post(`confirm-${y.year}`, { action: 'confirm', year: y.year }, () => `Werte ${y.year} bestätigt`)}>
                        <ShieldCheck className="w-3.5 h-3.5" />Werte sind verkündet – bestätigen
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {y.programs.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Nachgeladene PAP-Fassungen</p>
                  {y.programs.map(p => (
                    <div key={p.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <Badge variant={p.active ? 'default' : 'outline'}>{p.active ? 'aktiv' : 'inaktiv'}</Badge>
                      <span>Stand {p.stand ?? '—'} · {SOURCE[p.source] ?? p.source} am {fmt(p.createdAt)}</span>
                      <span className={passed(p.verification) ? 'text-emerald-700' : 'text-amber-700'}>· {verificationText(p.verification)}</span>
                      <Button size="sm" variant="ghost" className="h-7" disabled={!!busy}
                        onClick={() => (p.active || window.confirm('Diese Fassung für alle Abrechnungen dieses Jahres verwenden?'))
                          && post(`act-${p.id}`, { action: 'activate', id: p.id, active: !p.active }, () => (p.active ? 'Fassung deaktiviert' : 'Fassung freigegeben'))}>
                        {p.active ? 'Deaktivieren' : 'Freigeben'}
                      </Button>
                      {p.verification?.mismatches?.length ? (
                        <details className="w-full text-xs text-muted-foreground">
                          <summary>Abweichungen</summary>
                          {p.verification.mismatches.map(m => <div key={m}>{m}</div>)}
                        </details>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
