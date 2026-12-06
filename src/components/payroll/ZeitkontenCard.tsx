'use client';

/**
 * Arbeitszeitkonten im Abrechnungsmonat: Stand vorher, gearbeitet, ausgezahlt,
 * Stand nachher – je Mitarbeiter mit Arbeitszeitkonto.
 *
 *  - „Auszahlung festlegen“: Stunden, die in diesem Monat bezahlt werden;
 *    der Rest bleibt auf dem Konto (Minijob nie über die Grenze, nie unter
 *    den vereinbarten Stunden).
 *  - „Verlauf“: alle abgeschlossenen Monate, Korrekturen, Herkunft des
 *    Guthabens und Ausgleichsfristen (12 Monate, § 2 Abs. 2 MiLoG).
 *  - „Korrektur buchen“: ± Stunden mit Grund, unveränderlich protokolliert.
 */
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Clock, History, Loader2, Lock, PencilLine, Plus, RotateCcw } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { MONTHS, api, fmtHours } from '@/components/payroll/types';
import { parseHours } from '@/components/team/PayrollFields';

interface Lot { year: number; month: number; minutes: number; dueYear: number; dueMonth: number; label: string; monthsLeft?: number }
export interface ZeitkontoAccount {
  id: string;
  name: string;
  contractType: string;
  hourlyRate: number;
  /** Zahlungsart in diesem Monat (Mitarbeiter-Einstellung oder für den Monat geändert) */
  paymentMethod: 'BAR' | 'UEBERWEISUNG' | 'GEMISCHT';
  zahlung?: { ueberweisung: number; bar: number; barMinutes?: number; ueberweisungMinutes?: number };
  status: 'FINAL' | 'OPEN';
  before: number;
  worked: number;
  paid: number;
  after: number;
  planned: boolean;
  limit: number | null;
  minimum: number;
  plan: { minutes: number | null; cashMinutes: number | null; paymentMethod: 'BAR' | 'UEBERWEISUNG' | null; note: string | null; setBy: string | null; setAt: string } | null;
  threshold50: number | null;
  warnings: { level: string; code: string; text: string }[];
  dueSoon: Lot[];
}
interface Ledger {
  start: number;
  balance: number;
  months: { year: number; month: number; before: number; worked: number; paid: number; adjustments: number; after: number; planned: boolean }[];
  adjustments: { id: string; year: number; month: number; minutes: number; reason: string; createdAt: string; createdBy: string | null }[];
  lots: Lot[];
}

interface Candidate { id: string; name: string; contractType: string; worked: number }
const CONTRACT_SHORT: Record<string, string> = { MINIJOB: 'Minijob', MIDIJOB: 'Midijob', TEILZEIT: 'Teilzeit', VOLLZEIT: 'Vollzeit' };

const h = (m: number) => fmtHours(m).replace(' h', '');
const mm = (y: number, m: number) => `${MONTHS[m - 1].slice(0, 3)} ${y}`;

