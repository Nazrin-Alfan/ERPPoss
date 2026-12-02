/**
 * Enterprise Integrated CRM & Loyalty Engine for RelayPOS
 * Multi-tenant isolation, RFM Scoring, Digital Stamp Loyalty,
 * Spintax WhatsApp Retention, & Cross-Sector (Carwash ⇄ Cafe) Consolidator.
 */

import { DEFAULT_TENANT_ID } from '../constants/erpConfig.js'

export const STAMP_TARGET_DEFAULT = 5

const normalizePlate = (plate = '') => String(plate).trim().toUpperCase().replace(/\s+/g, '')
const redemptionQueues = new Map()

function buildPlateLookupCandidates(plateQuery = '') {
  const singleSpaced = String(plateQuery || '').trim().toUpperCase().replace(/\s+/g, ' ')
  const compact = singleSpaced.replace(/\s+/g, '')
  const candidates = new Set()
  if (compact) candidates.add(compact)
  if (singleSpaced) candidates.add(singleSpaced)
  const plateMatch = compact.match(/^([A-Z]{1,2})(\d{1,4})([A-Z]{1,3})$/)
  if (plateMatch) {
    candidates.add(`${plateMatch[1]} ${plateMatch[2]} ${plateMatch[3]}`)
  }
  return Array.from(candidates)
}

async function fetchAllTenantRows(db, table, tenantId, pageSize = 1000) {
  const probe = db.from(table).select('*').eq('tenant_id', tenantId)
  if (typeof probe?.range !== 'function') {
    const { data, error } = await probe
    if (error) throw error
    return Array.isArray(data) ? data : []
  }

  const allRows = []
  let from = 0
  while (true) {
    const { data, error } = await db
      .from(table)
      .select('*')
      .eq('tenant_id', tenantId)
      .range(from, from + pageSize - 1)
    if (error) throw error
    if (!Array.isArray(data) || data.length === 0) break
    allRows.push(...data)
    if (data.length < pageSize) break
    from += pageSize
  }
  return allRows
}

// All local client wrappers share the same in-memory database. Serialize the
// read/check/write across those wrappers, not merely across one UI component.
async function serializeLocalRedemption(key, work) {
  const previous = redemptionQueues.get(key) || Promise.resolve()
  const current = previous.catch(() => {}).then(work)
  redemptionQueues.set(key, current)
  try {
    return await current
  } finally {
    if (redemptionQueues.get(key) === current) redemptionQueues.delete(key)
  }
}

function qualifyingVisit(visit, receipts) {
  if (['batal', 'void', 'cancelled', 'pending'].includes(String(visit.status || '').toLowerCase())) return false
  if (visit.status_bayar && !['selesai', 'lunas'].includes(String(visit.status_bayar).toLowerCase())) return false
  if (!visit.id_struk) return true // Test fixtures or historical records without receipt links
  const receipt = receipts.find(row => row.id_struk === visit.id_struk)
  if (!receipt) return false
  const sBayar = (receipt.status_bayar || '').toLowerCase()
  if (sBayar !== 'selesai' && sBayar !== 'lunas') return false
  if (receipt.total_tagihan !== undefined && receipt.total_tagihan !== null && Number(receipt.total_tagihan) <= 0) return false
  return true
}

function redemptionCount(logs, plate) {
  return logs.filter(log => normalizePlate(log.plat) === normalizePlate(plate)
    && (log.tipe === 'REDEEM' || (!log.tipe && (log.claimed_at || log.reward_title)))).length
}

async function readTenantRows(db, table, tenantId) {
  const { data, error } = await db.from(table).select('*').eq('tenant_id', tenantId)
  if (error) throw error
  if (!Array.isArray(data)) throw new Error('Data kelayakan reward tidak tersedia.')
  return data
}

export const DEFAULT_CRM_SETTINGS = {
  // 1. Loyalty Program Settings
  target_stamps: 5,
  reward_type: 'FREE_SERVICE',
  reward_title: 'Gratis 1x Cuci Mobil Salju',
  reward_description: 'Kumpulkan 5 stamp cuci mobil untuk klaim 1x cuci mobil salju gratis.',

  // 2. Custom VIP & RFM Thresholds
  vip_min_visits: 5,            // Minimal total kunjungan untuk jadi VIP (Default: 5)
  vip_min_spent: 0,             // Minimal total pengeluaran untuk jadi VIP (Default: Rp 0 / opsional)
  loyal_min_visits: 3,          // Minimal total kunjungan untuk Pelanggan Reguler (Default: 3)
  active_days_threshold: 14,    // Batas hari terhitung aktif baru-baru ini (Default: 14 hari)
  warning_days_threshold: 30,   // Ambang batas perlu follow-up (Default: 14-30 hari)
  churn_days_threshold: 30,     // Ambang batas berisiko churn/hilang (Default: > 30 hari)
  vip_retention_mode: 'DYNAMIC' // 'DYNAMIC' (prioritaskan status Churn) | 'PERMANENT' (gelar VIP tetap dengan label inaktif)
}

export const DEFAULT_LOYALTY_PROGRAM = DEFAULT_CRM_SETTINGS

