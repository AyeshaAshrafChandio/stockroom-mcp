import React, { useEffect, useState } from 'react';
import { Edit2, Plus, Search, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { apiFetch, formatMoney } from '../api/client';
import type { AuthContextDto, CategoryDto, PaginationDto, ProductDto, SupplierDto } from '../types';

interface ProductsViewProps {
  auth: AuthContextDto;
  initialStockFilter?: 'all' | 'healthy' | 'low_stock' | 'out_of_stock';
  onMutated: () => void;
}

export const ProductsView: React.FC<ProductsViewProps> = ({
  auth,
  initialStockFilter = 'all',
  onMutated,
}) => {
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [categories, setCategories] = useState<CategoryDto[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierDto[]>([]);
  const [pagination, setPagination] = useState<PaginationDto>({ page: 1, pageSize: 10, total: 0, totalPages: 1 });
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [stockStatus, setStockStatus] = useState<'all' | 'healthy' | 'low_stock' | 'out_of_stock'>(initialStockFilter);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modals
  const [editingProduct, setEditingProduct] = useState<ProductDto | null>(null);
  const [showProductModal, setShowProductModal] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState<ProductDto | null>(null);
  const [showCategoryModal, setShowCategoryModal] = useState(false);

  // Product Form State
  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [formCategoryId, setFormCategoryId] = useState('');
  const [formSupplierId, setFormSupplierId] = useState('');
  const [unitCostUsd, setUnitCostUsd] = useState('25.00');
  const [unitPriceUsd, setUnitPriceUsd] = useState('45.00');
  const [reorderPoint, setReorderPoint] = useState('15');
  const [reorderQty, setReorderQty] = useState('50');
  const [initialQty, setInitialQty] = useState('25');
  const [warehouseLoc, setWarehouseLoc] = useState('Main Warehouse');
  const [saving, setSaving] = useState(false);

  // Adjust Stock State
  const [adjustDelta, setAdjustDelta] = useState('10');
  const [adjustReason, setAdjustReason] = useState('Cycle count adjustment');

  // Category Form State
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');

  const canManage = auth.role === 'owner' || auth.role === 'manager';

  useEffect(() => {
    setStockStatus(initialStockFilter);
    setPage(1);
  }, [initialStockFilter]);

  async function loadData() {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: '10',
      });
      if (search.trim()) qs.set('search', search.trim());
      if (categoryId) qs.set('categoryId', categoryId);
      if (stockStatus !== 'all') qs.set('stockStatus', stockStatus);

      const [prodRes, catRes, supRes] = await Promise.all([
        apiFetch<{ items: ProductDto[]; pagination: PaginationDto }>(`/api/products?${qs.toString()}`),
        apiFetch<{ categories: CategoryDto[] }>('/api/categories'),
        apiFetch<{ suppliers: SupplierDto[] }>('/api/suppliers'),
      ]);
      setProducts(prodRes.items);
      setPagination(prodRes.pagination);
      setCategories(catRes.categories);
      setSuppliers(supRes.suppliers);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, [page, search, categoryId, stockStatus]);

  function openCreateModal() {
    setEditingProduct(null);
    setSku('');
    setName('');
    setDescription('');
    setFormCategoryId(categories[0]?.id || '');
    setFormSupplierId(suppliers[0]?.id || '');
    setUnitCostUsd('25.00');
    setUnitPriceUsd('45.00');
    setReorderPoint('15');
    setReorderQty('50');
    setInitialQty('25');
    setWarehouseLoc('Aisle A-01');
    setShowProductModal(true);
  }

  function openEditModal(p: ProductDto) {
    setEditingProduct(p);
    setSku(p.sku);
    setName(p.name);
    setDescription(p.description);
    setFormCategoryId(p.category_id || '');
    setFormSupplierId(p.supplier_id || '');
    setUnitCostUsd((p.unit_cost_cents / 100).toFixed(2));
    setUnitPriceUsd((p.unit_price_cents / 100).toFixed(2));
    setReorderPoint(String(p.reorder_point));
    setReorderQty(String(p.reorder_qty));
    setWarehouseLoc(p.warehouse_location);
    setShowProductModal(true);
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const payload = {
        sku: sku.trim(),
        name: name.trim(),
        description: description.trim(),
        categoryId: formCategoryId || null,
        supplierId: formSupplierId || null,
        unitCostCents: Math.round(Number(unitCostUsd) * 100),
        unitPriceCents: Math.round(Number(unitPriceUsd) * 100),
        reorderPoint: Number(reorderPoint),
        reorderQty: Number(reorderQty),
        warehouseLocation: warehouseLoc.trim(),
      };
      if (editingProduct) {
        await apiFetch(`/api/products/${editingProduct.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/products', {
          method: 'POST',
          body: JSON.stringify({ ...payload, initialQuantity: Number(initialQty) }),
        });
      }
      setShowProductModal(false);
      await loadData();
      onMutated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleAdjustStock(e: React.FormEvent) {
    e.preventDefault();
    if (!adjustTarget) return;
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/inventory/adjust', {
        method: 'POST',
        body: JSON.stringify({
          productId: adjustTarget.id,
          delta: Number(adjustDelta),
          reason: adjustReason.trim(),
        }),
      });
      setAdjustTarget(null);
      await loadData();
      onMutated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleArchiveProduct(p: ProductDto) {
    setError(null);
    try {
      await apiFetch(`/api/products/${p.id}`, { method: 'DELETE' });
      await loadData();
      onMutated();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleCreateCategory(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/categories', {
        method: 'POST',
        body: JSON.stringify({ name: newCatName.trim(), description: newCatDesc.trim() }),
      });
      setNewCatName('');
      setNewCatDesc('');
      setShowCategoryModal(false);
      await loadData();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              aria-label="Search products by SKU or name"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              placeholder="Search SKU, name, or description…"
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </div>

          <select
            aria-label="Filter by category"
            value={categoryId}
            onChange={(e) => { setCategoryId(e.target.value); setPage(1); }}
            className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white text-slate-700"
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name} ({c.product_count})</option>
            ))}
          </select>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {([
              { id: 'all', label: 'All' },
              { id: 'healthy', label: 'Healthy' },
              { id: 'low_stock', label: 'Low Stock' },
              { id: 'out_of_stock', label: 'Out' },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => { setStockStatus(tab.id); setPage(1); }}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  stockStatus === tab.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {canManage && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowCategoryModal(true)}
              className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 whitespace-nowrap"
            >
              Add Category
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-teal-700 hover:bg-teal-800 text-white whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Add Product
            </button>
          </div>
        )}
      </div>

      {/* Products Data Grid */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading company catalog…</div>
        ) : products.length === 0 ? (
          <div className="p-12 text-center">
            <div className="text-sm font-semibold text-slate-800">No products match your filters</div>
            <p className="text-xs text-slate-500 mt-1">Adjust your search or add a new SKU to the catalog.</p>
            {canManage && (
              <button
                type="button"
                onClick={openCreateModal}
                className="mt-4 px-4 py-2 text-xs font-semibold rounded-lg bg-teal-700 text-white hover:bg-teal-800"
              >
                Add First Product
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs text-slate-500">
                  <th className="py-3 px-4 font-medium">SKU</th>
                  <th className="py-3 px-4 font-medium">Product &amp; Category</th>
                  <th className="py-3 px-4 font-medium">Location</th>
                  <th className="py-3 px-4 font-medium text-right">On Hand</th>
                  <th className="py-3 px-4 font-medium text-right">Reorder At</th>
                  <th className="py-3 px-4 font-medium text-right">Cost / Price</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {products.map((p) => {
                  const statusText =
                    p.stock_status === 'out_of_stock'
                      ? 'Out of Stock'
                      : p.stock_status === 'low_stock'
                      ? 'Low Stock'
                      : 'Healthy';
                  const statusClass =
                    p.stock_status === 'out_of_stock'
                      ? 'text-red-700 font-semibold'
                      : p.stock_status === 'low_stock'
                      ? 'text-amber-700 font-semibold'
                      : 'text-emerald-700 font-medium';
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">
                        {p.sku}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{p.name}</div>
                        <div className="text-xs text-slate-500">
                          {p.category_name || 'Uncategorized'} · {p.supplier_name || 'No supplier'}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">{p.warehouse_location}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {p.quantity_on_hand}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500">
                        {p.reorder_point}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-700 whitespace-nowrap">
                        {formatMoney(p.unit_cost_cents)} / {formatMoney(p.unit_price_cents)}
                      </td>
                      <td className={`py-3 px-4 text-xs whitespace-nowrap ${statusClass}`}>{statusText}</td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setAdjustTarget(p);
                              setAdjustDelta('10');
                              setAdjustReason('Manual stock adjustment');
                            }}
                            aria-label={`Adjust stock for ${p.name}`}
                            className="p-1.5 rounded-md text-slate-600 hover:text-teal-700 hover:bg-slate-100"
                            title="Adjust Stock"
                          >
                            <SlidersHorizontal className="w-4 h-4" />
                          </button>
                          {canManage && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditModal(p)}
                                aria-label={`Edit ${p.name}`}
                                className="p-1.5 rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                                title="Edit Product"
                              >
                                <Edit2 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleArchiveProduct(p)}
                                aria-label={`Archive ${p.name}`}
                                className="p-1.5 rounded-md text-slate-500 hover:text-red-700 hover:bg-red-50"
                                title="Archive Product"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
          <span className="font-mono tabular-nums">
            Showing {products.length} of {pagination.total} SKUs · Page {pagination.page} of {pagination.totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 font-medium"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= pagination.totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="px-3 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 font-medium"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* Create / Edit Product Modal */}
      {showProductModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="prod-modal-title" className="bg-white rounded-xl border border-slate-200 w-full max-w-xl p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 id="prod-modal-title" className="text-lg font-bold text-slate-900">
                {editingProduct ? `Edit ${editingProduct.sku}` : 'Add New Product SKU'}
              </h3>
              <button type="button" onClick={() => setShowProductModal(false)} aria-label="Close product modal" className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveProduct} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="p-sku" className="block text-xs font-medium text-slate-700 mb-1">SKU</label>
                  <input
                    id="p-sku"
                    type="text"
                    required
                    disabled={Boolean(editingProduct)}
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    placeholder="CR-POS-900"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 font-mono disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="p-loc" className="block text-xs font-medium text-slate-700 mb-1">Warehouse Bin</label>
                  <input
                    id="p-loc"
                    type="text"
                    required
                    value={warehouseLoc}
                    onChange={(e) => setWarehouseLoc(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="p-name" className="block text-xs font-medium text-slate-700 mb-1">Product Name</label>
                <input
                  id="p-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
                />
              </div>
              <div>
                <label htmlFor="p-desc" className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <input
                  id="p-desc"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="p-cat" className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <select id="p-cat" value={formCategoryId} onChange={(e) => setFormCategoryId(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white">
                    <option value="">Uncategorized</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="p-sup" className="block text-xs font-medium text-slate-700 mb-1">Primary Supplier</label>
                  <select id="p-sup" value={formSupplierId} onChange={(e) => setFormSupplierId(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white">
                    <option value="">No supplier assigned</option>
                    {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label htmlFor="p-cost" className="block text-xs font-medium text-slate-700 mb-1">Cost (USD)</label>
                  <input id="p-cost" type="number" step="0.01" min="0" required value={unitCostUsd} onChange={(e) => setUnitCostUsd(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 font-mono" />
                </div>
                <div>
                  <label htmlFor="p-price" className="block text-xs font-medium text-slate-700 mb-1">Price (USD)</label>
                  <input id="p-price" type="number" step="0.01" min="0" required value={unitPriceUsd} onChange={(e) => setUnitPriceUsd(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 font-mono" />
                </div>
                <div>
                  <label htmlFor="p-rp" className="block text-xs font-medium text-slate-700 mb-1">Reorder Pt</label>
                  <input id="p-rp" type="number" min="0" required value={reorderPoint} onChange={(e) => setReorderPoint(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 font-mono" />
                </div>
                <div>
                  <label htmlFor="p-rq" className="block text-xs font-medium text-slate-700 mb-1">Reorder Qty</label>
                  <input id="p-rq" type="number" min="1" required value={reorderQty} onChange={(e) => setReorderQty(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 font-mono" />
                </div>
              </div>
              {!editingProduct && (
                <div>
                  <label htmlFor="p-init" className="block text-xs font-medium text-slate-700 mb-1">Opening Stock Quantity</label>
                  <input id="p-init" type="number" min="0" required value={initialQty} onChange={(e) => setInitialQty(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 font-mono" />
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowProductModal(false)} className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700">Cancel</button>
                <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-semibold rounded-lg bg-teal-700 hover:bg-teal-800 text-white disabled:opacity-50">
                  {saving ? 'Saving…' : editingProduct ? 'Save Changes' : 'Create Product'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Adjust Stock Modal */}
      {adjustTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="adj-title" className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-6">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 id="adj-title" className="text-base font-bold text-slate-900">Adjust Stock · {adjustTarget.sku}</h3>
              <button type="button" onClick={() => setAdjustTarget(null)} aria-label="Close stock adjustment modal" className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              {adjustTarget.name} · Current on hand: <strong className="font-mono text-slate-900">{adjustTarget.quantity_on_hand}</strong>
            </p>
            <form onSubmit={handleAdjustStock} className="mt-4 space-y-4">
              <div>
                <label htmlFor="adj-delta" className="block text-xs font-medium text-slate-700 mb-1">
                  Quantity Delta (positive to add, negative to deduct)
                </label>
                <input id="adj-delta" type="number" required value={adjustDelta} onChange={(e) => setAdjustDelta(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 font-mono" />
              </div>
              <div>
                <label htmlFor="adj-reason" className="block text-xs font-medium text-slate-700 mb-1">Reason</label>
                <input id="adj-reason" type="text" required value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setAdjustTarget(null)} className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700">Cancel</button>
                <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-semibold rounded-lg bg-teal-700 hover:bg-teal-800 text-white">
                  {saving ? 'Applying…' : 'Apply Adjustment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Category Modal */}
      {showCategoryModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="cat-title" className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-6">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 id="cat-title" className="text-base font-bold text-slate-900">Create Product Category</h3>
              <button type="button" onClick={() => setShowCategoryModal(false)} aria-label="Close category modal" className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateCategory} className="mt-4 space-y-4">
              <div>
                <label htmlFor="cat-name" className="block text-xs font-medium text-slate-700 mb-1">Category Name</label>
                <input id="cat-name" type="text" required value={newCatName} onChange={(e) => setNewCatName(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
              </div>
              <div>
                <label htmlFor="cat-desc" className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <input id="cat-desc" type="text" value={newCatDesc} onChange={(e) => setNewCatDesc(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowCategoryModal(false)} className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700">Cancel</button>
                <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-semibold rounded-lg bg-teal-700 text-white">Save Category</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
