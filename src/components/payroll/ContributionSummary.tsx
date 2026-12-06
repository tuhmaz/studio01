'use client';

/**
 * Summen je Empfänger zur Kontrolle der Meldungen des Steuerberaters:
 * Beitragsnachweise je Krankenkasse bzw. Minijob-Zentrale, Lohnsteuer-Anmeldung.
 */
import { Building2, Landmark } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { current, eur, type OverviewEmployee } from './types';

interface Totals { label: string; kv: number; pv: number; rv: number; av: number; umlagen: number; pauschsteuer: number; total: number; people: number }

export function ContributionSummary({ employees }: { employees: OverviewEmployee[] }) {
  const byStelle = new Map<string, Totals>();
  let lst = 0, soli = 0, kist = 0, people = 0;
  for (const e of employees) {
    const f = current(e).figures;
    if (!f || f.gross <= 0) continue;
    const key = f.category === 'MINIJOB' ? 'Minijob-Zentrale' : f.einzugsstelle || '—';
    const t = byStelle.get(key) ?? { label: key, kv: 0, pv: 0, rv: 0, av: 0, umlagen: 0, pauschsteuer: 0, total: 0, people: 0 };
    t.kv += f.abzuege.kv + f.arbeitgeber.kv;
    t.pv += f.abzuege.pv + f.arbeitgeber.pv;
    t.rv += f.abzuege.rv + f.arbeitgeber.rv;
    t.av += f.abzuege.av + f.arbeitgeber.av;
    t.umlagen += f.arbeitgeber.u1 + f.arbeitgeber.u2 + f.arbeitgeber.insolvenzgeld;
    t.pauschsteuer += f.arbeitgeber.pauschsteuer;
    t.people += 1;
    t.total = t.kv + t.pv + t.rv + t.av + t.umlagen + t.pauschsteuer;
    byStelle.set(key, t);
    lst += f.abzuege.lohnsteuer; soli += f.abzuege.soli; kist += f.abzuege.kirchensteuer;
    if (f.category !== 'MINIJOB') people += 1;
  }
  const rows = Array.from(byStelle.values()).sort((a, b) => b.total - a.total);
  if (!rows.length) return null;

  return (
    <Card className="rounded-3xl border-none shadow-lg">
      <CardContent className="p-6 space-y-4">
        <div>
          <h3 className="font-black text-lg">Abgaben je Empfänger</h3>
          <p className="text-sm text-muted-foreground">
            Kontrollsummen für Beitragsnachweise und Lohnsteuer-Anmeldung des Monats (Arbeitnehmer- + Arbeitgeberanteile).
            Die Meldungen selbst übermittelt Ihr Steuerberater mit zertifizierter Software.
          </p>
        </div>
        {/* Handy: eine Karte je Einzugsstelle */}
        <div className="md:hidden space-y-3">
          {rows.map(r => (
            <div key={r.label} className="rounded-2xl border p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="font-bold min-w-0">{r.label}<span className="block text-xs text-muted-foreground font-normal">{r.people} Beschäftigte</span></div>
                <div className="font-black tabular-nums shrink-0">{eur(r.total)}</div>
              </div>
              <div className="grid grid-cols-3 gap-x-3 gap-y-1 mt-2 text-xs tabular-nums">
                {([['KV', r.kv], ['PV', r.pv], ['RV', r.rv], ['AV', r.av], ['Umlagen', r.umlagen], ['Pauschst.', r.pauschsteuer]] as const).map(([l, v]) => (
                  <div key={l}><span className="text-muted-foreground">{l}</span> <b>{eur(v)}</b></div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="overflow-x-auto hidden md:block">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-widest text-muted-foreground border-b">
                <th className="py-2 pr-3">Einzugsstelle</th>
                <th className="py-2 px-2 text-right">KV</th>
                <th className="py-2 px-2 text-right">PV</th>
                <th className="py-2 px-2 text-right">RV</th>
                <th className="py-2 px-2 text-right">AV</th>
                <th className="py-2 px-2 text-right">Umlagen</th>
                <th className="py-2 px-2 text-right">Pauschsteuer</th>
                <th className="py-2 pl-2 text-right">Summe</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.label} className="border-b last:border-0">
                  <td className="py-2 pr-3 font-bold"><span className="inline-flex items-center gap-2"><Building2 className="w-4 h-4 text-muted-foreground" />{r.label}</span>
                    <span className="block text-xs text-muted-foreground font-normal">{r.people} Beschäftigte</span></td>
                  <td className="py-2 px-2 text-right tabular-nums">{eur(r.kv)}</td>
                  <td className="py-2 px-2 text-right tabular-nums">{eur(r.pv)}</td>
                  <td className="py-2 px-2 text-right tabular-nums">{eur(r.rv)}</td>
                  <td className="py-2 px-2 text-right tabular-nums">{eur(r.av)}</td>
                  <td className="py-2 px-2 text-right tabular-nums">{eur(r.umlagen)}</td>
                  <td className="py-2 px-2 text-right tabular-nums">{eur(r.pauschsteuer)}</td>
                  <td className="py-2 pl-2 text-right tabular-nums font-black">{eur(r.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {people > 0 && (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-2xl bg-muted/40 px-4 py-3 text-sm">
            <span className="font-bold inline-flex items-center gap-2"><Landmark className="w-4 h-4" />Finanzamt (Lohnsteuer-Anmeldung)</span>
            <span>Lohnsteuer <b className="tabular-nums">{eur(lst)}</b></span>
            <span>Soli <b className="tabular-nums">{eur(soli)}</b></span>
            <span>Kirchensteuer <b className="tabular-nums">{eur(kist)}</b></span>
            <span className="ml-auto font-black tabular-nums">{eur(lst + soli + kist)}</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
