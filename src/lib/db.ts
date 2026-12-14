import 'server-only';
import { PrismaPg } from '@prisma/adapter-pg';
import { attachDatabasePool } from '@vercel/functions';
import { Pool } from 'pg';
import { PrismaClient } from '@/generated/prisma/client';
import { databaseTarget } from './db-connection';

/**
 * One Prisma client for the whole process, created on first use.
 *
 * LAZY ON PURPOSE. Next imports every route module while collecting page data
 * at build time, so constructing the client at module scope made `next build`
 * fail on any environment without a DATABASE_URL — which is every Vercel
 * preview deployment that has no database attached. Importing this module is
 * now always safe; only touching the database needs a connection, and that
 * fails at request time with a clear message instead of taking the build down.
 *
 * Next's dev server re-evaluates modules on every edit, so the instance is
 * cached on globalThis in development. Without it each hot reload would open
 * another pool and Postgres would eventually refuse new connections. The cache
 * is dev-only: in production the module is evaluated once, and a global would
 * only hide a leak.
 *
 * Prisma 7 takes the connection through a driver adapter rather than a `url` in
 * schema.prisma, which is why the pool is configured here.
 */

const globalForDb = globalThis as unknown as { db?: PrismaClient; dbPool?: Pool };

function createClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error(
      'DATABASE_URL is not set, so the database cannot be reached. ' +
        'Copy .env.example to .env locally, or set it in the Vercel project settings.',
    );
  }

  const pool = new Pool({
    // The URL with its SSL settings turned into an explicit TLS config:
    // see db-connection.ts for why sslmode cannot be left to the driver.
    ...databaseTarget(connectionString),
    /**
     * Each warm Vercel instance holds its own pool, against Railway's finite
     * connection limit. Fluid compute keeps the instance count low, and a
     * console page sends more than five queries at once, which a pool of five
     * made wait in line: ten took about a fifth off each page. An empty value
     * means 10 too, since Number('') is 0.
     */
    max: Number(process.env.DATABASE_POOL_MAX) || 10,
    /**
     * A connection is kept for a minute after its last query. Opening one is a
     * TCP and TLS handshake with the database, which added about half a second
     * to a click whenever staff paused for more than the old ten seconds.
     * attachDatabasePool keeps the instance alive until idle connections are
     * closed, so none is left open when Vercel suspends it.
     */
    idleTimeoutMillis: 60_000,
    connectionTimeoutMillis: 10_000,
    // A script ends when its work is done rather than a minute later.
    allowExitOnIdle: true,
  });
  attachDatabasePool(pool);
  globalForDb.dbPool = pool;

  return new PrismaClient({
    // The adapter bundles a newer copy of pg's type declarations than the
    // app's; the pg it runs on is the same one this pool comes from.
    adapter: new PrismaPg(pool as unknown as ConstructorParameters<typeof PrismaPg>[0]),
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });
}


function client(): PrismaClient {
  if (!globalForDb.db) {
    const instance = createClient();
    if (process.env.NODE_ENV !== 'production') {
      globalForDb.db = instance;
      return instance;
    }
    globalForDb.db = instance;
  }
  return globalForDb.db;
}

/**
 * Proxied so `db.project.findMany()` constructs the client on the first
 * property access rather than when this module is imported.
 */
export const db = new Proxy({} as PrismaClient, {
  get(_target, property, receiver) {
    const value = Reflect.get(client(), property, receiver);
    return typeof value === 'function' ? value.bind(client()) : value;
  },
  has(_target, property) {
    return Reflect.has(client(), property);
  },
});

/**
 * Closes the client and its pool, for a script that drops the database it
 * used before it ends (check-apps.mts does). The app never calls this.
 */
export async function closeDb(): Promise<void> {
  const { db: open, dbPool: pool } = globalForDb;
  globalForDb.db = undefined;
  globalForDb.dbPool = undefined;
  await open?.$disconnect();
  await pool?.end();
}
