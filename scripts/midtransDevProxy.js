import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { resolveBillingPlan } from '../src/utils/licenseHelpers.js'

const KEY_FILE_NAME = 'MIDTRANS KEY.txt'
const SANDBOX_SNAP_URL = 'https://app.sandbox.midtrans.com/snap/v1/transactions'
const SANDBOX_API_BASE = 'https://api.sandbox.midtrans.com'

export function parseKeyValueFile(content) {
  const result = {}
  if (typeof content !== 'string' || !content) return result

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || !line.includes('=')) continue
    const eqIndex = line.indexOf('=')
    const key = line.slice(0, eqIndex).trim()
    let value = line.slice(eqIndex + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    if (key) result[key] = value.trim()
  }

  return result
}

let warnedPlaintextKeyFile = false

export function loadLocalMidtransConfig(rootDir, env = {}) {
  const keyFilePath = path.resolve(rootDir, KEY_FILE_NAME)
  let fileVars = {}
  if (fs.existsSync(keyFilePath)) {
    if (!warnedPlaintextKeyFile && !process.env.VITEST) {
      warnedPlaintextKeyFile = true
      console.warn('[RelayPOS] Membaca kunci Midtrans dari MIDTRANS KEY.txt (plaintext). Pindahkan ke .env.local atau npm run vault lalu hapus file tersebut.')
    }
    fileVars = parseKeyValueFile(fs.readFileSync(keyFilePath, 'utf-8'))
  }

  const rawEnv = String(
    env.MIDTRANS_ENV ||
      fileVars.MIDTRANS_ENV ||
      (env.MIDTRANS_IS_PRODUCTION === 'true' ? 'production' : 'sandbox')
  )
    .trim()
    .toLowerCase()

  if (rawEnv === 'production') {
    return {
      configured: false,
      reason: 'PRODUCTION_BLOCKED_IN_DEV',
      env: 'production',
      serverKey: '',
      clientKey: ''
    }
  }

  const serverKey = String(
    env.MIDTRANS_SERVER_KEY ||
      fileVars.MIDTRANS_SERVER_KEY ||
      fileVars.SERVER_KEY ||
      fileVars.SIGNATURE_KEY ||
      ''
  ).trim()
  const clientKey = String(
    env.MIDTRANS_CLIENT_KEY || fileVars.MIDTRANS_CLIENT_KEY || fileVars.CLIENT_KEY || ''
  ).trim()

  return {
    configured: Boolean(serverKey),
    serverKey,
    clientKey,
    env: 'sandbox'
  }
}

export function mapMidtransStatus(transactionStatus, fraudStatus) {
  const tx = String(transactionStatus || '').toLowerCase()
  const fraud = String(fraudStatus || '').toLowerCase()
  if (tx === 'settlement') return 'PAID'
  if (tx === 'capture') return fraud === 'deny' ? 'FAILED' : fraud === 'challenge' ? 'PENDING' : 'PAID'
  if (tx === 'pending') return 'PENDING'
  if (tx === 'expire') return 'EXPIRED'
  if (tx === 'refund' || tx === 'partial_refund' || tx === 'chargeback' || tx === 'partial_chargeback') {
    return 'REFUNDED'
  }
  if (tx === 'cancel' || tx === 'deny' || tx === 'failure') return 'FAILED'
  return 'PENDING'
}

function buildSafeFinishUrl(rawUrl, orderId) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return undefined
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
    parsed.searchParams.set('midtrans_order_id', orderId)
    return parsed.toString()
  } catch {
    return undefined
  }
}

function sendJson(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim()
      if (!raw) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('INVALID_JSON'))
      }
    })
    req.on('error', reject)
  })
}

async function fetchMidtransJson(url, init) {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(10000)
  })
  const rawText = await res.text()
  let data = null
  if (rawText) {
    try {
      data = JSON.parse(rawText)
    } catch {
      data = null
    }
  }
  return { res, data, rawText }
}

const AUTH_401_MESSAGE =
  'Midtrans Sandbox menolak Server Key (401 Unauthorized). Periksa kembali Server Key Sandbox di .env.local / midtrans.vault atau Midtrans Dashboard (Settings → Access Keys).'

