/**
 * GET /api/payroll/export?kind=journal|sepa&year=2026&month=11[&date=YYYY-MM-DD]
 *
 * Nur abgeschlossene Abrechnungen:
 *  - journal: Lohnjournal (CSV, Semikolon) für die Steuerberatung
 *  - sepa:    Sammelüberweisung der Auszahlungsbeträge (pain.001.001.09, SALA)
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenant } from '@/lib/db';
import { getRequestSession, getRequestIp, getUserAgent } from '@/lib/request-context';
import { hasPermission } from '@/lib/permissions';
import { writeAuditLog } from '@/lib/audit';
import { berlinDate } from '@/lib/employment';
import { lohnjournalCsv, sepaSalaryXml } from '@/lib/payroll/exports';
import { payoutSplit } from '@/lib/payroll/engine';
import { isValidIban } from '@/lib/payroll/validate';
import type { PayslipRow } from '@/lib/payroll/service';

function err(msg: string, status = 400) {
  return NextResponse.json({ error: msg }, { status });
}

export async function GET(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return err('Nicht authentifiziert', 401);
  const url = new URL(req.url);
  const kind = url.searchParams.get('kind');
  const year = Number(url.searchParams.get('year'));
  const month = Number(url.searchParams.get('month'));
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return err('Ungültiger Monat');
  if (kind !== 'journal' && kind !== 'sepa') return err('Unbekannter Export');
  if (!hasPermission(session, kind === 'sepa' ? 'payroll.settle' : 'payroll.view')) return err('Keine Berechtigung', 403);
  const mm = String(month).padStart(2, '0');

  try {
    return await withTenant(session.companyId, async db => {
      const rows = await db`
        SELECT * FROM payslips
         WHERE company_id = ${session.companyId} AND year = ${year} AND month = ${month} AND status = 'FINAL'
         ORDER BY data->'employee'->>'name'
      ` as unknown as PayslipRow[];
      if (!rows.length) return err('Für diesen Monat sind noch keine Abrechnungen abgeschlossen.', 409);

      if (kind === 'journal') {
        await writeAuditLog({
          session, action: 'payroll.export_journal', entityType: 'payslips', entityId: `${year}-${mm}`,
          newValue: { count: rows.length }, ipAddress: getRequestIp(req), userAgent: getUserAgent(req),
        });
        return new NextResponse(lohnjournalCsv(rows), {
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="Lohnjournal_${year}-${mm}.csv"`,
            'cache-control': 'no-store',
          },
        });
      }

      const [company] = await db`
        SELECT name, payroll_iban, payroll_bic, payroll_account_holder FROM companies WHERE id = ${session.companyId}
      `;
      if (!company?.payroll_iban || !isValidIban(company.payroll_iban)) {
        return err('Bitte unter Einstellungen → Lohnabrechnung das Firmenkonto (IBAN) hinterlegen.', 409);
      }
      const transfers = rows.filter(r => payoutSplit(r.data.calc, r.data.employee).ueberweisung > 0);
      const missing = transfers.filter(r => !isValidIban(r.data.employee.iban)).map(r => r.data.employee.name);
      if (missing.length) return err(`IBAN fehlt oder ist ungültig: ${missing.join(', ')}`, 409);
      if (!transfers.length) return err('Keine Überweisungen in diesem Monat (alle bar).', 409);
      const requested = url.searchParams.get('date');
      const today = berlinDate();
      const date = requested && /^\d{4}-\d{2}-\d{2}$/.test(requested) && requested >= today ? requested : today;
      const xmlDoc = sepaSalaryXml(transfers, {
        name: company.payroll_account_holder || company.name, iban: company.payroll_iban, bic: company.payroll_bic,
      }, date);
      await writeAuditLog({
        session, action: 'payroll.export_sepa', entityType: 'payslips', entityId: `${year}-${mm}`,
        newValue: { count: transfers.length, executionDate: date }, ipAddress: getRequestIp(req), userAgent: getUserAgent(req),
      });
      return new NextResponse(xmlDoc, {
        headers: {
          'content-type': 'application/xml; charset=utf-8',
          'content-disposition': `attachment; filename="SEPA_Lohn_${year}-${mm}.xml"`,
          'cache-control': 'no-store',
        },
      });
    });
  } catch (e: any) {
    console.error('[api/payroll/export]', e?.message);
    return err('Serverfehler', 500);
  }
}
