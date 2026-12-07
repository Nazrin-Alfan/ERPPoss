import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { mapMidtransTransactionState, resolveServerBillingPlan } from '../_shared/midtransCore.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function jsonRes(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

async function fetchMidtransJson(url: string, init: RequestInit) {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(10000),
  })
  const rawText = await res.text()
  let data: Record<string, unknown> | null = null
  if (rawText) {
    try {
      data = JSON.parse(rawText) as Record<string, unknown>
    } catch {
      data = null
    }
  }
  return { res, data, rawText }
}

function isAllowedAppOrigin(origin: string): boolean {
  const configured = (Deno.env.get('ALLOWED_APP_ORIGINS') || Deno.env.get('APP_ORIGIN') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (configured.includes(origin)) return true
  try {
    const parsed = new URL(origin)
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.pages.dev')) return true
  } catch {
    return false
  }
  return false
}

function buildSafeFinishUrl(rawUrl: unknown, orderId: string, reqOrigin: string | null): string | undefined {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return undefined
  try {
    const u = new URL(rawUrl.trim())
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
    const originAllowed = isAllowedAppOrigin(u.origin) || (reqOrigin && u.origin === reqOrigin && isAllowedAppOrigin(reqOrigin))
    if (!originAllowed) return undefined
    u.searchParams.set('midtrans_order_id', orderId)
    return u.toString()
  } catch {
    return undefined
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonRes({ error: 'Method not allowed' }, 405)

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || ''
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
    const midtransKey = (Deno.env.get('MIDTRANS_SERVER_KEY') || '').trim()
    const isProduction = Deno.env.get('MIDTRANS_IS_PRODUCTION') === 'true'

    if (!supabaseUrl || !serviceRoleKey || !midtransKey) {
      return jsonRes({ error: 'Konfigurasi Midtrans server belum disetel.' }, 500)
    }

    const authHeader = req.headers.get('Authorization') || ''
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim()
    if (!jwt) return jsonRes({ error: 'UNAUTHORIZED: Token login diperlukan.' }, 401)

    const supabase = createClient(supabaseUrl, serviceRoleKey)
    const { data: userData, error: userErr } = await supabase.auth.getUser(jwt)
    if (userErr || !userData?.user) {
      return jsonRes({ error: 'UNAUTHORIZED: Sesi pengguna tidak valid.' }, 401)
    }

    const { data: prof, error: profErr } = await supabase
      .from('profiles')
      .select('id, tenant_id, role, is_active, nama, email')
      .eq('id', userData.user.id)
      .maybeSingle()

    if (profErr || !prof || prof.is_active !== true) {
      return jsonRes({ error: 'FORBIDDEN: Profil pengguna tidak aktif.' }, 403)
    }

    const roleNorm = String(prof.role || '').trim().toLowerCase()
    const isSuperAdmin = ['super admin', 'super_admin', 'superadmin'].includes(roleNorm)
    if (!isSuperAdmin && roleNorm !== 'owner') {
      return jsonRes({ error: 'FORBIDDEN: Hanya Owner atau Super Admin yang dapat melakukan pembayaran lisensi.' }, 403)
    }

    const body = await req.json()
    const requestedTenantId = body?.tenant_id || prof.tenant_id
    if (!isSuperAdmin && requestedTenantId !== prof.tenant_id) {
      return jsonRes({ error: 'TENANT_FORBIDDEN: Akses lintas tenant ditolak.' }, 403)
    }
    if (!requestedTenantId) {
      return jsonRes({ error: 'TENANT_REQUIRED: Tenant tidak ditemukan.' }, 400)
    }

    const basicAuth = btoa(`${midtransKey}:`)
    const action = String(body?.action || 'create').toLowerCase()

    if (action === 'status') {
      const orderId = String(body?.order_id || '').trim()
      if (!orderId) return jsonRes({ error: 'order_id wajib diisi.' }, 400)

      const { data: order, error: orderErr } = await supabase
        .from('license_payment_orders')
        .select('*')
        .eq('order_id', orderId)
        .eq('tenant_id', requestedTenantId)
        .maybeSingle()

      if (orderErr || !order) return jsonRes({ error: 'Order pembayaran tidak ditemukan.' }, 404)
      if (order.status === 'PAID' && order.fulfilled_at) {
        return jsonRes({ ok: true, status: 'PAID', order_id: orderId, already_fulfilled: true })
      }

      const apiBase = isProduction ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com'
      let mtRes: Response
      let mtJson: Record<string, unknown> | null = null
      try {
        const fetched = await fetchMidtransJson(`${apiBase}/v2/${encodeURIComponent(orderId)}/status`, {
          headers: { Authorization: `Basic ${basicAuth}`, Accept: 'application/json' },
        })
        mtRes = fetched.res
        mtJson = fetched.data
      } catch (fetchErr) {
        const isTimeout = (fetchErr as Error)?.name === 'TimeoutError'
        return jsonRes(
          { error: isTimeout ? 'Koneksi ke Midtrans timeout. Silakan coba lagi.' : 'Gagal menghubungi server Midtrans.' },
          502
        )
      }
      if (!mtJson && mtRes.status !== 404) {
        return jsonRes({ error: 'Respons Midtrans tidak valid. Silakan coba beberapa saat lagi.' }, 502)
      }
      if (!mtRes.ok && mtRes.status !== 404) {
        return jsonRes({ error: String(mtJson?.status_message || 'Gagal memeriksa status Midtrans.') }, 502)
      }
      if (mtRes.status === 404 || mtJson?.status_code === '404') {
        return jsonRes({ ok: true, status: 'PENDING', order_id: orderId })
      }

      const mapped = mapMidtransTransactionState(
        String(mtJson?.transaction_status || ''),
        String(mtJson?.fraud_status || '')
      )
      if (mapped === 'PAID') {
        const parsedGross = Number(mtJson?.gross_amount)
        if (!Number.isFinite(parsedGross) || Math.abs(parsedGross - Number(order.amount)) >= 0.005) {
          return jsonRes({ error: 'Gross amount mismatch.' }, 400)
        }
        const { data: fulfill, error: fErr } = await supabase.rpc('fn_fulfill_license_payment_order', {
          p_order_id: orderId,
          p_midtrans_tx_id: mtJson?.transaction_id || null,
          p_payment_type: mtJson?.payment_type || null,
          p_raw_notification: mtJson,
        })
        if (fErr) return jsonRes({ error: fErr.message }, 500)
        return jsonRes({ ok: true, status: 'PAID', order_id: orderId, fulfillment: fulfill })
      }

      if (mapped === 'REFUNDED') {
        const { data: refundRes, error: rErr } = await supabase.rpc('fn_handle_license_payment_refund', {
          p_order_id: orderId,
          p_raw_notification: mtJson,
        })
        if (rErr) return jsonRes({ error: rErr.message }, 500)
        return jsonRes({ ok: true, status: 'REFUNDED', order_id: orderId, refund: refundRes })
      }

      if (mapped === 'EXPIRED' || mapped === 'FAILED') {
        await supabase
          .from('license_payment_orders')
          .update({ status: mapped, raw_notification: mtJson, updated_at: new Date().toISOString() })
          .eq('order_id', orderId)
          .eq('status', 'PENDING')
      }

      return jsonRes({ ok: true, status: mapped, order_id: orderId })
    }

    const plan = resolveServerBillingPlan(body?.tier_code || 'pro', body?.billing_cycle || 'ANNUAL')
    const orderId = `RLPOS-${crypto.randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`
    const finishUrl = buildSafeFinishUrl(body?.return_url, orderId, req.headers.get('origin'))

    const { error: insErr } = await supabase.from('license_payment_orders').insert({
      order_id: orderId,
      tenant_id: requestedTenantId,
      created_by: prof.id,
      tier_code: plan.tierCode,
      billing_cycle: plan.billingCycle,
      duration_days: plan.durationDays,
      amount: plan.amount,
      status: 'PENDING',
    })
    if (insErr) return jsonRes({ error: insErr.message }, 500)

    const snapBase = isProduction ? 'https://app.midtrans.com' : 'https://app.sandbox.midtrans.com'
    const snapPayload: Record<string, unknown> = {
      transaction_details: { order_id: orderId, gross_amount: plan.amount },
      item_details: [
        {
          id: `${plan.tierCode}_${plan.billingCycle}`,
          price: plan.amount,
          quantity: 1,
          name: plan.label.slice(0, 50),
        },
      ],
      customer_details: {
        first_name: (prof.nama || 'Owner').slice(0, 40),
        email: prof.email || userData.user.email || undefined,
      },
    }
    if (finishUrl) {
      snapPayload.callbacks = { finish: finishUrl }
    }

    let snapRes: Response
    let snapJson: Record<string, unknown> | null = null
    let snapRawText = ''
    try {
      const fetched = await fetchMidtransJson(`${snapBase}/snap/v1/transactions`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(snapPayload),
      })
      snapRes = fetched.res
      snapJson = fetched.data
      snapRawText = fetched.rawText
    } catch (fetchErr) {
      const errMsg = String((fetchErr as Error)?.message || fetchErr)
      await supabase
        .from('license_payment_orders')
        .update({
          status: 'FAILED',
          raw_notification: { error: errMsg },
          updated_at: new Date().toISOString(),
        })
        .eq('order_id', orderId)
      const isTimeout = (fetchErr as Error)?.name === 'TimeoutError'
      return jsonRes(
        { error: isTimeout ? 'Koneksi ke Midtrans timeout. Silakan coba lagi.' : 'Gagal menghubungi server Midtrans.' },
        502
      )
    }

    if (!snapRes.ok || !snapJson?.redirect_url) {
      const errMessages = Array.isArray(snapJson?.error_messages) ? snapJson.error_messages : []
      await supabase
        .from('license_payment_orders')
        .update({
          status: 'FAILED',
          raw_notification: snapJson ?? { status: snapRes.status, body: snapRawText.slice(0, 500) },
          updated_at: new Date().toISOString(),
        })
        .eq('order_id', orderId)
      return jsonRes(
        { error: String(errMessages[0] || snapJson?.status_message || 'Gagal membuat transaksi Midtrans Snap.') },
        502
      )
    }

    await supabase
      .from('license_payment_orders')
      .update({
        snap_token: snapJson.token || null,
        snap_redirect_url: snapJson.redirect_url,
        updated_at: new Date().toISOString(),
      })
      .eq('order_id', orderId)

    return jsonRes({
      ok: true,
      order_id: orderId,
      token: snapJson.token,
      redirect_url: snapJson.redirect_url,
      amount: plan.amount,
      tier_code: plan.tierCode,
      billing_cycle: plan.billingCycle,
      duration_days: plan.durationDays,
    })
  } catch (err) {
    return jsonRes({ error: String((err as Error)?.message || err) }, 500)
  }
})
