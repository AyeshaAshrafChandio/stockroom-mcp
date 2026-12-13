import type { DbClient } from '../db/client.js';
import type { AuthContext } from './auth.js';

export interface ProductRecord {
  id: string;
  org_id: string;
  sku: string;
  name: string;
  description: string;
  category_id: string | null;
  category_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  unit_cost_cents: number;
  unit_price_cents: number;
  reorder_point: number;
  reorder_qty: number;
  is_active: boolean;
  quantity_on_hand: number;
  quantity_reserved: number;
  warehouse_location: string;
  stock_status: 'healthy' | 'low_stock' | 'out_of_stock';
  updated_at: string;
}

function assertManagerOrOwner(ctx: AuthContext, action: string) {
  if (ctx.role !== 'owner' && ctx.role !== 'manager') {
    throw new Error(`Permission denied: role '${ctx.role}' cannot ${action}. Manager or Owner required.`);
  }
}

export async function getDashboardOverview(db: DbClient, ctx: AuthContext) {
  return db.withTenantTx(ctx.orgId, async (tx) => {
    const metricsRes = await tx.query<{
      total_skus: string;
      total_units: string;
      inventory_cost_cents: string;
      inventory_retail_cents: string;
      low_stock_count: string;
      out_of_stock_count: string;
    }>(
      `SELECT
         COUNT(p.id)::text AS total_skus,
         COALESCE(SUM(i.quantity_on_hand), 0)::text AS total_units,
         COALESCE(SUM(i.quantity_on_hand * p.unit_cost_cents), 0)::text AS inventory_cost_cents,
         COALESCE(SUM(i.quantity_on_hand * p.unit_price_cents), 0)::text AS inventory_retail_cents,
         COUNT(*) FILTER (WHERE i.quantity_on_hand > 0 AND i.quantity_on_hand <= p.reorder_point)::text AS low_stock_count,
         COUNT(*) FILTER (WHERE i.quantity_on_hand = 0)::text AS out_of_stock_count
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       WHERE p.is_active = TRUE`,
    );

    const poRes = await tx.query<{ open_po_count: string; open_po_value_cents: string }>(
      `SELECT
         COUNT(*)::text AS open_po_count,
         COALESCE(SUM(total_cents), 0)::text AS open_po_value_cents
       FROM purchase_orders
       WHERE status IN ('draft', 'approved', 'ordered')`,
    );

    const lowStockItems = await tx.query<ProductRecord>(
      `SELECT p.id, p.org_id, p.sku, p.name, p.description, p.category_id, c.name AS category_name,
              p.supplier_id, s.name AS supplier_name, p.unit_cost_cents, p.unit_price_cents,
              p.reorder_point, p.reorder_qty, p.is_active,
              i.quantity_on_hand, i.quantity_reserved, i.warehouse_location,
              CASE WHEN i.quantity_on_hand = 0 THEN 'out_of_stock'
                   WHEN i.quantity_on_hand <= p.reorder_point THEN 'low_stock'
                   ELSE 'healthy' END AS stock_status,
              i.updated_at
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.is_active = TRUE AND i.quantity_on_hand <= p.reorder_point
       ORDER BY (i.quantity_on_hand - p.reorder_point) ASC
       LIMIT 8`,
    );

    const categoryBreakdown = await tx.query<{
      category: string;
      sku_count: string;
      units: string;
      cost_cents: string;
    }>(
      `SELECT COALESCE(c.name, 'Uncategorized') AS category,
              COUNT(p.id)::text AS sku_count,
              COALESCE(SUM(i.quantity_on_hand), 0)::text AS units,
              COALESCE(SUM(i.quantity_on_hand * p.unit_cost_cents), 0)::text AS cost_cents
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.is_active = TRUE
       GROUP BY COALESCE(c.name, 'Uncategorized')
       ORDER BY COALESCE(SUM(i.quantity_on_hand * p.unit_cost_cents), 0) DESC`,
    );

    const recentMovements = await tx.query<{
      id: string;
      sku: string;
      product_name: string;
      delta: number;
      balance_after: number;
      reason: string;
      reference_type: string;
      actor_name: string | null;
      created_at: string;
    }>(
      `SELECT m.id, p.sku, p.name AS product_name, m.delta, m.balance_after,
              m.reason, m.reference_type, u.full_name AS actor_name, m.created_at
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       LEFT JOIN users u ON u.id = m.actor_user_id
       ORDER BY m.created_at DESC
       LIMIT 10`,
    );

    const currentMonth = new Date().toISOString().slice(0, 7);
    const usageRes = await tx.query<{ mcp_tool_calls: number }>(
      `SELECT COALESCE(mcp_tool_calls, 0) AS mcp_tool_calls
       FROM billing_usage_records
       WHERE period_month = $1`,
      [currentMonth],
    );

    const companyRes = await tx.query<{ settings: Record<string, unknown> }>(
      'SELECT settings FROM companies WHERE id = $1',
      [ctx.orgId],
    );

    const m = metricsRes.rows[0];
    const po = poRes.rows[0];

    return {
      company: {
        id: ctx.orgId,
        name: ctx.companyName,
        slug: ctx.companySlug,
        plan: ctx.plan,
        monthlyMcpLimit: ctx.monthlyMcpLimit,
        skuLimit: ctx.skuLimit,
        mcpCallsThisMonth: usageRes.rows[0]?.mcp_tool_calls ?? 0,
        settings: companyRes.rows[0]?.settings ?? {},
      },
      kpis: {
        totalSkus: Number(m?.total_skus ?? 0),
        totalUnits: Number(m?.total_units ?? 0),
        inventoryCostCents: Number(m?.inventory_cost_cents ?? 0),
        inventoryRetailCents: Number(m?.inventory_retail_cents ?? 0),
        lowStockCount: Number(m?.low_stock_count ?? 0),
        outOfStockCount: Number(m?.out_of_stock_count ?? 0),
        openPoCount: Number(po?.open_po_count ?? 0),
        openPoValueCents: Number(po?.open_po_value_cents ?? 0),
      },
      lowStockItems: lowStockItems.rows,
      categoryBreakdown: categoryBreakdown.rows.map((r) => ({
        category: r.category,
        skuCount: Number(r.sku_count),
        units: Number(r.units),
        costCents: Number(r.cost_cents),
      })),
      recentMovements: recentMovements.rows,
    };
  });
}

