/**
 * License & Subscription Management Helper
 * Handles software license status, grace period calculation,
 * cryptographic license key verification, and direct-sales renewal orders.
 */

export const SKEMA_B2_PLANS = [
  {
    code: 'starter',
    name: 'STARTER',
    tagline: '1 Cabang · 3 User · Pilih 1 Mode (Cafe / Carwash)',
    description: 'Ideal untuk 1 outlet Cafe atau Carwash mandiri.',
    maxBranches: 1,
    maxUsers: 3,
    isPopular: false,
    cycles: {
      MONTHLY: { totalPrice: 79000, monthlyEquivalent: 79000, durationMonths: 1, durationDays: 30, label: 'Bulanan' },
      QUARTERLY: { totalPrice: 207000, monthlyEquivalent: 69000, durationMonths: 3, durationDays: 90, label: '3 Bulanan' },
      ANNUAL: { totalPrice: 720000, monthlyEquivalent: 60000, durationMonths: 12, durationDays: 365, label: 'Tahunan' }
    },
    features: [
      '1 Cabang · Maks. 3 User Operasional',
      'Pilih 1 Mode Bisnis (CAFE atau CARWASH)',
      'Maks. 2 Kantong Kas/Bank & Stok Manual',
      'Rekap Tugas Cuci Dasar & Laporan Harian',
      'Void Sederhana & Struk Thermal 58/80mm',
      'Aktivasi Instan via Midtrans Snap'
    ]
  },
  {
    code: 'pro',
    name: 'PRO',
    tagline: '1 Cabang · 15 User · Semua Mode termasuk HYBRID',
    description: 'Paket utama dengan seluruh fitur POS & akuntansi.',
    maxBranches: 1,
    maxUsers: 15,
    isPopular: true,
    cycles: {
      MONTHLY: { totalPrice: 199000, monthlyEquivalent: 199000, durationMonths: 1, durationDays: 30, label: 'Bulanan' },
      QUARTERLY: { totalPrice: 537000, monthlyEquivalent: 179000, durationMonths: 3, durationDays: 90, label: '3 Bulanan' },
      ANNUAL: { totalPrice: 1788000, monthlyEquivalent: 149000, durationMonths: 12, durationDays: 365, label: 'Tahunan' }
    },
    features: [
      '1 Cabang · Maks. 15 User RBAC',
      'Mode Hybrid Terpadu (Cafe + Carwash)',
      'Split Payment, Open Bill & Void Restore',
      'Resep BOM, Kalkulator HPP & Owner Prive',
      'Buku Besar & Laporan SAK EMKM Resmi',
      'CRM Plat Loyalitas & Komisi Kru Penuh'
    ]
  },
  {
    code: 'enterprise',
    name: 'ENTERPRISE',
    tagline: '3 Cabang (+Rp 99rb/bln) · 50 User · HYBRID',
    description: 'Untuk grup multi-cabang, API & kontrol akses penuh.',
    maxBranches: 3,
    maxUsers: 50,
    isPopular: false,
    cycles: {
      MONTHLY: { totalPrice: 399000, monthlyEquivalent: 399000, durationMonths: 1, durationDays: 30, label: 'Bulanan' },
      QUARTERLY: { totalPrice: 1047000, monthlyEquivalent: 349000, durationMonths: 3, durationDays: 90, label: '3 Bulanan' },
      ANNUAL: { totalPrice: 3588000, monthlyEquivalent: 299000, durationMonths: 12, durationDays: 365, label: 'Tahunan' }
    },
    features: [
      '3 Cabang (+Rp 990rb/thn per cabang) · 50 User',
      'Semua Fitur RelayPOS PRO Termasuk',
      'Konsolidasi Multi-Cabang & Co-Owner',
      'Bank Mandiri Email Mutation Inbox Sync',
      'AI Executive Studio & Tenant API Key',
      'Custom Role Overrides RBAC Terpusat'
    ]
  }
]

