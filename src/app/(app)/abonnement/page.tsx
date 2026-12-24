"use client";
/**
 * Abonnement: Zustand (Testphase / aktiv / nur Lesen), Paket wählen und
 * bezahlen (Mollie), Paketgröße ändern, kündigen, Rechnungsadresse, Rechnungen.
 * Verwalten: Admins. Ansehen (inkl. Rechnungen): Buchhaltung.
 */
import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  AlertTriangle, CalendarClock, CreditCard, FileText, Loader2, Receipt, ShieldCheck, Users,
} from 'lucide-react';
import { Shell } from '@/components/layout/Shell';
import { PdfPreviewDialog } from '@/components/reports/PdfPreviewDialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useAuth } from '@/db/provider';
import { useToast } from '@/hooks/use-toast';
import { UserRole } from '@/lib/types';
import { euro, type BillingInterval, type Plan } from '@/lib/billing/pricing';
import { buildInvoicePdf, type InvoiceData } from '@/lib/billing/invoice-pdf';

interface BillingData {
  entitlement: {
    state: 'exempt' | 'unverified' | 'trial' | 'active' | 'past_due' | 'expired';
    readOnly: boolean; seatLimit: number | null; seatsUsed: number; trialEndsAt: string | null;
    periodEnd: string | null; interval: BillingInterval | null; cancelAtPeriodEnd: boolean; pendingSeats: number | null;
  };
  company: { name: string; address: string | null; postal_code: string | null; city: string | null; vat_id: string | null; tax_number: string | null; billing_email: string | null };
  subscription: { interval: BillingInterval; seats: number; pending_seats: number | null; status: string; cancel_at_period_end: boolean; period_start: string | null; period_end: string | null } | null;
  invoices: Array<{ id: string; number: string; issued_at: string; gross_cents: number; lines: Array<{ description: string }> }>;
  openPayments: Array<{ id: string; kind: string; status: string; gross_cents: number; description: string }>;
  plans: Record<BillingInterval, Plan>;
  vatRate: number;
  trialDays: number;
  canManage: boolean;
  setup: { mollie: boolean; testMode?: boolean; appUrl: string | null; sellerMissing: string[] };
}