export async function listProducts(
  db: DbClient,
  ctx: AuthContext,
  opts: { search?: string; categoryId?: string; stockStatus?: string; page?: number; pageSize?: number } = {},
) {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 20));
  const offset = (page - 1) * pageSize;
  const searchPattern = opts.search?.trim() ? `%${opts.search.trim()}%` : null;

  return db.withTenantTx(ctx.orgId, async (tx) => {
    const conditions: string[] = ['p.is_active = TRUE'];
    const params: unknown[] = [];

    if (searchPattern) {
      params.push(searchPattern);
      const idx = params.length;
      conditions.push(`(p.sku ILIKE $${idx} OR p.name ILIKE $${idx} OR p.description ILIKE $${idx})`);
    }
    if (opts.categoryId) {
      params.push(opts.categoryId);
      conditions.push(`p.category_id = $${params.length}`);
    }
    if (opts.stockStatus === 'low_stock') {
      conditions.push('i.quantity_on_hand <= p.reorder_point AND i.quantity_on_hand > 0');
    } else if (opts.stockStatus === 'out_of_stock') {
      conditions.push('i.quantity_on_hand = 0');
    } else if (opts.stockStatus === 'healthy') {
      conditions.push('i.quantity_on_hand > p.reorder_point');
    }

    const where = `WHERE ${conditions.join(' AND ')}`;

    const countRes = await tx.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       ${where}`,
      params,
    );
    const total = Number(countRes.rows[0]?.count ?? 0);

    const listParams = [...params, pageSize, offset];
    const itemsRes = await tx.query<ProductRecord>(
      `SELECT p.id, p.org_id, p.sku, p.name, p.description, p.category_id, c.name AS category_name,
              p.supplier_id, s.name AS supplier_name, p.unit_cost_cents, p.unit_price_cents,
              p.reorder_point, p.reorder_qty, p.is_active,
              i.quantity_on_hand, i.quantity_reserved, i.warehouse_location,
              CASE WHEN i.quantity_on_hand = 0 THEN 'out_of_stock'
                   WHEN i.quantity_on_hand <= p.reorder_point THEN 'low_stock'
                   ELSE 'healthy' END AS stock_status,
              i.updated_at
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       ${where}
       ORDER BY p.name ASC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams,
    );

    return {
      items: itemsRes.rows,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    };
  });
}

