import type { DbClient } from '../db/client.js';
import type { AuthContext } from './auth.js';

export interface PlanDefinition {
  id: 'starter' | 'growth' | 'enterprise';
  name: string;
  audience: string;
  priceMonthlyUsd: number;
  monthlyMcpLimit: number;
  skuLimit: number;
  teamLimit: number;
  rlsMode: string;
}

export const PLANS: PlanDefinition[] = [
  {
    id: 'starter',
    name: 'Starter',
    audience: 'For single-warehouse trials',
    priceMonthlyUsd: 0,
    monthlyMcpLimit: 500,
    skuLimit: 100,
    teamLimit: 2,
    rlsMode: 'Shared Neon tables + PostgreSQL RLS',
  },
  {
    id: 'growth',
    name: 'Growth',
    audience: 'For scaling distributors',
    priceMonthlyUsd: 49,
    monthlyMcpLimit: 25000,
    skuLimit: 5000,
    teamLimit: 15,
    rlsMode: 'Shared Neon tables + PostgreSQL RLS + MCP Apps',
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    audience: 'For multi-warehouse operations',
    priceMonthlyUsd: 199,
    monthlyMcpLimit: 250000,
    skuLimit: 100000,
    teamLimit: 100,
    rlsMode: 'Dedicated Neon branch/DB option + SSO + RLS',
  },
];

export async function checkAndIncrementMcpUsage(
  db: DbClient,
  ctx: AuthContext,
  toolName: string,
): Promise<{ allowed: boolean; used: number; limit: number }> {
  const periodMonth = new Date().toISOString().slice(0, 7);
  return db.withTenantTx(ctx.orgId, async (tx) => {
    const existing = await tx.query<{ mcp_tool_calls: number }>(
      'SELECT mcp_tool_calls FROM billing_usage_records WHERE period_month = $1 FOR UPDATE',
      [periodMonth],
    );
    const current = existing.rows[0]?.mcp_tool_calls ?? 0;
    if (current >= ctx.monthlyMcpLimit) {
      return { allowed: false, used: current, limit: ctx.monthlyMcpLimit };
    }

    const next = current + 1;
    await tx.query(
      `INSERT INTO billing_usage_records (org_id, period_month, mcp_tool_calls, updated_at)
       VALUES ($1, $2, 1, NOW())
       ON CONFLICT (org_id, period_month)
       DO UPDATE SET mcp_tool_calls = billing_usage_records.mcp_tool_calls + 1, updated_at = NOW()`,
      [ctx.orgId, periodMonth],
    );

    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, 'mcp', $3, 'mcp_tool', $4, $5::jsonb)`,
      [ctx.orgId, ctx.userId, `mcp.tool.${toolName}`, toolName, JSON.stringify({ periodMonth, callNumber: next })],
    );

    return { allowed: true, used: next, limit: ctx.monthlyMcpLimit };
  });
}
