'use client';

/**
 * Stundenprüfung: zeigt, wo abgerechnete Stunden nicht (mehr) zur
 * Zeiterfassung passen, und übernimmt den Unterschied ins Arbeitszeitkonto.
 */
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { MONTHS, api, dmy, fmtHours } from '@/components/payroll/types';

interface Item {
  kind: 'ARCHIV' | 'LOHN' | 'FEHLT';
  periodStart: string;
  periodEnd: string;
  recorded: number;
  actual: number;
  open: number;
  reasons: string[];
}
interface Check { id: string; name: string; items: Item[]; hints: string[] }

const h = (m: number) => fmtHours(m).replace(' h', '');
const signed = (m: number) => `${m > 0 ? '+' : ''}${h(m)}`;
const sum = (items: Item[]) => items.reduce((s, i) => s + i.open, 0);

export function HoursCheckCard({ year, month, canManage, onChanged, refresh }: {
  year: number; month: number; canManage: boolean; onChanged: () => void; refresh?: unknown;
}) {
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [selected, setSelected] = useState<Check | null>(null);

  const load = useCallback(async () => {
    try {
      setChecks((await api<{ employees: Check[] }>({ action: 'hours_check' })).employees);
      setFailed(null);
    } catch (e: any) {
      setFailed(e.message);
    }
  }, []);
  useEffect(() => { load(); }, [load, refresh]);

  if (failed) return <p className="text-sm text-red-700 flex items-center gap-2"><AlertTriangle className="w-4 h-4" />Stundenprüfung nicht möglich: {failed}</p>;
  if (!checks) return null;
  if (!checks.length) {
    return (
      <p className="text-sm text-emerald-700 flex items-center gap-2">
        <CheckCircle2 className="w-4 h-4 shrink-0" />Stundenprüfung: Alle abgerechneten Stunden stimmen mit der Zeiterfassung überein.
      </p>
    );
  }

  return (
    <Card className="rounded-3xl border border-amber-300 bg-amber-50 shadow-md">
      <CardContent className="p-5 space-y-3">
        <div>
          <p className="font-black text-lg flex items-center gap-2 text-amber-900"><AlertTriangle className="w-5 h-5" />Stundenprüfung</p>
          <p className="text-sm text-amber-900/80">Bei diesen Beschäftigten passen die abgerechneten Stunden nicht zur Zeiterfassung.</p>
        </div>
        {checks.map(c => {
          const sure = c.items.filter(i => i.kind !== 'FEHLT');
          const missing = c.items.filter(i => i.kind === 'FEHLT');
          return (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-3">
              <div className="min-w-0">
                <p className="font-bold">{c.name}</p>
                <p className="text-sm text-muted-foreground">
                  {sure.length > 0 && <>Kontostand weicht um <b className="text-foreground tabular-nums">{signed(sum(sure))} Std.</b> ab</>}
                  {sure.length > 0 && missing.length > 0 && ' · '}
                  {missing.length > 0 && <>nicht abgerechnet: <b className="text-foreground tabular-nums">{h(sum(missing))} Std.</b></>}
                  {!c.items.length && c.hints[0]}
                </p>
              </div>
              {c.items.length > 0 && <Button size="sm" className="rounded-xl" onClick={() => setSelected(c)}>Ansehen{canManage ? ' und korrigieren' : ''}</Button>}
            </div>
          );
        })}
      </CardContent>
      {selected && (
        <CheckDialog
          key={selected.id} check={selected} year={year} month={month} canManage={canManage}
          onClose={() => setSelected(null)}
          onStale={load}
          onSaved={() => { setSelected(null); onChanged(); }}
        />
      )}
    </Card>
  );
}

function CheckDialog({ check, year, month, canManage, onClose, onSaved, onStale }: {
  check: Check; year: number; month: number; canManage: boolean; onClose: () => void; onSaved: () => void; onStale: () => void;
}) {
  const { toast } = useToast();
  // Nicht abgerechnete Zeiträume nie vorauswählen: sie könnten anders bezahlt worden sein.
  const [picked, setPicked] = useState(() => new Set(check.items.filter(i => i.kind !== 'FEHLT').map(i => i.periodStart)));
  const [busy, setBusy] = useState<'book' | 'done' | null>(null);
  const chosen = check.items.filter(i => picked.has(i.periodStart));
  const total = sum(chosen);

  const save = async (mode: 'book' | 'done') => {
    if (mode === 'done' && !window.confirm('Als erledigt markieren? Der Kontostand ändert sich dadurch nicht.')) return;
    setBusy(mode);
    try {
      const r = await api<{ minutes: number; year: number; month: number; balanceAfter: number | null }>({
        action: 'hours_check_book', employeeId: check.id, year, month, mode,
        items: chosen.map(i => ({ periodStart: i.periodStart, minutes: i.open })),
      });
      toast(r.balanceAfter != null
        ? { title: 'Kontostand korrigiert', description: `${check.name}: ${signed(r.minutes)} Std., neuer Stand vor ${MONTHS[r.month - 1]} ${r.year}: ${h(r.balanceAfter)} Std.` }
        : { title: 'Als erledigt markiert', description: check.name });
      onSaved();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht möglich', description: e.message });
      onStale();
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Stundenprüfung – {check.name}</DialogTitle>
          <DialogDescription>Stunden laut Abrechnung und laut heutiger Zeiterfassung, nach Fahrtabzug.</DialogDescription>
        </DialogHeader>
        {check.hints.map(t => (
          <p key={t} className="text-sm rounded-xl bg-amber-50 border border-amber-200 text-amber-900 p-3 flex gap-2"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />{t}</p>
        ))}
        <div className="divide-y">
          {check.items.map(i => (
            <label key={i.periodStart} className="flex gap-3 py-3 cursor-pointer">
              {canManage && (
                <Checkbox className="mt-1" checked={picked.has(i.periodStart)} onCheckedChange={v => setPicked(p => {
                  const n = new Set(p);
                  if (v === true) n.add(i.periodStart); else n.delete(i.periodStart);
                  return n;
                })} />
              )}
              <span className="flex-1 min-w-0">
                <span className="flex justify-between gap-3 font-bold">
                  <span>{dmy(i.periodStart)} – {dmy(i.periodEnd)}</span>
                  <span className="tabular-nums whitespace-nowrap">{signed(i.open)} Std.</span>
                </span>
                <span className="block text-sm text-muted-foreground tabular-nums">
                  {i.kind === 'FEHLT' ? 'nicht abgerechnet' : `abgerechnet ${h(i.recorded)}`} · Zeiterfassung {h(i.actual)}
                </span>
                {i.reasons.map(r => <span key={r} className="block text-sm">{r}</span>)}
              </span>
            </label>
          ))}
        </div>
        <div className="flex justify-between font-black text-lg border-t pt-3"><span>Korrektur</span><span className="tabular-nums">{signed(total)} Std.</span></div>
        {canManage && (
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={!!busy || !chosen.length} onClick={() => save('done')}>
              {busy === 'done' && <Loader2 className="w-4 h-4 animate-spin mr-2" />}Als erledigt markieren
            </Button>
            <Button disabled={!!busy || !chosen.length || total === 0} onClick={() => save('book')}>
              {busy === 'book' && <Loader2 className="w-4 h-4 animate-spin mr-2" />}Ins Arbeitszeitkonto buchen
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