export async function getProduct(db: DbClient, ctx: AuthContext, idOrSku: string) {
  return db.withTenantTx(ctx.orgId, async (tx) => {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrSku.trim());
    const res = await tx.query<ProductRecord>(
      `SELECT p.id, p.org_id, p.sku, p.name, p.description, p.category_id, c.name AS category_name,
              p.supplier_id, s.name AS supplier_name, p.unit_cost_cents, p.unit_price_cents,
              p.reorder_point, p.reorder_qty, p.is_active,
              i.quantity_on_hand, i.quantity_reserved, i.warehouse_location,
              CASE WHEN i.quantity_on_hand = 0 THEN 'out_of_stock'
                   WHEN i.quantity_on_hand <= p.reorder_point THEN 'low_stock'
                   ELSE 'healthy' END AS stock_status,
              i.updated_at
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.is_active = TRUE AND (${isUuid ? 'p.id = $1' : 'LOWER(p.sku) = LOWER($1)'})
       LIMIT 1`,
      [idOrSku.trim()],
    );
    return res.rows[0] ?? null;
  });
}

export async function createProduct(
  db: DbClient,
  ctx: AuthContext,
  input: {
    sku: string;
    name: string;
    description?: string;
    categoryId?: string | null;
    supplierId?: string | null;
    unitCostCents: number;
    unitPriceCents: number;
    reorderPoint: number;
    reorderQty: number;
    initialQuantity?: number;
    warehouseLocation?: string;
    source?: 'web' | 'mcp';
  },
) {
  assertManagerOrOwner(ctx, 'create products');

  return db.withTenantTx(ctx.orgId, async (tx) => {
    const countRes = await tx.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM products WHERE is_active = TRUE');
    if (Number(countRes.rows[0]?.count ?? 0) >= ctx.skuLimit) {
      throw new Error(`Plan SKU limit reached (${ctx.skuLimit} SKUs on ${ctx.plan} plan). Upgrade plan to add more.`);
    }

    const prodRes = await tx.query<{ id: string }>(
      `INSERT INTO products (org_id, category_id, supplier_id, sku, name, description, unit_cost_cents, unit_price_cents, reorder_point, reorder_qty)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        ctx.orgId,
        input.categoryId || null,
        input.supplierId || null,
        input.sku.trim().toUpperCase(),
        input.name.trim(),
        (input.description ?? '').trim(),
        Math.round(input.unitCostCents),
        Math.round(input.unitPriceCents),
        Math.max(0, Math.round(input.reorderPoint)),
        Math.max(1, Math.round(input.reorderQty)),
      ],
    );
    const productId = prodRes.rows[0].id;
    const qty = Math.max(0, Math.round(input.initialQuantity ?? 0));

    await tx.query(
      `INSERT INTO inventory (org_id, product_id, warehouse_location, quantity_on_hand, quantity_reserved)
       VALUES ($1, $2, $3, $4, 0)`,
      [ctx.orgId, productId, (input.warehouseLocation ?? 'Main Warehouse').trim(), qty],
    );

    if (qty > 0) {
      await tx.query(
        `INSERT INTO stock_movements (org_id, product_id, delta, balance_after, reason, reference_type, reference_id, actor_user_id)
         VALUES ($1, $2, $3, $3, 'Initial stock on SKU creation', $4, $5, $6)`,
        [ctx.orgId, productId, qty, input.source === 'mcp' ? 'mcp' : 'manual', input.sku.trim().toUpperCase(), ctx.userId],
      );
    }

    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, $3, 'product.created', 'product', $4, $5::jsonb)`,
      [ctx.orgId, ctx.userId, input.source ?? 'web', productId, JSON.stringify({ sku: input.sku.trim().toUpperCase(), name: input.name.trim() })],
    );

    const created = await tx.query<ProductRecord>(
      `SELECT p.id, p.org_id, p.sku, p.name, p.description, p.category_id, c.name AS category_name,
              p.supplier_id, s.name AS supplier_name, p.unit_cost_cents, p.unit_price_cents,
              p.reorder_point, p.reorder_qty, p.is_active,
              i.quantity_on_hand, i.quantity_reserved, i.warehouse_location,
              CASE WHEN i.quantity_on_hand = 0 THEN 'out_of_stock'
                   WHEN i.quantity_on_hand <= p.reorder_point THEN 'low_stock'
                   ELSE 'healthy' END AS stock_status,
              i.updated_at
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.id = $1`,
      [productId],
    );
    return created.rows[0];
  });
}

