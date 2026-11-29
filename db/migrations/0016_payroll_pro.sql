-- ============================================================
-- 0016_payroll_pro — Entgeltabrechnung für alle Beschäftigungsarten
--
--   * users: Stammdaten für die Entgeltbescheinigung (EBV § 1): Anschrift,
--     Geburtsdatum, Personalnummer, Krankenkasse, Konfession,
--     Kinderfreibeträge (auch halbe), PV-Kinder, Vergütungsart
--     (Stundenlohn/Monatsgehalt), Bankverbindung, Zahlungsart,
--     RV-Befreiung im Minijob, Anfangsbestand Arbeitszeitkonto.
--   * companies: Betriebsnummer, Umlagesätze U1/U2, Überstundenzuschlag,
--     Firmenkonto für SEPA-Lohnüberweisungen.
--   * payslips: Entgeltabrechnungen je Mitarbeiter und Monat. Abgeschlossene
--     Abrechnungen sind unveränderlich (Korrektur = neue Version).
--   * Barauszahlung außerhalb der Abrechnung entfällt: Mehrstunden im
--     Minijob laufen über das Arbeitszeitkonto. Alte payroll_settlements
--     bleiben als Archiv lesbar.
-- ============================================================

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS personal_nr            TEXT,
  ADD COLUMN IF NOT EXISTS birth_date             DATE,
  ADD COLUMN IF NOT EXISTS street                 TEXT,
  ADD COLUMN IF NOT EXISTS postal_code            TEXT,
  ADD COLUMN IF NOT EXISTS city                   TEXT,
  ADD COLUMN IF NOT EXISTS pay_type               TEXT NOT NULL DEFAULT 'HOURLY',
  ADD COLUMN IF NOT EXISTS monthly_salary         NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS weekly_hours           NUMERIC(4,1),
  ADD COLUMN IF NOT EXISTS kinderfreibetraege     NUMERIC(3,1),
  ADD COLUMN IF NOT EXISTS pv_kinder              SMALLINT,
  ADD COLUMN IF NOT EXISTS pv_elternschaft        BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS konfession             TEXT,
  ADD COLUMN IF NOT EXISTS krankenkasse           TEXT,
  ADD COLUMN IF NOT EXISTS kv_art                 TEXT NOT NULL DEFAULT 'GKV',
  ADD COLUMN IF NOT EXISTS pkv_beitrag            NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS minijob_rv_befreit     BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS payment_method         TEXT NOT NULL DEFAULT 'UEBERWEISUNG',
  ADD COLUMN IF NOT EXISTS iban                   TEXT,
  ADD COLUMN IF NOT EXISTS bic                    TEXT,
  ADD COLUMN IF NOT EXISTS account_holder         TEXT,
  ADD COLUMN IF NOT EXISTS zeitkonto_start_minutes INTEGER NOT NULL DEFAULT 0;

-- Bisheriges Feld „kinder“ diente als Kinderfreibeträge und PV-Kinder zugleich.
UPDATE public.users SET kinderfreibetraege = kinder WHERE kinderfreibetraege IS NULL;
UPDATE public.users SET pv_kinder = kinder, pv_elternschaft = (kinder > 0) WHERE pv_kinder IS NULL;
ALTER TABLE public.users ALTER COLUMN kinderfreibetraege SET DEFAULT 0;
ALTER TABLE public.users ALTER COLUMN kinderfreibetraege SET NOT NULL;
ALTER TABLE public.users ALTER COLUMN pv_kinder SET DEFAULT 0;
ALTER TABLE public.users ALTER COLUMN pv_kinder SET NOT NULL;
-- Kirchensteuer war ein Ja/Nein-Feld; die Konfession wird nachgetragen.
UPDATE public.users SET konfession = 'ev' WHERE has_church_tax AND konfession IS NULL;
-- Durchschnittlicher Zusatzbeitrag 2026: 2,9 %
ALTER TABLE public.users ALTER COLUMN kv_zusatz_rate SET DEFAULT 2.90;

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_pay_type_check;
ALTER TABLE public.users ADD CONSTRAINT users_pay_type_check CHECK (pay_type IN ('HOURLY', 'MONTHLY'));
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_kv_art_check;
ALTER TABLE public.users ADD CONSTRAINT users_kv_art_check CHECK (kv_art IN ('GKV', 'PKV'));
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_payment_method_check;
ALTER TABLE public.users ADD CONSTRAINT users_payment_method_check CHECK (payment_method IN ('UEBERWEISUNG', 'BAR'));
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_kinderfreibetraege_check;
ALTER TABLE public.users ADD CONSTRAINT users_kinderfreibetraege_check
  CHECK (kinderfreibetraege >= 0 AND kinderfreibetraege <= 20 AND kinderfreibetraege * 2 = floor(kinderfreibetraege * 2));

