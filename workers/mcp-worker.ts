import { Pool as NeonPool } from '@neondatabase/serverless';
import { Pool as PgPool } from 'pg';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { DbClient, DbExecutor, QueryResult } from '../server/db/client.js';
import { resolveAuthContext } from '../server/services/auth.js';
import { createStockroomMcpServer } from '../server/mcp/server.js';
import { processVerifiedStripeWebhook, StripeWebhookError } from '../server/services/stripeWebhook.js';

export interface Env {
  DATABASE_URL?: string;
  HYPERDRIVE?: { connectionString: string };
  BETTER_AUTH_SECRET?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  APP_URL?: string;
  ALLOWED_ORIGINS?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Internal server error');
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, '[REDACTED_DB_URI]')
    .replace(/(?:sk|rk|pk)_(?:live|test)_[0-9a-zA-Z]+/g, '[REDACTED_STRIPE_KEY]')
    .replace(/whsec_[0-9a-zA-Z]+/g, '[REDACTED_WEBHOOK_SECRET]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 240);
}

function isAllowedOrigin(origin: string, env: Env): boolean {
  const normalized = origin.replace(/\/$/, '');
  if (env.APP_URL && normalized === env.APP_URL.trim().replace(/\/$/, '')) {
    return true;
  }
  if (env.ALLOWED_ORIGINS) {
    const extras = env.ALLOWED_ORIGINS.split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
    if (extras.includes(normalized)) return true;
  }
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
    }
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'claude.ai' ||
      host.endsWith('.claude.ai') ||
      host === 'chatgpt.com' ||
      host.endsWith('.chatgpt.com') ||
      host === 'chat.openai.com' ||
      host === 'platform.openai.com' ||
      host === 'inspector.modelcontextprotocol.io' ||
      host.endsWith('.workers.dev') ||
      host.endsWith('.run.app')
    );
  } catch {
    return false;
  }
}

function getCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('origin');
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, Accept, Mcp-Session-Id, Mcp-Protocol-Version, X-Stockroom-Token',
    'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (origin && isAllowedOrigin(origin, env)) {
    headers['Access-Control-Allow-Origin'] = origin;
  } else if (!origin && env.APP_URL?.trim()) {
    headers['Access-Control-Allow-Origin'] = env.APP_URL.trim().replace(/\/$/, '');
  }
  return headers;
}

function withCors(response: Response, request: Request, env: Env): Response {
  const cors = getCorsHeaders(request, env);
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(cors)) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function normalizeWorkerResult<T>(res: unknown): QueryResult<T> {
  const item = Array.isArray(res) ? res[res.length - 1] : res;
  const rows = ((item as { rows?: T[] } | undefined)?.rows ?? []) as T[];
  const rowCount = (item as { rowCount?: number | null } | undefined)?.rowCount ?? rows.length;
  return { rows, rowCount };
}

interface PoolLikeClient {
  query(sql: string, params?: unknown[]): Promise<unknown>;
  release(): void;
}

interface PoolLike {
  query(sql: string, params?: unknown[]): Promise<unknown>;
  connect(): Promise<PoolLikeClient>;
  end(): Promise<void>;
}

function createWorkerDbClient(connectionString: string, mode: 'hyperdrive' | 'neon'): DbClient {
  // Hyperdrive exposes a local Cloudflare TCP socket that speaks pg wire protocol;
  // direct Neon DATABASE_URL uses @neondatabase/serverless over WebSockets.
  const pool: PoolLike =
    mode === 'hyperdrive'
      ? new PgPool({ connectionString, max: 5 })
      : new NeonPool({ connectionString });

  let roleStrategyPromise: Promise<'set_role' | 'direct_rls'> | null = null;
  async function getRoleStrategy(tx: DbExecutor): Promise<'set_role' | 'direct_rls'> {
    if (!roleStrategyPromise) {
      roleStrategyPromise = (async () => {
        const res = await tx.query<{ is_privileged: boolean; can_set_role: boolean }>(
          `SELECT (r.rolsuper OR r.rolbypassrls) AS is_privileged,
                  COALESCE((SELECT pg_has_role(current_user, 'stockroom_app', 'MEMBER')), FALSE) AS can_set_role
           FROM pg_roles r WHERE r.rolname = current_user LIMIT 1`,
        );
        const row = res.rows[0];
        if (row?.can_set_role) return 'set_role';
        if (row && !row.is_privileged) return 'direct_rls';
        throw new Error('Database role has BYPASSRLS/SUPERUSER and cannot assume stockroom_app');
      })();
    }
    return roleStrategyPromise;
  }

  return {
    driver: 'neon-pg',
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      const res = await pool.query(sql, params);
      return normalizeWorkerResult<T>(res);
    },
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const exec: DbExecutor = {
          async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<R>> {
            const res = await client.query(sql, params);
            return normalizeWorkerResult<R>(res);
          },
        };
        const out = await fn(exec);
        await client.query('COMMIT');
        return out;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error after connection drop
        }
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
        const strategy = await getRoleStrategy(tx);
        if (strategy === 'set_role') {
          await tx.query('SET LOCAL ROLE stockroom_app');
        }
        await tx.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
        return fn(tx);
      });
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

