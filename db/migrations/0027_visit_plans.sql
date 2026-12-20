-- ============================================================
-- 0027_visit_plans — Dauerplan: wiederkehrende Einsätze
--
-- visit_plans:     die Regel (Objekt, Wochentage, Rhythmus, Team, Leistungen).
-- visit_plan_days: was für einen Termin daraus wurde. Die Zeile bleibt, wenn
--   das Büro den Einsatz löscht – er wird dann nicht neu angelegt. worker_ids
--   und categories halten fest, was angelegt wurde: weicht der Einsatz davon
--   ab, hat ihn jemand von Hand geändert und der Dauerplan lässt ihn in Ruhe.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.visit_plans (
  id             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  company_id     TEXT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  job_site_id    TEXT NOT NULL REFERENCES public.job_sites(id) ON DELETE CASCADE,
  -- 1 = Montag … 7 = Sonntag
  weekdays       SMALLINT[] NOT NULL CHECK (cardinality(weekdays) BETWEEN 1 AND 7 AND weekdays <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
  interval_weeks SMALLINT NOT NULL DEFAULT 1 CHECK (interval_weeks IN (1, 2, 4)),
  start_date     DATE NOT NULL,
  end_date       DATE CHECK (end_date IS NULL OR end_date >= start_date),
  worker_ids     TEXT[] NOT NULL DEFAULT '{}',
  -- bei jedem Besuch / nur beim ersten Besuch im Monat
  service_codes  TEXT[] NOT NULL DEFAULT '{}',
  monthly_codes  TEXT[] NOT NULL DEFAULT '{}',
  -- Bundesland des Objekts (Feiertage)
  state          TEXT NOT NULL CHECK (state IN ('BW','BY','BE','BB','HB','HH','HE','MV','NI','NW','RP','SL','SN','ST','SH','TH')),
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_by     UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (cardinality(service_codes) + cardinality(monthly_codes) > 0)
);
CREATE INDEX IF NOT EXISTS visit_plans_company_idx ON public.visit_plans(company_id, job_site_id);

CREATE TABLE IF NOT EXISTS public.visit_plan_days (
  plan_id       TEXT NOT NULL REFERENCES public.visit_plans(id) ON DELETE CASCADE,
  company_id    TEXT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  date          DATE NOT NULL,
  -- CREATED: angelegt · HOLIDAY: Feiertag, Büro entscheidet · MOVED: verlegt bzw. trotzdem · SKIPPED: fällt aus
  status        TEXT NOT NULL CHECK (status IN ('CREATED', 'HOLIDAY', 'MOVED', 'SKIPPED')),
  assignment_id TEXT,
  worker_ids    TEXT[] NOT NULL DEFAULT '{}',
  categories    TEXT[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (plan_id, date)
);
CREATE INDEX IF NOT EXISTS visit_plan_days_company_idx ON public.visit_plan_days(company_id, date);

ALTER TABLE public.job_assignments ADD COLUMN IF NOT EXISTS plan_id TEXT REFERENCES public.visit_plans(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS job_assignments_plan_idx ON public.job_assignments(plan_id, scheduled_date) WHERE plan_id IS NOT NULL;

ALTER TABLE public.visit_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.visit_plans FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.visit_plans;
CREATE POLICY tenant_isolation ON public.visit_plans
  USING (app.row_visible(company_id)) WITH CHECK (app.row_visible(company_id));

ALTER TABLE public.visit_plan_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.visit_plan_days FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.visit_plan_days;
CREATE POLICY tenant_isolation ON public.visit_plan_days
  USING (app.row_visible(company_id)) WITH CHECK (app.row_visible(company_id));
