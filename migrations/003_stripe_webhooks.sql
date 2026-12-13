-- Migration 003: Stripe Webhook Idempotency, Billing Status & Payment Intent Tracking
-- Compatible with Neon PostgreSQL 16+ and embedded PostgreSQL (PGlite)

ALTER TABLE companies
  ADD COLUMN IF NOT EXISTS billing_status TEXT NOT NULL DEFAULT 'active'
  CHECK (billing_status IN ('active', 'past_due', 'refunded', 'cancelled'));

ALTER TABLE companies
  ADD COLUMN IF NOT EXISTS last_payment_intent_id TEXT;

CREATE INDEX IF NOT EXISTS idx_companies_stripe_customer
  ON companies(stripe_customer_id)
  WHERE stripe_customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_companies_last_pi
  ON companies(last_payment_intent_id)
  WHERE last_payment_intent_id IS NOT NULL;

-- System-level deduplication & processing log for verified Stripe webhook deliveries.
-- Not granted to stockroom_app so tenant-scoped sessions cannot read cross-tenant webhook payloads.
CREATE TABLE IF NOT EXISTS stripe_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  org_id UUID REFERENCES companies(id) ON DELETE SET NULL,
  stripe_customer_id TEXT,
  payment_intent_id TEXT,
  charge_id TEXT,
  amount_cents INTEGER,
  currency TEXT,
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'processed', 'ignored')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stripe_webhook_events_org_created
  ON stripe_webhook_events(org_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stripe_webhook_events_pi
  ON stripe_webhook_events(payment_intent_id)
  WHERE payment_intent_id IS NOT NULL;
