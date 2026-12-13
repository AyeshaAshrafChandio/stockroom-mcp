import { z } from 'zod';
import type { DbClient, DbExecutor } from '../db/client.js';
import { PLANS, type PlanDefinition } from './plans.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_RE = /^[0-9a-f]+$/i;
const DEFAULT_TOLERANCE_SECONDS = 300;

export class StripeWebhookError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'StripeWebhookError';
    this.statusCode = statusCode;
  }
}

const stripeEventSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.string().min(1).max(160),
  created: z.number().optional(),
  livemode: z.boolean().optional(),
  data: z.object({
    object: z.record(z.string(), z.unknown()),
  }),
});

export interface StripeWebhookResult {
  received: true;
  duplicate: boolean;
  status: 'processed' | 'ignored' | 'duplicate';
  eventId: string;
  type: string;
  orgId?: string;
  action?: string;
  reason?: string;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !HEX_RE.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function parseStripeSignatureHeader(header: string): { timestamp: number; v1Signatures: string[] } {
  const parts = header.split(',').map((p) => p.trim()).filter(Boolean);
  let timestamp: number | null = null;
  const v1Signatures: string[] = [];

  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key === 't') {
      if (!/^\d+$/.test(val)) {
        throw new StripeWebhookError('Invalid Stripe-Signature timestamp', 400);
      }
      timestamp = Number(val);
    } else if (key === 'v1' && val) {
      v1Signatures.push(val);
    }
  }

  if (timestamp === null || !Number.isFinite(timestamp) || v1Signatures.length === 0) {
    throw new StripeWebhookError('Invalid Stripe-Signature header format', 400);
  }

  return { timestamp, v1Signatures };
}

/**
 * Verifies Stripe webhook signatures using Web Crypto HMAC-SHA256.
 * Fully compatible with Cloudflare Workers and Node.js without Node-only SDK hooks.
 */
export async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string,
  webhookSecret: string,
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
  nowEpochSeconds?: number,
): Promise<void> {
  if (!rawBody) {
    throw new StripeWebhookError('Empty webhook payload', 400);
  }
  const { timestamp, v1Signatures } = parseStripeSignatureHeader(signatureHeader);
  const currentSeconds = nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(currentSeconds - timestamp) > toleranceSeconds) {
    throw new StripeWebhookError('Stripe webhook timestamp outside tolerance window', 400);
  }

  const encoder = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(webhookSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signedPayload = `${timestamp}.${rawBody}`;
  const mac = await globalThis.crypto.subtle.sign('HMAC', key, encoder.encode(signedPayload));
  const expectedBytes = new Uint8Array(mac);

  let matched = false;
  for (const sigHex of v1Signatures) {
    const candidateBytes = hexToBytes(sigHex);
    if (candidateBytes && timingSafeEqualBytes(candidateBytes, expectedBytes)) {
      matched = true;
    }
  }

  if (!matched) {
    throw new StripeWebhookError('Stripe webhook signature verification failed', 400);
  }
}

function asStringId(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object' && 'id' in value) {
    const nested = (value as { id?: unknown }).id;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  return null;
}

function asInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null;
}