export const TIER_FEATURE_MATRIX = {
  starter: {
    pos: true,
    inventory: true,
    hybrid_mode: false,
    split_payment: false,
    open_bill: false,
    bom_hpp: false,
    accounting_emkm: false,
    crm: false,
    multi_branch: false,
    bank_email_sync: false,
    ai_studio: false,
    api_gateway: false,
    custom_roles: false
  },
  pro: {
    pos: true,
    inventory: true,
    hybrid_mode: true,
    split_payment: true,
    open_bill: true,
    bom_hpp: true,
    accounting_emkm: true,
    crm: true,
    multi_branch: false,
    bank_email_sync: false,
    ai_studio: false,
    api_gateway: false,
    custom_roles: false
  },
  trial: {
    pos: true,
    inventory: true,
    hybrid_mode: true,
    split_payment: true,
    open_bill: true,
    bom_hpp: true,
    accounting_emkm: true,
    crm: true,
    multi_branch: false,
    bank_email_sync: false,
    ai_studio: false,
    api_gateway: false,
    custom_roles: false
  },
  enterprise: {
    pos: true,
    inventory: true,
    hybrid_mode: true,
    split_payment: true,
    open_bill: true,
    bom_hpp: true,
    accounting_emkm: true,
    crm: true,
    multi_branch: true,
    bank_email_sync: true,
    ai_studio: true,
    api_gateway: true,
    custom_roles: true
  }
}

export const FEATURE_REQUIRED_TIER = {
  hybrid_mode: { tier: 'pro', label: 'Mode Bisnis Hybrid (Cafe + Carwash)' },
  split_payment: { tier: 'pro', label: 'Pembayaran Terpisah (Split Payment)' },
  open_bill: { tier: 'pro', label: 'Tagihan Pending / Open Bill' },
  bom_hpp: { tier: 'pro', label: 'Resep BOM & Kalkulator HPP' },
  accounting_emkm: { tier: 'pro', label: 'Laporan Akuntansi SAK EMKM & Prive' },
  crm: { tier: 'pro', label: 'CRM Pelanggan & Program Loyalitas' },
  multi_branch: { tier: 'enterprise', label: 'Konsolidasi Multi-Cabang & Co-Owner' },
  bank_email_sync: { tier: 'enterprise', label: 'Inbox Mutasi Email Bank Mandiri' },
  ai_studio: { tier: 'enterprise', label: 'AI Data & Prompt Studio' },
  api_gateway: { tier: 'enterprise', label: 'Tenant API Key & MCP Gateway' },
  custom_roles: { tier: 'enterprise', label: 'Kustomisasi Izin Peran (Role Overrides)' }
}

const TIER_ALIAS_MAP = {
  starter: 'starter',
  basic: 'starter',
  basic_annual: 'starter',
  starter_annual: 'starter',
  pro: 'pro',
  pro_annual: 'pro',
  trial: 'trial',
  trial_14d: 'trial',
  trial_30d: 'trial',
  demo_trial: 'trial',
  enterprise: 'enterprise',
  enterprise_annual: 'enterprise',
  enterprise_founder: 'enterprise',
  ultimate: 'enterprise'
}

export function normalizeTierCode(rawTier) {
  const mapped = TIER_ALIAS_MAP[String(rawTier || '').trim().toLowerCase()]
  return mapped === 'trial' ? 'pro' : (mapped || 'pro')
}

export function resolveLicenseFeatures(tenantLicense, activeTenant = null) {
  const rawCode = String(
    tenantLicense?.plan || tenantLicense?.tier || activeTenant?.plan || ''
  ).trim().toLowerCase()
  const mapped = TIER_ALIAS_MAP[rawCode] || 'pro'
  const base = TIER_FEATURE_MATRIX[mapped] || TIER_FEATURE_MATRIX.pro
  const explicit = tenantLicense?.features && typeof tenantLicense.features === 'object'
    ? tenantLicense.features
    : {}
  return { ...base, ...explicit }
}

export function hasLicenseFeature(tenantLicense, featureKey, { isSuperAdmin = false, activeTenant = null } = {}) {
  if (isSuperAdmin || !featureKey) return true
  // Fail-open di UI hanya jika komponen/test tidak merender konteks lisensi sama sekali (DB tetap fail-closed)
  if (tenantLicense == null && !activeTenant?.plan) return true
  const resolved = resolveLicenseFeatures(tenantLicense, activeTenant)
  return Boolean(resolved[featureKey])
}

