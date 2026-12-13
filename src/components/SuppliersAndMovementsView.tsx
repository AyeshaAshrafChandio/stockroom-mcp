import React, { useEffect, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Plus, X } from 'lucide-react';
import { apiFetch } from '../api/client';
import type { AuthContextDto, PaginationDto, StockMovementDto, SupplierDto } from '../types';

interface SuppliersViewProps {
  auth: AuthContextDto;
  mode: 'suppliers' | 'movements';
}

export const SuppliersAndMovementsView: React.FC<SuppliersViewProps> = ({ auth, mode }) => {
  const [suppliers, setSuppliers] = useState<SupplierDto[]>([]);
  const [movements, setMovements] = useState<StockMovementDto[]>([]);
  const [pagination, setPagination] = useState<PaginationDto>({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAddSupplier, setShowAddSupplier] = useState(false);

  const [supName, setSupName] = useState('');
  const [supContact, setSupContact] = useState('');
  const [supEmail, setSupEmail] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supLead, setSupLead] = useState('7');
  const [supTerms, setSupTerms] = useState('Net 30');
  const [saving, setSaving] = useState(false);

  const canManage = auth.role === 'owner' || auth.role === 'manager';

  async function load() {
    setLoading(true);
    setError(null);
    try {
      if (mode === 'suppliers') {
        const res = await apiFetch<{ suppliers: SupplierDto[] }>('/api/suppliers');
        setSuppliers(res.suppliers);
      } else {
        const res = await apiFetch<{ items: StockMovementDto[]; pagination: PaginationDto }>(
          `/api/movements?page=${page}&pageSize=20`,
        );
        setMovements(res.items);
        setPagination(res.pagination);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [mode, page]);

  async function handleCreateSupplier(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/suppliers', {
        method: 'POST',
        body: JSON.stringify({
          name: supName.trim(),
          contactName: supContact.trim(),
          email: supEmail.trim(),
          phone: supPhone.trim(),
          leadTimeDays: Number(supLead),
          paymentTerms: supTerms.trim(),
        }),
      });
      setShowAddSupplier(false);
      setSupName('');
      setSupContact('');
      setSupEmail('');
      setSupPhone('');
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (mode === 'suppliers') {
    return (
      <div className="space-y-5">
        {error && (
          <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
            {error}
          </div>
        )}
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Supplier Directory</h2>
            <p className="text-xs text-slate-500 mt-0.5">Lead times, payment terms, and active SKU coverage</p>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={() => setShowAddSupplier(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-teal-700 hover:bg-teal-800 text-white whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Add Supplier
            </button>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading suppliers…</div>
          ) : suppliers.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">No suppliers registered yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs text-slate-500">
                    <th className="py-3 px-4 font-medium">Supplier</th>
                    <th className="py-3 px-4 font-medium">Contact</th>
                    <th className="py-3 px-4 font-medium text-right">Lead Time</th>
                    <th className="py-3 px-4 font-medium">Terms</th>
                    <th className="py-3 px-4 font-medium text-right">SKUs</th>
                    <th className="py-3 px-4 font-medium text-right">Open POs</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {suppliers.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-medium text-slate-900">{s.name}</td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        <div>{s.contact_name || '—'}</div>
                        <div className="font-mono text-slate-500">{s.email} {s.phone ? `· ${s.phone}` : ''}</div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800">{s.lead_time_days}d</td>
                      <td className="py-3 px-4 text-xs text-slate-700">{s.payment_terms}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800">{s.product_count}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800">{s.open_po_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {showAddSupplier && (
          <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
            <div role="dialog" aria-modal="true" aria-labelledby="sup-modal-title" className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-6">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h3 id="sup-modal-title" className="text-base font-bold text-slate-900">Add Supplier</h3>
                <button type="button" onClick={() => setShowAddSupplier(false)} aria-label="Close supplier modal" className="p-1 text-slate-400 hover:text-slate-700">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <form onSubmit={handleCreateSupplier} className="mt-4 space-y-3">
                <div>
                  <label htmlFor="s-name" className="block text-xs font-medium text-slate-700 mb-1">Company Name</label>
                  <input id="s-name" type="text" required value={supName} onChange={(e) => setSupName(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
                </div>
                <div>
                  <label htmlFor="s-contact" className="block text-xs font-medium text-slate-700 mb-1">Contact Name</label>
                  <input id="s-contact" type="text" value={supContact} onChange={(e) => setSupContact(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="s-email" className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                    <input id="s-email" type="email" value={supEmail} onChange={(e) => setSupEmail(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
                  </div>
                  <div>
                    <label htmlFor="s-phone" className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                    <input id="s-phone" type="text" value={supPhone} onChange={(e) => setSupPhone(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="s-lead" className="block text-xs font-medium text-slate-700 mb-1">Lead Time (Days)</label>
                    <input id="s-lead" type="number" min="0" value={supLead} onChange={(e) => setSupLead(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 font-mono" />
                  </div>
                  <div>
                    <label htmlFor="s-terms" className="block text-xs font-medium text-slate-700 mb-1">Payment Terms</label>
                    <input id="s-terms" type="text" value={supTerms} onChange={(e) => setSupTerms(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button type="button" onClick={() => setShowAddSupplier(false)} className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700">Cancel</button>
                  <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-semibold rounded-lg bg-teal-700 text-white">Save Supplier</button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-xl p-4">
        <h2 className="text-base font-semibold text-slate-900">Stock Movement History</h2>
        <p className="text-xs text-slate-500 mt-0.5">Immutable transaction log of every cycle count, receipt, and MCP adjustment</p>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading movement ledger…</div>
        ) : movements.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">No stock movements recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs text-slate-500">
                  <th className="py-3 px-4 font-medium">Timestamp</th>
                  <th className="py-3 px-4 font-medium">SKU / Product</th>
                  <th className="py-3 px-4 font-medium text-right">Delta</th>
                  <th className="py-3 px-4 font-medium text-right">Balance After</th>
                  <th className="py-3 px-4 font-medium">Reason</th>
                  <th className="py-3 px-4 font-medium">Reference · Actor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {movements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-mono text-xs text-slate-500 whitespace-nowrap">
                      {new Date(m.created_at).toLocaleString()}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{m.product_name}</div>
                      <div className="font-mono text-xs text-slate-500">{m.sku}</div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      <span className={`inline-flex items-center gap-0.5 font-semibold ${m.delta > 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                        {m.delta > 0 ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
                        {m.delta > 0 ? `+${m.delta}` : m.delta}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900">{m.balance_after}</td>
                    <td className="py-3 px-4 text-slate-700">{m.reason}</td>
                    <td className="py-3 px-4 text-xs text-slate-500 whitespace-nowrap">
                      {m.reference_type} {m.reference_id ? `(${m.reference_id})` : ''} · {m.actor_name || 'System'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
          <span className="font-mono tabular-nums">
            Total {pagination.total} entries · Page {pagination.page} of {pagination.totalPages}
          </span>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="px-3 py-1 rounded border border-slate-300 bg-white disabled:opacity-40">Previous</button>
            <button type="button" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)} className="px-3 py-1 rounded border border-slate-300 bg-white disabled:opacity-40">Next</button>
          </div>
        </div>
      </div>
    </div>
  );
};
