-- ============================================================
-- 0028_masterplan_year — Jahr und Ladezeitpunkt des Masterplans
--
-- Die Objekte-Seite zeigte „Masterplan <aktuelles Kalenderjahr>“ – auch
-- nachdem im Dezember der Plan fürs Folgejahr geladen wurde. Jetzt wird
-- das Jahr beim Laden erkannt (Dateiname/Tabellenblatt) bzw. abgefragt
-- und je Firma gespeichert.
-- ============================================================

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS masterplan_year SMALLINT
  CHECK (masterplan_year IS NULL OR masterplan_year BETWEEN 2000 AND 2100);
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS masterplan_loaded_at TIMESTAMPTZ;
