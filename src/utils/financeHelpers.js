import { generateUUID } from './helpers.js'

export const normalizeCategory = (cat) => {
  if (!cat || typeof cat !== 'string') return ''
  const trimmed = cat.trim()
  if (!trimmed) return ''
  const lower = trimmed.toLowerCase()

  if (lower === 'operasional') return 'Operasional'
  if (lower === 'bahan baku' || lower === 'bahan_baku') return 'Bahan Baku'
  if (lower === 'sewa') return 'Sewa'
  if (lower === 'casbon') return 'Casbon'
  if (lower.startsWith('casbon -')) {
    return 'Casbon - ' + trimmed.substring(8).trim()
  }
  if (lower === 'ambil uang paketan') return 'Ambil Uang Paketan'
  if (lower === 'barang') return 'Barang'
  if (lower === 'lain-lain' || lower === 'lain lain' || lower === 'lainnya') return 'Lain-lain'
  if (lower === 'modal awal' || lower === 'modal') return 'Modal Awal'
  if (lower === 'pemasukan lain-lain' || lower === 'pemasukan lain') return 'Pemasukan Lain-lain'
  if (lower === 'omzet penjualan' || lower === 'omset' || lower === 'omzet' || lower === 'omset harian' || lower === 'omzet harian') return 'Omzet Penjualan'
  if (lower === 'gaji karyawan' || lower === 'gaji') return 'Gaji Karyawan'

  const acronyms = { 'f&b': 'F&B', 'pam': 'PAM', 'atk': 'ATK', 'qris': 'QRIS', 'pos': 'POS', 'hpp': 'HPP', 'wifi': 'WiFi' }
  return trimmed
    .split(/\s+/)
    .map(word => {
      const wLow = word.toLowerCase()
      if (acronyms[wLow]) return acronyms[wLow]
      if (wLow.startsWith('(') && wLow.endsWith(')') && acronyms[wLow.slice(1, -1)]) {
        return `(${acronyms[wLow.slice(1, -1)]})`
      }
      return word.charAt(0).toUpperCase() + word.slice(1)
    })
    .join(' ')
}

export const normalizeJenis = (jenis) => {
  if (!jenis || typeof jenis !== 'string') return ''
  const trimmed = jenis.trim()
  if (!trimmed) return ''
  const lower = trimmed.toLowerCase()

  if (lower === 'pengeluaran cafe' || lower === 'cafe') return 'Pengeluaran Cafe'
  if (lower === 'pengeluaran carwash' || lower === 'carwash') return 'Pengeluaran Carwash'
  if (lower === 'pengeluaran bersama' || lower === 'bersama') return 'Pengeluaran Bersama'
  if (lower === 'pengeluaran') return 'Pengeluaran'
  if (lower === 'operasional') return 'Operasional'
  if (lower === 'casbon') return 'Casbon'
  if (lower === 'pemasukan') return 'Pemasukan'
  if (lower === 'pemasukan cafe') return 'Pemasukan Cafe'
  if (lower === 'pemasukan carwash') return 'Pemasukan Carwash'
  if (lower === 'pemasukan lain-lain' || lower === 'pemasukan lain') return 'Pemasukan Lain-lain'
  if (lower === 'pindah' || lower === 'pindah saldo' || lower === 'transfer') return 'Pindah'

  return trimmed
    .split(/\s+/)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')
}

export const formatCurrencyInput = (value) => {
  if (value === null || value === undefined || value === '') return ''
  const digits = String(value).replace(/\D/g, '')
  if (!digits) return ''
  return Number(digits).toLocaleString('id-ID')
}

export const parseCurrencyInput = (formattedValue) => {
  if (formattedValue === null || formattedValue === undefined || formattedValue === '') return 0
  const digits = String(formattedValue).replace(/\D/g, '')
  return digits ? parseInt(digits, 10) : 0
}

