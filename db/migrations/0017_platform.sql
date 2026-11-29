-- ============================================================
-- 0017_platform — Testphase erst nach E-Mail-Bestätigung, Plattform-Verwaltung
--
--   * companies.signup_pending — Selbstregistrierung, E-Mail noch nicht
--     bestätigt: nur Lesen (Beispieldaten ansehen). Mit der Bestätigung
--     beginnt die Testphase. Unbestätigte Firmen werden nach 7 Tagen gelöscht.
--   * companies.created_via — signup / platform / demo / legacy (Übersicht).
-- ============================================================

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS signup_pending BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS created_via TEXT;

UPDATE public.companies SET created_via = CASE WHEN is_demo THEN 'demo' ELSE 'legacy' END
 WHERE created_via IS NULL;

CREATE INDEX IF NOT EXISTS companies_signup_pending_idx ON public.companies(created_at) WHERE signup_pending;

-- Demo-Firmen (und nie bestätigte Registrierungen) dürfen vollständig gelöscht
-- werden – auch abgeschlossene Entgeltabrechnungen. Für echte Firmen bleibt
-- alles Abgeschlossene unveränderlich.
CREATE OR REPLACE FUNCTION app.payslips_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' AND NOT EXISTS (
      SELECT 1 FROM public.companies c WHERE c.id = OLD.company_id AND (c.is_demo OR c.signup_pending)
    ) THEN
      RAISE EXCEPTION 'Abgeschlossene Entgeltabrechnungen können nicht gelöscht werden';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'SUPERSEDED' THEN
    RAISE EXCEPTION 'Ersetzte Entgeltabrechnungen sind unveränderlich';
  END IF;
  IF OLD.status = 'FINAL' THEN
    IF NEW.status = 'SUPERSEDED'
       AND NEW.data = OLD.data AND NEW.gross = OLD.gross AND NEW.net = OLD.net
       AND NEW.payout = OLD.payout AND NEW.version = OLD.version THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Abgeschlossene Entgeltabrechnungen sind unveränderlich – bitte eine Korrektur anlegen';
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;
