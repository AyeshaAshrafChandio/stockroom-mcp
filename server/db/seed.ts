import bcrypt from 'bcryptjs';
import type { DbClient } from './client.js';

export const DEMO_ACCOUNTS = {
  crescent: {
    companyId: '11111111-1111-4111-8111-111111111111',
    userId: 'aaaa1111-1111-4111-8111-111111111111',
    email: 'amina@crescentdist.com',
    password: 'StockroomDemo!2026',
    companyName: 'Crescent Distributors Ltd',
  },
  atlas: {
    companyId: '22222222-2222-4222-8222-222222222222',
    userId: 'bbbb2222-2222-4222-8222-222222222222',
    email: 'omar@atlashardware.com',
    password: 'StockroomDemo!2026',
    companyName: 'Atlas Hardware Supply',
  },
} as const;

export async function seedIfEmpty(db: DbClient): Promise<void> {
  const existing = await db.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM companies');
  if (Number(existing.rows[0]?.count ?? 0) > 0) {
    return;
  }

  const pwHash = await bcrypt.hash(DEMO_ACCOUNTS.crescent.password, 10);
  const currentMonth = new Date().toISOString().slice(0, 7);

  // Company 1: Crescent Distributors Ltd
  await db.query(
    `INSERT INTO companies (id, name, slug, plan, monthly_mcp_limit, sku_limit, settings)
     VALUES ($1, $2, 'crescent-distributors', 'growth', 25000, 5000, '{"currency":"USD","lowStockDefaultThreshold":20,"timezone":"Asia/Karachi","requirePoApproval":true}'::jsonb)`,
    [DEMO_ACCOUNTS.crescent.companyId, DEMO_ACCOUNTS.crescent.companyName],
  );

  await db.query(
    `INSERT INTO users (id, email, full_name, password_hash)
     VALUES ($1, $2, 'Amina Tariq', $3),
            ('aaaa1111-1111-4111-8111-111111111112', 'bilal@crescentdist.com', 'Bilal Siddiqui', $3)`,
    [DEMO_ACCOUNTS.crescent.userId, DEMO_ACCOUNTS.crescent.email, pwHash],
  );

  await db.query(
    `INSERT INTO company_memberships (company_id, user_id, role, status)
     VALUES ($1, $2, 'owner', 'active'),
            ($1, 'aaaa1111-1111-4111-8111-111111111112', 'staff', 'active')`,
    [DEMO_ACCOUNTS.crescent.companyId, DEMO_ACCOUNTS.crescent.userId],
  );

  // Company 2: Atlas Hardware Supply
  await db.query(
    `INSERT INTO companies (id, name, slug, plan, monthly_mcp_limit, sku_limit, settings)
     VALUES ($1, $2, 'atlas-hardware', 'starter', 500, 100, '{"currency":"USD","lowStockDefaultThreshold":10,"timezone":"America/Chicago","requirePoApproval":true}'::jsonb)`,
    [DEMO_ACCOUNTS.atlas.companyId, DEMO_ACCOUNTS.atlas.companyName],
  );

  await db.query(
    `INSERT INTO users (id, email, full_name, password_hash)
     VALUES ($1, $2, 'Omar Farooq', $3)`,
    [DEMO_ACCOUNTS.atlas.userId, DEMO_ACCOUNTS.atlas.email, pwHash],
  );

  await db.query(
    `INSERT INTO company_memberships (company_id, user_id, role, status)
     VALUES ($1, $2, 'owner', 'active')`,
    [DEMO_ACCOUNTS.atlas.companyId, DEMO_ACCOUNTS.atlas.userId],
  );

  // Seed Tenant 1 under enforced RLS
  await db.withTenantTx(DEMO_ACCOUNTS.crescent.companyId, async (tx) => {
    const orgId = DEMO_ACCOUNTS.crescent.companyId;
    const catPos = 'c1000001-0000-4000-8000-000000000001';
    const catNet = 'c1000001-0000-4000-8000-000000000002';
    const catPkg = 'c1000001-0000-4000-8000-000000000003';

    await tx.query(
      `INSERT INTO categories (id, org_id, name, description) VALUES
       ($1, $4, 'POS & Thermal Hardware', 'Receipt printers, barcode scanners, and retail terminals'),
       ($2, $4, 'Networking & Power', 'Managed switches, PoE injectors, and UPS backups'),
       ($3, $4, 'Thermal Consumables', 'BPA-free paper rolls and shipping labels')`,
      [catPos, catNet, catPkg, orgId],
    );

    const sup1 = 'd1000001-0000-4000-8000-000000000001';
    const sup2 = 'd1000001-0000-4000-8000-000000000002';

    await tx.query(
      `INSERT INTO suppliers (id, org_id, name, contact_name, email, phone, lead_time_days, payment_terms) VALUES
       ($1, $3, 'Shenzhen StarTech Logistics', 'Mei Lin', 'orders@startech-logistics.example', '+86-755-8201-4410', 10, 'Net 30'),
       ($2, $3, 'Indus Paper & Packaging', 'Kamran Raza', 'supply@induspack.example', '+92-21-3582-9910', 4, 'Net 15')`,
      [sup1, sup2, orgId],
    );

    const products = [
      { id: 'e1000001-0000-4000-8000-000000000001', cat: catPos, sup: sup1, sku: 'CR-POS-801', name: '80mm Thermal Receipt Printer USB/LAN', desc: 'High-speed 260mm/s autocutter POS printer', cost: 6800, price: 11900, rp: 20, rq: 40, qty: 8, loc: 'Aisle A-01' },
      { id: 'e1000001-0000-4000-8000-000000000002', cat: catPos, sup: sup1, sku: 'CR-SCN-204', name: '2D Wireless Barcode Scanner + Cradle', desc: 'Omnidirectional QR & EAN-13 warehouse scanner', cost: 3400, price: 6400, rp: 25, rq: 50, qty: 14, loc: 'Aisle A-02' },
      { id: 'e1000001-0000-4000-8000-000000000003', cat: catNet, sup: sup1, sku: 'CR-SW-16P', name: '16-Port Gigabit PoE+ Rack Switch', desc: '250W PoE budget managed warehouse switch', cost: 11200, price: 18500, rp: 10, rq: 20, qty: 26, loc: 'Bay B-04' },
      { id: 'e1000001-0000-4000-8000-000000000004', cat: catNet, sup: sup1, sku: 'CR-UPS-1500', name: '1500VA Line-Interactive Rack UPS', desc: 'Pure sine-wave backup for POS hubs', cost: 14500, price: 22900, rp: 8, rq: 15, qty: 5, loc: 'Bay B-01' },
      { id: 'e1000001-0000-4000-8000-000000000005', cat: catPkg, sup: sup2, sku: 'CR-ROL-8050', name: 'Thermal Paper Rolls 80x80mm (Case of 50)', desc: 'Coreless lint-free 55gsm thermal stock', cost: 2200, price: 3900, rp: 40, rq: 100, qty: 142, loc: 'Rack C-12' },
      { id: 'e1000001-0000-4000-8000-000000000006', cat: catPkg, sup: sup2, sku: 'CR-LBL-4X6', name: 'Direct Thermal Shipping Labels 4x6 (4000/ct)', desc: 'Perforated fanfold courier labels', cost: 1950, price: 3400, rp: 30, rq: 80, qty: 22, loc: 'Rack C-14' },
    ];

    for (const p of products) {
      await tx.query(
        `INSERT INTO products (id, org_id, category_id, supplier_id, sku, name, description, unit_cost_cents, unit_price_cents, reorder_point, reorder_qty)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [p.id, orgId, p.cat, p.sup, p.sku, p.name, p.desc, p.cost, p.price, p.rp, p.rq],
      );
      await tx.query(
        `INSERT INTO inventory (org_id, product_id, warehouse_location, quantity_on_hand, quantity_reserved)
         VALUES ($1, $2, $3, $4, 0)`,
        [orgId, p.id, p.loc, p.qty],
      );
      await tx.query(
        `INSERT INTO stock_movements (org_id, product_id, delta, balance_after, reason, reference_type, reference_id, actor_user_id)
         VALUES ($1, $2, $3, $3, 'Opening warehouse cycle count', 'cycle_count', 'INIT-2026', $4)`,
        [orgId, p.id, p.qty, DEMO_ACCOUNTS.crescent.userId],
      );
    }

    const po1 = 'f1000001-0000-4000-8000-000000000001';
    const po2 = 'f1000001-0000-4000-8000-000000000002';
    await tx.query(
      `INSERT INTO purchase_orders (id, org_id, po_number, supplier_id, status, notes, total_cents, created_by, expected_date)
       VALUES
       ($1, $3, 'PO-2026-0104', $4, 'ordered', 'Urgent replenishment for low thermal printers and UPS units', 489500, $6, CURRENT_DATE + INTERVAL '7 days'),
       ($2, $3, 'PO-2026-0105', $5, 'draft', 'Q4 shipping label restock draft', 156000, $6, CURRENT_DATE + INTERVAL '4 days')`,
      [po1, po2, orgId, sup1, sup2, DEMO_ACCOUNTS.crescent.userId],
    );

    await tx.query(
      `INSERT INTO purchase_order_items (org_id, purchase_order_id, product_id, quantity, unit_cost_cents)
       VALUES
       ($1, $2, 'e1000001-0000-4000-8000-000000000001', 40, 6800),
       ($1, $2, 'e1000001-0000-4000-8000-000000000004', 15, 14500),
       ($1, $3, 'e1000001-0000-4000-8000-000000000006', 80, 1950)`,
      [orgId, po1, po2],
    );

    await tx.query(
      `INSERT INTO billing_usage_records (org_id, period_month, mcp_tool_calls) VALUES ($1, $2, 142)`,
      [orgId, currentMonth],
    );

    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, 'system', 'workspace.initialized', 'company', $3, '{"note":"Seeded Crescent Distributors workspace"}'::jsonb)`,
      [orgId, DEMO_ACCOUNTS.crescent.userId, orgId],
    );
  });

  // Seed Tenant 2 under enforced RLS (completely isolated data!)
  await db.withTenantTx(DEMO_ACCOUNTS.atlas.companyId, async (tx) => {
    const orgId = DEMO_ACCOUNTS.atlas.companyId;
    const catFast = 'c2000001-0000-4000-8000-000000000001';
    const supAtlas = 'd2000001-0000-4000-8000-000000000001';

    await tx.query(
      `INSERT INTO categories (id, org_id, name, description) VALUES
       ($1, $2, 'Industrial Fasteners', 'Stainless steel anchors, hex bolts, and torque hardware')`,
      [catFast, orgId],
    );

    await tx.query(
      `INSERT INTO suppliers (id, org_id, name, contact_name, email, phone, lead_time_days, payment_terms) VALUES
       ($1, $2, 'Midwest Steel & Alloy Co.', 'David Chen', 'sales@midweststeel.example', '+1-312-555-0188', 5, 'Net 30')`,
      [supAtlas, orgId],
    );

    const p1 = 'e2000001-0000-4000-8000-000000000001';
    const p2 = 'e2000001-0000-4000-8000-000000000002';

    await tx.query(
      `INSERT INTO products (id, org_id, category_id, supplier_id, sku, name, description, unit_cost_cents, unit_price_cents, reorder_point, reorder_qty)
       VALUES
       ($1, $4, $2, $3, 'AT-BLT-M12', 'M12x80mm 316 Stainless Hex Bolts (Box 100)', 'Marine-grade structural hex bolt pack', 4200, 7400, 25, 60),
       ($5, $4, $2, $3, 'AT-ANC-38', '3/8" Wedge Anchor Expansion Kit (Box 50)', 'Concrete seismic-rated anchor bolts', 2900, 5200, 15, 40)`,
      [p1, catFast, supAtlas, orgId, p2],
    );

    await tx.query(
      `INSERT INTO inventory (org_id, product_id, warehouse_location, quantity_on_hand, quantity_reserved)
       VALUES ($1, $2, 'Bin F-03', 9, 0), ($1, $3, 'Bin F-07', 64, 4)`,
      [orgId, p1, p2],
    );

    await tx.query(
      `INSERT INTO stock_movements (org_id, product_id, delta, balance_after, reason, reference_type, reference_id, actor_user_id)
       VALUES ($1, $2, 9, 9, 'Opening bin audit', 'cycle_count', 'ATLAS-01', $3),
              ($1, $4, 64, 64, 'Opening bin audit', 'cycle_count', 'ATLAS-02', $3)`,
      [orgId, p1, DEMO_ACCOUNTS.atlas.userId, p2],
    );

    await tx.query(
      `INSERT INTO billing_usage_records (org_id, period_month, mcp_tool_calls) VALUES ($1, $2, 18)`,
      [orgId, currentMonth],
    );
  });
}
