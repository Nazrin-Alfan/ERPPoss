import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-api-key, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
}

const VALID_RESOURCES = ['sales', 'cashflow', 'inventory', 'shifts', 'customers'] as const

const RESOURCE_SCOPE_MAP: Record<string, string> = {
  sales: 'read:sales',
  cashflow: 'read:cashflow',
  inventory: 'read:inventory',
  shifts: 'read:shifts',
  customers: 'read:customers',
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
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
  const hashBuf = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function resolveResource(url: URL): string {
  const queryRes = (url.searchParams.get('resource') || '').trim().toLowerCase()
  if (queryRes) return queryRes

  const segments = url.pathname.split('/').filter(Boolean)
  // Strip Supabase edge function prefix (/functions/v1/tenant-api or /tenant-api) and optional /v1
  const fnIdx = segments.lastIndexOf('tenant-api')
  const tail = fnIdx >= 0 ? segments.slice(fnIdx + 1) : segments
  const cleanTail = tail[0] === 'v1' ? tail.slice(1) : tail
  return (cleanTail[0] || '').toLowerCase()
}

function parsePagination(url: URL) {
  const pageRaw = Number.parseInt(url.searchParams.get('page') || '1', 10)
  const limitRaw = Number.parseInt(url.searchParams.get('limit') || '100', 10)
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 100
  const fromIdx = (page - 1) * limit
  const toIdx = fromIdx + limit - 1
  return { page, limit, fromIdx, toIdx }
}

function isValidIsoDate(val: string | null): val is string {
  return Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val))
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed. Only GET is supported.' }, 405)
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || ''
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: 'Server configuration missing.' }, 500)
    }

    const rawKey = extractApiKey(req)
    if (!rawKey || !rawKey.startsWith('rpos_live_')) {
      return jsonResponse(
        { error: 'UNAUTHORIZED: Sertakan API key valid pada header x-api-key atau Authorization: Bearer rpos_live_...' },
        401
      )
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey)
    const keyHash = await sha256Hex(rawKey)

    const { data: keyRow, error: keyErr } = await supabase
      .from('tenant_api_keys')
      .select('id, tenant_id, branch_id, name, key_prefix, scopes, is_active, expires_at')
      .eq('key_hash', keyHash)
      .maybeSingle()

    if (keyErr || !keyRow) {
      return jsonResponse({ error: 'UNAUTHORIZED: API key tidak dikenal.' }, 401)
    }

    if (!keyRow.is_active) {
      return jsonResponse({ error: 'FORBIDDEN: API key ini telah dicabut (revoked).' }, 403)
    }

    if (keyRow.expires_at && new Date(keyRow.expires_at).getTime() <= Date.now()) {
      return jsonResponse({ error: 'FORBIDDEN: API key sudah kadaluarsa.' }, 403)
    }

    // Verify tenant subscription is still active
    const { data: tenantRow } = await supabase
      .from('tenants')
      .select('id, nama, slug, business_type, is_active, subscription_status')
      .eq('id', keyRow.tenant_id)
      .maybeSingle()

    if (!tenantRow || tenantRow.is_active === false || tenantRow.subscription_status === 'SUSPENDED') {
      return jsonResponse({ error: 'FORBIDDEN: Status tenant tidak aktif atau ditangguhkan.' }, 403)
    }

    // Record usage timestamp (best-effort)
    await supabase
      .from('tenant_api_keys')
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', keyRow.id)

    const url = new URL(req.url)
    const resource = resolveResource(url)

    if (!resource || resource === 'health') {
      return jsonResponse({
        success: true,
        tenant: {
          id: tenantRow.id,
          nama: tenantRow.nama,
          slug: tenantRow.slug,
          business_type: tenantRow.business_type,
        },
        api_key: {
          name: keyRow.name,
          key_prefix: keyRow.key_prefix,
          branch_id: keyRow.branch_id,
          scopes: keyRow.scopes,
          expires_at: keyRow.expires_at,
        },
        endpoints: VALID_RESOURCES.map((r) => `/v1/${r}`),
      })
    }

    const requiredScope = RESOURCE_SCOPE_MAP[resource]
    if (!requiredScope) {
      return jsonResponse(
        { error: `NOT_FOUND: Endpoint "${resource}" tidak tersedia. Gunakan salah satu: ${VALID_RESOURCES.join(', ')}.` },
        404
      )
    }

    const grantedScopes: string[] = Array.isArray(keyRow.scopes) ? keyRow.scopes : []
    if (!grantedScopes.includes(requiredScope)) {
      return jsonResponse(
        { error: `FORBIDDEN: API key ini tidak memiliki scope "${requiredScope}".` },
        403
      )
    }

    const { page, limit, fromIdx, toIdx } = parsePagination(url)
    const fromDate = url.searchParams.get('from')
    const toDate = url.searchParams.get('to')
    const requestedBranchId = (url.searchParams.get('branch_id') || '').trim() || null
    const effectiveBranchId = keyRow.branch_id || requestedBranchId

    // 1. SALES (struk + cafe + carwash)
    if (resource === 'sales') {
      let query = supabase
        .from('struk')
        .select(
          'id_struk, tenant_id, branch_id, tanggal, jam, kasir, nama_pelanggan, metode_bayar, status_bayar, subtotal, diskon, pajak, biaya_inap, total_tagihan, nominal_cash, nominal_qris, nominal_transfer, uang_diterima, kembalian, waktu_dibayar, created_at, cafe(nama_menu, qty, harga_satuan, subtotal), carwash(paket, plat, model, ukuran, variant, harga, kehadiran, status, no_telepon)',
          { count: 'exact' }
        )
        .eq('tenant_id', keyRow.tenant_id)
        .order('tanggal', { ascending: false })
        .order('jam', { ascending: false })
        .range(fromIdx, toIdx)

      if (effectiveBranchId) query = query.eq('branch_id', effectiveBranchId)
      if (isValidIsoDate(fromDate)) query = query.gte('tanggal', fromDate)
      if (isValidIsoDate(toDate)) query = query.lte('tanggal', toDate)

      const statusFilter = (url.searchParams.get('status') || '').trim()
      if (statusFilter) query = query.eq('status_bayar', statusFilter)

      const { data, error, count } = await query
      if (error) return jsonResponse({ error: error.message }, 400)

      return jsonResponse({
        success: true,
        resource: 'sales',
        tenant_id: keyRow.tenant_id,
        branch_id: effectiveBranchId,
        pagination: { page, limit, total: count ?? (data?.length || 0) },
        data: data || [],
      })
    }

    // 2. CASHFLOW (mutasi cashflow + ringkasan saldo kantong v_pocket_balances)
    if (resource === 'cashflow') {
      let cfQuery = supabase
        .from('cashflow')
        .select(
          'id, tenant_id, branch_id, id_cashflow, id_sumber, tanggal, keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran, pos, pocket_id, created_at',
          { count: 'exact' }
        )
        .eq('tenant_id', keyRow.tenant_id)
        .order('tanggal', { ascending: false })
        .order('created_at', { ascending: false })
        .range(fromIdx, toIdx)

      let pocketQuery = supabase
        .from('v_pocket_balances')
        .select('id, tenant_id, branch_id, pos, label, tipe, opening_balance, total_in, total_out, current_balance, tx_count, balance_source')
        .eq('tenant_id', keyRow.tenant_id)

      if (effectiveBranchId) {
        cfQuery = cfQuery.eq('branch_id', effectiveBranchId)
        pocketQuery = pocketQuery.eq('branch_id', effectiveBranchId)
      }
      if (isValidIsoDate(fromDate)) cfQuery = cfQuery.gte('tanggal', fromDate)
      if (isValidIsoDate(toDate)) cfQuery = cfQuery.lte('tanggal', toDate)

      const posFilter = (url.searchParams.get('pos') || '').trim()
      if (posFilter) cfQuery = cfQuery.eq('pos', posFilter)

      const [cfRes, pocketRes] = await Promise.all([cfQuery, pocketQuery])
      if (cfRes.error) return jsonResponse({ error: cfRes.error.message }, 400)

      return jsonResponse({
        success: true,
        resource: 'cashflow',
        tenant_id: keyRow.tenant_id,
        branch_id: effectiveBranchId,
        pagination: { page, limit, total: cfRes.count ?? (cfRes.data?.length || 0) },
        pockets: pocketRes.data || [],
        data: cfRes.data || [],
      })
    }

    // 3. INVENTORY (stok_barang)
    if (resource === 'inventory') {
      let invQuery = supabase
        .from('stok_barang')
        .select(
          'id, tenant_id, branch_id, sku, nama_produk, gudang, kategori, satuan, stok, min_stok, harga_satuan, is_active, updated_at',
          { count: 'exact' }
        )
        .eq('tenant_id', keyRow.tenant_id)
        .order('nama_produk', { ascending: true })
        .range(fromIdx, toIdx)

      if (effectiveBranchId) invQuery = invQuery.eq('branch_id', effectiveBranchId)

      const search = (url.searchParams.get('search') || '').trim()
      if (search) invQuery = invQuery.ilike('nama_produk', `%${search}%`)

      const { data, error, count } = await invQuery
      if (error) return jsonResponse({ error: error.message }, 400)

      const lowStockOnly = url.searchParams.get('low_stock') === 'true'
      const rows = lowStockOnly
        ? (data || []).filter((item) => Number(item.stok || 0) <= Number(item.min_stok || 0))
        : data || []

      return jsonResponse({
        success: true,
        resource: 'inventory',
        tenant_id: keyRow.tenant_id,
        branch_id: effectiveBranchId,
        pagination: { page, limit, total: lowStockOnly ? rows.length : (count ?? rows.length) },
        data: rows,
      })
    }

    // 4. SHIFTS (cashier_shift_closings)
    if (resource === 'shifts') {
      let shiftQuery = supabase
        .from('cashier_shift_closings')
        .select(
          'id, tenant_id, branch_id, tanggal, kasir, modal_awal, penjualan_tunai, penjualan_digital, pengeluaran_kasir, tukar_uang_keluar, ekspektasi_kas, kas_fisik, selisih, catatan, closed_at, created_at',
          { count: 'exact' }
        )
        .eq('tenant_id', keyRow.tenant_id)
        .order('tanggal', { ascending: false })
        .order('closed_at', { ascending: false })
        .range(fromIdx, toIdx)

      if (effectiveBranchId) shiftQuery = shiftQuery.eq('branch_id', effectiveBranchId)
      if (isValidIsoDate(fromDate)) shiftQuery = shiftQuery.gte('tanggal', fromDate)
      if (isValidIsoDate(toDate)) shiftQuery = shiftQuery.lte('tanggal', toDate)

      const { data, error, count } = await shiftQuery
      if (error) return jsonResponse({ error: error.message }, 400)

      return jsonResponse({
        success: true,
        resource: 'shifts',
        tenant_id: keyRow.tenant_id,
        branch_id: effectiveBranchId,
        pagination: { page, limit, total: count ?? (data?.length || 0) },
        data: data || [],
      })
    }

    // 5. CUSTOMERS (crm_customers)
    if (resource === 'customers') {
      let custQuery = supabase
        .from('crm_customers')
        .select('*', { count: 'exact' })
        .eq('tenant_id', keyRow.tenant_id)
        .order('updated_at', { ascending: false })
        .range(fromIdx, toIdx)

      const search = (url.searchParams.get('search') || '').trim()
      if (search) custQuery = custQuery.ilike('plat', `%${search}%`)

      const { data, error, count } = await custQuery
      if (error) return jsonResponse({ error: error.message }, 400)

      return jsonResponse({
        success: true,
        resource: 'customers',
        tenant_id: keyRow.tenant_id,
        branch_id: effectiveBranchId,
        pagination: { page, limit, total: count ?? (data?.length || 0) },
        data: data || [],
      })
    }

    return jsonResponse({ error: 'Unknown resource' }, 404)
  } catch (err) {
    return jsonResponse({ error: String((err as Error)?.message || err) }, 500)
  }
})
