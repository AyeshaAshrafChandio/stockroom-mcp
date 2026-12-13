import 'dotenv/config';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { getDb, type DbClient } from './server/db/client.js';
import { seedIfEmpty } from './server/db/seed.js';
import {
  addTeamMember,
  listTeamMembers,
  loginAccount,
  registerCompanyAccount,
  resolveAuthContext,
  revokeSession,
  updateCompanySettings,
  updateTeamMember,
  type AuthContext,
} from './server/services/auth.js';
import {
  adjustStock,
  checkLowStock,
  createCategory,
  createProduct,
  createPurchaseOrder,
  createSupplier,
  deleteProduct,
  getDashboardOverview,
  getProduct,
  listAuditLogs,
  listCategories,
  listProducts,
  listPurchaseOrders,
  listStockMovements,
  listSuppliers,
  transitionPurchaseOrder,
  updateProduct,
} from './server/services/inventory.js';
import { getBillingSummary, processStripeWebhook, startPlanCheckout } from './server/services/billing.js';
import { StripeWebhookError } from './server/services/stripeWebhook.js';
import { createStockroomMcpServer } from './server/mcp/server.js';
import { renderMcpAppHtml, type McpAppId } from './server/mcp/apps.js';

interface AuthedRequest extends Request {
  authCtx?: AuthContext;
  rawToken?: string;
}

