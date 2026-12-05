'use client';

/** Vollständige Aufschlüsselung einer Abrechnung mit Aktionen (Lohnzettel, Abschluss, Korrektur). */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  AlertTriangle, Banknote, CheckCircle2, FileText, Info, Loader2, Lock, PencilLine, RotateCcw, Trash2, UserCog, XCircle,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { KONFESSIONEN } from '@/lib/payroll/params';
import { maskIban } from '@/lib/payroll/validate';
import { payoutSplit, type PayrollWarning } from '@/lib/payroll/engine';
import { CONTRACT_LABEL, MONTHS, api, dmy, eur, fmtHours, type OverviewEmployee, type PayslipDetail } from './types';

interface Props {
  employee: OverviewEmployee | null;
  year: number;
  month: number;
  canManage: boolean;
  canSettle: boolean;
  onClose: () => void;
  onChanged: () => void;
  onPdf: (detail: PayslipDetail, kind?: 'payslip' | 'quittung') => void;
}

const BLOCKING = new Set(['rate_missing', 'salary_missing', 'kk_missing', 'below_min_wage']);

export function WarningList({ warnings }: { warnings: PayrollWarning[] }) {
  if (!warnings.length) return null;
  return (
    <ul className="space-y-1.5">
      {warnings.map((w, i) => (
        <li key={i} className={`flex gap-2 text-sm rounded-lg px-3 py-2 ${
          w.level === 'error' ? 'bg-red-50 text-red-800' : w.level === 'warn' ? 'bg-amber-50 text-amber-900' : 'bg-sky-50 text-sky-900'}`}>
          {w.level === 'error' ? <XCircle className="w-4 h-4 shrink-0 mt-0.5" /> : w.level === 'warn' ? <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /> : <Info className="w-4 h-4 shrink-0 mt-0.5" />}
          <span>{w.text}{BLOCKING.has(w.code) && <b> – verhindert den Abschluss.</b>}</span>
        </li>
      ))}
    </ul>
  );
}