export const DEFAULT_CRM_TEMPLATES = [
  {
    id: 'REMINDER_14_DAYS',
    title: 'Pengingat Cuci Berkala (14-30 Hari)',
    description: 'Cocok untuk pelanggan yang sudah 2-4 minggu tidak berkunjung.',
    body: '{Halo|Hai|Selamat pagi} {{nama}}, mobil {{model}} ({{plat}}) terakhir dicuci {{hari_lalu}} hari yang lalu. Yuk mampir cuci lagi hari ini agar cat mobil tetap kinclong & terlindungi! Dapatkan gratis kopi/teh saat menunggu.'
  },
  {
    id: 'VIP_REWARD',
    title: 'Apresiasi Pelanggan VIP / Loyalty Reward',
    description: 'Kirimkan ucapan terima kasih dan info reward gratis cuci.',
    body: 'Terima kasih banyak {{nama}}! Sebagai pelanggan setia kami (Total {{total_kunjungan}}x cuci), mobil {{plat}} berhak atas bonus loyalty spesial. Tunjukkan pesan ini ke kasir saat kunjungan berikutnya!'
  },
  {
    id: 'WINBACK_CHURN',
    title: 'Winback Churn (>30 Hari Tidak Datang)',
    description: 'Penawaran diskon khusus untuk pelanggan lama yang sudah lama tidak berkunjung.',
    body: '{Halo|Hai|Selamat siang} {{nama}}, kami kangen dengan mobil {{model}} ({{plat}}). Sudah {{hari_lalu}} hari Anda belum mampir. Kami sediakan voucher diskon 20% untuk cuci detailing hari ini! Balas pesan ini untuk klaim voucher.'
  },
  {
    id: 'WELCOME_NEW',
    title: 'Sambutan Pelanggan Baru (1x Cuci)',
    description: 'Membangun impresi pertama yang hangat setelah kunjungan perdana.',
    body: 'Terima kasih telah mempercayakan cuci mobil {{model}} ({{plat}}) di RelayPOS hari ini. Kami harap Anda puas dengan hasil kerja kru kami. Simpan nomor ini untuk reservasi cepat antrean!'
  }
]

/**
 * Evaluates Customer RFM Segment based on Recency, Frequency, and Monetary metrics.
 * Supports configurable thresholds per tenant/outlet.
 */
export function calculateRFMSegment({
  totalVisits = 0,
  totalSpent = 0,
  lastVisit = null,
  referenceDate = new Date(),
  settings = DEFAULT_CRM_SETTINGS
}) {
  const refTime = referenceDate instanceof Date ? referenceDate.getTime() : new Date(referenceDate).getTime()
  const lastTime = lastVisit ? (lastVisit instanceof Date ? lastVisit.getTime() : new Date(lastVisit).getTime()) : refTime
  
  const diffMs = Math.max(0, refTime - lastTime)
  const daysSinceLastVisit = Math.floor(diffMs / (1000 * 60 * 60 * 24))

  const activeDays = settings?.active_days_threshold !== undefined ? Number(settings.active_days_threshold) : 14
  const churnDays = settings?.churn_days_threshold !== undefined ? Number(settings.churn_days_threshold) : 30
  const vipVisits = settings?.vip_min_visits !== undefined ? Number(settings.vip_min_visits) : 5
  const vipMinSpent = settings?.vip_min_spent !== undefined ? Number(settings.vip_min_spent) : 0
  const loyalVisits = settings?.loyal_min_visits !== undefined ? Number(settings.loyal_min_visits) : 3
  const retentionMode = settings?.vip_retention_mode || 'DYNAMIC'

  const isVipQualified = totalVisits >= vipVisits && totalSpent >= vipMinSpent

  // Mode PERMANENT: Gelar VIP tetap melekat, namun flag & label mencatat status keaktifan
  if (retentionMode === 'PERMANENT' && isVipQualified) {
    if (daysSinceLastVisit > churnDays) {
      return {
        code: 'VIP',
        label: `VIP (Inaktif >${churnDays} Hari)`,
        badgeClass: 'bg-emerald-500/15 text-emerald-400 border-amber-500/40',
        daysSinceLastVisit,
        isChurnRisk: true,
        actionRecommendation: 'Hubungi pelanggan VIP ini segera dengan promo eksklusif untuk mengaktifkan kembali kunjungannya.'
      }
    }
    if (daysSinceLastVisit > activeDays) {
      return {
        code: 'VIP',
        label: 'VIP (Perlu Follow-Up)',
        badgeClass: 'bg-success-bg text-success border-success/30',
        daysSinceLastVisit,
        isChurnRisk: false,
        actionRecommendation: 'Kirimkan WhatsApp ramah menawarkan reservasi slot cuci atau voucher minuman.'
      }
    }
    return {
      code: 'VIP',
      label: 'VIP (Pelanggan Setia)',
      badgeClass: 'bg-success-bg text-success border-success/30',
      daysSinceLastVisit,
      isChurnRisk: false,
      actionRecommendation: 'Berikan perlakuan VIP, jalur cepat pengerjaan, dan voucher apresiasi.'
    }
  }

  // Mode DYNAMIC (Default): Prioritaskan penanganan Churn & Follow-Up
  // 1. At-Risk / Churning: Formerly active (>1 visit) but inactive beyond churn threshold
  if (daysSinceLastVisit > churnDays && totalVisits >= 2) {
    return {
      code: 'AT_RISK',
      label: `Berisiko Churn (>${churnDays} Hari)`,
      badgeClass: 'bg-destructive-bg text-destructive border-destructive/30',
      daysSinceLastVisit,
      isChurnRisk: true,
      actionRecommendation: 'Kirimkan pesan winback dengan voucher diskon eksklusif 20%.'
    }
  }

  // 2. Need Attention: Inactive between activeDays and churnDays
  if (daysSinceLastVisit >= activeDays && daysSinceLastVisit <= churnDays && totalVisits >= 1) {
    return {
      code: 'NEED_ATTENTION',
      label: `Perlu Follow-Up (${activeDays}-${churnDays} Hari)`,
      badgeClass: 'bg-warning-bg text-warning border-warning/30',
      daysSinceLastVisit,
      isChurnRisk: false,
      actionRecommendation: 'Kirimkan WhatsApp reminder cuci berkala dengan penawaran minuman cafe.'
    }
  }

  // 3. VIP (Champions): High frequency + monetary qualified and recently active
  if (isVipQualified) {
    return {
      code: 'VIP',
      label: 'VIP (Pelanggan Setia)',
      badgeClass: 'bg-success-bg text-success border-success/30',
      daysSinceLastVisit,
      isChurnRisk: false,
      actionRecommendation: 'Berikan perlakuan VIP, jalur cepat pengerjaan, dan voucher apresiasi.'
    }
  }

  // 4. Loyal Customer: Regular visits
  if (totalVisits >= loyalVisits) {
    return {
      code: 'LOYAL',
      label: 'Pelanggan Reguler',
      badgeClass: 'bg-primary-soft text-primary-soft-foreground border-primary/30',
      daysSinceLastVisit,
      isChurnRisk: false,
      actionRecommendation: 'Tawarkan paket stamp loyalty untuk mendorong menuju level VIP.'
    }
  }

  // 5. New Customer: Single visit
  if (totalVisits <= 1) {
    return {
      code: 'NEW',
      label: 'Pelanggan Baru',
      badgeClass: 'bg-subsurface text-muted border-border',
      daysSinceLastVisit,
      isChurnRisk: false,
      actionRecommendation: 'Kirimkan pesan terima kasih dan undang untuk kunjungan kedua.'
    }
  }

  // Default fallback
  return {
    code: 'REGULAR',
    label: 'Pelanggan Biasa',
    badgeClass: 'bg-primary-soft text-primary-soft-foreground border-primary/30',
    daysSinceLastVisit,
    isChurnRisk: false,
    actionRecommendation: 'Pertahankan kualitas layanan standar.'
  }
}

