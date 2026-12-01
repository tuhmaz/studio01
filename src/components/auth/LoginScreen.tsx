'use client';

/**
 * Startseite der App (mbj.news): Anmeldung, daneben kurz, was Hausmeister Pro
 * ist – mit Wegen zur Live-Demo, zur Registrierung und zur Produktseite.
 * Impressum und Datenschutz sind von jeder Seite aus erreichbar (§ 5 DDG).
 */
import Link from 'next/link';
import Image from 'next/image';
import { useState } from 'react';
import {
  ArrowRight, CalendarRange, Eye, EyeOff, Loader2, Lock, Mail, MapPin, PlayCircle, ReceiptEuro, Smartphone, Snowflake,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/db/provider';

export interface LoginScreenProps {
  signupEnabled: boolean;
  resetEnabled: boolean;
  demoEnabled: boolean;
  trialDays: number;
  /** Produktseite (z. B. https://demo.mbj.news) oder null */
  productUrl: string | null;
  impressumUrl: string;
  datenschutzUrl: string;
  companyName: string | null;
}

const FEATURES = [
  { icon: CalendarRange, title: 'Einsatzplanung', text: 'Objekte, Touren und Teams – Woche für Woche im Blick.' },
  { icon: Smartphone, title: 'Mitarbeiter-App', text: 'Zeiten, Fotos und Leistungsnachweise direkt vom Objekt.' },
  { icon: Snowflake, title: 'Winterdienst', text: 'Lückenlose Streuprotokolle für die Verkehrssicherungspflicht.' },
  { icon: ReceiptEuro, title: 'Lohnabrechnung', text: 'Arbeitszeitnachweise und Lohnzettel nach amtlichem PAP.' },
];

export function LoginScreen(p: LoginScreenProps) {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email.trim(), password);
      // Weiterleitung übernimmt der AuthGuard, sobald die Sitzung steht.
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen. Bitte Zugangsdaten prüfen.');
      setBusy(false);
    }
  };

  const year = new Date().getFullYear();

  return (
    <div className="min-h-screen grid lg:grid-cols-[1.05fr_1fr] bg-slate-50">
      {/* ── Produkt ─────────────────────────────────────────────────── */}
      <aside className="relative hidden lg:flex flex-col justify-between gap-8 overflow-hidden bg-[#1f3f86] text-white px-12 py-10 xl:px-16 min-h-screen">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_20%_10%,rgba(255,255,255,0.14),transparent_45%),radial-gradient(circle_at_90%_90%,rgba(56,189,248,0.25),transparent_40%)]" />
        <div className="relative flex items-center gap-3">
          <span className="grid place-items-center w-11 h-11 rounded-2xl bg-white/15"><MapPin className="w-6 h-6" /></span>
          <span className="text-xl font-black tracking-tight">Hausmeister Pro</span>
        </div>

        <div className="relative space-y-7 max-w-xl">
          <div className="space-y-3">
            <h1 className="text-4xl xl:text-[2.75rem] font-black leading-[1.08] tracking-tight">
              Betriebsführung für Hausmeisterdienste.
            </h1>
            <p className="text-lg text-white/75">
              Planung, Zeiterfassung, Winterdienst und Abrechnung in einem System – entwickelt aus dem eigenen Betrieb heraus.
            </p>
          </div>
          <ul className="grid grid-cols-2 gap-x-6 gap-y-5">
            {FEATURES.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex gap-3">
                <span className="grid place-items-center w-9 h-9 shrink-0 rounded-xl bg-white/10 ring-1 ring-white/10">
                  <Icon className="w-[18px] h-[18px] text-sky-300" />
                </span>
                <span>
                  <span className="block font-bold leading-tight">{title}</span>
                  <span className="block text-sm text-white/65 leading-snug mt-0.5">{text}</span>
                </span>
              </li>
            ))}
          </ul>
          {/* Bildschirmfoto nur, wenn genug Höhe da ist – sonst würde es abgeschnitten. */}
          <div className="hidden [@media(min-height:940px)]:block rounded-2xl overflow-hidden ring-1 ring-white/15 shadow-2xl shadow-black/30">
            <Image
              src="/marketing/dashboard.jpg" alt="Übersicht in Hausmeister Pro" width={1440} height={900}
              className="w-full h-auto" priority
            />
          </div>
        </div>

        <div className="relative flex items-center justify-between text-sm text-white/60">
          <span>© {year} {p.companyName ?? 'Hausmeister Pro'}</span>
          {p.productUrl && (
            <a href={p.productUrl} className="inline-flex items-center gap-1 font-semibold text-white/85 hover:text-white">
              Mehr über Hausmeister Pro <ArrowRight className="w-4 h-4" />
            </a>
          )}
        </div>
      </aside>

      {/* ── Anmeldung ───────────────────────────────────────────────── */}
      <main className="flex flex-col min-h-screen">
        <div className="lg:hidden flex items-center gap-2.5 px-6 pt-6">
          <span className="grid place-items-center w-10 h-10 rounded-xl bg-[#1f3f86] text-white"><MapPin className="w-5 h-5" /></span>
          <span className="text-lg font-black tracking-tight text-slate-900">Hausmeister Pro</span>
        </div>

        <div className="flex-1 flex items-center justify-center px-6 py-10">
          <div className="w-full max-w-md space-y-8">
            <div className="space-y-2">
              <h2 className="text-3xl font-black tracking-tight text-slate-900">Anmelden</h2>
              <p className="text-slate-500">Mit Ihrer geschäftlichen E-Mail-Adresse und Ihrem Passwort.</p>
            </div>

            <form onSubmit={submit} className="space-y-5" noValidate>
              <div className="space-y-2">
                <Label htmlFor="email">E-Mail-Adresse</Label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <Input
                    id="email" type="email" inputMode="email" autoComplete="username" autoFocus
                    placeholder="name@firma.de" className="pl-10 h-12 bg-white"
                    value={email} onChange={e => setEmail(e.target.value)} required
                  />
                </div>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password">Passwort</Label>
                  {p.resetEnabled && (
                    <Link href="/passwort-vergessen" className="text-sm font-semibold text-[#1f3f86] hover:underline">
                      Passwort vergessen?
                    </Link>
                  )}
                </div>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <Input
                    id="password" type={show ? 'text' : 'password'} autoComplete="current-password"
                    placeholder="Ihr Passwort" className="pl-10 pr-11 h-12 bg-white"
                    value={password} onChange={e => setPassword(e.target.value)} required
                  />
                  <button
                    type="button" onClick={() => setShow(s => !s)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 grid place-items-center w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                    aria-label={show ? 'Passwort verbergen' : 'Passwort anzeigen'}
                  >
                    {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <p role="alert" className="rounded-xl bg-red-50 text-red-800 text-sm px-4 py-3">{error}</p>
              )}

              <Button
                type="submit" disabled={busy || !email || !password}
                className="w-full h-12 text-base font-bold rounded-xl bg-[#1f3f86] hover:bg-[#1a3672]"
              >
                {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Anmelden'}
              </Button>
            </form>

            {(p.demoEnabled || p.signupEnabled) && (
              <div className="space-y-3">
                <div className="flex items-center gap-3 text-xs font-semibold uppercase tracking-widest text-slate-400">
                  <span className="h-px flex-1 bg-slate-200" />Noch kein Zugang?<span className="h-px flex-1 bg-slate-200" />
                </div>
                <div className="grid sm:grid-cols-2 gap-3">
                  {p.demoEnabled && (
                    <Link href="/demo" className="flex items-center justify-center gap-2 h-11 rounded-xl border border-slate-200 bg-white font-bold text-slate-800 hover:bg-slate-50">
                      <PlayCircle className="w-4 h-4 text-[#1f3f86]" />Live-Demo starten
                    </Link>
                  )}
                  {p.signupEnabled && (
                    <Link href="/register" className={`flex items-center justify-center gap-2 h-11 rounded-xl border border-slate-200 bg-white font-bold text-slate-800 hover:bg-slate-50 ${p.demoEnabled ? '' : 'sm:col-span-2'}`}>
                      {p.trialDays} Tage kostenlos testen
                    </Link>
                  )}
                </div>
              </div>
            )}

            <p className="text-sm text-slate-500 rounded-xl bg-slate-100 px-4 py-3 flex gap-2.5">
              <Smartphone className="w-4 h-4 shrink-0 mt-0.5 text-slate-400" />
              Mitarbeiterinnen und Mitarbeiter melden sich mit denselben Zugangsdaten in der Hausmeister-Pro-App an.
            </p>
          </div>
        </div>

        <footer className="px-6 pb-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-sm text-slate-500">
          <a href={p.impressumUrl} className="hover:text-slate-800">Impressum</a>
          <a href={p.datenschutzUrl} className="hover:text-slate-800">Datenschutz</a>
          {p.productUrl && <a href={p.productUrl} className="hover:text-slate-800 lg:hidden">Produktseite</a>}
        </footer>
      </main>
    </div>
  );
}
