import React, { useEffect, useRef, useState } from 'react';
import { Copy, Play, Terminal } from 'lucide-react';
import { apiFetch, getStoredToken, mcpRpc } from '../api/client';
import type { AuditLogDto, AuthContextDto } from '../types';

interface McpConsoleViewProps {
  auth: AuthContextDto;
  onMutated: () => void;
}

interface McpToolInfo {
  name: string;
  description?: string;
  _meta?: { ui?: { resourceUri?: string } };
}

const TOOL_SAMPLE_ARGS: Record<string, Record<string, unknown>> = {
  get_inventory_summary: { view: 'analytics' },
  list_products: { page: 1, pageSize: 10 },
  check_low_stock: { bufferPercent: 0 },
  list_purchase_orders: { page: 1, pageSize: 10 },
  search_inventory: { query: 'Thermal' },
  get_product: { identifier: 'CR-POS-801' },
  adjust_stock: { sku: 'CR-POS-801', delta: 5, reason: 'MCP inspector test cycle count' },
  create_product: {
    sku: 'CR-NEW-101',
    name: 'USB-C Barcode Stand',
    unitCostCents: 1200,
    unitPriceCents: 2400,
    reorderPoint: 10,
    reorderQty: 25,
    initialQuantity: 15,
  },
  update_product: { identifier: 'CR-POS-801', reorderPoint: 20 },
  create_purchase_order: { supplierId: '', notes: 'Replenish via MCP', items: [{ sku: 'CR-POS-801', quantity: 20 }] },
};

