/** Impressum der Produktseite (§ 5 DDG) aus den SELLER_*-Angaben. */
import type { Metadata } from 'next';
import { MarketingFooter, MarketingHeader } from '@/components/marketing/Chrome';
import { seller } from '@/lib/marketing';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Impressum', alternates: { canonical: '/impressum' } };

export default function Impressum() {
  const s = seller();
  const missing = !s.name || !s.street || !s.city || !s.email;
  return (
    <>
      <MarketingHeader home={false} />
      <main className="mx-auto max-w-3xl px-5 py-16 space-y-8 text-slate-700 leading-relaxed">
        <h1 className="text-4xl font-black tracking-tight text-slate-950">Impressum</h1>
        {missing && (
          <p className="rounded-xl bg-amber-50 text-amber-900 p-4 text-sm">
            Hinweis für den Betreiber: Bitte SELLER_NAME, SELLER_STREET, SELLER_POSTAL_CODE, SELLER_CITY und SELLER_EMAIL setzen.
          </p>
        )}
        <section>
          <h2 className="text-lg font-black text-slate-950">Angaben gemäß § 5 DDG</h2>
          <p>{s.name}<br />{s.street}<br />{s.postalCode} {s.city}<br />Deutschland</p>
        </section>
        {s.managingDirector && (
          <section>
            <h2 className="text-lg font-black text-slate-950">Vertreten durch</h2>
            <p>{s.managingDirector} (Geschäftsführung)</p>
          </section>
        )}
        <section>
          <h2 className="text-lg font-black text-slate-950">Kontakt</h2>
          <p>
            {s.phone && <>Telefon: {s.phone}<br /></>}
            {s.email && <>E-Mail: <a className="text-[#2a4f9e] underline" href={`mailto:${s.email}`}>{s.email}</a></>}
          </p>
        </section>
        {s.register && (
          <section>
            <h2 className="text-lg font-black text-slate-950">Registereintrag</h2>
            <p>{s.register}</p>
          </section>
        )}
        {s.vatId && (
          <section>
            <h2 className="text-lg font-black text-slate-950">Umsatzsteuer-ID</h2>
            <p>Umsatzsteuer-Identifikationsnummer gemäß § 27 a Umsatzsteuergesetz: {s.vatId}</p>
          </section>
        )}
        <section>
          <h2 className="text-lg font-black text-slate-950">Verbraucherstreitbeilegung</h2>
          <p>
            Unser Angebot richtet sich ausschließlich an Unternehmen. Wir sind nicht bereit oder verpflichtet, an
            Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle teilzunehmen.
          </p>
        </section>
      </main>
      <MarketingFooter />
    </>
  );
}
