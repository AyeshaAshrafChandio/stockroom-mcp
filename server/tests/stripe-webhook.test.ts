import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Stripe from 'stripe';
import { getDb, type DbClient } from '../db/client.js';
import { DEMO_ACCOUNTS, seedIfEmpty } from '../db/seed.js';
import { createSession } from '../services/auth.js';
import { createApp } from '../../server.js';
import { createStockroomWorker } from '../../workers/mcp-worker.js';

const TEST_WEBHOOK_SECRET = 'whsec_test_stockroom_local_verification_secret';
const TEST_AUTH_SECRET = 'test_better_auth_secret_for_worker_tests';

let db: DbClient;
let server: http.Server;
let baseUrl: string;
let worker: ReturnType<typeof createStockroomWorker>;

function signPayload(payload: string, secret = TEST_WEBHOOK_SECRET, timestamp?: number): string {
  return Stripe.webhooks.generateTestHeaderString({
    payload,
    secret,
    timestamp,
  });
}

test.before(async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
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

  const app = createApp(db);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (db) {
    await db.close();
  }
});

test('Worker /api/webhooks/stripe rejects missing secret, non-POST, forged signatures, and stale timestamps', async () => {
  const payload = JSON.stringify({
    id: 'evt_invalid_1',
    type: 'payment_intent.succeeded',
    data: { object: { id: 'pi_test_0' } },
  });

  // 1. Non-POST -> 405
  const getRes = await worker.fetch(new Request('https://worker.example.com/api/webhooks/stripe', { method: 'GET' }), {
    DATABASE_URL: 'postgres://ignored-in-test',
    STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  });
  assert.equal(getRes.status, 405);

  // 2. Missing server secret -> 500
  const noSecretRes = await worker.fetch(
    new Request('https://worker.example.com/api/webhooks/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': signPayload(payload) },
      body: payload,
    }),
    { DATABASE_URL: 'postgres://ignored-in-test' },
  );
  assert.equal(noSecretRes.status, 500);

  // 3. Forged signature -> 400
  const badSigRes = await worker.fetch(
    new Request('https://worker.example.com/api/webhooks/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': 't=1700000000,v1=deadbeef' },
      body: payload,
    }),
    { DATABASE_URL: 'postgres://ignored-in-test', STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET },
  );
  assert.equal(badSigRes.status, 400);

  // 4. Stale timestamp (> 5 min old) -> 400
  const staleTs = Math.floor(Date.now() / 1000) - 600;
  const staleRes = await worker.fetch(
    new Request('https://worker.example.com/api/webhooks/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': signPayload(payload, TEST_WEBHOOK_SECRET, staleTs) },
      body: payload,
    }),
    { DATABASE_URL: 'postgres://ignored-in-test', STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET },
  );
  assert.equal(staleRes.status, 400);
});

