export type BillingCycle = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL'
export type TierCode = 'starter' | 'pro' | 'enterprise'

export const SKEMA_B2_CATALOG: Record<
  TierCode,
  {
    name: string
    maxBranches: number
    maxUsers: number
    cycles: Record<BillingCycle, { amount: number; durationDays: number }>
  }
> = {
  starter: {
    name: 'RelayPOS Starter',
    maxBranches: 1,
    maxUsers: 3,
    cycles: {
      MONTHLY: { amount: 79000, durationDays: 30 },
      QUARTERLY: { amount: 207000, durationDays: 90 },
      ANNUAL: { amount: 720000, durationDays: 365 },
    },
  },
  pro: {
    name: 'RelayPOS Pro',
    maxBranches: 1,
    maxUsers: 15,
    cycles: {
      MONTHLY: { amount: 199000, durationDays: 30 },
      QUARTERLY: { amount: 537000, durationDays: 90 },
      ANNUAL: { amount: 1788000, durationDays: 365 },
    },
  },
  enterprise: {
    name: 'RelayPOS Enterprise',
    maxBranches: 3,
    maxUsers: 50,
    cycles: {
      MONTHLY: { amount: 399000, durationDays: 30 },
      QUARTERLY: { amount: 1047000, durationDays: 90 },
      ANNUAL: { amount: 3588000, durationDays: 365 },
    },
  },
}

const TIER_ALIASES: Record<string, TierCode> = {
  starter: 'starter',
  basic: 'starter',
  basic_annual: 'starter',
  starter_monthly: 'starter',
  starter_quarterly: 'starter',
  starter_annual: 'starter',
  pro: 'pro',
  pro_monthly: 'pro',
  pro_quarterly: 'pro',
  pro_annual: 'pro',
  enterprise: 'enterprise',
  enterprise_monthly: 'enterprise',
  enterprise_quarterly: 'enterprise',
  enterprise_annual: 'enterprise',
  enterprise_founder: 'enterprise',
  ultimate: 'enterprise',
}

export function resolveServerBillingPlan(rawTier: string, rawCycle: string = 'ANNUAL') {
  const tierCode = TIER_ALIASES[String(rawTier || '').trim().toLowerCase()]
  if (!tierCode) {
    throw new Error(`INVALID_TIER: Paket "${rawTier}" tidak terdaftar pada katalog Skema B2.`)
  }
  const cycle = String(rawCycle || 'ANNUAL').trim().toUpperCase() as BillingCycle
  const spec = SKEMA_B2_CATALOG[tierCode]
  const cycleSpec = spec.cycles[cycle]
  if (!cycleSpec) {
    throw new Error(`INVALID_CYCLE: Siklus tagihan "${rawCycle}" tidak valid.`)
  }
  const cycleLabel = cycle === 'MONTHLY' ? '1 Bulan' : cycle === 'QUARTERLY' ? '3 Bulan' : '1 Tahun'
  return {
    tierCode,
    billingCycle: cycle,
    amount: cycleSpec.amount,
    durationDays: cycleSpec.durationDays,
    maxBranches: spec.maxBranches,
    maxUsers: spec.maxUsers,
    label: `${spec.name} (${cycleLabel})`,
  }
}

export async function computeMidtransSignature(
  orderId: string,
  statusCode: string,
  grossAmount: string,
  serverKey: string
): Promise<string> {
  const data = new TextEncoder().encode(`${orderId}${statusCode}${grossAmount}${serverKey}`)
  const digest = await crypto.subtle.digest('SHA-512', data)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

export async function verifyMidtransSignature(params: {
  orderId: string
  statusCode: string
  grossAmount: string
  signatureKey: string
  serverKey: string
}): Promise<boolean> {
  const { orderId, statusCode, grossAmount, signatureKey, serverKey } = params
  if (!orderId || !statusCode || !grossAmount || !signatureKey || !serverKey) return false
  const expected = await computeMidtransSignature(orderId, statusCode, grossAmount, serverKey)
  return timingSafeEqual(expected.toLowerCase(), String(signatureKey).trim().toLowerCase())
}

export function mapMidtransTransactionState(
  transactionStatus: string,
  fraudStatus: string = ''
): 'PAID' | 'PENDING' | 'EXPIRED' | 'FAILED' | 'REFUNDED' {
  const status = String(transactionStatus || '').trim().toLowerCase()
  const fraud = String(fraudStatus || '').trim().toLowerCase()

  if (status === 'settlement') return 'PAID'
  if (status === 'capture') return fraud === 'challenge' || fraud === 'deny' ? (fraud === 'deny' ? 'FAILED' : 'PENDING') : 'PAID'
  if (status === 'pending' || status === 'authorize') return 'PENDING'
  if (status === 'expire') return 'EXPIRED'
  if (status === 'refund' || status === 'partial_refund' || status === 'chargeback' || status === 'partial_chargeback') {
    return 'REFUNDED'
  }
  if (status === 'cancel' || status === 'deny' || status === 'failure') return 'FAILED'
  return 'PENDING'
}
