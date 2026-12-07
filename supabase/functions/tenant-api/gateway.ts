// Pure TypeScript gateway for RelayPOS Tenant & AI Agent API (REST + OpenAPI 3.1 + Remote MCP)
// Zero Deno-only imports so Vitest can test routing, auth, OpenAPI, and MCP directly in Node.
// shortcut: audit logs & rate-limiting use Supabase Edge Function logs; add DB rate-limit when >50 active tenants.

export interface GatewayQueryInput {
  keyHash: string
  resource: string
  params: Record<string, unknown>
}

export interface GatewayQueryResult {
  ok: boolean
  status: number
  payload?: unknown
  error?: string
}

export type InvokeQueryFn = (input: GatewayQueryInput) => Promise<GatewayQueryResult>

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-api-key, x-client-info, apikey, content-type, mcp-session-id',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const PATH_RESOURCE_MAP: Record<string, string> = {
  '': 'health',
  health: 'health',
  'ai/briefing': 'briefing',
  briefing: 'briefing',
  sales: 'sales',
  cashflow: 'cashflow',
  inventory: 'inventory',
  shifts: 'shifts',
  customers: 'customers',
}

export const MCP_TOOLS = [
  {
    name: 'get_business_briefing',
    description:
      'Ringkasan eksekutif bisnis Zero-PII (omzet Cash vs QRIS, total OPEX, laba bersih, margin, saldo kantong, top 5 menu/paket, stok menipis, dan 7 shift terakhir). Gunakan ini terlebih dahulu sebelum menarik data mentah.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 365, default: 30, description: 'Rentang hari ke belakang (default 30).' },
        from: { type: 'string', description: 'Tanggal mulai YYYY-MM-DD (opsional).' },
        to: { type: 'string', description: 'Tanggal akhir YYYY-MM-DD (opsional).' },
        branch_id: { type: 'string', description: 'UUID cabang tertentu (opsional jika key lintas cabang).' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _resource: 'briefing',
  },
  {
    name: 'get_sales',
    description: 'Tarik daftar struk transaksi POS beserta rincian item Cafe & Carwash (Zero-PII, terpaginasi).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Tanggal mulai YYYY-MM-DD.' },
        to: { type: 'string', description: 'Tanggal akhir YYYY-MM-DD.' },
        status: { type: 'string', enum: ['Selesai', 'Pending', 'Batal'], description: 'Filter status bayar.' },
        branch_id: { type: 'string', description: 'UUID cabang (opsional).' },
        page: { type: 'integer', minimum: 1, default: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _resource: 'sales',
  },
  {
    name: 'get_cashflow',
    description: 'Tarik mutasi buku kas (cashflow) dan saldo kantong terkini (Cash, QRIS, Bank).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Tanggal mulai YYYY-MM-DD.' },
        to: { type: 'string', description: 'Tanggal akhir YYYY-MM-DD.' },
        pos: { type: 'string', description: 'Filter nama pos/kantong (mis. SALDO CASH).' },
        branch_id: { type: 'string', description: 'UUID cabang (opsional).' },
        page: { type: 'integer', minimum: 1, default: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _resource: 'cashflow',
  },
  {
    name: 'get_inventory',
    description: 'Tarik daftar stok gudang/bahan baku beserta kode barang dan filter stok menipis.',
    inputSchema: {
      type: 'object',
      properties: {
        low_stock: { type: 'boolean', default: false, description: 'Jika true, hanya tampilkan barang dengan stok <= min_stok.' },
        search: { type: 'string', description: 'Kata kunci nama produk (opsional).' },
        branch_id: { type: 'string', description: 'UUID cabang (opsional).' },
        page: { type: 'integer', minimum: 1, default: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _resource: 'inventory',
  },
  {
    name: 'get_shift_closings',
    description: 'Tarik histori tutup shift kasir (modal awal, penjualan tunai/digital, kas fisik, dan selisih laci).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Tanggal mulai YYYY-MM-DD.' },
        to: { type: 'string', description: 'Tanggal akhir YYYY-MM-DD.' },
        branch_id: { type: 'string', description: 'UUID cabang (opsional).' },
        page: { type: 'integer', minimum: 1, default: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _resource: 'shifts',
  },
  {
    name: 'get_customer_segments',
    description: 'Tarik segmen pelanggan (VIP, CHURN_RISK, REGULER, BARU), jumlah kunjungan, dan total belanja tanpa PII.',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Filter model kendaraan (opsional).' },
        page: { type: 'integer', minimum: 1, default: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _resource: 'customers',
  },
] as const

const MCP_TOOL_MAP = new Map<string, (typeof MCP_TOOLS)[number]>(MCP_TOOLS.map((t) => [t.name, t]))

export function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}

function extractApiKey(req: Request): string {
  const headerKey = (req.headers.get('x-api-key') || '').trim()
  if (headerKey) return headerKey

  const authHeader = (req.headers.get('authorization') || '').trim()
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim()
  }
  return ''
}

async function sha256Hex(raw: string): Promise<string> {
  const data = new TextEncoder().encode(raw)
  const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function getRelativePath(url: URL): string {
  const segments = url.pathname.split('/').filter(Boolean)
  const fnIdx = segments.lastIndexOf('tenant-api')
  const tail = fnIdx >= 0 ? segments.slice(fnIdx + 1) : segments
  const cleanTail = tail[0] === 'v1' ? tail.slice(1) : tail
  return cleanTail.join('/').toLowerCase()
}

function getBaseServerUrl(url: URL): string {
  const marker = '/functions/v1/tenant-api'
  const idx = url.pathname.indexOf(marker)
  if (idx >= 0) {
    return `${url.origin}${url.pathname.slice(0, idx + marker.length)}`
  }
  return `${url.origin}/functions/v1/tenant-api`
}

export function buildOpenApiSpec(serverUrl: string) {
  const dateParams = [
    { name: 'from', in: 'query', schema: { type: 'string' }, description: 'Tanggal mulai YYYY-MM-DD' },
    { name: 'to', in: 'query', schema: { type: 'string' }, description: 'Tanggal akhir YYYY-MM-DD' },
    { name: 'branch_id', in: 'query', schema: { type: 'string' }, description: 'UUID cabang (opsional)' },
  ]
  const pageParams = [
    { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
    { name: 'limit', in: 'query', schema: { type: 'integer', default: 100, maximum: 500 } },
  ]

  return {
    openapi: '3.1.0',
    info: {
      title: 'RelayPOS Tenant AI Agent API',
      version: '1.1.0',
      description: 'Read-only, Zero-PII, multi-tenant ERP & POS API untuk AI Agent (ChatGPT, Claude, Gemini, Antigravity).',
    },
    servers: [{ url: serverUrl }],
    security: [{ ApiKeyAuth: [] }],
    components: {
      securitySchemes: {
        ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'x-api-key' },
      },
    },
    paths: {
      '/v1/ai/briefing': {
        get: {
          operationId: 'getBusinessBriefing',
          summary: 'Ringkasan eksekutif bisnis Zero-PII (omzet Cash/QRIS, OPEX, laba, saldo kantong, top produk, stok kritis, shift)',
          parameters: [
            { name: 'days', in: 'query', schema: { type: 'integer', default: 30, minimum: 1, maximum: 365 } },
            ...dateParams,
          ],
          responses: { '200': { description: 'Executive business briefing JSON' } },
        },
      },
      '/v1/sales': {
        get: {
          operationId: 'getSales',
          summary: 'Daftar struk transaksi POS beserta rincian Cafe & Carwash (Zero-PII)',
          parameters: [
            ...dateParams,
            { name: 'status', in: 'query', schema: { type: 'string', enum: ['Selesai', 'Pending', 'Batal'] } },
            ...pageParams,
          ],
          responses: { '200': { description: 'Paginated sales transactions' } },
        },
      },
      '/v1/cashflow': {
        get: {
          operationId: 'getCashflow',
          summary: 'Mutasi kas dan saldo kantong terkini (Cash, QRIS, Bank)',
          parameters: [
            ...dateParams,
            { name: 'pos', in: 'query', schema: { type: 'string' } },
            ...pageParams,
          ],
          responses: { '200': { description: 'Paginated cashflow and pocket balances' } },
        },
      },
      '/v1/inventory': {
        get: {
          operationId: 'getInventory',
          summary: 'Daftar stok gudang & filter stok menipis',
          parameters: [
            { name: 'low_stock', in: 'query', schema: { type: 'boolean', default: false } },
            { name: 'search', in: 'query', schema: { type: 'string' } },
            { name: 'branch_id', in: 'query', schema: { type: 'string' } },
            ...pageParams,
          ],
          responses: { '200': { description: 'Paginated inventory items' } },
        },
      },
      '/v1/shifts': {
        get: {
          operationId: 'getShiftClosings',
          summary: 'Laporan tutup shift kasir & selisih laci',
          parameters: [...dateParams, ...pageParams],
          responses: { '200': { description: 'Paginated shift closing records' } },
        },
      },
      '/v1/customers': {
        get: {
          operationId: 'getCustomerSegments',
          summary: 'Segmen pelanggan & frekuensi kunjungan (Zero-PII)',
          parameters: [{ name: 'search', in: 'query', schema: { type: 'string' } }, ...pageParams],
          responses: { '200': { description: 'Paginated Zero-PII customer segments' } },
        },
      },
    },
  }
}

function parseQueryParams(url: URL): { ok: true; params: Record<string, unknown> } | { ok: false; error: string } {
  const params: Record<string, unknown> = {}
  const branchId = (url.searchParams.get('branch_id') || '').trim()
  if (branchId) {
    if (!UUID_RE.test(branchId)) {
      return { ok: false, error: 'INVALID_PARAM: branch_id harus berupa UUID valid.' }
    }
    params.branch_id = branchId
  }

  for (const key of ['from', 'to', 'status', 'pos', 'search']) {
    const val = (url.searchParams.get(key) || '').trim()
    if (val) params[key] = val
  }

  for (const numKey of ['page', 'limit', 'days']) {
    const raw = url.searchParams.get(numKey)
    if (raw !== null && raw !== '') {
      const parsed = Number.parseInt(raw, 10)
      if (Number.isFinite(parsed)) params[numKey] = parsed
    }
  }

  const lowStock = url.searchParams.get('low_stock')
  if (lowStock !== null) {
    params.low_stock = lowStock === 'true' || lowStock === '1'
  }

  return { ok: true, params }
}

function jsonRpcResult(id: unknown, result: unknown, status = 200) {
  return jsonResponse({ jsonrpc: '2.0', id: id ?? null, result }, status)
}

function jsonRpcError(id: unknown, code: number, message: string, status = 200) {
  return jsonResponse({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, status)
}

export function createTenantApiHandler({ invokeQuery }: { invokeQuery: InvokeQueryFn }) {
  return async function handleRequest(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') {
      return new Response('ok', { headers: CORS_HEADERS })
    }

    try {
      const url = new URL(req.url)
      const relPath = getRelativePath(url)

      // 1. Public OpenAPI 3.1 schema BEFORE auth check so ChatGPT/Gemini/tools can import by URL
      if (req.method === 'GET' && relPath === 'openapi.json') {
        return jsonResponse(buildOpenApiSpec(getBaseServerUrl(url)), 200)
      }

      // 2. Authenticate all data & MCP routes via x-api-key or Bearer rpos_live_...
      const rawKey = extractApiKey(req)
      if (!rawKey || !rawKey.startsWith('rpos_live_')) {
        return jsonResponse(
          { error: 'UNAUTHORIZED: Sertakan API key valid pada header x-api-key atau Authorization: Bearer rpos_live_...' },
          401
        )
      }
      const keyHash = await sha256Hex(rawKey)

      // 3. Remote MCP Streamable HTTP endpoint (POST /mcp)
      if (relPath === 'mcp') {
        if (req.method !== 'POST') {
          return jsonResponse({ error: 'Method not allowed on /mcp. Use POST JSON-RPC 2.0.' }, 405)
        }

        let rpcBody: { id?: unknown; method?: string; params?: Record<string, unknown> }
        try {
          rpcBody = await req.json()
        } catch {
          return jsonRpcError(null, -32700, 'Invalid JSON body', 400)
        }

        const method = rpcBody?.method || ''
        const rpcId = rpcBody?.id

        if (method !== 'tools/call') {
          const authRes = await invokeQuery({ keyHash, resource: 'health', params: {} })
          if (!authRes.ok) {
            return jsonResponse(
              { error: authRes.error || 'UNAUTHORIZED: API key tidak valid atau sudah dicabut.' },
              authRes.status || 401
            )
          }
        }

        if (method === 'notifications/initialized') {
          return new Response(null, { status: 202, headers: CORS_HEADERS })
        }
        if (method === 'ping') {
          return jsonRpcResult(rpcId, {})
        }
        if (method === 'initialize') {
          return jsonRpcResult(rpcId, {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'relaypos-tenant-api', version: '1.1.0' },
          })
        }
        if (method === 'tools/list') {
          const publicTools = MCP_TOOLS.map(({ _resource, ...tool }) => tool)
          return jsonRpcResult(rpcId, { tools: publicTools })
        }
        if (method === 'tools/call') {
          const toolName = String(rpcBody?.params?.name || '')
          const tool = MCP_TOOL_MAP.get(toolName)
          if (!tool) {
            return jsonRpcError(rpcId, -32602, `Unknown tool: ${toolName}`)
          }
          const args = (rpcBody?.params?.arguments || {}) as Record<string, unknown>
          if (args.branch_id && !UUID_RE.test(String(args.branch_id))) {
            return jsonRpcResult(rpcId, {
              content: [{ type: 'text', text: JSON.stringify({ error: 'INVALID_PARAM: branch_id harus berupa UUID valid.' }) }],
              isError: true,
            })
          }

          const res = await invokeQuery({ keyHash, resource: tool._resource, params: args })
          if (!res.ok) {
            return jsonRpcResult(rpcId, {
              content: [{ type: 'text', text: JSON.stringify({ error: res.error || 'Query failed', status: res.status }) }],
              isError: true,
            })
          }
          return jsonRpcResult(rpcId, {
            content: [{ type: 'text', text: JSON.stringify(res.payload) }],
            isError: false,
          })
        }

        return jsonRpcError(rpcId, -32601, `Method not found: ${method}`)
      }

      // 4. REST GET endpoints
      if (req.method !== 'GET') {
        return jsonResponse({ error: 'Method not allowed. Use GET for REST or POST /mcp.' }, 405)
      }

      const queryResource = (url.searchParams.get('resource') || '').trim().toLowerCase()
      const resource = queryResource || PATH_RESOURCE_MAP[relPath] || ''
      if (!resource) {
        return jsonResponse(
          { error: `NOT_FOUND: Endpoint "${relPath}" tidak tersedia. Lihat /v1/openapi.json.` },
          404
        )
      }

      const parsedParams = parseQueryParams(url)
      if (!parsedParams.ok) {
        return jsonResponse({ error: parsedParams.error }, 400)
      }

      const result = await invokeQuery({
        keyHash,
        resource,
        params: parsedParams.params,
      })

      if (!result.ok) {
        return jsonResponse({ error: result.error || 'Request failed' }, result.status || 400)
      }

      return jsonResponse(result.payload, result.status || 200)
    } catch (err) {
      return jsonResponse({ error: String((err as Error)?.message || err) }, 500)
    }
  }
}