export const McpConsoleView: React.FC<McpConsoleViewProps> = ({ auth, onMutated }) => {
  const [tools, setTools] = useState<McpToolInfo[]>([]);
  const [selectedTool, setSelectedTool] = useState('check_low_stock');
  const [argsJson, setArgsJson] = useState(JSON.stringify(TOOL_SAMPLE_ARGS.check_low_stock, null, 2));
  const [viewMode, setViewMode] = useState<'mcp-app' | 'plain-fallback'>('mcp-app');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toolResult, setToolResult] = useState<{
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
  } | null>(null);
  const [appHtml, setAppHtml] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogDto[]>([]);
  const [copied, setCopied] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const lastResultRef = useRef(toolResult);
  lastResultRef.current = toolResult;

  const mcpEndpoint = `${window.location.origin}/mcp`;
  const token = getStoredToken() || '';

  async function loadToolsAndLogs() {
    try {
      const [toolsRes, logsRes] = await Promise.all([
        mcpRpc<{ tools: McpToolInfo[] }>('tools/list'),
        apiFetch<{ logs: AuditLogDto[] }>('/api/audit-logs?limit=25'),
      ]);
      setTools(toolsRes.tools || []);
      setAuditLogs(logsRes.logs || []);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    loadToolsAndLogs();
  }, []);

  // Host bridge implementing MCP Apps postMessage protocol (ui/initialize + ui/notifications/tool-result + tools/call)
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const msg = event.data as { jsonrpc?: string; id?: number; method?: string; params?: Record<string, unknown> };
      if (!msg || msg.jsonrpc !== '2.0') return;

      if (msg.method === 'ui/initialize' && msg.id !== undefined) {
        iframeRef.current.contentWindow?.postMessage(
          {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2026-01-26',
              hostInfo: { name: 'stockroom-web-host', version: '1.0.0' },
              hostCapabilities: { openLinks: {} },
            },
          },
          '*',
        );
        if (lastResultRef.current) {
          iframeRef.current.contentWindow?.postMessage(
            {
              jsonrpc: '2.0',
              method: 'ui/notifications/tool-result',
              params: lastResultRef.current,
            },
            '*',
          );
        }
        return;
      }

      if (msg.method === 'tools/call' && msg.id !== undefined && msg.params) {
        const name = String(msg.params.name || '');
        const args = (msg.params.arguments as Record<string, unknown>) || {};
        mcpRpc('tools/call', { name, arguments: args })
          .then((res) => {
            setToolResult(res as typeof toolResult);
            iframeRef.current?.contentWindow?.postMessage(
              { jsonrpc: '2.0', id: msg.id, result: res },
              '*',
            );
            loadToolsAndLogs();
            onMutated();
          })
          .catch((err) => {
            iframeRef.current?.contentWindow?.postMessage(
              { jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: (err as Error).message } },
              '*',
            );
          });
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  function selectTool(name: string) {
    setSelectedTool(name);
    const sample = TOOL_SAMPLE_ARGS[name] ?? {};
    setArgsJson(JSON.stringify(sample, null, 2));
    setError(null);
  }

  async function runTool() {
    setRunning(true);
    setError(null);
    try {
      const parsedArgs = argsJson.trim() ? (JSON.parse(argsJson) as Record<string, unknown>) : {};
      const result = await mcpRpc<{
        isError?: boolean;
        content?: Array<{ type: string; text?: string }>;
        structuredContent?: Record<string, unknown>;
      }>('tools/call', { name: selectedTool, arguments: parsedArgs });
      setToolResult(result);

      const metaTool = tools.find((t) => t.name === selectedTool);
      const resourceUri =
        metaTool?._meta?.ui?.resourceUri ||
        (selectedTool === 'get_inventory_summary' && parsedArgs.view === 'overview'
          ? 'ui://stockroom/inventory-overview.html'
          : undefined);

      if (resourceUri) {
        const resRead = await mcpRpc<{ contents: Array<{ text: string }> }>('resources/read', {
          uri: resourceUri,
        });
        setAppHtml(resRead.contents[0]?.text || null);
      } else {
        setAppHtml(null);
      }

      await loadToolsAndLogs();
      if (!result.isError) onMutated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRunning(false);
    }
  }

  function copyConnectionConfig() {
    const snippet = JSON.stringify(
      {
        mcpServers: {
          stockroom: {
            url: mcpEndpoint,
            headers: {
              Authorization: `Bearer ${token}`,
            },
          },
        },
      },
      null,
      2,
    );
    navigator.clipboard?.writeText(snippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="space-y-6">
      {/* Remote MCP Connector Info */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Remote MCP Server &amp; Claude / ChatGPT Connector</h2>
          <p className="text-xs text-slate-500 mt-1">
            Streamable HTTP endpoint scoped to <strong className="text-slate-800">{auth.companyName}</strong> ({auth.role}) · OAuth 2.1 metadata at{' '}
            <span className="font-mono">/.well-known/oauth-protected-resource</span>
          </p>
          <div className="mt-2 font-mono text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-slate-800 inline-block">
            POST {mcpEndpoint}
          </div>
        </div>
        <button
          type="button"
          onClick={copyConnectionConfig}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 whitespace-nowrap shrink-0"
        >
          <Copy className="w-4 h-4" />
          {copied ? 'Copied Connector Config' : 'Copy Claude / ChatGPT Config'}
        </button>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Interactive MCP Tool Runner + MCP Apps Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Terminal className="w-4 h-4 text-teal-700" />
              MCP Tool Runner ({tools.length} tools)
            </h3>
          </div>

          <div>
            <label htmlFor="mcp-tool-select" className="block text-xs font-medium text-slate-700 mb-1">
              Select MCP Tool
            </label>
            <select
              id="mcp-tool-select"
              value={selectedTool}
              onChange={(e) => selectTool(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white font-mono"
            >
              {tools.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} {t._meta?.ui?.resourceUri ? '(MCP App)' : '(Plain Tool)'}
                </option>
              ))}
            </select>
            <p className="text-xs text-slate-500 mt-1.5">
              {tools.find((t) => t.name === selectedTool)?.description}
            </p>
          </div>

          <div>
            <label htmlFor="mcp-args" className="block text-xs font-medium text-slate-700 mb-1">
              Tool Arguments (JSON)
            </label>
            <textarea
              id="mcp-args"
              rows={7}
              value={argsJson}
              onChange={(e) => setArgsJson(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </div>

          <button
            type="button"
            disabled={running}
            onClick={runTool}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold disabled:opacity-50"
          >
            <Play className="w-4 h-4" />
            {running ? 'Executing over /mcp…' : 'Execute MCP Tool'}
          </button>
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Client Rendering Output</h3>
              <p className="text-xs text-slate-500">Switch between interactive MCP App widget and plain-tool fallback</p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setViewMode('mcp-app')}
                className={`px-3 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                  viewMode === 'mcp-app' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Interactive MCP App
              </button>
              <button
                type="button"
                onClick={() => setViewMode('plain-fallback')}
                className={`px-3 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                  viewMode === 'plain-fallback' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Plain-Tool Fallback
              </button>
            </div>
          </div>

          {!toolResult ? (
            <div className="flex-1 flex items-center justify-center py-16 text-center text-sm text-slate-500">
              Select a tool and click Execute MCP Tool to test live Streamable HTTP responses and MCP App rendering.
            </div>
          ) : viewMode === 'mcp-app' && appHtml ? (
            <div className="mt-4 flex-1 min-h-[430px] border border-slate-200 rounded-lg overflow-hidden bg-slate-50">
              <iframe
                ref={iframeRef}
                title="Stockroom MCP App Sandbox"
                sandbox="allow-scripts"
                srcDoc={appHtml}
                className="w-full h-[430px] border-0"
              />
            </div>
          ) : (
            <div className="mt-4 space-y-3 overflow-auto max-h-[380px]">
              {viewMode === 'mcp-app' && !appHtml && (
                <div className="text-xs text-slate-500">
                  This tool returns structured data directly without an attached UI widget (plain tool).
                </div>
              )}
              <div className={`p-3 rounded-lg border text-xs font-mono whitespace-pre-wrap ${toolResult.isError ? 'bg-red-50 border-red-200 text-red-800' : 'bg-slate-50 border-slate-200 text-slate-800'}`}>
                {toolResult.content?.map((c) => c.text).join('\n') || 'No text content'}
              </div>
              {toolResult.structuredContent && (
                <pre className="p-3 rounded-lg bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto">
                  {JSON.stringify(toolResult.structuredContent, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Audit Log Trail */}
      <section className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="border-b border-slate-100 pb-3">
          <h3 className="text-base font-semibold text-slate-900">Tenant Audit Log</h3>
          <p className="text-xs text-slate-500 mt-0.5">Every web, MCP, and Stripe action isolated to {auth.companyName}</p>
        </div>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                <th className="py-2.5 pr-3 font-medium">Timestamp</th>
                <th className="py-2.5 px-3 font-medium">Source</th>
                <th className="py-2.5 px-3 font-medium">Action</th>
                <th className="py-2.5 px-3 font-medium">Actor</th>
                <th className="py-2.5 pl-3 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {auditLogs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50/70">
                  <td className="py-2.5 pr-3 font-mono text-slate-500 whitespace-nowrap">
                    {new Date(log.created_at).toLocaleString()}
                  </td>
                  <td className="py-2.5 px-3 font-mono uppercase text-slate-700">{log.source}</td>
                  <td className="py-2.5 px-3 font-mono font-semibold text-slate-900">{log.action}</td>
                  <td className="py-2.5 px-3 text-slate-700">{log.actor_name || log.actor_email || 'System'}</td>
                  <td className="py-2.5 pl-3 font-mono text-slate-500 truncate max-w-xs">
                    {JSON.stringify(log.details)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
