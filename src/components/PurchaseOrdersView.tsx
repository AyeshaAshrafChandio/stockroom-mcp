import React, { useEffect, useState } from 'react';
import { CheckCircle2, Plus, Send, Truck, X, XCircle } from 'lucide-react';
import { apiFetch, formatMoney } from '../api/client';
import type { AuthContextDto, PaginationDto, ProductDto, PurchaseOrderDto, SupplierDto } from '../types';

interface PurchaseOrdersViewProps {
  auth: AuthContextDto;
  onMutated: () => void;
}

export const PurchaseOrdersView: React.FC<PurchaseOrdersViewProps> = ({ auth, onMutated }) => {
  const [orders, setOrders] = useState<PurchaseOrderDto[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierDto[]>([]);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [pagination, setPagination] = useState<PaginationDto>({ page: 1, pageSize: 10, total: 0, totalPages: 1 });
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  // Create PO form
  const [supplierId, setSupplierId] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedProductId, setSelectedProductId] = useState('');
  const [lineQty, setLineQty] = useState('25');
  const [submitting, setSubmitting] = useState(false);

  const canManage = auth.role === 'owner' || auth.role === 'manager';

  async function loadOrders() {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: '10' });
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      const [poRes, supRes, prodRes] = await Promise.all([
        apiFetch<{ items: PurchaseOrderDto[]; pagination: PaginationDto }>(`/api/purchase-orders?${qs.toString()}`),
        apiFetch<{ suppliers: SupplierDto[] }>('/api/suppliers'),
        apiFetch<{ items: ProductDto[] }>('/api/products?pageSize=100'),
      ]);
      setOrders(poRes.items);
      setPagination(poRes.pagination);
      setSuppliers(supRes.suppliers);
      setProducts(prodRes.items);
      if (!supplierId && supRes.suppliers[0]) setSupplierId(supRes.suppliers[0].id);
      if (!selectedProductId && prodRes.items[0]) setSelectedProductId(prodRes.items[0].id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadOrders();
  }, [page, statusFilter]);

  async function handleCreatePo(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch('/api/purchase-orders', {
        method: 'POST',
        body: JSON.stringify({
          supplierId,
          notes: notes.trim(),
          items: [{ productId: selectedProductId, quantity: Number(lineQty) }],
        }),
      });
      setShowCreate(false);
      setNotes('');
      await loadOrders();
      onMutated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTransition(poId: string, nextStatus: 'approved' | 'ordered' | 'received' | 'cancelled') {
    setError(null);
    try {
      await apiFetch(`/api/purchase-orders/${poId}/transition`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadOrders();
      onMutated();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="space-y-5">
      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {(['all', 'draft', 'approved', 'ordered', 'received', 'cancelled'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => { setStatusFilter(s); setPage(1); }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap ${
                statusFilter === s ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {s}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setShowCreate(true)}
          disabled={suppliers.length === 0 || products.length === 0}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-teal-700 hover:bg-teal-800 text-white whitespace-nowrap disabled:opacity-50"
        >
          <Plus className="w-4 h-4" />
          New Purchase Order
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading purchase orders…</div>
        ) : orders.length === 0 ? (
          <div className="p-12 text-center">
            <div className="text-sm font-semibold text-slate-800">No purchase orders found</div>
            <p className="text-xs text-slate-500 mt-1">Create a supplier purchase order to replenish stock.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs text-slate-500">
                  <th className="py-3 px-4 font-medium">PO Number</th>
                  <th className="py-3 px-4 font-medium">Supplier &amp; Notes</th>
                  <th className="py-3 px-4 font-medium">Line Items</th>
                  <th className="py-3 px-4 font-medium text-right">Total</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Workflow Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {orders.map((po) => {
                  const statusTone =
                    po.status === 'received'
                      ? 'text-emerald-700'
                      : po.status === 'cancelled'
                      ? 'text-red-700'
                      : po.status === 'ordered'
                      ? 'text-teal-700'
                      : 'text-amber-700';
                  return (
                    <tr key={po.id} className="hover:bg-slate-50/70 align-top">
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                        {po.po_number}
                        <div className="text-xs font-sans font-normal text-slate-500 mt-0.5">
                          {po.expected_date ? `ETA ${po.expected_date.slice(0, 10)}` : 'No ETA'}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{po.supplier_name}</div>
                        <div className="text-xs text-slate-500 mt-0.5">{po.notes || 'Standard replenishment'}</div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        {po.items.map((item) => (
                          <div key={item.id} className="font-mono tabular-nums">
                            {item.sku} × {item.quantity} ({formatMoney(item.unit_cost_cents)})
                          </div>
                        ))}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                        {formatMoney(po.total_cents)}
                      </td>
                      <td className={`py-3 px-4 text-xs font-semibold uppercase tracking-wide whitespace-nowrap ${statusTone}`}>
                        {po.status}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {canManage ? (
                          <div className="inline-flex items-center gap-1.5">
                            {po.status === 'draft' && (
                              <button
                                type="button"
                                onClick={() => handleTransition(po.id, 'ordered')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800"
                              >
                                <Send className="w-3.5 h-3.5" />
                                Mark Ordered
                              </button>
                            )}
                            {(po.status === 'approved' || po.status === 'ordered') && (
                              <button
                                type="button"
                                onClick={() => handleTransition(po.id, 'received')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded bg-emerald-700 hover:bg-emerald-800 text-white"
                              >
                                <Truck className="w-3.5 h-3.5" />
                                Receive Stock
                              </button>
                            )}
                            {po.status === 'draft' && (
                              <button
                                type="button"
                                onClick={() => handleTransition(po.id, 'approved')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded border border-teal-600 text-teal-700 hover:bg-teal-50"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Approve
                              </button>
                            )}
                            {po.status !== 'received' && po.status !== 'cancelled' && (
                              <button
                                type="button"
                                onClick={() => handleTransition(po.id, 'cancelled')}
                                aria-label={`Cancel ${po.po_number}`}
                                className="p-1 rounded text-slate-400 hover:text-red-700 hover:bg-red-50"
                              >
                                <XCircle className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">Manager required</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
          <span className="font-mono tabular-nums">
            Total {pagination.total} orders · Page {pagination.page} of {pagination.totalPages}
          </span>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="px-3 py-1 rounded border border-slate-300 bg-white disabled:opacity-40">Previous</button>
            <button type="button" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)} className="px-3 py-1 rounded border border-slate-300 bg-white disabled:opacity-40">Next</button>
          </div>
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="po-modal-title" className="bg-white rounded-xl border border-slate-200 w-full max-w-lg p-6">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 id="po-modal-title" className="text-base font-bold text-slate-900">Create Purchase Order</h3>
              <button type="button" onClick={() => setShowCreate(false)} aria-label="Close purchase order modal" className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreatePo} className="mt-4 space-y-4">
              <div>
                <label htmlFor="po-sup" className="block text-xs font-medium text-slate-700 mb-1">Supplier</label>
                <select id="po-sup" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white">
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>{s.name} ({s.lead_time_days}d lead)</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor="po-prod" className="block text-xs font-medium text-slate-700 mb-1">Product SKU</label>
                  <select id="po-prod" value={selectedProductId} onChange={(e) => setSelectedProductId(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white">
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>{p.sku} — {p.name} ({formatMoney(p.unit_cost_cents)})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="po-qty" className="block text-xs font-medium text-slate-700 mb-1">Quantity</label>
                  <input id="po-qty" type="number" min="1" required value={lineQty} onChange={(e) => setLineQty(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 font-mono" />
                </div>
              </div>
              <div>
                <label htmlFor="po-notes" className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <input id="po-notes" type="text" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Delivery dock instructions or reference" className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700">Cancel</button>
                <button type="submit" disabled={submitting} className="px-4 py-2 text-xs font-semibold rounded-lg bg-teal-700 hover:bg-teal-800 text-white">
                  {submitting ? 'Creating…' : 'Create Draft PO'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