export const validateExpenseForm = (form, barangMasukList, isRestockDetail) => {
  const totalVal = parseFloat(form.total_harga)
  if (isNaN(totalVal) || totalVal <= 0) {
    return { isValid: false, error: 'Total harga pengeluaran harus lebih besar dari 0.' }
  }
  const normKat = normalizeCategory(form.kategori)
  const requiresRestock = isRestockDetail !== undefined
    ? Boolean(isRestockDetail)
    : (form?.is_restock_detail !== undefined ? Boolean(form.is_restock_detail) : normKat === 'Bahan Baku')

  if (requiresRestock && (!barangMasukList || barangMasukList.length === 0)) {
    return { isValid: false, error: 'Daftar barang masuk/restok wajib diisi untuk kategori Bahan Baku.' }
  }
  return { isValid: true }
}

export const validateExpenseWithPosBalance = (form, posBalances = {}, isRestockDetail = false, barangMasukList = []) => {
  const baseValid = validateExpenseForm(form, barangMasukList, isRestockDetail)
  if (!baseValid.isValid) {
    return { ...baseValid, isOverdraft: false }
  }
  const pos = form.pos
  const nominal = parseFloat(form.total_harga || 0)
  if (pos && posBalances && typeof posBalances[pos] === 'number') {
    const available = posBalances[pos]
    if (nominal > available) {
      return {
        isValid: false,
        isOverdraft: true,
        error: `Saldo pada pos ${pos} tidak mencukupi (Tersedia: ${available}, Dibutuhkan: ${nominal})`
      }
    }
  }
  return { isValid: true, isOverdraft: false }
}

export const validateTransferForm = (form, posBalances = {}) => {
  if (!form.pos_asal || !form.pos_tujuan) {
    return { isValid: false, error: 'Pos asal dan pos tujuan wajib dipilih.' }
  }
  if (form.pos_asal === form.pos_tujuan) {
    return { isValid: false, error: 'Pos asal dan pos tujuan tidak boleh sama.' }
  }
  const nominal = parseFloat(form.nominal || 0)
  if (isNaN(nominal) || nominal <= 0) {
    return { isValid: false, error: 'Nominal transfer harus lebih besar dari 0.' }
  }
  if (posBalances && typeof posBalances[form.pos_asal] === 'number') {
    const available = posBalances[form.pos_asal]
    if (nominal > available) {
      return {
        isValid: false,
        error: `Saldo pada pos asal ${form.pos_asal} tidak mencukupi (Tersedia: ${available}, Dibutuhkan: ${nominal})`
      }
    }
  }
  return { isValid: true }
}

export const formatExpensePayload = ({
  form,
  barangMasukList,
  stokBahan,
  newCfId,
  todayDate,
  timestamp,
  isRestockDetail
}) => {
  const totalVal = parseFloat(form.total_harga)
  const normKat = normalizeCategory(form.kategori || 'Operasional')
  const normJenis = normalizeJenis(form.jenis || 'Pengeluaran')
  const requiresRestock = isRestockDetail !== undefined
    ? Boolean(isRestockDetail)
    : (form?.is_restock_detail !== undefined ? Boolean(form.is_restock_detail) : normKat === 'Bahan Baku')
  const isBahanBaku = requiresRestock && barangMasukList && barangMasukList.length > 0
  const txDate = form.tanggal || todayDate

  const isEmployeeCasbon = (normKat.toLowerCase().includes('casbon') || normKat.toLowerCase().includes('kasbon') || normJenis.toLowerCase().includes('casbon') || normJenis.toLowerCase().includes('kasbon')) && form.karyawan
  const finalKet = isEmployeeCasbon && !form.keterangan.toUpperCase().includes(form.karyawan.toUpperCase())
    ? `Casbon ${form.karyawan} (${form.keterangan || 'Tanpa catatan'})`
    : form.keterangan
  const finalKat = isEmployeeCasbon ? `Casbon - ${form.karyawan}` : normKat

  const isUuid = (val) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val)

  const cashflow = {
    id_cashflow: newCfId,
    id_sumber: null,
    tanggal: txDate,
    keterangan_transaksi: finalKet,
    jenis: normJenis,
    kategori: finalKat,
    pemasukan: 0,
    pengeluaran: totalVal,
    pos: form.pos,
    apakah_stok: Boolean(isBahanBaku),
    qty: isBahanBaku ? barangMasukList.reduce((sum, item) => sum + parseFloat(item.jumlah || 0), 0) : 0,
    created_at: timestamp,
    ...(isEmployeeCasbon && isUuid(form.karyawan_id) ? { karyawan_id: form.karyawan_id } : {})
  }

  const details = isBahanBaku
    ? barangMasukList.map(item => {
        const matchingBahan = stokBahan.find(
          b =>
            b.id === item.id_bahan_baku ||
            b.id_bahan_baku === item.id_bahan_baku ||
            b.id_barang === item.id_bahan_baku ||
            b.nama_bahan === item.id_bahan_baku ||
            b.nama_produk === item.id_bahan_baku
        )
        const resolvedUuid = matchingBahan && isUuid(matchingBahan.id)
          ? matchingBahan.id
          : (isUuid(item.id_bahan_baku) ? item.id_bahan_baku : null)
        const resolvedSku = matchingBahan?.id_barang || matchingBahan?.id_bahan_baku || String(item.id_bahan_baku || '')

        return {
          id_masuk: generateUUID(),
          id_pengeluaran: null,
          id_cashflow: newCfId,
          id_bahan_baku: resolvedUuid,
          id_barang: resolvedSku || null,
          tanggal: txDate,
          nama_produk: matchingBahan ? (matchingBahan.nama_produk || matchingBahan.nama_bahan) : item.id_bahan_baku,
          jumlah_masuk: parseFloat(item.jumlah) || 0,
          harga_satuan: parseFloat(item.harga_satuan) || 0
        }
      })
    : []

  return { cashflow, details }
}

