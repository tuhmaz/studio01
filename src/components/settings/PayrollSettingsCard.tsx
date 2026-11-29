'use client';

/**
 * Einstellungen der Lohnabrechnung: Betriebsnummer, Umlagesätze U1/U2,
 * Überstundenzuschlag und Firmenkonto für SEPA-Lohnüberweisungen.
 */
import { cloneElement, useEffect, useId, useState } from 'react';
import { CheckCircle2, Loader2, Save, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { formatIban, isValidIban } from '@/lib/payroll/validate';

interface Form {
  betriebsnummer: string;
  u1: string;
  u2: string;
  overtime: string;
  iban: string;
  bic: string;
  holder: string;
}

function F({ label, hint, children }: { label: string; hint?: string; children: React.ReactElement<any> }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs font-black uppercase tracking-widest text-muted-foreground">{label}</Label>
      {cloneElement(children, { id })}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function PayrollSettingsCard({ companyId }: { companyId: string }) {
  const { toast } = useToast();
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!companyId) return;
    fetch('/api/data', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'query', table: 'companies', filters: { id: companyId },
        select: 'id,betriebsnummer,payroll_u1_rate,payroll_u2_rate,payroll_overtime_pct,payroll_iban,payroll_bic,payroll_account_holder',
      }),
    }).then(r => r.json()).then(j => {
      const c = j?.data?.[0] ?? {};
      setForm({
        betriebsnummer: c.betriebsnummer ?? '',
        u1: String(c.payroll_u1_rate ?? 0),
        u2: String(c.payroll_u2_rate ?? 0),
        overtime: String(c.payroll_overtime_pct ?? 25),
        iban: c.payroll_iban ? formatIban(c.payroll_iban) : '',
        bic: c.payroll_bic ?? '',
        holder: c.payroll_account_holder ?? '',
      });
    }).catch(() => setForm(null));
  }, [companyId]);

  if (!form) return null;
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => { setSaved(false); setForm({ ...form, [k]: e.target.value }); };
  const ibanBad = !!form.iban.trim() && !isValidIban(form.iban);

  const save = async () => {
    const u1 = Number(form.u1.replace(',', '.'));
    const u2 = Number(form.u2.replace(',', '.'));
    const ot = Number(form.overtime.replace(',', '.'));
    if (![u1, u2, ot].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) {
      toast({ variant: 'destructive', title: 'Ungültige Prozentwerte' });
      return;
    }
    if (ibanBad) {
      toast({ variant: 'destructive', title: 'IBAN des Firmenkontos ist ungültig' });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/data', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update', table: 'companies', filters: { id: companyId },
          data: {
            betriebsnummer: form.betriebsnummer.trim() || null,
            payroll_u1_rate: u1, payroll_u2_rate: u2, payroll_overtime_pct: ot,
            payroll_iban: form.iban.trim() || null,
            payroll_bic: form.bic.trim().toUpperCase() || null,
            payroll_account_holder: form.holder.trim() || null,
          },
        }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok) throw new Error(j?.error ?? 'Speichern fehlgeschlagen');
      setSaved(true);
      toast({ title: 'Lohnabrechnung gespeichert' });
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Nicht gespeichert', description: e?.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="rounded-3xl border-none shadow-lg">
      <CardContent className="p-8 space-y-6">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-xl bg-primary/10"><Wallet className="w-5 h-5 text-primary" /></div>
          <div className="flex-1">
            <p className="font-black text-lg">Lohnabrechnung</p>
            <p className="text-sm text-muted-foreground">
              Angaben für Entgeltabrechnung, Arbeitgeberkosten und SEPA-Lohnüberweisung. Die Umlagesätze U1/U2 stehen im
              Beitragsbescheid Ihrer Krankenkasse (für Minijobs gelten automatisch 0,8 % / 0,22 %).
            </p>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <F label="Betriebsnummer" hint="8 Ziffern, von der Bundesagentur für Arbeit">
            <Input className="h-11 rounded-xl" inputMode="numeric" value={form.betriebsnummer} onChange={set('betriebsnummer')} />
          </F>
          <F label="Umlage U1 (%)" hint="Krankheit, reguläre Beschäftigte">
            <Input className="h-11 rounded-xl" type="number" step="0.01" min="0" value={form.u1} onChange={set('u1')} />
          </F>
          <F label="Umlage U2 (%)" hint="Mutterschaft">
            <Input className="h-11 rounded-xl" type="number" step="0.01" min="0" value={form.u2} onChange={set('u2')} />
          </F>
          <F label="Überstundenzuschlag (%)" hint="Ab den Sollstunden, 0 = kein Zuschlag">
            <Input className="h-11 rounded-xl" type="number" step="1" min="0" value={form.overtime} onChange={set('overtime')} />
          </F>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-[2fr_1fr_2fr] gap-4">
          <F label="Firmenkonto IBAN (Lohnzahlung)" hint={ibanBad ? 'IBAN ungültig' : 'Auftraggeberkonto in der SEPA-Datei'}>
            <Input className={`h-11 rounded-xl font-mono ${ibanBad ? 'border-red-400' : ''}`} value={form.iban} onChange={set('iban')}
              onBlur={() => isValidIban(form.iban) && setForm({ ...form, iban: formatIban(form.iban) })} />
          </F>
          <F label="BIC (optional)">
            <Input className="h-11 rounded-xl font-mono" value={form.bic} onChange={set('bic')} />
          </F>
          <F label="Kontoinhaber" hint="Leer = Firmenname">
            <Input className="h-11 rounded-xl" value={form.holder} onChange={set('holder')} />
          </F>
        </div>
        <div className="flex justify-end">
          <Button onClick={save} disabled={busy} className="rounded-xl font-black gap-2">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : saved ? <CheckCircle2 className="w-4 h-4" /> : <Save className="w-4 h-4" />}
            Lohneinstellungen speichern
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