/**
 * Calculates digital stamp progress and reward readiness.
 */
export function calculateLoyaltyStamps(
  totalVisits = 0,
  stampTarget = STAMP_TARGET_DEFAULT,
  rewardTitle = DEFAULT_LOYALTY_PROGRAM.reward_title,
  redeemedRewards = 0
) {
  const target = Math.max(1, parseInt(stampTarget, 10) || STAMP_TARGET_DEFAULT)
  const currentStampsInCycle = totalVisits % target
  const rewardsEarned = Math.floor(totalVisits / target)
  const rewardsAvailable = Math.max(0, rewardsEarned - Math.max(0, Number(redeemedRewards) || 0))
  const isRewardReady = rewardsAvailable > 0
  const effectiveStamps = isRewardReady ? target : currentStampsInCycle
  const stampsRemaining = isRewardReady ? 0 : target - currentStampsInCycle

  return {
    stamps: effectiveStamps,
    stampTarget: target,
    rewardsEarned,
    rewardsAvailable,
    isRewardReady,
    stampsRemaining,
    rewardTitle: rewardTitle || DEFAULT_LOYALTY_PROGRAM.reward_title
  }
}

/**
 * Retrieves the tenant's loyalty & CRM settings.
 */
export async function getLoyaltyProgramSettings(db, tenantId = DEFAULT_TENANT_ID) {
  if (!db) return DEFAULT_CRM_SETTINGS
  try {
    const { data } = await db
      .from('crm_loyalty_programs')
      .select('*')
      .eq('tenant_id', tenantId)

    if (data && data.length > 0) {
      const row = data[0]
      return {
        ...DEFAULT_CRM_SETTINGS,
        ...row,
        target_stamps: parseInt(row.target_stamps, 10) || DEFAULT_CRM_SETTINGS.target_stamps,
        vip_min_visits: row.vip_min_visits !== undefined && row.vip_min_visits !== null ? parseInt(row.vip_min_visits, 10) : DEFAULT_CRM_SETTINGS.vip_min_visits,
        vip_min_spent: row.vip_min_spent !== undefined && row.vip_min_spent !== null ? parseFloat(row.vip_min_spent) : DEFAULT_CRM_SETTINGS.vip_min_spent,
        loyal_min_visits: row.loyal_min_visits !== undefined && row.loyal_min_visits !== null ? parseInt(row.loyal_min_visits, 10) : DEFAULT_CRM_SETTINGS.loyal_min_visits,
        active_days_threshold: row.active_days_threshold !== undefined && row.active_days_threshold !== null ? parseInt(row.active_days_threshold, 10) : DEFAULT_CRM_SETTINGS.active_days_threshold,
        churn_days_threshold: row.churn_days_threshold !== undefined && row.churn_days_threshold !== null ? parseInt(row.churn_days_threshold, 10) : DEFAULT_CRM_SETTINGS.churn_days_threshold,
        vip_retention_mode: row.vip_retention_mode || DEFAULT_CRM_SETTINGS.vip_retention_mode
      }
    }
  } catch (err) {
    console.warn('Error fetching loyalty program settings, fallback to default:', err)
  }
  return DEFAULT_CRM_SETTINGS
}

