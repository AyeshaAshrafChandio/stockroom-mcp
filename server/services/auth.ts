import bcrypt from 'bcryptjs';
import type { DbClient } from '../db/client.js';

export type MemberRole = 'owner' | 'manager' | 'staff';

export interface AuthContext {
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

const textEncoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function resolveAuthSecret(authSecret?: string): string {
  const secret = authSecret?.trim() || process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret) {
    throw new Error('BETTER_AUTH_SECRET environment variable is required');
  }
  return secret;
}

async function hashToken(rawToken: string, authSecret?: string): Promise<string> {
  const secret = resolveAuthSecret(authSecret);
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await globalThis.crypto.subtle.sign('HMAC', key, textEncoder.encode(rawToken));
  return bytesToHex(new Uint8Array(signature));
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'company';
  return `${base}-${randomHex(2)}`;
}

export async function createSession(db: DbClient, userId: string, companyId: string, authSecret?: string): Promise<string> {
  const rawToken = `stk_${randomHex(28)}`;
  const tokenHash = await hashToken(rawToken, authSecret);
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, company_id, expires_at)
     VALUES ($1, $2, $3, NOW() + INTERVAL '30 days')`,
    [tokenHash, userId, companyId],
  );
  return rawToken;
}

export async function revokeSession(db: DbClient, rawToken: string, authSecret?: string): Promise<void> {
  const tokenHash = await hashToken(rawToken, authSecret);
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
}

export async function resolveAuthContext(
  db: DbClient,
  rawToken: string | undefined,
  authSecret?: string,
): Promise<AuthContext | null> {
  if (!rawToken) return null;
  const token = rawToken.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;

  const tokenHash = await hashToken(token, authSecret);
  const res = await db.query<{
    user_id: string;
    company_id: string;
    role: MemberRole;
    email: string;
    full_name: string;
    company_name: string;
    company_slug: string;
    plan: 'starter' | 'growth' | 'enterprise';
    monthly_mcp_limit: number;
    sku_limit: number;
  }>(
    `SELECT s.user_id, s.company_id, m.role, u.email, u.full_name,
            c.name AS company_name, c.slug AS company_slug, c.plan,
            c.monthly_mcp_limit, c.sku_limit
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN companies c ON c.id = s.company_id
     JOIN company_memberships m ON m.user_id = s.user_id AND m.company_id = s.company_id
     WHERE s.token_hash = $1
       AND s.expires_at > NOW()
       AND m.status = 'active'
     LIMIT 1`,
    [tokenHash],
  );

  const row = res.rows[0];
  if (!row) return null;

  return {
    userId: row.user_id,
    orgId: row.company_id,
    role: row.role,
    email: row.email,
    fullName: row.full_name,
    companyName: row.company_name,
    companySlug: row.company_slug,
    plan: row.plan,
    monthlyMcpLimit: row.monthly_mcp_limit,
    skuLimit: row.sku_limit,
  };
}

export async function registerCompanyAccount(
  db: DbClient,
  input: { companyName: string; fullName: string; email: string; password: string },
  authSecret?: string,
): Promise<{ token: string; context: AuthContext }> {
  const secret = resolveAuthSecret(authSecret);
  const normalizedEmail = input.email.trim().toLowerCase();
  const existing = await db.query('SELECT id FROM users WHERE email = $1', [normalizedEmail]);
  if (existing.rows.length > 0) {
    throw new Error('An account with this email already exists');
  }

  const passwordHash = await bcrypt.hash(input.password, 10);
  const slug = slugify(input.companyName);

  const created = await db.withTransaction(async (tx) => {
    const compRes = await tx.query<{ id: string }>(
      `INSERT INTO companies (name, slug, plan, monthly_mcp_limit, sku_limit)
       VALUES ($1, $2, 'starter', 500, 100)
       RETURNING id`,
      [input.companyName.trim(), slug],
    );
    const companyId = compRes.rows[0].id;

    const userRes = await tx.query<{ id: string }>(
      `INSERT INTO users (email, full_name, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [normalizedEmail, input.fullName.trim(), passwordHash],
    );
    const userId = userRes.rows[0].id;

    await tx.query(
      `INSERT INTO company_memberships (company_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'active')`,
      [companyId, userId],
    );

    return { companyId, userId };
  });

  // Seed default category & billing period inside tenant RLS
  await db.withTenantTx(created.companyId, async (tx) => {
    await tx.query(
      `INSERT INTO categories (org_id, name, description)
       VALUES ($1, 'General Inventory', 'Default product category')`,
      [created.companyId],
    );
    await tx.query(
      `INSERT INTO billing_usage_records (org_id, period_month, mcp_tool_calls)
       VALUES ($1, $2, 0)`,
      [created.companyId, new Date().toISOString().slice(0, 7)],
    );
    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, 'web', 'company.registered', 'company', $3, $4::jsonb)`,
      [created.companyId, created.userId, created.companyId, JSON.stringify({ companyName: input.companyName.trim() })],
    );
  });

  const token = await createSession(db, created.userId, created.companyId, secret);
  const context = await resolveAuthContext(db, token, secret);
  if (!context) throw new Error('Failed to resolve new session');
  return { token, context };
}

export async function loginAccount(
  db: DbClient,
  input: { email: string; password: string },
  authSecret?: string,
): Promise<{ token: string; context: AuthContext }> {
  const secret = resolveAuthSecret(authSecret);
  const normalizedEmail = input.email.trim().toLowerCase();
  const userRes = await db.query<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE email = $1',
    [normalizedEmail],
  );
  const user = userRes.rows[0];
  if (!user) {
    throw new Error('Invalid email or password');
  }
  const ok = await bcrypt.compare(input.password, user.password_hash);
  if (!ok) {
    throw new Error('Invalid email or password');
  }

  const memRes = await db.query<{ company_id: string }>(
    `SELECT company_id FROM company_memberships
     WHERE user_id = $1 AND status = 'active'
     ORDER BY created_at ASC LIMIT 1`,
    [user.id],
  );
  const membership = memRes.rows[0];
  if (!membership) {
    throw new Error('Your company membership has been revoked');
  }

  const token = await createSession(db, user.id, membership.company_id, secret);
  const context = await resolveAuthContext(db, token, secret);
  if (!context) throw new Error('Failed to create session');
  return { token, context };
}

export async function listTeamMembers(db: DbClient, ctx: AuthContext) {
  const res = await db.query<{
    membership_id: string;
    user_id: string;
    email: string;
    full_name: string;
    role: MemberRole;
    status: 'active' | 'revoked';
    created_at: string;
  }>(
    `SELECT m.id AS membership_id, u.id AS user_id, u.email, u.full_name, m.role, m.status, m.created_at
     FROM company_memberships m
     JOIN users u ON u.id = m.user_id
     WHERE m.company_id = $1
     ORDER BY m.created_at ASC`,
    [ctx.orgId],
  );
  return res.rows;
}

export async function addTeamMember(
  db: DbClient,
  ctx: AuthContext,
  input: { email: string; fullName: string; role: MemberRole; password: string },
) {
  if (ctx.role !== 'owner' && ctx.role !== 'manager') {
    throw new Error('Only owners or managers can add team members');
  }
  if (input.role === 'owner' && ctx.role !== 'owner') {
    throw new Error('Only an owner can assign the owner role');
  }

  const email = input.email.trim().toLowerCase();
  const pwHash = await bcrypt.hash(input.password, 10);

  const member = await db.withTransaction(async (tx) => {
    let userId: string;
    const existing = await tx.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows[0]) {
      userId = existing.rows[0].id;
    } else {
      const inserted = await tx.query<{ id: string }>(
        'INSERT INTO users (email, full_name, password_hash) VALUES ($1, $2, $3) RETURNING id',
        [email, input.fullName.trim(), pwHash],
      );
      userId = inserted.rows[0].id;
    }

    await tx.query(
      `INSERT INTO company_memberships (company_id, user_id, role, status)
       VALUES ($1, $2, $3, 'active')
       ON CONFLICT (company_id, user_id)
       DO UPDATE SET role = EXCLUDED.role, status = 'active'`,
      [ctx.orgId, userId, input.role],
    );

    return { userId, email, fullName: input.fullName.trim(), role: input.role };
  });

  await db.withTenantTx(ctx.orgId, async (tx) => {
    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, 'web', 'team.member_added', 'membership', $3, $4::jsonb)`,
      [ctx.orgId, ctx.userId, member.userId, JSON.stringify({ email: member.email, role: member.role })],
    );
  });

  return member;
}

