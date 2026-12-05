-- ============================================================
-- 0023_zeitkonto_split — Auszahlung aufteilen: Überweisung + bar
--
-- payroll_hour_plans.cash_minutes: von den festgelegten Stunden
-- (paid_minutes) bar auszuzahlen; der Rest geht per Überweisung.
-- Die Abrechnung teilt den Auszahlungsbetrag anteilig auf.
-- payslips.payment_method kann dadurch auch 'GEMISCHT' sein.
-- ============================================================

ALTER TABLE public.payroll_hour_plans ADD COLUMN IF NOT EXISTS cash_minutes INTEGER;
ALTER TABLE public.payroll_hour_plans DROP CONSTRAINT IF EXISTS payroll_hour_plans_cash_check;
ALTER TABLE public.payroll_hour_plans
  ADD CONSTRAINT payroll_hour_plans_cash_check
  CHECK (cash_minutes IS NULL OR (paid_minutes IS NOT NULL AND cash_minutes BETWEEN 0 AND paid_minutes));