export function createMidtransDevPlugin(rootDir, env = {}) {
  const devOrderPlans = new Map()
  return {
    name: 'relaypos-midtrans-dev-proxy',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const reqPath = (req.url || '').split('?')[0]
        if (reqPath !== '/__midtrans-dev/checkout') {
          next()
          return
        }

        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method not allowed' })
          return
        }

        const originHeader = req.headers.origin
        if (originHeader) {
          try {
            const originHost = new URL(originHeader).hostname
            if (originHost !== 'localhost' && originHost !== '127.0.0.1') {
              sendJson(res, 403, { error: 'Origin tidak diizinkan untuk dev proxy.' })
              return
            }
          } catch {
            sendJson(res, 403, { error: 'Origin tidak valid.' })
            return
          }
        }

        let body
        try {
          body = await readJsonBody(req)
        } catch {
          sendJson(res, 400, { error: 'Payload JSON tidak valid.' })
          return
        }

        const cfg = loadLocalMidtransConfig(rootDir, env)
        if (!cfg.configured) {
          sendJson(res, 503, {
            configured: false,
            error:
              cfg.reason === 'PRODUCTION_BLOCKED_IN_DEV'
                ? 'Dev proxy hanya mengizinkan Midtrans Sandbox.'
                : 'MIDTRANS_SERVER_KEY belum ditemukan di .env.local atau midtrans.vault (jalankan npm run vault -- midtrans-setup).'
          })
          return
        }

        const basicAuth = Buffer.from(`${cfg.serverKey}:`).toString('base64')
        const action = String(body?.action || 'create').toLowerCase()

        if (action === 'status') {
          const orderId = String(body?.order_id || '').trim()
          if (!orderId) {
            sendJson(res, 400, { error: 'order_id wajib diisi.' })
            return
          }

          let mtRes
          let mtJson
          try {
            const fetched = await fetchMidtransJson(
              `${SANDBOX_API_BASE}/v2/${encodeURIComponent(orderId)}/status`,
              {
                headers: { Authorization: `Basic ${basicAuth}`, Accept: 'application/json' }
              }
            )
            mtRes = fetched.res
            mtJson = fetched.data
          } catch (fetchErr) {
            const isTimeout = fetchErr?.name === 'TimeoutError'
            sendJson(res, 502, {
              error: isTimeout
                ? 'Koneksi ke Midtrans Sandbox timeout. Silakan coba lagi.'
                : 'Gagal menghubungi server Midtrans Sandbox.'
            })
            return
          }

          if (mtRes.status === 401) {
            sendJson(res, 401, { error: AUTH_401_MESSAGE })
            return
          }
          if (mtRes.status === 404 || mtJson?.status_code === '404') {
            sendJson(res, 200, { ok: true, status: 'PENDING', order_id: orderId })
            return
          }
          if (!mtJson) {
            sendJson(res, 502, { error: 'Respons Midtrans Sandbox tidak valid.' })
            return
          }
          if (!mtRes.ok) {
            sendJson(res, 502, {
              error: String(mtJson?.status_message || 'Gagal memeriksa status Midtrans Sandbox.')
            })
            return
          }

          const mapped = mapMidtransStatus(mtJson?.transaction_status, mtJson?.fraud_status)
          const planMeta = devOrderPlans.get(orderId) || null
          if (mapped === 'PAID') {
            devOrderPlans.delete(orderId)
          }
          sendJson(res, 200, {
            ok: true,
            status: mapped,
            order_id: orderId,
            plan: planMeta,
            transaction_status: mtJson?.transaction_status || null,
            payment_type: mtJson?.payment_type || null,
            gross_amount: mtJson?.gross_amount || null
          })
          return
        }

        let plan
        try {
          plan = resolveBillingPlan(body?.tier_code || 'pro', body?.billing_cycle || 'ANNUAL')
        } catch (planErr) {
          sendJson(res, 400, { error: planErr?.message || 'Paket lisensi tidak valid.' })
          return
        }

        const orderId = `RLPOS-SBX-${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`
        const finishUrl = buildSafeFinishUrl(body?.return_url, orderId)

        const snapPayload = {
          transaction_details: { order_id: orderId, gross_amount: plan.totalPrice },
          item_details: [
            {
              id: `${plan.tierCode}_${plan.billingCycle}`,
              price: plan.totalPrice,
              quantity: 1,
              name: `RelayPOS ${plan.planName} (${plan.durationMonths} bln)`.slice(0, 50)
            }
          ],
          customer_details: {
            first_name: String(body?.customer_name || 'Owner').slice(0, 40),
            email: typeof body?.customer_email === 'string' && body.customer_email.trim()
              ? body.customer_email.trim()
              : undefined
          }
        }
        if (finishUrl) {
          snapPayload.callbacks = { finish: finishUrl }
        }

        let mtRes
        let mtJson
        try {
          const fetched = await fetchMidtransJson(SANDBOX_SNAP_URL, {
            method: 'POST',
            headers: {
              Authorization: `Basic ${basicAuth}`,
              'Content-Type': 'application/json',
              Accept: 'application/json'
            },
            body: JSON.stringify(snapPayload)
          })
          mtRes = fetched.res
          mtJson = fetched.data
        } catch (fetchErr) {
          const isTimeout = fetchErr?.name === 'TimeoutError'
          sendJson(res, 502, {
            error: isTimeout
              ? 'Koneksi ke Midtrans Sandbox timeout. Silakan coba lagi.'
              : 'Gagal menghubungi server Midtrans Sandbox.'
          })
          return
        }

        if (mtRes.status === 401) {
          sendJson(res, 401, { error: AUTH_401_MESSAGE })
          return
        }
        if (!mtRes.ok || !mtJson?.redirect_url) {
          const errMessages = Array.isArray(mtJson?.error_messages) ? mtJson.error_messages : []
          sendJson(res, 502, {
            error: String(
              errMessages[0] || mtJson?.status_message || 'Gagal membuat transaksi Midtrans Sandbox.'
            )
          })
          return
        }

        devOrderPlans.set(orderId, {
          tenantId: body?.tenant_id || null,
          tierCode: plan.tierCode,
          billingCycle: plan.billingCycle,
          durationDays: plan.durationDays,
          maxBranches: plan.maxBranches,
          maxUsers: plan.maxUsers,
          totalPrice: plan.totalPrice
        })

        sendJson(res, 200, {
          ok: true,
          mode: 'midtrans_sandbox_dev',
          order_id: orderId,
          token: mtJson.token || null,
          redirect_url: mtJson.redirect_url,
          amount: plan.totalPrice,
          tier_code: plan.tierCode,
          billing_cycle: plan.billingCycle,
          duration_days: plan.durationDays,
          max_branches: plan.maxBranches,
          max_users: plan.maxUsers
        })
      })
    }
  }
}
