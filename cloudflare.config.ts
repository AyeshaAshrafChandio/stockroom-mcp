// Cloudflare CLI (cf 1.0+) typed deployment configuration for Stockroom AI Remote MCP Server
// Deploy with: npx cf deploy

export default {
  name: 'stockroom-mcp-worker',
  main: 'workers/mcp-worker.ts',
  compatibilityDate: '2026-12-13',
  compatibilityFlags: ['nodejs_compat'],
  observability: {
    enabled: true,
  },
  bindings: {
    // Configure Hyperdrive pointing to Neon PostgreSQL with query caching disabled for RLS safety
    // hyperdrive: [{ binding: 'HYPERDRIVE', id: '<your-hyperdrive-id>' }],
  },
};
