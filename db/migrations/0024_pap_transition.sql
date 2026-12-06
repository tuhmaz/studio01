-- ============================================================
-- 0024_pap_transition — Übergangsregelung Lohnsteuer
--
-- Liegt der PAP eines Jahres noch nicht vor, kann das BMF erlauben, die
-- Lohnsteuer übergangsweise nach dem PAP des Vorjahres zu berechnen
-- (z. B. BMF-Schreiben vom 04.12.2026 für 2027). Der Plattformbetreiber
-- schaltet das je Jahr mit Fundstelle frei. Sobald der PAP des Jahres
-- vorliegt, gilt automatisch dieser; die so berechneten Abrechnungen sind
-- dann nach § 41c EStG zu korrigieren.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.payroll_pap_transitions (
  year        SMALLINT PRIMARY KEY,
  pap_year    SMALLINT NOT NULL CHECK (pap_year < year),
  reference   TEXT NOT NULL CHECK (char_length(reference) BETWEEN 5 AND 300),
  enabled_by  TEXT NOT NULL,
  enabled_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
