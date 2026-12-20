/**
 * Dauerpläne (assignments.manage).
 *
 * GET    → { plans, holidays }   Regeln mit den nächsten Einsätzen, offene Feiertage
 * POST   { plan }                 anlegen
 * POST   { id, plan }             ändern
 * POST   { id, holiday, newDate } Feiertagstermin: newDate = Datum (verlegen/trotzdem) oder null (fällt aus)
 * DELETE { id }                   beenden
 */
import { NextRequest, NextResponse } from 'next/server';
import type { SessionPayload } from '@/lib/auth-server';
import { withTenant } from '@/lib/db';
import { billingBlock } from '@/lib/billing/entitlement';
import { hasPermission } from '@/lib/permissions';
import { getRequestIp, getRequestSession, getUserAgent } from '@/lib/request-context';
import { writeAuditLog } from '@/lib/audit';
import { PlanError, decideHoliday, deletePlan, listPlans, savePlan } from '@/lib/visit-plans';

const err = (error: string, status: number) => NextResponse.json({ error }, { status });

async function handle(req: NextRequest, write: boolean, run: (session: SessionPayload, body: any) => Promise<unknown>) {
  const session = await getRequestSession(req);
  if (!session) return err('Nicht authentifiziert', 401);
  if (!hasPermission(session, 'assignments.manage')) return err('Keine Berechtigung', 403);
  if (write) {
    const billing = await billingBlock(session.companyId);
    if (billing) return billing;
  }
  try {
    return NextResponse.json(await run(session, write ? await req.json().catch(() => ({})) : null));
  } catch (error) {
    if (error instanceof PlanError) return err(error.message, error.status);
    console.error('[visit-plans]', error);
    return err('Serverfehler', 500);
  }
}

const audit = (req: NextRequest, session: SessionPayload, action: string, id: string, oldValue: unknown, newValue: unknown) => writeAuditLog({
  session, action, entityType: 'visit_plans', entityId: id, oldValue: oldValue as never, newValue: newValue as never,
  ipAddress: getRequestIp(req), userAgent: getUserAgent(req),
});

export async function GET(req: NextRequest) {
  return handle(req, false, session => withTenant(session.companyId, db => listPlans(db, session.companyId)));
}

export async function POST(req: NextRequest) {
  return handle(req, true, async (session, body) => {
    const id = typeof body?.id === 'string' ? body.id : undefined;
    if (id && body.holiday !== undefined) {
      const result = await withTenant(session.companyId, db => decideHoliday(db, session.companyId, session.userId, id, body.holiday, body.newDate ?? null));
      await audit(req, session, 'visit_plan.holiday', id, { date: body.holiday }, { newDate: body.newDate ?? null });
      return result;
    }
    const { plan, before, sync } = await withTenant(session.companyId, db => savePlan(db, session.companyId, session.userId, body?.plan ?? {}, id));
    await audit(req, session, id ? 'visit_plan.updated' : 'visit_plan.created', plan.id, before, plan);
    return { plan, sync };
  });
}

export async function DELETE(req: NextRequest) {
  return handle(req, true, async (session, body) => {
    const { plan, sync } = await withTenant(session.companyId, db => deletePlan(db, session.companyId, session.userId, String(body?.id ?? '')));
    await audit(req, session, 'visit_plan.deleted', plan.id, plan, null);
    return { sync };
  });
}