function Row({ label, value, strong, minus, hint }: { label: string; value: string; strong?: boolean; minus?: boolean; hint?: string }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-1 ${strong ? 'font-black' : ''}`}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}{hint && <span className="text-xs text-muted-foreground font-normal"> · {hint}</span>}</span>
      <span className={`tabular-nums ${minus ? 'text-red-700' : ''}`}>{minus ? '− ' : ''}{value}</span>
    </div>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border p-4">
      <h4 className="text-[11px] font-black uppercase tracking-widest text-primary mb-2">{title}</h4>
      <div className="text-sm">{children}</div>
    </section>
  );
}

const pct = (n: number) => `${n.toLocaleString('de-DE', { maximumFractionDigits: 2 })} %`;

export function PayslipDetailDialog({ employee, year, month, canManage, canSettle, onClose, onChanged, onPdf }: Props) {
  const [detail, setDetail] = useState<PayslipDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const stored = employee?.draft ?? employee?.final ?? null;

  useEffect(() => {
    setDetail(null); setError(null);
    if (!employee) return;
    const req = stored ? { action: 'get', id: stored.id } : { action: 'preview', employeeId: employee.id, year, month };
    api<PayslipDetail>(req).then(setDetail).catch(e => setError(e.message));
  }, [employee, stored, year, month]);

  const run = async (key: string, body: unknown, after?: (r: any) => void) => {
    setBusy(key); setError(null);
    try {
      const r = await api(body);
      after?.(r);
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const c = detail?.snapshot.calc;
  const e = detail?.snapshot.employee;
  const status = detail?.status;
  const split = c && e ? payoutSplit(c, e) : { ueberweisung: 0, bar: 0 } as ReturnType<typeof payoutSplit>;

  return (
    <Dialog open={!!employee} onOpenChange={o => !o && onClose()}>
      <DialogContent className="sm:max-w-4xl max-h-[92vh] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle className="text-2xl font-black flex flex-wrap items-center gap-3">
            {employee?.name}
            {status === 'FINAL' && <Badge className="bg-emerald-600"><Lock className="w-3 h-3 mr-1" />Abgeschlossen{(detail?.version ?? 1) > 1 ? ` · V${detail?.version}` : ''}</Badge>}
            {status === 'DRAFT' && <Badge className="bg-amber-500">{(detail?.version ?? 1) > 1 ? `Korrektur V${detail?.version} – Entwurf` : 'Entwurf'}</Badge>}
            {status === 'PREVIEW' && <Badge variant="outline">Vorschau – nicht gespeichert</Badge>}
          </DialogTitle>
          <DialogDescription>
            Entgeltabrechnung {MONTHS[month - 1]} {year}
            {e && <> · {CONTRACT_LABEL[e.contractType]} · {e.payType === 'MONTHLY' ? 'Monatsgehalt' : 'Stundenlohn'}</>}
            {detail && <> · Zeiterfassung {dmy(detail.snapshot.workWindow.from)} – {dmy(detail.snapshot.workWindow.to)}</>}
          </DialogDescription>
        </DialogHeader>

        {error && <p className="rounded-xl bg-red-50 text-red-800 p-3 text-sm">{error}</p>}
        {!detail && !error && <div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-primary" /></div>}

        {c && e && (
          <div className="space-y-4">
            <WarningList warnings={c.warnings} />

            <div className="grid md:grid-cols-2 gap-4">
              <Block title="Bezüge">
                {c.lines.map(l => (
                  <Row key={l.code} label={l.label} value={eur(l.amount)}
                    hint={l.quantity != null ? `${l.quantity.toLocaleString('de-DE')} Std. × ${eur(l.rate ?? 0)}` : undefined} />
                ))}
                <div className="border-t mt-1 pt-1"><Row label="Gesamtbrutto" value={eur(c.gesamtbrutto)} strong /></div>
                <Row label="SV-Brutto KV/PV · RV/AV" value={`${eur(c.svBrutto.kvPv)} · ${eur(c.svBrutto.rvAv)}`} />
                {c.uebergang && <Row label="Übergangsbereich (BE ges. · AN)" value={`${eur(c.uebergang.beGesamt)} · ${eur(c.uebergang.beArbeitnehmer)}`} />}
              </Block>

              <Block title="Gesetzliche Abzüge">
                {c.category === 'MINIJOB' ? (
                  <>
                    <Row label="Lohnsteuer" value="pauschal 2 % (Arbeitgeber)" />
                    <Row label="Rentenversicherung (Eigenanteil)" value={eur(c.abzuege.rv)} minus hint={e.minijobRvBefreit ? 'befreit' : '3,6 %'} />
                  </>
                ) : (
                  <>
                    <Row label="Lohnsteuer" value={eur(c.abzuege.lohnsteuer)} minus hint={`StKl ${['I', 'II', 'III', 'IV', 'V', 'VI'][c.steuer.klasse - 1]}, KFB ${c.steuer.kinderfreibetraege.toLocaleString('de-DE')}`} />
                    <Row label="Solidaritätszuschlag" value={eur(c.abzuege.soli)} minus />
                    {c.steuer.kirchensteuerSatz > 0 && <Row label="Kirchensteuer" value={eur(c.abzuege.kirchensteuer)} minus hint={pct(c.steuer.kirchensteuerSatz)} />}
                    {e.kvArt !== 'PKV' && <Row label="Krankenversicherung" value={eur(c.abzuege.kv)} minus hint={pct(c.rates.kvGesamt / 2)} />}
                    {e.kvArt !== 'PKV' && <Row label="Pflegeversicherung" value={eur(c.abzuege.pv)} minus hint={pct(c.rates.pvArbeitnehmer)} />}
                    <Row label="Rentenversicherung" value={eur(c.abzuege.rv)} minus hint={pct(c.rates.rv)} />
                    <Row label="Arbeitslosenversicherung" value={eur(c.abzuege.av)} minus hint={pct(c.rates.av)} />
                  </>
                )}
                <div className="border-t mt-1 pt-1"><Row label="Nettobezug" value={eur(c.netto)} strong /></div>
                {c.pkvZuschuss > 0 && <Row label="+ AG-Zuschuss PKV (steuerfrei)" value={eur(c.pkvZuschuss)} />}
                <div className="mt-2 rounded-xl bg-primary text-primary-foreground px-3 py-2">
                  <Row label="Auszahlung" value={eur(c.auszahlung)} strong />
                </div>
                {split.bar > 0 && split.ueberweisung > 0 ? (
                  <div className="text-xs text-muted-foreground mt-2 space-y-0.5">
                    <Row label={`Überweisung · ${e.iban ? maskIban(e.iban) : 'IBAN fehlt'}${split.ueberweisungMinutes != null ? ` · ${fmtHours(split.ueberweisungMinutes)}` : ''}`} value={eur(split.ueberweisung)} />
                    <Row label={`Bar gegen Quittung${split.barMinutes != null ? ` · ${fmtHours(split.barMinutes)}` : ''}`} value={eur(split.bar)} />
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground mt-2">
                    {split.bar > 0 ? 'Barauszahlung gegen Quittung' : `Überweisung · ${e.iban ? maskIban(e.iban) : 'IBAN fehlt'}`}
                  </p>
                )}
              </Block>

              <Block title="Arbeitszeit">
                <Row label="Gearbeitet (inkl. Fahrtabzug)" value={fmtHours(c.hours.worked)} />
                <Row label={c.hours.planned ? 'Vergütet (festgelegt)' : 'Vergütet'} value={fmtHours(c.hours.paid)} />
                {c.hours.overtime > 0 && <Row label="davon über Sollzeit" value={fmtHours(c.hours.overtime)} />}
                {c.hours.usesZeitkonto && (
                  <>
                    <Row label="Arbeitszeitkonto vorher" value={fmtHours(c.hours.zeitkontoBefore)} />
                    <Row label="Arbeitszeitkonto nachher" value={fmtHours(c.hours.zeitkontoAfter)} strong />
                  </>
                )}
                <Row label="Steuertage / SV-Tage" value={`${c.employed.steuerTage} / ${c.employed.svTage}`} />
              </Block>

              <Block title="Arbeitgeberkosten">
                {c.category === 'MINIJOB' ? (
                  <>
                    <Row label="KV-Pauschale 13 %" value={eur(c.arbeitgeber.kv)} />
                    <Row label="RV-Pauschale 15 %" value={eur(c.arbeitgeber.rv)} />
                    <Row label="Pauschsteuer 2 %" value={eur(c.arbeitgeber.pauschsteuer)} />
                  </>
                ) : (
                  <>
                    <Row label="KV / PV" value={`${eur(c.arbeitgeber.kv)} / ${eur(c.arbeitgeber.pv)}`} />
                    <Row label="RV / AV" value={`${eur(c.arbeitgeber.rv)} / ${eur(c.arbeitgeber.av)}`} />
                  </>
                )}
                <Row label="Umlagen U1 / U2 / InsO" value={`${eur(c.arbeitgeber.u1)} / ${eur(c.arbeitgeber.u2)} / ${eur(c.arbeitgeber.insolvenzgeld)}`} />
                <div className="border-t mt-1 pt-1"><Row label="Gesamtkosten Arbeitgeber" value={eur(c.arbeitgeber.gesamtkosten)} strong /></div>
              </Block>
            </div>

            <Block title="Meldedaten">
              <div className="grid sm:grid-cols-3 gap-x-6">
                <Row label="Einzugsstelle" value={c.einzugsstelle} />
                <Row label="Beitragsgruppe" value={c.beitragsgruppe} />
                <Row label="Personengruppe" value={c.personengruppe} />
                <Row label="SV-Nummer" value={e.svNr || '—'} />
                <Row label="Steuer-ID" value={e.steuerId || '—'} />
                <Row label="Konfession" value={e.konfession ? (KONFESSIONEN.find(k => k.code === e.konfession)?.label ?? e.konfession) : '—'} />
              </div>
            </Block>

            <div className="flex flex-wrap gap-2 pt-2 border-t">
              <Button className="rounded-xl gap-2 font-bold" onClick={() => detail && onPdf(detail)}>
                <FileText className="w-4 h-4" /> Lohnzettel (PDF)
              </Button>
              {detail && payoutSplit(detail.snapshot.calc, detail.snapshot.employee).bar > 0 && (
                <Button variant="outline" className="rounded-xl gap-2 font-bold" onClick={() => detail && onPdf(detail, 'quittung')}>
                  <Banknote className="w-4 h-4" /> Quittung (PDF)
                </Button>
              )}
              {status === 'DRAFT' && canSettle && (
                <Button className="rounded-xl gap-2 font-bold bg-emerald-600 hover:bg-emerald-700" disabled={!!busy}
                  onClick={() => run('finalize', { action: 'finalize', ids: [detail!.id] }, r => {
                    if (r.blocked?.length) setError(r.blocked[0].reasons.join(' '));
                    else onClose();
                  })}>
                  {busy === 'finalize' ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Abschließen
                </Button>
              )}
              {(status === 'DRAFT' || status === 'PREVIEW') && canManage && (
                <Button variant="outline" className="rounded-xl gap-2" disabled={!!busy}
                  onClick={() => run('calc', { action: 'calculate', year, month, employeeIds: [employee!.id] })}>
                  {busy === 'calc' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                  {status === 'PREVIEW' ? 'Als Entwurf speichern' : 'Neu berechnen'}
                </Button>
              )}
              {status === 'DRAFT' && canManage && (
                <Button variant="ghost" className="rounded-xl gap-2 text-red-700" disabled={!!busy}
                  onClick={() => run('discard', { action: 'discard', id: detail!.id }, () => onClose())}>
                  <Trash2 className="w-4 h-4" /> Entwurf verwerfen
                </Button>
              )}
              {status === 'FINAL' && canManage && !employee?.draft && (
                <Button variant="outline" className="rounded-xl gap-2" disabled={!!busy}
                  onClick={() => run('correct', { action: 'correct', id: detail!.id }, () => onClose())}>
                  {busy === 'correct' ? <Loader2 className="w-4 h-4 animate-spin" /> : <PencilLine className="w-4 h-4" />} Korrektur anlegen
                </Button>
              )}
              <Button variant="ghost" className="rounded-xl gap-2 ml-auto" asChild>
                <Link href="/team"><UserCog className="w-4 h-4" /> Stammdaten bearbeiten</Link>
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
