import test from 'node:test';
import assert from 'node:assert/strict';
import nodeCrypto from 'node:crypto';
import { getDb, type DbClient } from '../db/client.js';
import { DEMO_ACCOUNTS, seedIfEmpty } from '../db/seed.js';
import { createSession, resolveAuthContext, resolveAuthSecret } from '../services/auth.js';
import { createStockroomWorker, sanitizeErrorMessage } from '../../workers/mcp-worker.js';

const TEST_AUTH_SECRET = 'phase1_worker_test_secret_32_bytes_minimum';
const TEST_WEBHOOK_SECRET = 'whsec_phase1_worker_test_secret';

let db: DbClient;
let worker: ReturnType<typeof createStockroomWorker>;
let crescentToken: string;
let atlasToken: string;

test.before(async () => {
  db = await getDb({ memory: true });
  await seedIfEmpty(db);

  const nonClosingDb: DbClient = {
    driver: db.driver,
    query: db.query.bind(db),
    withTransaction: db.withTransaction.bind(db),
    withTenantTx: db.withTenantTx.bind(db),
    close: async () => {},
  };

  worker = createStockroomWorker({ createDb: () => nonClosingDb });

  const crescentUser = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [
    DEMO_ACCOUNTS.crescent.email,
  ]);
  crescentToken = await createSession(
    db,
    crescentUser.rows[0].id,
    DEMO_ACCOUNTS.crescent.companyId,
    TEST_AUTH_SECRET,
  );

  const atlasUser = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [
    DEMO_ACCOUNTS.atlas.email,
  ]);
  atlasToken = await createSession(
    db,
    atlasUser.rows[0].id,
    DEMO_ACCOUNTS.atlas.companyId,
    TEST_AUTH_SECRET,
  );
});

test.after(async () => {
  if (db) {
    await db.close();
  }
});

test('Worker health checks run SELECT 1 and fail safely when DB is missing or unreachable', async () => {
  const defaultWorker = createStockroomWorker();

  // Unconfigured DB binding -> 503 with zero secret leakage
  const unconfigured = await defaultWorker.fetch(
    new Request('https://stockroom-mcp.messageuniversity9.workers.dev/api/health'),
    {},
  );
  assert.equal(unconfigured.status, 503);
  const unconfJson = (await unconfigured.json()) as { ok: boolean; database: string; error: string };
  assert.equal(unconfJson.ok, false);
  assert.equal(unconfJson.database, 'unconfigured');

  // Configured DB -> 200 on both /health and /api/health
  const env = {
    DATABASE_URL: 'postgres://ignored-in-test',
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
    STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  };
  for (const path of ['/health', '/api/health']) {
    const res = await worker.fetch(new Request(`https://stockroom-mcp.messageuniversity9.workers.dev${path}`), env);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      ok: boolean;
      mcpEndpoint: string;
      stripeWebhookEndpoint: string;
      betterAuthConfigured: boolean;
      stripeWebhookConfigured: boolean;
    };
    assert.equal(body.ok, true);
    assert.equal(body.mcpEndpoint, '/mcp');
    assert.equal(body.stripeWebhookEndpoint, '/api/webhooks/stripe');
    assert.equal(body.betterAuthConfigured, true);
    assert.equal(body.stripeWebhookConfigured, true);
  }
});

test('Worker CORS preflight OPTIONS /mcp and GET /mcp handling work cleanly', async () => {
  const env = {
    DATABASE_URL: 'postgres://ignored-in-test',
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
  };

  const preflight = await worker.fetch(
    new Request('https://stockroom-mcp.messageuniversity9.workers.dev/mcp', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://claude.ai',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, Authorization',
      },
    }),
    env,
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://claude.ai');
  assert.ok(preflight.headers.get('access-control-allow-methods')?.includes('POST'));
  assert.ok(preflight.headers.get('access-control-allow-headers')?.includes('Authorization'));

  // Non-POST /mcp returns 405 cleanly
  const getMcp = await worker.fetch(
    new Request('https://stockroom-mcp.messageuniversity9.workers.dev/mcp', {
      method: 'GET',
      headers: { Origin: 'https://chatgpt.com' },
    }),
    env,
  );
  assert.equal(getMcp.status, 405);
  assert.equal(getMcp.headers.get('access-control-allow-origin'), 'https://chatgpt.com');
});