export const validateIncomeForm = (form) => {
  const nominalVal = parseFloat(form.nominal)
  if (!form.keterangan || !form.keterangan.trim()) {
    return { isValid: false, error: 'Keterangan pemasukan wajib diisi.' }
  }
  if (isNaN(nominalVal) || nominalVal <= 0) {
    return { isValid: false, error: 'Nominal pemasukan harus lebih besar dari 0.' }
  }
  return { isValid: true }
}

export const formatIncomePayload = ({ form, newCfId, todayDate, timestamp }) => {
  const nominalVal = parseFloat(form.nominal)
  return {
    id_cashflow: newCfId,
    id_sumber: null,
    tanggal: form.tanggal || todayDate,
    keterangan_transaksi: form.keterangan,
    jenis: normalizeJenis(form.jenis || 'Pemasukan'),
    kategori: normalizeCategory(form.kategori || 'Pemasukan Lain-lain'),
    pemasukan: nominalVal,
    pengeluaran: 0,
    pos: form.pos,
    created_at: timestamp
  }
}

export const validatePosExpenseForm = (form) => {
  const nominalVal = parseFloat(form.nominal)
  const normKat = normalizeCategory(form.kategori)
  const isCasbonCheck = normKat === 'Casbon' || 
                       normKat === 'Ambil Uang Paketan' || 
                       String(form.kategori || '').toLowerCase().includes('casbon') || 
                       String(form.kategori || '').toLowerCase().includes('kasbon')
  if (isCasbonCheck && (!form.karyawan || !form.karyawan.trim())) {
    return { isValid: false, error: 'Pilih karyawan penerima terlebih dahulu.' }
  }
  if (!form.keterangan || !form.keterangan.trim()) {
    return { isValid: false, error: 'Keterangan pengeluaran wajib diisi.' }
  }
  if (isNaN(nominalVal) || nominalVal <= 0) {
    return { isValid: false, error: 'Nominal pengeluaran harus lebih besar dari 0.' }
  }

  // Validasi pembelian bahan baku: jika item bahan baku dipilih atau kategori bahan baku aktif
  const isBahanBaku = String(form.kategori || '').toLowerCase().includes('bahan') || Boolean(form.id_bahan_baku)
  if (isBahanBaku && form.id_bahan_baku) {
    const qtyVal = parseFloat(form.qty)
    if (isNaN(qtyVal) || qtyVal <= 0) {
      return { isValid: false, error: 'Jumlah / Qty bahan baku yang dibeli wajib diisi lebih dari 0.' }
    }
  }

  return { isValid: true }
}

