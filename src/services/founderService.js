/**
 * founderService.js
 * Domain Service layer untuk Solo Founder Mission Control (Platform God-Mode)
 * Mengelola metrik SaaS global, aktivasi/kill-switch lisensi, dan impersonasi tenant.
 */

import { generateSerialLicenseKey } from '../utils/superAdminHelpers'

// Nilai standar estimasi MRR per plan (Skema B2)
const PLAN_PRICING = {
  ENTERPRISE: 399000,
  PRO_ANNUAL: 149000,
  PRO: 199000,
  BASIC: 79000,
  STARTER: 79000,
  TRIAL: 0
}

/**
 * Menghitung metrik global platform SaaS untuk Solo Founder
 */
export function calculateFounderPlatformMetrics({
  tenants = [],
  transactions = []
}) {
  const totalTenants = tenants.length
  const isTenantInactive = (t) => {
    const statusUpper = String(t?.status || t?.subscription_status || 'ACTIVE').toUpperCase().trim()
    return t?.is_active === false || ['SUSPENDED', 'ARCHIVED', 'INACTIVE'].includes(statusUpper)
  }
  const activeTenants = tenants.filter(t => !isTenantInactive(t)).length
  const suspendedTenants = totalTenants - activeTenants

  // GMV Platform (Total transaksi sukses dari seluruh tenant di sistem)
  const validTx = transactions.filter(t => t && t.status !== 'Batal' && t.status !== 'Void' && t.status_bayar !== 'Batal' && t.status_bayar !== 'Pending')
  const platformGMV = validTx.reduce((sum, t) => sum + (Number(t.total_tagihan || t.total_biaya) || 0), 0)
  const totalPlatformTransactions = validTx.length

  // Estimasi MRR (Monthly Recurring Revenue) platform
  const estimatedMRR = tenants.reduce((sum, t) => {
    if (isTenantInactive(t)) return sum
    const planKey = (t.plan || 'BASIC').toUpperCase()
    return sum + (PLAN_PRICING[planKey] ?? PLAN_PRICING.BASIC)
  }, 0)

  // Estimasi ARR (Annual Recurring Revenue)
  const estimatedARR = estimatedMRR * 12

  return {
    totalTenants,
    activeTenants,
    suspendedTenants,
    platformGMV,
    totalPlatformTransactions,
    estimatedMRR,
    estimatedARR
  }
}

/**
 * Mengubah status langganan tenant (Aktivasi / Kill Switch Pembekuan Akun)
 */
export function toggleTenantSubscriptionStatus(tenant, makeActive = true) {
  if (!tenant) return null

  return {
    ...tenant,
    is_active: makeActive,
    subscription_status: makeActive ? 'ACTIVE' : 'SUSPENDED',
    updated_at: new Date().toISOString()
  }
}

/**
 * Memperpanjang masa aktif dan/atau mengubah paket lisensi tenant
 */
export function generateLicenseRenewalPayload(tenant, addMonths = 12, targetPlan = null) {
  if (!tenant) return null

  const months = Math.max(0, Number(addMonths) || 0)
  const resolvedPlan = String(targetPlan || tenant.plan || 'pro').toLowerCase()
  const parsedExpiry = tenant.license_expires_at ? new Date(tenant.license_expires_at) : null
  const hasValidExpiry = parsedExpiry && !Number.isNaN(parsedExpiry.getTime())

  let newExpiry
  if (months > 0) {
    const baseDate = hasValidExpiry && parsedExpiry.getTime() > Date.now() ? parsedExpiry : new Date()
    newExpiry = new Date(baseDate)
    newExpiry.setMonth(newExpiry.getMonth() + months)
  } else if (hasValidExpiry) {
    newExpiry = parsedExpiry
  } else {
    newExpiry = new Date()
    newExpiry.setDate(newExpiry.getDate() + 30)
  }

  const newSerialKey = !tenant.serial_key || months > 0
    ? generateSerialLicenseKey(resolvedPlan.toUpperCase(), Math.max(1, Math.ceil(months / 12)))
    : tenant.serial_key

  return {
    ...tenant,
    plan: resolvedPlan,
    license_expires_at: newExpiry.toISOString(),
    subscription_status: 'ACTIVE',
    is_active: true,
    serial_key: newSerialKey,
    updated_at: new Date().toISOString()
  }
}
