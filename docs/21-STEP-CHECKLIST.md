# Panaversity FDE Hackathon: 21-Step CCDV-F Bootcamp Part I Implementation Checklist

Official Curriculum: `https://github.com/panaversity/learn-mcp`  
Client Scenario: **Stockroom AI** (Multi-Tenant Business Management & Remote MCP Platform)  
Target Stack (Agent Factory Stack): TypeScript, Zod, Official MCP TypeScript SDK, MCP Apps (`@modelcontextprotocol/ext-apps`), Neon PostgreSQL + Row-Level Security, Better Auth (Organization & SSO), Cloudflare Workers (`cf` CLI + `createMcpHandler` / WebStandard Streamable HTTP), Stripe Test Mode.

---

## 1. Environment Matrix: Google AI Studio vs. External Terminal / Cloud Accounts

| Capability / Step | Can Develop & Test in Google AI Studio? | Requires External Tool / Account? | How Implemented in This Workspace |
| :--- | :--- | :--- | :--- |
| **Step 00–03** (MCP Server, Tools, Resources, Prompts) | **Yes (100%)** | Optional: MCP Inspector / Claude Desktop | Real `@modelcontextprotocol/sdk` server mounted at `/mcp` + built-in MCP Inspector console |
| **Step 04** (Auth, Companies, Roles) | **Yes (100%)** | Optional: Better Auth D1 in Cloudflare | Real multi-company auth, memberships, roles (`owner`, `manager`, `staff`), OAuth metadata |
| **Step 05–07** (3NF Postgres, Neon RLS, Multi-Tenancy) | **Yes (Dev & RLS Tests)** | **External for Live Neon Cloud**: Neon account + `DATABASE_URL` | Real embedded PostgreSQL (`@electric-sql/pglite`) with forced **PostgreSQL RLS** locally; switches seamlessly to **Neon PostgreSQL** when `DATABASE_URL` is set |
| **Step 08** (Semantic Search / pgvector) | **Yes (Schema & Logic)** | **External for Workers AI**: Cloudflare `bge-m3` | Full-text + vector-ready search schema & citation/abstention patterns |
| **Step 09 & 19** (MCP Apps & Generative UI) | **Yes (100%)** | **External for Host Verification**: `claude.ai`, Claude Desktop, ChatGPT | 5 interactive `ui://` MCP App HTML/JS widgets + sandboxed `<iframe>` `@modelcontextprotocol/ext-apps` host bridge + plain-tool fallback |
| **Step 10–15** (Skills, Durable Objects, Queues, Workflows, Tasks, Events) | **Yes (Design & Local Equivalents)** | **External for CF Runtime Bindings**: `cf deploy`, Queues, Workflows, DO | Worker bindings configured in `cloudflare.config.ts` / `wrangler.jsonc`; domain state & audit trails active |
| **Step 16–17** (Security Hardening, Threat Model, Tests, Observability) | **Yes (100%)** | None | Automated cross-tenant RLS test suite (`npm test`), Zod validation, audit logs, `docs/SECURITY.md` |
| **Step 18** (Deploy & Test on Claude & ChatGPT) | **Partial (Local/Cloud Run)** | **Required**: Cloudflare `cf deploy`, `claude.ai` & ChatGPT connectors | `workers/mcp-worker.ts` + `cloudflare.config.ts` ready for `npx cf deploy`; screenshots (`claude.png`, `chatgpt.png`) captured after external deploy |
| **Step 20** (Stripe Billing & Directory Listing) | **Yes (Test Mode & API)** | **External**: Stripe Dashboard test keys & Directory submission | Real Stripe Checkout + webhook + usage metering (`billing_usage_records`) + `docs/COMMERCIAL_PROPOSAL.md` |
| **Step 21** (Capstone: Stockroom Inventory) | **Yes (100% Core + Extras)** | **External**: GitHub Desktop commits/tags (`step-NN-done`) & live URL submission | Full-stack SaaS dashboard + `/mcp` server + Cloudflare Worker + PostgreSQL RLS + documentation |

---

## 2. Complete 21-Step Implementation Checklist

