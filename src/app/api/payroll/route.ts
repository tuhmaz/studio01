/**
 * POST /api/payroll — Entgeltabrechnung
 *
 *  overview   { year, month }                 Monatsübersicht (gespeichert + Vorschau)
 *  calculate  { year, month, employeeIds? }   Entwürfe (neu) berechnen
 *  finalize   { ids }                         Entwürfe abschließen (unveränderlich)
 *  correct    { id }                          Korrektur einer abgeschlossenen Abrechnung
 *  discard    { id }                          Entwurf verwerfen
 *  get        { id }                          eine Abrechnung (Beschäftigte: nur eigene, abgeschlossene)
 *  preview    { employeeId, year, month }     abgeschlossen › Entwurf › Live-Berechnung
 *  history    { employeeId }                  alle Abrechnungen eines Mitarbeiters
 *  legacy     { employeeId? }                 alte Minijob-Aufteilungen (nur lesen)
 *
 *  Arbeitszeitkonto:
 *  zeitkonten       { year, month }                              alle Konten des Monats
 *  zeitkonto_ledger { employeeId }                               Verlauf (auch die eigene Person)
 *  set_hours        { employeeId, year, month, paidMinutes?|null, cashMinutes?|null, paymentMethod?|null, note? }
 *                   Auszahlung (Stunden) und Zahlungsart für den Monat festlegen / zurücksetzen
 *  zeitkonto_adjust { employeeId, year, month, minutes, reason }  Korrekturbuchung
 *  zeitkonto_enable { employeeId, enabled, year?, month? }  Arbeitszeitkonto für Stundenlöhner ein/aus
 *  hours_check      {}                                            abgerechnete Stunden gegen die Zeiterfassung prüfen
 *  hours_check_book { employeeId, year, month, items: [{ periodStart, minutes }], mode: 'book' | 'done' }
 *                   Abweichungen als Korrektur buchen oder nur als erledigt markieren
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenant, type Db } from '@/lib/db';
import { getRequestSession, getRequestIp, getUserAgent } from '@/lib/request-context';
import { hasPermission } from '@/lib/permissions';
import { writeAuditLog } from '@/lib/audit';
import { assertWritable, BillingError } from '@/lib/billing/entitlement';
import { PayrollYearUnsupportedError, paramYears } from '@/lib/payroll/params';
import { payrollYearStatus } from '@/lib/payroll/years';
import { bookingReason, checkHours } from '@/lib/payroll/hours-check';
import { monthsUntilDue, zeitkontoLedger } from '@/lib/payroll/zeitkonto';
import { payoutMethod, payoutSplit } from '@/lib/payroll/engine';
import {
  PayrollError,
  zeitkontoBefore,
  calcSummary,
  calculateDrafts,
  computeMonth,
  finalizePayslips,
  startCorrection,
  summarize,
  workWindow,
  type PayslipRow,
} from '@/lib/payroll/service';

function err(msg: string, status = 400) {
  return NextResponse.json({ error: msg }, { status });
}

function period(body: any) {
  const year = Number(body?.year);
  const month = Number(body?.month);
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new PayrollError('Ungültiger Abrechnungsmonat');
  }
  return { year, month };
}

async function ensureEmployee(db: Db, companyId: string, employeeId: unknown) {
  if (typeof employeeId !== 'string' || !employeeId) throw new PayrollError('employeeId fehlt');
  const [row] = await db`SELECT id FROM users WHERE id::text = ${employeeId} AND company_id = ${companyId}`;
  if (!row) throw new PayrollError('Mitarbeiter nicht gefunden', 404);
}

/**
 * Abgeschlossene Abrechnungen eines Jahres, deren Lohnsteuer nach der
 * Übergangsregelung (PAP des Vorjahres) gerechnet wurde – zu korrigieren,
 * sobald der PAP des Jahres selbst gilt. Monate mit laufender Korrektur fehlen.
 */