export const formatPosExpensePayload = ({ form, todayDate, currentTime, newExpId }) => {
  const nominalVal = parseFloat(form.nominal)
  const normKat = normalizeCategory(form.kategori || 'Operasional')
  const isCasbon = normKat === 'Casbon' || 
                   String(form.kategori || '').toLowerCase().includes('casbon') || 
                   String(form.kategori || '').toLowerCase().includes('kasbon')
  const isPaketan = normKat === 'Ambil Uang Paketan' || String(form.kategori || '').toLowerCase().includes('paketan')
  const isTukarUang =
    normKat.toLowerCase().includes('tukar') ||
    normKat.toLowerCase().includes('pindah') ||
    (form.keterangan || '').toLowerCase().includes('tukar uang') ||
    (form.keterangan || '').toLowerCase().includes('keluar uang cash') ||
    (form.keterangan || '').toLowerCase().includes('tukar cash')
  const isEmployeeRelated = isCasbon || isPaketan
  const jenisVal = isCasbon
    ? 'Casbon'
    : isPaketan
    ? 'Ambil Uang Paketan'
    : isTukarUang
    ? 'Pindah'
    : normalizeJenis(form.jenis || `Pengeluaran ${form.unit || 'Cafe'}`)
  
  // Pastikan sinkronisasi stok hanya terjadi jika kategori memang terkait Bahan Baku
  const isBahanCategory = String(form.kategori || '').toLowerCase().includes('bahan')
  const rawItemId = isBahanCategory ? (form.id_barang || form.id_bahan_baku || '') : ''
  const hasRawMaterial = Boolean(rawItemId)
  const qtyVal = hasRawMaterial ? parseFloat(form.qty || 0) : 0

  const isUuid = (val) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val)

  const res = {
    id_pengeluaran: newExpId,
    tanggal: form.tanggal || todayDate,
    jam: form.jam || currentTime,
    jenis: jenisVal,
    kategori: isEmployeeRelated ? `${normKat} - ${form.karyawan}` : normKat,
    nominal: nominalVal,
    nama_pengeluaran: isEmployeeRelated ? `${normKat} ${form.karyawan} (${form.keterangan || 'Tanpa catatan'})` : form.keterangan,
    apakah_stok: Boolean(hasRawMaterial),
    id_bahan_baku: rawItemId,
    qty: qtyVal,
    ...(isEmployeeRelated && isUuid(form.karyawan_id) ? { karyawan_id: form.karyawan_id } : {})
  }

  if (form.id_barang && isBahanCategory) {
    res.id_barang = form.id_barang
  }

  return res
}

export const validateEditCashflowForm = (form) => {
  const pemasukanVal = parseFloat(form.pemasukan || 0)
  const pengeluaranVal = parseFloat(form.pengeluaran || 0)
  if (!form.keterangan_transaksi || !form.keterangan_transaksi.trim()) {
    return { isValid: false, error: 'Keterangan transaksi wajib diisi.' }
  }
  if (pemasukanVal <= 0 && pengeluaranVal <= 0) {
    return { isValid: false, error: 'Nominal pemasukan atau pengeluaran harus lebih besar dari 0.' }
  }
  return { isValid: true }
}

