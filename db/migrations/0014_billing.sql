-- ============================================================
-- 0014_billing — Abonnement (Mollie), Rechnungen, Testphase
--
--   * companies.billing_exempt — zahlt nie (eigene Firma). Alle Firmen, die
--     es vor diesem Update schon gab, werden befreit (Bestandsschutz);
--     neue Registrierungen bekommen 14 Tage Testphase.
--   * subscriptions — ein Abo je Firma (Paket = Anzahl Mitarbeiter).
--   * billing_payments — jede Zahlung bei Mollie (erste, Verlängerung, Upgrade).
--   * invoices — unveränderliche Rechnungen (GoBD): Nummer lückenlos je Jahr,
--     Verkäufer und Käufer als Momentaufnahme, Beträge netto/USt/brutto.
-- ============================================================

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS billing_exempt BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS vat_id TEXT;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS billing_email TEXT;

-- Bestandsschutz: nur beim ersten Einspielen (Spalte trial_ends_at ist dann überall leer).
UPDATE public.companies SET billing_exempt = TRUE
 WHERE trial_ends_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM public.companies WHERE trial_ends_at IS NOT NULL);

CREATE TABLE IF NOT EXISTS public.subscriptions (
  company_id              TEXT PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  interval                TEXT NOT NULL CHECK (interval IN ('month', 'year')),
  seats                   INTEGER NOT NULL CHECK (seats BETWEEN 1 AND 10000),
  -- Verkleinerung gilt erst ab der nächsten Laufzeit.
  pending_seats           INTEGER CHECK (pending_seats IS NULL OR pending_seats BETWEEN 1 AND 10000),
  status                  TEXT NOT NULL CHECK (status IN ('pending', 'active', 'past_due', 'canceled')),
  current_period_start    DATE,
  current_period_end      DATE,          -- erster Tag NACH der bezahlten Laufzeit
  cancel_at_period_end    BOOLEAN NOT NULL DEFAULT FALSE,
  mollie_customer_id      TEXT,
  mollie_subscription_id  TEXT,
  past_due_since          TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.billing_payments (
  id            TEXT PRIMARY KEY,            -- Mollie-ID (tr_…)
  company_id    TEXT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('first', 'renewal', 'upgrade')),
  status        TEXT NOT NULL,               -- Status bei Mollie (open, paid, failed, …)
  interval      TEXT NOT NULL CHECK (interval IN ('month', 'year')),
  seats         INTEGER NOT NULL,
  period_start  DATE NOT NULL,
  period_end    DATE NOT NULL,
  net_cents     INTEGER NOT NULL,
  vat_cents     INTEGER NOT NULL,
  gross_cents   INTEGER NOT NULL,
  description   TEXT NOT NULL,
  paid_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS billing_payments_company_idx ON public.billing_payments(company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.invoice_sequences (
  year  INTEGER PRIMARY KEY,
  last  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS public.invoices (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  number       TEXT NOT NULL UNIQUE,
  issued_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  payment_id   TEXT UNIQUE REFERENCES public.billing_payments(id),
  seller       JSONB NOT NULL,
  buyer        JSONB NOT NULL,
  lines        JSONB NOT NULL,
  net_cents    INTEGER NOT NULL,
  vat_rate     NUMERIC(5,2) NOT NULL,
  vat_cents    INTEGER NOT NULL,
  gross_cents  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS invoices_company_idx ON public.invoices(company_id, issued_at DESC);

-- Rechnungen sind unveränderlich.
CREATE OR REPLACE FUNCTION app.invoices_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Rechnungen können nicht geändert oder gelöscht werden';
END $$;
DROP TRIGGER IF EXISTS invoices_immutable ON public.invoices;
CREATE TRIGGER invoices_immutable BEFORE UPDATE OR DELETE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app.invoices_immutable();

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscriptions', 'billing_payments', 'invoices'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON public.%I
      USING (app.current_company_id() IS NULL OR company_id = app.current_company_id())
      WITH CHECK (app.current_company_id() IS NULL OR company_id = app.current_company_id())$p$, t);
  END LOOP;
END $$;