export async function updateProduct(
  db: DbClient,
  ctx: AuthContext,
  idOrSku: string,
  patch: {
    name?: string;
    description?: string;
    categoryId?: string | null;
    supplierId?: string | null;
    unitCostCents?: number;
    unitPriceCents?: number;
    reorderPoint?: number;
    reorderQty?: number;
    warehouseLocation?: string;
    source?: 'web' | 'mcp';
  },
) {
  assertManagerOrOwner(ctx, 'update products');
  const existing = await getProduct(db, ctx, idOrSku);
  if (!existing) {
    throw new Error(`Product '${idOrSku}' not found in this company`);
  }

  return db.withTenantTx(ctx.orgId, async (tx) => {
    await tx.query(
      `UPDATE products
       SET name = COALESCE($2, name),
           description = COALESCE($3, description),
           category_id = CASE WHEN $4::boolean THEN $5 ELSE category_id END,
           supplier_id = CASE WHEN $6::boolean THEN $7 ELSE supplier_id END,
           unit_cost_cents = COALESCE($8, unit_cost_cents),
           unit_price_cents = COALESCE($9, unit_price_cents),
           reorder_point = COALESCE($10, reorder_point),
           reorder_qty = COALESCE($11, reorder_qty),
           updated_at = NOW()
       WHERE id = $1`,
      [
        existing.id,
        patch.name?.trim() ?? null,
        patch.description?.trim() ?? null,
        patch.categoryId !== undefined,
        patch.categoryId ?? null,
        patch.supplierId !== undefined,
        patch.supplierId ?? null,
        patch.unitCostCents !== undefined ? Math.round(patch.unitCostCents) : null,
        patch.unitPriceCents !== undefined ? Math.round(patch.unitPriceCents) : null,
        patch.reorderPoint !== undefined ? Math.round(patch.reorderPoint) : null,
        patch.reorderQty !== undefined ? Math.round(patch.reorderQty) : null,
      ],
    );

    if (patch.warehouseLocation !== undefined) {
      await tx.query(
        'UPDATE inventory SET warehouse_location = $2, updated_at = NOW() WHERE product_id = $1',
        [existing.id, patch.warehouseLocation.trim()],
      );
    }

    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, $3, 'product.updated', 'product', $4, $5::jsonb)`,
      [ctx.orgId, ctx.userId, patch.source ?? 'web', existing.id, JSON.stringify(patch)],
    );

    const updated = await tx.query<ProductRecord>(
      `SELECT p.id, p.org_id, p.sku, p.name, p.description, p.category_id, c.name AS category_name,
              p.supplier_id, s.name AS supplier_name, p.unit_cost_cents, p.unit_price_cents,
              p.reorder_point, p.reorder_qty, p.is_active,
              i.quantity_on_hand, i.quantity_reserved, i.warehouse_location,
              CASE WHEN i.quantity_on_hand = 0 THEN 'out_of_stock'
                   WHEN i.quantity_on_hand <= p.reorder_point THEN 'low_stock'
                   ELSE 'healthy' END AS stock_status,
              i.updated_at
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.id = $1`,
      [existing.id],
    );
    return updated.rows[0];
  });
}

export async function deleteProduct(db: DbClient, ctx: AuthContext, id: string) {
  assertManagerOrOwner(ctx, 'archive products');
  return db.withTenantTx(ctx.orgId, async (tx) => {
    const res = await tx.query<{ id: string; sku: string }>(
      'UPDATE products SET is_active = FALSE, updated_at = NOW() WHERE id = $1 RETURNING id, sku',
      [id],
    );
    if (!res.rows[0]) {
      throw new Error('Product not found');
    }
    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, 'web', 'product.archived', 'product', $3, $4::jsonb)`,
      [ctx.orgId, ctx.userId, id, JSON.stringify({ sku: res.rows[0].sku })],
    );
    return res.rows[0];
  });
}

export async function searchInventory(db: DbClient, ctx: AuthContext, queryText: string) {
  const pattern = `%${queryText.trim()}%`;
  return db.withTenantTx(ctx.orgId, async (tx) => {
    const res = await tx.query<ProductRecord>(
      `SELECT p.id, p.org_id, p.sku, p.name, p.description, p.category_id, c.name AS category_name,
              p.supplier_id, s.name AS supplier_name, p.unit_cost_cents, p.unit_price_cents,
              p.reorder_point, p.reorder_qty, p.is_active,
              i.quantity_on_hand, i.quantity_reserved, i.warehouse_location,
              CASE WHEN i.quantity_on_hand = 0 THEN 'out_of_stock'
                   WHEN i.quantity_on_hand <= p.reorder_point THEN 'low_stock'
                   ELSE 'healthy' END AS stock_status,
              i.updated_at
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.is_active = TRUE
         AND (
           p.sku ILIKE $1 OR p.name ILIKE $1 OR p.description ILIKE $1
           OR COALESCE(c.name, '') ILIKE $1 OR COALESCE(s.name, '') ILIKE $1
           OR i.warehouse_location ILIKE $1
         )
       ORDER BY i.quantity_on_hand ASC
       LIMIT 50`,
      [pattern],
    );
    return res.rows;
  });
}