const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString('de-DE') : '—');
const lastDay = (endExclusive: string) => new Date(Date.parse(`${endExclusive}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

function price(plans: Record<BillingInterval, Plan>, vat: number, interval: BillingInterval, seats: number) {
  const p = plans[interval];
  const extra = Math.max(0, seats - p.includedSeats);
  const net = p.baseCents + extra * p.extraSeatCents;
  const vatCents = Math.round((net * vat) / 100);
  return { net, vat: vatCents, gross: net + vatCents, extra };
}

function AbonnementInner() {
  const { userProfile } = useAuth();
  const role = (userProfile?.role ?? 'WORKER') as UserRole;
  const params = useSearchParams();
  const { toast } = useToast();
  const [data, setData] = useState<BillingData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [interval, setInterval] = useState<BillingInterval>('year');
  const [seats, setSeats] = useState(10);
  const [newSeats, setNewSeats] = useState(0);
  const [address, setAddress] = useState({ name: '', street: '', postalCode: '', city: '', vatId: '', billingEmail: '' });
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [preview, setPreview] = useState<{ pdf: { blob: Blob; filename: string } | null; error: string | null; title: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/billing', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error);
      const d = json.data as BillingData;
      setData(d);
      window.dispatchEvent(new window.Event('hp:billing-changed'));
      setAddress({
        name: d.company.name ?? '', street: d.company.address ?? '', postalCode: d.company.postal_code ?? '',
        city: d.company.city ?? '', vatId: d.company.vat_id ?? '', billingEmail: d.company.billing_email ?? '',
      });
      setNewSeats(d.subscription?.pending_seats ?? d.subscription?.seats ?? 0);
      return d;
    } catch (e: any) {
      setError(e?.message || 'Konnte nicht geladen werden');
      return null;
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Rückkehr von der Mollie-Bezahlseite: kurz auf die Bestätigung (Webhook) warten.
  const returned = params.get('zahlung') === 'zurueck';
  useEffect(() => {
    if (!returned) return;
    let tries = 0;
    const timer = window.setInterval(async () => {
      tries += 1;
      const d = await load();
      if (d?.entitlement.state === 'active' || tries >= 10) window.clearInterval(timer);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [returned, load]);

  // Startwert des Pakets: mindestens enthaltene Plätze bzw. aktuelle Belegung.
  useEffect(() => {
    if (!data) return;
    setSeats(s => Math.max(s, data.plans[interval].includedSeats, data.entitlement.seatsUsed));
  }, [data, interval]);

  const send = async (key: string, url: string, body?: unknown, method = 'POST') => {
    setBusy(key);
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
      return json.data;
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht möglich', description: e?.message });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const minSeats = data ? Math.max(data.plans[interval].includedSeats, data.entitlement.seatsUsed, 1) : 1;
  const offer = useMemo(() => (data ? price(data.plans, data.vatRate, interval, Math.max(seats, minSeats)) : null), [data, interval, seats, minSeats]);
  const monthlyEquivalent = data && offer ? price(data.plans, data.vatRate, 'month', Math.max(seats, minSeats)).net * 12 : 0;
  const addressComplete = !!(address.name && address.street && address.postalCode && address.city);

  const saveAddress = async () => {
    const ok = await send('address', '/api/billing/address', address, 'PATCH');
    if (ok) { toast({ title: 'Rechnungsadresse gespeichert' }); load(); }
  };

  const buy = async () => {
    if (!addressComplete) { toast({ variant: 'destructive', title: 'Bitte zuerst die Rechnungsadresse speichern' }); return; }
    const result = await send('buy', '/api/billing/checkout', { interval, seats: Math.max(seats, minSeats) });
    if (result?.checkoutUrl) window.location.href = result.checkoutUrl;
  };

  const changeSeats = async () => {
    const result = await send('seats', '/api/billing/seats', { seats: newSeats });
    if (!result) return;
    toast({
      title: result.effective === 'now' ? `Paket auf ${result.seats} Mitarbeiter vergrößert` : `Paket ab ${fmtDate(result.effective)}: ${result.seats} Mitarbeiter`,
      description: result.effective === 'now'
        ? `${result.chargedCents ? `Anteiliger Aufpreis ${euro(result.chargedCents)} wird eingezogen. ` : ''}Künftig ${euro(result.nextAmountCents)} je Laufzeit.`
        : `Ab dann ${euro(result.nextAmountCents)} je Laufzeit.`,
    });
    load();
  };

  const openInvoice = async (id: string, number: string) => {
    setPreview({ pdf: null, error: null, title: `Rechnung ${number}` });
    try {
      const res = await fetch(`/api/billing/invoices/${id}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error);
      setPreview({ pdf: buildInvoicePdf(json.data as InvoiceData), error: null, title: `Rechnung ${number}` });
    } catch (e: any) {
      setPreview({ pdf: null, error: e?.message || 'Rechnung konnte nicht erstellt werden', title: `Rechnung ${number}` });
    }
  };

  const e = data?.entitlement;
  const sub = data?.subscription;
  const hasRunning = !!sub && !!sub.period_end && ['active', 'past_due', 'canceled'].includes(sub.status) && e?.state !== 'expired';
  const trialDaysLeft = e?.trialEndsAt ? Math.max(0, Math.ceil((Date.parse(e.trialEndsAt) - Date.now()) / 86_400_000)) : 0;
  const changePreview = data && sub && newSeats ? price(data.plans, data.vatRate, sub.interval, newSeats) : null;

  return (
    <Shell userRole={role} userName={userProfile?.name ?? ''}>
      <div className="space-y-6 max-w-5xl animate-in fade-in duration-500">
        <div>
          <h1 className="text-2xl sm:text-4xl break-words hyphens-auto font-black tracking-tight text-primary uppercase flex items-center gap-3"><CreditCard className="w-8 h-8" /> Abonnement</h1>
          <p className="text-muted-foreground font-medium">Paket, Zahlung und Rechnungen</p>
        </div>

        {error && <p className="text-destructive">{error}</p>}
        {!data ? (
          <div className="flex justify-center py-20"><Loader2 className="w-8 h-8 animate-spin text-muted-foreground" /></div>
        ) : (
          <>
            {data.setup.testMode && (
              <Card className="rounded-2xl border-sky-300 bg-sky-50 shadow-none">
                <CardContent className="p-4 text-sm text-sky-900">
                  <p className="font-bold">Testmodus (Mollie test_-Schlüssel)</p>
                  <p>Zahlungen sind nicht echt. Rechnungen erhalten Nummern TEST-… und sind keine gültigen Rechnungen.</p>
                </CardContent>
              </Card>
            )}
            {data.canManage && (!data.setup.mollie || data.setup.sellerMissing.length > 0 || !data.setup.appUrl) && e?.state !== 'exempt' && (
              <Card className="rounded-2xl border-amber-300 bg-amber-50 shadow-none">
                <CardContent className="p-4 text-sm text-amber-900 flex gap-3">
                  <AlertTriangle className="w-5 h-5 shrink-0" />
                  <div>
                    <p className="font-bold">Abrechnung auf dem Server noch nicht vollständig eingerichtet</p>
                    {!data.setup.mollie && <p>MOLLIE_API_KEY fehlt – ohne ihn ist kein Abschluss möglich.</p>}
                    {!data.setup.appUrl && <p>NEXT_PUBLIC_APP_URL fehlt (öffentliche https-Adresse für den Mollie-Webhook).</p>}
                    {data.setup.sellerMissing.length > 0 && <p>Angaben des Verkäufers für Rechnungen fehlen: {data.setup.sellerMissing.join(', ')}.</p>}
                  </div>
                </CardContent>
              </Card>
            )}

            {returned && e?.state !== 'active' && (
              <Card className="rounded-2xl shadow-none bg-primary/5 border-primary/20">
                <CardContent className="p-4 text-sm flex items-center gap-3">
                  <Loader2 className="w-4 h-4 animate-spin" /> Zahlung wird geprüft – das kann bei Lastschrift einen Moment dauern. Die Seite aktualisiert sich selbst.
                </CardContent>
              </Card>
            )}

            {/* Zustand */}
            <Card className="rounded-3xl border-none shadow-lg">
              <CardContent className="p-6 grid grid-cols-1 md:grid-cols-4 gap-4">
                <Stat icon={<ShieldCheck className="w-4 h-4" />} label="Status" value={
                  e!.state === 'exempt' ? 'Befreit'
                    : e!.state === 'unverified' ? 'E-Mail bestätigen'
                    : e!.state === 'trial' ? `Testphase · noch ${trialDaysLeft} ${trialDaysLeft === 1 ? 'Tag' : 'Tage'}`
                    : e!.state === 'active' ? (e!.cancelAtPeriodEnd ? 'Gekündigt' : 'Aktiv')
                    : e!.state === 'past_due' ? 'Zahlung offen'
                    : 'Nur Lesen'
                } tone={e!.readOnly ? 'bad' : e!.state === 'past_due' || e!.cancelAtPeriodEnd ? 'warn' : 'good'} />
                <Stat icon={<Users className="w-4 h-4" />} label="Mitarbeiter (ohne Admins)" value={`${e!.seatsUsed}${e!.seatLimit != null ? ` / ${e!.seatLimit}` : ''}`} />
                <Stat icon={<CalendarClock className="w-4 h-4" />} label={e!.cancelAtPeriodEnd ? 'Läuft bis' : 'Bezahlt bis'} value={e!.periodEnd ? fmtDate(lastDay(e!.periodEnd)) : '—'} />
                <Stat icon={<Receipt className="w-4 h-4" />} label="Paket" value={sub && hasRunning ? `${sub.interval === 'year' ? 'Jährlich' : 'Monatlich'} · ${sub.seats}${sub.pending_seats ? ` → ${sub.pending_seats}` : ''}` : '—'} />
                {e!.state === 'exempt' && <p className="md:col-span-4 text-sm text-muted-foreground">Ihre Firma ist von der Abrechnung befreit – keine Zahlung nötig.</p>}
                {e!.readOnly && (
                  <p className="md:col-span-4 text-sm text-destructive font-medium">
                    Daten bleiben sichtbar und exportierbar, aber Neues kann nicht gespeichert werden. {data.canManage ? 'Wählen Sie unten ein Paket.' : 'Bitte wenden Sie sich an Ihren Administrator.'}
                  </p>
                )}
                {e!.state === 'past_due' && (
                  <p className="md:col-span-4 text-sm text-amber-800">
                    Die letzte Abbuchung ist fehlgeschlagen. Mollie versucht es erneut; nach 7 Tagen ohne Zahlung können nur noch Daten gelesen werden.
                  </p>
                )}
              </CardContent>
            </Card>

            {/* Paket wählen */}
            {e!.state !== 'exempt' && data.canManage && (!hasRunning || e!.cancelAtPeriodEnd) && (
              <Card className="rounded-3xl border-none shadow-lg">
                <CardContent className="p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="font-black text-lg">{e!.cancelAtPeriodEnd ? 'Neues Paket nach Laufzeitende' : 'Paket wählen'}</p>
                    <Tabs value={interval} onValueChange={v => setInterval(v as BillingInterval)}>
                      <TabsList className="rounded-xl">
                        <TabsTrigger value="month" className="rounded-lg font-bold">Monatlich</TabsTrigger>
                        <TabsTrigger value="year" className="rounded-lg font-bold">Jährlich · 2 Monate gratis</TabsTrigger>
                      </TabsList>
                    </Tabs>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="space-y-3">
                      <Label>Anzahl Mitarbeiter (Admins zählen nicht)</Label>
                      <Input type="number" min={minSeats} max={1000} value={seats} className="h-12 text-lg font-bold w-40"
                        onChange={ev => setSeats(Number(ev.target.value) || minSeats)} />
                      <p className="text-xs text-muted-foreground">
                        Grundpreis enthält {data.plans[interval].includedSeats} Mitarbeiter, jeder weitere {euro(data.plans[interval].extraSeatCents)} {interval === 'year' ? 'pro Jahr' : 'pro Monat'}.
                        Aktuell beschäftigt: {e!.seatsUsed}. Später jederzeit vergrößerbar.
                      </p>
                    </div>
                    {offer && (
                      <div className="rounded-2xl bg-muted/40 p-4 space-y-1.5 text-sm">
                        <Row label={`Grundpreis (${data.plans[interval].includedSeats} Mitarbeiter)`} value={euro(data.plans[interval].baseCents)} />
                        {offer.extra > 0 && <Row label={`${offer.extra} weitere × ${euro(data.plans[interval].extraSeatCents)}`} value={euro(offer.extra * data.plans[interval].extraSeatCents)} />}
                        <Row label="Netto" value={euro(offer.net)} />
                        <Row label={`zzgl. ${data.vatRate} % USt`} value={euro(offer.vat)} />
                        <Row label={interval === 'year' ? 'Gesamt pro Jahr' : 'Gesamt pro Monat'} value={euro(offer.gross)} strong />
                        {interval === 'year' && (
                          <p className="text-xs text-emerald-700 pt-1">≈ {euro(Math.round(offer.net / 12))} netto im Monat · Ersparnis {euro(monthlyEquivalent - offer.net)} netto gegenüber monatlich</p>
                        )}
                      </div>
                    )}
                  </div>
                  <Button className="h-12 rounded-xl font-black gap-2" onClick={buy} disabled={busy !== null || !data.setup.mollie}>
                    {busy === 'buy' ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
                    Weiter zur Zahlung
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    Zahlung über Mollie (SEPA-Lastschrift, Kreditkarte, PayPal …). {e!.state === 'trial' ? 'Die Laufzeit beginnt erst nach der Testphase. ' : ''}
                    Verlängert sich automatisch, jederzeit zum Laufzeitende kündbar. Rechnung kommt automatisch.
                  </p>
                </CardContent>
              </Card>
            )}

            {/* Paket ändern / kündigen */}
            {hasRunning && !e!.cancelAtPeriodEnd && data.canManage && sub && (
              <Card className="rounded-3xl border-none shadow-lg">
                <CardContent className="p-6 space-y-4">
                  <p className="font-black text-lg">Paket ändern</p>
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="space-y-2">
                      <Label>Mitarbeiter</Label>
                      <Input type="number" min={Math.max(data.plans[sub.interval].includedSeats, e!.seatsUsed)} value={newSeats}
                        onChange={ev => setNewSeats(Number(ev.target.value) || 0)} className="h-11 w-32 font-bold" />
                    </div>
                    <Button className="h-11 rounded-xl font-bold" onClick={changeSeats}
                      disabled={busy !== null || !newSeats || newSeats === (sub.pending_seats ?? sub.seats)}>
                      {busy === 'seats' && <Loader2 className="w-4 h-4 animate-spin mr-2" />} Übernehmen
                    </Button>
                  </div>
                  {changePreview && newSeats !== sub.seats && (
                    <p className="text-sm text-muted-foreground">
                      {newSeats > sub.seats
                        ? `Sofort ${newSeats} Mitarbeiter. Für die restliche Laufzeit wird der Unterschied anteilig eingezogen; danach ${euro(changePreview.gross)} je ${sub.interval === 'year' ? 'Jahr' : 'Monat'}.`
                        : `Ab ${fmtDate(sub.period_end)} ${newSeats} Mitarbeiter für ${euro(changePreview.gross)} je ${sub.interval === 'year' ? 'Jahr' : 'Monat'}. Bis dahin bleibt das jetzige Paket.`}
                    </p>
                  )}
                  <div className="pt-3 border-t">
                    <Button variant="ghost" className="text-destructive" onClick={() => setConfirmCancel(true)} disabled={busy !== null}>Abonnement kündigen</Button>
                  </div>
                </CardContent>
              </Card>
            )}
            {hasRunning && e!.cancelAtPeriodEnd && data.canManage && (
              <Card className="rounded-3xl border-none shadow-lg">
                <CardContent className="p-6 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm">Gekündigt – läuft bis {fmtDate(e!.periodEnd ? lastDay(e!.periodEnd) : null)}, danach nur Lesen.</p>
                  <Button variant="outline" className="rounded-xl font-bold" onClick={async () => { if (await send('resume', '/api/billing/resume')) { toast({ title: 'Abonnement läuft weiter' }); load(); } }} disabled={busy !== null}>
                    {busy === 'resume' && <Loader2 className="w-4 h-4 animate-spin mr-2" />} Kündigung zurücknehmen
                  </Button>
                </CardContent>
              </Card>
            )}

            {/* Rechnungsadresse */}
            {e!.state !== 'exempt' && (
              <Card className="rounded-3xl border-none shadow-lg">
                <CardContent className="p-6 space-y-4">
                  <p className="font-black text-lg">Rechnungsadresse</p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <Field label="Firma *" value={address.name} onChange={v => setAddress({ ...address, name: v })} disabled={!data.canManage} />
                    <Field label="E-Mail für Rechnungen" value={address.billingEmail} onChange={v => setAddress({ ...address, billingEmail: v })} disabled={!data.canManage} />
                    <Field label="Straße und Hausnummer *" value={address.street} onChange={v => setAddress({ ...address, street: v })} disabled={!data.canManage} />
                    <div className="grid grid-cols-[110px_1fr] gap-3">
                      <Field label="PLZ *" value={address.postalCode} onChange={v => setAddress({ ...address, postalCode: v })} disabled={!data.canManage} />
                      <Field label="Ort *" value={address.city} onChange={v => setAddress({ ...address, city: v })} disabled={!data.canManage} />
                    </div>
                    <Field label="USt-IdNr. (optional)" value={address.vatId} onChange={v => setAddress({ ...address, vatId: v })} disabled={!data.canManage} placeholder="DE123456789" />
                  </div>
                  {data.canManage && (
                    <Button variant="outline" className="rounded-xl font-bold" onClick={saveAddress} disabled={busy !== null}>
                      {busy === 'address' && <Loader2 className="w-4 h-4 animate-spin mr-2" />} Speichern
                    </Button>
                  )}
                  <p className="text-xs text-muted-foreground">Gilt für künftige Rechnungen. Bereits ausgestellte Rechnungen bleiben unverändert.</p>
                </CardContent>
              </Card>
            )}

            {/* Rechnungen */}
            {data.invoices.length > 0 && (
              <Card className="rounded-3xl border-none shadow-lg">
                <CardContent className="p-6 space-y-3">
                  <p className="font-black text-lg">Rechnungen</p>
                  <div className="divide-y">
                    {data.invoices.map(inv => (
                      <div key={inv.id} className="py-3 flex flex-wrap items-center gap-3">
                        <FileText className="w-4 h-4 text-muted-foreground" />
                        <span className="font-bold w-36">{inv.number}</span>
                        <span className="text-sm text-muted-foreground w-24">{fmtDate(inv.issued_at)}</span>
                        <span className="text-sm flex-1 min-w-[200px] truncate">{inv.lines[0]?.description}</span>
                        <span className="font-bold tabular-nums">{euro(inv.gross_cents)}</span>
                        <Button variant="outline" size="sm" className="rounded-lg" onClick={() => openInvoice(inv.id, inv.number)}>PDF ansehen</Button>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}
          </>
        )}
      </div>

      <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Abonnement kündigen?</AlertDialogTitle>
            <AlertDialogDescription>
              Es läuft bis {fmtDate(e?.periodEnd ? lastDay(e.periodEnd) : null)} weiter und wird nicht verlängert. Danach können alle Daten weiter
              gelesen und exportiert werden, aber nichts Neues gespeichert. Bis dahin können Sie die Kündigung zurücknehmen.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Abbrechen</AlertDialogCancel>
            <AlertDialogAction onClick={async () => { if (await send('cancel', '/api/billing/cancel')) { toast({ title: 'Gekündigt' }); load(); } }}>Kündigen</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <PdfPreviewDialog
        open={preview !== null}
        onOpenChange={open => { if (!open) setPreview(null); }}
        pdf={preview?.pdf ?? null}
        error={preview?.error}
        title={preview?.title ?? ''}
      />
    </Shell>
  );
}

function Stat({ icon, label, value, tone }: { icon: React.ReactNode; label: string; value: string; tone?: 'good' | 'warn' | 'bad' }) {
  const color = tone === 'bad' ? 'text-destructive' : tone === 'warn' ? 'text-amber-700' : tone === 'good' ? 'text-emerald-700' : 'text-foreground';
  return (
    <div className="rounded-2xl bg-muted/40 p-4">
      <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">{icon}{label}</p>
      <p className={`text-lg font-black mt-1 ${color}`}>{value}</p>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? 'font-black text-base pt-1 border-t' : ''}`}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}</span><span className="tabular-nums">{value}</span>
    </div>
  );
}

function Field({ label, value, onChange, disabled, placeholder }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean; placeholder?: string }) {
  const id = React.useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} value={value} onChange={ev => onChange(ev.target.value)} disabled={disabled} placeholder={placeholder} className="h-11" />
    </div>
  );
}

export default function AbonnementPage() {
  return <Suspense fallback={null}><AbonnementInner /></Suspense>;
}
