export type McpAppId =
  | 'inventory-overview'
  | 'product-listings'
  | 'low-stock-alerts'
  | 'purchase-orders'
  | 'inventory-analytics';

export const MCP_APP_URIS: Record<McpAppId, string> = {
  'inventory-overview': 'ui://stockroom/inventory-overview.html',
  'product-listings': 'ui://stockroom/product-listings.html',
  'low-stock-alerts': 'ui://stockroom/low-stock-alerts.html',
  'purchase-orders': 'ui://stockroom/purchase-orders.html',
  'inventory-analytics': 'ui://stockroom/inventory-analytics.html',
};

function wrapMcpAppHtml(title: string, appId: McpAppId, renderScript: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title} — Stockroom MCP App</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f8fafc;
      --surface: #ffffff;
      --border: #e2e8f0;
      --ink: #0f172a;
      --muted: #64748b;
      --accent: #0d9488;
      --accent-ink: #ffffff;
      --warn: #d97706;
      --danger: #dc2626;
      --ok: #16a34a;
      font-family: "DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 14px; background: var(--bg); color: var(--ink); font-size: 13px; line-height: 1.45; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 14px; }
    .header { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 12px; border-bottom: 1px solid var(--border); padding-bottom: 10px; }
    .title { font-size: 15px; font-weight: 700; margin: 0; letter-spacing: -0.01em; }
    .meta { font-size: 11px; color: var(--muted); }
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; margin-bottom: 12px; }
    .kpi { border: 1px solid var(--border); border-radius: 8px; padding: 10px; background: #fff; }
    .kpi-label { font-size: 11px; color: var(--muted); }
    .kpi-val { font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border); }
    th { font-size: 11px; font-weight: 600; color: var(--muted); }
    td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; font-family: ui-monospace, SFMono-Regular, monospace; white-space: nowrap; }
    .sku-cell { font-family: ui-monospace, SFMono-Regular, monospace; white-space: nowrap; font-weight: 600; }
    .btn { border: 1px solid var(--border); background: #fff; color: var(--ink); padding: 5px 10px; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer; white-space: nowrap; }
    .btn:hover { background: #f1f5f9; }
    .btn-primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
    .btn-primary:hover { filter: brightness(0.95); }
    .status-ok { color: var(--ok); font-weight: 600; }
    .status-warn { color: var(--warn); font-weight: 600; }
    .status-danger { color: var(--danger); font-weight: 600; }
    .toolbar { display: flex; gap: 8px; margin-bottom: 10px; align-items: center; }
    input[type="search"] { flex: 1; padding: 6px 10px; border: 1px solid var(--border); border-radius: 6px; font-size: 12px; }
    .bar-row { display: grid; grid-template-columns: 140px 1fr 70px; gap: 8px; align-items: center; margin: 6px 0; font-size: 12px; }
    .bar-track { height: 8px; background: #e2e8f0; border-radius: 4px; overflow: hidden; }
    .bar-fill { height: 100%; background: var(--accent); border-radius: 4px; }
    .empty { padding: 20px; text-align: center; color: var(--muted); }
  </style>
</head>
<body>
  <div class="card" id="app-root" data-mcp-app="${appId}">
    <div class="header">
      <h1 class="title">${title}</h1>
      <span class="meta" id="app-meta">Waiting for MCP host data…</span>
    </div>
    <div id="content"><div class="empty">Connecting via MCP Apps bridge (io.modelcontextprotocol/ui)…</div></div>
  </div>
  <script>
    (function () {
      const contentEl = document.getElementById('content');
      const metaEl = document.getElementById('app-meta');
      let rpcId = 1;
      const pending = new Map();

      function postToHost(msg) {
        window.parent.postMessage(msg, '*');
      }

      function callHost(method, params) {
        const id = rpcId++;
        return new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          postToHost({ jsonrpc: '2.0', id, method, params });
        });
      }

      window.stockroomCallTool = function (name, args) {
        return callHost('tools/call', { name, arguments: args || {} });
      };

      function fmtMoney(cents) {
        return '$' + ((Number(cents) || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
      window.fmtMoney = fmtMoney;

      function esc(str) {
        return String(str ?? '').replace(/[&<>"']/g, function (c) {
          return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
      }
      window.esc = esc;

      ${renderScript}

      function handleToolResult(result) {
        if (!result) return;
        let data = result.structuredContent;
        if (!data && Array.isArray(result.content)) {
          const textPart = result.content.find((c) => c.type === 'text');
          if (textPart && textPart.text) {
            try { data = JSON.parse(textPart.text); } catch (_) {}
          }
        }
        if (data) {
          metaEl.textContent = (data.companyName ? data.companyName + ' · ' : '') + 'Live MCP App';
          renderApp(data, contentEl);
        }
      }

      window.addEventListener('message', function (event) {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.id && pending.has(msg.id)) {
          const entry = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) entry.reject(msg.error);
          else {
            entry.resolve(msg.result);
            if (msg.result && (msg.result.structuredContent || msg.result.content)) {
              handleToolResult(msg.result);
            }
          }
          return;
        }
        if (msg.method === 'ui/notifications/tool-result') {
          handleToolResult(msg.params);
        }
      });

      callHost('ui/initialize', {
        appInfo: { name: 'stockroom-${appId}', version: '1.0.0' },
        appCapabilities: {},
        protocolVersion: '2026-01-26'
      }).then(function () {
        postToHost({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} });
      }).catch(function () {});
    })();
  </script>
</body>
</html>`;
}

export function renderMcpAppHtml(appId: McpAppId): string {
  switch (appId) {
    case 'inventory-overview':
      return wrapMcpAppHtml(
        'Inventory Overview',
        appId,
        `function renderApp(data, el) {
          const k = data.kpis || {};
          const cats = data.categoryBreakdown || [];
          const maxCost = Math.max(1, ...cats.map((c) => Number(c.costCents || 0)));
          el.innerHTML =
            '<div class="kpis">' +
              '<div class="kpi"><div class="kpi-label">Active SKUs</div><div class="kpi-val">' + esc(k.totalSkus ?? 0) + '</div></div>' +
              '<div class="kpi"><div class="kpi-label">Units On Hand</div><div class="kpi-val">' + Number(k.totalUnits ?? 0).toLocaleString() + '</div></div>' +
              '<div class="kpi"><div class="kpi-label">Stock Cost Value</div><div class="kpi-val">' + fmtMoney(k.inventoryCostCents) + '</div></div>' +
              '<div class="kpi"><div class="kpi-label">Low / Out Alerts</div><div class="kpi-val status-warn">' + esc((k.lowStockCount ?? 0) + (k.outOfStockCount ?? 0)) + '</div></div>' +
            '</div>' +
            '<div style="margin-bottom:10px;font-weight:600;">Valuation by Category</div>' +
            cats.map((c) => {
              const pct = Math.round((Number(c.costCents || 0) / maxCost) * 100);
              return '<div class="bar-row"><span>' + esc(c.category) + '</span><div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div><span class="num">' + fmtMoney(c.costCents) + '</span></div>';
            }).join('') +
            '<div style="margin-top:12px;display:flex;gap:8px;">' +
              '<button class="btn btn-primary" onclick="window.stockroomCallTool(\\'check_low_stock\\',{})">Inspect Low Stock</button>' +
              '<button class="btn" onclick="window.stockroomCallTool(\\'list_purchase_orders\\',{})">View Purchase Orders</button>' +
            '</div>';
        }`,
      );

    case 'product-listings':
      return wrapMcpAppHtml(
        'Product Listings',
        appId,
        `let allRows = [];
        function drawRows(rows, el) {
          if (!rows.length) { el.innerHTML = '<div class="empty">No matching products found.</div>'; return; }
          el.innerHTML =
            '<table><thead><tr><th>SKU</th><th>Product</th><th>Location</th><th class="num">On Hand</th><th class="num">Cost</th><th>Status</th></tr></thead><tbody>' +
            rows.map((p) => {
              const stClass = p.stock_status === 'out_of_stock' ? 'status-danger' : (p.stock_status === 'low_stock' ? 'status-warn' : 'status-ok');
              const stLabel = p.stock_status === 'out_of_stock' ? 'Out of Stock' : (p.stock_status === 'low_stock' ? 'Low Stock' : 'Healthy');
              return '<tr>' +
                '<td class="sku-cell">' + esc(p.sku) + '</td>' +
                '<td><strong>' + esc(p.name) + '</strong><div class="meta">' + esc(p.category_name || 'Uncategorized') + ' · ' + esc(p.supplier_name || 'No supplier') + '</div></td>' +
                '<td>' + esc(p.warehouse_location) + '</td>' +
                '<td class="num">' + esc(p.quantity_on_hand) + ' / ' + esc(p.reorder_point) + '</td>' +
                '<td class="num">' + fmtMoney(p.unit_cost_cents) + '</td>' +
                '<td class="' + stClass + '">' + stLabel + '</td>' +
              '</tr>';
            }).join('') +
            '</tbody></table>';
        }
        function renderApp(data, el) {
          allRows = data.items || data.products || (data.product ? [data.product] : []);
          el.innerHTML = '<div class="toolbar"><input id="q" type="search" placeholder="Filter loaded products by SKU or name…" /></div><div id="tbl"></div>';
          const tbl = document.getElementById('tbl');
          const q = document.getElementById('q');
          drawRows(allRows, tbl);
          q.addEventListener('input', function () {
            const term = q.value.toLowerCase();
            drawRows(allRows.filter((r) => (r.sku + ' ' + r.name).toLowerCase().includes(term)), tbl);
          });
        }`,
      );

    case 'low-stock-alerts':
      return wrapMcpAppHtml(
        'Low-Stock Alerts',
        appId,
        `function renderApp(data, el) {
          const items = data.items || data.lowStockItems || [];
          if (!items.length) {
            el.innerHTML = '<div class="empty">All SKUs are above reorder thresholds.</div>';
            return;
          }
          el.innerHTML =
            '<table><thead><tr><th>SKU</th><th>Product</th><th class="num">On Hand</th><th class="num">Reorder At</th><th class="num">Suggested Order</th><th>Action</th></tr></thead><tbody>' +
            items.map((p) => {
              return '<tr>' +
                '<td class="sku-cell">' + esc(p.sku) + '</td>' +
                '<td><strong>' + esc(p.name) + '</strong><div class="meta">' + esc(p.supplier_name || 'Unassigned supplier') + '</div></td>' +
                '<td class="num status-danger">' + esc(p.quantity_on_hand) + '</td>' +
                '<td class="num">' + esc(p.reorder_point) + '</td>' +
                '<td class="num">' + esc(p.reorder_qty) + ' (' + fmtMoney(p.estimated_reorder_cost_cents || (p.reorder_qty * p.unit_cost_cents)) + ')</td>' +
                '<td><button class="btn btn-primary" data-sku="' + esc(p.sku) + '" data-qty="' + esc(p.reorder_qty) + '">+ Receive ' + esc(p.reorder_qty) + '</button></td>' +
              '</tr>';
            }).join('') +
            '</tbody></table>';
          el.querySelectorAll('button[data-sku]').forEach((btn) => {
            btn.addEventListener('click', function () {
              const sku = btn.getAttribute('data-sku');
              const qty = Number(btn.getAttribute('data-qty'));
              btn.disabled = true;
              btn.textContent = 'Updating…';
              window.stockroomCallTool('adjust_stock', { sku: sku, delta: qty, reason: 'Quick restock from MCP Low-Stock Alert widget' })
                .then(() => window.stockroomCallTool('check_low_stock', {}));
            });
          });
        }`,
      );

    case 'purchase-orders':
      return wrapMcpAppHtml(
        'Purchase Orders',
        appId,
        `function renderApp(data, el) {
          const orders = data.items || (data.purchaseOrder ? [data.purchaseOrder] : []);
          if (!orders.length) {
            el.innerHTML = '<div class="empty">No purchase orders found.</div>';
            return;
          }
          el.innerHTML =
            '<table><thead><tr><th>PO Number</th><th>Supplier</th><th>Status</th><th class="num">Lines</th><th class="num">Total</th><th>Expected</th></tr></thead><tbody>' +
            orders.map((po) => {
              const cls = po.status === 'received' ? 'status-ok' : (po.status === 'cancelled' ? 'status-danger' : 'status-warn');
              return '<tr>' +
                '<td style="font-family:monospace;font-weight:600;">' + esc(po.po_number) + '</td>' +
                '<td>' + esc(po.supplier_name || po.supplier_id) + '<div class="meta">' + esc(po.notes || 'Standard replenishment') + '</div></td>' +
                '<td class="' + cls + '">' + esc(String(po.status).toUpperCase()) + '</td>' +
                '<td class="num">' + esc((po.items || []).length) + '</td>' +
                '<td class="num">' + fmtMoney(po.total_cents) + '</td>' +
                '<td>' + esc(po.expected_date ? String(po.expected_date).slice(0, 10) : 'TBD') + '</td>' +
              '</tr>';
            }).join('') +
            '</tbody></table>';
        }`,
      );

    case 'inventory-analytics':
      return wrapMcpAppHtml(
        'Inventory Analytics',
        appId,
        `function renderApp(data, el) {
          const k = data.kpis || {};
          const cats = data.categoryBreakdown || [];
          const cost = Number(k.inventoryCostCents || 0);
          const retail = Number(k.inventoryRetailCents || 0);
          const marginPct = retail > 0 ? Math.round(((retail - cost) / retail) * 100) : 0;
          const maxUnits = Math.max(1, ...cats.map((c) => Number(c.units || 0)));
          el.innerHTML =
            '<div class="kpis">' +
              '<div class="kpi"><div class="kpi-label">Cost Valuation</div><div class="kpi-val">' + fmtMoney(cost) + '</div></div>' +
              '<div class="kpi"><div class="kpi-label">Retail Valuation</div><div class="kpi-val">' + fmtMoney(retail) + '</div></div>' +
              '<div class="kpi"><div class="kpi-label">Gross Margin</div><div class="kpi-val status-ok">' + marginPct + '%</div></div>' +
              '<div class="kpi"><div class="kpi-label">Open PO Value</div><div class="kpi-val">' + fmtMoney(k.openPoValueCents || 0) + '</div></div>' +
            '</div>' +
            '<div style="margin-bottom:8px;font-weight:600;">Unit Distribution by Category</div>' +
            cats.map((c) => {
              const pct = Math.round((Number(c.units || 0) / maxUnits) * 100);
              return '<div class="bar-row"><span>' + esc(c.category) + '</span><div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div><span class="num">' + Number(c.units || 0).toLocaleString() + ' u</span></div>';
            }).join('');
        }`,
      );
  }
}