/**
 * Saves or updates tenant-specific loyalty & CRM settings.
 */
export async function saveLoyaltyProgramSettings(db, {
  tenant_id = DEFAULT_TENANT_ID,
  branch_id = null,
  target_stamps = 5,
  reward_type = 'FREE_SERVICE',
  reward_title = 'Gratis 1x Cuci Mobil Salju',
  reward_description = '',
  vip_min_visits = 5,
  vip_min_spent = 0,
  loyal_min_visits = 3,
  active_days_threshold = 14,
  churn_days_threshold = 30,
  vip_retention_mode = 'DYNAMIC',
  is_active = true
}) {
  if (!db) throw new Error('Database client required.')

  const programPayload = {
    tenant_id,
    target_stamps: Math.max(1, parseInt(target_stamps, 10) || 5),
    reward_type,
    reward_title,
    reward_description,
    vip_min_visits: Math.max(1, parseInt(vip_min_visits, 10) || 5),
    vip_min_spent: Math.max(0, parseFloat(vip_min_spent) || 0),
    loyal_min_visits: Math.max(1, parseInt(loyal_min_visits, 10) || 3),
    active_days_threshold: Math.max(1, parseInt(active_days_threshold, 10) || 14),
    churn_days_threshold: Math.max(1, parseInt(churn_days_threshold, 10) || 30),
    vip_retention_mode: vip_retention_mode || 'DYNAMIC',
    is_active: is_active !== false
  }
  if (branch_id) {
    programPayload.branch_id = branch_id
  }

  let query = db
    .from('crm_loyalty_programs')
    .select('*')
    .eq('tenant_id', tenant_id)

  if (branch_id) {
    query = query.eq('branch_id', branch_id)
  }

  const { data: existing } = await query

  if (existing && existing.length > 0) {
    const { error } = await db
      .from('crm_loyalty_programs')
      .update(programPayload)
      .eq('id', existing[0].id)

    if (error) throw error
  } else {
    const newId = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : '00000000-0000-4000-8000-' + Math.random().toString(16).substring(2, 14).padEnd(12, '0')

    const { error } = await db
      .from('crm_loyalty_programs')
      .insert({
        id: newId,
        ...programPayload,
        created_at: new Date().toISOString()
      })

    if (error) throw error
  }

  return { success: true }
}

/**
 * Parses Spintax syntax {Option A|Option B|Option C} randomly.
 * Safe from prototype pollution.
 */
export function parseSpintax(text = '') {
  if (!text || typeof text !== 'string') return ''
  
  // Safe regex requiring pipe to avoid matching lone braces
  const spintaxRegex = /\{([^{}|]*\|[^{}]*)\}/g
  let result = text

  while (spintaxRegex.test(result)) {
    result = result.replace(spintaxRegex, (_, choices) => {
      const parts = choices.split('|')
      const chosen = parts[Math.floor(Math.random() * parts.length)]
      return chosen || ''
    })
  }

  return result
}

/**
 * Substitutes variables {{var}} and evaluates Spintax.
 */
export function compileWhatsAppTemplate(templateStr = '', variables = {}) {
  if (!templateStr) return ''

  // 1. Substitute double curly variables first
  let compiled = templateStr.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    if (Object.prototype.hasOwnProperty.call(variables, key) && variables[key] !== undefined && variables[key] !== null) {
      return String(variables[key])
    }
    return match
  })

  // 2. Parse Spintax choices
  compiled = parseSpintax(compiled)

  return compiled.trim()
}

/**
 * Aggregates full CRM customer data from Carwash, Struk (Cafe & POS), and CRM tables.
 */