export function ZeitkontenCard({ year, month, canManage, onChanged, refresh }: {
  year: number; month: number; canManage: boolean; onChanged: () => void;
  /** ändert sich, wenn die Monatsübersicht neu geladen wurde (Berechnen, Abschließen) */
  refresh?: unknown;
}) {
  const { toast } = useToast();
  const [accounts, setAccounts] = useState<ZeitkontoAccount[] | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [enableFor, setEnableFor] = useState<Candidate | null>(null);
  const [plan, setPlan] = useState<ZeitkontoAccount | null>(null);
  const [ledgerFor, setLedgerFor] = useState<ZeitkontoAccount | null>(null);
  const [adjustFor, setAdjustFor] = useState<ZeitkontoAccount | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<{ accounts: ZeitkontoAccount[]; candidates?: Candidate[] }>({ action: 'zeitkonten', year, month });
      setAccounts(d.accounts);
      setCandidates(d.candidates ?? []);
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Arbeitszeitkonten', description: e.message });
    }
  }, [year, month, toast]);
  useEffect(() => { setAccounts(null); }, [year, month]);
  useEffect(() => { load(); }, [load, refresh]);

  // Übersicht neu laden; die Konten folgen über `refresh`.
  const changed = async () => { onChanged(); };

  if (!accounts) return null;
  if (!accounts.length && !(canManage && candidates.length)) return null;

  return (
    <Card className="rounded-3xl border-none shadow-md">
      <CardContent className="p-5 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="font-black text-lg flex items-center gap-2"><Clock className="w-5 h-5 text-primary" />Arbeitszeitkonten · {MONTHS[month - 1]} {year}</p>
            <p className="text-sm text-muted-foreground">
              Mehrstunden bleiben auf dem Konto und werden in späteren Monaten bezahlt. Ausgleich spätestens 12 Monate nach Entstehung.
            </p>
          </div>
        </div>
        {accounts.length > 0 && (() => {
          const hints = (a: ZeitkontoAccount) => {
            const high = a.threshold50 != null && a.after > a.threshold50;
            return (<>
              {a.warnings.filter(w => w.level === 'error').map(w => <div key={w.code} className="text-red-700 font-semibold">{w.text}</div>)}
              {high && <div className="text-amber-700">Über 50 % der Sollzeit ({h(a.threshold50!)} Std.)</div>}
              {a.dueSoon.map(l => (
                <div key={`${l.year}-${l.month}-${l.label}`} className={l.monthsLeft! < 0 ? 'text-red-700 font-semibold' : 'text-amber-700'}>
                  {h(l.minutes)} Std. aus {mm(l.year, l.month)} – {l.monthsLeft! < 0 ? 'Frist überschritten' : `bis ${mm(l.dueYear, l.dueMonth)} ausgleichen`}
                </div>
              ))}
              {a.plan?.note && <div className="text-muted-foreground">„{a.plan.note}“</div>}
            </>);
          };
          const paidExtra = (a: ZeitkontoAccount) => (<>
            {a.planned && <Badge variant="outline" className="ml-2 text-[10px]">festgelegt</Badge>}
            {a.paymentMethod === 'BAR' && <Badge variant="outline" className="ml-1 text-[10px] border-amber-300 text-amber-800">bar</Badge>}
            {a.paymentMethod === 'GEMISCHT' && a.zahlung?.barMinutes != null && (
              <div className="text-[11px] text-muted-foreground mt-0.5">
                Überw. {h(a.zahlung.ueberweisungMinutes ?? 0)} · bar {h(a.zahlung.barMinutes)}
              </div>
            )}
          </>);
          const actions = (a: ZeitkontoAccount, mobile = false) => (<>
            {canManage && (a.status === 'FINAL'
              ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground mr-2"><Lock className="w-3 h-3" />abgeschlossen</span>
              : <Button size="sm" variant="outline" className={`rounded-xl gap-1 mr-1 ${mobile ? 'h-10 flex-1' : 'h-8'}`} onClick={() => setPlan(a)}>
                  <PencilLine className="w-3.5 h-3.5" />Auszahlung
                </Button>)}
            <Button size="sm" variant={mobile ? 'outline' : 'ghost'} className={`rounded-xl gap-1 ${mobile ? 'h-10 flex-1' : 'h-8'}`} onClick={() => setLedgerFor(a)}>
              <History className="w-3.5 h-3.5" />Verlauf
            </Button>
          </>);
          return (<>
            {/* Handy: Karten */}
            <div className="md:hidden space-y-3">
              {accounts.map(a => {
                const high = a.threshold50 != null && a.after > a.threshold50;
                return (
                  <div key={a.id} className="rounded-2xl border p-3 space-y-3">
                    <div>
                      <div className="font-bold">{a.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {CONTRACT_SHORT[a.contractType] ?? 'Stundenlohn'}{a.limit != null && ` · max. ${h(a.limit)} Std.`}
                      </div>
                    </div>
                    <div className="grid grid-cols-4 gap-1 text-center text-sm tabular-nums">
                      {[['Vorher', h(a.before), ''], ['Gearb.', `+${h(a.worked)}`, ''], ['Ausgez.', `−${h(a.paid)}`, ''], ['Nachher', h(a.after), high ? 'text-amber-700 font-black' : 'font-black']].map(([l, v, c]) => (
                        <div key={l} className="rounded-xl bg-muted/50 py-1.5">
                          <div className="text-[10px] uppercase font-bold text-muted-foreground">{l}</div>
                          <div className={c}>{v}</div>
                        </div>
                      ))}
                    </div>
                    <div className="text-xs">{paidExtra(a)}</div>
                    <div className="text-xs space-y-1">{hints(a)}</div>
                    <div className="flex gap-2">{actions(a, true)}</div>
                  </div>
                );
              })}
            </div>
            <div className="overflow-x-auto hidden md:block">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Mitarbeiter</TableHead>
                <TableHead className="text-right">Stand vorher</TableHead>
                <TableHead className="text-right">Gearbeitet</TableHead>
                <TableHead className="text-right">Ausgezahlt</TableHead>
                <TableHead className="text-right">Stand nachher</TableHead>
                <TableHead>Hinweise</TableHead>
                <TableHead className="text-right">Aktionen</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {accounts.map(a => {
                const high = a.threshold50 != null && a.after > a.threshold50;
                return (
                  <TableRow key={a.id}>
                    <TableCell>
                      <div className="font-bold">{a.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {CONTRACT_SHORT[a.contractType] ?? 'Stundenlohn'}
                        {a.limit != null && ` · max. ${h(a.limit)} Std.`}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{h(a.before)}</TableCell>
                    <TableCell className="text-right tabular-nums">+{h(a.worked)}</TableCell>
                    <TableCell className="text-right tabular-nums">−{h(a.paid)}{paidExtra(a)}</TableCell>
                    <TableCell className={`text-right tabular-nums font-black ${high ? 'text-amber-700' : ''}`}>{h(a.after)}</TableCell>
                    <TableCell className="text-xs space-y-1 max-w-xs">{hints(a)}</TableCell>
                    <TableCell className="text-right whitespace-nowrap">{actions(a)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
            </div>
          </>);
        })()}
        {canManage && candidates.length > 0 && (
          <div className="rounded-2xl border border-dashed p-3 space-y-2">
            <p className="text-sm font-bold">Stundenlöhner ohne Arbeitszeitkonto</p>
            <p className="text-xs text-muted-foreground">
              Hier wird jede gearbeitete Stunde im selben Monat bezahlt. Mit Arbeitszeitkonto gehen Mehrstunden über der Sollzeit
              (Midijob: über 2.000 €) aufs Konto und lassen sich später auszahlen.
            </p>
            <div className="flex flex-wrap gap-2">
              {candidates.map(c => (
                <Button key={c.id} size="sm" variant="outline" className="rounded-xl h-8 gap-1.5" onClick={() => setEnableFor(c)}>
                  <Plus className="w-3.5 h-3.5" />{c.name}
                  <span className="text-muted-foreground font-normal">· {CONTRACT_SHORT[c.contractType] ?? c.contractType}</span>
                </Button>
              ))}
            </div>
          </div>
        )}
      </CardContent>

      {plan && <PlanDialog a={plan} year={year} month={month} onClose={() => setPlan(null)} onSaved={changed} />}
      {ledgerFor && (
        <LedgerDialog a={ledgerFor} canManage={canManage} onClose={() => setLedgerFor(null)}
          onAdjust={() => { setAdjustFor(ledgerFor); setLedgerFor(null); }} />
      )}
      {enableFor && <EnableDialog c={enableFor} year={year} month={month} onClose={() => setEnableFor(null)} onSaved={changed} />}
      {adjustFor && <AdjustDialog a={adjustFor} year={year} month={month} onClose={() => setAdjustFor(null)} onSaved={changed} />}
    </Card>
  );
}

type Method = 'DEFAULT' | 'BAR' | 'UEBERWEISUNG' | 'SPLIT';

function PlanDialog({ a, year, month, onClose, onSaved }: {
  a: ZeitkontoAccount; year: number; month: number; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const { toast } = useToast();
  const available = a.worked + Math.max(0, a.before);
  const initialMinutes = a.plan?.minutes ?? a.paid;
  const initialCash = a.plan?.cashMinutes ?? null;
  const toEuroTxt = (m: number) => ((m / 60) * a.hourlyRate).toFixed(2).replace('.', ',');
  const [mode, setMode] = useState<'hours' | 'euro'>('hours');
  // Feld 1 = gesamt bzw. Überweisung (bei Aufteilung), Feld 2 = bar
  const first0 = initialCash != null ? initialMinutes - initialCash : initialMinutes;
  const [v1, setV1] = useState({ hours: h(first0), euro: toEuroTxt(first0) });
  const [v2, setV2] = useState({ hours: h(initialCash ?? 0), euro: toEuroTxt(initialCash ?? 0) });
  const [method, setMethod] = useState<Method>(initialCash != null ? 'SPLIT' : a.plan?.paymentMethod ?? 'DEFAULT');
  const [note, setNote] = useState(a.plan?.note ?? '');
  const [busy, setBusy] = useState(false);
  // Nur die Zahlungsart geändert? Dann bleiben die Stunden automatisch.
  const [touched, setTouched] = useState(false);
  const split = method === 'SPLIT';

  const parse = (v: { hours: string; euro: string }): number | null => {
    if (mode === 'hours') return parseHours(v.hours);
    const raw = v.euro.replace(/\s|€/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
    const n = Number(raw);
    return v.euro.trim() && Number.isFinite(n) && n >= 0 && a.hourlyRate > 0 ? Math.round((n / a.hourlyRate) * 60) : null;
  };
  const m1 = parse(v1);
  const m2 = split ? parse(v2) : 0;
  const minutes = m1 != null && m2 != null ? m1 + m2 : null;
  const max = a.limit != null ? Math.min(available, a.limit) : available;
  const problem = m1 == null || m2 == null ? (mode === 'hours' ? 'Bitte als 40:15 oder 40,25 eingeben.' : 'Bitte einen Betrag eingeben, z. B. 300 oder 250,50.')
    : minutes! > available ? `Zusammen mehr als verfügbar (${h(available)} Std. = ${eurTxt((available / 60) * a.hourlyRate)}).`
    : a.limit != null && minutes! > a.limit && a.contractType === 'MINIJOB' ? `Zusammen über der Minijob-Grenze (${h(a.limit)} Std. = ${eurTxt((a.limit / 60) * a.hourlyRate)}).`
    : minutes! < a.minimum ? `Unter den vereinbarten Stunden (${h(a.minimum)} Std., § 2 Abs. 2 MiLoG).`
    : null;
  const brutto = (m: number) => Math.round((m / 60) * a.hourlyRate * 100) / 100;
  const defaultMethod = a.plan?.paymentMethod || initialCash != null ? null : a.paymentMethod;

  const setField = (which: 1 | 2, value: string) => {
    (which === 1 ? setV1 : setV2)(prev => ({ ...prev, [mode]: value }));
    setTouched(true);
  };
  const switchMode = (m: 'hours' | 'euro') => {
    // Werte beim Umschalten mitnehmen
    const conv = (min: number | null, prev: { hours: string; euro: string }) =>
      min == null ? prev : { hours: h(min), euro: toEuroTxt(min) };
    setV1(prev => conv(m1, prev));
    setV2(prev => conv(split ? m2 : 0, prev));
    setMode(m);
  };
  const changeMethod = (m: Method) => {
    if (m === 'SPLIT' && !split && m1 != null) {
      // bisheriger Betrag zunächst ganz auf Überweisung, bar = 0
      setV2({ hours: h(0), euro: toEuroTxt(0) });
      setTouched(true);
    }
    if (m !== 'SPLIT' && split && minutes != null) {
      setV1({ hours: h(minutes), euro: toEuroTxt(minutes) });
    }
    setMethod(m);
  };

  const save = async (auto: boolean) => {
    setBusy(true);
    try {
      const keepAuto = auto || (!touched && a.plan?.minutes == null && !split);
      await api({
        action: 'set_hours', employeeId: a.id, year, month,
        paidMinutes: keepAuto ? null : minutes,
        cashMinutes: split && !keepAuto ? m2 : null,
        paymentMethod: split || method === 'DEFAULT' ? null : method,
        note: note.trim() || null,
      });
      toast({ title: keepAuto ? 'Gespeichert' : 'Auszahlung festgelegt', description: `${a.name}: Entwurf neu berechnet.` });
      await onSaved();
      onClose();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht möglich', description: e.message });
    } finally {
      setBusy(false);
    }
  };

  const unit = mode === 'hours' ? 'Std.' : '€ brutto';
  const field = (which: 1 | 2, id: string, label: string) => (
    <div className="space-y-1.5 flex-1 min-w-0">
      <Label htmlFor={id} className="text-xs">{label} <span className="text-muted-foreground font-normal">({unit})</span></Label>
      <Input id={id} inputMode="decimal" value={(which === 1 ? v1 : v2)[mode]} onChange={ev => setField(which, ev.target.value)}
        className="h-11 text-lg font-bold" />
      {mode === 'euro' && (which === 1 ? m1 : m2) != null && <p className="text-xs text-muted-foreground">= {h((which === 1 ? m1 : m2)!)} Std.</p>}
      {mode === 'hours' && (which === 1 ? m1 : m2) != null && <p className="text-xs text-muted-foreground">≈ {eurTxt(brutto((which === 1 ? m1 : m2)!))} brutto</p>}
    </div>
  );

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-lg max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Auszahlung festlegen – {a.name}</DialogTitle>
          <DialogDescription>Wie viel wird in {MONTHS[month - 1]} {year} bezahlt? Der Rest bleibt auf dem Arbeitszeitkonto.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2 text-sm">
          <Info label="Guthaben vorher" value={`${h(a.before)} Std.`} />
          <Info label="Gearbeitet" value={`${h(a.worked)} Std.`} />
          <Info label="Verfügbar" value={`${h(available)} Std. · ${eurTxt((available / 60) * a.hourlyRate)}`} strong />
          <Info label="Spielraum" value={`${h(a.minimum)} – ${h(max)} Std.`} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="plan-method">Zahlungsart in diesem Monat</Label>
          <Select value={method} onValueChange={v => changeMethod(v as Method)}>
            <SelectTrigger id="plan-method" className="h-11"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="DEFAULT">Wie beim Mitarbeiter hinterlegt{defaultMethod ? ` (${defaultMethod === 'BAR' ? 'bar' : 'Überweisung'})` : ''}</SelectItem>
              <SelectItem value="UEBERWEISUNG">Überweisung</SelectItem>
              <SelectItem value="BAR">Bar gegen Quittung</SelectItem>
              <SelectItem value="SPLIT">Aufteilen: Überweisung + bar</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">{split ? 'Auszahlung aufteilen' : 'Auszuzahlen'}</span>
            <div className="inline-flex rounded-lg border p-0.5 text-xs font-bold" role="group" aria-label="Eingabe in">
              {(['hours', 'euro'] as const).map(m => (
                <button key={m} type="button" aria-pressed={mode === m}
                  className={`px-2.5 py-1 rounded-md ${mode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}
                  onClick={() => switchMode(m)}>
                  {m === 'hours' ? 'Stunden' : 'Euro'}
                </button>
              ))}
            </div>
          </div>
          {split
            ? <div className="flex gap-3">{field(1, 'plan-bank', 'Überweisung')}{field(2, 'plan-cash', 'Bar')}</div>
            : field(1, 'plan-hours', mode === 'hours' ? 'Stunden' : 'Betrag')}
          {problem
            ? <p className="text-sm text-red-700 flex gap-1.5"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />{problem}</p>
            : minutes != null && (
              <div className="rounded-xl bg-muted/60 px-3 py-2 text-sm">
                <div className="flex justify-between"><span>{split ? 'Zusammen' : 'Ausgezahlt'}</span><b>{h(minutes)} Std. · {eurTxt(brutto(minutes))} brutto</b></div>
                <div className="flex justify-between text-muted-foreground"><span>Danach auf dem Konto</span><b className="text-foreground">{h(available - minutes)} Std.</b></div>
                <p className="text-xs text-muted-foreground mt-1">
                  {split ? 'Der Nettobetrag wird anteilig nach Stunden auf Überweisung und bar aufgeteilt; ' : 'Der Auszahlungsbetrag (netto) '}
                  steht nach dem Speichern im Lohnzettel.
                </p>
              </div>
            )}
          {!problem && a.contractType === 'MIDIJOB' && a.limit != null && minutes != null && minutes > a.limit && (
            <p className="text-sm text-amber-800 flex gap-1.5"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              Über der Midijob-Grenze ({h(a.limit)} Std. ≈ 2.000 €): in diesem Monat kein Übergangsbereich, volle Beiträge.
            </p>
          )}
          {(method === 'BAR' || split) && <p className="text-xs text-muted-foreground">Die Quittung zum Unterschreiben gibt es im Lohnzettel-Dialog des Mitarbeiters.</p>}
        </div>
        <div className="space-y-2">
          <Label htmlFor="plan-note">Notiz (optional)</Label>
          <Textarea id="plan-note" rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)} placeholder="z. B. Absprache mit dem Mitarbeiter vom 28.11." />
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          {a.plan?.minutes != null && !split
            ? <Button variant="ghost" disabled={busy} onClick={() => save(true)} className="gap-1"><RotateCcw className="w-4 h-4" />Stunden automatisch</Button>
            : <span />}
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>Abbrechen</Button>
            <Button disabled={busy || !!problem || minutes == null} onClick={() => save(false)}>
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Festlegen'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EnableDialog({ c, year, month, onClose, onSaved }: {
  c: Candidate; year: number; month: number; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api({ action: 'zeitkonto_enable', employeeId: c.id, enabled: true, year, month });
      toast({ title: 'Arbeitszeitkonto eingeschaltet', description: c.name });
      await onSaved();
      onClose();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht möglich', description: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Arbeitszeitkonto für {c.name}?</DialogTitle>
          <DialogDescription>
            Ab {MONTHS[month - 1]} {year} werden die Sollstunden bezahlt{c.contractType === 'MIDIJOB' ? ' (höchstens bis 2.000 €)' : ''};
            Mehrstunden gehen aufs Konto. Dafür braucht es eine schriftliche Vereinbarung mit dem Mitarbeiter;
            Guthaben ist innerhalb von 12 Monaten auszugleichen (§ 2 Abs. 2 MiLoG).
          </DialogDescription>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">Anfangsbestand und Abschalten: „Team → Mitarbeiter bearbeiten“.</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Abbrechen</Button>
          <Button disabled={busy} onClick={save}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Einschalten'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const eurTxt = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

function LedgerDialog({ a, canManage, onClose, onAdjust }: {
  a: ZeitkontoAccount; canManage: boolean; onClose: () => void; onAdjust: () => void;
}) {
  const { toast } = useToast();
  const [ledger, setLedger] = useState<Ledger | null>(null);
  useEffect(() => {
    api<Ledger>({ action: 'zeitkonto_ledger', employeeId: a.id })
      .then(setLedger)
      .catch(e => toast({ variant: 'destructive', title: 'Verlauf', description: e.message }));
  }, [a.id, toast]);

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Arbeitszeitkonto – {a.name}</DialogTitle>
          <DialogDescription>Abgeschlossene Monate, Korrekturen und Herkunft des Guthabens.</DialogDescription>
        </DialogHeader>
        {!ledger ? <Loader2 className="w-6 h-6 animate-spin mx-auto my-8" /> : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-2xl font-black">{h(ledger.balance)} Std. <span className="text-sm font-normal text-muted-foreground">Guthaben laut abgeschlossenen Abrechnungen</span></p>
              {canManage && <Button size="sm" variant="outline" className="rounded-xl gap-1" onClick={onAdjust}><Plus className="w-4 h-4" />Korrektur buchen</Button>}
            </div>

            {ledger.lots.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Guthaben nach Entstehung (wird in dieser Reihenfolge ausgezahlt)</p>
                {ledger.lots.map(l => (
                  <div key={`${l.year}-${l.month}-${l.label}`} className="flex justify-between text-sm border-b py-1">
                    <span>{mm(l.year, l.month)} · {l.label}</span>
                    <span className="tabular-nums"><b>{h(l.minutes)} Std.</b> · ausgleichen bis {mm(l.dueYear, l.dueMonth)}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Monat</TableHead><TableHead className="text-right">Vorher</TableHead>
                  <TableHead className="text-right">Korrektur</TableHead><TableHead className="text-right">Gearbeitet</TableHead>
                  <TableHead className="text-right">Ausgezahlt</TableHead><TableHead className="text-right">Nachher</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {ledger.months.map(m => (
                    <TableRow key={`${m.year}-${m.month}`}>
                      <TableCell>{MONTHS[m.month - 1]} {m.year}</TableCell>
                      <TableCell className="text-right tabular-nums">{h(m.before)}</TableCell>
                      <TableCell className="text-right tabular-nums">{m.adjustments ? (m.adjustments > 0 ? '+' : '') + h(m.adjustments) : '—'}</TableCell>
                      <TableCell className="text-right tabular-nums">+{h(m.worked)}</TableCell>
                      <TableCell className="text-right tabular-nums">−{h(m.paid)}{m.planned && ' *'}</TableCell>
                      <TableCell className="text-right tabular-nums font-bold">{h(m.after)}</TableCell>
                    </TableRow>
                  ))}
                  <TableRow>
                    <TableCell className="text-muted-foreground">Anfangsbestand</TableCell>
                    <TableCell colSpan={4} />
                    <TableCell className="text-right tabular-nums font-bold">{h(ledger.start)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              <p className="text-xs text-muted-foreground mt-1">* Auszahlung von Hand festgelegt</p>
            </div>

            {ledger.adjustments.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Korrekturbuchungen</p>
                {ledger.adjustments.map(x => (
                  <div key={x.id} className="text-sm border-b py-1 flex justify-between gap-3">
                    <span>{mm(x.year, x.month)} · {x.reason}<span className="text-muted-foreground"> – {x.createdBy ?? '—'}, {new Date(x.createdAt).toLocaleDateString('de-DE')}</span></span>
                    <b className="tabular-nums">{x.minutes > 0 ? '+' : ''}{h(x.minutes)}</b>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AdjustDialog({ a, year, month, onClose, onSaved }: {
  a: ZeitkontoAccount; year: number; month: number; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [sign, setSign] = useState<1 | -1>(1);
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const minutes = parseHours(value);
  const ok = minutes != null && minutes > 0 && reason.trim().length >= 3;

  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ balanceAfter: number }>({ action: 'zeitkonto_adjust', employeeId: a.id, year, month, minutes: sign * minutes!, reason: reason.trim() });
      toast({ title: 'Korrektur gebucht', description: `${a.name}: Stand vor ${MONTHS[month - 1]} jetzt ${h(r.balanceAfter)} Std. Bitte den Entwurf neu berechnen.` });
      await onSaved();
      onClose();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht möglich', description: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Korrektur buchen – {a.name}</DialogTitle>
          <DialogDescription>
            Wirksam ab {MONTHS[month - 1]} {year}. Korrekturen sind unveränderlich; ein Fehler wird mit einer Gegenbuchung ausgeglichen.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Button type="button" variant={sign === 1 ? 'default' : 'outline'} className="flex-1" onClick={() => setSign(1)}>+ Gutschrift</Button>
          <Button type="button" variant={sign === -1 ? 'default' : 'outline'} className="flex-1" onClick={() => setSign(-1)}>− Abzug</Button>
        </div>
        <div className="space-y-2">
          <Label htmlFor="adj-hours">Stunden</Label>
          <Input id="adj-hours" inputMode="decimal" placeholder="z. B. 3:30" value={value} onChange={e => setValue(e.target.value)} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adj-reason">Grund</Label>
          <Textarea id="adj-reason" rows={2} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} placeholder="z. B. Nachtrag Zeiterfassung 14.11., vergessen auszustempeln" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Abbrechen</Button>
          <Button disabled={busy || !ok} onClick={save}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Buchen'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Info({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="rounded-xl bg-muted/40 px-3 py-2">
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-bold">{label}</div>
      <div className={`tabular-nums ${strong ? 'font-black text-base' : 'font-semibold'}`}>{value}</div>
    </div>
  );
}
