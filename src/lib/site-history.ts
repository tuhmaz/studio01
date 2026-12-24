import type postgres from 'postgres';

type Db = postgres.Sql | postgres.TransactionSql;

export class SiteHistoryError extends Error {}

/**
 * Ein Objekt mit Einsätzen, Zeiten oder Protokollen darf nicht gelöscht werden:
 * Einsätze und Zeiten verlören sonst still ihre Verbindung (ON DELETE SET NULL) –
 * Berichte zeigen dann keine Straße und keinen Fahrtabzug mehr –, und Mängelmeldungen
 * würden mitgelöscht (CASCADE). Dauerpläne beendet der Aufrufer vorher samt künftiger Einsätze.
 * Ein neuer Masterplan aktualisiert vorhandene Objekte; Löschen ist dafür nicht nötig.
 */
export async function assertNoSiteHistory(db: Db, companyId: string, siteIds: string[]): Promise<void> {
  if (!siteIds.length) return;
  const ids = db.array(siteIds);
  const [row] = await db`
    SELECT
      (SELECT count(*) FROM job_assignments   WHERE company_id = ${companyId} AND job_site_id = ANY(${ids}::text[]))::int AS assignments,
      (SELECT count(*) FROM time_entries      WHERE company_id = ${companyId} AND job_site_id = ANY(${ids}::text[]))::int AS times,
      (SELECT count(*) FROM work_log_entries  WHERE company_id = ${companyId} AND job_site_id = ANY(${ids}::text[]))::int AS notes,
      (SELECT count(*) FROM defect_reports    WHERE company_id = ${companyId} AND job_site_id = ANY(${ids}::text[]))::int AS defects,
      (SELECT count(*) FROM service_checks    WHERE company_id = ${companyId} AND job_site_id = ANY(${ids}::text[]))::int AS checks,
      (SELECT count(*) FROM winter_service_logs WHERE company_id = ${companyId} AND job_site_id = ANY(${ids}::text[]))::int AS winter
  `;
  const parts = [
    row.assignments && `${row.assignments} Einsätze`,
    row.times && `${row.times} Zeiteinträge`,
    row.notes && `${row.notes} Notizen/Fotos`,
    row.defects && `${row.defects} Mängelmeldungen`,
    row.checks && `${row.checks} Checklisten-Einträge`,
    row.winter && `${row.winter} Streuprotokolle`,
  ].filter(Boolean);
  if (parts.length) {
    throw new SiteHistoryError(
      `Löschen nicht möglich: ${siteIds.length > 1 ? 'Diese Objekte haben' : 'Das Objekt hat'} ${parts.join(', ')}. ` +
      'Ohne Objekt fehlen in Berichten und Lohnzetteln Straße und Fahrtabzug. ' +
      'Zum Aktualisieren einfach den neuen Masterplan laden – vorhandene Objekte werden dabei überschrieben, nicht gelöscht.',
    );
  }
}