export function resolveBillingPlan(rawTier = 'pro', rawCycle = 'ANNUAL') {
  const tierCode = normalizeTierCode(rawTier)
  const plan = SKEMA_B2_PLANS.find((p) => p.code === tierCode) || SKEMA_B2_PLANS[1]
  const cycleKey = String(rawCycle || 'ANNUAL').trim().toUpperCase()
  const cycle = plan.cycles[cycleKey] || plan.cycles.ANNUAL
  return {
    tierCode: plan.code,
    planName: plan.name,
    billingCycle: plan.cycles[cycleKey] ? cycleKey : 'ANNUAL',
    maxBranches: plan.maxBranches,
    maxUsers: plan.maxUsers,
    ...cycle
  }
}

export function parseMidtransReturnOrderId(search = '') {
  try {
    const params = new URLSearchParams(String(search || ''))
    const directOrderId = (params.get('midtrans_order_id') || '').trim()
    if (directOrderId) return directOrderId
    const fallbackOrderId = (params.get('order_id') || '').trim()
    return /^RLPOS-/i.test(fallbackOrderId) ? fallbackOrderId : ''
  } catch {
    return ''
  }
}

export function clearMidtransReturnOrderId() {
  if (typeof window === 'undefined' || !window.history?.replaceState) return
  try {
    const url = new URL(window.location.href)
    let changed = false
    if (url.searchParams.has('midtrans_order_id')) {
      url.searchParams.delete('midtrans_order_id')
      changed = true
    }
    const orderIdParam = (url.searchParams.get('order_id') || '').trim()
    if (/^RLPOS-/i.test(orderIdParam)) {
      url.searchParams.delete('order_id')
      url.searchParams.delete('status_code')
      url.searchParams.delete('transaction_status')
      changed = true
    }
    if (!changed) return
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
  } catch {
    // ignore URL errors
  }
}

export const LICENSE_TIERS = {
  starter: {
    code: 'starter',
    name: 'RelayPOS Starter (Lisensi Tahunan)',
    price: 720000,
    durationMonths: 12,
    features: SKEMA_B2_PLANS[0].features
  },
  pro: {
    code: 'pro',
    name: 'RelayPOS Pro Enterprise (Lisensi Tahunan)',
    price: 1788000,
    durationMonths: 12,
    features: SKEMA_B2_PLANS[1].features
  },
  enterprise: {
    code: 'enterprise',
    name: 'RelayPOS Multi-Branch Enterprise (Lisensi Tahunan)',
    price: 3588000,
    durationMonths: 12,
    features: SKEMA_B2_PLANS[2].features
  },
  PRO_ANNUAL: {
    code: 'PRO_ANNUAL',
    name: 'RelayPOS Pro Enterprise (Lisensi Tahunan)',
    price: 1788000,
    durationMonths: 12,
    features: SKEMA_B2_PLANS[1].features
  },
  BASIC_ANNUAL: {
    code: 'BASIC_ANNUAL',
    name: 'RelayPOS Starter Single-Module',
    price: 720000,
    durationMonths: 12,
    features: SKEMA_B2_PLANS[0].features
  },
  ENTERPRISE_ANNUAL: {
    code: 'ENTERPRISE_ANNUAL',
    name: 'RelayPOS Multi-Branch Enterprise (Lisensi Tahunan)',
    price: 3588000,
    durationMonths: 12,
    features: SKEMA_B2_PLANS[2].features
  }
}

export const BETA_TRIAL_DAYS = 30
export const GRACE_PERIOD_DAYS = 7

/**
 * Validasi status lisensi saat ini
 */
