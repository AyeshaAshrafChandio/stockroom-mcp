# Stockroom AI — International Commercial Proposal

## 1. Executive Summary
**Stockroom AI** transforms inventory, supplier management, and purchasing for small-to-midsize distributors, wholesalers, and specialty retailers. Instead of forcing operations managers to click through fragmented ERP spreadsheets, Stockroom AI exposes their live inventory system of record directly inside **Claude** and **ChatGPT** via the **Model Context Protocol (MCP)** and **MCP Apps**, backed by a responsive SaaS web console.

## 2. Target Market & Problem
- **Target Segment:** Wholesale distributors, e-commerce fulfillment warehouses, hardware suppliers, and multi-branch retailers (10–250 employees) in North America, Europe, the Middle East (UAE/Saudi), and South Asia.
- **Pain Points Solved:**
  1. **Stockouts & Over-ordering:** Staff miss reorder thresholds across hundreds of SKUs until a customer order fails.
  2. **Slow Purchase Order Creation:** Managers spend 3–5 hours weekly manually matching low-stock spreadsheets to supplier lead times and terms.
  3. **ERP Friction:** Legacy inventory ERPs cost $500–$2,000/month with steep training curves; teams already live inside AI assistants like Claude and ChatGPT.

## 3. Solution & Value Proposition
- **Ask in Plain English, Act on Live Data:** Staff ask *"Which electronics SKUs are below reorder point and need a PO?"* in Claude/ChatGPT. Stockroom AI renders an interactive **Low-Stock Alerts** or **Purchase Order** widget directly inside the chat, grounded in real PostgreSQL data.
- **Zero-Trust Multi-Tenancy:** Every business gets strict database-enforced isolation (PostgreSQL Row-Level Security), role-based access (`owner`, `manager`, `staff`), and full audit trails (`web` and `mcp`).
- **Two-Surface Operations:** Executives and warehouse staff use the responsive SaaS web dashboard for bulk administration, supplier directories, and Stripe billing, while field & purchasing teams execute rapid workflows via MCP.

## 4. Packaging & SaaS Pricing Model

| Plan | Target Customer | Monthly Price | Included Quotas | Unit Infrastructure Cost (CF + Neon) | Gross Margin |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Starter** | Single-warehouse trials & micro-retailers | **$0 / mo** | Up to 100 SKUs · 500 MCP tool calls/mo · 2 team members | ~$0.00 (Free tiers) | Acquisition funnel |
| **Growth** | Growing distributors & multi-supplier shops | **$49 / mo** | Up to 5,000 SKUs · 25,000 MCP tool calls/mo · 15 team members · MCP Apps widgets | ~$2.50 – $4.00 / tenant | **~92%** |
| **Enterprise** | Multi-warehouse & compliance-first wholesalers | **$199 / mo** | Unlimited SKUs · 250,000 MCP tool calls/mo · Dedicated Neon DB option · SSO & Priority Support | ~$19.00 – $28.00 / tenant | **~86%** |

*Add-on Services (Forward-Deployed Engineering Retainer):* Custom ERP/CSV migration, supplier catalog indexing, and private Cloudflare deployment package priced at **$1,500 one-time setup**.

## 5. International Go-To-Market & Distribution
1. **Claude & ChatGPT Connector Directories:** List the remote `/mcp` server in Anthropic's Claude Connectors directory and OpenAI's ChatGPT MCP directory with OAuth 2.1 discovery (`/.well-known/oauth-authorization-server`).
2. **Vertical Beachheads:** Launch with wholesale electronics distributors and industrial hardware suppliers via LinkedIn founder outreach and 14-day self-serve Growth trials via Stripe.
3. **Client Handover & SLA:** Every enterprise deployment includes `SECURITY.md`, automated RLS isolation verification (`npm test`), and CI/CD rollback workflows on Cloudflare Workers.
