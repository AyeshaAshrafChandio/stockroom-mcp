import Stripe from 'stripe';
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

function getStripeClient(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key || !key.startsWith('sk_')) return null;
  return new Stripe(key);
}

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

export async function getBillingSummary(db: DbClient, ctx: AuthContext) {
  const periodMonth = new Date().toISOString().slice(0, 7);
  const usage = await db.withTenantTx(ctx.orgId, async (tx) => {
    const res = await tx.query<{ mcp_tool_calls: number; updated_at: string }>(
      'SELECT mcp_tool_calls, updated_at FROM billing_usage_records WHERE period_month = $1',
      [periodMonth],
    );
    const skuRes = await tx.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM products WHERE is_active = TRUE',
    );
    return {
      mcpCalls: res.rows[0]?.mcp_tool_calls ?? 0,
      skuCount: Number(skuRes.rows[0]?.count ?? 0),
    };
  });

  const stripeConfigured = Boolean(getStripeClient());
  return {
    periodMonth,
    currentPlan: ctx.plan,
    monthlyMcpLimit: ctx.monthlyMcpLimit,
    skuLimit: ctx.skuLimit,
    mcpCallsUsed: usage.mcpCalls,
    skusUsed: usage.skuCount,
    stripeTestModeConfigured: stripeConfigured,
    plans: PLANS,
  };
}

export async function startPlanCheckout(
  db: DbClient,
  ctx: AuthContext,
  targetPlan: 'starter' | 'growth' | 'enterprise',
  originUrl: string,
) {
  if (ctx.role !== 'owner') {
    throw new Error('Only the company owner can manage billing plans');
  }
  const plan = PLANS.find((p) => p.id === targetPlan);
  if (!plan) throw new Error('Unknown billing plan');

  const stripe = getStripeClient();
  if (stripe && plan.priceMonthlyUsd > 0) {
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer_email: ctx.email,
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: `Stockroom AI ${plan.name} Plan`,
              description: `${plan.monthlyMcpLimit.toLocaleString()} MCP calls/mo · ${plan.skuLimit.toLocaleString()} SKUs`,
            },
            unit_amount: plan.priceMonthlyUsd * 100,
            recurring: { interval: 'month' },
          },
          quantity: 1,
        },
      ],
      metadata: {
        orgId: ctx.orgId,
        targetPlan: plan.id,
      },
      success_url: `${originUrl}/?billing=success&plan=${plan.id}`,
      cancel_url: `${originUrl}/?billing=cancelled`,
    });
    return {
      mode: 'stripe_test_checkout' as const,
      checkoutUrl: session.url,
      sessionId: session.id,
    };
  }

  // When STRIPE_SECRET_KEY is not configured in local dev, apply the test-mode plan switch directly
  await applyPlanUpgrade(db, ctx.orgId, ctx.userId, plan, 'local_test_mode');
  return {
    mode: 'test_mode_instant' as const,
    plan: plan.id,
    monthlyMcpLimit: plan.monthlyMcpLimit,
    skuLimit: plan.skuLimit,
  };
}

export async function applyPlanUpgrade(
  db: DbClient,
  orgId: string,
  actorUserId: string | null,
  plan: PlanDefinition,
  sourceEventId: string,
) {
  await db.query(
    `UPDATE companies
     SET plan = $2, monthly_mcp_limit = $3, sku_limit = $4, updated_at = NOW()
     WHERE id = $1`,
    [orgId, plan.id, plan.monthlyMcpLimit, plan.skuLimit],
  );

  await db.withTenantTx(orgId, async (tx) => {
    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, 'stripe', 'billing.plan_updated', 'company', $3, $4::jsonb)`,
      [orgId, actorUserId, orgId, JSON.stringify({ plan: plan.id, sourceEventId })],
    );
  });
}

export async function processStripeWebhook(db: DbClient, rawBody: Buffer, signature: string | undefined) {
  const stripe = getStripeClient();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!stripe || !webhookSecret || !signature) {
    throw new Error('Stripe webhook verification not configured');
  }
  const event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session;
    const orgId = session.metadata?.orgId;
    const targetPlan = session.metadata?.targetPlan as PlanDefinition['id'] | undefined;
    const plan = PLANS.find((p) => p.id === targetPlan);
    if (orgId && plan) {
      await applyPlanUpgrade(db, orgId, null, plan, event.id);
    }
  }
  return { received: true, type: event.type };
}
