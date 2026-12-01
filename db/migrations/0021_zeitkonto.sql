-- ============================================================
-- 0021_zeitkonto — Arbeitszeitkonto: Auszahlung festlegen, Korrekturen
--
--  * users.zeitkonto_enabled: Arbeitszeitkonto auch für Stundenlöhner, die
--    kein Minijob sind (Minijob + Stundenlohn führen es immer).
--  * payroll_hour_plans: Für einen Monat festgelegte Auszahlung in Stunden;
--    der Rest bleibt auf dem Konto. Ohne Eintrag rechnet die Abrechnung
--    automatisch (Minijob: bis zur Grenze, sonst bis zur Sollzeit).
--  * zeitkonto_adjustments: Korrekturbuchungen (± Minuten, mit Grund),
--    wirksam ab dem angegebenen Abrechnungsmonat. Nur anhängen, nie ändern.
-- ============================================================

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS zeitkonto_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS public.payroll_hour_plans (
  company_id   TEXT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id  UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  year         SMALLINT NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month        SMALLINT NOT NULL CHECK (month BETWEEN 1 AND 12),
  paid_minutes INTEGER NOT NULL CHECK (paid_minutes BETWEEN 0 AND 744 * 60),
  note         TEXT CHECK (length(note) <= 500),
  set_by       UUID REFERENCES public.users(id) ON DELETE SET NULL,
  set_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (company_id, employee_id, year, month)
);

CREATE TABLE IF NOT EXISTS public.zeitkonto_adjustments (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  company_id   TEXT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id  UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  year         SMALLINT NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month        SMALLINT NOT NULL CHECK (month BETWEEN 1 AND 12),
  minutes      INTEGER NOT NULL CHECK (minutes <> 0 AND abs(minutes) <= 744 * 60),
  reason       TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 500),
  created_by   UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS zeitkonto_adjustments_emp_idx ON public.zeitkonto_adjustments(company_id, employee_id, year, month);

-- Korrekturbuchungen sind Nachweise: nicht ändern, nur im Löschlauf der Firma entfernen.
CREATE OR REPLACE FUNCTION app.zeitkonto_adjustments_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (
    app.purging(OLD.company_id)
    OR EXISTS (SELECT 1 FROM public.companies c WHERE c.id = OLD.company_id AND (c.is_demo OR c.signup_pending))
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Korrekturbuchungen des Arbeitszeitkontos sind unveränderlich – bitte eine Gegenbuchung anlegen';
END;
$$;
DROP TRIGGER IF EXISTS zeitkonto_adjustments_append_only ON public.zeitkonto_adjustments;
CREATE TRIGGER zeitkonto_adjustments_append_only
  BEFORE UPDATE OR DELETE ON public.zeitkonto_adjustments
  FOR EACH ROW EXECUTE FUNCTION app.zeitkonto_adjustments_append_only();

ALTER TABLE public.payroll_hour_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_hour_plans FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.payroll_hour_plans;
CREATE POLICY tenant_isolation ON public.payroll_hour_plans
  USING (app.row_visible(company_id)) WITH CHECK (app.row_visible(company_id));

ALTER TABLE public.zeitkonto_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.zeitkonto_adjustments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.zeitkonto_adjustments;
CREATE POLICY tenant_isolation ON public.zeitkonto_adjustments
  USING (app.row_visible(company_id)) WITH CHECK (app.row_visible(company_id));