function asMetadata(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

function findPlan(planId: string | undefined): PlanDefinition | undefined {
  if (!planId) return undefined;
  return PLANS.find((p) => p.id === planId);
}

async function resolveCompanyId(
  tx: DbExecutor,
  hints: { metadataOrgId?: string; customerId: string | null; paymentIntentId: string | null },
): Promise<string | null> {
  if (hints.metadataOrgId && UUID_RE.test(hints.metadataOrgId)) {
    const res = await tx.query<{ id: string }>('SELECT id FROM companies WHERE id = $1 LIMIT 1', [hints.metadataOrgId]);
    if (res.rows[0]?.id) return res.rows[0].id;
  }
  if (hints.customerId) {
    const res = await tx.query<{ id: string }>('SELECT id FROM companies WHERE stripe_customer_id = $1 LIMIT 1', [
      hints.customerId,
    ]);
    if (res.rows[0]?.id) return res.rows[0].id;
  }
  if (hints.paymentIntentId) {
    const res = await tx.query<{ id: string }>('SELECT id FROM companies WHERE last_payment_intent_id = $1 LIMIT 1', [
      hints.paymentIntentId,
    ]);
    if (res.rows[0]?.id) return res.rows[0].id;

    const eventRes = await tx.query<{ org_id: string | null }>(
      `SELECT org_id FROM stripe_webhook_events
       WHERE payment_intent_id = $1 AND org_id IS NOT NULL
       ORDER BY created_at DESC LIMIT 1`,
      [hints.paymentIntentId],
    );
    if (eventRes.rows[0]?.org_id) return eventRes.rows[0].org_id;
  }
  return null;
}

const HANDLED_TYPES = new Set([
  'checkout.session.completed',
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'charge.refunded',
]);

export async function processVerifiedStripeWebhook(
  db: DbClient,
  rawBody: string | Buffer | Uint8Array,
  signatureHeader: string | undefined,
  webhookSecret: string | undefined,
  options?: { toleranceSeconds?: number; nowEpochSeconds?: number },
): Promise<StripeWebhookResult> {
  const secret = webhookSecret?.trim();
  if (!secret) {
    throw new StripeWebhookError('Stripe webhook verification secret is not configured', 500);
  }
  const sig = signatureHeader?.trim();
  if (!sig) {
    throw new StripeWebhookError('Missing Stripe-Signature header', 400);
  }

  const bodyText =
    typeof rawBody === 'string' ? rawBody : new TextDecoder().decode(rawBody);

  await verifyStripeSignature(
    bodyText,
    sig,
    secret,
    options?.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS,
    options?.nowEpochSeconds,
  );

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(bodyText);
  } catch {
    throw new StripeWebhookError('Malformed JSON webhook payload', 400);
  }

  const parsed = stripeEventSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new StripeWebhookError('Invalid Stripe webhook event structure', 400);
  }
  const event = parsed.data;
  const obj = event.data.object;
  const metadata = asMetadata(obj.metadata);
  const periodMonth = new Date().toISOString().slice(0, 7);

  return db.withTransaction(async (tx) => {
    // 1. Atomic duplicate-event prevention
    const claimed = await tx.query<{ event_id: string }>(
      `INSERT INTO stripe_webhook_events (event_id, event_type, status, payload)
       VALUES ($1, $2, 'processing', $3::jsonb)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [event.id, event.type, JSON.stringify({ id: event.id, type: event.type, created: event.created ?? null })],
    );

    if (claimed.rowCount === 0) {
      return {
        received: true,
        duplicate: true,
        status: 'duplicate',
        eventId: event.id,
        type: event.type,
      };
    }

    if (!HANDLED_TYPES.has(event.type)) {
      await tx.query(
        `UPDATE stripe_webhook_events SET status = 'ignored', processed_at = NOW() WHERE event_id = $1`,
        [event.id],
      );
      return {
        received: true,
        duplicate: false,
        status: 'ignored',
        eventId: event.id,
        type: event.type,
        reason: 'Unhandled event type',
      };
    }

    const customerId = asStringId(obj.customer);
    const subscriptionId = asStringId(obj.subscription);
    const paymentIntentId =
      event.type === 'payment_intent.succeeded' || event.type === 'payment_intent.payment_failed'
        ? asStringId(obj.id)
        : asStringId(obj.payment_intent);
    const chargeId = event.type === 'charge.refunded' ? asStringId(obj.id) : null;
    const currency = typeof obj.currency === 'string' ? obj.currency.toLowerCase() : null;
    const amountCents =
      event.type === 'checkout.session.completed'
        ? asInt(obj.amount_total)
        : event.type === 'charge.refunded'
          ? asInt(obj.amount_refunded) ?? asInt(obj.amount)
          : asInt(obj.amount_received) ?? asInt(obj.amount);

    const orgId = await resolveCompanyId(tx, {
      metadataOrgId: metadata.orgId,
      customerId,
      paymentIntentId,
    });

    if (!orgId) {
      await tx.query(
        `UPDATE stripe_webhook_events
         SET stripe_customer_id = $2,
             payment_intent_id = $3,
             charge_id = $4,
             amount_cents = $5,
             currency = $6,
             status = 'ignored',
             processed_at = NOW()
         WHERE event_id = $1`,
        [event.id, customerId, paymentIntentId, chargeId, amountCents, currency],
      );
      return {
        received: true,
        duplicate: false,
        status: 'ignored',
        eventId: event.id,
        type: event.type,
        reason: 'No matching company tenant found for event',
      };
    }

    let auditAction = '';
    let resourceType = 'company';
    let resourceId = orgId;
    let auditDetails: Record<string, unknown> = {
      stripeEventId: event.id,
      stripeEventType: event.type,
      amountCents,
      currency,
    };

    if (event.type === 'checkout.session.completed') {
      const targetPlan = findPlan(metadata.targetPlan);
      await tx.query(
        `UPDATE companies
         SET plan = COALESCE($2, plan),
             monthly_mcp_limit = COALESCE($3, monthly_mcp_limit),
             sku_limit = COALESCE($4, sku_limit),
             stripe_customer_id = COALESCE($5, stripe_customer_id),
             stripe_subscription_id = COALESCE($6, stripe_subscription_id),
             last_payment_intent_id = COALESCE($7, last_payment_intent_id),
             billing_status = 'active',
             updated_at = NOW()
         WHERE id = $1`,
        [
          orgId,
          targetPlan?.id ?? null,
          targetPlan?.monthlyMcpLimit ?? null,
          targetPlan?.skuLimit ?? null,
          customerId,
          subscriptionId,
          paymentIntentId,
        ],
      );
      auditAction = 'billing.checkout_completed';
      resourceType = 'checkout_session';
      resourceId = asStringId(obj.id) || orgId;
      auditDetails = {
        ...auditDetails,
        plan: targetPlan?.id ?? null,
        paymentStatus: typeof obj.payment_status === 'string' ? obj.payment_status : null,
        stripeCustomerId: customerId,
        stripeSubscriptionId: subscriptionId,
      };
    } else if (event.type === 'payment_intent.succeeded') {
      const targetPlan = findPlan(metadata.targetPlan);
      await tx.query(
        `UPDATE companies
         SET plan = COALESCE($2, plan),
             monthly_mcp_limit = COALESCE($3, monthly_mcp_limit),
             sku_limit = COALESCE($4, sku_limit),
             stripe_customer_id = COALESCE($5, stripe_customer_id),
             last_payment_intent_id = COALESCE($6, last_payment_intent_id),
             billing_status = 'active',
             updated_at = NOW()
         WHERE id = $1`,
        [
          orgId,
          targetPlan?.id ?? null,
          targetPlan?.monthlyMcpLimit ?? null,
          targetPlan?.skuLimit ?? null,
          customerId,
          paymentIntentId,
        ],
      );
      auditAction = 'billing.payment_succeeded';
      resourceType = 'payment_intent';
      resourceId = paymentIntentId || orgId;
      auditDetails = {
        ...auditDetails,
        plan: targetPlan?.id ?? null,
        paymentIntentId,
      };
    } else if (event.type === 'payment_intent.payment_failed') {
      const lastErr =
        obj.last_payment_error && typeof obj.last_payment_error === 'object'
          ? (obj.last_payment_error as { code?: unknown; message?: unknown })
          : undefined;
      await tx.query(
        `UPDATE companies
         SET billing_status = 'past_due',
             stripe_customer_id = COALESCE($2, stripe_customer_id),
             last_payment_intent_id = COALESCE($3, last_payment_intent_id),
             updated_at = NOW()
         WHERE id = $1`,
        [orgId, customerId, paymentIntentId],
      );
      auditAction = 'billing.payment_failed';
      resourceType = 'payment_intent';
      resourceId = paymentIntentId || orgId;
      auditDetails = {
        ...auditDetails,
        paymentIntentId,
        failureCode: typeof lastErr?.code === 'string' ? lastErr.code : null,
        failureMessage: typeof lastErr?.message === 'string' ? lastErr.message.slice(0, 240) : null,
      };
    } else if (event.type === 'charge.refunded') {
      const totalAmount = asInt(obj.amount) ?? 0;
      const refundedAmount = asInt(obj.amount_refunded) ?? 0;
      const isFullRefund = obj.refunded === true || (totalAmount > 0 && refundedAmount >= totalAmount);

      if (isFullRefund) {
        const starter = findPlan('starter')!;
        await tx.query(
          `UPDATE companies
           SET plan = $2,
               monthly_mcp_limit = $3,
               sku_limit = $4,
               billing_status = 'refunded',
               updated_at = NOW()
           WHERE id = $1`,
          [orgId, starter.id, starter.monthlyMcpLimit, starter.skuLimit],
        );
      } else {
        await tx.query('UPDATE companies SET updated_at = NOW() WHERE id = $1', [orgId]);
      }

      auditAction = 'billing.charge_refunded';
      resourceType = 'charge';
      resourceId = chargeId || orgId;
      auditDetails = {
        ...auditDetails,
        chargeId,
        paymentIntentId,
        totalAmountCents: totalAmount,
        refundedAmountCents: refundedAmount,
        fullRefund: isFullRefund,
      };
    }

    await tx.query(
      `UPDATE stripe_webhook_events
       SET org_id = $2,
           stripe_customer_id = $3,
           payment_intent_id = $4,
           charge_id = $5,
           amount_cents = $6,
           currency = $7,
           status = 'processed',
           processed_at = NOW()
       WHERE event_id = $1`,
      [event.id, orgId, customerId, paymentIntentId, chargeId, amountCents, currency],
    );

    // Enforce tenant RLS context before inserting into RLS-forced tenant tables
    const roleCheck = await tx.query<{ is_privileged: boolean; can_set_role: boolean }>(
      `SELECT (r.rolsuper OR r.rolbypassrls) AS is_privileged,
              COALESCE((SELECT pg_has_role(current_user, 'stockroom_app', 'MEMBER')), FALSE) AS can_set_role
       FROM pg_roles r WHERE r.rolname = current_user LIMIT 1`,
    );
    const rc = roleCheck.rows[0];
    if (rc?.can_set_role) {
      await tx.query('SET LOCAL ROLE stockroom_app');
    } else if (!rc || rc.is_privileged) {
      throw new Error('Database role has BYPASSRLS/SUPERUSER and cannot assume stockroom_app');
    }
    await tx.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);

    await tx.query(
      `INSERT INTO billing_usage_records (org_id, period_month, mcp_tool_calls, stripe_event_id, updated_at)
       VALUES ($1, $2, 0, $3, NOW())
       ON CONFLICT (org_id, period_month)
       DO UPDATE SET stripe_event_id = EXCLUDED.stripe_event_id, updated_at = NOW()`,
      [orgId, periodMonth, event.id],
    );

    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, NULL, 'stripe', $2, $3, $4, $5::jsonb)`,
      [orgId, auditAction, resourceType, resourceId, JSON.stringify(auditDetails)],
    );

    return {
      received: true,
      duplicate: false,
      status: 'processed',
      eventId: event.id,
      type: event.type,
      orgId,
      action: auditAction,
    };
  });
}
