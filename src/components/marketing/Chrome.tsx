/** Kopf- und Fußzeile der Produktseite (Server-Komponenten). */
import Link from 'next/link';
import { MapPin } from 'lucide-react';
import { appLink, seller } from '@/lib/marketing';

export function Logo({ light = false }: { light?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className={`grid place-items-center w-9 h-9 rounded-xl ${light ? 'bg-white/15' : 'bg-[#2a4f9e]'} text-white`}>
        <MapPin className="w-5 h-5" />
      </span>
      <span className={`text-lg font-black tracking-tight ${light ? 'text-white' : 'text-slate-900'}`}>Hausmeister Pro</span>
    </span>
  );
}

export function MarketingHeader({ home = true }: { home?: boolean }) {
  const anchor = (id: string) => (home ? `#${id}` : `/#${id}`);
  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/70 bg-white/85 backdrop-blur supports-[backdrop-filter]:bg-white/70">
      <div className="mx-auto max-w-6xl px-5 h-16 flex items-center justify-between gap-6">
        <Link href="/" aria-label="Hausmeister Pro – Startseite"><Logo /></Link>
        <nav className="hidden md:flex items-center gap-7 text-sm font-semibold text-slate-600" aria-label="Hauptnavigation">
          <a href={anchor('funktionen')} className="hover:text-slate-900">Funktionen</a>
          <a href={anchor('app')} className="hover:text-slate-900">Mitarbeiter-App</a>
          <a href={anchor('preise')} className="hover:text-slate-900">Preise</a>
          <a href={anchor('fragen')} className="hover:text-slate-900">Fragen</a>
        </nav>
        <div className="flex items-center gap-2">
          <a href={appLink('/')} className="hidden sm:inline-flex h-10 items-center px-4 rounded-xl text-sm font-bold text-slate-700 hover:bg-slate-100">Anmelden</a>
          <a href={appLink('/demo')} className="inline-flex h-10 items-center px-4 rounded-xl text-sm font-bold bg-[#2a4f9e] text-white hover:bg-[#23438a] shadow-sm">Live-Demo</a>
        </div>
      </div>
    </header>
  );
}

export function MarketingFooter() {
  const s = seller();
  const year = new Date().getFullYear();
  const terms = process.env.TERMS_URL;
  return (
    <footer className="bg-slate-950 text-slate-400">
      <div className="mx-auto max-w-6xl px-5 py-14 grid gap-10 md:grid-cols-[1.4fr_1fr_1fr]">
        <div className="space-y-3">
          <Logo light />
          <p className="text-sm leading-relaxed max-w-sm">
            Die Software für Hausmeisterdienste und Objektbetreuung – entwickelt aus dem eigenen Betrieb heraus.
          </p>
          {s.name && (
            <p className="text-sm leading-relaxed">
              {s.name}{s.street && <><br />{s.street}</>}{(s.postalCode || s.city) && <><br />{s.postalCode} {s.city}</>}
            </p>
          )}
        </div>
        <div>
          <p className="text-xs font-black uppercase tracking-widest text-slate-500 mb-3">Produkt</p>
          <ul className="space-y-2 text-sm">
            <li><a className="hover:text-white" href="/#funktionen">Funktionen</a></li>
            <li><a className="hover:text-white" href="/#preise">Preise</a></li>
            <li><a className="hover:text-white" href={appLink('/demo')}>Live-Demo</a></li>
            <li><a className="hover:text-white" href={appLink('/register')}>Kostenlos testen</a></li>
            <li><a className="hover:text-white" href={appLink('/')}>Anmelden</a></li>
          </ul>
        </div>
        <div>
          <p className="text-xs font-black uppercase tracking-widest text-slate-500 mb-3">Rechtliches</p>
          <ul className="space-y-2 text-sm">
            <li><Link className="hover:text-white" href="/impressum">Impressum</Link></li>
            <li><Link className="hover:text-white" href="/datenschutz">Datenschutz</Link></li>
            {terms && <li><a className="hover:text-white" href={terms}>AGB</a></li>}
            {s.email && <li><a className="hover:text-white" href={`mailto:${s.email}`}>{s.email}</a></li>}
          </ul>
        </div>
      </div>
      <div className="border-t border-white/10">
        <p className="mx-auto max-w-6xl px-5 py-5 text-xs">© {year} {s.name || 'Hausmeister Pro'} · Alle Preise netto zzgl. gesetzlicher USt. · Angebot ausschließlich für Unternehmen.</p>
      </div>
    </footer>
  );
}