export const evaluateLicenseStatus = (licenseData) => {
  const expiryRaw = licenseData?.expires_at || licenseData?.valid_until
  const rawStatus = String(licenseData?.status || '').trim().toUpperCase()
  const isTrial = Boolean(
    !licenseData ||
    !expiryRaw ||
    licenseData?.plan === 'trial' ||
    licenseData?.tier === 'TRIAL_14D' ||
    licenseData?.tier === 'TRIAL_30D' ||
    licenseData?.is_trial === true ||
    licenseData?.features?.trial === true
  )

  if (['REVOKED', 'SUSPENDED', 'EXPIRED', 'INACTIVE'].includes(rawStatus)) {
    return {
      status: 'EXPIRED',
      isActive: false,
      isGracePeriod: false,
      isExpired: true,
      isTrial,
      daysRemaining: 0,
      message: rawStatus === 'SUSPENDED'
        ? 'Lisensi Ditangguhkan (Suspended)'
        : rawStatus === 'REVOKED'
          ? 'Lisensi Dicabut (Revoked)'
          : 'Masa Aktif Lisensi Habis',
      color: 'rose'
    }
  }

  if (!licenseData || !expiryRaw) {
    return {
      status: 'DEMO_TRIAL',
      isActive: true,
      isGracePeriod: false,
      isExpired: false,
      isTrial: true,
      daysRemaining: BETA_TRIAL_DAYS,
      message: `Mode Uji Coba Beta Gratis (${BETA_TRIAL_DAYS} Hari Tersisa)`,
      color: 'amber'
    }
  }

  const now = new Date()
  const expiryDate = new Date(expiryRaw)
  const diffTime = expiryDate.getTime() - now.getTime()
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))

  if (diffDays > 0) {
    return {
      status: 'ACTIVE',
      isActive: true,
      isGracePeriod: false,
      isExpired: false,
      isTrial,
      daysRemaining: diffDays,
      message: isTrial
        ? `Masa Uji Coba Trial (${diffDays} hari tersisa)`
        : `Lisensi Aktif (${diffDays} hari tersisa)`,
      color: isTrial || diffDays <= 14 ? 'amber' : 'emerald'
    }
  }

  // Cek apakah masih dalam batas toleransi (Grace Period 7 Hari)
  const graceRemaining = GRACE_PERIOD_DAYS + diffDays // diffDays bernilai <= 0
  if (graceRemaining > 0) {
    return {
      status: 'GRACE_PERIOD',
      isActive: true, // Masih diizinkan buka kasir tapi ada warning
      isGracePeriod: true,
      isExpired: false,
      isTrial,
      daysRemaining: 0,
      graceDaysRemaining: graceRemaining,
      message: `Masa Tenggang Grace Period (${graceRemaining} hari tersisa sebelum sistem terkunci)`,
      color: 'rose'
    }
  }

  return {
    status: 'EXPIRED',
    isActive: false,
    isGracePeriod: false,
    isExpired: true,
    isTrial,
    daysRemaining: 0,
    graceDaysRemaining: 0,
    message: isTrial
      ? 'Masa uji coba beta gratis telah berakhir. Silakan aktivasi lisensi resmi untuk melanjutkan.'
      : 'Lisensi Telah Kadaluarsa. Hubungi pengembang untuk perpanjangan.',
    color: 'rose'
  }
}

/**
 * Menghasilkan link WhatsApp untuk perpanjangan lisensi langsung ke Solo Founder
 */
export const buildWhatsAppRenewalLink = ({
  developerPhone = '6281234567890',
  tenantName = 'Outlet Carwash & Cafe',
  tenantId = 'tenant_jb_enterprise',
  planCode = 'PRO_ANNUAL',
  billingCycle = 'ANNUAL',
  currentExpiry = ''
}) => {
  const legacyPlan = LICENSE_TIERS[planCode]
  const resolved = resolveBillingPlan(planCode, billingCycle)
  const planName = legacyPlan?.name || `RelayPOS ${resolved.planName}`
  const price = resolved.totalPrice
  let cleanPhone = developerPhone.replace(/\D/g, '')
  if (cleanPhone.startsWith('0')) {
    cleanPhone = '62' + cleanPhone.slice(1)
  }
  if (!cleanPhone.startsWith('62')) {
    cleanPhone = '62' + cleanPhone
  }

  const message = [
    `*HALO DEVELOPER RELAYPOS*`,
    `Saya ingin melakukan perpanjangan lisensi software RelayPOS:`,
    ``,
    `• *Nama Toko / Outlet:* ${tenantName}`,
    `• *ID Tenant:* ${tenantId}`,
    `• *Paket Lisensi:* ${planName} (${resolved.label})`,
    `• *Tarif:* Rp ${price.toLocaleString('id-ID')} / ${resolved.durationMonths} Bulan`,
    currentExpiry ? `• *Masa Berlaku Saat Ini:* ${new Date(currentExpiry).toLocaleDateString('id-ID')}` : null,
    ``,
    `Mohon kirimkan nomor rekening transfer dan instruksi invoice aktivasi. Terima kasih!`
  ].filter(Boolean).join('\n')

  return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`
}