export async function aggregateCustomerCRMData(db, tenantId = DEFAULT_TENANT_ID, referenceDate = new Date()) {
  if (!db) return []

  const [carwashRecords, strukRecords, crmCustomers, loyaltyLogs] = await Promise.all([
    fetchAllTenantRows(db, 'carwash', tenantId),
    fetchAllTenantRows(db, 'struk', tenantId),
    fetchAllTenantRows(db, 'crm_customers', tenantId),
    fetchAllTenantRows(db, 'crm_loyalty_logs', tenantId)
  ])

  const crmProfileMap = new Map()
  ;(crmCustomers || []).forEach(c => {
    const key = normalizePlate(c.plat)
    if (key) crmProfileMap.set(key, c)
  })

  const customerMap = {}
  const normalizedCarwashPlates = new Set()

  // Process Carwash visits
  ;(carwashRecords || []).forEach(cw => {
    // Historical CRM visibility must not depend on verified reward eligibility.
    const rawPlat = cw.plat_nomor || cw.plat || ''
    if (!rawPlat || !rawPlat.trim()) return
    const plat = rawPlat.trim().toUpperCase().replace(/\s+/g, ' ')
    const normPlat = normalizePlate(plat)
    if (normPlat) normalizedCarwashPlates.add(normPlat)

    if (!customerMap[plat]) {
      customerMap[plat] = {
        plat,
        nama: cw.nama_pelanggan || cw.nama || '',
        model: cw.model || 'Mobil',
        noTelepon: cw.no_telepon || '-',
        totalVisits: 0,
        rewardEligibleVisits: 0,
        carwashSpent: 0,
        cafeSpent: 0,
        totalSpent: 0,
        firstVisit: cw.tanggal || cw.created_at,
        lastVisit: cw.tanggal || cw.created_at,
        favoritePackageMap: {},
        visitsHistory: [],
        catatanKhusus: ''
      }
    }

    const c = customerMap[plat]
    c.totalVisits += 1
    if (qualifyingVisit(cw, strukRecords || [])) c.rewardEligibleVisits += 1
    const price = parseFloat(cw.harga || 0)
    c.carwashSpent += price
    c.totalSpent += price

    // Track latest and earliest dates
    const currentDate = cw.tanggal || cw.created_at
    if (new Date(currentDate).getTime() > new Date(c.lastVisit).getTime()) {
      c.lastVisit = currentDate
    }
    if (new Date(currentDate).getTime() < new Date(c.firstVisit).getTime()) {
      c.firstVisit = currentDate
    }

    if (cw.model) c.model = cw.model
    if (cw.no_telepon && cw.no_telepon !== '-') c.noTelepon = cw.no_telepon
    if (cw.nama_pelanggan && !c.nama) c.nama = cw.nama_pelanggan

    const pkt = (cw.paket && cw.paket.trim()) ? cw.paket.trim() : 'PAKET CUCI BIASA'
    c.favoritePackageMap[pkt] = (c.favoritePackageMap[pkt] || 0) + 1

    c.visitsHistory.push({
      id: cw.id || cw.id_antrean || `cw_${Math.random()}`,
      visitNumber: c.totalVisits,
      tanggal: cw.tanggal || cw.created_at,
      jam: cw.jam || '',
      paket: pkt,
      ukuran: cw.ukuran || 'Medium',
      variant: cw.variant || 'Regular',
      harga: price,
      pencuci: `${cw.anggota_1 || ''} ${cw.anggota_2 ? '+ ' + cw.anggota_2 : ''}`.trim()
    })
  })

  // Correlate Cafe transactions via struk (matching customer name with plat or registered name)
  ;(strukRecords || []).forEach(s => {
    if (!s.nama_pelanggan || !s.nama_pelanggan.trim()) return
    const custKey = s.nama_pelanggan.trim().toUpperCase()

    // If customer plate matches directly
    if (customerMap[custKey]) {
      const c = customerMap[custKey]
      const total = parseFloat(s.total || s.grand_total || 0)
      c.cafeSpent += total
      c.totalSpent += total
    }
  })

  // Include standalone migrated / saved crm_customers that have no carwash transactions yet
  ;(crmCustomers || []).forEach(c => {
    const normPlat = normalizePlate(c.plat)
    if (!normPlat || normalizedCarwashPlates.has(normPlat)) return
    const displayPlat = String(c.plat || '').trim().toUpperCase().replace(/\s+/g, ' ')
    if (!displayPlat || customerMap[displayPlat]) return

    customerMap[displayPlat] = {
      plat: displayPlat,
      nama: c.nama_pelanggan || c.nama || displayPlat,
      model: c.model_kendaraan || c.model || 'Mobil',
      noTelepon: c.no_whatsapp || c.no_telepon || '-',
      totalVisits: 0,
      rewardEligibleVisits: 0,
      carwashSpent: 0,
      cafeSpent: 0,
      totalSpent: 0,
      firstVisit: c.created_at || null,
      lastVisit: c.updated_at || c.created_at || null,
      favoritePackageMap: {},
      visitsHistory: [],
      catatanKhusus: c.catatan_khusus || '',
      isStandaloneCrmProfile: true
    }
  })

  // Fetch tenant custom loyalty program settings
  const loyaltyProgram = await getLoyaltyProgramSettings(db, tenantId)

  // Finalize enrichment with RFM, Loyalty, and Saved Profiles
  return Object.values(customerMap).map(cust => {
    // Determine favorite package
    let favPkg = cust.totalVisits === 0 ? '-' : 'PAKET CUCI BIASA'
    let maxCount = 0
    Object.entries(cust.favoritePackageMap).forEach(([pkg, count]) => {
      if (count > maxCount) {
        maxCount = count
        favPkg = pkg
      }
    })

    // Attach saved profile notes if present
    const profile = crmProfileMap.get(normalizePlate(cust.plat))
    if (profile) {
      const profileName = profile.nama_pelanggan || profile.nama
      if (profileName) cust.nama = profileName
      if (profile.no_whatsapp) cust.noTelepon = profile.no_whatsapp
      if (profile.model_kendaraan && (!cust.model || cust.model === 'Mobil')) cust.model = profile.model_kendaraan
      if (profile.catatan_khusus) cust.catatanKhusus = profile.catatan_khusus
    }

    // RFM calculation with tenant custom settings
    const rfm = calculateRFMSegment({
      totalVisits: cust.totalVisits,
      totalSpent: cust.totalSpent,
      lastVisit: cust.lastVisit,
      referenceDate,
      settings: loyaltyProgram
    })

    // Digital stamp calculation with custom settings
    const loyalty = calculateLoyaltyStamps(
      cust.rewardEligibleVisits,
      loyaltyProgram.target_stamps,
      loyaltyProgram.reward_title,
      redemptionCount(loyaltyLogs || [], cust.plat)
    )

    return {
      ...cust,
      favPkg,
      rfm,
      loyalty,
      segment: rfm.label,
      segmentBadge: rfm.badgeClass,
      daysSinceLastVisit: rfm.daysSinceLastVisit
    }
  }).sort((a, b) => b.totalVisits - a.totalVisits)
}

