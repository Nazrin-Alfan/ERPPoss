import { describe, it, expect, beforeEach } from 'vitest'
import {
  formatReceiptDate,
  formatRupiahReceipt,
  buildOrderReceiptData,
  buildPaymentReceiptData,
  generateWhatsAppReceiptMessage,
  generateCarwashReadyWhatsAppMessage,
  parseWhatsAppInlineFormatting,
  calculateSettlementWithSurcharge,
  DEFAULT_RECEIPT_CONFIG,
  getReceiptConfig,
  saveReceiptConfig,
  clearReceiptStorageMock
} from '../receiptHelpers'

describe('Receipt Generator & Thermal Printing Helpers', () => {
  beforeEach(() => {
    clearReceiptStorageMock()
  })

  const sampleOrder = {
    id_struk: 'ord-12345678-abcd',
    tanggal: '2026-09-20',
    jam: '14:30:00',
    kasir: 'RIAN',
    status_bayar: 'Pending',
    total_tagihan: 75000,
    carwash: [
      {
        plat: 'B 1234 ABC',
        model: 'Innova Reborn',
        paket: 'PAKET CUCI BIASA',
        ukuran: 'Large',
        variant: 'Regular',
        harga: 75000,
        kehadiran: 'TINGGAL',
        no_telepon: '081234567890'
      }
    ],
    cafe: [
      {
        nama_menu: 'Es Kopi Susu',
        qty: 1,
        harga_satuan: 18000,
        subtotal: 18000
      }
    ]
  }

  it('1. should build correct Bukti Order data structure for dropped-off cars', () => {
    const receiptData = buildOrderReceiptData(sampleOrder)

    expect(receiptData.type).toBe('ORDER_DROP_OFF')
    expect(receiptData.title).toBe('BUKTI PENERIMAAN KENDARAAN')
    expect(receiptData.orderNumber).toBe('ORD-12345678-ABCD')
    expect(receiptData.isPaid).toBe(false)
    expect(receiptData.kehadiran).toBe('DITINGGAL')
    expect(receiptData.plat).toBe('B 1234 ABC')
    expect(receiptData.model).toBe('Innova Reborn')
    expect(receiptData.items.length).toBeGreaterThan(0)
    expect(receiptData.disclaimer).toContain('Simpan bukti ini sebagai tanda terima')
  })

  it('2. should build correct Bukti Pembayaran data structure when paid', () => {
    const paidOrder = {
      ...sampleOrder,
      status_bayar: 'Selesai',
      metode_bayar: 'CASH',
      nominal_cash: 100000,
      nominal_qris: 0,
      uang_diterima: 100000,
      kembalian: 25000
    }

    const receiptData = buildPaymentReceiptData(paidOrder)

    expect(receiptData.type).toBe('PAYMENT_RECEIPT')
    expect(receiptData.title).toBe('STRUK BUKTI PEMBAYARAN')
    expect(receiptData.isPaid).toBe(true)
    expect(receiptData.metodeBayar).toBe('CASH')
    expect(receiptData.uangDiterima).toBe(100000)
    expect(receiptData.kembalian).toBe(25000)
  })

  it('3. should generate clean, formatted WhatsApp message for Bukti Order', () => {
    const receiptData = buildOrderReceiptData(sampleOrder)
    const { phone, url, message } = generateWhatsAppReceiptMessage(receiptData, '081234567890')

    expect(phone).toBe('6281234567890')
    expect(message).toContain('*RELAYPOS CARWASH & CAFE*')
    expect(message).toContain('*BUKTI PENERIMAAN KENDARAAN*')
    expect(message).toContain('B 1234 ABC')
    expect(message).toContain('ORD-12345678')
    expect(message).toContain('DITINGGAL')
    expect(url).toContain('https://wa.me/6281234567890?text=')
  })

  it('4. should calculate settlement correctly when custom overnight surcharge is applied', () => {
    const baseTotal = 75000
    const surcharge = {
      enabled: true,
      nominal: 50000,
      keterangan: 'Biaya Inap Kendaraan (1 Malam)'
    }

    const result = calculateSettlementWithSurcharge(baseTotal, surcharge)

    expect(result.finalTotal).toBe(125000)
    expect(result.surchargeAmount).toBe(50000)
    expect(result.surchargeDescription).toBe('Biaya Inap Kendaraan (1 Malam)')
  })

  it('5. should handle settlement without surcharge when disabled or zero', () => {
    const baseTotal = 75000
    const result = calculateSettlementWithSurcharge(baseTotal, { enabled: false, nominal: 50000 })

    expect(result.finalTotal).toBe(75000)
    expect(result.surchargeAmount).toBe(0)
  })

  it('6. should load default receipt configuration and support custom overrides', () => {
    const defaultConf = getReceiptConfig()
    expect(defaultConf.storeName).toBe('RELAYPOS CARWASH & CAFE')
    expect(defaultConf.orderReceiptTitle).toBe('BUKTI PENERIMAAN KENDARAAN')

    const customUpdate = {
      storeName: 'AUTO GLOSS & CAFE KEMANG',
      storeAddress: 'Jl. Kemang Raya No. 45',
      storePhone: '0811-9988-7766',
      orderReceiptTitle: 'TANDA TERIMA MOBIL MASUK',
      orderDisclaimer: 'Periksa barang berharga sebelum meninggalkan mobil Anda.'
    }

    saveReceiptConfig(customUpdate)
    const saved = getReceiptConfig()

    expect(saved.storeName).toBe('AUTO GLOSS & CAFE KEMANG')
    expect(saved.storeAddress).toBe('Jl. Kemang Raya No. 45')
    expect(saved.orderReceiptTitle).toBe('TANDA TERIMA MOBIL MASUK')

    // Data struk yang dibentuk otomatis menggunakan konfigurasi custom ini
    const customOrderReceipt = buildOrderReceiptData(sampleOrder)
    expect(customOrderReceipt.storeName).toBe('AUTO GLOSS & CAFE KEMANG')
    expect(customOrderReceipt.title).toBe('TANDA TERIMA MOBIL MASUK')
    expect(customOrderReceipt.disclaimer).toBe('Periksa barang berharga sebelum meninggalkan mobil Anda.')
    // Footer catatan kaki wajib terkunci sebagai media branding RelayPOS
    expect(customOrderReceipt.footerText).toBe('Powered by RelayPOS • Cloud Enterprise System')
  })

  it('7. should accurately format Cafe POS settlement receipt without missing fields or fallback to ORD-00000000', () => {
    const cafeSettledOrder = {
      id_struk: 'BILL-889900',
      receiptNumber: 'BILL-889900',
      tanggal: '2026-11-05',
      jam: '14:30:00',
      kasir: 'KASIR CAFE',
      no_meja: 'Meja 05',
      nama_pelanggan: 'Pelanggan Meja 05',
      cafe: [
        { nama_menu: 'Espresso', qty: 2, harga_satuan: 18000, subtotal: 36000, catatan: 'Less sugar' },
        { nama_menu: 'Croissant', qty: 1, harga_satuan: 25000, subtotal: 25000, catatan: '' }
      ],
      subtotal: 61000,
      diskon_cafe: 10000,
      total_tagihan: 51000,
      metode_bayar: 'QRIS',
      uang_diterima: 51000,
      kembalian: 0,
      tenantName: 'RelayPOS Cafe Kemang'
    }

    const receipt = buildPaymentReceiptData(cafeSettledOrder)

    expect(receipt.orderNumber).not.toBe('ORD-00000000')
    expect(receipt.orderNumber).toBe('BILL-889900')
    expect(receipt.total).toBe(51000)
    expect(receipt.totalTagihan).toBe(51000)
    expect(receipt.items.length).toBe(2)
    expect(receipt.items[0].name).toBe('Espresso')
    expect(receipt.items[0].qty).toBe(2)
    expect(receipt.items[1].name).toBe('Croissant')
    expect(receipt.metodeBayar).toBe('QRIS')
    expect(receipt.isPaid).toBe(true)
    expect(receipt.statusBayar).toBe('LUNAS')
  })

  it('8. should customize WhatsApp receipt via freeform templates without 4-byte emojis while keeping permanent watermark', () => {
    const defaultOrderRes = generateWhatsAppReceiptMessage(buildOrderReceiptData(sampleOrder), '081234567890')
    expect(defaultOrderRes.message).not.toContain('--------------------------------')
    expect(defaultOrderRes.message).not.toMatch(/[\uD800-\uDFFF]/)
    expect(defaultOrderRes.message).toContain('Powered by RelayPOS • Cloud Enterprise System')

    saveReceiptConfig({
      paymentDisclaimer: 'TEKS STRUK THERMAL SAJA',
      waOrderTemplate: 'Halo dari {nama_toko}\nPlat: {plat}\nDiskon:\n{diskon}\nTotal: {total}',
      waPaymentTemplate: 'Terima kasih {nama_toko}!\nNota: {no_order}\n{rincian_item}\nBayar: {total}\nReview: https://g.page/r/relaypos'
    })

    const paidOrder = {
      ...sampleOrder,
      status_bayar: 'Selesai',
      metode_bayar: 'CASH',
      uang_diterima: 100000,
      kembalian: 25000
    }
    const orderRes = generateWhatsAppReceiptMessage(buildOrderReceiptData(sampleOrder), '081234567890')
    expect(orderRes.message).toContain('Halo dari RELAYPOS CARWASH & CAFE')
    expect(orderRes.message).toContain('Plat: B 1234 ABC')
    // Placeholder line {diskon} yang kosong otomatis dihapus bersih
    expect(orderRes.message).not.toContain('{diskon}')

    const paidRes = generateWhatsAppReceiptMessage(buildPaymentReceiptData(paidOrder), '081234567890')
    expect(paidRes.message).toContain('Terima kasih RELAYPOS CARWASH & CAFE!')
    expect(paidRes.message).toContain('Nota: ORD-12345678-ABCD')
    expect(paidRes.message).toContain('Review: https://g.page/r/relaypos')
    expect(paidRes.message).not.toContain('TEKS STRUK THERMAL SAJA')
    // Watermark permanen RelayPOS tetap ada walau template dikosongkan
    expect(paidRes.message).toContain('Powered by RelayPOS • Cloud Enterprise System')

    const emptyTplRes = generateWhatsAppReceiptMessage(buildPaymentReceiptData(paidOrder), '081234567890', {
      waPaymentTemplate: ''
    })
    expect(emptyTplRes.message).toContain('Powered by RelayPOS • Cloud Enterprise System')
  })

  it('9. should parse WhatsApp inline formatting (*bold*, _italic_, ~strike~, ```mono```) cleanly without breaking URLs', () => {
    const tokens = parseWhatsAppInlineFormatting('Halo *Budi*, _miring_ ~lama~ ```ORD-123``` cek https://example.com/a_b_c')

    expect(tokens).toContainEqual({ type: 'bold', text: 'Budi' })
    expect(tokens).toContainEqual({ type: 'italic', text: 'miring' })
    expect(tokens).toContainEqual({ type: 'strike', text: 'lama' })
    expect(tokens).toContainEqual({ type: 'mono', text: 'ORD-123' })
    expect(tokens.some((t) => t.type === 'text' && t.text.includes('https://example.com/a_b_c'))).toBe(true)
    expect(tokens.some((t) => t.type === 'italic' && t.text === 'b')).toBe(false)
  })

  it('10. should generate configurable carwash ready WA notification without hardcoded RelayPOS outlet name', () => {
    const queueItem = {
      noTelepon: '0812-3456-7890',
      model: 'Honda Civic',
      platNomor: 'B 1234 ABC',
      paket: 'Cuci Salju + Wax',
      strukId: 'STR-001',
      tanggal: '2026-12-07'
    }

    // Fallback ke nama tenant jika storeName masih default
    const fallbackRes = generateCarwashReadyWhatsAppMessage(queueItem, null, 'Kinclong Auto Wash')
    expect(fallbackRes.phone).toBe('6281234567890')
    expect(fallbackRes.message).toContain('Pelanggan *Kinclong Auto Wash*')
    expect(fallbackRes.message).toContain('*SIAP DIAMBIL* di *Kinclong Auto Wash*')
    expect(fallbackRes.message).toContain('*Honda Civic (B 1234 ABC)*')
    expect(fallbackRes.message).toContain('Layanan: Cuci Salju + Wax')
    expect(fallbackRes.url).toContain('https://wa.me/6281234567890?text=')

    // Custom template dari receipt_config tenant
    const customRes = generateCarwashReadyWhatsAppMessage(queueItem, {
      storeName: 'Jaya Gloss',
      waCarwashReadyTemplate: 'Halo dari {nama_toko}! Mobil {model} ({plat}) paket {paket} sudah siap diambil.'
    })
    expect(customRes.message).toContain('Halo dari Jaya Gloss! Mobil Honda Civic (B 1234 ABC) paket Cuci Salju + Wax sudah siap diambil.')
    expect(customRes.message).toContain('Powered by RelayPOS • Cloud Enterprise System')
  })
})
