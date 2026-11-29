/**
 * Tenant isolation and authorization for /api/provision-user (Abrechnung: payroll.test.ts).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as provisionUser } from '@/app/api/provision-user/route';
import { call, seed, sql, tokenFor, type Fixtures } from './helpers';

let fx: Fixtures;

beforeEach(async () => {
  fx = await seed();
});

describe('/api/provision-user', () => {
  const body = { email: 'neu@a.test', password: 'ein-sicheres-passwort', name: 'Neu', role: 'WORKER' };

  it('creates the user in the caller\'s company, ignoring a forged companyId', async () => {
    const res = await call(provisionUser, '/api/provision-user', await tokenFor(fx.a, 'ADMIN'), {
      ...body, companyId: fx.b.id, company_id: fx.b.id,
    });
    expect(res.status).toBe(201);
    const [row] = await sql`SELECT company_id, role FROM users WHERE email = 'neu@a.test'`;
    expect(row).toEqual({ company_id: fx.a.id, role: 'WORKER' });
  });

  it('refuses roles without users.create', async () => {
    for (const role of ['MANAGER', 'ACCOUNTANT', 'LEADER', 'WORKER'] as const) {
      const res = await call(provisionUser, '/api/provision-user', await tokenFor(fx.a, role), body);
      expect(res.status, role).toBe(403);
    }
  });

  it('refuses SUPER_ADMIN as a target role and short passwords', async () => {
    const token = await tokenFor(fx.a, 'ADMIN');
    expect((await call(provisionUser, '/api/provision-user', token, { ...body, role: 'SUPER_ADMIN' })).status).toBe(400);
    expect((await call(provisionUser, '/api/provision-user', token, { ...body, password: 'kurz' })).status).toBe(400);
  });

  it('reports a duplicate email as 409', async () => {
    const res = await call(provisionUser, '/api/provision-user', await tokenFor(fx.a, 'ADMIN'), {
      ...body, email: fx.b.users.WORKER.email,
    });
    expect(res.status).toBe(409);
  });
});
