'use client';

/**
 * Leistungskatalog der Firma: Namen, Gruppen, Farben, Reihenfolge und
 * Sichtbarkeit. Gilt sofort für Web und Mitarbeiter-App.
 */
import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, ListChecks, Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ServiceIcon, SWATCHES, serviceColorClass } from '@/components/services/service-style';
import { refreshServiceCatalog } from '@/hooks/use-service-catalog';
import { useToast } from '@/hooks/use-toast';
import { CUSTOM_CATEGORY, SERVICE_COLORS, type CatalogItem, type ServiceColor } from '@/lib/services';

interface Usage { sites: number; visits: number }
/** `key` bleibt beim Umsortieren gleich; neue Zeilen haben noch keinen Code. */
interface Row { key: string; code: string | null; label: string; category: string; color: ServiceColor; hidden: boolean }

const toRow = (i: CatalogItem): Row => ({ key: i.code, code: i.code, label: i.label, category: i.category, color: i.color, hidden: i.hidden });
const strip = (rows: Row[]) => JSON.stringify(rows.map(({ key: _key, ...r }) => r));
let nextKey = 0;

export function ServiceCatalogCard() {
  const { toast } = useToast();
  const [version, setVersion] = useState<number | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [saved, setSaved] = useState('');
  const [usage, setUsage] = useState<Record<string, Usage>>({});
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newLabel, setNewLabel] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/services?usage=1');
      if (!res.ok) throw new Error();
      const data = await res.json();
      const next = (data.items as CatalogItem[]).map(toRow);
      setVersion(data.version);
      setRows(next);
      setSaved(strip(next));
      setUsage(data.usage ?? {});
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const dirty = version !== null && strip(rows) !== saved;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: { preventDefault(): void }) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const change = (key: string, patch: Partial<Row>) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...patch } : r)));
  const move = (index: number, by: number) => setRows(rs => {
    const next = [...rs];
    const [row] = next.splice(index, 1);
    next.splice(index + by, 0, row);
    return next;
  });
  const add = () => {
    const label = newLabel.trim();
    if (!label) return;
    if (rows.some(r => r.label.trim().toLowerCase() === label.toLowerCase())) {
      toast({ variant: 'destructive', title: 'Schon vorhanden', description: `„${label}“ steht bereits im Katalog.` });
      return;
    }
    setRows(rs => [...rs, { key: `neu-${nextKey++}`, code: null, label, category: CUSTOM_CATEGORY, color: 'violet', hidden: false }]);
    setNewLabel('');
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/services', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version, items: rows.map(({ key: _key, ...r }) => r) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? 'Speichern fehlgeschlagen');
      toast({ title: 'Leistungskatalog gespeichert', description: 'Die Mitarbeiter-App übernimmt die Änderungen beim nächsten Öffnen.' });
      refreshServiceCatalog();
      await load();
    } catch (e) {
      toast({ variant: 'destructive', title: 'Nicht gespeichert', description: e instanceof Error ? e.message : 'Unbekannter Fehler' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card id="leistungskatalog" className="rounded-3xl border-none shadow-lg scroll-mt-20">
      <CardContent className="p-5 sm:p-8 space-y-5">
        <div>
          <h3 className="font-black text-sm uppercase tracking-widest text-primary flex items-center gap-2">
            <ListChecks className="w-4 h-4" /> Leistungskatalog
          </h3>
          <p className="text-sm text-muted-foreground mt-1">
            Diese Leistungen stehen bei allen Objekten und in der Mitarbeiter-App. Ein neuer Name gilt auch für frühere Einsätze und
            Nachweise – für eine andere Arbeit bitte eine neue Leistung anlegen.
          </p>
        </div>

        {failed && (
          <p className="text-sm text-red-700">
            Der Katalog konnte nicht geladen werden. <button type="button" className="underline font-bold" onClick={() => void load()}>Erneut versuchen</button>
          </p>
        )}
        {version === null && !failed && <Loader2 className="w-5 h-5 animate-spin text-primary" />}

        {version !== null && (
          <>
            <ul className="divide-y border rounded-2xl overflow-hidden bg-white">
              {rows.map((row, index) => {
                const used = row.code ? usage[row.code] : undefined;
                return (
                  <li key={row.key} className={`flex flex-wrap sm:flex-nowrap items-center gap-2 p-2 sm:px-3 ${row.hidden ? 'bg-gray-50' : ''}`}>
                    <div className="flex shrink-0">
                      <Button type="button" variant="ghost" size="icon" className="h-8 w-7" aria-label={`${row.label} nach oben`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp className="w-4 h-4" /></Button>
                      <Button type="button" variant="ghost" size="icon" className="h-8 w-7" aria-label={`${row.label} nach unten`} disabled={index === rows.length - 1} onClick={() => move(index, 1)}><ArrowDown className="w-4 h-4" /></Button>
                    </div>
                    <ColorPicker row={row} onPick={color => change(row.key, { color })} />
                    <Input
                      aria-label="Name der Leistung" value={row.label} maxLength={60}
                      onChange={e => change(row.key, { label: e.target.value })}
                      className={`h-9 rounded-xl font-bold flex-1 min-w-[9rem] ${row.hidden ? 'text-muted-foreground' : ''}`}
                    />
                    <Input
                      aria-label={`Gruppe von ${row.label}`} value={row.category} maxLength={40} list="leistungsgruppen"
                      onChange={e => change(row.key, { category: e.target.value })}
                      className="h-9 rounded-xl flex-1 min-w-[10rem] sm:flex-none sm:w-40"
                    />
                    <span className="hidden md:block w-24 text-xs text-muted-foreground text-right shrink-0">
                      {used?.sites ? `${used.sites} ${used.sites === 1 ? 'Objekt' : 'Objekte'}` : used ? 'früher genutzt' : 'unbenutzt'}
                    </span>
                    <div className="flex shrink-0 ml-auto">
                      <Button
                        type="button" variant="ghost" size="icon" className="h-8 w-8" aria-pressed={row.hidden}
                        aria-label={row.hidden ? `${row.label} einblenden` : `${row.label} ausblenden`}
                        title={row.hidden ? 'Ausgeblendet – wird neuen Objekten nicht angeboten' : 'Sichtbar – klicken zum Ausblenden'}
                        onClick={() => change(row.key, { hidden: !row.hidden })}
                      >
                        {row.hidden ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4" />}
                      </Button>
                      <Button
                        type="button" variant="ghost" size="icon" className="h-8 w-8 hover:text-red-600" disabled={!!used}
                        aria-label={`${row.label} löschen`} title={used ? 'Wird verwendet – nur ausblenden möglich' : 'Löschen'}
                        onClick={() => setRows(rs => rs.filter(r => r.key !== row.key))}
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </li>
                );
              })}
              {!rows.length && <li className="p-4 text-sm text-muted-foreground">Noch keine Leistungen. Legen Sie unten die erste an.</li>}
            </ul>
            <datalist id="leistungsgruppen">{Array.from(new Set(rows.map(r => r.category).filter(Boolean))).map(c => <option key={c} value={c} />)}</datalist>

            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label="Neue Leistung" value={newLabel} maxLength={60} placeholder="Neue Leistung, z. B. Treppenhaus reinigen"
                onChange={e => setNewLabel(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
                className="h-10 rounded-xl flex-1 min-w-[12rem]"
              />
              <Button type="button" variant="outline" className="rounded-xl gap-1 font-bold" onClick={add} disabled={!newLabel.trim()}>
                <Plus className="w-4 h-4" /> Hinzufügen
              </Button>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3">
              {dirty && <p className="text-sm text-amber-700 font-bold mr-auto">Noch nicht gespeichert</p>}
              {dirty && <Button type="button" variant="ghost" className="rounded-xl" onClick={() => void load()} disabled={saving}>Verwerfen</Button>}
              <Button type="button" className="rounded-xl font-black gap-2" onClick={save} disabled={!dirty || saving}>
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Katalog speichern
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function ColorPicker({ row, onPick }: { row: Row; onPick: (color: ServiceColor) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`Farbe von ${row.label}: ${SWATCHES[row.color].name}`} className={`p-2 rounded-lg border shrink-0 ${serviceColorClass(row.color)}`}>
          <ServiceIcon code={row.code ?? ''} className="w-4 h-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-2 grid grid-cols-5 gap-2">
        {SERVICE_COLORS.map(c => (
          <button
            key={c} type="button" title={SWATCHES[c].name} aria-label={SWATCHES[c].name} aria-pressed={c === row.color}
            onClick={() => { onPick(c); setOpen(false); }}
            className={`w-8 h-8 rounded-full ${SWATCHES[c].className} ${c === row.color ? 'ring-2 ring-offset-2 ring-primary' : ''}`}
          />
        ))}
      </PopoverContent>
    </Popover>
  );
}