export const generateCSVString = (headers, rows) => {
  const escapeCell = (cell) => {
    if (cell === null || cell === undefined) return '""'
    const text = String(cell)
    // CSV quotes escape structure, but spreadsheets still evaluate formulas.
    // Prefix untrusted text only; real numeric amounts retain their value.
    const inertText = typeof cell === 'string' && /^[\s\uFEFF]*[=+\-@\t\r\n]/.test(text)
      ? `'${text}`
      : text
    const str = inertText.replace(/"/g, '""')
    return `"${str}"`
  }

  const headerLine = headers.map(h => escapeCell(h.label)).join(',')
  const rowLines = rows.map(row => {
    return headers.map(h => {
      const val = typeof h.accessor === 'function' ? h.accessor(row) : row[h.key]
      return escapeCell(val)
    }).join(',')
  })

  return '\uFEFF' + [headerLine, ...rowLines].join('\r\n')
}

export const downloadCSV = (csvContent, fileName) => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.setAttribute('href', url)
  link.setAttribute('download', fileName.endsWith('.csv') ? fileName : `${fileName}.csv`)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

export const isPindahSaldo = (item) => {
  if (!item) return false
  const j = String(item.jenis || '').toLowerCase().trim()
  const k = String(item.kategori || '').toLowerCase().trim()
  const ket = String(item.keterangan_transaksi || item.keterangan || item.nama_pengeluaran || '').toLowerCase().trim()

  // Jika transaksi adalah biaya admin / fee penukaran uang, ini adalah pendapatan riil toko (bukan pindah saldo)
  if (ket.includes('biaya admin') || ket.includes('admin fee') || ket.includes('fee tukar') || k.includes('admin fee')) {
    return false
  }

  return (
    j.includes('pindah') ||
    k.includes('pindah') ||
    j.includes('transfer saldo') ||
    k.includes('transfer saldo') ||
    ket.includes('pindah saldo') ||
    ket.includes('transfer saldo') ||
    ket.includes('mutasi saldo') ||
    k.includes('tukar uang') ||
    k.includes('tukar cash') ||
    ket.includes('tukar uang') ||
    ket.includes('tukar cash') ||
    ket.includes('keluar uang cash') ||
    ket.includes('tarik tunai') ||
    ket.includes('lebih qris')
  )
}

export const isNonOperatingCashflow = (item) => {
  if (!item) return false
  if (isPindahSaldo(item)) return true
  const j = String(item.jenis || '').toLowerCase().trim()
  const k = String(item.kategori || '').toLowerCase().trim()
  const ket = String(item.keterangan_transaksi || item.keterangan || item.nama_pengeluaran || '').toLowerCase().trim()
  const src = String(item.id_sumber || '').toUpperCase().trim()
  return (
    j.includes('mutasi internal') ||
    k.includes('prive') ||
    k.includes('penarikan owner') ||
    ket.includes('prive') ||
    k.includes('pembatalan / void pos') ||
    src.startsWith('CF-VOID-')
  )
}

/** True for POS receipt/settlement income rows eligible for daily rollup in Finance.jsx. */
export const isPosReceiptIncomeRow = (item) => {
  if (!item || isNonOperatingCashflow(item)) return false
  if (!(parseFloat(item.pemasukan || 0) > 0)) return false
  const src = String(item.id_sumber || '').toUpperCase().trim()
  const cfId = String(item.id_cashflow || '').toUpperCase().trim()
  const kat = String(item.kategori || '').toLowerCase().trim()
  const jenis = String(item.jenis || '').toLowerCase().trim()
  const ket = String(item.keterangan_transaksi || '').toLowerCase().trim()
  return (
    src.startsWith('CF-POS-') ||
    src.startsWith('CF-SETTLE-') ||
    cfId.startsWith('CF-POS-') ||
    cfId.startsWith('CF-SETTLE-') ||
    kat.includes('pendapatan kasir') ||
    jenis.includes('pendapatan pos') ||
    ket.includes('penjualan kasir pos') ||
    ket.includes('pelunasan pos') ||
    ket.includes('pemasukan kasir')
  )
}

/** Group POS receipt income rows by (tanggal, pocket_id || pos) while preserving non-POS rows 1:1. */
export const groupDailyPosCashflows = (rows = []) => {
  if (!Array.isArray(rows) || rows.length === 0) return []
  const output = []
  const groupByKey = new Map()

  rows.forEach((item) => {
    if (!isPosReceiptIncomeRow(item)) {
      output.push(item)
      return
    }
    const dateKey = String(item.tanggal || '').slice(0, 10)
    const pocketKey = item.pocket_id || item.pos || 'SALDO CASH'
    const key = `${dateKey}::${pocketKey}`
    let group = groupByKey.get(key)
    if (!group) {
      group = {
        isPosSummaryGroup: true,
        groupKey: key,
        id_cashflow: `pos-group-${key}`,
        tanggal: dateKey,
        pos: item.pos || 'SALDO CASH',
        pocket_id: item.pocket_id || null,
        jenis: 'Pemasukan POS',
        kategori: 'Ringkas Penjualan POS',
        pemasukan: 0,
        pengeluaran: 0,
        txCount: 0,
        items: [],
      }
      groupByKey.set(key, group)
      output.push(group)
    }
    group.pemasukan += parseFloat(item.pemasukan || 0)
    group.txCount += 1
    group.items.push(item)
  })

  return output
}

export const getLockedCategoriesForJenis = (jenis, masterCategories = [], customKategoriList = [], isIncome = false) => {
  const normJenis = normalizeJenis(jenis || '')
  const map = new Map()

  // 1. Filter dari Master Categories Database yang terkunci ke jenis terpilih
  if (masterCategories && Array.isArray(masterCategories)) {
    masterCategories
      .filter(c => {
        if (c.is_active === false) return false
        if (isIncome && c.tipe_arus !== 'PEMASUKAN') return false
        if (!isIncome && c.tipe_arus === 'PEMASUKAN') return false

        const cJenis = normalizeJenis(c.jenis || '')
        if (!normJenis) return true

        // Cocokkan jenis spesifik
        if (cJenis.toLowerCase() === normJenis.toLowerCase()) return true

        // Relasi saling dukung untuk Bersama & Operasional
        if (
          (normJenis.toLowerCase().includes('bersama') || normJenis.toLowerCase() === 'operasional') &&
          (cJenis.toLowerCase().includes('bersama') || cJenis.toLowerCase() === 'operasional')
        ) {
          return true
        }

        return false
      })
      .forEach(c => {
        const norm = normalizeCategory(c.nama_kategori)
        if (norm) map.set(norm.toLowerCase(), norm)
      })
  }

  // 2. Default standard categories jika di DB belum ada mapping untuk jenis ini
  if (map.size === 0) {
    if (isIncome) {
      if (normJenis.toLowerCase().includes('cafe')) {
        ['Omzet Penjualan F&B', 'Penjualan Cafe', 'Pemasukan Lain-lain'].forEach(k => map.set(k.toLowerCase(), k))
      } else if (normJenis.toLowerCase().includes('carwash')) {
        ['Omzet Penjualan Cuci', 'Penjualan Carwash', 'Pemasukan Lain-lain'].forEach(k => map.set(k.toLowerCase(), k))
      } else {
        ['Omzet Penjualan', 'Pendapatan Sewa Tenant', 'Suntikan Modal Pemilik', 'Pelunasan Casbon', 'Pemasukan Lain-lain'].forEach(k => map.set(k.toLowerCase(), k))
      }
    } else {
      if (normJenis === 'Pengeluaran Cafe') {
        ['Bahan Baku F&B', 'Listrik Cafe', 'Operasional Cafe', 'Servis Mesin Cafe', 'Bahan Baku', 'Operasional'].forEach(k => map.set(k.toLowerCase(), k))
      } else if (normJenis === 'Pengeluaran Carwash') {
        ['Bahan Cuci & Chemical', 'Listrik Carwash', 'Air PAM & Perawatan Mesin Air', 'Servis Hidrolik & Kompresor', 'Perlengkapan Cuci Mobil', 'Operasional'].forEach(k => map.set(k.toLowerCase(), k))
      } else if (normJenis === 'Pengeluaran Bersama') {
        ['Sewa Tempat Usaha', 'Gaji Karyawan Tetap & Leader', 'Listrik, Air & Utilitas', 'Biaya Admin Bank / QRIS', 'Casbon Karyawan'].forEach(k => map.set(k.toLowerCase(), k))
      } else if (normJenis === 'Casbon') {
        ['Casbon Karyawan', 'Casbon'].forEach(k => map.set(k.toLowerCase(), k))
      } else if (normJenis === 'Operasional') {
        ['Operasional Cafe', 'Operasional Carwash', 'Operasional Bersama', 'Listrik, Air & Utilitas', 'Sewa', 'Lain-lain'].forEach(k => map.set(k.toLowerCase(), k))
      } else {
        ['Operasional', 'Bahan Baku', 'Sewa', 'Casbon', 'Lain-lain'].forEach(k => map.set(k.toLowerCase(), k))
      }
    }
  }

  // 3. Tambahkan custom kategori jika ada
  if (customKategoriList && Array.isArray(customKategoriList)) {
    customKategoriList.forEach(k => {
      const norm = normalizeCategory(k)
      if (norm && !map.has(norm.toLowerCase())) map.set(norm.toLowerCase(), norm)
    })
  }

  return Array.from(map.values())
}

