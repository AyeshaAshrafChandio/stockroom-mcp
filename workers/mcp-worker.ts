import { neonConfig, Pool } from '@neondatabase/serverless';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { DbClient, DbExecutor, QueryResult } from '../server/db/client.js';
import { resolveAuthContext } from '../server/services/auth.js';
import { createStockroomMcpServer } from '../server/mcp/server.js';

export interface Env {
  DATABASE_URL?: string;
  HYPERDRIVE?: { connectionString: string };
  BETTER_AUTH_SECRET: string;
  STRIPE_SECRET_KEY?: string;
  APP_URL?: string;
}

neonConfig.fetchConnectionCache = true;

function createWorkerDbClient(connectionString: string): DbClient {
  const pool = new Pool({ connectionString });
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = env.APP_URL?.replace(/\/$/, '') || url.origin;

    if (url.pathname === '/.well-known/oauth-protected-resource') {
      return Response.json({
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: ['mcp:tools', 'mcp:resources'],
        bearer_methods_supported: ['header'],
      });
    }

    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return Response.json({
        issuer: origin,
        token_endpoint: `${origin}/oauth/token`,
        response_types_supported: ['code'],
        grant_types_supported: ['password', 'authorization_code'],
        scopes_supported: ['mcp:tools', 'mcp:resources'],
      });
    }

    if (url.pathname === '/health') {
      return Response.json({ ok: true, runtime: 'cloudflare-workers', mcpEndpoint: '/mcp' });
    }

    if (url.pathname !== '/mcp') {
      return new Response('Stockroom Remote MCP Worker. Connect MCP clients to /mcp.', { status: 404 });
    }

    const connStr = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
    if (!connStr) {
      return Response.json({ error: 'HYPERDRIVE or DATABASE_URL binding is required' }, { status: 500 });
    }

    const db = createWorkerDbClient(connStr);
    try {
      const ctx = await resolveAuthContext(db, request.headers.get('authorization') ?? undefined);
      if (!ctx) {
        return new Response(JSON.stringify({ error: 'Bearer authentication required' }), {
          status: 401,
          headers: {
            'Content-Type': 'application/json',
            'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
          },
        });
      }

      const mcpServer = createStockroomMcpServer(db, ctx);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await mcpServer.connect(transport);
      return await transport.handleRequest(request);
    } finally {
      await db.close();
    }
  },
};