async function transitionCorrections(db: Db, companyId: string, year: number, status: { transition: unknown; pap: unknown }) {
  if (status.transition || !status.pap) return [];
  const rows = await db`
    SELECT f.id, f.month, f.data->'employee'->>'name' AS name, f.data->'calc'->'pap'->'transition'->>'papYear' AS pap_year
      FROM payslips f
     WHERE f.company_id = ${companyId} AND f.year = ${year} AND f.status = 'FINAL'
       AND f.data->'calc'->'pap' ? 'transition'
       AND NOT EXISTS (
         SELECT 1 FROM payslips d WHERE d.company_id = f.company_id AND d.employee_id = f.employee_id
            AND d.year = f.year AND d.month = f.month AND d.status = 'DRAFT'
       )
     ORDER BY f.month, name
  `;
  return rows.map(r => ({ id: r.id as string, month: Number(r.month), name: r.name as string, papYear: Number(r.pap_year) }));
}

export async function POST(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return err('Nicht authentifiziert', 401);

  let body: any;
  try { body = await req.json(); } catch { return err('Ungültiger JSON-Body'); }
  if (!body || typeof body !== 'object') return err('Ungültiger JSON-Body');
  const { action } = body;
  const companyId = session.companyId;
  const canView = hasPermission(session, 'payroll.view');
  const audit = (actionName: string, entityId: string, newValue: unknown) => writeAuditLog({
    session, action: actionName, entityType: 'payslips', entityId, newValue,
    ipAddress: getRequestIp(req), userAgent: getUserAgent(req),
  });

  try {
    return await withTenant(companyId, async db => {
      switch (action) {
        case 'overview': {
          if (!canView) return err('Keine Berechtigung', 403);
          const { year, month } = period(body);
          const stored = await db`
            SELECT * FROM payslips WHERE company_id = ${companyId} AND year = ${year} AND month = ${month}
               AND status IN ('DRAFT', 'FINAL')
          ` as unknown as PayslipRow[];
          let previews: ReturnType<typeof computeMonth> extends Promise<infer T> ? T : never = [];
          let unsupported: string | null = null;
          try {
            previews = await computeMonth(db, companyId, year, month);
          } catch (e) {
            if (!(e instanceof PayrollYearUnsupportedError)) throw e;
            unsupported = e.message;
          }
          const byEmployee = new Map<string, { final?: PayslipRow; draft?: PayslipRow }>();
          for (const r of stored) {
            const k = String(r.employee_id);
            const entry = byEmployee.get(k) ?? {};
            if (r.status === 'FINAL') entry.final = r; else entry.draft = r;
            byEmployee.set(k, entry);
          }
          const employees = previews.map(p => {
            const s = byEmployee.get(p.employee.id) ?? {};
            byEmployee.delete(p.employee.id);
            const c = p.snapshot.calc;
            return {
              id: p.employee.id,
              name: p.employee.name,
              personalNr: p.employee.personalNr,
              contractType: p.employee.contractType,
              payType: p.employee.payType,
              paymentMethod: p.employee.paymentMethod,
              final: s.final ? summarize(s.final) : null,
              draft: s.draft ? summarize(s.draft) : null,
              preview: {
                gross: c.gesamtbrutto, net: c.netto, payout: c.auszahlung, employerTotal: c.arbeitgeber.total,
                ...calcSummary(c),
              },
            };
          });
          // Gespeicherte Abrechnungen von Personen, die heute nicht mehr in der Liste wären
          for (const [id, s] of byEmployee) {
            const any = s.final ?? s.draft!;
            employees.push({
              id, name: any.data.employee.name, personalNr: any.data.employee.personalNr,
              contractType: any.data.employee.contractType, payType: any.data.employee.payType,
              paymentMethod: any.data.employee.paymentMethod,
              final: s.final ? summarize(s.final) : null, draft: s.draft ? summarize(s.draft) : null,
              preview: null as any,
            });
          }
          const [legacy] = await db`
            SELECT count(*)::int AS n FROM payroll_settlements WHERE company_id = ${companyId}
          `;
          const yearStatus = await payrollYearStatus(year, db);
          return NextResponse.json({
            data: {
              year, month, workWindow: workWindow(year, month), employees, unsupported,
              supportedYears: paramYears(), legacyCount: legacy.n,
              yearStatus,
              transitionCorrections: await transitionCorrections(db, companyId, year, yearStatus),
            },
          });
        }

        case 'calculate': {
          if (!hasPermission(session, 'payroll.manage')) return err('Keine Berechtigung', 403);
          await assertWritable(companyId, db);
          const { year, month } = period(body);
          const ids = Array.isArray(body.employeeIds) ? body.employeeIds.filter((x: unknown) => typeof x === 'string') : undefined;
          const saved = await calculateDrafts(db, companyId, session.userId, year, month, ids);
          await audit('payroll.calculate', `${year}-${month}`, { count: saved.length });
          return NextResponse.json({ data: saved.map(summarize) });
        }

        case 'finalize': {
          if (!hasPermission(session, 'payroll.settle')) return err('Keine Berechtigung', 403);
          await assertWritable(companyId, db);
          const ids = Array.isArray(body.ids) ? body.ids.filter((x: unknown) => typeof x === 'string') : [];
          if (!ids.length) return err('Keine Abrechnungen ausgewählt');
          const result = await finalizePayslips(db, companyId, session.userId, ids);
          for (const f of result.finalized) {
            await audit('payroll.finalize', f.id, { employeeId: f.employee_id, year: f.year, month: f.month, version: f.version, payout: f.payout });
          }
          return NextResponse.json({ data: { finalized: result.finalized.map(summarize), blocked: result.blocked } });
        }

        case 'correct_transition': {
          // § 41c EStG: nach Übergangsregelung abgeschlossene Monate mit dem jetzt geltenden PAP neu rechnen
          if (!hasPermission(session, 'payroll.manage')) return err('Keine Berechtigung', 403);
          await assertWritable(companyId, db);
          const { year } = period(body);
          const status = await payrollYearStatus(year, db);
          const open = await transitionCorrections(db, companyId, year, status);
          if (!open.length) return err('Keine Abrechnungen zu korrigieren – der PAP des Jahres liegt noch nicht vor oder alles ist korrigiert.', 409);
          const created = [];
          for (const c of open) {
            const row = await startCorrection(db, companyId, session.userId, c.id);
            await audit('payroll.correct', row.id, { replaces: c.id, version: row.version, reason: 'pap_transition' });
            created.push(summarize(row));
          }
          return NextResponse.json({ data: created });
        }

        case 'correct': {
          if (!hasPermission(session, 'payroll.manage')) return err('Keine Berechtigung', 403);
          await assertWritable(companyId, db);
          if (typeof body.id !== 'string') return err('id fehlt');
          const row = await startCorrection(db, companyId, session.userId, body.id);
          await audit('payroll.correct', row.id, { replaces: body.id, version: row.version });
          return NextResponse.json({ data: summarize(row) });
        }

        case 'discard': {
          if (!hasPermission(session, 'payroll.manage')) return err('Keine Berechtigung', 403);
          if (typeof body.id !== 'string') return err('id fehlt');
          const rows = await db`
            DELETE FROM payslips WHERE company_id = ${companyId} AND id = ${body.id} AND status = 'DRAFT' RETURNING id
          `;
          if (!rows.length) return err('Entwurf nicht gefunden', 404);
          await audit('payroll.discard', body.id, null);
          return NextResponse.json({ data: null });
        }

        case 'get': {
          if (typeof body.id !== 'string') return err('id fehlt');
          const [row] = await db`SELECT * FROM payslips WHERE company_id = ${companyId} AND id = ${body.id}` as unknown as PayslipRow[];
          if (!row) return err('Abrechnung nicht gefunden', 404);
          const own = String(row.employee_id) === session.userId;
          if (!canView && !(own && row.status !== 'DRAFT')) return err('Keine Berechtigung', 403);
          return NextResponse.json({ data: { ...summarize(row), snapshot: row.data } });
        }

        case 'preview': {
          const { year, month } = period(body);
          await ensureEmployee(db, companyId, body.employeeId);
          const own = body.employeeId === session.userId;
          if (!canView && !own) return err('Keine Berechtigung', 403);
          const [row] = await db`
            SELECT * FROM payslips WHERE company_id = ${companyId} AND employee_id::text = ${body.employeeId}
               AND year = ${year} AND month = ${month}
               AND status IN (${canView ? 'DRAFT' : 'FINAL'}, 'FINAL')
             ORDER BY (status = 'FINAL') DESC LIMIT 1
          ` as unknown as PayslipRow[];
          if (row) return NextResponse.json({ data: { ...summarize(row), snapshot: row.data } });
          if (!canView) return err('Für diesen Monat liegt noch keine abgeschlossene Abrechnung vor.', 404);
          const [p] = await computeMonth(db, companyId, year, month, [body.employeeId]);
          if (!p) return err('In diesem Monat nicht beschäftigt.', 404);
          return NextResponse.json({ data: { id: null, status: 'PREVIEW', snapshot: p.snapshot } });
        }

        case 'history': {
          await ensureEmployee(db, companyId, body.employeeId);
          const own = body.employeeId === session.userId;
          if (!canView && !own) return err('Keine Berechtigung', 403);
          const rows = await db`
            SELECT * FROM payslips WHERE company_id = ${companyId} AND employee_id::text = ${body.employeeId}
               ${canView ? db`` : db`AND status <> 'DRAFT'`}
             ORDER BY year DESC, month DESC, version DESC
          ` as unknown as PayslipRow[];
          return NextResponse.json({ data: rows.map(r => ({ ...summarize(r), year: r.year, month: r.month })) });
        }

        case 'zeitkonten': {
          if (!canView) return err('Keine Berechtigung', 403);
          const { year, month } = period(body);
          let previews: Awaited<ReturnType<typeof computeMonth>> = [];
          try {
            previews = await computeMonth(db, companyId, year, month);
          } catch (e) {
            if (!(e instanceof PayrollYearUnsupportedError)) throw e;
          }
          const finals = await db`
            SELECT employee_id::text AS employee_id, worked_minutes, paid_minutes, zeitkonto_before, zeitkonto_after, data
              FROM payslips WHERE company_id = ${companyId} AND year = ${year} AND month = ${month} AND status = 'FINAL'
          `;
          const finalBy = new Map(finals.map(f => [f.employee_id as string, f]));
          const plans = await db`
            SELECT p.employee_id::text AS employee_id, p.paid_minutes, p.cash_minutes, p.payment_method, p.note, p.set_at, u.name AS set_by
              FROM payroll_hour_plans p LEFT JOIN users u ON u.id = p.set_by
             WHERE p.company_id = ${companyId} AND p.year = ${year} AND p.month = ${month}
          `;
          const planBy = new Map(plans.map(p => [p.employee_id as string, p]));
          const accounts = [];
          // Stundenlöhner ohne Arbeitszeitkonto – lässt sich hier einschalten.
          const candidates = previews
            .filter(p => p.employee.payType === 'HOURLY' && !p.snapshot.calc.hours.usesZeitkonto && !finalBy.has(p.employee.id))
            .map(p => ({ id: p.employee.id, name: p.employee.name, contractType: p.employee.contractType, worked: p.snapshot.calc.hours.worked }));
          for (const p of previews) {
            const h = p.snapshot.calc.hours;
            const f = finalBy.get(p.employee.id);
            const fh = f ? (typeof f.data === 'string' ? JSON.parse(f.data) : f.data).calc.hours : null;
            const usesZeitkonto = fh ? !!fh.usesZeitkonto : h.usesZeitkonto;
            if (!usesZeitkonto) continue;
            const ledger = await zeitkontoLedger(db, companyId, p.employee.id);
            const plan = planBy.get(p.employee.id);
            const target = Number(p.employee.monthlyTargetHours ?? 0) * 60;
            accounts.push({
              id: p.employee.id,
              name: p.employee.name,
              contractType: p.employee.contractType,
              hourlyRate: p.employee.hourlyRate,
              ...(() => {
                const snap = f ? (typeof f.data === 'string' ? JSON.parse(f.data) : f.data) : p.snapshot;
                const zahlung = payoutSplit(snap.calc, snap.employee ?? p.employee);
                return { zahlung, paymentMethod: payoutMethod(zahlung) ?? (snap.employee ?? p.employee).paymentMethod };
              })(),
              status: f ? 'FINAL' : 'OPEN',
              before: f ? Number(f.zeitkonto_before) : h.zeitkontoBefore,
              worked: f ? Number(f.worked_minutes) : h.worked,
              paid: f ? Number(f.paid_minutes) : h.paid,
              after: f ? Number(f.zeitkonto_after) : h.zeitkontoAfter,
              planned: f ? !!fh?.planned : !!h.planned,
              limit: (fh ?? h).limit ?? null,
              minimum: (fh ?? h).minimum ?? 0,
              plan: plan ? { minutes: plan.paid_minutes == null ? null : Number(plan.paid_minutes), cashMinutes: plan.cash_minutes == null ? null : Number(plan.cash_minutes), paymentMethod: plan.payment_method ?? null, note: plan.note ?? null, setBy: plan.set_by ?? null, setAt: new Date(plan.set_at).toISOString() } : null,
              threshold50: target > 0 ? Math.round(target * 0.5) : null,
              warnings: p.snapshot.calc.warnings.filter(w => w.code.startsWith('plan_') || w.code === 'zeitkonto_high' || w.code === 'exit_payout_over_limit'),
              // Posten, deren 12-Monats-Frist in höchstens 2 Monaten endet oder abgelaufen ist
              dueSoon: ledger.lots
                .filter(l => monthsUntilDue(l, year, month) <= 2)
                .map(l => ({ ...l, monthsLeft: monthsUntilDue(l, year, month) })),
            });
          }
          return NextResponse.json({ data: { year, month, accounts, candidates } });
        }

        case 'zeitkonto_ledger': {
          await ensureEmployee(db, companyId, body.employeeId);
          const own = body.employeeId === session.userId;
          if (!canView && !own) return err('Keine Berechtigung', 403);
          return NextResponse.json({ data: await zeitkontoLedger(db, companyId, body.employeeId) });
        }

        case 'set_hours': {
          if (!hasPermission(session, 'payroll.manage')) return err('Keine Berechtigung', 403);
          await assertWritable(companyId, db);
          const { year, month } = period(body);
          await ensureEmployee(db, companyId, body.employeeId);
          const [final] = await db`
            SELECT 1 FROM payslips WHERE company_id = ${companyId} AND employee_id::text = ${body.employeeId}
               AND year = ${year} AND month = ${month} AND status = 'FINAL'
               AND NOT EXISTS (SELECT 1 FROM payslips d WHERE d.company_id = ${companyId} AND d.employee_id::text = ${body.employeeId}
                                 AND d.year = ${year} AND d.month = ${month} AND d.status = 'DRAFT')
          `;
          if (final) return err('Der Monat ist abgeschlossen. Für eine Änderung zuerst eine Korrektur starten.', 409);
          const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) || null : null;
          const [current] = await db`
            SELECT paid_minutes, cash_minutes, payment_method FROM payroll_hour_plans
             WHERE company_id = ${companyId} AND employee_id::text = ${body.employeeId} AND year = ${year} AND month = ${month}
          `;
          // Stunden: Zahl = festgelegt, null = automatisch; fehlt das Feld, bleibt es, wie es ist.
          let minutes: number | null = current?.paid_minutes ?? null;
          if ('paidMinutes' in body) {
            if (body.paidMinutes === null) minutes = null;
            else {
              minutes = Number(body.paidMinutes);
              if (!Number.isInteger(minutes) || minutes < 0 || minutes > 744 * 60) return err('Ungültige Stundenzahl');
            }
          }
          // Zahlungsart nur für diesen Monat: 'BAR' | 'UEBERWEISUNG', null = wie beim Mitarbeiter.
          let method: string | null = current?.payment_method ?? null;
          if ('paymentMethod' in body) {
            if (body.paymentMethod !== null && body.paymentMethod !== 'BAR' && body.paymentMethod !== 'UEBERWEISUNG') return err('Ungültige Zahlungsart');
            method = body.paymentMethod;
          }
          // Aufteilung: davon bar (Minuten), Rest per Überweisung; null = keine Aufteilung.
          let cash: number | null = current?.cash_minutes ?? null;
          if ('cashMinutes' in body) {
            if (body.cashMinutes === null) cash = null;
            else {
              cash = Number(body.cashMinutes);
              if (!Number.isInteger(cash) || cash < 0) return err('Ungültige Stundenzahl (bar)');
            }
          }
          if (cash != null && (minutes == null || cash > minutes)) {
            return err('Der Baranteil kann nicht größer sein als die festgelegten Stunden.');
          }
          if (cash != null) method = null; // Aufteilung ersetzt die Zahlungsart des Monats
          if (minutes == null && method == null) {
            await db`DELETE FROM payroll_hour_plans WHERE company_id = ${companyId} AND employee_id::text = ${body.employeeId} AND year = ${year} AND month = ${month}`;
          } else {
            await db`
              INSERT INTO payroll_hour_plans (company_id, employee_id, year, month, paid_minutes, cash_minutes, payment_method, note, set_by)
              VALUES (${companyId}, ${body.employeeId}, ${year}, ${month}, ${minutes}, ${cash}, ${method}, ${note}, ${session.userId})
              ON CONFLICT (company_id, employee_id, year, month)
              DO UPDATE SET paid_minutes = EXCLUDED.paid_minutes, cash_minutes = EXCLUDED.cash_minutes, payment_method = EXCLUDED.payment_method,
                            note = EXCLUDED.note, set_by = EXCLUDED.set_by, set_at = NOW()
            `;
          }
          // Entwurf sofort neu rechnen, damit Netto, Auszahlung und Kontostand stimmen.
          const saved = await calculateDrafts(db, companyId, session.userId, year, month, [body.employeeId]);
          await audit('payroll.set_hours', `${body.employeeId}:${year}-${month}`, { paidMinutes: minutes, cashMinutes: cash, paymentMethod: method, note });
          return NextResponse.json({ data: saved.map(summarize) });
        }

        case 'zeitkonto_enable': {
          if (!hasPermission(session, 'payroll.manage')) return err('Keine Berechtigung', 403);
          await assertWritable(companyId, db);
          await ensureEmployee(db, companyId, body.employeeId);
          const enabled = body.enabled === true;
          const [u] = await db`
            UPDATE users SET zeitkonto_enabled = ${enabled}
             WHERE company_id = ${companyId} AND id::text = ${body.employeeId} AND pay_type = 'HOURLY' AND contract_type <> 'MINIJOB'
            RETURNING id
          `;
          if (!u) return err('Nur für Stundenlöhner, die kein Minijob sind (Minijob führt das Konto immer).', 409);
          // offene Entwürfe des Monats sofort neu rechnen
          if (body.year != null) {
            const { year, month } = period(body);
            const [draft] = await db`
              SELECT 1 FROM payslips WHERE company_id = ${companyId} AND employee_id::text = ${body.employeeId}
                 AND year = ${year} AND month = ${month} AND status = 'DRAFT'
            `;
            if (draft) await calculateDrafts(db, companyId, session.userId, year, month, [body.employeeId]);
          }
          await audit('payroll.zeitkonto_enable', String(body.employeeId), { enabled });
          return NextResponse.json({ data: { enabled } });
        }

        case 'zeitkonto_adjust': {
          if (!hasPermission(session, 'payroll.manage')) return err('Keine Berechtigung', 403);
          await assertWritable(companyId, db);
          const { year, month } = period(body);
          await ensureEmployee(db, companyId, body.employeeId);
          const minutes = Number(body.minutes);
          const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
          if (!Number.isInteger(minutes) || minutes === 0 || Math.abs(minutes) > 744 * 60) return err('Ungültige Stundenzahl');
          if (reason.length < 3 || reason.length > 500) return err('Bitte einen Grund angeben (3–500 Zeichen).');
          // Nur für noch offene Monate: abgeschlossene Abrechnungen bleiben, wie sie sind.
          const [lastFinal] = await db`
            SELECT year, month FROM payslips WHERE company_id = ${companyId} AND employee_id::text = ${body.employeeId}
               AND status = 'FINAL' ORDER BY year DESC, month DESC LIMIT 1
          `;
          if (lastFinal && (year < Number(lastFinal.year) || (year === Number(lastFinal.year) && month <= Number(lastFinal.month)))) {
            return err(`Bis ${String(lastFinal.month).padStart(2, '0')}/${lastFinal.year} ist abgerechnet – die Korrektur bitte für einen späteren Monat buchen.`, 409);
          }
          const [user] = await db`SELECT * FROM users WHERE company_id = ${companyId} AND id::text = ${body.employeeId}`;
          const before = await zeitkontoBefore(db, companyId, user, year, month);
          if (before + minutes < 0) {
            return err(`Das Konto stünde danach bei ${((before + minutes) / 60).toFixed(2).replace('.', ',')} Std. – Minusstunden sind nicht vorgesehen.`);
          }
          const [row] = await db`
            INSERT INTO zeitkonto_adjustments (company_id, employee_id, year, month, minutes, reason, created_by)
            VALUES (${companyId}, ${body.employeeId}, ${year}, ${month}, ${minutes}, ${reason}, ${session.userId})
            RETURNING id
          `;
          await audit('payroll.zeitkonto_adjust', row.id as string, { employeeId: body.employeeId, year, month, minutes, reason });
          return NextResponse.json({ data: { id: row.id, balanceBefore: before, balanceAfter: before + minutes } });
        }

        case 'hours_check': {
          if (!canView) return err('Keine Berechtigung', 403);
          const { employees } = await checkHours(db, companyId);
          return NextResponse.json({ data: { employees } });
        }

        case 'hours_check_book': {
          if (!hasPermission(session, 'payroll.manage')) return err('Keine Berechtigung', 403);
          await assertWritable(companyId, db);
          const requested = period(body);
          await ensureEmployee(db, companyId, body.employeeId);
          const book = body.mode === 'book';
          if (!book && body.mode !== 'done') return err('Ungültiger Modus');
          if (!Array.isArray(body.items) || !body.items.length) return err('Bitte mindestens einen Zeitraum auswählen.');
          // Zeile sperren: zwei gleichzeitige Buchungen dürfen nicht beide durchgehen.
          const [user] = await db`SELECT * FROM users WHERE company_id = ${companyId} AND id::text = ${body.employeeId} FOR UPDATE`;
          const open = (await checkHours(db, companyId, body.employeeId)).employees[0]?.items ?? [];
          const wanted = new Map<string, number>(body.items.map((i: any) => [String(i?.periodStart), Number(i?.minutes)]));
          const chosen = open.filter(i => wanted.get(i.periodStart) === i.open);
          // Nur buchen, was die Person auf dem Bildschirm gesehen hat.
          if (chosen.length !== wanted.size) return err('Die Stunden haben sich inzwischen geändert. Bitte neu prüfen.', 409);
          const minutes = chosen.reduce((sum, i) => sum + i.open, 0);

          let adjustmentId: string | null = null;
          let target = requested;
          let balanceAfter: number | null = null;
          if (book && minutes !== 0) {
            if (user.pay_type === 'MONTHLY' || (user.contract_type !== 'MINIJOB' && !user.zeitkonto_enabled)) {
              return err('Für diese Person wird kein Arbeitszeitkonto geführt.', 409);
            }
            if (Math.abs(minutes) > 744 * 60) return err('Die Summe ist zu groß für eine Buchung. Bitte Zeiträume einzeln buchen.');
            // Abgeschlossene Monate bleiben unverändert: frühestens im Monat danach buchen.
            const [lastFinal] = await db`
              SELECT year, month FROM payslips WHERE company_id = ${companyId} AND employee_id::text = ${body.employeeId}
                 AND status = 'FINAL' ORDER BY year DESC, month DESC LIMIT 1
            `;
            if (lastFinal) {
              const next = Number(lastFinal.year) * 12 + Number(lastFinal.month); // Index des Folgemonats
              if (requested.year * 12 + requested.month - 1 < next) target = { year: Math.floor(next / 12), month: (next % 12) + 1 };
            }
            const before = await zeitkontoBefore(db, companyId, user, target.year, target.month);
            if (before + minutes < 0) return err('Das Konto stünde danach im Minus – Minusstunden sind nicht vorgesehen.');
            const [row] = await db`
              INSERT INTO zeitkonto_adjustments (company_id, employee_id, year, month, minutes, reason, created_by)
              VALUES (${companyId}, ${body.employeeId}, ${target.year}, ${target.month}, ${minutes}, ${bookingReason(chosen)}, ${session.userId})
              RETURNING id
            `;
            adjustmentId = row.id as string;
            balanceAfter = before + minutes;
          }
          for (const i of chosen) {
            await db`
              INSERT INTO hours_check_items (company_id, employee_id, period_start, minutes, adjustment_id, created_by)
              VALUES (${companyId}, ${body.employeeId}, ${i.periodStart}, ${i.open}, ${adjustmentId}, ${session.userId})
            `;
          }
          // Offenen Entwurf des Monats neu rechnen, damit der Kontostand stimmt.
          if (adjustmentId) {
            const [draft] = await db`
              SELECT 1 FROM payslips WHERE company_id = ${companyId} AND employee_id::text = ${body.employeeId}
                 AND year = ${target.year} AND month = ${target.month} AND status = 'DRAFT'
            `;
            if (draft) await calculateDrafts(db, companyId, session.userId, target.year, target.month, [body.employeeId]);
          }
          await audit(book ? 'payroll.hours_check_book' : 'payroll.hours_check_done', adjustmentId ?? String(body.employeeId), {
            employeeId: body.employeeId, ...target, minutes, items: chosen.map(i => ({ periodStart: i.periodStart, minutes: i.open })),
          });
          return NextResponse.json({ data: { minutes, ...target, balanceAfter } });
        }

        case 'legacy': {
          if (!canView) return err('Keine Berechtigung', 403);
          const rows = await db`
            SELECT ps.*, u.name AS employee_name FROM payroll_settlements ps
              JOIN users u ON u.id = ps.employee_id
             WHERE ps.company_id = ${companyId}
               ${typeof body.employeeId === 'string' ? db`AND ps.employee_id::text = ${body.employeeId}` : db``}
             ORDER BY ps.period_start DESC, u.name
             LIMIT 500
          `;
          const { archive } = await checkHours(db, companyId, typeof body.employeeId === 'string' ? body.employeeId : undefined);
          return NextResponse.json({ data: rows.map(r => ({ ...r, correct_rollover_minutes: archive[r.id] ?? null })) });
        }

        default:
          return err(`Unbekannte Aktion: ${action}`);
      }
    });
  } catch (e: any) {
    if (e instanceof PayrollError) return err(e.message, e.status);
    if (e instanceof PayrollYearUnsupportedError) return err(e.message, 409);
    if (e instanceof BillingError) return err(e.message, e.status);
    console.error('[api/payroll]', e?.message);
    return NextResponse.json({ error: 'Serverfehler' }, { status: 500 });
  }
}
