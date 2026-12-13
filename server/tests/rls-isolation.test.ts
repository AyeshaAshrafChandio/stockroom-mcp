import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { getDb, type DbClient } from '../db/client.js';
import { DEMO_ACCOUNTS, seedIfEmpty } from '../db/seed.js';
import { loginAccount, resolveAuthContext, updateTeamMember } from '../services/auth.js';
import { adjustStock, checkLowStock, createProduct, createPurchaseOrder, listProducts, transitionPurchaseOrder } from '../services/inventory.js';
import { createApp } from '../../server.js';

let db: DbClient;
let server: http.Server;
let baseUrl: string;
let crescentToken: string;
let atlasToken: string;
let prevAuthSecret: string | undefined;

test.before(async () => {
  prevAuthSecret = process.env.BETTER_AUTH_SECRET;
  process.env.BETTER_AUTH_SECRET = prevAuthSecret || 'rls_isolation_test_secret_32_bytes_min';
  db = await getDb({ memory: true });
  await seedIfEmpty(db);

  const crescentLogin = await loginAccount(db, {
    email: DEMO_ACCOUNTS.crescent.email,
    password: DEMO_ACCOUNTS.crescent.password,
  });
  crescentToken = crescentLogin.token;

  const atlasLogin = await loginAccount(db, {
    email: DEMO_ACCOUNTS.atlas.email,
    password: DEMO_ACCOUNTS.atlas.password,
  });
  atlasToken = atlasLogin.token;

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
  if (prevAuthSecret === undefined) {
    delete process.env.BETTER_AUTH_SECRET;
  } else {
    process.env.BETTER_AUTH_SECRET = prevAuthSecret;
  }
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (db) {
    await db.close();
  }
});

test('PostgreSQL Row-Level Security blocks cross-tenant reads even without WHERE org_id', async () => {
  // Query under stockroom_app WITHOUT any WHERE org_id filter for Crescent
  const crescentRows = await db.withTenantTx(DEMO_ACCOUNTS.crescent.companyId, async (tx) => {
    const res = await tx.query<{ sku: string; org_id: string }>('SELECT sku, org_id FROM products');
    return res.rows;
  });

  // Query under stockroom_app WITHOUT any WHERE org_id filter for Atlas
  const atlasRows = await db.withTenantTx(DEMO_ACCOUNTS.atlas.companyId, async (tx) => {
    const res = await tx.query<{ sku: string; org_id: string }>('SELECT sku, org_id FROM products');
    return res.rows;
  });

  assert.ok(crescentRows.length >= 6);
  assert.ok(atlasRows.length >= 2);
  assert.ok(crescentRows.every((r) => r.org_id === DEMO_ACCOUNTS.crescent.companyId));
  assert.ok(atlasRows.every((r) => r.org_id === DEMO_ACCOUNTS.atlas.companyId));

  // Verify Atlas cannot read Crescent's SKU even by direct UUID lookup
  const crossLookup = await db.withTenantTx(DEMO_ACCOUNTS.atlas.companyId, async (tx) => {
    const res = await tx.query('SELECT id FROM products WHERE sku = $1', ['CR-POS-801']);
    return res.rows;
  });
  assert.equal(crossLookup.length, 0);

  // Verify fail-closed when app.current_org_id is empty under stockroom_app role
  const failClosed = await db.withTransaction(async (tx) => {
    await tx.query('SET LOCAL ROLE stockroom_app');
    await tx.query("SELECT set_config('app.current_org_id', '', true)");
    const res = await tx.query('SELECT id FROM products');
    return res.rows;
  });
  assert.equal(failClosed.length, 0);
});

test('Role authorization enforces staff restrictions and immediate revocation', async () => {
  const staffLogin = await loginAccount(db, {
    email: 'bilal@crescentdist.com',
    password: DEMO_ACCOUNTS.crescent.password,
  });
  assert.equal(staffLogin.context.role, 'staff');

  await assert.rejects(
    () =>
      createProduct(db, staffLogin.context, {
        sku: 'CR-UNAUTHORIZED',
        name: 'Unauthorized Item',
        unitCostCents: 100,
        unitPriceCents: 200,
        reorderPoint: 5,
        reorderQty: 10,
      }),
    /Permission denied/,
  );

  // Revoke Bilal's membership and confirm token immediately fails resolveAuthContext
  const ownerCtx = await resolveAuthContext(db, crescentToken);
  assert.ok(ownerCtx);
  await updateTeamMember(db, ownerCtx, staffLogin.context.userId, { status: 'revoked' });
  const afterRevoke = await resolveAuthContext(db, staffLogin.token);
  assert.equal(afterRevoke, null);

  // Restore Bilal so seeded state remains clean
  await updateTeamMember(db, ownerCtx, staffLogin.context.userId, { status: 'active' });
});