test('Worker /api/webhooks/stripe handles checkout, payment succeeded/failed, refund, and deduplicates events', async () => {
  const orgId = DEMO_ACCOUNTS.crescent.companyId;
  const env = {
    DATABASE_URL: 'postgres://ignored-in-test',
    STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
    APP_URL: 'https://stockroom-mcp-worker.example.workers.dev',
  };

  // 1. checkout.session.completed -> upgrades to growth & stores customer/subscription/payment_intent
  const checkoutPayload = JSON.stringify({
    id: 'evt_checkout_completed_001',
    type: 'checkout.session.completed',
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: 'cs_test_001',
        customer: 'cus_crescent_001',
        subscription: 'sub_crescent_001',
        payment_intent: 'pi_crescent_001',
        amount_total: 4900,
        currency: 'usd',
        payment_status: 'paid',
        metadata: { orgId, targetPlan: 'growth' },
      },
    },
  });

  const checkoutRes = await worker.fetch(
    new Request('https://stockroom-mcp-worker.example.workers.dev/api/webhooks/stripe', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signPayload(checkoutPayload) },
      body: checkoutPayload,
    }),
    env,
  );
  assert.equal(checkoutRes.status, 200);
  const checkoutBody = (await checkoutRes.json()) as { status: string; duplicate: boolean; orgId: string };
  assert.equal(checkoutBody.status, 'processed');
  assert.equal(checkoutBody.duplicate, false);
  assert.equal(checkoutBody.orgId, orgId);

  let comp = (
    await db.query<{
      plan: string;
      monthly_mcp_limit: number;
      sku_limit: number;
      billing_status: string;
      stripe_customer_id: string;
      stripe_subscription_id: string;
      last_payment_intent_id: string;
    }>(
      `SELECT plan, monthly_mcp_limit, sku_limit, billing_status, stripe_customer_id, stripe_subscription_id, last_payment_intent_id
       FROM companies WHERE id = $1`,
      [orgId],
    )
  ).rows[0];
  assert.equal(comp.plan, 'growth');
  assert.equal(comp.monthly_mcp_limit, 25000);
  assert.equal(comp.sku_limit, 5000);
  assert.equal(comp.billing_status, 'active');
  assert.equal(comp.stripe_customer_id, 'cus_crescent_001');
  assert.equal(comp.stripe_subscription_id, 'sub_crescent_001');
  assert.equal(comp.last_payment_intent_id, 'pi_crescent_001');

  // 2. Duplicate delivery of evt_checkout_completed_001 -> acknowledged as duplicate, no duplicate audit row
  const dupRes = await worker.fetch(
    new Request('https://stockroom-mcp-worker.example.workers.dev/api/webhooks/stripe', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signPayload(checkoutPayload) },
      body: checkoutPayload,
    }),
    env,
  );
  assert.equal(dupRes.status, 200);
  const dupBody = (await dupRes.json()) as { duplicate: boolean; status: string };
  assert.equal(dupBody.duplicate, true);
  assert.equal(dupBody.status, 'duplicate');

  const auditCountAfterDup = await db.withTenantTx(orgId, async (tx) => {
    const r = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM audit_logs WHERE action = 'billing.checkout_completed'`,
    );
    return Number(r.rows[0].cnt);
  });
  assert.equal(auditCountAfterDup, 1);

  // 3. payment_intent.payment_failed (matched via customer ID) -> billing_status = 'past_due'
  const failedPayload = JSON.stringify({
    id: 'evt_pi_failed_001',
    type: 'payment_intent.payment_failed',
    data: {
      object: {
        id: 'pi_crescent_002',
        customer: 'cus_crescent_001',
        amount: 4900,
        currency: 'usd',
        last_payment_error: { code: 'card_declined', message: 'Your card was declined.' },
      },
    },
  });
  const failedRes = await worker.fetch(
    new Request('https://stockroom-mcp-worker.example.workers.dev/api/webhooks/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': signPayload(failedPayload) },
      body: failedPayload,
    }),
    env,
  );
  assert.equal(failedRes.status, 200);

  comp = (await db.query('SELECT billing_status, last_payment_intent_id FROM companies WHERE id = $1', [orgId]))
    .rows[0] as typeof comp;
  assert.equal(comp.billing_status, 'past_due');
  assert.equal(comp.last_payment_intent_id, 'pi_crescent_002');

  // 4. payment_intent.succeeded -> restores billing_status = 'active'
  const succeededPayload = JSON.stringify({
    id: 'evt_pi_succeeded_001',
    type: 'payment_intent.succeeded',
    data: {
      object: {
        id: 'pi_crescent_003',
        customer: 'cus_crescent_001',
        amount_received: 4900,
        currency: 'usd',
      },
    },
  });
  const succeededRes = await worker.fetch(
    new Request('https://stockroom-mcp-worker.example.workers.dev/api/webhooks/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': signPayload(succeededPayload) },
      body: succeededPayload,
    }),
    env,
  );
  assert.equal(succeededRes.status, 200);

  comp = (await db.query('SELECT billing_status, last_payment_intent_id FROM companies WHERE id = $1', [orgId]))
    .rows[0] as typeof comp;
  assert.equal(comp.billing_status, 'active');
  assert.equal(comp.last_payment_intent_id, 'pi_crescent_003');

  // 5. charge.refunded (full refund matched via payment_intent) -> billing_status = 'refunded' & plan reverted to starter
  const refundPayload = JSON.stringify({
    id: 'evt_charge_refunded_001',
    type: 'charge.refunded',
    data: {
      object: {
        id: 'ch_crescent_001',
        payment_intent: 'pi_crescent_003',
        amount: 4900,
        amount_refunded: 4900,
        refunded: true,
        currency: 'usd',
      },
    },
  });
  const refundRes = await worker.fetch(
    new Request('https://stockroom-mcp-worker.example.workers.dev/api/webhooks/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': signPayload(refundPayload) },
      body: refundPayload,
    }),
    env,
  );
  assert.equal(refundRes.status, 200);

  comp = (
    await db.query('SELECT plan, monthly_mcp_limit, sku_limit, billing_status FROM companies WHERE id = $1', [orgId])
  ).rows[0] as typeof comp;
  assert.equal(comp.plan, 'starter');
  assert.equal(comp.monthly_mcp_limit, 500);
  assert.equal(comp.sku_limit, 100);
  assert.equal(comp.billing_status, 'refunded');
});

test('Worker preserves /mcp endpoint and OAuth discovery alongside /api/webhooks/stripe', async () => {
  const userRes = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [
    DEMO_ACCOUNTS.crescent.email,
  ]);
  const token = await createSession(db, userRes.rows[0].id, DEMO_ACCOUNTS.crescent.companyId, TEST_AUTH_SECRET);
  const env = {
    DATABASE_URL: 'postgres://ignored-in-test',
    STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
    APP_URL: 'https://stockroom-mcp-worker.example.workers.dev',
  };

  const healthRes = await worker.fetch(new Request('https://stockroom-mcp-worker.example.workers.dev/health'), env);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as { mcpEndpoint: string; stripeWebhookEndpoint: string };
  assert.equal(health.mcpEndpoint, '/mcp');
  assert.equal(health.stripeWebhookEndpoint, '/api/webhooks/stripe');

  const unauthMcp = await worker.fetch(
    new Request('https://stockroom-mcp-worker.example.workers.dev/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
    env,
  );
  assert.equal(unauthMcp.status, 401);

  const authMcp = await worker.fetch(
    new Request('https://stockroom-mcp-worker.example.workers.dev/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    }),
    env,
  );
  assert.equal(authMcp.status, 200);
  const mcpJson = (await authMcp.json()) as { result: { tools: Array<{ name: string }> } };
  assert.equal(mcpJson.result.tools.length, 10);
});

test('Express /api/webhooks/stripe verifies raw body signatures end-to-end', async () => {
  const payload = JSON.stringify({
    id: 'evt_express_pi_001',
    type: 'payment_intent.succeeded',
    data: {
      object: {
        id: 'pi_atlas_001',
        amount_received: 19900,
        currency: 'usd',
        metadata: { orgId: DEMO_ACCOUNTS.atlas.companyId, targetPlan: 'enterprise' },
      },
    },
  });

  const badRes = await fetch(`${baseUrl}/api/webhooks/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': 't=123,v1=0000' },
    body: payload,
  });
  assert.equal(badRes.status, 400);

  const goodRes = await fetch(`${baseUrl}/api/webhooks/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': signPayload(payload) },
    body: payload,
  });
  assert.equal(goodRes.status, 200);
  const body = (await goodRes.json()) as { status: string; orgId: string };
  assert.equal(body.status, 'processed');
  assert.equal(body.orgId, DEMO_ACCOUNTS.atlas.companyId);

  const atlas = (
    await db.query<{ plan: string; billing_status: string }>('SELECT plan, billing_status FROM companies WHERE id = $1', [
      DEMO_ACCOUNTS.atlas.companyId,
    ])
  ).rows[0];
  assert.equal(atlas.plan, 'enterprise');
  assert.equal(atlas.billing_status, 'active');
});
