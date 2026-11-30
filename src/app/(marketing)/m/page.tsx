/**
 * Produktseite (auf MARKETING_HOST unter „/“). Server-Komponente, ohne
 * Cookies und ohne Drittanbieter – nur der Preisrechner läuft im Browser.
 */
import Image from 'next/image';
import {
  ArrowRight, BellRing, Building2, CalendarRange, Camera, Check, ClipboardCheck, CloudOff, FileSpreadsheet,
  FileText, Languages, MessageSquareX, Mic, PlayCircle, ReceiptText, ShieldCheck, Smartphone, Snowflake,
  Timer, Users, Wallet,
} from 'lucide-react';
import { MarketingFooter, MarketingHeader } from '@/components/marketing/Chrome';
import { PriceCalculator } from '@/components/marketing/PriceCalculator';
import { appLink, euroFmt, marketingUrl, pricing } from '@/lib/marketing';
import { retentionDays } from '@/lib/data-lifecycle';

export const dynamic = 'force-dynamic';

/** JSON für <script>: „<“ maskieren, damit kein Text das Script-Element beenden kann. */
const ldJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

function Shot({ src, alt, priority = false }: { src: string; alt: string; priority?: boolean }) {
  return (
    <figure className="rounded-2xl bg-white shadow-[0_30px_80px_-20px_rgba(15,23,42,0.35)] ring-1 ring-slate-900/10 overflow-hidden">
      <div className="flex items-center gap-1.5 px-4 h-8 bg-slate-100 border-b border-slate-200" aria-hidden="true">
        <span className="w-2.5 h-2.5 rounded-full bg-slate-300" /><span className="w-2.5 h-2.5 rounded-full bg-slate-300" /><span className="w-2.5 h-2.5 rounded-full bg-slate-300" />
      </div>
      <Image src={src} alt={alt} width={1440} height={900} priority={priority} unoptimized className="w-full h-auto" />
    </figure>
  );
}

