import React, { useEffect, useState } from 'react';
import { CreditCard, Shield, UserPlus, Users } from 'lucide-react';
import { apiFetch } from '../api/client';
import type { AuthContextDto, BillingSummaryDto, MemberRole, OverviewDto, TeamMemberDto } from '../types';

interface SettingsBillingViewProps {
  auth: AuthContextDto;
  overview: OverviewDto | null;
  onRefresh: () => void;
}

export const SettingsBillingView: React.FC<SettingsBillingViewProps> = ({ auth, overview, onRefresh }) => {
  const [billing, setBilling] = useState<BillingSummaryDto | null>(null);
  const [members, setMembers] = useState<TeamMemberDto[]>([]);
  const [companyName, setCompanyName] = useState(auth.companyName);
  const [threshold, setThreshold] = useState(
    String(overview?.company.settings?.lowStockDefaultThreshold ?? 15),
  );
  const [requirePoApproval, setRequirePoApproval] = useState(
    Boolean(overview?.company.settings?.requirePoApproval ?? true),
  );

  // Add member form
  const [memberEmail, setMemberEmail] = useState('');
  const [memberName, setMemberName] = useState('');
  const [memberRole, setMemberRole] = useState<MemberRole>('staff');
  const [memberPassword, setMemberPassword] = useState('StockroomMember!26');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isOwner = auth.role === 'owner';
  const canManage = auth.role === 'owner' || auth.role === 'manager';

  async function loadAll() {
    setError(null);
    try {
      const [billRes, teamRes] = await Promise.all([
        apiFetch<BillingSummaryDto>('/api/billing/summary'),
        apiFetch<{ members: TeamMemberDto[] }>('/api/team'),
      ]);
      setBilling(billRes);
      setMembers(teamRes.members);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handlePlanSelect(targetPlan: 'starter' | 'growth' | 'enterprise') {
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      const res = await apiFetch<{ mode: string; checkoutUrl?: string; plan?: string }>(
        '/api/billing/checkout',
        {
          method: 'POST',
          body: JSON.stringify({ targetPlan }),
        },
      );
      if (res.mode === 'stripe_test_checkout' && res.checkoutUrl) {
        window.location.href = res.checkoutUrl;
        return;
      }
      setNotice(`Plan updated to ${targetPlan.toUpperCase()} in Stripe test mode.`);
      await loadAll();
      onRefresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      await apiFetch('/api/team', {
        method: 'POST',
        body: JSON.stringify({
          email: memberEmail.trim(),
          fullName: memberName.trim(),
          role: memberRole,
          password: memberPassword,
        }),
      });
      setMemberEmail('');
      setMemberName('');
      setNotice('Team member added with tenant-scoped membership.');
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdateMember(userId: string, patch: { role?: MemberRole; status?: 'active' | 'revoked' }) {
    setError(null);
    try {
      await apiFetch(`/api/team/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      await apiFetch('/api/company/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          name: companyName.trim(),
          settings: {
            currency: 'USD',
            lowStockDefaultThreshold: Number(threshold),
            requirePoApproval,
          },
        }),
      });
      setNotice('Company settings saved.');
      onRefresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {/* Usage & Stripe Billing */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-teal-700" />
              Subscription Plan &amp; Monthly Usage
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Billing period {billing?.periodMonth || 'Current'} ·{' '}
              {billing?.stripeTestModeConfigured ? 'Stripe Test Checkout Live' : 'Stripe Test-Mode Local Checkout'}
            </p>
          </div>
          <div className="text-xs font-mono text-slate-700">
            Active Plan: <strong className="uppercase">{billing?.currentPlan || auth.plan}</strong>
            {billing?.billingStatus ? (
              <span className="ml-2 text-slate-500">({billing.billingStatus})</span>
            ) : null}
          </div>
        </div>

        {billing && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
                <div className="flex justify-between text-xs font-medium text-slate-700">
                  <span>MCP Tool Calls ({billing.periodMonth})</span>
                  <span className="font-mono tabular-nums">
                    {billing.mcpCallsUsed.toLocaleString()} / {billing.monthlyMcpLimit.toLocaleString()}
                  </span>
                </div>
                <div className="mt-2 h-2 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-teal-600 rounded-full"
                    style={{ width: `${Math.min(100, Math.round((billing.mcpCallsUsed / Math.max(1, billing.monthlyMcpLimit)) * 100))}%` }}
                  />
                </div>
              </div>

              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
                <div className="flex justify-between text-xs font-medium text-slate-700">
                  <span>Active Catalog SKUs</span>
                  <span className="font-mono tabular-nums">
                    {billing.skusUsed.toLocaleString()} / {billing.skuLimit.toLocaleString()}
                  </span>
                </div>
                <div className="mt-2 h-2 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-teal-600 rounded-full"
                    style={{ width: `${Math.min(100, Math.round((billing.skusUsed / Math.max(1, billing.skuLimit)) * 100))}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {billing.plans.map((p) => {
                const isCurrent = p.id === billing.currentPlan;
                return (
                  <div
                    key={p.id}
                    className={`rounded-xl border p-5 flex flex-col justify-between ${
                      isCurrent ? 'border-teal-600 bg-teal-50/30' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div>
                      <div className="text-xs text-slate-500">{p.audience}</div>
                      <div className="mt-1 flex items-baseline justify-between">
                        <h3 className="text-base font-bold text-slate-900">{p.name}</h3>
                        <span className="text-xl font-bold font-mono tabular-nums text-slate-900">
                          ${p.priceMonthlyUsd}<span className="text-xs font-normal text-slate-500">/mo</span>
                        </span>
                      </div>
                      <dl className="mt-4 space-y-2 text-xs text-slate-600 border-t border-slate-100 pt-3">
                        <div className="flex justify-between">
                          <dt>MCP tool calls</dt>
                          <dd className="font-mono tabular-nums font-medium text-slate-900">{p.monthlyMcpLimit.toLocaleString()}/mo</dd>
                        </div>
                        <div className="flex justify-between">
                          <dt>Active SKUs</dt>
                          <dd className="font-mono tabular-nums font-medium text-slate-900">{p.skuLimit.toLocaleString()}</dd>
                        </div>
                        <div className="flex justify-between">
                          <dt>Team seats</dt>
                          <dd className="font-mono tabular-nums font-medium text-slate-900">{p.teamLimit}</dd>
                        </div>
                        <div className="pt-1 text-slate-500">{p.rlsMode}</div>
                      </dl>
                    </div>

                    <button
                      type="button"
                      disabled={isCurrent || !isOwner || saving}
                      onClick={() => handlePlanSelect(p.id)}
                      className={`mt-5 w-full py-2 px-3 rounded-lg text-xs font-semibold transition-colors ${
                        isCurrent
                          ? 'bg-slate-200 text-slate-600 cursor-default'
                          : 'bg-teal-700 hover:bg-teal-800 text-white disabled:opacity-50'
                      }`}
                    >
                      {isCurrent ? 'Current Plan' : isOwner ? `Switch to ${p.name}` : 'Owner Required'}
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Team Management & Company Settings */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-teal-700" />
              Team Members &amp; Roles
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">Memberships are re-verified against PostgreSQL on every API and MCP call</p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-2 pr-3 font-medium">Member</th>
                  <th className="py-2 px-3 font-medium">Role</th>
                  <th className="py-2 px-3 font-medium">Status</th>
                  <th className="py-2 pl-3 font-medium text-right">Access</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {members.map((m) => (
                  <tr key={m.membership_id}>
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-slate-900">{m.full_name}</div>
                      <div className="text-xs font-mono text-slate-500">{m.email}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      {isOwner && m.user_id !== auth.userId ? (
                        <select
                          aria-label={`Role for ${m.full_name}`}
                          value={m.role}
                          onChange={(e) => handleUpdateMember(m.user_id, { role: e.target.value as MemberRole })}
                          className="px-2 py-1 text-xs rounded border border-slate-300 bg-white"
                        >
                          <option value="staff">staff</option>
                          <option value="manager">manager</option>
                          <option value="owner">owner</option>
                        </select>
                      ) : (
                        <span className="text-xs font-mono uppercase text-slate-700">{m.role}</span>
                      )}
                    </td>
                    <td className={`py-2.5 px-3 text-xs font-semibold ${m.status === 'active' ? 'text-emerald-700' : 'text-red-700'}`}>
                      {m.status}
                    </td>
                    <td className="py-2.5 pl-3 text-right">
                      {isOwner && m.user_id !== auth.userId && (
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateMember(m.user_id, { status: m.status === 'active' ? 'revoked' : 'active' })
                          }
                          className="text-xs font-semibold text-slate-700 hover:text-red-700"
                        >
                          {m.status === 'active' ? 'Revoke' : 'Restore'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {canManage && (
            <form onSubmit={handleAddMember} className="border-t border-slate-100 pt-4 space-y-3">
              <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                <UserPlus className="w-3.5 h-3.5 text-teal-700" />
                Provision Team Account
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  placeholder="Full name"
                  value={memberName}
                  onChange={(e) => setMemberName(e.target.value)}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-300"
                />
                <input
                  type="email"
                  required
                  placeholder="Work email"
                  value={memberEmail}
                  onChange={(e) => setMemberEmail(e.target.value)}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-300"
                />
                <select
                  value={memberRole}
                  onChange={(e) => setMemberRole(e.target.value as MemberRole)}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white"
                >
                  <option value="staff">Staff (view &amp; stock adjust)</option>
                  <option value="manager">Manager (catalog &amp; PO approvals)</option>
                  {isOwner && <option value="owner">Owner (full admin &amp; billing)</option>}
                </select>
                <input
                  type="password"
                  required
                  minLength={8}
                  placeholder="Initial password"
                  value={memberPassword}
                  onChange={(e) => setMemberPassword(e.target.value)}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-300"
                />
              </div>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-teal-700 hover:bg-teal-800 text-white"
              >
                Add Team Member
              </button>
            </form>
          )}
        </section>

        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Shield className="w-4 h-4 text-teal-700" />
              Company Settings
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">Tenant identifier: <span className="font-mono">{auth.companySlug}</span></p>
          </div>

          <form onSubmit={handleSaveSettings} className="space-y-4">
            <div>
              <label htmlFor="set-name" className="block text-xs font-medium text-slate-700 mb-1">Company Name</label>
              <input
                id="set-name"
                type="text"
                required
                disabled={!canManage}
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 disabled:bg-slate-50"
              />
            </div>
            <div>
              <label htmlFor="set-thresh" className="block text-xs font-medium text-slate-700 mb-1">
                Default Low-Stock Threshold (Units)
              </label>
              <input
                id="set-thresh"
                type="number"
                min="1"
                disabled={!canManage}
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 font-mono disabled:bg-slate-50"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canManage}
                checked={requirePoApproval}
                onChange={(e) => setRequirePoApproval(e.target.checked)}
                className="rounded border-slate-300 text-teal-700"
              />
              Require manager or owner approval before receiving purchase orders
            </label>
            {canManage && (
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white"
              >
                Save Company Settings
              </button>
            )}
          </form>
        </section>
      </div>
    </div>
  );
};