export async function checkLowStock(db: DbClient, ctx: AuthContext, includeBufferPct = 0) {
  const multiplier = 1 + Math.max(0, includeBufferPct) / 100;
  return db.withTenantTx(ctx.orgId, async (tx) => {
    const res = await tx.query<ProductRecord & { deficit: number; estimated_reorder_cost_cents: number }>(
      `SELECT p.id, p.org_id, p.sku, p.name, p.description, p.category_id, c.name AS category_name,
              p.supplier_id, s.name AS supplier_name, p.unit_cost_cents, p.unit_price_cents,
              p.reorder_point, p.reorder_qty, p.is_active,
              i.quantity_on_hand, i.quantity_reserved, i.warehouse_location,
              CASE WHEN i.quantity_on_hand = 0 THEN 'out_of_stock'
                   WHEN i.quantity_on_hand <= p.reorder_point THEN 'low_stock'
                   ELSE 'healthy' END AS stock_status,
              i.updated_at,
              GREATEST(0, p.reorder_point - i.quantity_on_hand) AS deficit,
              (p.reorder_qty * p.unit_cost_cents) AS estimated_reorder_cost_cents
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.is_active = TRUE
         AND i.quantity_on_hand <= FLOOR(p.reorder_point * $1)
       ORDER BY i.quantity_on_hand ASC, deficit DESC`,
      [multiplier],
    );
    return res.rows;
  });
}

export async function adjustStock(
  db: DbClient,
  ctx: AuthContext,
  input: {
    productId?: string;
    sku?: string;
    delta: number;
    reason: string;
    referenceType?: 'manual' | 'purchase_order' | 'sale' | 'cycle_count' | 'mcp';
    referenceId?: string;
    source?: 'web' | 'mcp';
  },
) {
  const delta = Math.round(input.delta);
  if (delta === 0) {
    throw new Error('Stock adjustment delta cannot be zero');
  }

  return db.withTenantTx(ctx.orgId, async (tx) => {
    const prodRes = await tx.query<{ id: string; sku: string; name: string; quantity_on_hand: number }>(
      `SELECT p.id, p.sku, p.name, i.quantity_on_hand
       FROM products p
       JOIN inventory i ON i.product_id = p.id
       WHERE p.is_active = TRUE
         AND (${input.productId ? 'p.id = $1' : 'LOWER(p.sku) = LOWER($1)'})
       FOR UPDATE OF i`,
      [input.productId ?? input.sku?.trim() ?? ''],
    );
    const row = prodRes.rows[0];
    if (!row) {
      throw new Error(`Product not found for identifier '${input.productId ?? input.sku}'`);
    }

    const nextQty = row.quantity_on_hand + delta;
    if (nextQty < 0) {
      throw new Error(
        `Insufficient stock for ${row.sku}: on hand is ${row.quantity_on_hand}, cannot adjust by ${delta}.`,
      );
    }

    await tx.query(
      'UPDATE inventory SET quantity_on_hand = $2, updated_at = NOW() WHERE product_id = $1',
      [row.id, nextQty],
    );

    await tx.query(
      `INSERT INTO stock_movements (org_id, product_id, delta, balance_after, reason, reference_type, reference_id, actor_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        ctx.orgId,
        row.id,
        delta,
        nextQty,
        input.reason.trim(),
        input.referenceType ?? (input.source === 'mcp' ? 'mcp' : 'manual'),
        input.referenceId ?? '',
        ctx.userId,
      ],
    );

    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, $3, 'inventory.adjusted', 'product', $4, $5::jsonb)`,
      [
        ctx.orgId,
        ctx.userId,
        input.source ?? 'web',
        row.id,
        JSON.stringify({ sku: row.sku, previousQty: row.quantity_on_hand, delta, newQty: nextQty, reason: input.reason }),
      ],
    );

    return {
      productId: row.id,
      sku: row.sku,
      name: row.name,
      previousQuantity: row.quantity_on_hand,
      delta,
      newQuantity: nextQty,
      reason: input.reason.trim(),
    };
  });
}

export async function listCategories(db: DbClient, ctx: AuthContext) {
  return db.withTenantTx(ctx.orgId, async (tx) => {
    const res = await tx.query<{ id: string; name: string; description: string; product_count: string }>(
      `SELECT c.id, c.name, c.description, COUNT(p.id) FILTER (WHERE p.is_active = TRUE)::text AS product_count
       FROM categories c
       LEFT JOIN products p ON p.category_id = c.id
       GROUP BY c.id, c.name, c.description
       ORDER BY c.name ASC`,
    );
    return res.rows.map((r) => ({ ...r, product_count: Number(r.product_count) }));
  });
}

