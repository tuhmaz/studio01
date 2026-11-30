import type { Metadata, Viewport } from 'next';
import '../globals.css';
import { marketingUrl } from '@/lib/marketing';

/**
 * Eigenes Root-Layout für die Produktseite: ohne App-Provider und
 * Anmeldeprüfung, indexierbar, ohne Cookies und ohne Drittanbieter-Ressourcen.
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = 'Hausmeister Pro – Software für Hausmeisterdienste';
  const description =
    'Einsatzplanung, Zeiterfassung per App, Leistungsnachweise für Hausverwaltungen, Winterdienst-Protokoll und Lohnabrechnung in einer Software. 14 Tage kostenlos testen.';
  return {
    metadataBase: new URL(marketingUrl('/').startsWith('http') ? marketingUrl('/') : 'http://localhost'),
    title: { default: title, template: '%s – Hausmeister Pro' },
    description,
    alternates: { canonical: '/' },
    robots: { index: true, follow: true },
    openGraph: {
      type: 'website', locale: 'de_DE', siteName: 'Hausmeister Pro', title, description,
      images: [{ url: '/marketing/dashboard.jpg', width: 1440, height: 900, alt: 'Hausmeister Pro – Übersicht' }],
    },
    twitter: { card: 'summary_large_image', title, description, images: ['/marketing/dashboard.jpg'] },
    formatDetection: { telephone: false },
  };
}

export const viewport: Viewport = { themeColor: '#2a4f9e', width: 'device-width', initialScale: 1 };

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="de">
      <body className="bg-white text-slate-900 antialiased [font-family:Inter,ui-sans-serif,system-ui,-apple-system,'Segoe_UI',Roboto,sans-serif]">
        {children}
      </body>
    </html>
  );
}
