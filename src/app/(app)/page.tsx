/**
 * Startseite der App: Anmeldung. Welche Wege angeboten werden (Demo,
 * Registrierung, Passwort vergessen, Produktseite), entscheidet die
 * Server-Konfiguration – zur Laufzeit gelesen, nicht beim Build.
 */
import { LoginScreen } from '@/components/auth/LoginScreen';
import { trialDays } from '@/lib/billing/pricing';
import { demoEnabled } from '@/lib/demo';
import { mailEnabled } from '@/lib/mail';
import { marketingHost, marketingUrl, seller } from '@/lib/marketing';
import { isSignupEnabled } from '@/lib/signup';

export const dynamic = 'force-dynamic';

export default function EntryPage() {
  const host = marketingHost();
  return (
    <LoginScreen
      signupEnabled={isSignupEnabled()}
      resetEnabled={mailEnabled()}
      demoEnabled={demoEnabled()}
      trialDays={trialDays()}
      productUrl={host ? marketingUrl('/') : null}
      // Ohne eigene Produkt-Domain liefert die App die Rechtstexte selbst aus.
      impressumUrl={host ? marketingUrl('/impressum') : '/m/impressum'}
      datenschutzUrl={host ? marketingUrl('/datenschutz') : '/m/datenschutz'}
      companyName={seller().name || null}
    />
  );
}
