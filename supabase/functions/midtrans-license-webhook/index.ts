import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { mapMidtransTransactionState, verifyMidtransSignature } from '../_shared/midtransCore.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function jsonRes(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonRes({ error: 'Method not allowed' }, 405)

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || ''
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
    const midtransKey = (Deno.env.get('MIDTRANS_SERVER_KEY') || '').trim()

    if (!supabaseUrl || !serviceRoleKey || !midtransKey) {
      return jsonRes({ error: 'Server configuration missing.' }, 500)
    }

    const body = await req.json()
    const orderId = String(body?.order_id || '').trim()
    const statusCode = String(body?.status_code || '').trim()
    const grossAmount = String(body?.gross_amount || '').trim()
    const signatureKey = String(body?.signature_key || '').trim()

    const isValidSig = await verifyMidtransSignature({
      orderId,
      statusCode,
      grossAmount,
      signatureKey,
      serverKey: midtransKey,
    })
    if (!isValidSig) {
      return jsonRes({ error: 'Invalid Midtrans signature.' }, 401)
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey)
    const { data: order, error: orderErr } = await supabase
      .from('license_payment_orders')
      .select('id, order_id, amount, status, fulfilled_at')
      .eq('order_id', orderId)
      .maybeSingle()

    if (orderErr) {
      return jsonRes({ error: 'Database lookup failed.' }, 500)
    }
    if (!order) {
      return jsonRes({ error: 'Order not found.' }, 404)
    }

    const parsedGross = Number(grossAmount)
    if (!Number.isFinite(parsedGross) || Math.abs(parsedGross - Number(order.amount)) >= 0.005) {
      return jsonRes({ error: 'Gross amount mismatch.' }, 400)
    }

    const mapped = mapMidtransTransactionState(body?.transaction_status, body?.fraud_status)

    if (mapped === 'PAID') {
      const { data: fulfill, error: fErr } = await supabase.rpc('fn_fulfill_license_payment_order', {
        p_order_id: orderId,
        p_midtrans_tx_id: body?.transaction_id || null,
        p_payment_type: body?.payment_type || null,
        p_raw_notification: body,
      })
      if (fErr) return jsonRes({ error: fErr.message }, 500)
      return jsonRes({ ok: true, order_id: orderId, status: 'PAID', fulfillment: fulfill })
    }

    if (mapped === 'REFUNDED') {
      const { data: refundRes, error: rErr } = await supabase.rpc('fn_handle_license_payment_refund', {
        p_order_id: orderId,
        p_raw_notification: body,
      })
      if (rErr) return jsonRes({ error: rErr.message }, 500)
      return jsonRes({ ok: true, order_id: orderId, status: 'REFUNDED', refund: refundRes })
    }

    if (mapped === 'EXPIRED' || mapped === 'FAILED') {
      await supabase
        .from('license_payment_orders')
        .update({
          status: mapped,
          midtrans_transaction_id: body?.transaction_id || null,
          payment_type: body?.payment_type || null,
          raw_notification: body,
          updated_at: new Date().toISOString(),
        })
        .eq('order_id', orderId)
        .eq('status', 'PENDING')
    } else {
      await supabase
        .from('license_payment_orders')
        .update({
          midtrans_transaction_id: body?.transaction_id || null,
          payment_type: body?.payment_type || null,
          raw_notification: body,
          updated_at: new Date().toISOString(),
        })
        .eq('order_id', orderId)
        .eq('status', 'PENDING')
    }

    return jsonRes({ ok: true, order_id: orderId, status: mapped })
  } catch (err) {
    return jsonRes({ error: String((err as Error)?.message || err) }, 500)
  }
})