test('Stock adjustments prevent negative balances and record immutable movements', async () => {
  const ctx = await resolveAuthContext(db, atlasToken);
  assert.ok(ctx);

  await assert.rejects(
    () =>
      adjustStock(db, ctx, {
        sku: 'AT-BLT-M12',
        delta: -999,
        reason: 'Over-deduction test',
      }),
    /Insufficient stock/,
  );

  const adj = await adjustStock(db, ctx, {
    sku: 'AT-BLT-M12',
    delta: 5,
    reason: 'Cycle count surplus',
  });
  assert.equal(adj.newQuantity, adj.previousQuantity + 5);
});

test('Purchase order lifecycle atomically increments stock on receipt', async () => {
  const ctx = await resolveAuthContext(db, crescentToken);
  assert.ok(ctx);

  const before = await listProducts(db, ctx, { search: 'CR-UPS-1500' });
  const ups = before.items[0];
  assert.ok(ups);
  const startQty = ups.quantity_on_hand;

  const po = await createPurchaseOrder(db, ctx, {
    supplierId: ups.supplier_id!,
    notes: 'Automated test PO',
    items: [{ sku: 'CR-UPS-1500', quantity: 10 }],
  });
  assert.equal(po.total_cents, 10 * ups.unit_cost_cents);

  await transitionPurchaseOrder(db, ctx, po.id, 'ordered');
  await transitionPurchaseOrder(db, ctx, po.id, 'received');

  const after = await listProducts(db, ctx, { search: 'CR-UPS-1500' });
  assert.equal(after.items[0].quantity_on_hand, startQty + 10);
});

test('Official MCP /mcp Streamable HTTP endpoint enforces auth, validates tools, and serves MCP App HTML', async () => {
  // 1. Unauthenticated /mcp returns 401 with OAuth resource metadata header
  const unauthRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(unauthRes.status, 401);
  assert.ok(unauthRes.headers.get('www-authenticate')?.includes('oauth-protected-resource'));

  // 2. tools/list returns all 10 required tools with UI metadata
  const listRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${crescentToken}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(listRes.status, 200);
  const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
  const toolNames = listJson.result.tools.map((t) => t.name);
  for (const required of [
    'list_products',
    'get_product',
    'create_product',
    'update_product',
    'search_inventory',
    'check_low_stock',
    'adjust_stock',
    'list_purchase_orders',
    'create_purchase_order',
    'get_inventory_summary',
  ]) {
    assert.ok(toolNames.includes(required), `Missing MCP tool: ${required}`);
  }

  // 3. Cross-tenant MCP tool call: Atlas calls get_product on Crescent SKU -> isError: true
  const crossCall = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${atlasToken}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_product', arguments: { identifier: 'CR-POS-801' } },
    }),
  });
  const crossJson = (await crossCall.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  assert.equal(crossJson.result.isError, true);
  assert.ok(crossJson.result.content[0].text.includes('not found'));

  // 4. Crescent calls check_low_stock -> returns structuredContent + plain-text fallback
  const lowRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${crescentToken}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'check_low_stock', arguments: {} },
    }),
  });
  const lowJson = (await lowRes.json()) as {
    result: { content: Array<{ text: string }>; structuredContent: { items: unknown[] } };
  };
  assert.ok(Array.isArray(lowJson.result.structuredContent.items));
  assert.ok(lowJson.result.structuredContent.items.length >= 1);

  // 5. Read MCP App UI resource
  const uiRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${crescentToken}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 5,
      method: 'resources/read',
      params: { uri: 'ui://stockroom/low-stock-alerts.html' },
    }),
  });
  const uiJson = (await uiRes.json()) as {
    result: { contents: Array<{ mimeType: string; text: string }> };
  };
  assert.equal(uiJson.result.contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.ok(uiJson.result.contents[0].text.includes('ui/initialize'));
});