function Primary({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-xl bg-[#2a4f9e] text-white font-bold shadow-lg shadow-blue-900/20 hover:bg-[#23438a] transition-colors">
      {children}
    </a>
  );
}
function Secondary({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-xl bg-white text-slate-900 font-bold ring-1 ring-slate-300 hover:ring-slate-400 transition">
      {children}
    </a>
  );
}

const PAINS = [
  { icon: MessageSquareX, pain: 'Einsätze per WhatsApp, Zettel und Zuruf', fix: 'Ein Tourplan für alle – jede Person sieht morgens in der App, wo es hingeht.' },
  { icon: Timer, pain: 'Stundenzettel abtippen und nachrechnen', fix: 'Zeiten werden vor Ort per App erfasst und landen direkt in Bericht und Lohnabrechnung.' },
  { icon: FileText, pain: 'Hausverwaltungen fragen nach Nachweisen', fix: 'Leistungsnachweis mit Fotos als PDF – oder die Verwaltung schaut selbst im Kundenportal.' },
];

const FEATURES = [
  {
    id: 'planung', icon: CalendarRange, title: 'Einsatzplanung & Tourplan',
    text: 'Objekte, Leistungen und Turnus einmal anlegen – daraus entstehen die Einsätze. Einsätze per Klick verteilen, veröffentlichen und Änderungen sofort an das Team schicken.',
    points: ['Tagesplan mit Kalender und Live-Karte', 'Leistungen je Objekt mit Monats-Turnus', 'Veröffentlichen mit Push-Benachrichtigung'],
    shot: '/marketing/schedule.jpg', alt: 'Tourplan mit Einsätzen der Woche',
  },
  {
    id: 'nachweis', icon: ClipboardCheck, title: 'Leistungsnachweis für Hausverwaltungen',
    text: 'Jede erledigte Leistung wird mit Datum, Uhrzeit und Foto dokumentiert. Am Monatsende erzeugen Sie den Nachweis je Objekt als PDF – mit Vorschau vor dem Herunterladen.',
    points: ['Checkliste je Einsatz, Vorher-/Nachher-Fotos', 'Monats- und Jahresnachweis als PDF', 'Kundenportal: Verwaltungen sehen ihre Objekte selbst'],
    shot: '/marketing/leistungsnachweis.jpg', alt: 'Leistungsnachweis mit erledigten Leistungen je Objekt',
  },
  {
    id: 'winter', icon: Snowflake, title: 'Winterdienst-Protokoll, das hält',
    text: 'Räum- und Streueinsätze werden mit Uhrzeit, GPS-Position, Streumittel und Wetter erfasst. Einträge lassen sich nachträglich nicht ändern oder löschen – wichtig, wenn es nach einem Sturz um die Haftung geht.',
    points: ['Uhrzeit und GPS automatisch', 'Unveränderliche Einträge', 'Protokoll je Objekt und Saison'],
    shot: '/marketing/winter.jpg', alt: 'Winterdienst-Protokoll mit Einsätzen',
  },
  {
    id: 'lohn', icon: Wallet, title: 'Lohnabrechnung inklusive',
    text: 'Aus den erfassten Stunden wird die Entgeltabrechnung für Vollzeit, Teilzeit, Midijob und Minijob – Lohnsteuer nach amtlichem Programmablaufplan, Sozialversicherung, Arbeitszeitkonto für Minijobber.',
    points: ['Lohnzettel als Entgeltbescheinigung (§ 108 GewO)', 'Lohnjournal für den Steuerberater', 'SEPA-Datei für die Überweisung der Löhne'],
    shot: '/marketing/payroll.jpg', alt: 'Lohnabrechnung mit Brutto, Abzügen und Auszahlung',
  },
];

const MORE = [
  { icon: Building2, title: 'Objekte & Hausverwaltungen', text: 'Alle Objekte mit Adresse, Karte, Leistungen und Ansprechpartnern.' },
  { icon: FileSpreadsheet, title: 'Excel-Import', text: 'Bestehende Objekte und Mitarbeiter aus Excel übernehmen.' },
  { icon: BellRing, title: 'Benachrichtigungen', text: 'Push aufs Handy bei neuen Einsätzen, Planänderungen und Erinnerungen.' },
  { icon: Users, title: 'Rollen & Rechte', text: 'Admin, Disponent, Teamleiter, Mitarbeiter, Lohnbuchhaltung, Kundenzugang.' },
  { icon: ShieldCheck, title: 'Strikte Mandantentrennung', text: 'Jede Firma ist auf Datenbankebene von allen anderen getrennt.' },
  { icon: ReceiptText, title: 'Berichte & Nachweise', text: 'Arbeitszeitnachweis je Mitarbeiter, druckfertig als PDF.' },
];

const FAQ = (trial: number, keep: number) => [
  { q: 'Wie lange kann ich testen – und brauche ich Zahlungsdaten?', a: `${trial} Tage kostenlos und ohne Zahlungsdaten. Die Testphase beginnt, sobald Sie Ihre E-Mail-Adresse bestätigt haben. Ohne Abo endet sie automatisch – es entstehen keine Kosten.` },
  { q: 'Kann ich vorher einfach mal reinschauen?', a: 'Ja. Die Live-Demo startet ohne Anmeldung eine eigene Beispielfirma mit Objekten, Mitarbeitern und Einsätzen. Sie wird nach 24 Stunden automatisch gelöscht.' },
  { q: 'Was zählt als Mitarbeiter im Preis?', a: 'Jede Person, die Einsätze bekommt oder Zeiten erfasst. Administratoren und die Zugänge Ihrer Hausverwaltungen zum Kundenportal sind kostenlos. Ausgeschiedene Mitarbeiter zählen nicht.' },
  { q: 'Was passiert nach der Testphase?', a: `Sie wählen monatlich oder jährlich. Ohne Abo bleiben Ihre Daten noch ${keep} Tage lesbar – buchen Sie in dieser Zeit, arbeiten Sie direkt weiter. Danach werden sie gelöscht; wir erinnern Sie 30 und 7 Tage vorher.` },
  { q: 'Gehören die Daten mir?', a: 'Ja. Unter „Einstellungen → Datenexport“ laden Sie jederzeit alles als ZIP herunter – alle Tabellen als Excel-CSV und JSON, dazu alle Fotos und Sprachnotizen. Das geht auch, wenn kein Abo mehr läuft.' },
  { q: 'Wie kündige ich?', a: 'Direkt in der Software unter „Abonnement“, zum Ende des bezahlten Zeitraums. Keine Mindestlaufzeit über den gebuchten Monat bzw. das gebuchte Jahr hinaus.' },
  { q: 'Können meine Mitarbeiter die App in ihrer Sprache nutzen?', a: 'Ja. Die Mitarbeiter-App gibt es auf Deutsch, Englisch, Polnisch, Rumänisch, Türkisch, Ukrainisch und Arabisch – jede Person stellt ihre Sprache selbst ein.' },
  { q: 'Funktioniert die App ohne Internet?', a: 'Ja. Zeiten, Notizen, Fotos und Sprachnachrichten werden auf dem Handy gespeichert und automatisch gesendet, sobald wieder Empfang da ist – praktisch im Keller oder in der Tiefgarage.' },
  { q: 'Wie steht es um den Datenschutz?', a: 'Jede Firma ist technisch strikt von allen anderen getrennt, Passwörter werden nur als sicherer Hash gespeichert, und die Produktseite setzt keine Cookies und keine Tracker. Einen Vertrag zur Auftragsverarbeitung nach Art. 28 DSGVO erhalten Sie auf Anfrage.' },
];

export default function MarketingHome() {
  const p = pricing();
  const faq = FAQ(p.trialDays, retentionDays());
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Hausmeister Pro',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web, Android, iOS',
    url: marketingUrl('/'),
    description: 'Software für Hausmeisterdienste: Einsatzplanung, Zeiterfassung per App, Leistungsnachweis, Winterdienst-Protokoll und Lohnabrechnung.',
    offers: [
      { '@type': 'Offer', name: 'Monatlich', price: p.month.baseEuro.toFixed(2), priceCurrency: 'EUR',
        priceSpecification: { '@type': 'UnitPriceSpecification', price: p.month.baseEuro.toFixed(2), priceCurrency: 'EUR', valueAddedTaxIncluded: false, billingDuration: 'P1M' } },
      { '@type': 'Offer', name: 'Jährlich', price: p.year.baseEuro.toFixed(2), priceCurrency: 'EUR',
        priceSpecification: { '@type': 'UnitPriceSpecification', price: p.year.baseEuro.toFixed(2), priceCurrency: 'EUR', valueAddedTaxIncluded: false, billingDuration: 'P1Y' } },
    ],
  };
  const faqLd = {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  };

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson(jsonLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson(faqLd) }} />
      <MarketingHeader />
      <main>
        {/* ── Hero ─────────────────────────────────────────────────────────── */}
        <section className="relative overflow-hidden bg-gradient-to-b from-[#eef3fb] to-white">
          <div className="absolute inset-x-0 -top-40 h-80 bg-[radial-gradient(ellipse_at_center,rgba(42,79,158,0.18),transparent_70%)]" aria-hidden="true" />
          <div className="relative mx-auto max-w-6xl px-5 pt-16 md:pt-24 pb-10 text-center">
            <p className="inline-flex items-center gap-2 rounded-full bg-white ring-1 ring-slate-200 px-3 py-1 text-xs font-bold text-[#2a4f9e]">
              Software für Hausmeisterdienste & Objektbetreuung
            </p>
            <h1 className="mt-6 text-[2.1rem] sm:text-5xl md:text-6xl font-black tracking-tight text-slate-950 leading-[1.08]">
              Ihr Hausmeisterdienst.<br className="hidden sm:block" /> <span className="text-[#2a4f9e]">Ohne Zettelwirtschaft.</span>
            </h1>
            <p className="mt-6 mx-auto max-w-2xl text-lg md:text-xl text-slate-600 leading-relaxed">
              Touren planen, Zeiten per App erfassen, Leistungsnachweise für Hausverwaltungen erstellen und Löhne abrechnen –
              in einer Software, entwickelt in einem Hausmeisterbetrieb in Sachsen-Anhalt.
            </p>
            <div className="mt-8 flex flex-col sm:flex-row gap-3 justify-center">
              <Primary href={appLink('/demo')}><PlayCircle className="w-5 h-5" />Live-Demo öffnen</Primary>
              <Secondary href={appLink('/register')}>{p.trialDays} Tage kostenlos testen<ArrowRight className="w-4 h-4" /></Secondary>
            </div>
            <p className="mt-4 text-sm text-slate-500">Demo ohne Anmeldung · Test ohne Zahlungsdaten · monatlich kündbar</p>
          </div>
          <div className="relative mx-auto max-w-5xl px-5 pb-16">
            <Shot src="/marketing/dashboard.jpg" alt="Übersicht von Hausmeister Pro mit Einsätzen des Tages" priority />
          </div>
        </section>

        {/* ── Probleme → Lösung ────────────────────────────────────────────── */}
        <section className="mx-auto max-w-6xl px-5 py-20">
          <h2 className="text-3xl md:text-4xl font-black tracking-tight text-center">Kommt Ihnen das bekannt vor?</h2>
          <div className="mt-12 grid gap-5 md:grid-cols-3">
            {PAINS.map(({ icon: Icon, pain, fix }) => (
              <div key={pain} className="rounded-3xl ring-1 ring-slate-200 p-6 bg-white">
                <Icon className="w-7 h-7 text-red-500" aria-hidden="true" />
                <p className="mt-4 font-bold text-slate-500 line-through decoration-red-300">{pain}</p>
                <p className="mt-3 text-slate-800 leading-relaxed flex gap-2"><Check className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />{fix}</p>
              </div>
            ))}
          </div>
        </section>

        {/* ── Funktionen ───────────────────────────────────────────────────── */}
        <section id="funktionen" className="bg-slate-50 py-20 scroll-mt-16">
          <div className="mx-auto max-w-6xl px-5">
            <p className="text-center text-sm font-black uppercase tracking-widest text-[#2a4f9e]">Funktionen</p>
            <h2 className="mt-2 text-3xl md:text-4xl font-black tracking-tight text-center">Alles, was ein Hausmeisterdienst täglich braucht</h2>
            <div className="mt-16 space-y-24">
              {FEATURES.map((f, i) => (
                <article key={f.id} id={f.id} className="grid gap-10 md:grid-cols-2 items-center scroll-mt-24">
                  <div className={i % 2 ? 'md:order-2' : ''}>
                    <span className="grid place-items-center w-12 h-12 rounded-2xl bg-[#2a4f9e]/10 text-[#2a4f9e]"><f.icon className="w-6 h-6" /></span>
                    <h3 className="mt-5 text-2xl md:text-3xl font-black tracking-tight">{f.title}</h3>
                    <p className="mt-4 text-slate-600 leading-relaxed text-lg">{f.text}</p>
                    <ul className="mt-5 space-y-2">
                      {f.points.map(pt => (
                        <li key={pt} className="flex gap-2 text-slate-800"><Check className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />{pt}</li>
                      ))}
                    </ul>
                  </div>
                  <div className={i % 2 ? 'md:order-1' : ''}><Shot src={f.shot} alt={f.alt} /></div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ── Mitarbeiter-App ──────────────────────────────────────────────── */}
        <section id="app" className="py-20 scroll-mt-16 bg-[#0f1f44] text-white">
          <div className="mx-auto max-w-6xl px-5 grid gap-12 md:grid-cols-[1fr_1.1fr] items-center">
            <div>
              <p className="text-sm font-black uppercase tracking-widest text-sky-300">Mitarbeiter-App für Android & iPhone</p>
              <h2 className="mt-2 text-3xl md:text-4xl font-black tracking-tight">Gebaut für die Leute draußen am Objekt</h2>
              <p className="mt-4 text-lg text-slate-300 leading-relaxed">
                Große Knöpfe, wenig Text, in der eigenen Sprache. Ihr Team sieht die Einsätze des Tages, stempelt ein und aus,
                hakt Leistungen ab und schickt Fotos und Notizen ans Büro – auch ohne Netz.
              </p>
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              {[
                { icon: Smartphone, t: 'Einsätze des Tages', d: 'Mit Adresse, Leistungen und Checkliste.' },
                { icon: Timer, t: 'Zeiterfassung', d: 'Ein- und ausstempeln am Objekt.' },
                { icon: Camera, t: 'Fotos & Notizen', d: 'Vorher/Nachher-Fotos, Hinweise ans Büro.' },
                { icon: Mic, t: 'Sprachnachrichten', d: 'Notizen einsprechen statt tippen.' },
                { icon: CloudOff, t: 'Offline-fähig', d: 'Speichert lokal, sendet später.' },
                { icon: Languages, t: '7 Sprachen', d: 'DE · EN · PL · RO · TR · UK · AR' },
              ].map(({ icon: Icon, t, d }) => (
                <div key={t} className="rounded-2xl bg-white/5 ring-1 ring-white/10 p-5">
                  <Icon className="w-6 h-6 text-sky-300" aria-hidden="true" />
                  <p className="mt-3 font-bold">{t}</p>
                  <p className="text-sm text-slate-400">{d}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── Weitere Funktionen ──────────────────────────────────────────── */}
        <section className="mx-auto max-w-6xl px-5 py-20">
          <h2 className="text-3xl font-black tracking-tight text-center">Und außerdem</h2>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {MORE.map(({ icon: Icon, title, text }) => (
              <div key={title} className="rounded-2xl ring-1 ring-slate-200 p-6 flex gap-4">
                <Icon className="w-6 h-6 text-[#2a4f9e] shrink-0" aria-hidden="true" />
                <div><p className="font-bold">{title}</p><p className="text-sm text-slate-600 mt-1">{text}</p></div>
              </div>
            ))}
          </div>
        </section>

        {/* ── So starten Sie ──────────────────────────────────────────────── */}
        <section className="bg-slate-50 py-20">
          <div className="mx-auto max-w-6xl px-5">
            <h2 className="text-3xl md:text-4xl font-black tracking-tight text-center">In drei Schritten startklar</h2>
            <ol className="mt-12 grid gap-5 md:grid-cols-3">
              {[
                ['Demo ansehen', 'Ohne Anmeldung eine Beispielfirma öffnen und alles ausprobieren.'],
                [`${p.trialDays} Tage testen`, 'Firma registrieren – auf Wunsch mit Beispieldaten zum Üben.'],
                ['Team einladen', 'Objekte aus Excel importieren, Mitarbeiter per E-Mail einladen, Plan veröffentlichen.'],
              ].map(([t, d], i) => (
                <li key={t} className="rounded-3xl bg-white ring-1 ring-slate-200 p-6">
                  <span className="grid place-items-center w-10 h-10 rounded-full bg-[#2a4f9e] text-white font-black">{i + 1}</span>
                  <p className="mt-4 text-lg font-black">{t}</p>
                  <p className="mt-1 text-slate-600">{d}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ── Preise ──────────────────────────────────────────────────────── */}
        <section id="preise" className="mx-auto max-w-6xl px-5 py-20 scroll-mt-16">
          <p className="text-center text-sm font-black uppercase tracking-widest text-[#2a4f9e]">Preise</p>
          <h2 className="mt-2 text-3xl md:text-4xl font-black tracking-tight text-center">Fair nach Teamgröße. Ohne Einrichtungsgebühr.</h2>
          <div className="mt-12 grid gap-5 md:grid-cols-2 max-w-4xl mx-auto">
            {[
              { plan: p.month, name: 'Monatlich', per: 'pro Monat', extra: 'pro Monat', note: 'Monatlich kündbar' },
              { plan: p.year, name: 'Jährlich', per: 'pro Jahr', extra: 'pro Jahr', note: `Entspricht ${euroFmt(p.year.baseEuro / 12, 2)} im Monat`, best: true },
            ].map(({ plan, name, per, extra, note, best }) => (
              <div key={name} className={`relative rounded-3xl p-8 ${best ? 'ring-2 ring-[#2a4f9e] shadow-xl' : 'ring-1 ring-slate-200'}`}>
                {best && <span className="absolute -top-3 left-8 rounded-full bg-[#2a4f9e] text-white text-xs font-black px-3 py-1">Zwei Monate geschenkt</span>}
                <p className="font-black text-lg">{name}</p>
                <p className="mt-4"><span className="text-5xl font-black tracking-tight">{euroFmt(plan.baseEuro)}</span> <span className="text-slate-500">{per}</span></p>
                <p className="text-sm text-slate-500 mt-1">netto zzgl. {p.vatRate} % USt. · {note}</p>
                <ul className="mt-6 space-y-2.5 text-slate-800">
                  <li className="flex gap-2"><Check className="w-5 h-5 text-emerald-600 shrink-0" />{plan.includedSeats} Mitarbeiter inklusive</li>
                  <li className="flex gap-2"><Check className="w-5 h-5 text-emerald-600 shrink-0" />jeder weitere {euroFmt(plan.extraSeatEuro)} {extra}</li>
                  <li className="flex gap-2"><Check className="w-5 h-5 text-emerald-600 shrink-0" />alle Funktionen inkl. App & Lohnabrechnung</li>
                  <li className="flex gap-2"><Check className="w-5 h-5 text-emerald-600 shrink-0" />Kundenportal für Hausverwaltungen</li>
                </ul>
                <a href={appLink('/register')} className={`mt-8 flex h-12 items-center justify-center rounded-xl font-bold ${best ? 'bg-[#2a4f9e] text-white hover:bg-[#23438a]' : 'ring-1 ring-slate-300 hover:ring-slate-400'}`}>
                  {p.trialDays} Tage kostenlos testen
                </a>
              </div>
            ))}
          </div>
          <div className="mt-10 max-w-4xl mx-auto">
            <PriceCalculator month={p.month} year={p.year} vatRate={p.vatRate} />
          </div>
        </section>

        {/* ── FAQ ─────────────────────────────────────────────────────────── */}
        <section id="fragen" className="bg-slate-50 py-20 scroll-mt-16">
          <div className="mx-auto max-w-3xl px-5">
            <h2 className="text-3xl md:text-4xl font-black tracking-tight text-center">Häufige Fragen</h2>
            <div className="mt-10 space-y-3">
              {faq.map(f => (
                <details key={f.q} className="group rounded-2xl bg-white ring-1 ring-slate-200 p-5 open:shadow-sm">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-bold">
                    {f.q}
                    <span className="grid place-items-center w-7 h-7 rounded-full bg-slate-100 text-slate-600 transition group-open:rotate-45 shrink-0" aria-hidden="true">+</span>
                  </summary>
                  <p className="mt-3 text-slate-600 leading-relaxed">{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ── Abschluss ───────────────────────────────────────────────────── */}
        <section className="mx-auto max-w-6xl px-5 py-20">
          <div className="rounded-[2rem] bg-gradient-to-br from-[#2a4f9e] to-[#16316b] text-white px-8 py-14 md:px-16 text-center">
            <h2 className="text-3xl md:text-4xl font-black tracking-tight">Sehen Sie selbst – in zwei Minuten.</h2>
            <p className="mt-4 text-lg text-blue-100 max-w-2xl mx-auto">Öffnen Sie die Live-Demo mit Beispieldaten oder starten Sie direkt Ihre kostenlose Testphase.</p>
            <div className="mt-8 flex flex-col sm:flex-row gap-3 justify-center">
              <a href={appLink('/demo')} className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-xl bg-white text-[#16316b] font-black hover:bg-blue-50">
                <PlayCircle className="w-5 h-5" />Live-Demo öffnen
              </a>
              <a href={appLink('/register')} className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-xl ring-1 ring-white/50 font-bold hover:bg-white/10">
                Kostenlos testen<ArrowRight className="w-4 h-4" />
              </a>
            </div>
          </div>
        </section>
      </main>
      <MarketingFooter />
    </>
  );
}