export async function createCategory(db: DbClient, ctx: AuthContext, input: { name: string; description?: string }) {
  assertManagerOrOwner(ctx, 'create categories');
  return db.withTenantTx(ctx.orgId, async (tx) => {
    const res = await tx.query<{ id: string; name: string; description: string }>(
      'INSERT INTO categories (org_id, name, description) VALUES ($1, $2, $3) RETURNING id, name, description',
      [ctx.orgId, input.name.trim(), (input.description ?? '').trim()],
    );
    return res.rows[0];
  });
}

export async function listSuppliers(db: DbClient, ctx: AuthContext) {
  return db.withTenantTx(ctx.orgId, async (tx) => {
    const res = await tx.query<{
      id: string;
      name: string;
      contact_name: string;
      email: string;
      phone: string;
      lead_time_days: number;
      payment_terms: string;
      product_count: string;
      open_po_count: string;
    }>(
      `SELECT s.id, s.name, s.contact_name, s.email, s.phone, s.lead_time_days, s.payment_terms,
              COUNT(DISTINCT p.id) FILTER (WHERE p.is_active = TRUE)::text AS product_count,
              COUNT(DISTINCT po.id) FILTER (WHERE po.status IN ('draft', 'approved', 'ordered'))::text AS open_po_count
       FROM suppliers s
       LEFT JOIN products p ON p.supplier_id = s.id
       LEFT JOIN purchase_orders po ON po.supplier_id = s.id
       GROUP BY s.id
       ORDER BY s.name ASC`,
    );
    return res.rows.map((r) => ({
      ...r,
      product_count: Number(r.product_count),
      open_po_count: Number(r.open_po_count),
    }));
  });
}

export async function createSupplier(
  db: DbClient,
  ctx: AuthContext,
  input: { name: string; contactName?: string; email?: string; phone?: string; leadTimeDays?: number; paymentTerms?: string },
) {
  assertManagerOrOwner(ctx, 'create suppliers');
  return db.withTenantTx(ctx.orgId, async (tx) => {
    const res = await tx.query(
      `INSERT INTO suppliers (org_id, name, contact_name, email, phone, lead_time_days, payment_terms)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        ctx.orgId,
        input.name.trim(),
        (input.contactName ?? '').trim(),
        (input.email ?? '').trim(),
        (input.phone ?? '').trim(),
        Math.max(0, Math.round(input.leadTimeDays ?? 7)),
        (input.paymentTerms ?? 'Net 30').trim(),
      ],
    );
    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, 'web', 'supplier.created', 'supplier', $3, $4::jsonb)`,
      [ctx.orgId, ctx.userId, (res.rows[0] as { id: string }).id, JSON.stringify({ name: input.name.trim() })],
    );
    return res.rows[0];
  });
}

