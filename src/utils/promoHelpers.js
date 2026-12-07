/**
 * Helper logika bisnis dan kalkulasi ROI untuk Halaman Promosi SaaS ERP
 */

const ENTERPRISE_TIER = {
  name: 'Enterprise Holding',
  monthlyPrice: 399000,
  quarterlyPrice: 1047000,
  annualMonthlyPrice: 299000,
  annualTotalPrice: 3588000,
  badge: 'Skala Multi-Outlet & Holding',
  description: 'Solusi korporasi untuk jaringan multi-cabang dengan konsolidasi grup usaha.',
  features: [
    'Semua Fitur RelayPOS PRO',
    '3 Cabang (+Rp 99rb/bln · +Rp 990rb/thn per cabang)',
    'Maksimal 50 User Operasional & RBAC Custom',
    'Konsolidasi Keuangan Antar Cabang Real-Time',
    'Bank Mandiri Email Mutation Inbox Sync',
    'AI Executive Studio & Tenant API Key',
    'Backup Cloud Otomatis Harian'
  ],
  recommended: false
}

export const PRICING_TIERS = {
  starter: {
    name: 'Starter Outlet',
    monthlyPrice: 79000,
    quarterlyPrice: 207000,
    annualMonthlyPrice: 60000,
    annualTotalPrice: 720000,
    badge: 'Cocok untuk 1 Bisnis',
    description: 'Solusi esensial untuk 1 outlet cafe tunggal atau 1 unit carwash mandiri.',
    features: [
      '1 Outlet / Cabang',
      'Maksimal 3 User Operasional',
      'Pilih 1 Mode Bisnis (CAFE atau CARWASH)',
      'Kasir POS Touch-Ready & Antrean Servis',
      'Maksimal 2 Kantong Kas/Bank & Stok Manual',
      'Dukungan Struk Thermal 58/80mm',
      'Database Cloud Hosting Termasuk'
    ],
    recommended: false
  },
  pro: {
    name: 'Pro Enterprise',
    monthlyPrice: 199000,
    quarterlyPrice: 537000,
    annualMonthlyPrice: 149000,
    annualTotalPrice: 1788000,
    badge: 'Paling Populer & Best Value',
    description: 'Integrasi penuh Cafe + Carwash dengan akuntansi SAK EMKM dan CRM otomatis.',
    features: [
      '1 Outlet / Cabang · Maksimal 15 User RBAC',
      'Semua Mode Bisnis termasuk HYBRID (Cafe + Carwash)',
      'Split Payment, Open Bill & Void Restore Atomik',
      'Resep & Inventori Bahan Baku BOM + Kalkulator HPP',
      'Buku Besar Double-Entry & Laporan SAK EMKM Resmi',
      'CRM Pelanggan Plat Nomor & WhatsApp 1-Klik',
      'Kalkulasi Komisi Kru & Kasbon Otomatis'
    ],
    recommended: true
  },
  enterprise: ENTERPRISE_TIER,
  ultimate: ENTERPRISE_TIER
}

export const HOURLY_LABOR_RATE_IDR = 25000 // Rata-rata biaya efisiensi tenaga kerja per jam

/**
 * Menghitung estimasi ROI dan penghematan dari penggunaan ERP
 * @param {Object} params
 * @param {number} params.monthlyRevenue - Omzet bulanan dalam Rupiah
 * @param {number} params.wastePercent - Estimasi kebocoran stok bahan baku (%)
 * @param {number} params.hoursSavedDaily - Jam rekap manual yang diselamatkan per hari
 * @returns {Object} Hasil kalkulasi efisiensi
 */
export const calculateROI = ({
  monthlyRevenue = 50000000,
  wastePercent = 5,
  hoursSavedDaily = 2
}) => {
  const safeRevenue = Math.max(0, Number(monthlyRevenue) || 0)
  const safeWaste = Math.max(0, Math.min(50, Number(wastePercent) || 0))
  const safeHours = Math.max(0, Math.min(24, Number(hoursSavedDaily) || 0))

  // Penghematan dari eliminasi kebocoran stok
  const monthlyWasteSavings = Math.round(safeRevenue * (safeWaste / 100))

  // Penghematan dari otomatisasi jam rekap manual kasir/owner (30 hari operasional)
  const monthlyHoursSaved = safeHours * 30
  const monthlyLaborSavings = Math.round(monthlyHoursSaved * HOURLY_LABOR_RATE_IDR)

  // Total penghematan
  const totalMonthlySavings = monthlyWasteSavings + monthlyLaborSavings
  const totalAnnualSavings = totalMonthlySavings * 12

  // Perbandingan terhadap biaya paket Pro Enterprise
  const proMonthlyCost = PRICING_TIERS.pro.monthlyPrice
  const netMonthlyBenefit = totalMonthlySavings - proMonthlyCost
  const roiMultiplier = proMonthlyCost > 0 ? (totalMonthlySavings / proMonthlyCost).toFixed(1) : '0'

  return {
    monthlyWasteSavings,
    monthlyHoursSaved,
    monthlyLaborSavings,
    totalMonthlySavings,
    totalAnnualSavings,
    netMonthlyBenefit,
    roiMultiplier: Number(roiMultiplier)
  }
}
