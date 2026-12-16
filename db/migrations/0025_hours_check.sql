-- ============================================================
-- 0025_hours_check — Stundenprüfung: erledigte Abweichungen
--
-- Abrechnungen (altes Minijob-Archiv und abgeschlossene Monate) halten die
-- Stunden vom Tag der Abrechnung fest. Werden danach Zeiten nachgetragen
-- oder geändert, weicht der Stand ab. Die Prüfung rechnet jeden Monat aus
-- der Zeiterfassung neu; hier steht, welche Abweichung bereits erledigt ist
-- (als Korrektur gebucht oder von Hand bestätigt). Offen ist nur der Rest –
-- nichts wird doppelt gebucht, spätere Änderungen fallen wieder auf.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.hours_check_items (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  company_id    TEXT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id   UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  period_start  DATE NOT NULL,
  minutes       INTEGER NOT NULL CHECK (minutes <> 0),
  -- NULL = als erledigt bestätigt, ohne Buchung
  adjustment_id TEXT REFERENCES public.zeitkonto_adjustments(id) ON DELETE CASCADE,
  created_by    UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS hours_check_items_emp_idx ON public.hours_check_items(company_id, employee_id, period_start);

ALTER TABLE public.hours_check_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hours_check_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.hours_check_items;
CREATE POLICY tenant_isolation ON public.hours_check_items
  USING (app.row_visible(company_id)) WITH CHECK (app.row_visible(company_id));