/**
 * Consume one earned reward. Cloud claims require a database RPC which performs
 * authorization and an atomic eligibility check; never fall back to raw INSERT.
 */
export async function redeemCustomerReward(db, {
  tenant_id = DEFAULT_TENANT_ID,
  plat = '',
  reward_title = '',
  notes = 'Free Cuci Diklaim',
  nama_pelanggan = '',
  reward_type = 'FREE_SERVICE',
  id_struk = null,
  request_key = null
}) {
  const normalizedPlate = normalizePlate(plat)
  if (!db || !normalizedPlate || !tenant_id) throw new Error('Database client, tenant and customer plate required.')

  // AC-09 & AC-11 check for actor context
  const actor = typeof db.getActiveActorContext === 'function' ? db.getActiveActorContext() : null
  if (actor) {
    if (actor.is_active === false) {
      throw new Error('UNAUTHORIZED_OR_INACTIVE')
    }
    if (actor.role !== 'Super Admin' && actor.tenant_id && actor.tenant_id !== tenant_id) {
      throw new Error('FORBIDDEN_CROSS_TENANT_REDEEM')
    }
  }

  const effectiveRequestKey = request_key || id_struk || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`)

  if (!db.isLocal) {
    if (typeof db.rpc !== 'function') throw new Error('Endpoint klaim reward atomik belum tersedia di server.')
    const { data, error } = await db.rpc('redeem_customer_reward', {
      p_tenant_id: tenant_id, p_plat: normalizedPlate,
      p_reward_title: reward_title, p_notes: notes,
      p_nama_pelanggan: nama_pelanggan, p_reward_type: reward_type, 
      p_id_struk: id_struk, p_request_key: effectiveRequestKey
    })
    if (error) throw new Error(`Klaim reward server gagal: ${error.message || 'RPC belum tersedia'}`)
    const committed = Array.isArray(data) ? data[0] : data
    if (!committed?.redemption_id) throw new Error('Server tidak mengonfirmasi klaim reward.')
    return { success: true, redemptionId: committed.redemption_id, data: committed }
  }

  const key = `relaypos:reward:${tenant_id}:${normalizedPlate}`
  const work = () => serializeLocalRedemption(key, async () => {
    const [visits, receipts, programs, logs] = await Promise.all([
      readTenantRows(db, 'carwash', tenant_id), readTenantRows(db, 'struk', tenant_id),
      readTenantRows(db, 'crm_loyalty_programs', tenant_id), readTenantRows(db, 'crm_loyalty_logs', tenant_id)
    ])

    if (id_struk || effectiveRequestKey) {
      const existing = logs.find(l => l.tenant_id === tenant_id && l.tipe === 'REDEEM' && (
        (id_struk && l.id_struk === id_struk) ||
        (effectiveRequestKey && (l.request_key === effectiveRequestKey || l.id_struk === effectiveRequestKey))
      ))
      if (existing) {
        return { success: true, redemptionId: existing.id, data: { ...existing, idempotent_replay: true } }
      }
    }

    let program = null
    if (programs.length > 0) {
      program = programs.find(p => p.is_active !== false)
      if (!program) throw new Error('LOYALTY_PROGRAM_UNAVAILABLE: Program reward tidak aktif.')
    } else {
      program = DEFAULT_LOYALTY_PROGRAM
    }

    const target = Number(program.target_stamps ?? STAMP_TARGET_DEFAULT)
    if (!Number.isInteger(target) || target <= 0) throw new Error('LOYALTY_PROGRAM_UNAVAILABLE: Target stamp program reward tidak valid.')
    if (program.is_active === false) throw new Error('LOYALTY_PROGRAM_UNAVAILABLE: Program reward tidak aktif.')
    
    const qualifyingVisits = visits.filter(visit => normalizePlate(visit.plat_nomor || visit.plat) === normalizedPlate && qualifyingVisit(visit, receipts))
    const distinctReceipts = new Set(qualifyingVisits.map(v => v.id_struk).filter(Boolean))
    const visitsWithoutReceipt = qualifyingVisits.filter(v => !v.id_struk).length
    const visitCount = distinctReceipts.size + visitsWithoutReceipt
    const available = Math.floor(visitCount / target) - redemptionCount(logs, normalizedPlate)
    if (available <= 0) throw new Error('Stamp kunjungan belum cukup atau reward sudah diklaim.')

    const redemptionId = `red_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
    const record = {
      id: redemptionId, tenant_id, plat: String(plat).trim().toUpperCase().replace(/\s+/g, ' '), tipe: 'REDEEM',
      reward_title: reward_title || program.reward_title || DEFAULT_LOYALTY_PROGRAM.reward_title,
      keterangan: notes, notes, nama_pelanggan, reward_type, id_struk,
      request_key: effectiveRequestKey,
      entitlement_seq: redemptionCount(logs, normalizedPlate) + 1,
      claimed_at: new Date().toISOString(), created_at: new Date().toISOString()
    }
    const { error } = await db.from('crm_loyalty_logs').insert(record)
    if (error) throw error
    return { success: true, redemptionId, data: record }
  })
  // Web Locks also serialize participating browser tabs. The local mock's
  // independent cached stores are not a transactional cloud persistence layer.
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(key, work)
  }
  return work()
}

