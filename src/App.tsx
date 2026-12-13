/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Building2,
  ClipboardList,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Settings,
  Terminal,
  Truck,
  X,
} from 'lucide-react';
import { apiFetch, getStoredToken, setStoredToken } from './api/client';
import { AuthScreen } from './components/AuthScreen';
import { McpConsoleView } from './components/McpConsoleView';
import { OverviewView } from './components/OverviewView';
import { ProductsView } from './components/ProductsView';
import { PurchaseOrdersView } from './components/PurchaseOrdersView';
import { SettingsBillingView } from './components/SettingsBillingView';
import { SuppliersAndMovementsView } from './components/SuppliersAndMovementsView';
import type { AuthContextDto, OverviewDto } from './types';

type NavTab =
  | 'overview'
  | 'products'
  | 'alerts'
  | 'orders'
  | 'suppliers'
  | 'movements'
  | 'mcp'
  | 'settings';

export default function App() {
  const [auth, setAuth] = useState<AuthContextDto | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [overview, setOverview] = useState<OverviewDto | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  async function refreshSessionAndOverview() {
    const token = getStoredToken();
    if (!token) {
      setCheckingSession(false);
      return;
    }
    try {
      const me = await apiFetch<{ context: AuthContextDto }>('/api/auth/me');
      setAuth(me.context);
      setOverviewLoading(true);
      const ov = await apiFetch<OverviewDto>('/api/dashboard/overview');
      setOverview(ov);
    } catch {
      setStoredToken(null);
      setAuth(null);
    } finally {
      setCheckingSession(false);
      setOverviewLoading(false);
    }
  }

  async function refreshOverview() {
    if (!auth) return;
    setOverviewLoading(true);
    try {
      const [me, ov] = await Promise.all([
        apiFetch<{ context: AuthContextDto }>('/api/auth/me'),
        apiFetch<OverviewDto>('/api/dashboard/overview'),
      ]);
      setAuth(me.context);
      setOverview(ov);
    } finally {
      setOverviewLoading(false);
    }
  }

  useEffect(() => {
    refreshSessionAndOverview();
  }, []);

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout transport error
    }
    setStoredToken(null);
    setAuth(null);
    setOverview(null);
    setActiveTab('overview');
  }

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        Verifying workspace session…
      </div>
    );
  }

  if (!auth) {
    return (
      <AuthScreen
        onAuthenticated={(ctx) => {
          setAuth(ctx);
          setActiveTab('overview');
          setTimeout(() => {
            apiFetch<OverviewDto>('/api/dashboard/overview').then(setOverview).catch(() => {});
          }, 0);
        }}
      />
    );
  }

  const navItems: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'products', label: 'Products & SKUs', icon: Package },
    { id: 'alerts', label: 'Low-Stock Alerts', icon: AlertTriangle },
    { id: 'orders', label: 'Purchase Orders', icon: ClipboardList },
    { id: 'suppliers', label: 'Suppliers', icon: Truck },
    { id: 'movements', label: 'Stock Movements', icon: ArrowLeftRight },
    { id: 'mcp', label: 'MCP Server & Apps', icon: Terminal },
    { id: 'settings', label: 'Billing & Team', icon: Settings },
  ];

  const currentLabel = navItems.find((n) => n.id === activeTab)?.label || 'Overview';

  function selectTab(tab: NavTab) {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-white border-r border-slate-200 justify-between">
        <div>
          <div className="h-16 px-5 flex items-center border-b border-slate-200">
            <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
              Stockroom AI
            </span>
          </div>

          <div className="px-4 py-4 border-b border-slate-100">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 truncate">
              <Building2 className="w-4 h-4 text-teal-700 shrink-0" />
              <span className="truncate">{auth.companyName}</span>
            </div>
            <div className="mt-1 text-xs text-slate-500 truncate">
              {auth.fullName} · {auth.role} · {auth.plan}
            </div>
          </div>

          <nav aria-label="Primary Sidebar" className="p-3 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTab(item.id)}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-teal-50 text-teal-900'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-teal-700' : 'text-slate-400'}`} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-slate-200">
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium text-slate-600 hover:text-red-700 hover:bg-red-50 transition-colors"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-72 max-w-full bg-white h-full flex flex-col justify-between p-4 z-10 border-r border-slate-200">
            <div>
              <div className="flex items-center justify-between pb-4 border-b border-slate-200">
                <span className="text-lg font-bold text-slate-900">Stockroom AI</span>
                <button type="button" onClick={() => setMobileMenuOpen(false)} aria-label="Close navigation menu" className="p-1 text-slate-500">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="py-3 border-b border-slate-100 text-xs text-slate-600">
                <div className="font-semibold text-slate-900">{auth.companyName}</div>
                <div>{auth.fullName} · {auth.role}</div>
              </div>
              <nav aria-label="Mobile Navigation" className="mt-3 space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => selectTab(item.id)}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium ${
                        active ? 'bg-teal-50 text-teal-900' : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-red-700"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </aside>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-lg border border-slate-200 text-slate-700"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-sm text-slate-500 truncate">
              <span>{auth.companyName}</span>
              <span aria-hidden="true" className="mx-2 text-slate-300">/</span>
              <span className="font-semibold text-slate-900">{currentLabel}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => selectTab(activeTab === 'mcp' ? 'orders' : 'mcp')}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-teal-700 hover:bg-teal-800 text-white whitespace-nowrap shrink-0 transition-colors"
          >
            {activeTab === 'mcp' ? 'Purchase Orders' : 'Open MCP Console'}
          </button>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'overview' && (
            <OverviewView
              overview={overview}
              loading={overviewLoading}
              onRefresh={refreshOverview}
              onNavigate={(tab) => selectTab(tab)}
            />
          )}
          {activeTab === 'products' && (
            <ProductsView auth={auth} initialStockFilter="all" onMutated={refreshOverview} />
          )}
          {activeTab === 'alerts' && (
            <ProductsView auth={auth} initialStockFilter="low_stock" onMutated={refreshOverview} />
          )}
          {activeTab === 'orders' && (
            <PurchaseOrdersView auth={auth} onMutated={refreshOverview} />
          )}
          {activeTab === 'suppliers' && (
            <SuppliersAndMovementsView auth={auth} mode="suppliers" />
          )}
          {activeTab === 'movements' && (
            <SuppliersAndMovementsView auth={auth} mode="movements" />
          )}
          {activeTab === 'mcp' && (
            <McpConsoleView auth={auth} onMutated={refreshOverview} />
          )}
          {activeTab === 'settings' && (
            <SettingsBillingView auth={auth} overview={overview} onRefresh={refreshOverview} />
          )}
        </main>
      </div>
    </div>
  );
}