export function createApp(db: DbClient) {
  const app = express();

  // Stripe webhook requires raw body for signature verification
  const handleExpressStripeWebhook = async (req: Request, res: Response) => {
    try {
      const signature = req.headers['stripe-signature'] as string | undefined;
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : typeof req.body === 'string'
          ? req.body
          : '';
      const result = await processStripeWebhook(db, rawBody, signature);
      res.json(result);
    } catch (err) {
      if (err instanceof StripeWebhookError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(400).json({ error: (err as Error).message });
    }
  };

  app.post('/api/webhooks/stripe', express.raw({ type: 'application/json', limit: '1mb' }), handleExpressStripeWebhook);
  app.all('/api/webhooks/stripe', (_req, res) => {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method not allowed. Use POST for Stripe webhooks.' });
  });
  app.post('/api/billing/webhook', express.raw({ type: 'application/json', limit: '1mb' }), handleExpressStripeWebhook);

  app.use(express.json({ limit: '1mb' }));

  // Health endpoint
  app.get('/api/health', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ ok: true, database: db.driver, mcpEndpoint: '/mcp' });
    } catch (err) {
      res.status(500).json({ ok: false, error: (err as Error).message });
    }
  });

  // OAuth 2.1 Discovery Metadata for Claude & ChatGPT Remote MCP Connectors
  app.get('/.well-known/oauth-protected-resource', (req, res) => {
    const baseUrl = process.env.APP_URL?.replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;
    res.json({
      resource: `${baseUrl}/mcp`,
      authorization_servers: [baseUrl],
      scopes_supported: ['mcp:tools', 'mcp:resources'],
      bearer_methods_supported: ['header'],
    });
  });

  app.get('/.well-known/oauth-authorization-server', (req, res) => {
    const baseUrl = process.env.APP_URL?.replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;
    res.json({
      issuer: baseUrl,
      authorization_endpoint: `${baseUrl}/?oauth=authorize`,
      token_endpoint: `${baseUrl}/oauth/token`,
      response_types_supported: ['code'],
      grant_types_supported: ['password', 'authorization_code'],
      scopes_supported: ['mcp:tools', 'mcp:resources'],
      code_challenge_methods_supported: ['S256'],
    });
  });

  app.post('/oauth/token', async (req, res) => {
    try {
      const email = String(req.body?.username || req.body?.email || '');
      const password = String(req.body?.password || '');
      if (!email || !password) {
        res.status(400).json({ error: 'invalid_request', error_description: 'email/username and password required' });
        return;
      }
      const { token, context } = await loginAccount(db, { email, password });
      res.json({
        access_token: token,
        token_type: 'Bearer',
        expires_in: 2592000,
        scope: 'mcp:tools mcp:resources',
        company: context.companyName,
      });
    } catch (err) {
      res.status(401).json({ error: 'invalid_grant', error_description: (err as Error).message });
    }
  });

  // Auth routes
  app.post('/api/auth/register', async (req, res) => {
    const schema = z.object({
      companyName: z.string().min(2).max(120),
      fullName: z.string().min(2).max(120),
      email: z.string().email(),
      password: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration payload' });
      return;
    }
    try {
      const result = await registerCompanyAccount(db, parsed.data);
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const schema = z.object({
      email: z.string().email(),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid email and password are required' });
      return;
    }
    try {
      const result = await loginAccount(db, parsed.data);
      res.json(result);
    } catch (err) {
      res.status(401).json({ error: (err as Error).message });
    }
  });

  async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
    try {
      const header = req.headers.authorization || (req.headers['x-stockroom-token'] as string | undefined);
      const authCtx = await resolveAuthContext(db, header);
      if (!authCtx) {
        const baseUrl = process.env.APP_URL?.replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;
        res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`);
        res.status(401).json({ error: 'Authentication required. Provide a valid Bearer token.' });
        return;
      }
      req.authCtx = authCtx;
      req.rawToken = header?.replace(/^Bearer\s+/i, '').trim();
      next();
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  }

  app.post('/api/auth/logout', requireAuth, async (req: AuthedRequest, res) => {
    if (req.rawToken) {
      await revokeSession(db, req.rawToken);
    }
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ context: req.authCtx });
  });

  // Dashboard Overview
  app.get('/api/dashboard/overview', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const data = await getDashboardOverview(db, req.authCtx!);
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Products
  app.get('/api/products', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const data = await listProducts(db, req.authCtx!, {
        search: req.query.search as string | undefined,
        categoryId: req.query.categoryId as string | undefined,
        stockStatus: req.query.stockStatus as string | undefined,
        page: req.query.page ? Number(req.query.page) : 1,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : 20,
      });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/products/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const product = await getProduct(db, req.authCtx!, String(req.params.id));
      if (!product) {
        res.status(404).json({ error: 'Product not found' });
        return;
      }
      res.json({ product });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/products', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      sku: z.string().min(2).max(40),
      name: z.string().min(2).max(160),
      description: z.string().max(400).optional(),
      categoryId: z.string().uuid().nullable().optional(),
      supplierId: z.string().uuid().nullable().optional(),
      unitCostCents: z.number().int().min(0),
      unitPriceCents: z.number().int().min(0),
      reorderPoint: z.number().int().min(0).default(15),
      reorderQty: z.number().int().min(1).default(50),
      initialQuantity: z.number().int().min(0).default(0),
      warehouseLocation: z.string().max(80).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid product payload' });
      return;
    }
    try {
      const product = await createProduct(db, req.authCtx!, { ...parsed.data, source: 'web' });
      res.status(201).json({ product });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/products/:id', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(160).optional(),
      description: z.string().max(400).optional(),
      categoryId: z.string().uuid().nullable().optional(),
      supplierId: z.string().uuid().nullable().optional(),
      unitCostCents: z.number().int().min(0).optional(),
      unitPriceCents: z.number().int().min(0).optional(),
      reorderPoint: z.number().int().min(0).optional(),
      reorderQty: z.number().int().min(1).optional(),
      warehouseLocation: z.string().max(80).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload' });
      return;
    }
    try {
      const product = await updateProduct(db, req.authCtx!, String(req.params.id), { ...parsed.data, source: 'web' });
      res.json({ product });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/products/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const deleted = await deleteProduct(db, req.authCtx!, String(req.params.id));
      res.json({ deleted });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Categories
  app.get('/api/categories', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const categories = await listCategories(db, req.authCtx!);
      res.json({ categories });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/categories', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({ name: z.string().min(2).max(80), description: z.string().max(240).optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Category name is required' });
      return;
    }
    try {
      const category = await createCategory(db, req.authCtx!, parsed.data);
      res.status(201).json({ category });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Suppliers
  app.get('/api/suppliers', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const suppliers = await listSuppliers(db, req.authCtx!);
      res.json({ suppliers });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/suppliers', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(120),
      contactName: z.string().max(120).optional(),
      email: z.string().max(120).optional(),
      phone: z.string().max(60).optional(),
      leadTimeDays: z.number().int().min(0).max(180).optional(),
      paymentTerms: z.string().max(60).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid supplier payload required' });
      return;
    }
    try {
      const supplier = await createSupplier(db, req.authCtx!, parsed.data);
      res.status(201).json({ supplier });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Inventory & Low Stock
  app.get('/api/inventory/low-stock', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const bufferPct = req.query.buffer ? Number(req.query.buffer) : 0;
      const items = await checkLowStock(db, req.authCtx!, bufferPct);
      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/inventory/adjust', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      productId: z.string().uuid().optional(),
      sku: z.string().min(1).max(40).optional(),
      delta: z.number().int().refine((v) => v !== 0, 'Delta cannot be zero'),
      reason: z.string().min(2).max(240),
      referenceType: z.enum(['manual', 'purchase_order', 'sale', 'cycle_count', 'mcp']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || (!parsed.data.productId && !parsed.data.sku)) {
      res.status(400).json({ error: 'Provide productId or sku, non-zero integer delta, and reason' });
      return;
    }
    try {
      const adjustment = await adjustStock(db, req.authCtx!, { ...parsed.data, source: 'web' });
      res.json({ adjustment });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Purchase Orders
  app.get('/api/purchase-orders', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const data = await listPurchaseOrders(db, req.authCtx!, {
        status: req.query.status as string | undefined,
        page: req.query.page ? Number(req.query.page) : 1,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : 20,
      });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/purchase-orders', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      supplierId: z.string().uuid(),
      notes: z.string().max(400).optional(),
      expectedDate: z.string().optional(),
      items: z
        .array(
          z.object({
            productId: z.string().uuid().optional(),
            sku: z.string().optional(),
            quantity: z.number().int().min(1),
          }),
        )
        .min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid purchase order payload' });
      return;
    }
    try {
      const purchaseOrder = await createPurchaseOrder(db, req.authCtx!, { ...parsed.data, source: 'web' });
      res.status(201).json({ purchaseOrder });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/purchase-orders/:id/transition', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({ status: z.enum(['approved', 'ordered', 'received', 'cancelled']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid status transition' });
      return;
    }
    try {
      const result = await transitionPurchaseOrder(db, req.authCtx!, String(req.params.id), parsed.data.status);
      res.json({ purchaseOrder: result });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Movements & Audit Logs
  app.get('/api/movements', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const data = await listStockMovements(db, req.authCtx!, {
        productId: req.query.productId as string | undefined,
        page: req.query.page ? Number(req.query.page) : 1,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : 25,
      });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/audit-logs', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const logs = await listAuditLogs(db, req.authCtx!, req.query.limit ? Number(req.query.limit) : 50);
      res.json({ logs });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Team & Company Settings
  app.get('/api/team', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const members = await listTeamMembers(db, req.authCtx!);
      res.json({ members });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/team', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      email: z.string().email(),
      fullName: z.string().min(2).max(120),
      role: z.enum(['owner', 'manager', 'staff']),
      password: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid team member input' });
      return;
    }
    try {
      const member = await addTeamMember(db, req.authCtx!, parsed.data);
      res.status(201).json({ member });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/team/:userId', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      role: z.enum(['owner', 'manager', 'staff']).optional(),
      status: z.enum(['active', 'revoked']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid membership patch' });
      return;
    }
    try {
      await updateTeamMember(db, req.authCtx!, String(req.params.userId), parsed.data);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/company/settings', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(120).optional(),
      settings: z.record(z.string(), z.unknown()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid settings payload' });
      return;
    }
    try {
      const company = await updateCompanySettings(db, req.authCtx!, parsed.data);
      res.json({ company });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Billing (Stripe Test Mode + Per-Company Usage Metering)
  app.get('/api/billing/summary', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const summary = await getBillingSummary(db, req.authCtx!);
      res.json(summary);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/billing/checkout', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({ targetPlan: z.enum(['starter', 'growth', 'enterprise']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid billing plan' });
      return;
    }
    try {
      const originUrl = process.env.APP_URL?.replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;
      const result = await startPlanCheckout(db, req.authCtx!, parsed.data.targetPlan, originUrl);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // MCP App static preview helper
  app.get('/api/mcp-apps/preview/:appId', (req, res) => {
    const valid: McpAppId[] = [
      'inventory-overview',
      'product-listings',
      'low-stock-alerts',
      'purchase-orders',
      'inventory-analytics',
    ];
    const id = req.params.appId as McpAppId;
    if (!valid.includes(id)) {
      res.status(404).send('Unknown MCP App');
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderMcpAppHtml(id));
  });

  // Official MCP Streamable HTTP Endpoint (Stateless, Claude & ChatGPT Compatible)
  app.all('/mcp', requireAuth, async (req: AuthedRequest, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Stateless MCP server accepts POST JSON-RPC requests at /mcp.' },
        id: null,
      });
      return;
    }
    try {
      const server = createStockroomMcpServer(db, req.authCtx!);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: (err as Error).message },
          id: null,
        });
      }
    }
  });

  return app;
}

async function startServer() {
  const db = await getDb();
  await seedIfEmpty(db);
  const app = createApp(db);

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const rawPort = process.env.PORT;
  const nginxPort = process.env.NGINX_PORT;
  const port = Number(
    process.env.DEFAULT_APP_PORT || (rawPort && rawPort !== nginxPort ? rawPort : '3000'),
  );
  const httpServer = app.listen(port, '0.0.0.0', () => {
    console.log(`Stockroom AI server listening on http://0.0.0.0:${port} (db=${db.driver})`);
  });

  const shutdown = () => {
    httpServer.close(() => {
      db.close()
        .catch(() => {})
        .finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

const isEntrypoint =
  Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  startServer().catch((err) => {
    console.error('Failed to start Stockroom AI server:', err);
    process.exit(1);
  });
}
