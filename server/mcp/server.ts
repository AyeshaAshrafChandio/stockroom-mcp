import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import type { DbClient } from '../db/client.js';
import type { AuthContext } from '../services/auth.js';
import { checkAndIncrementMcpUsage } from '../services/billing.js';
import {
  adjustStock,
  checkLowStock,
  createProduct,
  createPurchaseOrder,
  getDashboardOverview,
  getProduct,
  listProducts,
  listPurchaseOrders,
  listSuppliers,
  searchInventory,
  updateProduct,
} from '../services/inventory.js';
import { MCP_APP_URIS, renderMcpAppHtml } from './apps.js';

function formatMoney(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: `Error: ${message}` }],
  };
}

export function createStockroomMcpServer(db: DbClient, ctx: AuthContext): McpServer {
  const server = new McpServer({
    name: 'stockroom-mcp',
    version: '1.0.0',
  });

  async function guardUsage(toolName: string) {
    const usage = await checkAndIncrementMcpUsage(db, ctx, toolName);
    if (!usage.allowed) {
      throw new Error(
        `Monthly MCP tool quota exceeded (${usage.used}/${usage.limit} calls on ${ctx.plan} plan). Upgrade your plan in Stockroom Billing.`,
      );
    }
    return usage;
  }

  // Register all 5 interactive MCP App resources (text/html;profile=mcp-app)
  registerAppResource(
    server,
    'Inventory Overview App',
    MCP_APP_URIS['inventory-overview'],
    {},
    async () => ({
      contents: [
        {
          uri: MCP_APP_URIS['inventory-overview'],
          mimeType: RESOURCE_MIME_TYPE,
          text: renderMcpAppHtml('inventory-overview'),
        },
      ],
    }),
  );

  registerAppResource(
    server,
    'Product Listings App',
    MCP_APP_URIS['product-listings'],
    {},
    async () => ({
      contents: [
        {
          uri: MCP_APP_URIS['product-listings'],
          mimeType: RESOURCE_MIME_TYPE,
          text: renderMcpAppHtml('product-listings'),
        },
      ],
    }),
  );

  registerAppResource(
    server,
    'Low-Stock Alerts App',
    MCP_APP_URIS['low-stock-alerts'],
    {},
    async () => ({
      contents: [
        {
          uri: MCP_APP_URIS['low-stock-alerts'],
          mimeType: RESOURCE_MIME_TYPE,
          text: renderMcpAppHtml('low-stock-alerts'),
        },
      ],
    }),
  );

  registerAppResource(
    server,
    'Purchase Orders App',
    MCP_APP_URIS['purchase-orders'],
    {},
    async () => ({
      contents: [
        {
          uri: MCP_APP_URIS['purchase-orders'],
          mimeType: RESOURCE_MIME_TYPE,
          text: renderMcpAppHtml('purchase-orders'),
        },
      ],
    }),
  );

  registerAppResource(
    server,
    'Inventory Analytics App',
    MCP_APP_URIS['inventory-analytics'],
    {},
    async () => ({
      contents: [
        {
          uri: MCP_APP_URIS['inventory-analytics'],
          mimeType: RESOURCE_MIME_TYPE,
          text: renderMcpAppHtml('inventory-analytics'),
        },
      ],
    }),
  );

  // Standard MCP Resources (Step 3 & Step 10)
  server.registerResource(
    'Company Catalog Snapshot',
    'stockroom://catalog',
    {
      description: 'Read-only JSON catalog snapshot for the authenticated company',
      mimeType: 'application/json',
    },
    async () => {
      const data = await listProducts(db, ctx, { page: 1, pageSize: 100 });
      return {
        contents: [
          {
            uri: 'stockroom://catalog',
            mimeType: 'application/json',
            text: JSON.stringify({ company: ctx.companyName, products: data.items }, null, 2),
          },
        ],
      };
    },
  );

  server.registerResource(
    'Supplier Terms & Lead Times',
    'stockroom://supplier-terms',
    {
      description: 'Company supplier directory, lead times, and payment terms',
      mimeType: 'application/json',
    },
    async () => {
      const suppliers = await listSuppliers(db, ctx);
      return {
        contents: [
          {
            uri: 'stockroom://supplier-terms',
            mimeType: 'application/json',
            text: JSON.stringify({ company: ctx.companyName, suppliers }, null, 2),
          },
        ],
      };
    },
  );

  // Standard MCP Prompts (Step 3 & Step 10 Skills fallback)
  server.registerPrompt(
    'weekly-stock-check',
    {
      description: 'Run a structured weekly stock health audit and propose purchase orders for low SKUs',
    },
    async () => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Perform a weekly stockroom review for ${ctx.companyName}. Call get_inventory_summary and check_low_stock, identify critical shortages, and group recommended purchase orders by supplier.`,
          },
        },
      ],
    }),
  );

  // 1. list_products
  registerAppTool(
    server,
    'list_products',
    {
      title: 'List Products',
      description: 'List products in the authenticated company catalog with optional search, stock status filter, and pagination. Renders the Product Listings MCP App.',
      inputSchema: z.object({
        search: z.string().max(120).optional().describe('Search by SKU, product name, or description'),
        stockStatus: z.enum(['all', 'healthy', 'low_stock', 'out_of_stock']).optional(),
        page: z.number().int().min(1).optional().default(1),
        pageSize: z.number().int().min(1).max(50).optional().default(20),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: MCP_APP_URIS['product-listings'] } },
    },
    async (args: { search?: string; stockStatus?: 'all' | 'healthy' | 'low_stock' | 'out_of_stock'; page?: number; pageSize?: number }) => {
      try {
        await guardUsage('list_products');
        const res = await listProducts(db, ctx, {
          search: args.search,
          stockStatus: args.stockStatus === 'all' ? undefined : args.stockStatus,
          page: args.page,
          pageSize: args.pageSize,
        });
        const lines = res.items.map(
          (p) => `- ${p.sku} | ${p.name}: ${p.quantity_on_hand} on hand (reorder <= ${p.reorder_point}, cost ${formatMoney(p.unit_cost_cents)})`,
        );
        return {
          content: [
            {
              type: 'text',
              text: `${ctx.companyName} — ${res.pagination.total} products (page ${res.pagination.page}/${res.pagination.totalPages}):\n${lines.join('\n') || 'No products matched.'}`,
            },
          ],
          structuredContent: { companyName: ctx.companyName, ...res },
        };
      } catch (err) {
        return errorResult((err as Error).message);
      }
    },
  );

  // 2. get_product
  server.registerTool(
    'get_product',
    {
      title: 'Get Product',
      description: 'Fetch detailed inventory, pricing, reorder settings, and supplier information for a single SKU or product UUID.',
      inputSchema: z.object({
        identifier: z.string().min(1).max(120).describe('Product SKU (e.g. CR-POS-801) or UUID'),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        await guardUsage('get_product');
        const product = await getProduct(db, ctx, args.identifier);
        if (!product) {
          return errorResult(`Product '${args.identifier}' not found in ${ctx.companyName}. Try list_products or search_inventory.`);
        }
        return {
          content: [
            {
              type: 'text',
              text: `${product.sku} — ${product.name}\nStock: ${product.quantity_on_hand} units (${product.stock_status}) at ${product.warehouse_location}\nCost: ${formatMoney(product.unit_cost_cents)} | Price: ${formatMoney(product.unit_price_cents)} | Reorder at ${product.reorder_point}`,
            },
          ],
          structuredContent: { companyName: ctx.companyName, product },
        };
      } catch (err) {
        return errorResult((err as Error).message);
      }
    },
  );

  // 3. create_product
  server.registerTool(
    'create_product',
    {
      title: 'Create Product',
      description: 'Create a new SKU in the authenticated company catalog with initial warehouse stock. Requires manager or owner role.',
      inputSchema: z.object({
        sku: z.string().min(2).max(40),
        name: z.string().min(2).max(160),
        description: z.string().max(400).optional(),
        unitCostCents: z.number().int().min(0),
        unitPriceCents: z.number().int().min(0),
        reorderPoint: z.number().int().min(0).default(15),
        reorderQty: z.number().int().min(1).default(50),
        initialQuantity: z.number().int().min(0).default(0),
        warehouseLocation: z.string().max(80).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        await guardUsage('create_product');
        const created = await createProduct(db, ctx, { ...args, source: 'mcp' });
        return {
          content: [
            {
              type: 'text',
              text: `Created SKU ${created.sku} (${created.name}) with ${created.quantity_on_hand} units on hand.`,
            },
          ],
          structuredContent: { companyName: ctx.companyName, product: created },
        };
      } catch (err) {
        return errorResult((err as Error).message);
      }
    },
  );

  // 4. update_product
  server.registerTool(
    'update_product',
    {
      title: 'Update Product',
      description: 'Update pricing, reorder thresholds, description, or warehouse location for an existing SKU. Requires manager or owner role.',
      inputSchema: z.object({
        identifier: z.string().min(1).max(120).describe('Product SKU or UUID'),
        name: z.string().min(2).max(160).optional(),
        description: z.string().max(400).optional(),
        unitCostCents: z.number().int().min(0).optional(),
        unitPriceCents: z.number().int().min(0).optional(),
        reorderPoint: z.number().int().min(0).optional(),
        reorderQty: z.number().int().min(1).optional(),
        warehouseLocation: z.string().max(80).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ identifier, ...patch }) => {
      try {
        await guardUsage('update_product');
        const updated = await updateProduct(db, ctx, identifier, { ...patch, source: 'mcp' });
        return {
          content: [
            {
              type: 'text',
              text: `Updated ${updated.sku} (${updated.name}): cost ${formatMoney(updated.unit_cost_cents)}, price ${formatMoney(updated.unit_price_cents)}, reorder point ${updated.reorder_point}.`,
            },
          ],
          structuredContent: { companyName: ctx.companyName, product: updated },
        };
      } catch (err) {
        return errorResult((err as Error).message);
      }
    },
  );

  // 5. search_inventory
  registerAppTool(
    server,
    'search_inventory',
    {
      title: 'Search Inventory',
      description: 'Search inventory across SKUs, names, categories, suppliers, and warehouse bin locations.',
      inputSchema: z.object({
        query: z.string().min(1).max(120).describe('Search keywords across SKU, name, supplier, or bin location'),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: MCP_APP_URIS['product-listings'] } },
    },
    async (args: { query: string }) => {
      try {
        await guardUsage('search_inventory');
        const items = await searchInventory(db, ctx, args.query);
        const lines = items.map((p) => `- ${p.sku} (${p.name}): ${p.quantity_on_hand} units @ ${p.warehouse_location}`);
        return {
          content: [
            {
              type: 'text',
              text: items.length
                ? `Found ${items.length} matching item(s) for "${args.query}":\n${lines.join('\n')}`
                : `No inventory matched "${args.query}" in ${ctx.companyName}.`,
            },
          ],
          structuredContent: { companyName: ctx.companyName, query: args.query, items },
        };
      } catch (err) {
        return errorResult((err as Error).message);
      }
    },
  );

  // 6. check_low_stock
  registerAppTool(
    server,
    'check_low_stock',
    {
      title: 'Check Low Stock',
      description: 'Return all SKUs at or below reorder point (with optional safety buffer %) and estimated replenishment costs. Renders the Low-Stock Alerts MCP App.',
      inputSchema: z.object({
        bufferPercent: z.number().min(0).max(100).optional().default(0),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: MCP_APP_URIS['low-stock-alerts'] } },
    },
    async (args: { bufferPercent?: number }) => {
      try {
        await guardUsage('check_low_stock');
        const items = await checkLowStock(db, ctx, args.bufferPercent ?? 0);
        const lines = items.map(
          (p) => `- ${p.sku} (${p.name}): ${p.quantity_on_hand} on hand (reorder <= ${p.reorder_point}, suggest ${p.reorder_qty} units = ${formatMoney(p.estimated_reorder_cost_cents)})`,
        );
        return {
          content: [
            {
              type: 'text',
              text: items.length
                ? `${items.length} low-stock SKU(s) require attention in ${ctx.companyName}:\n${lines.join('\n')}`
                : `All active SKUs in ${ctx.companyName} are above reorder thresholds.`,
            },
          ],
          structuredContent: { companyName: ctx.companyName, items },
        };
      } catch (err) {
        return errorResult((err as Error).message);
      }
    },
  );

  // 7. adjust_stock
  server.registerTool(
    'adjust_stock',
    {
      title: 'Adjust Stock',
      description: 'Atomically increment or decrement on-hand stock for a SKU and write an immutable stock_movements + audit_logs entry.',
      inputSchema: z.object({
        sku: z.string().min(1).max(40),
        delta: z.number().int().refine((v) => v !== 0, 'delta cannot be 0'),
        reason: z.string().min(3).max(240),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        await guardUsage('adjust_stock');
        const result = await adjustStock(db, ctx, {
          sku: args.sku,
          delta: args.delta,
          reason: args.reason,
          referenceType: 'mcp',
          source: 'mcp',
        });
        return {
          content: [
            {
              type: 'text',
              text: `Adjusted ${result.sku} (${result.name}) by ${result.delta > 0 ? '+' : ''}${result.delta}: ${result.previousQuantity} -> ${result.newQuantity} units. Reason: ${result.reason}`,
            },
          ],
          structuredContent: { companyName: ctx.companyName, adjustment: result },
        };
      } catch (err) {
        return errorResult((err as Error).message);
      }
    },
  );

  // 8. list_purchase_orders
  registerAppTool(
    server,
    'list_purchase_orders',
    {
      title: 'List Purchase Orders',
      description: 'List supplier purchase orders for the company with status filtering and line items. Renders the Purchase Orders MCP App.',
      inputSchema: z.object({
        status: z.enum(['all', 'draft', 'approved', 'ordered', 'received', 'cancelled']).optional(),
        page: z.number().int().min(1).optional().default(1),
        pageSize: z.number().int().min(1).max(50).optional().default(20),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: MCP_APP_URIS['purchase-orders'] } },
    },
    async (args: { status?: 'all' | 'draft' | 'approved' | 'ordered' | 'received' | 'cancelled'; page?: number; pageSize?: number }) => {
      try {
        await guardUsage('list_purchase_orders');
        const res = await listPurchaseOrders(db, ctx, {
          status: args.status === 'all' ? undefined : args.status,
          page: args.page,
          pageSize: args.pageSize,
        });
        const lines = res.items.map(
          (po) => `- ${po.po_number} | ${po.supplier_name} | ${po.status.toUpperCase()} | ${formatMoney(po.total_cents)}`,
        );
        return {
          content: [
            {
              type: 'text',
              text: `${ctx.companyName} — ${res.pagination.total} purchase orders:\n${lines.join('\n') || 'No purchase orders found.'}`,
            },
          ],
          structuredContent: { companyName: ctx.companyName, ...res },
        };
      } catch (err) {
        return errorResult((err as Error).message);
      }
    },
  );

  // 9. create_purchase_order
  registerAppTool(
    server,
    'create_purchase_order',
    {
      title: 'Create Purchase Order',
      description: 'Create a draft purchase order for a supplier with one or more SKUs and quantities. Server calculates authoritative totals.',
      inputSchema: z.object({
        supplierId: z.string().uuid().describe('Supplier UUID for the company'),
        notes: z.string().max(400).optional(),
        items: z.array(
          z.object({
            sku: z.string().min(1).max(40),
            quantity: z.number().int().min(1),
          }),
        ).min(1),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: MCP_APP_URIS['purchase-orders'] } },
    },
    async (args: { supplierId: string; notes?: string; items: Array<{ sku: string; quantity: number }> }) => {
      try {
        await guardUsage('create_purchase_order');
        const po = await createPurchaseOrder(db, ctx, { ...args, source: 'mcp' });
        return {
          content: [
            {
              type: 'text',
              text: `Created draft ${po.po_number} for ${po.supplier_name} totaling ${formatMoney(po.total_cents)} (${po.items.length} line item(s)).`,
            },
          ],
          structuredContent: { companyName: ctx.companyName, purchaseOrder: po },
        };
      } catch (err) {
        return errorResult((err as Error).message);
      }
    },
  );

  // 10. get_inventory_summary
  registerAppTool(
    server,
    'get_inventory_summary',
    {
      title: 'Get Inventory Summary',
      description: 'Return company-wide inventory KPIs, cost/retail valuation, category breakdown, and open PO exposure. Renders the Inventory Analytics MCP App.',
      inputSchema: z.object({
        view: z.enum(['analytics', 'overview']).optional().default('analytics'),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: MCP_APP_URIS['inventory-analytics'] } },
    },
    async () => {
      try {
        await guardUsage('get_inventory_summary');
        const overview = await getDashboardOverview(db, ctx);
        const k = overview.kpis;
        return {
          content: [
            {
              type: 'text',
              text: `${ctx.companyName} Inventory Summary:\n- Active SKUs: ${k.totalSkus} (${k.totalUnits} total units)\n- Cost Valuation: ${formatMoney(k.inventoryCostCents)} | Retail Valuation: ${formatMoney(k.inventoryRetailCents)}\n- Alerts: ${k.lowStockCount} low-stock, ${k.outOfStockCount} out-of-stock\n- Open Purchase Orders: ${k.openPoCount} (${formatMoney(k.openPoValueCents)})`,
            },
          ],
          structuredContent: { companyName: ctx.companyName, ...overview },
        };
      } catch (err) {
        return errorResult((err as Error).message);
      }
    },
  );

  return server;
}