test('Worker /mcp enforces auth, secret configuration, CORS, tools/call, and tenant isolation', async () => {
  const env = {
    DATABASE_URL: 'postgres://ignored-in-test',
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
  };

  // Unauthenticated POST /mcp -> 401 + WWW-Authenticate
  const unauth = await worker.fetch(
    new Request('https://stockroom-mcp.messageuniversity9.workers.dev/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://claude.ai' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
    env,
  );
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get('access-control-allow-origin'), 'https://claude.ai');
  assert.ok(unauth.headers.get('www-authenticate')?.includes('oauth-protected-resource'));

  // Authenticated call when BETTER_AUTH_SECRET is missing -> explicit 500 config error
  const noSecret = await worker.fetch(
    new Request('https://stockroom-mcp.messageuniversity9.workers.dev/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${crescentToken}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    }),
    { DATABASE_URL: 'postgres://ignored-in-test' },
  );
  assert.equal(noSecret.status, 500);

  // Authenticated tools/call check_low_stock for Crescent
  const lowStockRes = await worker.fetch(
    new Request('https://stockroom-mcp.messageuniversity9.workers.dev/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        origin: 'https://claude.ai',
        authorization: `Bearer ${crescentToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'check_low_stock', arguments: {} },
      }),
    }),
    env,
  );
  assert.equal(lowStockRes.status, 200);
  assert.equal(lowStockRes.headers.get('access-control-allow-origin'), 'https://claude.ai');
  const lowJson = (await lowStockRes.json()) as {
    result: { structuredContent: { items: Array<{ sku: string }> } };
  };
  assert.ok(lowJson.result.structuredContent.items.some((i) => i.sku === 'CR-POS-801'));

  // Cross-tenant isolation: Atlas cannot read Crescent SKU
  const crossRes = await worker.fetch(
    new Request('https://stockroom-mcp.messageuniversity9.workers.dev/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${atlasToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'get_product', arguments: { identifier: 'CR-POS-801' } },
      }),
    }),
    env,
  );
  assert.equal(crossRes.status, 200);
  const crossJson = (await crossRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  assert.equal(crossJson.result.isError, true);
  assert.ok(crossJson.result.content[0].text.includes('not found'));
});

test('sanitizeErrorMessage redacts database URLs, Stripe secrets, and Bearer tokens', () => {
  const sanitized = sanitizeErrorMessage(
    new Error(
      'Failed connecting postgresql://user:supersecret@ep-demo.neon.tech/db with sk_test_51abc and whsec_xyz987 and Bearer stk_abcdef',
    ),
  );
  assert.ok(!sanitized.includes('supersecret'));
  assert.ok(!sanitized.includes('sk_test_51abc'));
  assert.ok(!sanitized.includes('whsec_xyz987'));
  assert.ok(!sanitized.includes('stk_abcdef'));
  assert.ok(sanitized.includes('[REDACTED_DB_URI]'));
});

test('Auth requires BETTER_AUTH_SECRET without auto-generation and preserves HMAC-SHA256 token hashing', async () => {
  const prev = process.env.BETTER_AUTH_SECRET;
  delete process.env.BETTER_AUTH_SECRET;
  try {
    assert.throws(() => resolveAuthSecret(), /BETTER_AUTH_SECRET environment variable is required/);
    await assert.rejects(
      () => resolveAuthContext(db, `Bearer ${crescentToken}`),
      /BETTER_AUTH_SECRET environment variable is required/,
    );
  } finally {
    if (prev !== undefined) {
      process.env.BETTER_AUTH_SECRET = prev;
    }
  }

  // Verify Web Crypto stored token_hash matches standard Node HMAC-SHA256 digest byte-for-byte
  const expectedHash = nodeCrypto.createHmac('sha256', TEST_AUTH_SECRET).update(crescentToken).digest('hex');
  const stored = await db.query<{ token_hash: string }>('SELECT token_hash FROM sessions WHERE token_hash = $1', [
    expectedHash,
  ]);
  assert.equal(stored.rows.length, 1);
  assert.equal(stored.rows[0].token_hash, expectedHash);
});

test('Worker and auth modules trigger zero disallowed global-scope operations on import', async () => {
  const violations: string[] = [];
  const origRandomBytes = nodeCrypto.randomBytes;
  const origRandomFillSync = nodeCrypto.randomFillSync;
  const origRandomUUID = nodeCrypto.randomUUID;
  const origGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  const origSetTimeout = globalThis.setTimeout;
  const origSetInterval = globalThis.setInterval;

  nodeCrypto.randomBytes = ((...args: Parameters<typeof origRandomBytes>) => {
    violations.push('node:crypto.randomBytes');
    return origRandomBytes(...args);
  }) as typeof nodeCrypto.randomBytes;
  nodeCrypto.randomFillSync = ((...args: Parameters<typeof origRandomFillSync>) => {
    violations.push('node:crypto.randomFillSync');
    return origRandomFillSync(...args);
  }) as typeof nodeCrypto.randomFillSync;
  nodeCrypto.randomUUID = ((...args: Parameters<typeof origRandomUUID>) => {
    violations.push('node:crypto.randomUUID');
    return origRandomUUID(...args);
  }) as typeof nodeCrypto.randomUUID;
  globalThis.crypto.getRandomValues = ((array: Parameters<typeof origGetRandomValues>[0]) => {
    violations.push('crypto.getRandomValues');
    return origGetRandomValues(array);
  }) as typeof globalThis.crypto.getRandomValues;
  globalThis.setTimeout = ((...args: Parameters<typeof origSetTimeout>) => {
    violations.push('setTimeout');
    return origSetTimeout(...args);
  }) as typeof globalThis.setTimeout;
  globalThis.setInterval = ((...args: Parameters<typeof origSetInterval>) => {
    violations.push('setInterval');
    return origSetInterval(...args);
  }) as typeof globalThis.setInterval;

  try {
    const cacheBust = `?audit=${Date.now()}`;
    await import(`../services/auth.js${cacheBust}`);
    await import(`../../workers/mcp-worker.js${cacheBust}`);
    assert.deepEqual(violations, []);
  } finally {
    nodeCrypto.randomBytes = origRandomBytes;
    nodeCrypto.randomFillSync = origRandomFillSync;
    nodeCrypto.randomUUID = origRandomUUID;
    globalThis.crypto.getRandomValues = origGetRandomValues;
    globalThis.setTimeout = origSetTimeout;
    globalThis.setInterval = origSetInterval;
  }
});