function openWorkerDb(
  env: Env,
  options?: WorkerFactoryOptions,
): { db: DbClient; dbSource: 'hyperdrive-pg' | 'neon-pg' | 'custom' } | null {
  if (options?.createDb) {
    const connStr = env.HYPERDRIVE?.connectionString || env.DATABASE_URL || '';
    return { db: options.createDb(connStr), dbSource: 'custom' };
  }
  if (env.HYPERDRIVE?.connectionString) {
    return { db: createWorkerDbClient(env.HYPERDRIVE.connectionString, 'hyperdrive'), dbSource: 'hyperdrive-pg' };
  }
  if (env.DATABASE_URL?.trim()) {
    return { db: createWorkerDbClient(env.DATABASE_URL.trim(), 'neon'), dbSource: 'neon-pg' };
  }
  return null;
}

export interface WorkerFactoryOptions {
  createDb?: (connectionString: string) => DbClient;
}

export function createStockroomWorker(options?: WorkerFactoryOptions) {
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);
      const origin = env.APP_URL?.trim().replace(/\/$/, '') || url.origin;

      // CORS preflight handling for MCP, discovery, and health endpoints
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: getCorsHeaders(request, env),
        });
      }

      if (url.pathname === '/.well-known/oauth-protected-resource') {
        return withCors(
          Response.json({
            resource: `${origin}/mcp`,
            authorization_servers: [origin],
            scopes_supported: ['mcp:tools', 'mcp:resources'],
            bearer_methods_supported: ['header'],
          }),
          request,
          env,
        );
      }

      if (url.pathname === '/.well-known/oauth-authorization-server') {
        return withCors(
          Response.json({
            issuer: origin,
            token_endpoint: `${origin}/oauth/token`,
            response_types_supported: ['code'],
            grant_types_supported: ['password', 'authorization_code'],
            scopes_supported: ['mcp:tools', 'mcp:resources'],
          }),
          request,
          env,
        );
      }

      // Live Health Check (GET /health and GET /api/health) with real PostgreSQL SELECT 1 check
      if (url.pathname === '/health' || url.pathname === '/api/health') {
        const opened = openWorkerDb(env, options);
        if (!opened) {
          return withCors(
            Response.json(
              {
                ok: false,
                runtime: 'cloudflare-workers',
                database: 'unconfigured',
                mcpEndpoint: '/mcp',
                stripeWebhookEndpoint: '/api/webhooks/stripe',
                error: 'HYPERDRIVE or DATABASE_URL binding is required',
              },
              { status: 503 },
            ),
            request,
            env,
          );
        }

        try {
          await opened.db.query('SELECT 1 AS ok');
          return withCors(
            Response.json({
              ok: true,
              runtime: 'cloudflare-workers',
              database: opened.dbSource,
              mcpEndpoint: '/mcp',
              stripeWebhookEndpoint: '/api/webhooks/stripe',
              betterAuthConfigured: Boolean(env.BETTER_AUTH_SECRET?.trim()),
              stripeWebhookConfigured: Boolean(env.STRIPE_WEBHOOK_SECRET?.trim()),
            }),
            request,
            env,
          );
        } catch (err) {
          console.error('Worker health DB check failed:', sanitizeErrorMessage(err));
          return withCors(
            Response.json(
              {
                ok: false,
                runtime: 'cloudflare-workers',
                database: 'unreachable',
                mcpEndpoint: '/mcp',
                stripeWebhookEndpoint: '/api/webhooks/stripe',
                error: 'Database connectivity check failed',
              },
              { status: 503 },
            ),
            request,
            env,
          );
        } finally {
          await opened.db.close().catch(() => {});
        }
      }

      // Secure Stripe Webhook Endpoint (POST /api/webhooks/stripe)
      if (url.pathname === '/api/webhooks/stripe') {
        if (request.method !== 'POST') {
          return Response.json(
            { error: 'Method not allowed. Send Stripe POST webhooks to /api/webhooks/stripe.' },
            { status: 405, headers: { Allow: 'POST' } },
          );
        }

        const opened = openWorkerDb(env, options);
        if (!opened) {
          return Response.json({ error: 'HYPERDRIVE or DATABASE_URL binding is required' }, { status: 500 });
        }

        try {
          const rawBody = await request.text();
          const signature = request.headers.get('stripe-signature') ?? undefined;
          const result = await processVerifiedStripeWebhook(
            opened.db,
            rawBody,
            signature,
            env.STRIPE_WEBHOOK_SECRET,
          );
          return Response.json(result, { status: 200 });
        } catch (err) {
          if (err instanceof StripeWebhookError) {
            return Response.json({ error: err.message }, { status: err.statusCode });
          }
          console.error('Stripe webhook processing error:', sanitizeErrorMessage(err));
          return Response.json({ error: 'Webhook processing failed' }, { status: 500 });
        } finally {
          await opened.db.close().catch(() => {});
        }
      }

      if (url.pathname !== '/mcp') {
        return new Response(
          'Stockroom Remote MCP Worker. Connect MCP clients to /mcp or Stripe webhooks to /api/webhooks/stripe.',
          { status: 404 },
        );
      }

      if (request.method !== 'POST') {
        return withCors(
          Response.json(
            {
              jsonrpc: '2.0',
              error: { code: -32000, message: 'Stateless MCP server accepts POST JSON-RPC requests at /mcp.' },
              id: null,
            },
            { status: 405, headers: { Allow: 'POST, OPTIONS' } },
          ),
          request,
          env,
        );
      }

      const rawAuthHeader = request.headers.get('authorization') || request.headers.get('x-stockroom-token') || undefined;
      if (!rawAuthHeader) {
        return withCors(
          new Response(JSON.stringify({ error: 'Bearer authentication required' }), {
            status: 401,
            headers: {
              'Content-Type': 'application/json',
              'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
            },
          }),
          request,
          env,
        );
      }

      const authSecret = env.BETTER_AUTH_SECRET?.trim();
      if (!authSecret) {
        return withCors(
          Response.json(
            {
              jsonrpc: '2.0',
              error: { code: -32603, message: 'BETTER_AUTH_SECRET secret is not configured on Worker' },
              id: null,
            },
            { status: 500 },
          ),
          request,
          env,
        );
      }

      const opened = openWorkerDb(env, options);
      if (!opened) {
        return withCors(
          Response.json(
            {
              jsonrpc: '2.0',
              error: { code: -32603, message: 'HYPERDRIVE or DATABASE_URL binding is required' },
              id: null,
            },
            { status: 500 },
          ),
          request,
          env,
        );
      }

      try {
        const ctx = await resolveAuthContext(opened.db, rawAuthHeader, authSecret);
        if (!ctx) {
          return withCors(
            new Response(JSON.stringify({ error: 'Invalid or expired Bearer token' }), {
              status: 401,
              headers: {
                'Content-Type': 'application/json',
                'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
              },
            }),
            request,
            env,
          );
        }

        const mcpServer = createStockroomMcpServer(opened.db, ctx);
        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        try {
          await mcpServer.connect(transport);
          const mcpResponse = await transport.handleRequest(request);
          return withCors(mcpResponse, request, env);
        } finally {
          await transport.close().catch(() => {});
          await mcpServer.close().catch(() => {});
        }
      } catch (err) {
        console.error('Worker /mcp execution error:', sanitizeErrorMessage(err));
        return withCors(
          Response.json(
            {
              jsonrpc: '2.0',
              error: { code: -32603, message: 'Internal MCP execution error' },
              id: null,
            },
            { status: 500 },
          ),
          request,
          env,
        );
      } finally {
        await opened.db.close().catch(() => {});
      }
    },
  };
}

export default createStockroomWorker();