-- Arbeitszeitkonto: Anfangsbestand = letzter Übertrag der bisherigen Minijob-Abrechnung.
UPDATE public.users u
   SET zeitkonto_start_minutes = s.rollover_minutes
  FROM (
    SELECT DISTINCT ON (employee_id) employee_id, rollover_minutes
      FROM public.payroll_settlements
     WHERE status = 'SETTLED'
     ORDER BY employee_id, period_start DESC
  ) s
 WHERE s.employee_id = u.id AND u.zeitkonto_start_minutes = 0 AND s.rollover_minutes > 0;

ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS betriebsnummer               TEXT,
  ADD COLUMN IF NOT EXISTS payroll_u1_rate              NUMERIC(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payroll_u2_rate              NUMERIC(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payroll_overtime_pct         NUMERIC(5,2) NOT NULL DEFAULT 25,
  ADD COLUMN IF NOT EXISTS payroll_iban                 TEXT,
  ADD COLUMN IF NOT EXISTS payroll_bic                  TEXT,
  ADD COLUMN IF NOT EXISTS payroll_account_holder       TEXT;

CREATE TABLE IF NOT EXISTS public.payslips (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  company_id       TEXT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id      UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  year             SMALLINT NOT NULL,
  month            SMALLINT NOT NULL CHECK (month BETWEEN 1 AND 12),
  version          SMALLINT NOT NULL DEFAULT 1,
  status           TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'FINAL', 'SUPERSEDED')),
  work_from        DATE NOT NULL,
  work_to          DATE NOT NULL,
  worked_minutes   INTEGER NOT NULL DEFAULT 0,
  paid_minutes     INTEGER NOT NULL DEFAULT 0,
  zeitkonto_before INTEGER NOT NULL DEFAULT 0,
  zeitkonto_after  INTEGER NOT NULL DEFAULT 0,
  gross            NUMERIC(10,2) NOT NULL,
  net              NUMERIC(10,2) NOT NULL,
  payout           NUMERIC(10,2) NOT NULL,
  employer_total   NUMERIC(10,2) NOT NULL,
  payment_method   TEXT NOT NULL,
  data             JSONB NOT NULL,
  created_by       UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finalized_by     UUID REFERENCES public.users(id) ON DELETE SET NULL,
  finalized_at     TIMESTAMPTZ,
  UNIQUE (company_id, employee_id, year, month, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS payslips_one_draft
  ON public.payslips(company_id, employee_id, year, month) WHERE status = 'DRAFT';
CREATE UNIQUE INDEX IF NOT EXISTS payslips_one_final
  ON public.payslips(company_id, employee_id, year, month) WHERE status = 'FINAL';
CREATE INDEX IF NOT EXISTS payslips_period_idx ON public.payslips(company_id, year, month);
CREATE INDEX IF NOT EXISTS payslips_employee_idx ON public.payslips(company_id, employee_id, year DESC, month DESC);

-- Abgeschlossene Abrechnungen sind unveränderlich (GoBD). Erlaubt ist nur
-- FINAL → SUPERSEDED, wenn eine Korrektur abgeschlossen wird.
CREATE OR REPLACE FUNCTION app.payslips_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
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
DROP TRIGGER IF EXISTS payslips_immutable ON public.payslips;
CREATE TRIGGER payslips_immutable BEFORE UPDATE OR DELETE ON public.payslips
  FOR EACH ROW EXECUTE FUNCTION app.payslips_immutable();

ALTER TABLE public.payslips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payslips FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.payslips;
CREATE POLICY tenant_isolation ON public.payslips
  USING (app.current_company_id() IS NULL OR company_id = app.current_company_id())
  WITH CHECK (app.current_company_id() IS NULL OR company_id = app.current_company_id());
