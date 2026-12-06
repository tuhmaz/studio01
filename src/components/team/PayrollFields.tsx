"use client";

/**
 * Lohn-, Steuer-, SV- und Bankdaten im Dialog „Mitarbeiter bearbeiten“.
 * Grundlage für die Entgeltabrechnung und die Entgeltbescheinigung (EBV § 1).
 */
import React from 'react';
import { AlertTriangle, Banknote, CheckCircle2, HeartPulse, Landmark, UserRound, Wallet } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { KONFESSIONEN } from '@/lib/payroll/params';
import { formatIban, isValidIban, isValidSteuerId, isValidSvNr } from '@/lib/payroll/validate';

export const BUNDESLAENDER = [
  { code: 'BW', name: 'Baden-Württemberg' }, { code: 'BY', name: 'Bayern' }, { code: 'BE', name: 'Berlin' },
  { code: 'BB', name: 'Brandenburg' }, { code: 'HB', name: 'Bremen' }, { code: 'HH', name: 'Hamburg' },
  { code: 'HE', name: 'Hessen' }, { code: 'MV', name: 'Mecklenburg-Vorpommern' }, { code: 'NI', name: 'Niedersachsen' },
  { code: 'NW', name: 'Nordrhein-Westfalen' }, { code: 'RP', name: 'Rheinland-Pfalz' }, { code: 'SL', name: 'Saarland' },
  { code: 'SN', name: 'Sachsen' }, { code: 'ST', name: 'Sachsen-Anhalt' }, { code: 'SH', name: 'Schleswig-Holstein' },
  { code: 'TH', name: 'Thüringen' },
];

const MINDESTLOHN = 13.9;
const MINIJOB_GRENZE = 603;

export interface PayrollForm {
  contractType: 'MINIJOB' | 'MIDIJOB' | 'VOLLZEIT' | 'TEILZEIT';
  payType: 'HOURLY' | 'MONTHLY';
  hourlyRate: number;
  monthlySalary: string;
  weeklyHours: string;
  monthlyTargetHours: string;
  statusTaetigkeit: string;
  taxClass: number;
  kinderfreibetraege: string;
  konfession: string;
  bundesland: string;
  steuerId: string;
  svNr: string;
  krankenkasse: string;
  kvArt: 'GKV' | 'PKV';
  kvZusatzRate: string;
  pkvBeitrag: string;
  pvKinder: string;
  pvElternschaft: boolean;
  minijobRvBefreit: boolean;
  personalNr: string;
  birthDate: string;
  street: string;
  postalCode: string;
  city: string;
  paymentMethod: 'UEBERWEISUNG' | 'BAR';
  accountHolder: string;
  iban: string;
  bic: string;
  /** Arbeitszeitkonto auch ohne Minijob führen (nur Stundenlohn) */
  zeitkontoEnabled: boolean;
  /** Anfangsbestand des Arbeitszeitkontos, Stunden („12,5“ oder „12:30“) */
  zeitkontoStart: string;
}

export const EMPTY_PAYROLL: PayrollForm = {
  contractType: 'VOLLZEIT', payType: 'HOURLY', hourlyRate: 15, monthlySalary: '', weeklyHours: '',
  monthlyTargetHours: '', statusTaetigkeit: '', taxClass: 1, kinderfreibetraege: '0', konfession: '',
  bundesland: 'ST', steuerId: '', svNr: '', krankenkasse: '', kvArt: 'GKV', kvZusatzRate: '2.9', pkvBeitrag: '',
  pvKinder: '0', pvElternschaft: false, minijobRvBefreit: false, personalNr: '', birthDate: '', street: '',
  postalCode: '', city: '', paymentMethod: 'UEBERWEISUNG', accountHolder: '', iban: '', bic: '',
  zeitkontoEnabled: false, zeitkontoStart: '',
};

/** „12:30“ oder „12,5“ → Minuten; leer → 0; ungültig → null */
export function parseHours(v: string): number | null {
  const t = v.trim();
  if (!t) return 0;
  const hm = /^(\d{1,3}):([0-5]\d)$/.exec(t);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 60) : null;
}

export function formatHours(minutes: number): string {
  const m = Math.round(minutes);
  return `${m < 0 ? '−' : ''}${Math.floor(Math.abs(m) / 60)}:${String(Math.abs(m) % 60).padStart(2, '0')}`;
}

