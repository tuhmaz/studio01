/**
 * Datenschutzerklärung der Produktseite. Die Seite setzt keine Cookies, lädt
 * keine Drittanbieter-Inhalte und nutzt keine Analyse-Werkzeuge – daher
 * beschränkt sich die Erklärung auf Server-Protokolle und Kontaktaufnahme.
 * Für die Software selbst gilt die eigene Datenschutzerklärung (PRIVACY_URL).
 */
import type { Metadata } from 'next';
import { MarketingFooter, MarketingHeader } from '@/components/marketing/Chrome';
import { seller } from '@/lib/marketing';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Datenschutz', alternates: { canonical: '/datenschutz' } };

function H({ children }: { children: React.ReactNode }) {
  return <h2 className="text-lg font-black text-slate-950 pt-2">{children}</h2>;
}

export default function Datenschutz() {
  const s = seller();
  const appPrivacy = process.env.PRIVACY_URL;
  return (
    <>
      <MarketingHeader home={false} />
      <main className="mx-auto max-w-3xl px-5 py-16 space-y-4 text-slate-700 leading-relaxed">
        <h1 className="text-4xl font-black tracking-tight text-slate-950">Datenschutzerklärung</h1>
        <p className="text-sm text-slate-500">für diese Produktseite</p>

        <H>1. Verantwortlicher</H>
        <p>
          {s.name}{s.street && <>, {s.street}</>}{s.city && <>, {s.postalCode} {s.city}</>}
          {s.email && <><br />E-Mail: <a className="text-[#2a4f9e] underline" href={`mailto:${s.email}`}>{s.email}</a></>}
        </p>

        <H>2. Keine Cookies, kein Tracking</H>
        <p>
          Diese Seite setzt keine Cookies, verwendet keine Analyse- oder Werbedienste und lädt keine Inhalte von
          Drittanbietern (keine externen Schriftarten, Karten oder Videos).
        </p>

        <H>3. Server-Protokolle</H>
        <p>
          Beim Aufruf der Seite verarbeitet der Server technisch notwendige Daten: IP-Adresse, Datum und Uhrzeit,
          aufgerufene Adresse, übertragene Datenmenge, Browser und Betriebssystem. Das dient der Auslieferung und der
          Sicherheit der Seite (Art. 6 Abs. 1 lit. f DSGVO). Die Protokolle werden gelöscht, sobald sie für diese Zwecke nicht mehr
          erforderlich sind, außer sie werden zur Aufklärung eines Sicherheitsvorfalls benötigt.
        </p>

        <H>4. Kontakt per E-Mail</H>
        <p>
          Wenn Sie uns schreiben, verarbeiten wir Ihre Angaben zur Bearbeitung der Anfrage (Art. 6 Abs. 1 lit. b bzw. f
          DSGVO) und löschen sie, wenn sie nicht mehr erforderlich sind und keine Aufbewahrungspflichten bestehen.
        </p>

        <H>5. Live-Demo, Testphase und Software</H>
        <p>
          Die Live-Demo, die Registrierung und die Software selbst laufen unter einer eigenen Adresse. Dort gilt die
          Datenschutzerklärung der Software{appPrivacy && <> (<a className="text-[#2a4f9e] underline" href={appPrivacy}>hier abrufbar</a>)</>}.
          Daten einer Live-Demo werden nach 24 Stunden automatisch gelöscht.
        </p>

        <H>6. Ihre Rechte</H>
        <p>
          Sie haben das Recht auf Auskunft, Berichtigung, Löschung, Einschränkung der Verarbeitung, Datenübertragbarkeit
          und Widerspruch (Art. 15–21 DSGVO) sowie das Recht auf Beschwerde bei einer Datenschutz-Aufsichtsbehörde,
          etwa der Behörde Ihres Bundeslandes.
        </p>
      </main>
      <MarketingFooter />
    </>
  );
}
