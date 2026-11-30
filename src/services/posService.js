/**
 * posService.js - POS Service Module for RelayPOS SaaS ERP
 * Enforces atomic checkout execution, server-side price validation,
 * and anti-overselling error handling.
 */

import { api } from './apiAdapter'
import { storageAdapter } from './storageAdapter'

export class PosCheckoutError extends Error {
  constructor(message, code, details = {}) {
    super(message)
    this.name = 'PosCheckoutError'
    this.code = code
    this.details = details
    this.isStockError = code === 'INSUFFICIENT_STOCK'
    this.isPaymentError = code === 'PAYMENT_UNDERPAID'
    this.isPriceMismatch = code === 'PRICE_MISMATCH'
    this.isDuplicate = code === 'DUPLICATE_TRANSACTION'
  }
}

// Cache of active settlement attempt keys per `${tenantId}:${idStruk}`
// Ensures stable idempotency key across retries until settlement succeeds or is explicitly cleared.
const activeSettlementAttemptKeys = new Map()

export const posService = {
  /**
   * Parse database RPC errors into user-friendly typed errors
   */
  parseCheckoutError(error) {
    const rawMsg = error?.message || String(error || '')

    if (rawMsg.includes('INSUFFICIENT_STOCK')) {
      const match = rawMsg.match(/INSUFFICIENT_STOCK:\s*(.*)/)
      const cleanDesc = match ? match[1].trim() : 'Stok produk/bahan baku di sistem tidak mencukupi untuk pesanan ini.'
      return new PosCheckoutError(cleanDesc, 'INSUFFICIENT_STOCK', { raw: rawMsg })
    }

    if (rawMsg.includes('PRICE_MISMATCH')) {
      const match = rawMsg.match(/PRICE_MISMATCH:\s*(.*)/)
      const cleanDesc = match ? match[1].trim() : 'Harga menu tidak sesuai dengan katalog resmi database.'
      return new PosCheckoutError(cleanDesc, 'PRICE_MISMATCH', { raw: rawMsg })
    }

    if (rawMsg.includes('MENU_NOT_FOUND')) {
      const match = rawMsg.match(/MENU_NOT_FOUND:\s*(.*)/)
      const cleanDesc = match ? match[1].trim() : 'Item menu tidak terdaftar dalam katalog resmi.'
      return new PosCheckoutError(cleanDesc, 'MENU_NOT_FOUND', { raw: rawMsg })
    }

    if (rawMsg.includes('INVALID_DISCOUNT')) {
      const match = rawMsg.match(/INVALID_DISCOUNT:\s*(.*)/)
      const cleanDesc = match ? match[1].trim() : 'Nominal diskon tidak valid atau melebihi total pesanan.'
      return new PosCheckoutError(cleanDesc, 'INVALID_DISCOUNT', { raw: rawMsg })
    }

    if (rawMsg.includes('DUPLICATE_TRANSACTION')) {
      return new PosCheckoutError('Nomor struk transaksi ini sudah pernah tersimpan sebelumnya.', 'DUPLICATE_TRANSACTION', { raw: rawMsg })
    }

    if (rawMsg.includes('PAYMENT_UNDERPAID')) {
      const match = rawMsg.match(/PAYMENT_UNDERPAID:\s*(.*)/)
      const cleanDesc = match ? match[1].trim() : 'Nominal pembayaran kurang dari total tagihan.'
      return new PosCheckoutError(cleanDesc, 'PAYMENT_UNDERPAID', { raw: rawMsg })
    }

    if (rawMsg.includes('CUSTOM_PRICING_UNAUTHORIZED')) {
      return new PosCheckoutError('Hanya Owner atau Administrator yang berwenang menetapkan tarif custom carwash.', 'CUSTOM_PRICING_UNAUTHORIZED', { raw: rawMsg })
    }

    if (rawMsg.includes('SURCHARGE_UNAUTHORIZED')) {
      return new PosCheckoutError('Biaya inap di atas Rp 500.000 memerlukan otorisasi Owner atau Administrator.', 'SURCHARGE_UNAUTHORIZED', { raw: rawMsg })
    }

    if (rawMsg.includes('UNAUTHORIZED')) {
      return new PosCheckoutError('Sesi kasir tidak terotentikasi. Silakan login kembali.', 'UNAUTHORIZED', { raw: rawMsg })
    }

    if (rawMsg.includes('USER_INACTIVE')) {
      return new PosCheckoutError('Akun pengguna dinonaktifkan. Hubungi Administrator.', 'USER_INACTIVE', { raw: rawMsg })
    }

    if (rawMsg.includes('TENANT_FORBIDDEN')) {
      return new PosCheckoutError('Akses transaksi lintas tenant ditolak.', 'TENANT_FORBIDDEN', { raw: rawMsg })
    }

    if (rawMsg.includes('VOID_FORBIDDEN')) {
      return new PosCheckoutError('Pembatalan (VOID) struk yang sudah lunas memerlukan izin Admin atau Owner.', 'VOID_FORBIDDEN', { raw: rawMsg })
    }

    if (rawMsg.includes('BRANCH_FORBIDDEN')) {
      return new PosCheckoutError('Anda tidak memiliki akses transaksi ke cabang ini.', 'BRANCH_FORBIDDEN', { raw: rawMsg })
    }

    if (rawMsg.includes('INVALID_QUANTITY')) {
      const match = rawMsg.match(/INVALID_QUANTITY:\s*(.*)/)
      const cleanDesc = match ? match[1].trim() : 'Kuantitas item tidak valid (harus lebih besar dari nol).'
      return new PosCheckoutError(cleanDesc, 'INVALID_QUANTITY', { raw: rawMsg })
    }

    if (rawMsg.includes('CARWASH_PACKAGE_NOT_FOUND')) {
      const match = rawMsg.match(/CARWASH_PACKAGE_NOT_FOUND:\s*(.*)/)
      const cleanDesc = match ? match[1].trim() : 'Paket carwash tidak terdaftar dalam katalog resmi.'
      return new PosCheckoutError(cleanDesc, 'CARWASH_PACKAGE_NOT_FOUND', { raw: rawMsg })
    }

    if (rawMsg.includes('BILL_ALREADY_SETTLED')) {
      return new PosCheckoutError('Tagihan ini sudah diselesaikan sebelumnya.', 'BILL_ALREADY_SETTLED', { raw: rawMsg })
    }

    if (rawMsg.includes('BILL_CANCELLED')) {
      return new PosCheckoutError('Tagihan ini telah dibatalkan dan tidak dapat dilunasi.', 'BILL_CANCELLED', { raw: rawMsg })
    }

    if (rawMsg.includes('BILL_NOT_FOUND')) {
      return new PosCheckoutError('Tagihan tidak ditemukan dalam tenant aktif.', 'BILL_NOT_FOUND', { raw: rawMsg })
    }

    if (rawMsg.includes('ACCOUNT_MAPPING_MISSING')) {
      const match = rawMsg.match(/ACCOUNT_MAPPING_MISSING:\s*(.*)/)
      const detail = match ? match[1].trim() : 'Bagan akun (COA) belum lengkap.'
      return new PosCheckoutError(`Konfigurasi bagan akun (COA) belum lengkap: ${detail}`, 'ACCOUNT_MAPPING_MISSING', { raw: rawMsg })
    }

    if (rawMsg.includes('JOURNAL_POSTING_FAILED') || rawMsg.includes('LEDGER_UNBALANCED')) {
      const match = rawMsg.match(/(?:JOURNAL_POSTING_FAILED|LEDGER_UNBALANCED):\s*(.*)/)
      const detail = match ? match[1].trim() : 'Debit dan kredit tidak seimbang.'
      return new PosCheckoutError(`Gagal membukukan transaksi ke jurnal buku besar (Zero Partial State): ${detail}`, 'JOURNAL_POSTING_FAILED', { raw: rawMsg })
    }

    if (rawMsg.includes('INVALID_SURCHARGE')) {
      const match = rawMsg.match(/INVALID_SURCHARGE:\s*(.*)/)
      const cleanDesc = match ? match[1].trim() : 'Biaya inap tidak valid atau melebihi batas wajar operasional.'
      return new PosCheckoutError(cleanDesc, 'INVALID_SURCHARGE', { raw: rawMsg })
    }

    if (rawMsg.includes('PRICE_MODIFICATION_FORBIDDEN')) {
      const match = rawMsg.match(/PRICE_MODIFICATION_FORBIDDEN:\s*(.*)/)
      const cleanDesc = match ? match[1].trim() : 'Perubahan nilai diskon atau pajak selama pelunasan tidak diizinkan.'
      return new PosCheckoutError(cleanDesc, 'PRICE_MODIFICATION_FORBIDDEN', { raw: rawMsg })
    }

    if (rawMsg.includes('IDEMPOTENCY_CONFLICT')) {
      return new PosCheckoutError('Struk ini telah diproses dengan payload transaksi yang berbeda.', 'IDEMPOTENCY_CONFLICT', { raw: rawMsg })
    }

    if (rawMsg.includes('FORBIDDEN')) {
      return new PosCheckoutError('Akses tenant tidak sah atau sesi telah berakhir.', 'FORBIDDEN', { raw: rawMsg })
    }

    if (rawMsg.includes('LOYALTY_REWARD_UNAVAILABLE') || rawMsg.includes('Stamp kunjungan belum cukup')) {
      const match = rawMsg.match(/(?:LOYALTY_REWARD_UNAVAILABLE|Stamp kunjungan belum cukup):\s*(.*)/)
      const detail = match ? match[1].trim() : 'Stamp kunjungan belum mencukupi atau hadiah loyalty tidak tersedia.'
      return new PosCheckoutError(detail, 'LOYALTY_REWARD_UNAVAILABLE', { raw: rawMsg })
    }

    if (rawMsg.includes('chk_stok_barang_non_negative')) {
      return new PosCheckoutError('Transaksi dibatalkan karena menyebabkan stok menjadi negatif.', 'INSUFFICIENT_STOCK', { raw: rawMsg })
    }

    return new PosCheckoutError(rawMsg || 'Terjadi kesalahan sistem saat memproses checkout.', 'UNKNOWN_ERROR', { raw: rawMsg })
  },

  /**
   * Executes atomic checkout via Backend RPC
   * Guarantees all-or-nothing execution across struk, cafe, carwash, and BOM inventory.
   */
  async executeCheckout({ tenantId, branchId, strukPayload, cafeItems = [], carwashPayload = null }) {
    if (!tenantId) {
      throw new PosCheckoutError('Tenant ID wajib disertakan untuk transaksi POS.', 'MISSING_TENANT_ID')
    }

    // Normalisasi cafeItems agar konsisten baik untuk camelCase maupun snake_case
    const normalizedCafeItems = (cafeItems || []).map(item => {
      const price = parseFloat(item.harga_satuan ?? item.harga ?? item.price ?? 0)
      const qty = parseFloat(item.qty ?? item.quantity ?? 1)
      const subtotal = parseFloat(item.subtotal ?? item.total ?? (price * qty))
      const name = item.nama_menu || item.nama || item.name || 'Menu'
      const rawId = item.menu_id || item.id_menu || item.id || null

      return {
        ...item,
        id_menu: item.id_menu || item.id || null,
        menu_id: rawId,
        stok_barang_id: item.stok_barang_id || null,
        nama_menu: name,
        nama: name,
        harga: price,
        harga_satuan: price,
        qty: qty,
        quantity: qty,
        subtotal: subtotal,
        total: subtotal
      }
    })

    // Normalisasi strukPayload agar konsisten dengan field database
    const totalTagihan = parseFloat(strukPayload.total_tagihan ?? strukPayload.total ?? strukPayload.total_biaya ?? strukPayload.total_belanja ?? 0)
    const rawNominalBayar = strukPayload.nominal_bayar ?? strukPayload.bayar ?? (
      (strukPayload.nominal_cash !== undefined || strukPayload.nominal_qris !== undefined)
        ? (parseFloat(strukPayload.nominal_cash || 0) + parseFloat(strukPayload.nominal_qris || 0))
        : (parseFloat(strukPayload.uang_diterima || 0) || totalTagihan)
    )
    const paymentMethod = String(strukPayload.metode_bayar ?? strukPayload.metode_pembayaran ?? 'CASH').toUpperCase().trim()
    const nonCash = paymentMethod === 'SPLIT'
      ? parseFloat(strukPayload.nominal_qris || 0) + parseFloat(strukPayload.nominal_transfer || 0)
      : 0
    const uangDiterima = parseFloat(strukPayload.uang_diterima ?? (parseFloat(rawNominalBayar) - nonCash))
    const tenderTotal = uangDiterima + nonCash
    const nominalBayar = Math.min(tenderTotal, totalTagihan)
    // Preview only: the RPC independently validates payment and computes change.
    const isCash = ['CASH', 'TUNAI', 'SPLIT'].includes(paymentMethod)
    const kembalian = isCash ? Math.max(0, Math.round((tenderTotal - totalTagihan) * 100) / 100) : 0

    const normalizedStruk = {
      ...strukPayload,
      metode_bayar: paymentMethod,
      metode_pembayaran: paymentMethod,
      subtotal: parseFloat(strukPayload.subtotal ?? strukPayload.total_biaya ?? totalTagihan),
      diskon: parseFloat(strukPayload.diskon ?? strukPayload.total_diskon ?? (parseFloat(strukPayload.diskon_cafe || 0) + parseFloat(strukPayload.diskon_carwash || 0)) ?? 0),
      pajak: parseFloat(strukPayload.pajak ?? 0),
      nominal_bayar: nominalBayar,
      bayar: nominalBayar,
      uang_diterima: uangDiterima,
      kembalian: kembalian,
      total_tagihan: totalTagihan,
      total_belanja: totalTagihan
    }

    try {
      const result = await api.transaksi.executeCheckout({
        tenant_id: tenantId,
        branch_id: branchId || null,
        struk_payload: normalizedStruk,
        cafe_items: normalizedCafeItems,
        carwash_payload: carwashPayload
      })

      return {
        success: true,
        data: result
      }
    } catch (err) {
      throw this.parseCheckoutError(err)
    }
  },

  /**
   * Executes atomic settlement for pending bills via Backend RPC
   * Guarantees all-or-nothing execution, server tender calculation, overnight fee isolation,
   * cashflow recording, and double-entry posting without double stock deduction.
   */
  async settlePendingBill({ tenantId, branchId, settlePayload = {} }) {
    if (!tenantId) {
      throw new PosCheckoutError('Tenant ID wajib disertakan untuk pelunasan tagihan POS.', 'MISSING_TENANT_ID')
    }

    const idStruk = settlePayload.id_struk || settlePayload.no_struk || settlePayload.id
    if (!idStruk) {
      throw new PosCheckoutError('Nomor struk wajib disertakan untuk pelunasan.', 'MISSING_ID_STRUK')
    }

    const paymentMethod = String(settlePayload.metode_bayar || 'CASH').toUpperCase().trim()
    const baseTotal = parseFloat(settlePayload.base_total ?? settlePayload.total_tagihan ?? settlePayload.total ?? 0)

    // Surcharge handling (overnight fee)
    const surcharge = settlePayload.surcharge || {}
    const isSurchargeEnabled = Boolean(surcharge.enabled && parseFloat(surcharge.nominal || 0) > 0)
    const surchargeNominal = isSurchargeEnabled ? parseFloat(surcharge.nominal || 0) : 0
    const surchargeKeterangan = surcharge.keterangan || 'Biaya Inap Kendaraan (1 Malam)'

    if (isSurchargeEnabled && surchargeNominal > 5000000) {
      throw new PosCheckoutError('Biaya inap melebihi batas wajar operasional (maksimum Rp 5.000.000).', 'INVALID_SURCHARGE')
    }

    const finalTotal = baseTotal + surchargeNominal

    let nCash = 0
    let nQris = 0
    let nTransfer = 0
    let tenderTotal = 0
    let uangDiterima = parseFloat(settlePayload.uang_diterima || 0)

    if (paymentMethod === 'SPLIT') {
      nCash = parseFloat(settlePayload.nominal_cash ?? settlePayload.split_cash ?? 0)
      nQris = parseFloat(settlePayload.nominal_qris ?? settlePayload.split_qris ?? 0)
      nTransfer = parseFloat(settlePayload.nominal_transfer ?? 0)
      tenderTotal = nCash + nQris + nTransfer
      if (!uangDiterima) uangDiterima = nCash
    } else if (['CASH', 'TUNAI'].includes(paymentMethod)) {
      nCash = finalTotal
      tenderTotal = uangDiterima || finalTotal
      if (!uangDiterima) uangDiterima = finalTotal
    } else if (paymentMethod === 'QRIS') {
      nQris = finalTotal
      tenderTotal = finalTotal
      uangDiterima = finalTotal
    } else {
      nTransfer = finalTotal
      tenderTotal = finalTotal
      uangDiterima = finalTotal
    }

    if (tenderTotal < finalTotal) {
      throw new PosCheckoutError('Pembayaran kurang dari total tagihan.', 'PAYMENT_UNDERPAID')
    }

    const isCashPayment = ['CASH', 'TUNAI', 'SPLIT'].includes(paymentMethod)
    const targetCash = paymentMethod === 'SPLIT' ? nCash : finalTotal
    const kembalian = isCashPayment && uangDiterima > targetCash ? Math.round((uangDiterima - targetCash) * 100) / 100 : 0

    // Stabilize idempotency key across retries for the same settlement attempt
    const attemptCacheKey = `${tenantId}:${idStruk}`
    const idempotencyKey = settlePayload.idempotency_key ||
      activeSettlementAttemptKeys.get(attemptCacheKey) ||
      `${idStruk}:settle:${Math.random().toString(36).slice(2, 10)}`

    activeSettlementAttemptKeys.set(attemptCacheKey, idempotencyKey)

    const normalizedPayload = {
      ...settlePayload,
      id_struk: idStruk,
      metode_bayar: paymentMethod,
      total_tagihan: finalTotal,
      nominal_bayar: finalTotal,
      nominal_cash: nCash,
      nominal_qris: nQris,
      nominal_transfer: nTransfer,
      uang_diterima: uangDiterima,
      kembalian: kembalian,
      idempotency_key: idempotencyKey,
      surcharge: {
        enabled: isSurchargeEnabled,
        nominal: surchargeNominal,
        keterangan: surchargeKeterangan
      }
    }

    try {
      const result = await api.transaksi.settlePendingBill({
        tenant_id: tenantId,
        branch_id: branchId || null,
        settle_payload: normalizedPayload
      })

      // Clean up attempt cache on success
      activeSettlementAttemptKeys.delete(attemptCacheKey)

      return {
        success: true,
        data: result
      }
    } catch (err) {
      throw this.parseCheckoutError(err)
    }
  },

  /**
   * Clears the active settlement attempt key for a bill (e.g., when cashier cancels or resets settlement)
   */
  clearSettlementAttempt(tenantId, idStruk) {
    if (tenantId && idStruk) {
      activeSettlementAttemptKeys.delete(`${tenantId}:${idStruk}`)
    }
  },

  async voidTransaction({ tenantId, idStruk, reason = 'Dibatalkan oleh Kasir/Owner', options = {} }) {
    if (!tenantId) {
      throw new PosCheckoutError('Tenant ID wajib disertakan untuk membatalkan transaksi.', 'MISSING_TENANT_ID')
    }
    if (!idStruk) {
      throw new PosCheckoutError('Nomor struk tidak ditemukan.', 'MISSING_ID_STRUK')
    }
    return await api.transaksi.voidTransaction({
      tenant_id: tenantId,
      id_struk: idStruk,
      reason,
      options
    })
  },

  async closeCashierShift({ tenantId, branchId = null, kasir = 'KASIR', tanggal, modalAwal = 0, kasFisik = 0, catatan = '' }) {
    if (!tenantId) {
      throw new PosCheckoutError('Tenant ID wajib disertakan untuk menutup shift kasir.', 'MISSING_TENANT_ID')
    }
    const resolvedDate = tanggal || new Date().toLocaleDateString('en-CA')
    return await api.transaksi.closeCashierShift({
      tenant_id: tenantId,
      branch_id: branchId || null,
      kasir: kasir || 'KASIR',
      tanggal: resolvedDate,
      modal_awal: modalAwal,
      kas_fisik: kasFisik,
      catatan
    })
  },

  async recordMoneyExchange({ tenantId, branchId = null, kasir = 'KASIR', cashOut = 0, qrisIn = 0, customer = 'Umum', tanggal }) {
    if (!tenantId) {
      throw new PosCheckoutError('Tenant ID wajib disertakan untuk tukar uang kasir.', 'MISSING_TENANT_ID')
    }
    const resolvedDate = tanggal || new Date().toLocaleDateString('en-CA')
    return await api.transaksi.recordMoneyExchange({
      tenant_id: tenantId,
      branch_id: branchId || null,
      kasir: kasir || 'KASIR',
      cash_out: cashOut,
      qris_in: qrisIn,
      customer,
      tanggal: resolvedDate
    })
  },

  async getPendingBills({ tenantId = null } = {}) {
    const data = await api.transaksi.getPendingBills({ tenant_id: tenantId })
    return (data || []).map((item) => ({
      id: item.id_struk,
      tanggal: item.tanggal,
      jam: item.jam,
      created_at: item.created_at || `${item.tanggal}T${item.jam || '00:00:00'}`,
      kasir: item.kasir || 'Kasir',
      total_harga: item.total_tagihan || 0,
      subtotal: item.subtotal || 0,
      diskon: item.diskon || 0,
      diskon_cafe: item.diskon_cafe || 0,
      diskon_carwash: item.diskon_carwash || 0,
      pajak: item.pajak || 0,
      metode_bayar: item.metode_bayar || 'CASH',
      cafe: (item.cafe || []).map((c) => ({
        nama_menu: c.nama_menu,
        jumlah: c.qty,
        harga_satuan: c.harga_satuan
      })),
      carwash: (item.carwash || []).map((cw) => ({
        paket: cw.paket,
        plat_nomor: cw.plat,
        harga: cw.harga,
        merk_mobil: cw.model,
        no_telepon: cw.no_telepon,
        kehadiran: cw.kehadiran
      }))
    }))
  },

  getTodayStartingCapital(tenantId, date = null) {
    const resolvedDate = date || new Date().toLocaleDateString('en-CA')
    const raw = storageAdapter.getItem(tenantId, `starting_capital_${resolvedDate}`, {
      legacyKey: `starting_capital_${tenantId}_${resolvedDate}`
    })
    if (raw === null || raw === undefined || raw === '') return null
    const parsed = parseFloat(raw)
    return Number.isFinite(parsed) ? parsed : 0
  },

  saveTodayStartingCapital(tenantId, amount, date = null) {
    const resolvedDate = date || new Date().toLocaleDateString('en-CA')
    const numeric = parseFloat(amount)
    if (!Number.isFinite(numeric) || numeric < 0) {
      throw new Error('Modal awal harus berupa angka positif.')
    }
    storageAdapter.setItem(tenantId, `starting_capital_${resolvedDate}`, numeric.toString())
    return numeric
  },

  /**
   * Pre-flight stock availability checker for UI validation before submission
   */
  validateCartStock(cart = [], inventoryList = [], resepList = []) {
    const warnings = []

    for (const item of cart) {
      const recipes = resepList.filter(
        r => r.nama_menu === item.nama_menu || r.daftar_menu === item.nama_menu
      )

      if (recipes.length > 0) {
        for (const r of recipes) {
          const needed = (parseFloat(r.jumlah_dibutuhkan || r.jumlah || 0)) * (item.qty || 1)
          const stockItem = inventoryList.find(
            s => s.nama_produk === r.nama_bahan || s.nama_produk === r.nama_bahan_baku
          )
          if (stockItem && parseFloat(stockItem.stok || 0) < needed) {
            warnings.push({
              item: item.nama_menu,
              material: stockItem.nama_produk,
              available: parseFloat(stockItem.stok || 0),
              needed
            })
          }
        }
      } else {
        const directStock = inventoryList.find(
          s => (s.nama_produk || '').toLowerCase() === (item.nama_menu || '').toLowerCase()
        )
        if (directStock && parseFloat(directStock.stok || 0) < (item.qty || 1)) {
          warnings.push({
            item: item.nama_menu,
            material: directStock.nama_produk,
            available: parseFloat(directStock.stok || 0),
            needed: item.qty || 1
          })
        }
      }
    }

    return {
      isValid: warnings.length === 0,
      warnings
    }
  }
}

export default posService
