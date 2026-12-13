import React, { useState } from 'react';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, PackageCheck } from 'lucide-react';
import { apiFetch, formatMoney } from '../api/client';
import type { OverviewDto } from '../types';

interface OverviewViewProps {
  overview: OverviewDto | null;
  loading: boolean;
  onRefresh: () => void;
  onNavigate: (tab: 'products' | 'alerts' | 'orders' | 'mcp') => void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  overview,
  loading,
  onRefresh,
  onNavigate,
}) => {
  const [restockingSku, setRestockingSku] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  if (loading && !overview) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
        Unable to load company overview.
      </div>
    );
  }

  const { kpis, categoryBreakdown, lowStockItems, recentMovements, company } = overview;
  const maxCategoryCost = Math.max(1, ...categoryBreakdown.map((c) => c.costCents));
  const grossMarginPct =
    kpis.inventoryRetailCents > 0
      ? Math.round(((kpis.inventoryRetailCents - kpis.inventoryCostCents) / kpis.inventoryRetailCents) * 100)
      : 0;

  async function quickRestock(sku: string, qty: number) {
    setBannerError(null);
    setRestockingSku(sku);
    try {
      await apiFetch('/api/inventory/adjust', {
        method: 'POST',
        body: JSON.stringify({
          sku,
          delta: qty,
          reason: 'Quick replenishment from overview low-stock queue',
          referenceType: 'manual',
        }),
      });
      onRefresh();
    } catch (err) {
      setBannerError((err as Error).message);
    } finally {
      setRestockingSku(null);
    }
  }

  return (
    <div className="space-y-6">
      {bannerError && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
          {bannerError}
        </div>
      )}

      {/* 4-column KPI strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Inventory Cost Valuation</div>
          <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {formatMoney(kpis.inventoryCostCents)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            Retail {formatMoney(kpis.inventoryRetailCents)} · {grossMarginPct}% margin
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Active SKUs &amp; Units</div>
          <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {kpis.totalSkus} <span className="text-base font-normal text-slate-500">SKUs</span>
          </div>
          <div className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums">
            {kpis.totalUnits.toLocaleString()} units · Limit {company.skuLimit.toLocaleString()}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Reorder Alerts</div>
          <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {kpis.lowStockCount + kpis.outOfStockCount}
          </div>
          <div className="mt-1.5 text-xs flex items-center gap-2">
            <span className={kpis.outOfStockCount > 0 ? 'text-red-600 font-medium' : 'text-slate-500'}>
              {kpis.outOfStockCount} out of stock
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className={kpis.lowStockCount > 0 ? 'text-amber-700 font-medium' : 'text-slate-500'}>
              {kpis.lowStockCount} low stock
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Open Purchase Orders</div>
          <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {kpis.openPoCount}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 font-mono tabular-nums truncate">
            {formatMoney(kpis.openPoValueCents)} committed · {company.mcpCallsThisMonth} MCP
          </div>
        </div>
      </div>

      {/* Category Valuation Chart & Low-Stock Action Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Valuation by Category</h2>
              <p className="text-xs text-slate-500 mt-0.5">Live PostgreSQL cost aggregation across active SKUs</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('products')}
              className="text-xs font-semibold text-teal-700 hover:text-teal-800 whitespace-nowrap"
            >
              Browse Catalog
            </button>
          </div>

          {categoryBreakdown.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500">
              No active products yet. Add your first SKU to see category valuation.
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {categoryBreakdown.map((cat) => {
                const widthPct = Math.max(4, Math.round((cat.costCents / maxCategoryCost) * 100));
                return (
                  <div key={cat.category}>
                    <div className="flex items-baseline justify-between text-xs mb-1.5">
                      <span className="font-medium text-slate-800">{cat.category}</span>
                      <span className="font-mono tabular-nums text-slate-600">
                        {formatMoney(cat.costCents)} · {cat.units.toLocaleString()} u ({cat.skuCount} SKUs)
                      </span>
                    </div>
                    <div className="h-2.5 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-teal-600 rounded-full transition-all duration-300"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Low-Stock Attention Queue</h2>
              <p className="text-xs text-slate-500 mt-0.5">SKUs at or below reorder threshold</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('alerts')}
              className="text-xs font-semibold text-teal-700 hover:text-teal-800 whitespace-nowrap"
            >
              View All Alerts
            </button>
          </div>

          {lowStockItems.length === 0 ? (
            <div className="py-12 text-center">
              <PackageCheck className="w-8 h-8 text-emerald-600 mx-auto mb-2" />
              <div className="text-sm font-medium text-slate-800">All SKUs are healthy</div>
              <p className="text-xs text-slate-500 mt-1">Every active product is above its reorder point.</p>
            </div>
          ) : (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2.5 pr-3 font-medium">SKU / Product</th>
                    <th className="py-2.5 px-3 font-medium text-right">On Hand</th>
                    <th className="py-2.5 px-3 font-medium text-right">Reorder At</th>
                    <th className="py-2.5 pl-3 font-medium text-right">Quick Restock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {lowStockItems.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 pr-3">
                        <div className="font-medium text-slate-900">{item.name}</div>
                        <div className="text-xs text-slate-500 font-mono">
                          {item.sku} · {item.supplier_name || 'No supplier'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          {item.quantity_on_hand}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                        {item.reorder_point}
                      </td>
                      <td className="py-2.5 pl-3 text-right">
                        <button
                          type="button"
                          disabled={restockingSku === item.sku}
                          onClick={() => quickRestock(item.sku, item.reorder_qty)}
                          className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 whitespace-nowrap disabled:opacity-50"
                        >
                          {restockingSku === item.sku ? 'Saving…' : `+ ${item.reorder_qty} units`}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Recent Stock Movements */}
      <section className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Recent Stock Movements</h2>
            <p className="text-xs text-slate-500 mt-0.5">Immutable inventory ledger across web dashboard and MCP tool calls</p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('mcp')}
            className="text-xs font-semibold text-teal-700 hover:text-teal-800 whitespace-nowrap"
          >
            Open MCP Console
          </button>
        </div>

        {recentMovements.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">No stock movements logged yet.</div>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-2.5 pr-3 font-medium">SKU</th>
                  <th className="py-2.5 px-3 font-medium">Product</th>
                  <th className="py-2.5 px-3 font-medium text-right">Delta</th>
                  <th className="py-2.5 px-3 font-medium text-right">Balance</th>
                  <th className="py-2.5 px-3 font-medium">Reason</th>
                  <th className="py-2.5 pl-3 font-medium text-right">Source · Actor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {recentMovements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-700">{m.sku}</td>
                    <td className="py-2.5 px-3 font-medium text-slate-900">{m.product_name}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      <span className={`inline-flex items-center gap-0.5 font-semibold ${m.delta > 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                        {m.delta > 0 ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
                        {m.delta > 0 ? `+${m.delta}` : m.delta}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">{m.balance_after}</td>
                    <td className="py-2.5 px-3 text-slate-600">{m.reason}</td>
                    <td className="py-2.5 pl-3 text-right text-xs text-slate-500 whitespace-nowrap">
                      {m.reference_type} · {m.actor_name || 'System'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
