# Stockroom AI — Security Model & Threat Controls

## 1. Threat Model & Mitigations

| Threat | Vector | Implemented Mitigation |
| :--- | :--- | :--- |
| **Cross-Tenant Data Leak (IDOR)** | Caller passes another company's `productId` or `poId`, or omits `WHERE org_id` | PostgreSQL `FORCE ROW LEVEL SECURITY` on all 9 tenant-scoped tables using `app.current_org_id`; non-superuser `stockroom_app` role used for every tenant transaction. Verified by `server/tests/rls-isolation.test.ts`. |
| **Privilege Escalation / Stale Claims** | User demoted or removed from a company while holding an active token | Every `/api/*` and `/mcp` call re-queries `company_memberships` (`status = 'active'`) and validates `role` (`owner`, `manager`, `staff`) before executing mutations. |
| **Prompt Injection via Supplier/Order Notes** | Malicious text stored in `products.description` or `purchase_orders.notes` instructing AI clients to exfiltrate data | Strict Zod schema validation (`max` lengths, stripped control characters), structured JSON output envelopes, and `readOnlyHint`/`destructiveHint` MCP tool annotations. |
| **Credential & Secret Exposure** | Secrets committed to Git or bundled into Vite client | Server-only `process.env` (`DATABASE_URL`, `STRIPE_SECRET_KEY`, `BETTER_AUTH_SECRET`); `.dev.vars` and `.env` excluded in `.gitignore`. |
| **Unbounded Tool Abuse / Cost Spike** | Excessive MCP calls from a tenant exhausting DB/compute | Per-company monthly MCP call quota checked on every tool invocation via `billing_usage_records`. |
| **Untracked Mutations** | Silent inventory edits or PO approvals without accountability | Every stock adjustment, product change, and PO transition writes an immutable `stock_movements` and/or `audit_logs` record attributed to `(org_id, actor_user_id, source)`. |
