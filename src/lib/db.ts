/**
 * Server-side PostgreSQL connection pool.
 * Uses the `postgres` (Postgres.js) driver — runs ONLY in Node.js (API routes / Server Components).
 * Never import this file from client components.
 */
import postgres from 'postgres';

declare global {
  // Prevent multiple connections in dev (hot-reload)
  // eslint-disable-next-line no-var
  var __pgPool: ReturnType<typeof postgres> | undefined;
  // eslint-disable-next-line no-var
  var __pgSystemPool: ReturnType<typeof postgres> | undefined;
}

function createPool(system = false) {
  const host = process.env.DB_HOST;
  if (!host) {
    throw new Error(
      'DB_HOST is not set. Make sure the .env file exists in the project root ' +
      'and the app is started with "node server.js" (npm start).'
    );
  }
  return postgres({
    host,
    port:     Number(process.env.DB_PORT ?? 5432),
    database: (process.env.DB_DATABASE ?? process.env.DB_NAME)!,
    username: (process.env.DB_USERNAME ?? process.env.DB_USER)!,
    password: process.env.DB_PASSWORD!,
    ssl:      false,
    max:      system ? 4 : 10,
    idle_timeout: 30,
    // Startup parameter of every connection in the system pool. The row-level
    // security policies (db/migrations/0018_strict_tenant_isolation.sql) only
    // let unscoped queries through on such connections.
    ...(system ? { connection: { 'app.system': 'on' } } : {}),
    connect_timeout: 10,
    transform: {
      undefined: null,
    },
    // Keep DATE columns (OID 1082) as 'YYYY-MM-DD' strings instead of JS Date objects.
    // Without this, JSON serialization produces '2026-04-14T00:00:00.000Z' which breaks
    // client-side string comparisons in the mobile app.
    types: {
      date: {
        to:        1082,
        from:      [1082],
        serialize: (x: unknown) => x instanceof Date
          ? `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`
          : String(x),
        parse: (x: string) => x,   // 'YYYY-MM-DD' → keep as-is
      },
    },
  });
}

type Pool = ReturnType<typeof postgres>;

// Singleton — survives hot-reloads in dev. Created on first use, not on import,
// so `next build` can load route modules without database credentials.
function pool(): Pool {
  if (!globalThis.__pgPool) {
    globalThis.__pgPool = createPool();
    warnIfPrivileged(globalThis.__pgPool);
  }
  return globalThis.__pgPool;
}

/**
 * Superuser und BYPASSRLS-Rollen umgehen die Zeilensicherheit – dann wäre die
 * Mandantentrennung in der Datenbank wirkungslos. Laut melden, nicht abbrechen.
 */
function warnIfPrivileged(p: Pool) {
  p`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`
    .then(([r]) => {
      if (r?.rolsuper || r?.rolbypassrls) {
        console.error(
          '[db] SICHERHEIT: Die Anwendung verbindet sich als Superuser bzw. mit BYPASSRLS. ' +
          'Die Zeilensicherheit (Mandantentrennung) greift so nicht. Bitte eine eigene Anwendungsrolle ' +
          'ohne diese Rechte verwenden (siehe README, „Tenant isolation“).',
        );
      }
    })
    .catch(() => {});
}

function systemPool(): Pool {
  return globalThis.__pgSystemPool ?? (globalThis.__pgSystemPool = createPool(true));
}

function lazy(get: () => Pool): Pool {
  return new Proxy(function lazySql() {} as unknown as Pool, {
    apply: (_target, _this, args) => (get() as unknown as (...a: unknown[]) => unknown)(...args),
    get: (_target, prop) => {
      const real = get() as unknown as Record<PropertyKey, unknown>;
      const value = real[prop];
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(real) : value;
    },
  }) as Pool;
}

/**
 * The tenant pool. Queries on it only see rows inside withTenant(); a query
 * without a company scope sees no tenant rows and cannot write any.
 */
const sql = lazy(pool);

export default sql;

/**
 * The system pool, for work that legitimately spans companies: finding a user
 * by email at login, token lookups, cron jobs, payment webhooks, the platform
 * console. Row-level security lets these connections see every company, so
 * use it only where no single company is known yet — otherwise withTenant().
 */
export const systemSql = lazy(systemPool);

export type Db = ReturnType<typeof postgres> | postgres.TransactionSql;

/**
 * Runs `fn` in a transaction scoped to one tenant.
 *
 * Sets the transaction-local setting `app.company_id`, which the row-level
 * security policies (db/migrations/0002_row_level_security.sql) use to hide
 * and protect every row of other companies. Use the `tx` passed to `fn` for
 * all queries of the request; queries made on the global `sql` pool outside
 * a scope see no tenant rows at all (migration 0018).
 */
export async function withTenant<T>(
  companyId: string,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  if (!companyId) throw new Error('withTenant requires a company id');
  return sql.begin(async tx => {
    await tx`SELECT set_config('app.company_id', ${companyId}, true)`;
    return fn(tx);
  }) as Promise<T>;
}

type Query = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<postgres.RowList<postgres.Row[]>>;

/**
 * A single query scoped to one company, for call sites that need just one
 * statement: `await tenantSql(companyId)\`SELECT …\``. Several statements that
 * belong together still go through withTenant().
 */
export function tenantSql(companyId: string): Query {
  return (strings, ...values) =>
    withTenant(companyId, tx => (tx as unknown as Query)(strings, ...values));
}