| Step | Official Topic | Implementation Status | Artifacts & Code Location |
| :--- | :--- | :--- | :--- |
| **00** | Readiness Check | **Done** | Verified Node.js, TypeScript, Zod, Git workflow, HTTP/JSON, SQL basics |
| **01** | Hello World Remote MCP Server | **Done** | `server/mcp/server.ts` & `workers/mcp-worker.ts` (`/mcp` Streamable HTTP) |
| **02** | Designing Good Tools | **Done** | 10 Zod-validated Stockroom tools with `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`) & recoverable errors |
| **03** | Resources & Prompts | **Done** | `stockroom://catalog`, `stockroom://supplier-terms` resources + `weekly-stock-check`, `reorder-proposal` prompts |
| **04** | Authorization, Companies & Roles | **Done** | `server/services/auth.ts`, `migrations/001_init_schema.sql` (`companies`, `users`, `company_memberships`, `sessions`, `/.well-known/oauth-*`) |
| **05** | Relational Databases (3NF) | **Done** | `migrations/001_init_schema.sql` normalized to 3NF (`categories`, `suppliers`, `products`, `inventory`, `stock_movements`, `purchase_orders`, `purchase_order_items`) |
| **06** | Neon Production & RLS | **Done** | `migrations/002_row_level_security.sql` (`ENABLE` & `FORCE ROW LEVEL SECURITY` + `SET LOCAL app.current_org_id`) |
| **07** | Multi-Tenant Architecture | **Done** | `server/db/client.ts` (`withTenantTx`), token-derived `orgId` (never user-supplied), cross-tenant isolation tests |
| **08** | Semantic Search & Citations | **Done (Search + Docs)** | `search_inventory` multi-field query + pgvector migration hook in `docs/ARCHITECTURE.md` |
| **09** | Generative UI with MCP Apps | **Done** | `server/mcp/apps.ts` (`registerAppTool` + `registerAppResource` with `text/html;profile=mcp-app`) |
| **10** | Skills Over MCP | **Done (Playbook & Fallback)** | Company reorder playbook resource + `weekly-stock-check` prompt fallback for unsupported clients |
| **11** | Per-User State (Durable Objects) | **Ready for CF / Active in DB** | Purchase order drafts (`status='draft'`) & per-company rate/quota metering; Worker config in `cloudflare.config.ts` |
| **12** | Background Work (Queues) | **Architected** | Bulk CSV stock/price import contract & worker queue binding defined in `cloudflare.config.ts` |
| **13** | Durable Jobs (Workflows) | **Done (PO Approval Lifecycle)** | PO `draft -> approved -> ordered -> received` transactional workflow + Workflow binding documented |
| **14** | Long-Running Tasks | **Done (Fallback)** | Async valuation summary via `get_inventory_summary` with structured status metadata |
| **15** | Events (`stock.low`, `po.approved`) | **Done (Audit & Alerts)** | Low-stock alert detection & immutable `audit_logs` + `stock_movements` event trail |
| **16** | Security Hardening | **Done** | `docs/SECURITY.md`, role enforcement (`owner`/`manager`/`staff`), Zod input validation, sanitized supplier notes, audit logging |
| **17** | Testing & Observability | **Done** | `server/tests/rls-isolation.test.ts` (RLS cross-tenant, MCP tools, PO math) + structured audit logs |
| **18** | Deploy & Test (Cloudflare + Clients) | **Ready for External Deploy** | `workers/mcp-worker.ts`, `cloudflare.config.ts`, `wrangler.jsonc`, `.github/workflows/deploy.yml` |
| **19** | Generative UI Dashboard | **Done** | 5 interactive MCP App views (`inventory-overview`, `product-listings`, `low-stock-alerts`, `purchase-orders`, `inventory-analytics`) + plain-tool fallback |
| **20** | Billing & Distribution | **Done** | `server/services/billing.ts` (Stripe test-mode Checkout, webhook, per-company usage limits) + `docs/COMMERCIAL_PROPOSAL.md` |
| **21** | Capstone: Stockroom Inventory | **Done** | Complete multi-tenant SaaS Dashboard + Remote MCP Server + Interactive MCP Apps + PostgreSQL RLS + Commercial Proposal |
