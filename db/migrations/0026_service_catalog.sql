-- ============================================================
-- 0026_service_catalog — eigener Leistungskatalog je Firma
--
-- { "version": 3, "items": [ { "code", "label", "category", "color", "hidden" } ] }
-- NULL = Standardkatalog (src/lib/services.ts). Die Codes in job_sites.services
-- und job_assignments.categories bleiben unverändert; hier stehen nur Name,
-- Gruppe, Farbe, Reihenfolge und Sichtbarkeit.
-- ============================================================

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS service_catalog JSONB;
ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_service_catalog_check;
ALTER TABLE public.companies ADD CONSTRAINT companies_service_catalog_check
  CHECK (service_catalog IS NULL OR jsonb_typeof(service_catalog->'items') = 'array');