export async function updateTeamMember(
  db: DbClient,
  ctx: AuthContext,
  targetUserId: string,
  patch: { role?: MemberRole; status?: 'active' | 'revoked' },
) {
  if (ctx.role !== 'owner') {
    throw new Error('Only company owners can change roles or revoke access');
  }
  if (targetUserId === ctx.userId && patch.status === 'revoked') {
    throw new Error('Owners cannot revoke their own active membership');
  }

  await db.query(
    `UPDATE company_memberships
     SET role = COALESCE($3, role),
         status = COALESCE($4, status)
     WHERE company_id = $1 AND user_id = $2`,
    [ctx.orgId, targetUserId, patch.role ?? null, patch.status ?? null],
  );

  if (patch.status === 'revoked') {
    await db.query('DELETE FROM sessions WHERE company_id = $1 AND user_id = $2', [ctx.orgId, targetUserId]);
  }

  await db.withTenantTx(ctx.orgId, async (tx) => {
    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, 'web', 'team.member_updated', 'membership', $3, $4::jsonb)`,
      [ctx.orgId, ctx.userId, targetUserId, JSON.stringify(patch)],
    );
  });
}

export async function updateCompanySettings(
  db: DbClient,
  ctx: AuthContext,
  input: { name?: string; settings?: Record<string, unknown> },
) {
  if (ctx.role !== 'owner' && ctx.role !== 'manager') {
    throw new Error('Only owners or managers can update company settings');
  }
  const res = await db.query(
    `UPDATE companies
     SET name = COALESCE($2, name),
         settings = COALESCE($3::jsonb, settings),
         updated_at = NOW()
     WHERE id = $1
     RETURNING id, name, slug, plan, monthly_mcp_limit, sku_limit, settings`,
    [ctx.orgId, input.name?.trim() ?? null, input.settings ? JSON.stringify(input.settings) : null],
  );
  await db.withTenantTx(ctx.orgId, async (tx) => {
    await tx.query(
      `INSERT INTO audit_logs (org_id, actor_user_id, source, action, resource_type, resource_id, details)
       VALUES ($1, $2, 'web', 'company.settings_updated', 'company', $1, $3::jsonb)`,
      [ctx.orgId, ctx.userId, JSON.stringify(input)],
    );
  });
  return res.rows[0];
}