const s = (v: unknown) => (v == null ? '' : String(v));

export function payrollFromRow(row: Record<string, any> | null | undefined): PayrollForm {
  if (!row) return { ...EMPTY_PAYROLL };
  return {
    contractType: row.contract_type ?? 'VOLLZEIT',
    payType: row.pay_type === 'MONTHLY' ? 'MONTHLY' : 'HOURLY',
    hourlyRate: Number(row.hourly_rate ?? 15),
    monthlySalary: s(row.monthly_salary),
    weeklyHours: s(row.weekly_hours),
    monthlyTargetHours: s(row.monthly_target_hours),
    statusTaetigkeit: s(row.status_taetigkeit),
    taxClass: Number(row.tax_class ?? 1),
    kinderfreibetraege: s(row.kinderfreibetraege ?? row.kinder ?? 0),
    konfession: s(row.konfession ?? (row.has_church_tax ? 'ev' : '')),
    bundesland: row.bundesland || 'ST',
    steuerId: s(row.steuer_id),
    svNr: s(row.sv_nr),
    krankenkasse: s(row.krankenkasse),
    kvArt: row.kv_art === 'PKV' ? 'PKV' : 'GKV',
    kvZusatzRate: s(row.kv_zusatz_rate ?? 2.9),
    pkvBeitrag: s(row.pkv_beitrag),
    pvKinder: s(row.pv_kinder ?? row.kinder ?? 0),
    pvElternschaft: !!row.pv_elternschaft,
    minijobRvBefreit: !!row.minijob_rv_befreit,
    personalNr: s(row.personal_nr),
    birthDate: s(row.birth_date).slice(0, 10),
    street: s(row.street),
    postalCode: s(row.postal_code),
    city: s(row.city),
    paymentMethod: row.payment_method === 'BAR' ? 'BAR' : 'UEBERWEISUNG',
    accountHolder: s(row.account_holder),
    iban: row.iban ? formatIban(row.iban) : '',
    bic: s(row.bic),
    zeitkontoEnabled: !!row.zeitkonto_enabled,
    zeitkontoStart: Number(row.zeitkonto_start_minutes ?? 0) ? formatHours(Number(row.zeitkonto_start_minutes)) : '',
  };
}

const numOrNull = (v: string) => {
  const n = Number(String(v).replace(',', '.'));
  return v.trim() === '' || !Number.isFinite(n) ? null : n;
};
const textOrNull = (v: string) => (v.trim() === '' ? null : v.trim());

/** Spalten für /api/data (users). */
export function payrollToRow(f: PayrollForm) {
  const pvKinder = Math.max(0, Math.floor(numOrNull(f.pvKinder) ?? 0));
  return {
    contract_type: f.contractType,
    pay_type: f.payType,
    hourly_rate: f.hourlyRate || 0,
    monthly_salary: f.payType === 'MONTHLY' ? numOrNull(f.monthlySalary) : null,
    weekly_hours: numOrNull(f.weeklyHours),
    monthly_target_hours: numOrNull(f.monthlyTargetHours) == null ? null : Math.round(numOrNull(f.monthlyTargetHours)!),
    status_taetigkeit: textOrNull(f.statusTaetigkeit),
    tax_class: f.taxClass || 1,
    kinderfreibetraege: numOrNull(f.kinderfreibetraege) ?? 0,
    kinder: pvKinder,
    konfession: textOrNull(f.konfession),
    bundesland: f.bundesland || 'ST',
    steuer_id: textOrNull(f.steuerId),
    sv_nr: textOrNull(f.svNr),
    krankenkasse: textOrNull(f.krankenkasse),
    kv_art: f.kvArt,
    kv_zusatz_rate: numOrNull(f.kvZusatzRate) ?? 2.9,
    pkv_beitrag: f.kvArt === 'PKV' ? numOrNull(f.pkvBeitrag) : null,
    pv_kinder: pvKinder,
    pv_elternschaft: f.pvElternschaft || pvKinder > 0,
    minijob_rv_befreit: f.contractType === 'MINIJOB' ? f.minijobRvBefreit : false,
    personal_nr: textOrNull(f.personalNr),
    birth_date: textOrNull(f.birthDate),
    street: textOrNull(f.street),
    postal_code: textOrNull(f.postalCode),
    city: textOrNull(f.city),
    payment_method: f.paymentMethod,
    account_holder: textOrNull(f.accountHolder),
    iban: textOrNull(f.iban),
    bic: textOrNull(f.bic),
    zeitkonto_enabled: f.payType === 'HOURLY' && f.contractType !== 'MINIJOB' ? f.zeitkontoEnabled : false,
    zeitkonto_start_minutes: parseHours(f.zeitkontoStart) ?? 0,
  };
}

