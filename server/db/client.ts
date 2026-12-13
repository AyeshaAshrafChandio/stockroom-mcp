import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface DbClient extends DbExecutor {
  withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  withTenantTx<T>(orgId: string, fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly driver: 'neon-pg' | 'pglite';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createPgDbClient(connectionString: string): DbClient {
  const pool = new Pool({
    connectionString,
    ssl: connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
      ? undefined
      : { rejectUnauthorized: false },
    max: 10,
  });

  return {
    driver: 'neon-pg',
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      const res = await pool.query(sql, params);
      return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
    },
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const exec: DbExecutor = {
          async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<R>> {
            const res = await client.query(sql, params);
            return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
          },
        };
        const out = await fn(exec);
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    async withTenantTx<T>(orgId: string, fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      if (!UUID_RE.test(orgId)) {
        throw new Error('Invalid tenant UUID');
      }
      return this.withTransaction(async (tx) => {
        await tx.query('SET LOCAL ROLE stockroom_app');
        await tx.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
        return fn(tx);
      });
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

function createPgliteDbClient(dataDir?: string): DbClient {
  if (dataDir && dataDir !== ':memory:') {
    fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  }
  const pg = dataDir === ':memory:' ? new PGlite() : new PGlite(dataDir);

  let writeLock: Promise<unknown> = Promise.resolve();
  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = writeLock.then(fn, fn);
    writeLock = next.then(() => undefined, () => undefined);
    return next;
  }

  return {
    driver: 'pglite',
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      return serialize(async () => {
        const res = await pg.query<T>(sql, params);
        return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
      });
    },
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      return serialize(async () => {
        return pg.transaction(async (rawTx) => {
          const exec: DbExecutor = {
            async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<R>> {
              const res = await rawTx.query<R>(sql, params);
              return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
            },
          };
          return fn(exec);
        });
      });
    },
    async withTenantTx<T>(orgId: string, fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      if (!UUID_RE.test(orgId)) {
        throw new Error('Invalid tenant UUID');
      }
      return this.withTransaction(async (tx) => {
        await tx.query('SET LOCAL ROLE stockroom_app');
        await tx.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
        return fn(tx);
      });
    },
    async close(): Promise<void> {
      await pg.close();
    },
  };
}

export async function runMigrations(db: DbClient): Promise<void> {
  const migrationsDir = path.resolve(process.cwd(), 'migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    if (db.driver === 'pglite') {
      // Split carefully only if needed, or execute via pg-compatible query
      // PGlite supports multi-statement exec via simple protocol when no params are passed
      await runMultiStatementSql(db, sql);
    } else {
      await db.query(sql);
    }
  }
}

async function runMultiStatementSql(db: DbClient, sql: string): Promise<void> {
  // PGlite's query() only runs a single statement when using extended protocol,
  // unless we split statements outside DO $$ ... $$ blocks.
  const statements: string[] = [];
  let current = '';
  let inDollarBlock = false;
  const lines = sql.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('--') && !inDollarBlock) {
      continue;
    }
    current += line + '\n';
    const dollarMatches = line.match(/\$\$/g);
    if (dollarMatches && dollarMatches.length % 2 === 1) {
      inDollarBlock = !inDollarBlock;
    }
    if (!inDollarBlock && trimmed.endsWith(';')) {
      if (current.trim()) {
        statements.push(current.trim());
      }
      current = '';
    }
  }
  if (current.trim()) {
    statements.push(current.trim());
  }
  for (const stmt of statements) {
    await db.query(stmt);
  }
}

let singletonDb: DbClient | null = null;

export async function getDb(options?: { memory?: boolean }): Promise<DbClient> {
  if (options?.memory) {
    const memDb = createPgliteDbClient(':memory:');
    await runMigrations(memDb);
    return memDb;
  }
  if (singletonDb) {
    return singletonDb;
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    singletonDb = createPgDbClient(databaseUrl);
  } else {
    const pgDataDir = path.resolve(process.cwd(), 'data', 'pgdata');
    singletonDb = createPgliteDbClient(pgDataDir);
  }
  await runMigrations(singletonDb);
  return singletonDb;
}
