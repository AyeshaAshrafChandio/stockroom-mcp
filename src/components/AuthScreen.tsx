import React, { useState } from 'react';
import { Building2, Lock, ShieldCheck } from 'lucide-react';
import { apiFetch, setStoredToken } from '../api/client';
import type { AuthContextDto } from '../types';

interface AuthScreenProps {
  onAuthenticated: (ctx: AuthContextDto) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [companyName, setCompanyName] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('amina@crescentdist.com');
  const [password, setPassword] = useState('StockroomDemo!2026');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const body =
        mode === 'login'
          ? { email, password }
          : { companyName, fullName, email, password };
      const res = await apiFetch<{ token: string; context: AuthContextDto }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setStoredToken(res.token);
      onAuthenticated(res.context);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function fillTenant(tenantEmail: string) {
    setMode('login');
    setEmail(tenantEmail);
    setPassword('StockroomDemo!2026');
    setError(null);
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-10 px-4 sm:px-6 lg:px-8">
      <div className="max-w-5xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        <div className="lg:col-span-6 flex flex-col justify-between bg-slate-900 text-slate-100 rounded-xl p-8 border border-slate-800">
          <div>
            <div className="text-sm font-medium text-teal-400 tracking-tight">
              Panaversity FDE Hackathon · CCDV-F Part I
            </div>
            <h1 className="mt-3 text-3xl font-bold tracking-tight text-white">
              Stockroom AI Operations &amp; Remote MCP Platform
            </h1>
            <p className="mt-3 text-sm text-slate-300 leading-relaxed">
              Multi-tenant inventory, supplier purchasing, and interactive MCP Apps powered by PostgreSQL Row-Level Security and the official Model Context Protocol SDK.
            </p>

            <div className="mt-8 space-y-4 border-t border-slate-800 pt-6">
              <div className="flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-teal-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-semibold text-white">Enforced PostgreSQL Row-Level Security</div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Every query executes inside a tenant-bound transaction using <span className="font-mono text-slate-300">app.current_org_id</span>.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Building2 className="w-5 h-5 text-teal-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-semibold text-white">Claude &amp; ChatGPT Remote MCP Ready</div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Exposes 10 validated tools, OAuth 2.1 discovery, and 5 interactive <span className="font-mono text-slate-300">ui://</span> MCP App widgets with plain-tool fallback.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-8 border-t border-slate-800 pt-6">
            <div className="text-xs font-medium text-slate-400 mb-3">
              Verify Multi-Tenant Isolation with Pre-Seeded Companies
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => fillTenant('amina@crescentdist.com')}
                className="text-left p-3 rounded-lg border border-slate-700 bg-slate-800/60 hover:bg-slate-800 transition-colors"
              >
                <div className="text-xs font-semibold text-white">Crescent Distributors Ltd</div>
                <div className="text-xs text-slate-400 mt-0.5 font-mono truncate">amina@crescentdist.com</div>
              </button>
              <button
                type="button"
                onClick={() => fillTenant('omar@atlashardware.com')}
                className="text-left p-3 rounded-lg border border-slate-700 bg-slate-800/60 hover:bg-slate-800 transition-colors"
              >
                <div className="text-xs font-semibold text-white">Atlas Hardware Supply</div>
                <div className="text-xs text-slate-400 mt-0.5 font-mono truncate">omar@atlashardware.com</div>
              </button>
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white rounded-xl border border-slate-200 p-8 flex flex-col justify-center">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg mb-6 w-fit">
            <button
              type="button"
              onClick={() => { setMode('login'); setError(null); }}
              className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => { setMode('register'); setEmail(''); setPassword(''); setError(null); }}
              className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'register' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Register Company
            </button>
          </div>

          <h2 className="text-xl font-bold text-slate-900">
            {mode === 'login' ? 'Sign in to your company workspace' : 'Create a new tenant company'}
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            {mode === 'login'
              ? 'Access your isolated inventory ledger, suppliers, and MCP server.'
              : 'Provision a fresh company workspace with isolated PostgreSQL RLS storage.'}
          </p>

          {error && (
            <div role="alert" className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {mode === 'register' && (
              <>
                <div>
                  <label htmlFor="auth-company" className="block text-sm font-medium text-slate-700 mb-1">
                    Company Name
                  </label>
                  <input
                    id="auth-company"
                    type="text"
                    required
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="e.g. Indus Valley Logistics"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-teal-600 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label htmlFor="auth-fullname" className="block text-sm font-medium text-slate-700 mb-1">
                    Full Name
                  </label>
                  <input
                    id="auth-fullname"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Zara Ahmed"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-teal-600 focus:border-teal-600"
                  />
                </div>
              </>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-sm font-medium text-slate-700 mb-1">
                Work Email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-teal-600 focus:border-teal-600"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-sm font-medium text-slate-700 mb-1">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-teal-600 focus:border-teal-600"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-semibold transition-colors disabled:opacity-60"
            >
              <Lock className="w-4 h-4" />
              {loading ? 'Authenticating…' : mode === 'login' ? 'Sign In to Workspace' : 'Create Company Workspace'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
