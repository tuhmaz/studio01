-- ============================================================
-- 0018_strict_tenant_isolation — row-level security fails closed
--
-- Until now the tenant_isolation policies (0002 and later) showed every row
-- when a query ran without a company scope ("rollout mode"). A forgotten
-- withTenant() therefore leaked the data of all companies.
--
-- From now on a query sees and writes rows only when
--   * it runs inside withTenant() and the row belongs to that company, or
--   * the connection is a system connection (app.system = 'on'), which the
--     application opens deliberately for cross-company work: login by email,
--     token lookup, cron jobs, billing webhooks, the platform console.
--     See systemSql in src/lib/db.ts.
--
-- A query on the ordinary pool without a scope now returns no rows and every
-- write fails — the safe default.
--
-- Every policy named tenant_isolation is rewritten, so tables added by earlier
-- migrations are covered without listing them here. New tables must use
-- app.row_visible(company_id) in their policy.
-- ============================================================

CREATE OR REPLACE FUNCTION app.is_system()
RETURNS BOOLEAN
LANGUAGE sql STABLE
AS $$
  SELECT coalesce(current_setting('app.system', true), '') = 'on'
$$;

-- Whether a row of the given company is visible to the current connection.
CREATE OR REPLACE FUNCTION app.row_visible(row_company_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE
AS $$
  SELECT app.is_system() OR row_company_id = app.current_company_id()
$$;

GRANT EXECUTE ON FUNCTION app.is_system() TO PUBLIC;
GRANT EXECUTE ON FUNCTION app.row_visible(TEXT) TO PUBLIC;

DO $$
DECLARE
  p RECORD;
  col TEXT;
BEGIN
  FOR p IN
    SELECT schemaname, tablename FROM pg_policies
     WHERE policyname = 'tenant_isolation' AND schemaname = 'public'
  LOOP
    col := CASE WHEN p.tablename = 'companies' THEN 'id' ELSE 'company_id' END;
    EXECUTE format('DROP POLICY tenant_isolation ON %I.%I', p.schemaname, p.tablename);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I.%I
         USING (app.row_visible(%I::text))
         WITH CHECK (app.row_visible(%I::text))',
      p.schemaname, p.tablename, col, col
    );
  END LOOP;
END $$;
