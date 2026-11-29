-- ============================================================
-- 0013_employment_dates — Ein- und Austritt von Mitarbeitern
--
-- Mitarbeiter werden nie gelöscht (Zeiten, Berichte, Lohn verweisen auf sie).
-- Stattdessen: Beschäftigt von contract_start bis einschließlich contract_end.
--   * danach: keine Anmeldung, nicht mehr in Auswahllisten für Einsätze
--   * geplante Einsätze nach dem Austritt verlieren den Mitarbeiter
-- NULL = offen (bestehende Mitarbeiter bleiben unverändert aktiv).
-- ============================================================

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS contract_start DATE;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS contract_end DATE;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS exit_reason TEXT;

DO $$ BEGIN
  ALTER TABLE public.users ADD CONSTRAINT users_contract_dates_check
    CHECK (contract_end IS NULL OR contract_start IS NULL OR contract_end >= contract_start);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.users ADD CONSTRAINT users_exit_reason_check
    CHECK (exit_reason IS NULL OR length(exit_reason) <= 200);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS users_contract_end_idx ON public.users(company_id, contract_end) WHERE contract_end IS NOT NULL;
