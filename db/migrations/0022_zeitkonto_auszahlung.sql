-- ============================================================
-- 0022_zeitkonto_auszahlung — Monatsweise Zahlungsart, Datum des Anfangsbestands
--
--  * payroll_hour_plans.payment_method: Zahlungsart nur für diesen Monat
--    (bar / Überweisung). NULL = wie beim Mitarbeiter hinterlegt.
--    paid_minutes darf jetzt NULL sein (= Stunden automatisch), damit sich
--    die Zahlungsart auch ohne festgelegte Stunden ändern lässt.
--  * users.zeitkonto_start_date: Tag, an dem der Anfangsbestand erfasst
--    wurde. Ab diesem Monat läuft die 12-Monats-Frist; bisher galt der
--    Vertragsbeginn, alte Verträge erschienen dadurch sofort „überfällig“.
-- ============================================================

ALTER TABLE public.payroll_hour_plans ALTER COLUMN paid_minutes DROP NOT NULL;
ALTER TABLE public.payroll_hour_plans
  ADD COLUMN IF NOT EXISTS payment_method TEXT CHECK (payment_method IN ('BAR', 'UEBERWEISUNG'));
ALTER TABLE public.payroll_hour_plans DROP CONSTRAINT IF EXISTS payroll_hour_plans_not_empty;
ALTER TABLE public.payroll_hour_plans
  ADD CONSTRAINT payroll_hour_plans_not_empty CHECK (paid_minutes IS NOT NULL OR payment_method IS NOT NULL);

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS zeitkonto_start_date DATE;

-- Bereits erfasste Anfangsbestände: Datum aus dem Änderungsprotokoll übernehmen.
SELECT set_config('app.system', 'on', true);
UPDATE public.users u
   SET zeitkonto_start_date = (
         SELECT max(a.created_at AT TIME ZONE 'Europe/Berlin')::date
           FROM public.audit_logs a
          WHERE a.action = 'payroll.zeitkonto_start' AND a.entity_id = u.id::text
       )
 WHERE u.zeitkonto_start_minutes > 0 AND u.zeitkonto_start_date IS NULL;