export async function listPurchaseOrders(
  db: DbClient,
  ctx: AuthContext,
  opts: { status?: string; page?: number; pageSize?: number } = {},
) {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  return db.withTenantTx(ctx.orgId, async (tx) => {
    const params: unknown[] = [];
    const where = opts.status ? (params.push(opts.status), 'WHERE po.status = $1') : '';

    const countRes = await tx.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM purchase_orders po ${where}`,
      params,
    );
    const total = Number(countRes.rows[0]?.count ?? 0);

    const poParams = [...params, pageSize, offset];
    const ordersRes = await tx.query<{
      id: string;
      po_number: string;
      supplier_id: string;
      supplier_name: string;
      status: string;
      notes: string;
      total_cents: number;
      expected_date: string | null;
      received_at: string | null;
      created_at: string;
      created_by_name: string | null;
    }>(
      `SELECT po.id, po.po_number, po.supplier_id, s.name AS supplier_name,
              po.status, po.notes, po.total_cents, po.expected_date::text,
              po.received_at, po.created_at, u.full_name AS created_by_name
       FROM purchase_orders po
       JOIN suppliers s ON s.id = po.supplier_id
       LEFT JOIN users u ON u.id = po.created_by
       ${where}
       ORDER BY po.created_at DESC
       LIMIT $${poParams.length - 1} OFFSET $${poParams.length}`,
      poParams,
    );

    const orderIds = ordersRes.rows.map((o) => o.id);
    let itemsByOrder = new Map<string, Array<{
      id: string;
      product_id: string;
      sku: string;
      product_name: string;
      quantity: number;
      unit_cost_cents: number;
    }>>();

    if (orderIds.length > 0) {
      const itemsRes = await tx.query<{
        id: string;
        purchase_order_id: string;
        product_id: string;
        sku: string;
        product_name: string;
        quantity: number;
        unit_cost_cents: number;
      }>(
        `SELECT i.id, i.purchase_order_id, i.product_id, p.sku, p.name AS product_name, i.quantity, i.unit_cost_cents
         FROM purchase_order_items i
         JOIN products p ON p.id = i.product_id
         WHERE i.purchase_order_id = ANY($1::uuid[])`,
        [orderIds],
      );
      for (const item of itemsRes.rows) {
        const list = itemsByOrder.get(item.purchase_order_id) ?? [];
        list.push(item);
        itemsByOrder.set(item.purchase_order_id, list);
      }
    }

    return {
      items: ordersRes.rows.map((o) => ({
        ...o,
        items: itemsByOrder.get(o.id) ?? [],
      })),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    };
  });
}

export async function createPurchaseOrder(
  db: DbClient,
  ctx: AuthContext,
  input: {
    supplierId: string;
    notes?: string;
    expectedDate?: string;
    items: Array<{ productId?: string; sku?: string; quantity: number }>;
    source?: 'web' | 'mcp';
  },
) {
  if (!input.items.length) {
    throw new Error('Purchase order requires at least one line item');
  }

  return db.withTenantTx(ctx.orgId, async (tx) => {
    const supRes = await tx.query<{ id: string; name: string; lead_time_days: number }>(
      'SELECT id, name, lead_time_days FROM suppliers WHERE id = $1',
      [input.supplierId],
    );
    const supplier = supRes.rows[0];
    if (!supplier) {
      throw new Error('Supplier not found for this company');
    }

    const resolvedItems: Array<{ productId: string; sku: string; name: string; quantity: number; unitCostCents: number }> = [];
    let totalCents = 0;

    for (const line of input.items) {
      const qty = Math.round(line.quantity);
      if (qty <= 0) throw new Error('Line item quantity must be positive');
      const prodRes = await tx.query<{ id: string; sku: string; name: string; unit_cost_cents: number }>(
        `SELECT id, sku, name, unit_cost_cents FROM products
         WHERE is_active = TRUE AND (${line.productId ? 'id = $1' : 'LOWER(sku) = LOWER($1)'})`,
        [line.productId ?? line.sku?.trim() ?? ''],
      );
      const prod = prodRes.rows[0];
      if (!prod) {
        throw new Error(`Product '${line.productId ?? line.sku}' not found`);
      }
      totalCents += qty * prod.unit_cost_cents;
      resolvedItems.push({
        productId: prod.id,
        sku: prod.sku,
        name: prod.name,
        quantity: qty,
        unitCostCents: prod.unit_cost_cents,
      });
    }

    const poNumber = `PO-${new Date().getFullYear()}-${String(Math.floor(1000 + Math.random() * 9000))}`;
    const safeNotes = (input.notes ?? '').replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 500);

    const poRes = await tx.query<{ id: string; po_number: string; created_at: string }>(
      `INSERT INTO purchase_orders (org_id, po_number, supplier_id, status, notes, total_cents, created_by, expected_date)
       VALUES ($1, $2, $3, 'draft', $4, $5, $6, COALESCE($7::date, CURRENT_DATE + ($8 || ' days')::interval))
       RETURNING id, po_number, created_at`,
      [ctx.orgId, poNumber, supplier.id, safeNotes, totalCents, ctx.userId, input.expectedDate || null, String(supplier.lead_time_days)],
    );
    const po = poRes.rows[0];

    for (const item of resolvedItems) {
      await tx.query(
        `INSERT INTO purchase_order_items (org_id, purchase_order_id, product_id, quantity, unit_cost_cents)
         VALUES ($1, $2, $3, $4, $5)`,
        [ctx.orgId, po.id, item.productId, item.quantity, item.unitCostCents],
      );
    }

    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, $3, 'purchase_order.created', 'purchase_order', $4, $5::jsonb)`,
      [ctx.orgId, ctx.userId, input.source ?? 'web', po.id, JSON.stringify({ poNumber: po.po_number, totalCents, itemCount: resolvedItems.length })],
    );

    return {
      id: po.id,
      po_number: po.po_number,
      supplier_id: supplier.id,
      supplier_name: supplier.name,
      status: 'draft',
      total_cents: totalCents,
      notes: safeNotes,
      items: resolvedItems,
      created_at: po.created_at,
    };
  });
}

