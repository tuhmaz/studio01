"use client";

/**
 * Lohnabrechnung: alle Beschäftigungsarten (Vollzeit, Teilzeit, Midijob,
 * Minijob) je Kalendermonat – berechnen, prüfen, abschließen, Lohnzettel,
 * Lohnjournal für den Steuerberater und SEPA-Überweisung.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Archive, Calculator, CheckCircle2, ChevronLeft, ChevronRight, FileSpreadsheet,
  FileText, Info, Landmark, Loader2, Lock, Scale, Users, Wallet, XCircle,
} from 'lucide-react';
import { Shell } from '@/components/layout/Shell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/db/provider';
import { useToast } from '@/hooks/use-toast';
import { useCompanyBranding } from '@/hooks/use-company';
import { hasPermission } from '@/lib/permissions';
import { PdfPreviewDialog } from '@/components/reports/PdfPreviewDialog';
import { buildPayslipPdf, type PayslipPdf } from '@/lib/payroll/payslip-pdf';
import { buildQuittungPdf } from '@/lib/payroll/quittung-pdf';
import { PayslipDetailDialog } from '@/components/payroll/PayslipDetailDialog';
import { ContributionSummary } from '@/components/payroll/ContributionSummary';
import { HoursCheckCard } from '@/components/payroll/HoursCheckCard';
import { ZeitkontenCard } from '@/components/payroll/ZeitkontenCard';
import {
  CONTRACT_LABEL, MONTHS, api, current, dmy, eur, fmtHours,
  type Overview, type OverviewEmployee, type PayslipDetail,
} from '@/components/payroll/types';

type Group = 'ALL' | 'REGULAR' | 'MIDIJOB' | 'MINIJOB';

function berlinYearMonth() {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit' })
    .format(new Date()).split('-').map(Number);
  return { year: y, month: m };
}

function groupOf(e: OverviewEmployee): Exclude<Group, 'ALL'> {
  if (e.contractType === 'MINIJOB') return 'MINIJOB';
  if (e.contractType === 'MIDIJOB' || current(e).figures?.category === 'UEBERGANG') return 'MIDIJOB';
  return 'REGULAR';
}

function StatusBadge({ e }: { e: OverviewEmployee }) {
  if (e.draft && e.final) return <Badge className="bg-amber-500 hover:bg-amber-500">Korrektur V{e.draft.version}</Badge>;
  if (e.draft) return <Badge className="bg-amber-500 hover:bg-amber-500">Entwurf</Badge>;
  if (e.final) return <Badge className="bg-emerald-600 hover:bg-emerald-600"><Lock className="w-3 h-3 mr-1" />Abgeschlossen{e.final.version > 1 ? ` V${e.final.version}` : ''}</Badge>;
  return <Badge variant="outline">Offen</Badge>;
}

function WarningIcon({ e }: { e: OverviewEmployee }) {
  const w = current(e).figures?.warnings ?? [];
  const errors = w.filter(x => x.level === 'error').length;
  const warns = w.filter(x => x.level === 'warn').length;
  if (errors) return <span className="inline-flex items-center gap-1 text-red-700 text-xs font-bold" title={w.filter(x => x.level === 'error').map(x => x.text).join('\n')}><XCircle className="w-4 h-4" />{errors}</span>;
  if (warns) return <span className="inline-flex items-center gap-1 text-amber-700 text-xs font-bold" title={w.filter(x => x.level === 'warn').map(x => x.text).join('\n')}><AlertTriangle className="w-4 h-4" />{warns}</span>;
  return <CheckCircle2 className="w-4 h-4 text-emerald-600" />;
}

export default function PayrollPage() {
  const { userProfile } = useAuth();
  const { toast } = useToast();
  const branding = useCompanyBranding();
  const session = userProfile ? ({ role: userProfile.role } as any) : null;
  const canManage = hasPermission(session, 'payroll.manage');
  const canSettle = hasPermission(session, 'payroll.settle');

  const [{ year, month }, setPeriod] = useState(berlinYearMonth);
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [group, setGroup] = useState<Group>('ALL');
  const [selected, setSelected] = useState<OverviewEmployee | null>(null);
  const [pdf, setPdf] = useState<{ open: boolean; pdf: PayslipPdf | null; title: string; error?: string | null }>({ open: false, pdf: null, title: '' });
  const [legacy, setLegacy] = useState<any[] | null>(null);

  const load = useCallback(async () => {
    if (!userProfile) return;
    setLoading(true);
    try {
      const next = await api<Overview>({ action: 'overview', year, month });
      setData(next);
      // geöffnetes Detail mit frischen Daten weiterführen
      setSelected(sel => (sel ? next.employees.find(e => e.id === sel.id) ?? null : null));
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Fehler beim Laden', description: e.message });
    } finally {
      setLoading(false);
    }
  }, [userProfile, year, month, toast]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setLegacy(null); }, [year, month]);

  const shift = (d: number) => setPeriod(p => {
    const idx = p.year * 12 + (p.month - 1) + d;
    return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
  });

  const employees = useMemo(() => data?.employees ?? [], [data]);
  const visible = group === 'ALL' ? employees : employees.filter(e => groupOf(e) === group);
  const counts = useMemo(() => ({
    ALL: employees.length,
    REGULAR: employees.filter(e => groupOf(e) === 'REGULAR').length,
    MIDIJOB: employees.filter(e => groupOf(e) === 'MIDIJOB').length,
    MINIJOB: employees.filter(e => groupOf(e) === 'MINIJOB').length,
  }), [employees]);

  const totals = useMemo(() => {
    let gross = 0, payout = 0, cost = 0, finals = 0, drafts = 0, blocked = 0;
    for (const e of employees) {
      const { figures, state } = current(e);
      if (!figures) continue;
      gross += figures.gross; payout += figures.payout; cost += figures.gross + figures.employerTotal + figures.pkvZuschuss;
      if (state === 'FINAL') finals++;
      if (state === 'DRAFT') drafts++;
      if (figures.warnings.some(w => ['rate_missing', 'salary_missing', 'kk_missing', 'below_min_wage', 'plan_over_limit', 'plan_below_minimum'].includes(w.code))) blocked++;
    }
    return { gross, payout, cost, finals, drafts, blocked };
  }, [employees]);

  const calculateAll = async () => {
    setBusy('calc');
    try {
      const saved = await api<any[]>({ action: 'calculate', year, month });
      toast({ title: 'Berechnet', description: saved.length ? `${saved.length} Entwürfe gespeichert.` : 'Alle Abrechnungen sind bereits abgeschlossen.' });
      await load();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht berechnet', description: e.message });
    } finally { setBusy(null); }
  };

  const finalizeAll = async () => {
    const ids = employees.map(e => e.draft?.id).filter(Boolean) as string[];
    if (!ids.length) return;
    if (!window.confirm(`${ids.length} Abrechnung(en) abschließen? Abgeschlossene Abrechnungen sind unveränderlich; Änderungen danach nur per Korrektur.`)) return;
    setBusy('final');
    try {
      const r = await api<{ finalized: any[]; blocked: { name: string; reasons: string[] }[] }>({ action: 'finalize', ids });
      toast({
        title: `${r.finalized.length} abgeschlossen`,
        description: r.blocked.length ? `Nicht abgeschlossen: ${r.blocked.map(b => `${b.name} (${b.reasons[0]})`).join('; ')}` : undefined,
        variant: r.blocked.length ? 'destructive' : undefined,
      });
      await load();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Fehler', description: e.message });
    } finally { setBusy(null); }
  };

  const correctTransition = async () => {
    const n = data?.transitionCorrections?.length ?? 0;
    if (!n || !window.confirm(`${n} Abrechnung(en) mit dem PAP ${year} neu rechnen? Es entstehen Korrekturentwürfe; die abgeschlossenen Fassungen bleiben erhalten.`)) return;
    setBusy('transition');
    try {
      const created = await api<any[]>({ action: 'correct_transition', year, month });
      toast({ title: `${created.length} Korrekturentwürfe angelegt`, description: 'In den betroffenen Monaten prüfen und abschließen.' });
      await load();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht möglich', description: e.message });
    } finally { setBusy(null); }
  };

  const download = async (kind: 'journal' | 'sepa') => {
    setBusy(kind);
    try {
      const res = await fetch(`/api/payroll/export?kind=${kind}&year=${year}&month=${month}`);
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Export fehlgeschlagen');
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `${kind}.dat`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Export nicht möglich', description: e.message });
    } finally { setBusy(null); }
  };

  const showPdf = async (detail: PayslipDetail, kind: 'payslip' | 'quittung' = 'payslip') => {
    const title = `${kind === 'quittung' ? 'Quittung' : 'Lohnzettel'} ${detail.snapshot.employee.name} – ${MONTHS[month - 1]} ${year}`;
    setPdf({ open: true, title, pdf: null });
    try {
      setPdf({
        open: true, title,
        pdf: kind === 'quittung'
          ? await buildQuittungPdf(detail.snapshot, { status: detail.status, logoData: branding.branding?.logoData })
          : await buildPayslipPdf(detail.snapshot, {
            status: detail.status, version: detail.version, finalizedAt: detail.finalizedAt, logoData: branding.branding?.logoData,
          }),
      });
    } catch (e: any) {
      setPdf({ open: true, title, pdf: null, error: e.message });
    }
  };

  const loadLegacy = async () => {
    try { setLegacy(await api<any[]>({ action: 'legacy' })); }
    catch (e: any) { toast({ variant: 'destructive', title: 'Archiv nicht geladen', description: e.message }); }
  };

  const draftsCount = employees.filter(e => e.draft).length;

  return (
    <Shell userRole={userProfile?.role ?? 'ACCOUNTANT'} userName={userProfile?.name ?? ''}>
      <div className="space-y-6">
        {/* Kopf */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-4xl break-words hyphens-auto font-black tracking-tight text-primary uppercase flex items-center gap-3"><Wallet className="w-9 h-9" />Lohnabrechnung</h1>
            <p className="text-muted-foreground font-medium mt-1">
              Entgeltabrechnung für Vollzeit, Teilzeit, Midijob und Minijob · Lohnsteuer nach amtlichem PAP
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" className="h-11 w-11 rounded-xl" onClick={() => shift(-1)} aria-label="Vormonat"><ChevronLeft className="w-5 h-5" /></Button>
            <div className="h-11 min-w-[180px] rounded-xl border bg-white px-4 flex flex-col justify-center text-center">
              <span className="font-black leading-tight">{MONTHS[month - 1]} {year}</span>
              {data && <span className="text-[11px] text-muted-foreground leading-tight">Zeiten {dmy(data.workWindow.from)} – {dmy(data.workWindow.to)}</span>}
            </div>
            <Button variant="outline" size="icon" className="h-11 w-11 rounded-xl" onClick={() => shift(1)} aria-label="Folgemonat"><ChevronRight className="w-5 h-5" /></Button>
          </div>
        </div>

        {data?.unsupported && (
          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-900 flex gap-3">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div><p className="font-bold">Für {year} noch keine amtlichen Rechenwerte</p><p className="text-sm">{data.unsupported}</p></div>
          </div>
        )}

        {!data?.unsupported && data?.yearStatus && data.yearStatus.ready && !data.yearStatus.finalizable && (
          <div className="rounded-2xl border border-sky-300 bg-sky-50 p-4 text-sky-950 flex gap-3">
            <Info className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Vorläufige Rechenwerte {year} – Entwürfe ja, Abschluss noch nicht</p>
              <p className="text-sm">
                Einige Werte für {year} waren bei der Hinterlegung noch nicht endgültig verkündet. Sie können Entwürfe rechnen
                und prüfen; abschließen lässt sich die Abrechnung, sobald die Werte bestätigt sind:
              </p>
              <ul className="text-sm list-disc pl-5 mt-1">
                {data.yearStatus.provisional.map(p => <li key={p.field}>{p.note}</li>)}
              </ul>
            </div>
          </div>
        )}

        {data?.yearStatus?.transition ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 flex gap-3">
            <Info className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Übergangsregelung: Lohnsteuer {year} nach dem Programmablaufplan {data.yearStatus.transition.papYear}</p>
              <p>
                Der PAP {year} ist noch nicht veröffentlicht ({data.yearStatus.transition.reference}). Abrechnungen lassen sich normal
                rechnen und abschließen. Sobald das BMF den PAP {year} veröffentlicht, übernimmt ihn Hausmeister Pro automatisch;
                die bis dahin abgeschlossenen Monate werden dann hier zur Korrektur nach § 41c EStG angeboten.
              </p>
            </div>
          </div>
        ) : data?.yearStatus?.pap && (
          <p className="text-xs text-muted-foreground -mt-2">
            Lohnsteuer nach amtlichem Programmablaufplan {year} des BMF{data.yearStatus.pap.stand ? ` (Stand ${data.yearStatus.pap.stand})` : ''}.
          </p>
        )}

        {!!data?.transitionCorrections?.length && (
          <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950 space-y-2">
            <p className="font-bold">Lohnsteuer-Korrektur nach § 41c EStG ({data.transitionCorrections.length})</p>
            <p>
              Der PAP {year} liegt jetzt vor. Diese abgeschlossenen Abrechnungen wurden übergangsweise nach dem PAP
              {' '}{data.transitionCorrections[0].papYear} gerechnet:
              {' '}{data.transitionCorrections.map(c => `${c.name} (${MONTHS[c.month - 1]})`).join(', ')}.
              „Korrekturen anlegen“ rechnet sie neu (neue Version als Entwurf) – Unterschiede prüfen, dann abschließen.
            </p>
            {canManage && (
              <Button size="sm" className="rounded-xl" disabled={!!busy} onClick={correctTransition}>
                Korrekturen anlegen
              </Button>
            )}
          </div>
        )}

        {/* Kennzahlen */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          {[
            { label: 'Beschäftigte', value: String(employees.length), icon: Users },
            { label: 'Gesamtbrutto', value: eur(totals.gross), icon: Calculator },
            { label: 'Auszahlung', value: eur(totals.payout), icon: Wallet },
            { label: 'Personalkosten', value: eur(totals.cost), icon: Scale },
            { label: 'Abgeschlossen', value: `${totals.finals} / ${employees.length}`, icon: Lock },
          ].map(k => (
            <Card key={k.label} className="rounded-2xl border-none shadow-md">
              <CardContent className="p-4">
                <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground flex items-center gap-1.5"><k.icon className="w-3.5 h-3.5" />{k.label}</p>
                <p className="text-xl font-black mt-1 tabular-nums">{k.value}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Aktionen */}
        <div className="flex flex-wrap gap-2">
          {canManage && (
            <Button className="rounded-xl font-bold gap-2" onClick={calculateAll} disabled={!!busy || !!data?.unsupported}>
              {busy === 'calc' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Calculator className="w-4 h-4" />} Monat berechnen
            </Button>
          )}
          {canSettle && (
            <Button className="rounded-xl font-bold gap-2 bg-emerald-600 hover:bg-emerald-700" onClick={finalizeAll} disabled={!!busy || !draftsCount}>
              {busy === 'final' ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Entwürfe abschließen ({draftsCount})
            </Button>
          )}
          <Button variant="outline" className="rounded-xl gap-2" onClick={() => download('journal')} disabled={!!busy || !totals.finals}>
            {busy === 'journal' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />} Lohnjournal (CSV)
          </Button>
          {canSettle && (
            <Button variant="outline" className="rounded-xl gap-2" onClick={() => download('sepa')} disabled={!!busy || !totals.finals}>
              {busy === 'sepa' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Landmark className="w-4 h-4" />} SEPA-Überweisung (XML)
            </Button>
          )}
        </div>
        {totals.blocked > 0 && (
          <p className="text-sm text-red-700 flex items-center gap-2"><XCircle className="w-4 h-4" />
            {totals.blocked} Abrechnung(en) können wegen fehlender Pflichtdaten oder Mindestlohn-Verstoß nicht abgeschlossen werden – Details per Klick auf die Zeile.
          </p>
        )}

        {/* Liste */}
        <Card className="rounded-3xl border-none shadow-lg overflow-hidden">
          <div className="p-4 border-b">
            <Tabs value={group} onValueChange={v => setGroup(v as Group)}>
              <TabsList className="rounded-xl">
                <TabsTrigger value="ALL" className="font-bold">Alle ({counts.ALL})</TabsTrigger>
                <TabsTrigger value="REGULAR" className="font-bold">Voll-/Teilzeit ({counts.REGULAR})</TabsTrigger>
                <TabsTrigger value="MIDIJOB" className="font-bold">Midijob ({counts.MIDIJOB})</TabsTrigger>
                <TabsTrigger value="MINIJOB" className="font-bold">Minijob ({counts.MINIJOB})</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          {loading ? (
            <div className="py-20 flex justify-center"><Loader2 className="w-7 h-7 animate-spin text-primary" /></div>
          ) : !visible.length ? (
            <div className="py-16 text-center text-muted-foreground">Keine Beschäftigten in diesem Monat.</div>
          ) : (<>
            {/* Handy: Karten statt Tabelle */}
            <div className="md:hidden divide-y">
              {visible.map(e => {
                const f = current(e).figures;
                const tax = f ? f.abzuege.lohnsteuer + f.abzuege.soli + f.abzuege.kirchensteuer : 0;
                const sv = f ? f.abzuege.kv + f.abzuege.pv + f.abzuege.rv + f.abzuege.av : 0;
                const pm = (e.draft ?? e.final)?.paymentMethod ?? e.paymentMethod;
                return (
                  <button key={e.id} type="button" onClick={() => setSelected(e)}
                    className="w-full text-left p-4 active:bg-primary/5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold truncate">{e.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {CONTRACT_LABEL[e.contractType]} · {e.payType === 'MONTHLY' ? 'Gehalt' : 'Stundenlohn'}
                          {pm === 'BAR' ? ' · bar' : pm === 'GEMISCHT' ? ' · Überweisung + bar' : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0"><WarningIcon e={e} /><StatusBadge e={e} /></div>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-sm">
                      <div><div className="text-[10px] uppercase font-bold text-muted-foreground">Stunden</div>
                        <div className="tabular-nums">{f ? fmtHours(f.hours.paid) : '—'}</div>
                        {f?.hours.usesZeitkonto && f.hours.zeitkontoAfter !== 0 && <div className="text-[11px] text-amber-700">Konto {fmtHours(f.hours.zeitkontoAfter)}</div>}
                      </div>
                      <div><div className="text-[10px] uppercase font-bold text-muted-foreground">Brutto</div>
                        <div className="tabular-nums font-bold">{f ? eur(f.gross) : '—'}</div></div>
                      <div className="text-right"><div className="text-[10px] uppercase font-bold text-muted-foreground">Auszahlung</div>
                        <div className="tabular-nums font-black">{f ? eur(f.payout) : '—'}</div></div>
                    </div>
                    {f && (
                      <div className="text-xs text-red-700 tabular-nums">
                        Steuern {f.category === 'MINIJOB' ? 'pauschal' : eur(tax)} · SV {eur(sv)}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="overflow-x-auto hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Mitarbeiter</TableHead>
                    <TableHead className="text-right">Stunden</TableHead>
                    <TableHead className="text-right">Brutto</TableHead>
                    <TableHead className="text-right">Steuern</TableHead>
                    <TableHead className="text-right">SV (AN)</TableHead>
                    <TableHead className="text-right">Auszahlung</TableHead>
                    <TableHead className="text-right hidden xl:table-cell">AG-Abgaben</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-center">Prüfung</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map(e => {
                    const f = current(e).figures;
                    const tax = f ? f.abzuege.lohnsteuer + f.abzuege.soli + f.abzuege.kirchensteuer : 0;
                    const sv = f ? f.abzuege.kv + f.abzuege.pv + f.abzuege.rv + f.abzuege.av : 0;
                    return (
                      <TableRow key={e.id} className="cursor-pointer hover:bg-primary/5" onClick={() => setSelected(e)}>
                        <TableCell>
                          <div className="font-bold">{e.name}</div>
                          <div className="text-xs text-muted-foreground flex flex-wrap gap-x-2">
                            {e.personalNr && <span>Nr. {e.personalNr}</span>}
                            <span>{CONTRACT_LABEL[e.contractType]}{f?.category === 'UEBERGANG' && e.contractType !== 'MIDIJOB' ? ' · Übergangsbereich' : ''}</span>
                            <span>{e.payType === 'MONTHLY' ? 'Gehalt' : 'Stundenlohn'}</span>
                            {(() => {
                              const pm = (e.draft ?? e.final)?.paymentMethod ?? e.paymentMethod;
                              return pm === 'BAR' ? <span>bar</span> : pm === 'GEMISCHT' ? <span>Überweisung + bar</span> : null;
                            })()}
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {f ? fmtHours(f.hours.paid) : '—'}
                          {f?.hours.usesZeitkonto && f.hours.zeitkontoAfter !== 0 && (
                            <div className="text-[11px] text-amber-700" title="Arbeitszeitkonto nach dieser Abrechnung">Konto {fmtHours(f.hours.zeitkontoAfter)}</div>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums font-bold">{f ? eur(f.gross) : '—'}</TableCell>
                        <TableCell className="text-right tabular-nums text-red-700">{f ? (f.category === 'MINIJOB' ? 'pauschal' : eur(tax)) : '—'}</TableCell>
                        <TableCell className="text-right tabular-nums text-red-700">{f ? eur(sv) : '—'}</TableCell>
                        <TableCell className="text-right tabular-nums font-black">{f ? eur(f.payout) : '—'}</TableCell>
                        <TableCell className="text-right tabular-nums hidden xl:table-cell text-muted-foreground">{f ? eur(f.employerTotal) : '—'}</TableCell>
                        <TableCell><StatusBadge e={e} /></TableCell>
                        <TableCell className="text-center"><WarningIcon e={e} /></TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </>)}
        </Card>

        {data && <HoursCheckCard year={year} month={month} canManage={canManage} onChanged={load} refresh={data} />}

        {data && !data.unsupported && (
          <ZeitkontenCard year={year} month={month} canManage={canManage} onChanged={load} refresh={data} />
        )}

        <ContributionSummary employees={employees} />

        {/* Hinweise */}
        <Card className="rounded-3xl border-none shadow-md bg-muted/30">
          <CardContent className="p-5 text-sm text-muted-foreground space-y-2">
            <p className="flex gap-2"><Info className="w-4 h-4 shrink-0 mt-0.5 text-primary" />
              <span><b className="text-foreground">So wird gerechnet:</b> Lohnsteuer, Solidaritätszuschlag und Kirchensteuer nach dem amtlichen
              Programmablaufplan des BMF; Sozialversicherung mit den Rechengrößen {year} (Beitragsbemessungsgrenzen, Übergangsbereich mit Faktor F,
              Minijob-Pauschalen, PV-Kinderstaffel). Stundenlöhne aus der genehmigten Zeiterfassung vom 21. des Vormonats bis zum 20.</span></p>
            <p className="flex gap-2"><Lock className="w-4 h-4 shrink-0 mt-0.5 text-primary" />
              <span><b className="text-foreground">Minijob:</b> Stunden über der Minijob-Grenze{data?.yearStatus?.minijobGrenze ? ` (${data.yearStatus.minijobGrenze} €)` : ''} werden nicht bar ausgezahlt, sondern ins Arbeitszeitkonto
              übertragen und in schwächeren Monaten vergütet (schriftliche Vereinbarung nötig, Ausgleich innerhalb von 12 Monaten).</span></p>
            <p className="flex gap-2"><FileText className="w-4 h-4 shrink-0 mt-0.5 text-primary" />
              <span><b className="text-foreground">Meldungen:</b> SV-Meldungen (DEÜV), Beitragsnachweise und Lohnsteuer-Anmeldung übermittelt Ihr
              Steuerberater mit zertifizierter Software – dafür das Lohnjournal exportieren.</span></p>
          </CardContent>
        </Card>

        {data && data.legacyCount > 0 && (
          <Card className="rounded-3xl border-none shadow-md">
            <CardContent className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <p className="font-bold flex items-center gap-2"><Archive className="w-4 h-4" />Archiv: frühere Minijob-Aufteilungen ({data.legacyCount})</p>
                {!legacy && <Button variant="outline" size="sm" className="rounded-xl" onClick={loadLegacy}>Anzeigen</Button>}
              </div>
              {legacy && (
                <div className="overflow-x-auto max-h-80">
                  <Table>
                    <TableHeader><TableRow>
                      <TableHead>Zeitraum</TableHead><TableHead>Mitarbeiter</TableHead>
                      <TableHead className="text-right">Minijob</TableHead><TableHead className="text-right">Bar</TableHead>
                      <TableHead className="text-right">Übertrag damals</TableHead><TableHead className="text-right">Übertrag neu berechnet</TableHead><TableHead>Status</TableHead>
                    </TableRow></TableHeader>
                    <TableBody>
                      {legacy.map(r => (
                        <TableRow key={r.id}>
                          <TableCell>{dmy(r.period_start)} – {dmy(r.period_end)}</TableCell>
                          <TableCell>{r.employee_name}</TableCell>
                          <TableCell className="text-right tabular-nums">{eur(Number(r.minijob_amount))}</TableCell>
                          <TableCell className="text-right tabular-nums">{eur(Number(r.cash_amount))}</TableCell>
                          <TableCell className="text-right tabular-nums">{fmtHours(Number(r.rollover_minutes))}</TableCell>
                          <TableCell className={`text-right tabular-nums font-bold ${r.correct_rollover_minutes != null && Number(r.correct_rollover_minutes) !== Number(r.rollover_minutes) ? 'text-amber-700' : ''}`}>
                            {r.correct_rollover_minutes == null ? '—' : fmtHours(Number(r.correct_rollover_minutes))}
                          </TableCell>
                          <TableCell>{r.status === 'SETTLED' ? 'abgerechnet' : 'Entwurf'}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
              <p className="text-xs text-muted-foreground">Nur zur Ansicht. „Übertrag damals“ ist der Stand am Tag der Abrechnung; er wurde als Anfangsbestand ins Arbeitszeitkonto übernommen. „Neu berechnet“ rechnet mit der heutigen Zeiterfassung – Unterschiede lassen sich oben unter „Stundenprüfung“ übernehmen.</p>
            </CardContent>
          </Card>
        )}
      </div>

      <PayslipDetailDialog
        employee={selected}
        year={year}
        month={month}
        canManage={canManage}
        canSettle={canSettle}
        onClose={() => setSelected(null)}
        onChanged={load}
        onPdf={showPdf}
      />
      <PdfPreviewDialog
        open={pdf.open}
        onOpenChange={o => setPdf(p => ({ ...p, open: o }))}
        pdf={pdf.pdf}
        title={pdf.title}
        error={pdf.error}
      />
    </Shell>
  );
}

