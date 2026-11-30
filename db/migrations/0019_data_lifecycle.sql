-- ============================================================
-- 0019_data_lifecycle — Daten nach Vertragsende löschen
--
-- Ist das Abonnement (oder die Testphase) beendet, bleiben die Daten noch
-- DATA_RETENTION_DAYS (Standard 90) Tage lesbar und exportierbar. Danach
-- werden alle Firmendaten gelöscht (src/lib/data-lifecycle.ts). Erhalten
-- bleiben nur die Firma als Kunde sowie unsere Rechnungen und Zahlungen an
-- sie – die müssen wir selbst aufbewahren (§ 147 AO).
--
-- Unveränderliche Daten (abgeschlossene Abrechnungen, Streuprotokolle) dürfen
-- nur innerhalb des Löschlaufs entfernt werden: Er setzt transaktionslokal
-- app.purging auf die Firma.
-- ============================================================

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS deletion_hold BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS retention_notices SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS data_deleted_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION app.purging(company TEXT) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.purging', true), '') = company
$$;
GRANT EXECUTE ON FUNCTION app.purging(TEXT) TO PUBLIC;

CREATE OR REPLACE FUNCTION public.winter_logs_append_only()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (
    app.purging(OLD.company_id)
    OR EXISTS (SELECT 1 FROM public.companies WHERE id = OLD.company_id AND is_demo)
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'winter_service_logs is append-only: add a correction entry instead'
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE OR REPLACE FUNCTION app.payslips_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' AND NOT app.purging(OLD.company_id) AND NOT EXISTS (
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
