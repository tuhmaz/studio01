-- ============================================================
-- 0015_demo — Live-Demo für Interessenten
--
-- Jeder Besucher bekommt eine eigene Demo-Firma mit Beispieldaten, die nach
-- demo_expires_at (24 h) samt allen Daten gelöscht wird. Demo-Firmen senden
-- keine E-Mails und können kein Abo abschließen.
-- ============================================================

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS demo_expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS companies_demo_expiry_idx ON public.companies(demo_expires_at) WHERE is_demo;

-- Streuprotokolle bleiben unveränderlich – nur Demo-Firmen dürfen beim
-- Aufräumen ihre (Beispiel-)Einträge löschen.
CREATE OR REPLACE FUNCTION public.winter_logs_append_only()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM public.companies WHERE id = OLD.company_id AND is_demo) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'winter_service_logs is append-only: add a correction entry instead'
    USING ERRCODE = 'restrict_violation';
END;
$$;