/**
 * Updates or creates customer preference note and contact details.
 */
export async function updateCustomerPreferenceNote(db, {
  tenant_id = DEFAULT_TENANT_ID,
  plat = '',
  catatan = '',
  nama_pelanggan = '',
  no_whatsapp = ''
}) {
  if (!db || !plat) throw new Error('Database client and customer plate required.')

  const normalizedPlat = plat.trim().toUpperCase()
  
  // Check if profile exists
  const { data: existing } = await db
    .from('crm_customers')
    .select('*')
    .eq('tenant_id', tenant_id)
    .eq('plat', normalizedPlat)

  if (existing && existing.length > 0) {
    const existingId = existing[0].id
    const updates = {
      updated_at: new Date().toISOString()
    }
    if (catatan !== undefined) updates.catatan_khusus = catatan
    if (nama_pelanggan) updates.nama = nama_pelanggan
    if (no_whatsapp) updates.no_whatsapp = no_whatsapp

    let updateQuery = db
      .from('crm_customers')
      .update(updates)
      .eq('id', existingId)
    if (typeof updateQuery?.eq === 'function') {
      updateQuery = updateQuery.eq('tenant_id', tenant_id)
    }
    const { error } = await updateQuery

    if (error) throw error
  } else {
    const newRecord = {
      id: `crm_cust_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      tenant_id,
      plat: normalizedPlat,
      nama: nama_pelanggan || '',
      no_whatsapp: no_whatsapp || '',
      catatan_khusus: catatan || '',
      created_at: new Date().toISOString()
    }

    const { error } = await db.from('crm_customers').insert(newRecord)
    if (error) throw error
  }

  return { success: true }
}

/**
 * Fast lookup for a customer's CRM profile, RFM segment, and loyalty status by license plate.
 * Dedicated for real-time POS Cashier intake and reactive banners.
 */
export async function lookupCustomerByPlate(db, tenantId = DEFAULT_TENANT_ID, plateQuery = '') {
  if (!db || !plateQuery || !plateQuery.trim()) return null
  const cleanQuery = plateQuery.trim().toUpperCase()
  const rawClean = cleanQuery.replace(/\s+/g, '')
  const plateCandidates = buildPlateLookupCandidates(plateQuery)

  // 1. Fetch loyalty program settings for this tenant
  const settings = await getLoyaltyProgramSettings(db, tenantId)

  // 2. Fetch carwash visits & struk records (paginated to bypass 1,000-row cap)
  const [cwData, strukData] = await Promise.all([
    fetchAllTenantRows(db, 'carwash', tenantId),
    fetchAllTenantRows(db, 'struk', tenantId)
  ])

  const ignoredCrmStatuses = new Set(['batal', 'cancelled', 'canceled', 'pending'])
  const isIgnoredCrmRow = (row) => ignoredCrmStatuses.has(
    String(row?.status_cuci || row?.status || row?.status_pembayaran || '').trim().toLowerCase()
  )

  const matchingCwCandidates = (cwData || []).filter(cw => {
    if (isIgnoredCrmRow(cw)) return false
    const rawPlat = (cw.plat_nomor || cw.plat || '').trim().toUpperCase()
    return rawPlat === cleanQuery || rawPlat.replace(/\s+/g, '') === rawClean
  })

  const matchingStruk = (strukData || []).filter(s => {
    if (isIgnoredCrmRow(s)) return false
    const cust = (s.nama_pelanggan || '').trim().toUpperCase()
    return cust === cleanQuery || cust.replace(/\s+/g, '') === rawClean
  })

  const matchingCw = matchingCwCandidates
  const rewardEligibleVisits = matchingCwCandidates.filter(cw => qualifyingVisit(cw, strukData || [])).length

  // 4. Targeted lookup in crm_customers so >1,000 customers are always reachable
  let crmData = []
  const crmProbe = db.from('crm_customers').select('*').eq('tenant_id', tenantId)
  if (typeof crmProbe?.in === 'function' && plateCandidates.length > 0) {
    const { data, error } = await db
      .from('crm_customers')
      .select('*')
      .eq('tenant_id', tenantId)
      .in('plat', plateCandidates)
    if (!error && Array.isArray(data)) crmData = data
  }
  if (crmData.length === 0 && typeof crmProbe?.ilike === 'function' && rawClean.length >= 3) {
    const fuzzyPattern = rawClean.split('').join('%')
    const { data, error } = await db
      .from('crm_customers')
      .select('*')
      .eq('tenant_id', tenantId)
      .ilike('plat', fuzzyPattern)
      .limit(10)
    if (!error && Array.isArray(data)) crmData = data
  }
  if (crmData.length === 0 && typeof crmProbe?.in !== 'function' && typeof crmProbe?.ilike !== 'function') {
    crmData = await fetchAllTenantRows(db, 'crm_customers', tenantId)
  }

  const profile = (crmData || []).find(c => {
    const p = (c.plat || '').trim().toUpperCase()
    return p === cleanQuery || p.replace(/\s+/g, '') === rawClean
  })

  // If no carwash and no profile found, return null (brand new unregistered plate)
  if (matchingCw.length === 0 && !profile) {
    return null
  }

  // Calculate metrics
  const totalVisits = matchingCw.length
  let carwashSpent = 0
  let latestDate = null
  let lastModel = profile?.model_kendaraan || profile?.model || ''
  let lastPhone = profile?.no_whatsapp || profile?.no_telepon || ''
  let notes = profile?.catatan_khusus || profile?.catatan || ''
  let custName = profile?.nama_pelanggan || profile?.nama || ''

  matchingCw.forEach(cw => {
    const price = parseFloat(cw.harga || 0)
    carwashSpent += price
    const date = cw.tanggal || cw.created_at
    if (!latestDate || new Date(date).getTime() > new Date(latestDate).getTime()) {
      latestDate = date
    }
    if (cw.model && !lastModel) lastModel = cw.model
    if (cw.no_telepon && cw.no_telepon !== '-' && !lastPhone) lastPhone = cw.no_telepon
    if (cw.catatan_kendaraan && !notes) notes = cw.catatan_kendaraan
    if (cw.nama_pelanggan && !custName) custName = cw.nama_pelanggan
  })

  let cafeSpent = 0
  matchingStruk.forEach(s => {
    cafeSpent += parseFloat(s.total_tagihan || s.total || s.grand_total || 0)
  })

  const totalSpent = carwashSpent + cafeSpent

  // RFM & Loyalty calculations
  const segment = calculateRFMSegment({
    totalVisits,
    totalSpent,
    lastVisit: latestDate,
    settings,
    referenceDate: new Date()
  })

  const loyaltyLogsData = await fetchAllTenantRows(db, 'crm_loyalty_logs', tenantId)
  const loyalty = calculateLoyaltyStamps(
    rewardEligibleVisits,
    settings.target_stamps,
    settings.reward_title,
    redemptionCount(loyaltyLogsData || [], cleanQuery)
  )

  return {
    plat: cleanQuery,
    nama: custName || cleanQuery,
    model: lastModel || 'Mobil',
    noTelepon: lastPhone || '',
    catatanKhusus: notes || '',
    totalVisits,
    totalSpent,
    carwashSpent,
    cafeSpent,
    lastVisitDate: latestDate,
    segment,
    loyalty,
    settings
  }
}

/**
 * Records a claimed loyalty reward in crm_loyalty_logs from POS cashier.
 */
export async function recordLoyaltyClaim(db, {
  tenant_id = DEFAULT_TENANT_ID,
  plat,
  nama_pelanggan = '',
  reward_title = 'Gratis Hadiah Loyalty',
  reward_type = 'FREE_SERVICE',
  id_struk = null,
  notes = ''
}) {
  if (!db || !plat) return { error: new Error('Database client and plate required.') }
  try {
    const result = await redeemCustomerReward(db, {
      tenant_id, plat, nama_pelanggan, reward_title, reward_type, id_struk,
      notes: notes || `Klaim reward ${reward_title} di POS Kasir`
    })
    return { data: result.data, error: null }
  } catch (err) {
    console.warn('Error recording loyalty claim:', err)
    return { data: null, error: err }
  }
}

/**
 * Upserts a customer CRM profile from POS cashier intake.
 */
export async function upsertCRMCustomerProfile(db, {
  tenant_id = DEFAULT_TENANT_ID,
  plat,
  nama_pelanggan = '',
  no_whatsapp = '',
  model_kendaraan = '',
  catatan_khusus = ''
}) {
  if (!db || !plat) return { error: new Error('Database client and plate required.') }
  try {
    const normalizedPlat = plat.trim().toUpperCase()
    const { data: existing } = await db
      .from('crm_customers')
      .select('*')
      .eq('tenant_id', tenant_id)
      .eq('plat', normalizedPlat)

    if (existing && existing.length > 0) {
      const updates = {
        updated_at: new Date().toISOString()
      }
      if (nama_pelanggan) updates.nama_pelanggan = nama_pelanggan
      if (no_whatsapp) updates.no_whatsapp = no_whatsapp
      if (model_kendaraan) updates.model_kendaraan = model_kendaraan
      if (catatan_khusus) updates.catatan_khusus = catatan_khusus

      let updateQuery = db
        .from('crm_customers')
        .update(updates)
        .eq('id', existing[0].id)
      if (typeof updateQuery?.eq === 'function') {
        updateQuery = updateQuery.eq('tenant_id', tenant_id)
      }
      const { data, error } = await updateQuery
      if (error) throw error
      return { data, error: null }
    } else {
      const newRecord = {
        id: `crm_cust_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        tenant_id,
        plat: normalizedPlat,
        nama_pelanggan: nama_pelanggan || normalizedPlat,
        no_whatsapp: no_whatsapp || '',
        model_kendaraan: model_kendaraan || '',
        catatan_khusus: catatan_khusus || '',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      }
      const { data, error } = await db.from('crm_customers').insert([newRecord])
      if (error) throw error
      return { data, error: null }
    }
  } catch (err) {
    console.warn('Error upserting CRM customer profile:', err)
    return { data: null, error: err }
  }
}

