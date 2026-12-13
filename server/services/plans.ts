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
