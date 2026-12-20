'use client';

/** Dauerplan anlegen oder ändern, mit Vorschau der nächsten Termine. */
import { useMemo, useState } from 'react';
import { AlertTriangle, CalendarOff, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ServiceIcon, serviceColorClass } from '@/components/services/service-style';
import { useServiceCatalog } from '@/hooks/use-service-catalog';
import { normalizeMonth, GERMAN_MONTHS } from '@/ai/flows/parse-excel-plan-shared';
import { berlinDate, isEmployedOn } from '@/lib/employment';
import { SYSTEM_CODES, type SiteService } from '@/lib/services';
import { STATES, WEEKDAYS, addDays, holidayName, isDate, occurrences, suggestState, type State } from '@/lib/visit-plan-dates';
import { dayLabel, planRequest, type Plan, type SiteRow, type WorkerRow } from '@/components/plans/shared';

type Mode = 'each' | 'monthly' | 'none';

export function PlanDialog({ plan, plans, sites, workers, onClose, onSaved }: {
  plan: Plan | null; plans: Plan[]; sites: SiteRow[]; workers: WorkerRow[]; onClose: () => void; onSaved: (message: string) => void;
}) {
  const { item, label } = useServiceCatalog();
  const today = berlinDate();
  const [siteId, setSiteId] = useState(plan?.siteId ?? '');
  const [weekdays, setWeekdays] = useState<number[]>(plan?.weekdays ?? []);
  const [intervalWeeks, setInterval] = useState(String(plan?.intervalWeeks ?? 1));
  const [startDate, setStartDate] = useState(plan?.startDate ?? addDays(today, 1));
  const [endDate, setEndDate] = useState(plan?.endDate ?? '');
  const [team, setTeam] = useState<string[]>(plan?.workerIds ?? []);
  const [modes, setModes] = useState<Record<string, Mode>>(() => Object.fromEntries([
    ...(plan?.serviceCodes ?? []).map(c => [c, 'each'] as const), ...(plan?.monthlyCodes ?? []).map(c => [c, 'monthly'] as const),
  ]));
  const [state, setState] = useState<State | ''>(plan?.state ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const site = sites.find(s => s.id === siteId);
  const services = useMemo(() => Object.entries((site?.services ?? {}) as Record<string, SiteService>)
    .filter(([code, s]) => s?.isActive && !SYSTEM_CODES.has(code)), [site]);
  const otherPlans = plans.filter(p => p.siteId === siteId && p.id !== plan?.id).length;

  const chooseSite = (id: string) => {
    setSiteId(id);
    setModes({});
    setState(plans.find(p => p.siteId === id)?.state ?? suggestState(sites.find(s => s.id === id)?.postal_code) ?? '');
  };

  const preview = useMemo(() => {
    if (!weekdays.length || !isDate(startDate) || (endDate && !isDate(endDate))) return [];
    const from = startDate > today ? startDate : today;
    return occurrences({ weekdays, intervalWeeks: Number(intervalWeeks), startDate, endDate: endDate || null }, from, addDays(from, 70))
      .slice(0, 6).map(date => ({ date, holiday: state ? holidayName(date, state) : null }));
  }, [weekdays, intervalWeeks, startDate, endDate, state, today]);

  const chosen = (mode: Mode) => services.filter(([c]) => modes[c] === mode).map(([c]) => c);
  const missing = !siteId ? 'Objekt wählen' : !weekdays.length ? 'Wochentag wählen' : !chosen('each').length && !chosen('monthly').length ? 'Leistung wählen'
    : !team.length ? 'Team wählen' : !state ? 'Bundesland wählen' : null;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await planRequest<{ sync: { created: number } }>('POST', {
        id: plan?.id,
        plan: {
          siteId, weekdays, intervalWeeks: Number(intervalWeeks), startDate, endDate: endDate || null, workerIds: team,
          serviceCodes: chosen('each'), monthlyCodes: chosen('monthly'), state, isActive: plan?.isActive ?? true,
        },
      });
      onSaved(res.sync.created ? `${res.sync.created} Einsätze angelegt.` : 'Die nächsten Einsätze folgen automatisch.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unbekannter Fehler');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{plan ? 'Dauerplan ändern' : 'Neuer Dauerplan'}</DialogTitle>
          <DialogDescription>
            {plan ? 'Änderungen gelten ab morgen. Von Hand geänderte oder begonnene Einsätze bleiben, wie sie sind.' : 'Die Einsätze erscheinen automatisch zwei Wochen im Voraus im Tourplan und in der App.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="space-y-1.5">
            <Label htmlFor="plan-site">Objekt</Label>
            <Select value={siteId} onValueChange={chooseSite} disabled={!!plan}>
              <SelectTrigger id="plan-site"><SelectValue placeholder="Objekt auswählen…" /></SelectTrigger>
              <SelectContent>
                {sites.map(s => <SelectItem key={s.id} value={s.id}>{[s.name, s.address].filter(Boolean).join(' – ')}</SelectItem>)}
              </SelectContent>
            </Select>
            {otherPlans > 0 && <p className="text-sm text-amber-700">Für dieses Objekt gibt es schon {otherPlans === 1 ? 'einen Dauerplan' : `${otherPlans} Dauerpläne`}. An gemeinsamen Tagen entstehen zwei Einsätze.</p>}
          </div>

          <div className="space-y-1.5">
            <Label>Wochentage</Label>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Wochentage">
              {WEEKDAYS.map((name, i) => {
                const on = weekdays.includes(i + 1);
                return (
                  <button
                    key={name} type="button" aria-pressed={on}
                    onClick={() => setWeekdays(w => (on ? w.filter(d => d !== i + 1) : [...w, i + 1].sort()))}
                    className={`h-10 w-11 rounded-xl border text-sm font-bold transition-colors ${on ? 'bg-primary text-white border-primary' : 'bg-white hover:bg-muted'}`}
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="plan-interval">Rhythmus</Label>
              <Select value={intervalWeeks} onValueChange={setInterval}>
                <SelectTrigger id="plan-interval"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">jede Woche</SelectItem><SelectItem value="2">alle 2 Wochen</SelectItem><SelectItem value="4">alle 4 Wochen</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5"><Label htmlFor="plan-start">Beginn</Label><Input id="plan-start" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="plan-end">Ende (optional)</Label><Input id="plan-end" type="date" value={endDate} min={startDate} onChange={e => setEndDate(e.target.value)} /></div>
          </div>

          {site && (
            <div className="space-y-1.5">
              <Label>Leistungen</Label>
              {!services.length && <p className="text-sm text-amber-700">An diesem Objekt ist keine Leistung aktiv. Bitte zuerst unter Objekte → Leistungen &amp; Monate eintragen.</p>}
              <ul className="divide-y rounded-2xl border bg-white">
                {services.map(([code, s]) => {
                  const months = GERMAN_MONTHS.filter(m => (s.months ?? []).some(x => normalizeMonth(x) === m)).map(m => m.trim().replace('.', ''));
                  return (
                    <li key={code} className="flex flex-wrap items-center gap-2 p-2.5">
                      <span className={`p-1.5 rounded-lg border ${serviceColorClass(item(code)?.color)}`}><ServiceIcon code={code} className="w-4 h-4" /></span>
                      <span className="flex-1 min-w-[9rem]">
                        <span className="block text-sm font-bold">{label(code, site.services as Record<string, SiteService>)}</span>
                        <span className={`block text-xs ${months.length ? 'text-muted-foreground' : 'text-amber-700'}`}>
                          {months.length === 12 ? 'ganzjährig' : months.length ? months.join(', ') : 'keine Monate eingetragen – wird nicht geplant'}
                        </span>
                      </span>
                      <Select value={modes[code] ?? 'none'} onValueChange={v => setModes(m => ({ ...m, [code]: v as Mode }))}>
                        <SelectTrigger className="w-full sm:w-52" aria-label={`Häufigkeit von ${label(code, site.services as Record<string, SiteService>)}`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">nicht in diesem Plan</SelectItem>
                          <SelectItem value="each">bei jedem Besuch</SelectItem>
                          <SelectItem value="monthly">einmal im Monat</SelectItem>
                        </SelectContent>
                      </Select>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="space-y-1.5">
            <Label>Team</Label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 rounded-2xl border bg-white p-2 max-h-48 overflow-y-auto">
              {workers.filter(w => team.includes(w.id) || isEmployedOn(w, startDate > today ? startDate : today)).map(w => (
                <label key={w.id} className="flex items-center gap-2 p-1.5 text-sm cursor-pointer">
                  <Checkbox checked={team.includes(w.id)} onCheckedChange={v => setTeam(t => (v === true ? [...t, w.id] : t.filter(x => x !== w.id)))} />
                  {w.name}{w.role === 'LEADER' && <span className="text-xs text-muted-foreground">Teamleiter</span>}
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="plan-state">Bundesland des Objekts (Feiertage)</Label>
            <Select value={state} onValueChange={v => setState(v as State)}>
              <SelectTrigger id="plan-state"><SelectValue placeholder="Bitte wählen…" /></SelectTrigger>
              <SelectContent>{Object.entries(STATES).map(([k, name]) => <SelectItem key={k} value={k}>{name}</SelectItem>)}</SelectContent>
            </Select>
          </div>

          {preview.length > 0 && (
            <div className="rounded-2xl bg-muted/50 p-3">
              <p className="text-sm font-bold mb-2">Nächste Termine</p>
              <ul className="flex flex-wrap gap-1.5">
                {preview.map(p => (
                  <li key={p.date} className={`text-xs font-bold rounded-full border px-2.5 py-1 flex items-center gap-1 ${p.holiday ? 'bg-amber-50 border-amber-300 text-amber-900' : 'bg-white'}`}>
                    {p.holiday && <CalendarOff className="w-3 h-3" />}{dayLabel(p.date)}{p.holiday && ` · ${p.holiday}`}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-red-700 flex gap-2"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />{error}</p>}
        </div>

        <DialogFooter className="gap-2 items-center">
          {missing && <span className="text-sm text-muted-foreground sm:mr-auto">Noch offen: {missing}</span>}
          <Button variant="outline" onClick={onClose}>Abbrechen</Button>
          <Button onClick={save} disabled={busy || !!missing}>{busy && <Loader2 className="w-4 h-4 animate-spin mr-2" />}{plan ? 'Speichern' : 'Dauerplan anlegen'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
