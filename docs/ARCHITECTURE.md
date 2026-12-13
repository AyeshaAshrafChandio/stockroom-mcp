# Stockroom AI — Technical Architecture

## 1. Overview
Stockroom AI is a multi-tenant inventory, purchasing, and business management platform designed around the **Panaversity Agent Factory Stack**. It pairs a responsive React + TypeScript operational dashboard with a **Remote Model Context Protocol (MCP) Server** and **MCP Apps (`ui://`) interactive widgets** compatible with **Claude (claude.ai, Claude Desktop)** and **ChatGPT**.

## 2. System Topology

```
┌─────────────────────────────────────────────────────────────────────────┐
│ AI Clients (Claude Desktop / claude.ai / ChatGPT) & Web Browser (React) │
└───────────────────────────────┬───────────────────────┬─────────────────┘
                                │ Streamable HTTP /mcp  │ HTTPS /api/*
                                ▼                       ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Development Runtime: Node.js + Express + Official MCP SDK (server.ts)   │
│ Production Edge MCP Target: Cloudflare Workers (workers/mcp-worker.ts)  │
│  ├─ Auth & Tenant Resolver (Bearer Token -> Membership & Role Re-check) │
│  ├─ Billing & Quota Guard (billing_usage_records + Stripe Test Mode)    │
│  ├─ 10 Validated MCP Tools + Resources + Prompts                        │
│  └─ 5 MCP App Widgets (text/html;profile=mcp-app) + Plain-Tool Fallback │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ SET LOCAL ROLE stockroom_app
                                │ SET LOCAL app.current_org_id = '<uuid>'
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ PostgreSQL System of Record                                             │
│  ├─ Production: Neon PostgreSQL (via Hyperdrive / DATABASE_URL)         │
│  ├─ Local Dev: Embedded PostgreSQL (PGlite ./data/pgdata)               │
│  └─ Enforced Row-Level Security (FORCE ROW LEVEL SECURITY on all rows)  │
└─────────────────────────────────────────────────────────────────────────┘
```

## 3. Core Architectural Invariants
1. **Never accept `org_id` from client or tool arguments:** Tenant identity (`orgId`, `userId`, `role`) is derived strictly from the verified session/Bearer token on every request and re-verified against `company_memberships` (`status = 'active'`).
2. **PostgreSQL Row-Level Security (RLS) on every tenant query:** Every business query runs inside `withTenantTx(orgId, fn)` which executes `SET LOCAL ROLE stockroom_app` and `SELECT set_config('app.current_org_id', $1, true)` inside an atomic transaction. Even a buggy SQL query without a `WHERE org_id = ...` clause cannot leak rows from another company.
3. **Dual-Mode MCP Responses (Interactive UI + Plain-Tool Fallback):** Tools register `_meta.ui.resourceUri` pointing to self-contained `ui://stockroom/*.html` MCP App widgets built on the `@modelcontextprotocol/ext-apps` JSON-RPC bridge, while simultaneously returning complete `structuredContent` and concise text summaries for hosts that do not support `io.modelcontextprotocol/ui`.
4. **Cloudflare Workers Deployment Parity:** `workers/mcp-worker.ts` uses `WebStandardStreamableHTTPServerTransport` and `@neondatabase/serverless` / Hyperdrive with `cloudflare.config.ts` and `wrangler.jsonc` ready for `npx cf deploy`.
