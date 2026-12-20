"use client";

/** Dauerpläne: wiederkehrende Einsätze je Objekt, offene Feiertagstermine. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarOff, Loader2, Pause, Pencil, Play, Plus, Repeat, Trash2, Users } from 'lucide-react';
import { Shell } from '@/components/layout/Shell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { PlanDialog } from '@/components/plans/PlanDialog';
import { dayLabel, planRequest, type Holiday, type Plan, type SiteRow, type WorkerRow } from '@/components/plans/shared';
import { useAuth } from '@/db/provider';
import { useQuery } from '@/db/use-query';
import { useServiceCatalog } from '@/hooks/use-service-catalog';
import { useToast } from '@/hooks/use-toast';
import { berlinDate } from '@/lib/employment';
import type { UserRole } from '@/lib/types';
import { STATES, addDays, rhythmLabel } from '@/lib/visit-plan-dates';

export default function VisitPlansPage() {
  const { userProfile } = useAuth();
  const { label } = useServiceCatalog();
  const { toast } = useToast();
  const [data, setData] = useState<{ plans: Plan[]; holidays: Holiday[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const companyId = userProfile?.companyId;
  const filters = companyId ? { company_id: companyId } : undefined;
  const { data: sitesRaw } = useQuery<SiteRow>({ table: 'job_sites', filters, orderBy: { column: 'name' }, enabled: !!companyId });
  const { data: usersRaw } = useQuery<WorkerRow>({ table: 'users', filters, orderBy: { column: 'name' }, enabled: !!companyId });
  const sites = useMemo(() => sitesRaw ?? [], [sitesRaw]);
  const workers = useMemo(() => (usersRaw ?? []).filter(u => u.role === 'WORKER' || u.role === 'LEADER'), [usersRaw]);
  const siteOf = (id: string) => sites.find(s => s.id === id);

  const load = useCallback(async () => {
    try {
      setData(await planRequest('GET'));
      setFailed(null);
    } catch (e) {
      setFailed(e instanceof Error ? e.message : 'Unbekannter Fehler');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, action: () => Promise<unknown>, title: string) => {
    setBusy(key);
    try {
      await action();
      toast({ title });
    } catch (e) {
      toast({ variant: 'destructive', title: 'Nicht möglich', description: e instanceof Error ? e.message : undefined });
    } finally {
      await load();
      setBusy(null);
    }
  };
  const toggle = (p: Plan) => run(p.id, () => planRequest('POST', { id: p.id, plan: { ...p, visits: undefined, isActive: !p.isActive } }),
    p.isActive ? 'Dauerplan pausiert' : 'Dauerplan läuft wieder');
  const remove = (p: Plan) => {
    if (!window.confirm(`Dauerplan für „${siteOf(p.siteId)?.name ?? 'Objekt'}“ beenden?\n\nGeplante Einsätze ab morgen werden entfernt. Begonnene, erledigte und von Hand geänderte Einsätze bleiben.`)) return;
    void run(p.id, () => planRequest('DELETE', { id: p.id }), 'Dauerplan beendet');
  };

  return (
    <Shell userRole={(userProfile?.role ?? 'WORKER') as UserRole} userName={userProfile?.name ?? ''}>
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-3xl font-black text-primary flex items-center gap-3"><Repeat className="w-7 h-7" /> Dauerplan</h1>
            <p className="text-muted-foreground mt-1">Wiederkehrende Einsätze. Sie erscheinen zwei Wochen im Voraus im Tourplan und in der App.</p>
          </div>
          <Button onClick={() => setEditing('new')} disabled={!sites.length} className="rounded-xl font-bold gap-2"><Plus className="w-4 h-4" /> Neuer Dauerplan</Button>
        </div>

        {failed && <p role="alert" className="text-red-700 flex items-center gap-2"><AlertTriangle className="w-4 h-4" />{failed} <button type="button" className="underline font-bold" onClick={() => void load()}>Erneut versuchen</button></p>}
        {!data && !failed && <Loader2 className="w-6 h-6 animate-spin text-primary" />}

        {!!data?.holidays.length && (
          <Card className="rounded-3xl border border-amber-300 bg-amber-50 shadow-md">
            <CardContent className="p-5 space-y-3">
              <div>
                <p className="font-black text-lg text-amber-900 flex items-center gap-2"><CalendarOff className="w-5 h-5" /> Termine an Feiertagen</p>
                <p className="text-sm text-amber-900/80">Dafür ist noch nichts geplant. Arbeit an Feiertagen ist nur in Ausnahmefällen erlaubt (§§ 9, 10 ArbZG).</p>
              </div>
              {data.holidays.map(h => {
                const plan = data.plans.find(p => p.id === h.planId);
                return (
                  <HolidayRow
                    key={`${h.planId}${h.date}`} holiday={h} site={siteOf(plan?.siteId ?? '')?.name ?? 'Objekt'} busy={busy === `${h.planId}${h.date}`}
                    onDecide={newDate => run(`${h.planId}${h.date}`, () => planRequest('POST', { id: h.planId, holiday: h.date, newDate }), newDate ? `Verlegt auf ${dayLabel(newDate)}` : 'Termin fällt aus')}
                  />
                );
              })}
            </CardContent>
          </Card>
        )}

        {data && !data.plans.length && (
          <Card className="rounded-3xl border-dashed"><CardContent className="p-8 text-center text-muted-foreground">
            Noch kein Dauerplan. Beginnen Sie mit einem oder zwei Objekten und prüfen Sie die Einsätze im Tourplan.
          </CardContent></Card>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {data?.plans.map(p => {
            const site = siteOf(p.siteId);
            const team = p.workerIds.map(id => workers.find(w => w.id === id)?.name).filter(Boolean);
            const ended = !!p.endDate && p.endDate < berlinDate();
            const unstaffed = p.visits.filter(v => v.workers === 0 && v.status === 'PENDING').length;
            return (
              <Card key={p.id} className={`rounded-3xl border-none shadow-md ${p.isActive && !ended ? '' : 'opacity-70'}`}>
                <CardContent className="p-5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-black text-lg truncate">{site?.name ?? 'Objekt'}</p>
                      <p className="text-sm text-muted-foreground truncate">{site?.address}</p>
                    </div>
                    <Badge variant={p.isActive && !ended ? 'default' : 'secondary'}>{ended ? 'beendet' : p.isActive ? 'läuft' : 'pausiert'}</Badge>
                  </div>
                  <p className="font-bold text-primary">{rhythmLabel(p)}</p>
                  <div className="text-sm space-y-1">
                    {p.serviceCodes.length > 0 && <p><span className="text-muted-foreground">Jeder Besuch:</span> {p.serviceCodes.map(c => label(c, site?.services)).join(', ')}</p>}
                    {p.monthlyCodes.length > 0 && <p><span className="text-muted-foreground">Einmal im Monat:</span> {p.monthlyCodes.map(c => label(c, site?.services)).join(', ')}</p>}
                    <p className="flex items-center gap-1.5"><Users className="w-4 h-4 text-muted-foreground" />{team.join(', ') || 'kein Team'}</p>
                    <p className="text-muted-foreground">Feiertage: {STATES[p.state]}{p.endDate && ` · bis ${new Date(`${p.endDate}T12:00:00Z`).toLocaleDateString('de-DE')}`}</p>
                  </div>
                  {unstaffed > 0 && <p className="text-sm text-amber-700 flex gap-1.5"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />{unstaffed} {unstaffed === 1 ? 'Einsatz' : 'Einsätze'} ohne Team – bitte den Dauerplan anpassen.</p>}
                  <p className="text-sm">
                    <span className="text-muted-foreground">Nächste: </span>
                    {p.visits.length ? p.visits.slice(0, 5).map(v => dayLabel(v.date)).join(' · ') : 'in den nächsten zwei Wochen nichts geplant'}
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button size="sm" variant="outline" className="rounded-xl gap-1.5" onClick={() => setEditing(p)} disabled={busy === p.id}><Pencil className="w-3.5 h-3.5" /> Ändern</Button>
                    {!ended && (
                      <Button size="sm" variant="outline" className="rounded-xl gap-1.5" onClick={() => void toggle(p)} disabled={busy === p.id}>
                        {p.isActive ? <><Pause className="w-3.5 h-3.5" /> Pausieren</> : <><Play className="w-3.5 h-3.5" /> Fortsetzen</>}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" className="rounded-xl gap-1.5 hover:text-red-600 ml-auto" onClick={() => remove(p)} disabled={busy === p.id}><Trash2 className="w-3.5 h-3.5" /> Beenden</Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>

      {editing && data && (
        <PlanDialog
          plan={editing === 'new' ? null : editing} plans={data.plans} sites={sites} workers={workers}
          onClose={() => setEditing(null)}
          onSaved={message => { setEditing(null); toast({ title: 'Dauerplan gespeichert', description: message }); void load(); }}
        />
      )}
    </Shell>
  );
}

function HolidayRow({ holiday, site, busy, onDecide }: { holiday: Holiday; site: string; busy: boolean; onDecide: (newDate: string | null) => void }) {
  const [date, setDate] = useState('');
  const today = berlinDate();
  return (
    <div className="rounded-2xl bg-white p-3 flex flex-wrap items-center gap-2">
      <div className="flex-1 min-w-[12rem]">
        <p className="font-bold">{site}</p>
        <p className="text-sm text-muted-foreground">{dayLabel(holiday.date)} · {holiday.name}</p>
      </div>
      <Input type="date" aria-label={`Neuer Termin für ${site}`} className="w-40 h-9" value={date} min={today} max={addDays(today, 60)} onChange={e => setDate(e.target.value)} />
      <Button size="sm" className="rounded-xl" disabled={busy || !date} onClick={() => onDecide(date)}>Verlegen</Button>
      <Button size="sm" variant="outline" className="rounded-xl" disabled={busy} onClick={() => onDecide(null)}>Fällt aus</Button>
      <Button size="sm" variant="ghost" className="rounded-xl" disabled={busy} onClick={() => onDecide(holiday.date)}>Trotzdem planen</Button>
    </div>
  );
}