/** Fehler, die das Speichern verhindern (Rest sind Hinweise). */
export function payrollErrors(f: PayrollForm): string[] {
  const errors: string[] = [];
  if (f.iban.trim() && !isValidIban(f.iban)) errors.push('Die IBAN ist ungültig (Prüfsumme).');
  if (f.payType === 'MONTHLY' && !(numOrNull(f.monthlySalary)! > 0)) errors.push('Bitte ein Monatsgehalt angeben.');
  if (f.steuerId.trim() && !/^\d{11}$/.test(f.steuerId.replace(/\s+/g, ''))) errors.push('Die Steuer-ID hat 11 Ziffern.');
  const kfb = numOrNull(f.kinderfreibetraege) ?? 0;
  if (kfb < 0 || Math.round(kfb * 2) !== kfb * 2) errors.push('Kinderfreibeträge nur in Schritten von 0,5.');
  const start = parseHours(f.zeitkontoStart);
  if (start == null || start > 744 * 60) errors.push('Anfangsbestand Arbeitszeitkonto: bitte als 12:30 oder 12,5 Stunden eingeben.');
  return errors;
}

function Field({ label, hint, children, className }: { label: string; hint?: React.ReactNode; children: React.ReactNode; className?: string }) {
  const id = React.useId();
  const child = React.isValidElement(children) ? React.cloneElement(children as React.ReactElement<any>, { id }) : children;
  return (
    <div className={`space-y-1.5 ${className ?? ''}`}>
      <Label htmlFor={id} className="text-xs font-bold">{label}</Label>
      {child}
      {hint && <div className="text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

function Check({ ok, text }: { ok: boolean; text: string }) {
  return ok
    ? <span className="inline-flex items-center gap-1 text-emerald-700"><CheckCircle2 className="w-3 h-3" />{text}</span>
    : <span className="inline-flex items-center gap-1 text-amber-700"><AlertTriangle className="w-3 h-3" />{text}</span>;
}

export function PayrollFields({ value, onChange, disabled }: { value: PayrollForm; onChange: (v: PayrollForm) => void; disabled?: boolean }) {
  const set = <K extends keyof PayrollForm>(k: K, v: PayrollForm[K]) => onChange({ ...value, [k]: v });
  const f = value;
  const isMinijob = f.contractType === 'MINIJOB';
  const salary = numOrNull(f.monthlySalary);
  const weekly = numOrNull(f.weeklyHours);
  const effectiveRate = f.payType === 'MONTHLY' && salary && weekly ? salary / (weekly * 13 / 3) : null;
  const minijobHours = f.hourlyRate > 0 ? Math.floor((MINIJOB_GRENZE / f.hourlyRate) * 10) / 10 : null;
  const input = 'h-11';

  return (
    <Tabs defaultValue="lohn" className="w-full">
      <TabsList className="grid grid-cols-4 h-auto rounded-xl">
        <TabsTrigger value="lohn" className="text-xs font-bold py-2 gap-1"><Wallet className="w-3.5 h-3.5" />Vertrag & Lohn</TabsTrigger>
        <TabsTrigger value="steuer" className="text-xs font-bold py-2 gap-1"><Landmark className="w-3.5 h-3.5" />Steuer</TabsTrigger>
        <TabsTrigger value="sv" className="text-xs font-bold py-2 gap-1"><HeartPulse className="w-3.5 h-3.5" />Sozialvers.</TabsTrigger>
        <TabsTrigger value="person" className="text-xs font-bold py-2 gap-1"><Banknote className="w-3.5 h-3.5" />Person & Bank</TabsTrigger>
      </TabsList>

      <fieldset disabled={disabled} className="contents">
        <TabsContent value="lohn" className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 data-[state=inactive]:hidden">
          <Field label="Beschäftigungsart">
            <Select value={f.contractType} onValueChange={v => set('contractType', v as PayrollForm['contractType'])}>
              <SelectTrigger className={input}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="VOLLZEIT">Vollzeit</SelectItem>
                <SelectItem value="TEILZEIT">Teilzeit</SelectItem>
                <SelectItem value="MIDIJOB">Midijob (603,01 – 2.000 €)</SelectItem>
                <SelectItem value="MINIJOB">Minijob (bis 603 €)</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Vergütung">
            <Select value={f.payType} onValueChange={v => set('payType', v as PayrollForm['payType'])}>
              <SelectTrigger className={input}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="HOURLY">Stundenlohn (nach Zeiterfassung)</SelectItem>
                <SelectItem value="MONTHLY">Festes Monatsgehalt</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {f.payType === 'HOURLY' ? (
            <Field label="Stundenlohn brutto (€)" hint={
              f.hourlyRate > 0 && f.hourlyRate < MINDESTLOHN
                ? <span className="text-red-600 font-bold">Unter dem Mindestlohn ({MINDESTLOHN.toFixed(2).replace('.', ',')} €)</span>
                : isMinijob && minijobHours ? `Minijob: bis ${String(minijobHours).replace('.', ',')} Std./Monat; Mehrstunden gehen ins Arbeitszeitkonto.` : undefined
            }>
              <Input className={input} type="number" step="0.01" min="0" value={f.hourlyRate}
                onChange={e => set('hourlyRate', parseFloat(e.target.value) || 0)} />
            </Field>
          ) : (
            <Field label="Monatsgehalt brutto (€)" hint={effectiveRate
              ? <span className={effectiveRate < MINDESTLOHN ? 'text-red-600 font-bold' : ''}>≈ {effectiveRate.toFixed(2).replace('.', ',')} €/Std.{effectiveRate < MINDESTLOHN ? ' – unter Mindestlohn' : ''}</span>
              : 'Wochenstunden eintragen, um den Mindestlohn zu prüfen.'}>
              <Input className={input} type="number" step="0.01" min="0" value={f.monthlySalary}
                onChange={e => set('monthlySalary', e.target.value)} />
            </Field>
          )}
          <Field label="Wochenarbeitszeit (Std.)">
            <Input className={input} type="number" step="0.5" min="0" value={f.weeklyHours} onChange={e => set('weeklyHours', e.target.value)} />
          </Field>
          <Field label="Sollstunden pro Monat" hint={isMinijob ? 'Grundlage für die 50 %-Grenze des Arbeitszeitkontos (MiLoG).' : 'Darüber gilt der Überstundenzuschlag (Einstellungen).'}>
            <Input className={input} type="number" min="0" value={f.monthlyTargetHours} onChange={e => set('monthlyTargetHours', e.target.value)} />
          </Field>
          <Field label="Tätigkeit">
            <Input className={input} placeholder="z. B. Hausmeister, Reinigungskraft" value={f.statusTaetigkeit} onChange={e => set('statusTaetigkeit', e.target.value)} />
          </Field>
          {f.payType === 'HOURLY' && !isMinijob && (
            <label className="md:col-span-2 flex items-start justify-between gap-4 rounded-xl border bg-muted/30 p-3">
              <span className="text-sm">
                <span className="font-bold block">Arbeitszeitkonto führen</span>
                <span className="text-muted-foreground text-xs">
                  Ausgezahlt werden die Sollstunden (oder festgelegte Stunden), beim Midijob höchstens bis 2.000 €; Mehrstunden gehen aufs Konto.
                  Schriftliche Vereinbarung nötig; Ausgleich innerhalb von 12 Monaten (§ 2 Abs. 2 MiLoG).
                </span>
              </span>
              <Switch checked={f.zeitkontoEnabled} onCheckedChange={v => set('zeitkontoEnabled', v)} />
            </label>
          )}
          {f.payType === 'HOURLY' && (isMinijob || f.zeitkontoEnabled) && (
            <Field label="Anfangsbestand Arbeitszeitkonto (Std.)" hint={
              parseHours(f.zeitkontoStart) == null
                ? <span className="text-red-600 font-bold">Bitte als 12:30 oder 12,5 eingeben.</span>
                : 'Guthaben bei Einführung. Gilt bis zur ersten abgeschlossenen Abrechnung; danach Korrekturen in der Lohnabrechnung buchen.'
            }>
              <Input className={input} inputMode="decimal" placeholder="0:00" value={f.zeitkontoStart}
                onChange={e => set('zeitkontoStart', e.target.value)} />
            </Field>
          )}
          {isMinijob && (
            <label className="md:col-span-2 flex items-start justify-between gap-4 rounded-xl border bg-muted/30 p-3">
              <span className="text-sm">
                <span className="font-bold block">Von der Rentenversicherungspflicht befreit</span>
                <span className="text-muted-foreground text-xs">Nur mit schriftlichem Befreiungsantrag. Sonst zahlt der Minijobber 3,6 % Eigenanteil.</span>
              </span>
              <Switch checked={f.minijobRvBefreit} onCheckedChange={v => set('minijobRvBefreit', v)} />
            </label>
          )}
        </TabsContent>

        <TabsContent value="steuer" className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 data-[state=inactive]:hidden">
          <Field label="Steuer-ID" hint={f.steuerId.trim()
            ? <Check ok={isValidSteuerId(f.steuerId)} text={isValidSteuerId(f.steuerId) ? 'Prüfziffer korrekt' : 'Prüfziffer stimmt nicht – bitte prüfen'} />
            : <span className="text-amber-700">Ohne Steuer-ID wird Steuerklasse VI angewendet (§ 39c EStG).</span>}>
            <Input className={input} inputMode="numeric" placeholder="11 Ziffern" value={f.steuerId} onChange={e => set('steuerId', e.target.value)} />
          </Field>
          <Field label="Steuerklasse">
            <Select value={String(f.taxClass)} onValueChange={v => set('taxClass', Number(v))}>
              <SelectTrigger className={input}><SelectValue /></SelectTrigger>
              <SelectContent>{[1, 2, 3, 4, 5, 6].map(c => <SelectItem key={c} value={String(c)}>Steuerklasse {['I', 'II', 'III', 'IV', 'V', 'VI'][c - 1]}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Kinderfreibeträge (laut ELStAM)" hint="0,5 je Kind bei getrennter Zuordnung, sonst 1,0.">
            <Input className={input} type="number" step="0.5" min="0" value={f.kinderfreibetraege} onChange={e => set('kinderfreibetraege', e.target.value)} />
          </Field>
          <Field label="Konfession (Kirchensteuer)">
            <Select value={f.konfession || 'none'} onValueChange={v => set('konfession', v === 'none' ? '' : v)}>
              <SelectTrigger className={input}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">keine Kirchensteuer</SelectItem>
                {KONFESSIONEN.map(k => <SelectItem key={k.code} value={k.code}>{k.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Bundesland der Betriebsstätte" hint="Bestimmt Kirchensteuersatz (8 % BY/BW, sonst 9 %) und den PV-Satz in Sachsen." className="md:col-span-2">
            <Select value={f.bundesland} onValueChange={v => set('bundesland', v)}>
              <SelectTrigger className={input}><SelectValue /></SelectTrigger>
              <SelectContent>{BUNDESLAENDER.map(b => <SelectItem key={b.code} value={b.code}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
        </TabsContent>

        <TabsContent value="sv" className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 data-[state=inactive]:hidden">
          <Field label="Sozialversicherungsnummer" hint={f.svNr.trim()
            ? <Check ok={isValidSvNr(f.svNr)} text={isValidSvNr(f.svNr) ? 'Prüfziffer korrekt' : 'Format/Prüfziffer stimmt nicht – bitte prüfen'} />
            : 'z. B. 65 180539 W 00 1'}>
            <Input className={input} value={f.svNr} onChange={e => set('svNr', e.target.value.toUpperCase())} />
          </Field>
          <Field label="Krankenversicherung">
            <Select value={f.kvArt} onValueChange={v => set('kvArt', v as PayrollForm['kvArt'])}>
              <SelectTrigger className={input}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="GKV">gesetzlich versichert</SelectItem>
                <SelectItem value="PKV">privat versichert</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label={f.kvArt === 'PKV' ? 'Krankenkasse für RV/AV-Meldung' : 'Krankenkasse (Einzugsstelle)'}
            hint={isMinijob ? 'Bei Minijobs ist die Minijob-Zentrale Einzugsstelle; die Krankenkasse wird trotzdem gemeldet.' : undefined}>
            <Input className={input} placeholder="z. B. AOK Sachsen-Anhalt, TK, Barmer" value={f.krankenkasse} onChange={e => set('krankenkasse', e.target.value)} />
          </Field>
          {f.kvArt === 'GKV' ? (
            <Field label="Zusatzbeitrag der Krankenkasse (%)" hint="Durchschnitt 2026: 2,9 %. Kassenindividuellen Satz eintragen.">
              <Input className={input} type="number" step="0.01" min="0" max="6" value={f.kvZusatzRate} onChange={e => set('kvZusatzRate', e.target.value)} />
            </Field>
          ) : (
            <Field label="PKV-Beitrag pro Monat (Basis KV + PV, €)" hint="Grundlage für den steuerfreien Arbeitgeberzuschuss.">
              <Input className={input} type="number" step="0.01" min="0" value={f.pkvBeitrag} onChange={e => set('pkvBeitrag', e.target.value)} />
            </Field>
          )}
          <Field label="Kinder unter 25 Jahren (Pflegeversicherung)" hint="Ab dem 2. Kind sinkt der PV-Beitrag um je 0,25 % (bis zum 5. Kind).">
            <Input className={input} type="number" min="0" value={f.pvKinder} onChange={e => set('pvKinder', e.target.value)} />
          </Field>
          <label className="flex items-start justify-between gap-4 rounded-xl border bg-muted/30 p-3 self-end">
            <span className="text-sm">
              <span className="font-bold block">Elterneigenschaft nachgewiesen</span>
              <span className="text-muted-foreground text-xs">Auch für ältere Kinder – sonst Kinderlosenzuschlag 0,6 % ab 23 Jahren.</span>
            </span>
            <Switch checked={f.pvElternschaft} onCheckedChange={v => set('pvElternschaft', v)} />
          </label>
        </TabsContent>

        <TabsContent value="person" className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 data-[state=inactive]:hidden">
          <Field label="Personalnummer">
            <Input className={input} value={f.personalNr} onChange={e => set('personalNr', e.target.value)} />
          </Field>
          <Field label="Geburtsdatum">
            <Input className={input} type="date" value={f.birthDate} onChange={e => set('birthDate', e.target.value)} />
          </Field>
          <Field label="Straße und Hausnummer" className="md:col-span-2">
            <Input className={input} value={f.street} onChange={e => set('street', e.target.value)} />
          </Field>
          <Field label="PLZ">
            <Input className={input} inputMode="numeric" value={f.postalCode} onChange={e => set('postalCode', e.target.value)} />
          </Field>
          <Field label="Ort">
            <Input className={input} value={f.city} onChange={e => set('city', e.target.value)} />
          </Field>
          <div className="md:col-span-2 border-t pt-3 flex items-center gap-2 text-xs font-black uppercase tracking-widest text-primary">
            <UserRound className="w-4 h-4" /> Auszahlung
          </div>
          <Field label="Zahlungsart">
            <Select value={f.paymentMethod} onValueChange={v => set('paymentMethod', v as PayrollForm['paymentMethod'])}>
              <SelectTrigger className={input}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="UEBERWEISUNG">Überweisung</SelectItem>
                <SelectItem value="BAR">Barauszahlung (gegen Quittung)</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Kontoinhaber" hint="Leer = Name des Mitarbeiters">
            <Input className={input} value={f.accountHolder} onChange={e => set('accountHolder', e.target.value)} />
          </Field>
          <Field label="IBAN" hint={f.iban.trim() ? <Check ok={isValidIban(f.iban)} text={isValidIban(f.iban) ? 'IBAN gültig' : 'IBAN ungültig'} /> : undefined}>
            <Input className={`${input} font-mono`} placeholder="DE00 0000 0000 0000 0000 00" value={f.iban}
              onChange={e => set('iban', e.target.value.toUpperCase())}
              onBlur={() => isValidIban(f.iban) && set('iban', formatIban(f.iban))} />
          </Field>
          <Field label="BIC (optional)">
            <Input className={`${input} font-mono`} value={f.bic} onChange={e => set('bic', e.target.value.toUpperCase())} />
          </Field>
        </TabsContent>
      </fieldset>
    </Tabs>
  );
}
