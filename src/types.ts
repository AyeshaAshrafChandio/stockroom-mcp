export type MemberRole = 'owner' | 'manager' | 'staff';

export interface AuthContextDto {
  userId: string;
  orgId: string;
  role: MemberRole;
  email: string;
  fullName: string;
  companyName: string;
  companySlug: string;
  plan: 'starter' | 'growth' | 'enterprise';
  monthlyMcpLimit: number;
  skuLimit: number;
}

export interface ProductDto {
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
  deficit?: number;
  estimated_reorder_cost_cents?: number;
}

export interface CategoryDto {
  id: string;
  name: string;
  description: string;
  product_count: number;
}

export interface SupplierDto {
  id: string;
  name: string;
  contact_name: string;
  email: string;
  phone: string;
  lead_time_days: number;
  payment_terms: string;
  product_count: number;
  open_po_count: number;
}

export interface PurchaseOrderItemDto {
  id: string;
  product_id: string;
  sku: string;
  product_name: string;
  quantity: number;
  unit_cost_cents: number;
}

export interface PurchaseOrderDto {
  id: string;
  po_number: string;
  supplier_id: string;
  supplier_name: string;
  status: 'draft' | 'approved' | 'ordered' | 'received' | 'cancelled';
  notes: string;
  total_cents: number;
  expected_date: string | null;
  received_at: string | null;
  created_at: string;
  created_by_name: string | null;
  items: PurchaseOrderItemDto[];
}

export interface StockMovementDto {
  id: string;
  product_id: string;
  sku: string;
  product_name: string;
  delta: number;
  balance_after: number;
  reason: string;
  reference_type: string;
  reference_id: string;
  actor_name: string | null;
  created_at: string;
}

export interface AuditLogDto {
  id: string;
  source: string;
  action: string;
  resource_type: string;
  resource_id: string;
  details: Record<string, unknown>;
  created_at: string;
  actor_name: string | null;
  actor_email: string | null;
}

export interface TeamMemberDto {
  membership_id: string;
  user_id: string;
  email: string;
  full_name: string;
  role: MemberRole;
  status: 'active' | 'revoked';
  created_at: string;
}

export interface OverviewDto {
  company: {
    id: string;
    name: string;
    slug: string;
    plan: 'starter' | 'growth' | 'enterprise';
    monthlyMcpLimit: number;
    skuLimit: number;
    mcpCallsThisMonth: number;
    settings: {
      currency?: string;
      lowStockDefaultThreshold?: number;
      timezone?: string;
      requirePoApproval?: boolean;
    };
  };
  kpis: {
    totalSkus: number;
    totalUnits: number;
    inventoryCostCents: number;
    inventoryRetailCents: number;
    lowStockCount: number;
    outOfStockCount: number;
    openPoCount: number;
    openPoValueCents: number;
  };
  lowStockItems: ProductDto[];
  categoryBreakdown: Array<{
    category: string;
    skuCount: number;
    units: number;
    costCents: number;
  }>;
  recentMovements: Array<{
    id: string;
    sku: string;
    product_name: string;
    delta: number;
    balance_after: number;
    reason: string;
    reference_type: string;
    actor_name: string | null;
    created_at: string;
  }>;
}

export interface BillingSummaryDto {
  periodMonth: string;
  currentPlan: 'starter' | 'growth' | 'enterprise';
  billingStatus?: string;
  monthlyMcpLimit: number;
  skuLimit: number;
  mcpCallsUsed: number;
  skusUsed: number;
  stripeTestModeConfigured: boolean;
  plans: Array<{
    id: 'starter' | 'growth' | 'enterprise';
    name: string;
    audience: string;
    priceMonthlyUsd: number;
    monthlyMcpLimit: number;
    skuLimit: number;
    teamLimit: number;
    rlsMode: string;
  }>;
}

export interface PaginationDto {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
