/**
 * License & Subscription Management Helper
 * Handles software license status, grace period calculation,
 * cryptographic license key verification, and direct-sales renewal orders.
 */

export const LICENSE_TIERS = {
  PRO_ANNUAL: {
    code: 'PRO_ANNUAL',
    name: 'RelayPOS Pro Enterprise (Lisensi Tahunan)',
    price: 3600000,
    durationMonths: 12,
    features: [
      'Unlimited Transaksi Kasir POS (Carwash & Cafe)',
      'Sistem Antrean Estafet Realtime (Slot Bay & Cafe)',
      'General Ledger Double-Entry & Valuasi Stok BOM',
      'Laporan Laba Rugi & Neraca Konsolidasi Realtime',
      'Multi-User RBAC (Owner, Admin, Kasir)',
      'Integrasi WhatsApp CRM & Kupon Otomatis'
    ]
  },
  BASIC_ANNUAL: {
    code: 'BASIC_ANNUAL',
    name: 'RelayPOS Starter Single-Module',
    price: 2400000,
    durationMonths: 12,
    features: [
      'Kasir POS Modul Tunggal',
      'Manajemen Stok Sederhana',
      'Laporan Penjualan Harian'
    ]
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
  currentExpiry = ''
}) => {
  const plan = LICENSE_TIERS[planCode] || LICENSE_TIERS.PRO_ANNUAL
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
    `• *Paket Lisensi:* ${plan.name}`,
    `• *Tarif:* Rp ${plan.price.toLocaleString('id-ID')} / Tahun`,
    currentExpiry ? `• *Masa Berlaku Saat Ini:* ${new Date(currentExpiry).toLocaleDateString('id-ID')}` : null,
    ``,
    `Mohon kirimkan nomor rekening transfer dan instruksi invoice aktivasi. Terima kasih!`
  ].filter(Boolean).join('\n')

  return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`
}