export async function transitionPurchaseOrder(
  db: DbClient,
  ctx: AuthContext,
  poId: string,
  nextStatus: 'approved' | 'ordered' | 'received' | 'cancelled',
) {
  assertManagerOrOwner(ctx, `mark purchase orders as ${nextStatus}`);

  return db.withTenantTx(ctx.orgId, async (tx) => {
    const poRes = await tx.query<{ id: string; po_number: string; status: string }>(
      'SELECT id, po_number, status FROM purchase_orders WHERE id = $1 FOR UPDATE',
      [poId],
    );
    const po = poRes.rows[0];
    if (!po) throw new Error('Purchase order not found');

    const allowed: Record<string, string[]> = {
      draft: ['approved', 'ordered', 'cancelled'],
      approved: ['ordered', 'received', 'cancelled'],
      ordered: ['received', 'cancelled'],
      received: [],
      cancelled: [],
    };
    if (!allowed[po.status]?.includes(nextStatus)) {
      throw new Error(`Invalid transition from '${po.status}' to '${nextStatus}'`);
    }

    if (nextStatus === 'received') {
      const itemsRes = await tx.query<{ product_id: string; quantity: number }>(
        'SELECT product_id, quantity FROM purchase_order_items WHERE purchase_order_id = $1',
        [po.id],
      );
      for (const item of itemsRes.rows) {
        const invRes = await tx.query<{ quantity_on_hand: number }>(
          'SELECT quantity_on_hand FROM inventory WHERE product_id = $1 FOR UPDATE',
          [item.product_id],
        );
        const currentQty = invRes.rows[0]?.quantity_on_hand ?? 0;
        const nextQty = currentQty + item.quantity;
        await tx.query(
          'UPDATE inventory SET quantity_on_hand = $2, updated_at = NOW() WHERE product_id = $1',
          [item.product_id, nextQty],
        );
        await tx.query(
          `INSERT INTO stock_movements (org_id, product_id, delta, balance_after, reason, reference_type, reference_id, actor_user_id)
           VALUES ($1, $2, $3, $4, $5, 'purchase_order', $6, $7)`,
          [ctx.orgId, item.product_id, item.quantity, nextQty, `Received ${po.po_number}`, po.po_number, ctx.userId],
        );
      }
    }

    await tx.query(
      `UPDATE purchase_orders
       SET status = $2,
           approved_by = CASE WHEN $2 = 'approved' THEN $3 ELSE approved_by END,
           received_at = CASE WHEN $2 = 'received' THEN NOW() ELSE received_at END,
           updated_at = NOW()
       WHERE id = $1`,
      [po.id, nextStatus, ctx.userId],
    );

    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, 'web', $3, 'purchase_order', $4, $5::jsonb)`,
      [ctx.orgId, ctx.userId, `purchase_order.${nextStatus}`, po.id, JSON.stringify({ poNumber: po.po_number })],
    );

    return { id: po.id, po_number: po.po_number, status: nextStatus };
  });
}

export async function listStockMovements(
  db: DbClient,
  ctx: AuthContext,
  opts: { productId?: string; page?: number; pageSize?: number } = {},
) {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  return db.withTenantTx(ctx.orgId, async (tx) => {
    const params: unknown[] = [];
    const where = opts.productId ? (params.push(opts.productId), 'WHERE m.product_id = $1') : '';
    const countRes = await tx.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM stock_movements m ${where}`,
      params,
    );
    const total = Number(countRes.rows[0]?.count ?? 0);

    const listParams = [...params, pageSize, offset];
    const res = await tx.query(
      `SELECT m.id, m.product_id, p.sku, p.name AS product_name, m.delta, m.balance_after,
              m.reason, m.reference_type, m.reference_id, u.full_name AS actor_name, m.created_at
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       LEFT JOIN users u ON u.id = m.actor_user_id
       ${where}
       ORDER BY m.created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams,
    );

    return {
      items: res.rows,
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    };
  });
}

export async function listAuditLogs(db: DbClient, ctx: AuthContext, limit = 50) {
  return db.withTenantTx(ctx.orgId, async (tx) => {
    const res = await tx.query(
      `SELECT a.id, a.source, a.action, a.resource_type, a.resource_id, a.details, a.created_at,
              u.full_name AS actor_name, u.email AS actor_email
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       ORDER BY a.created_at DESC
       LIMIT $1`,
      [Math.min(100, Math.max(1, limit))],
    );
    return res.rows;
  });
}
