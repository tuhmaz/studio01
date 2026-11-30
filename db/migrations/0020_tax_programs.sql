-- ============================================================
-- 0020_tax_programs — amtliche Lohnsteuer-PAP ohne neues Deployment
--
-- Der Programmablaufplan (PAP) des BMF erscheint als XML-Pseudocode, für
-- ein neues Jahr meist erst im November/Dezember, manchmal geändert im
-- laufenden Jahr. Die Anwendung bringt die bekannten Jahrgänge mit
-- (src/lib/payroll/pap/bundled.ts); neuere Fassungen landen hier – per
-- automatischem Abruf beim BMF oder Upload durch den Plattformbetreiber.
-- Der Interpreter (src/lib/payroll/pap/interpreter.ts) führt sie aus, ohne
-- Code auszuführen.
--
-- Plattformweit, keine Firmendaten → keine Zeilensicherheit.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.tax_programs (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  year        SMALLINT NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  sha256      TEXT NOT NULL UNIQUE CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  stand       TEXT,
  xml         TEXT NOT NULL CHECK (length(xml) < 2000000),
  source      TEXT NOT NULL CHECK (source IN ('bmf', 'upload')),
  active      BOOLEAN NOT NULL DEFAULT FALSE,
  -- Prüfung gegen die BMF-Schnittstelle: { checked, matched, error?, at }
  verification JSONB,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  activated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS tax_programs_year_idx ON public.tax_programs(year, active);

-- Jahre, deren vorläufige Rechenwerte (z. B. noch nicht verkündete Gesetze)
-- der Plattformbetreiber nach Prüfung freigegeben hat.
CREATE TABLE IF NOT EXISTS public.payroll_year_confirmations (
  year          SMALLINT PRIMARY KEY,
  -- Fingerabdruck der bestätigten Werte: ändern sie sich, gilt die Freigabe nicht mehr.
  params_hash   TEXT NOT NULL,
  confirmed_by  TEXT NOT NULL,
  confirmed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
