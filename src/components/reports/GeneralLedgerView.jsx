import { LedgerTable, OperationalTable } from '../ui/tables'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import React, { useState, useEffect, useMemo } from 'react'
import { supabase } from '../../supabaseClient'
import { GeneralLedgerService } from '../../services/generalLedgerService'
import {
  Scale,
  BookOpen,
  PieChart,
  DollarSign,
  CheckCircle2,
  AlertTriangle,
  ChevronRight,
  Search,
  ArrowUpRight,
  ArrowDownRight,
  Building2,
  ShieldCheck,
  Plus,
  Edit3,
  Trash2,
  X,
  RefreshCw
} from 'lucide-react'
import { formatRupiah } from '../../utils/helpers'

export default function GeneralLedgerView({ tenantId }) {
  const [activeGlTab, setActiveGlTab] = useState('trial_balance') // 'trial_balance' | 'balance_sheet' | 'income_statement' | 'ledger_drilldown'
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [selectedAccountId, setSelectedAccountId] = useState('')
  const [searchTerm, setSearchTerm] = useState('')

  // Report Data States
  const [trialBalance, setTrialBalance] = useState(null)
  const [balanceSheet, setBalanceSheet] = useState(null)
  const [incomeStatement, setIncomeStatement] = useState(null)
  const [accountLedger, setAccountLedger] = useState(null)

  // Drilldown & Two-Way Sync Modal States
  const [showDrilldownModal, setShowDrilldownModal] = useState(false)
  const [drilldownAccount, setDrilldownAccount] = useState(null)
  const [drilldownLedger, setDrilldownLedger] = useState(null)
  const [showTransModal, setShowTransModal] = useState(false)
  const [editingRow, setEditingRow] = useState(null)
  const [pendingDeleteRow, setPendingDeleteRow] = useState(null)
  const [categoriesList, setCategoriesList] = useState([])
  const [transForm, setTransForm] = useState({
    tipe: 'Pengeluaran',
    tanggal: new Date().toLocaleDateString('en-CA'),
    pos: 'SALDO CASH',
    kategori: '',
    nominal: '',
    keterangan: '',
    nama_karyawan: '',
    plat_nomor: '',
  })

  const [glService, setGlService] = useState(null)

  const isValidUUID = (id) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)

  const loadGlData = async () => {
    const localGl = supabase.localDb?.gl || supabase.erp?.gl
    if (!tenantId || (!localGl && !isValidUUID(tenantId))) {
      setLoading(false)
      setError('Identifier tenant aktif tidak valid (bukan UUID). Pastikan Anda telah memilih atau mendaftarkan tenant yang valid.')
      return
    }

    setError(null)
    setLoading(true)
    try {
      let gl = localGl

      if (!gl && tenantId) {
        const fetchAllGlRows = async (table, tid) => {
          const all = []
          let from = 0
          const step = 1000
          while (true) {
            let q = supabase.from(table).select('*')
            if (tid && typeof q.eq === 'function') q = q.eq('tenant_id', tid)
            if (typeof q.order === 'function') q = q.order('id', { ascending: true })
            const res = typeof q.range === 'function' ? await q.range(from, from + step - 1) : await q
            if (res?.error) throw res.error
            const rows = Array.isArray(res?.data) ? res.data : []
            if (rows.length === 0) break
            all.push(...rows)
            if (rows.length < step || typeof q.range !== 'function') break
            from += step
          }
          return all
        }

        // Ambil data COA, jurnal, dan saldo dari PostgreSQL Supabase Cloud dengan pagination penuh
        const [coaData, entriesData, linesData, stockData, strukData, cashflowData] = await Promise.all([
          fetchAllGlRows('chart_of_accounts', tenantId),
          fetchAllGlRows('journal_entries', tenantId),
          fetchAllGlRows('journal_entry_lines', tenantId),
          fetchAllGlRows('stok_barang', tenantId),
          fetchAllGlRows('struk', tenantId),
          fetchAllGlRows('cashflow', tenantId)
        ])

        const mapCategory = (tipe, code) => {
          if (tipe) {
            const upper = String(tipe).toUpperCase()
            if (upper.includes('PENDAPATAN') || upper.includes('REVENUE')) return 'REVENUE'
            if (upper.includes('BEBAN') || upper.includes('BIAYA') || upper.includes('EXPENSE')) return 'EXPENSE'
            if (upper.includes('ASET') || upper.includes('AKTIVA') || upper.includes('ASSET')) return 'ASSET'
            if (upper.includes('KEWAJIBAN') || upper.includes('LIABILITAS') || upper.includes('LIABILITY') || upper.includes('HUTANG')) return 'LIABILITY'
            if (upper.includes('EKUITAS') || upper.includes('MODAL') || upper.includes('EQUITY')) return 'EQUITY'
          }
          if (code) {
            const firstDigit = String(code).trim()[0]
            if (firstDigit === '1') return 'ASSET'
            if (firstDigit === '2') return 'LIABILITY'
            if (firstDigit === '3') return 'EQUITY'
            if (firstDigit === '4') return 'REVENUE'
            if (firstDigit === '5' || firstDigit === '6') return 'EXPENSE'
          }
          return 'ASSET'
        }

        const normalizedCoa = (coaData || []).map((a) => {
          const rawCode = a.kode_akun || a.account_code || a.code || ''
          const cat = mapCategory(a.tipe || a.tipe_akun || a.account_type || a.category || a.kategori, rawCode)
          const normBal = (a.saldo_normal || a.normal_balance || (cat === 'REVENUE' || cat === 'LIABILITY' || cat === 'EQUITY' ? 'CREDIT' : 'DEBIT')).toUpperCase()
          return {
            id: a.id,
            tenant_id: a.tenant_id,
            code: rawCode,
            name: a.nama_akun || a.account_name || a.name || '',
            category: cat,
            normal_balance: normBal,
            is_active: a.is_active !== undefined ? a.is_active : true
          }
        })

        const memoryStore = {
          data: {
            chart_of_accounts: normalizedCoa,
            journal_entries: entriesData || [],
            journal_entry_lines: linesData || [],
            stok_barang: stockData || [],
            struk: strukData || [],
            cashflow: cashflowData || []
          },
          getTable(name) {
            return this.data[name] || []
          }
        }

        gl = new GeneralLedgerService(memoryStore)
        setGlService(gl)
      } else if (gl) {
        setGlService(gl)
      }

      if (gl) {
        const tb = gl.getTrialBalance(tenantId)
        const bs = gl.getBalanceSheet(tenantId)
        const is = gl.getIncomeStatement(tenantId)
        const targetAccountId = selectedAccountId || (tb?.accounts?.[0]?.id)
        const ledger = targetAccountId ? gl.getAccountLedger(tenantId, targetAccountId) : null

        setTrialBalance(tb)
        setBalanceSheet(bs)
        setIncomeStatement(is)
        setAccountLedger(ledger)

        if (drilldownAccount) {
          const dl = gl.getAccountLedger(tenantId, drilldownAccount.id)
          setDrilldownLedger(dl)
        }
      }

      // Ambil master categories untuk dropdown
      supabase.from('master_categories').select('*').then(({ data }) => {
        if (data) setCategoriesList(data)
      })
    } catch (err) {
      console.error('Error generating GL reports:', err)
      setError(err?.message || 'Gagal memuat data buku besar')
    } finally {
      setLoading(false)
    }
  }

  const handleOpenDrilldown = (account) => {
    const gl = glService || supabase.localDb?.gl || supabase.erp?.gl
    if (!gl) return
    const accObj = trialBalance?.accounts.find(a => a.id === account.id || a.code === account.code) || account
    setDrilldownAccount(accObj)
    const dl = gl.getAccountLedger(tenantId, accObj.id)
    setDrilldownLedger(dl)
    setShowDrilldownModal(true)
  }

  const handleSaveTransaction = (e) => {
    e.preventDefault()
    const gl = supabase.localDb?.gl || supabase.erp?.gl
    if (!gl) return

    try {
      if (editingRow) {
        gl.updateTransaction({
          source_type: editingRow.source_type,
          source_id: editingRow.source_id,
          tanggal: transForm.tanggal,
          nominal: parseFloat(transForm.nominal) || 0,
          keterangan: transForm.keterangan,
          pos: transForm.pos,
          kategori: transForm.kategori,
          tenant_id: tenantId,
        })
      } else {
        gl.createManualTransaction({
          tenant_id: tenantId,
          date: transForm.tanggal,
          amount: parseFloat(transForm.nominal) || 0,
          categoryName: transForm.kategori || 'Operasional',
          keterangan: transForm.keterangan,
          tipe: transForm.tipe,
          pos: transForm.pos,
        })
      }
      setShowTransModal(false)
      setEditingRow(null)
      loadGlData()
    } catch (err) {
      setError('Gagal menyimpan transaksi: ' + err.message)
    }
  }

  const handleDeleteTransaction = (row) => {
    setPendingDeleteRow(row)
  }

  const executeDeleteTransaction = () => {
    const row = pendingDeleteRow
    if (!row) return
    const gl = supabase.localDb?.gl || supabase.erp?.gl
    if (!gl) {
      setPendingDeleteRow(null)
      return
    }

    try {
      gl.deleteTransaction({
        journalId: row.journal_id || row.journal_entry_id || row.id,
        tenant_id: tenantId,
      })
      setPendingDeleteRow(null)
      loadGlData()
    } catch (err) {
      setPendingDeleteRow(null)
      setError('Gagal menghapus transaksi: ' + err.message)
    }
  }

  useEffect(() => {
    loadGlData()
  }, [tenantId, selectedAccountId])

  // Filtered accounts for Trial Balance
  const filteredAccounts = useMemo(() => {
    if (!trialBalance?.accounts) return []
    if (!searchTerm) return trialBalance.accounts
    const term = searchTerm.toLowerCase()
    return trialBalance.accounts.filter(
      (a) => a.code.toLowerCase().includes(term) || a.name.toLowerCase().includes(term) || a.category.toLowerCase().includes(term)
    )
  }, [trialBalance, searchTerm])

  if (!tenantId || !isValidUUID(tenantId)) {
    return (
      <div className="p-8 text-center bg-subsurface border border-border rounded-2xl space-y-3">
        <AlertTriangle className="w-10 h-10 text-warning mx-auto" />
        <h3 className="text-base font-bold text-foreground uppercase tracking-wider">Tenant Aktif Belum Dipilih / Tidak Valid</h3>
        <p className="text-xs text-muted max-w-md mx-auto">
          Buku besar ERP membutuhkan identifier tenant aktif (UUID) yang valid untuk memuat bagan akun dan jurnal akuntansi. Silakan pilih tenant atau muat ulang sesi Anda.
        </p>
      </div>
    )
  }

  if (error && !trialBalance) {
    return (
      <div className="p-8 text-center bg-destructive-bg border border-destructive/30 rounded-2xl space-y-4">
        <AlertTriangle className="w-10 h-10 text-destructive mx-auto" />
        <h3 className="text-base font-bold text-foreground uppercase tracking-wider">Gagal Menghitung Buku Besar</h3>
        <p className="text-xs text-destructive font-mono max-w-lg mx-auto bg-destructive-bg p-3 rounded-lg border border-destructive/30">
          {error}
        </p>
        <button
          onClick={loadGlData}
          className="inline-flex items-center gap-2 px-4 py-2 bg-destructive-solid hover:opacity-90 text-white rounded-xl text-xs font-bold transition-all shadow-md shadow-sm cursor-pointer"
        >
          <RefreshCw size={14} />
          Coba Muat Ulang
        </button>
      </div>
    )
  }

  if (loading && !trialBalance) {
    return (
      <div className="p-8 text-center text-muted">
        <div className="w-8 h-8 border-2 border-primary/30 border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
        <p className="text-xs uppercase tracking-wider font-semibold">Menghitung Buku Besar & Neraca Saldo...</p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Sub-Navigation Tabs */}
      <div className="flex items-center justify-between flex-wrap gap-3 border-b border-border pb-3">
        <div className="flex items-center gap-2 bg-subsurface p-1 rounded-xl border border-border text-xs">
          <button
            onClick={() => setActiveGlTab('trial_balance')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-all ${
              activeGlTab === 'trial_balance' ? 'bg-primary text-primary-foreground font-bold shadow-sm' : 'text-muted hover:text-foreground'
            }`}
          >
            <Scale size={14} />
            Neraca Saldo (Trial Balance)
          </button>
          <button
            onClick={() => setActiveGlTab('balance_sheet')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-all ${
              activeGlTab === 'balance_sheet' ? 'bg-primary text-primary-foreground font-bold shadow-sm' : 'text-muted hover:text-foreground'
            }`}
          >
            <PieChart size={14} />
            Neraca Keuangan (Balance Sheet)
          </button>
          <button
            onClick={() => setActiveGlTab('income_statement')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-all ${
              activeGlTab === 'income_statement' ? 'bg-primary text-primary-foreground font-bold shadow-sm' : 'text-muted hover:text-foreground'
            }`}
          >
            <DollarSign size={14} />
            Laba Rugi Akuntansi (P&L)
          </button>
          <button
            onClick={() => setActiveGlTab('ledger_drilldown')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-all ${
              activeGlTab === 'ledger_drilldown' ? 'bg-primary text-primary-foreground font-bold shadow-sm' : 'text-muted hover:text-foreground'
            }`}
          >
            <BookOpen size={14} />
            Drilldown Buku Besar (GL)
          </button>
        </div>

        {/* Balance Invariant Indicator */}
        <div className="flex items-center gap-2 px-3 py-1 rounded-xl bg-subsurface border border-border text-xs">
          {trialBalance?.is_balanced ? (
            <div className="flex items-center gap-1.5 text-primary font-semibold">
              <CheckCircle2 size={15} />
              <span>Buku Besar: 100% Seimbang (Debit = Kredit)</span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-destructive font-semibold">
              <AlertTriangle size={15} />
              <span>Selisih: {formatRupiah(trialBalance?.difference || 0)}</span>
            </div>
          )}
        </div>
      </div>

      {/* 1. TAB: NERACA SALDO (TRIAL BALANCE) */}
      {activeGlTab === 'trial_balance' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center gap-3">
            <div className="relative w-64">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-dark" />
              <input
                type="text"
                placeholder="Cari kode / nama akun..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full bg-subsurface border border-border rounded-xl pl-9 pr-3 py-1.5 text-xs text-foreground placeholder:text-muted-dark focus:outline-none focus:border-ring"
              />
            </div>
            <div className="text-xs text-muted">
              Total {filteredAccounts.length} Akun Terdaftar
            </div>
          </div>

          <LedgerTable
            data={filteredAccounts}
            keyExtractor={(acc) => acc.id}
            emptyMessage="Tidak ada akun buku besar yang sesuai filter."
            footerTotals={{
              code: 'Total Mutasi Buku Besar',
              total_debit: formatRupiah(trialBalance?.total_debit || 0),
              total_credit: formatRupiah(trialBalance?.total_credit || 0),
              saldo: trialBalance?.is_balanced ? 'SEIMBANG' : 'SELISIH',
            }}
            columns={[
              {
                key: 'code',
                label: 'Kode Akun',
                className: 'font-mono font-bold text-primary',
                render: (val, acc) => (
                  <div
                    onClick={() => handleOpenDrilldown(acc)}
                    className="cursor-pointer group flex items-center gap-1.5"
                  >
                    <span className="group-hover:underline">{val}</span>
                    <span className="text-[10px] text-muted-dark opacity-0 group-hover:opacity-100 transition-opacity">
                      (Rincian)
                    </span>
                  </div>
                ),
              },
              {
                key: 'name',
                label: 'Nama Akun',
                className: 'text-foreground font-medium',
              },
              {
                key: 'category',
                label: 'Kategori',
                render: (val) => (
                  <span className="px-2 py-0.5 rounded bg-subsurface text-muted font-semibold text-[10px] uppercase border border-border">
                    {val}
                  </span>
                ),
              },
              {
                key: 'total_debit',
                label: 'Debit (Rp)',
                numeric: true,
                render: (val) => formatRupiah(val),
              },
              {
                key: 'total_credit',
                label: 'Kredit (Rp)',
                numeric: true,
                render: (val) => formatRupiah(val),
              },
              {
                key: 'saldo',
                label: 'Saldo Normal (Rp)',
                numeric: true,
                className: 'font-bold text-foreground',
                render: (_, acc) =>
                  formatRupiah(
                    acc.normal_balance === 'DEBIT' ? acc.balance_debit : acc.balance_credit
                  ),
              },
            ]}
          />
        </div>
      )}

      {/* 2. TAB: NERACA KEUANGAN (BALANCE SHEET) */}
      {activeGlTab === 'balance_sheet' && balanceSheet && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* SISI KIRI: TOTAL ASET */}
            <div className="bg-surface border border-border p-5 rounded-2xl bg-subsurface space-y-4">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div className="flex items-center gap-2 text-primary font-bold">
                  <Building2 size={18} />
                  <span className="uppercase tracking-wider text-xs">ASET (HARTA PERUSAHAAN)</span>
                </div>
                <span className="font-mono text-xs font-bold text-muted">Akun 1xxx</span>
              </div>

              <div className="space-y-2">
                {balanceSheet.assets.map((item) => (
                  <div
                    key={item.id}
                    onClick={() => handleOpenDrilldown(item)}
                    className="flex justify-between items-center py-2 px-3 rounded-lg hover:bg-surface-hover cursor-pointer text-xs group transition-colors"
                  >
                    <span className="text-foreground group-hover:text-primary">
                      <strong className="text-primary mr-2 font-mono group-hover:underline">{item.code}</strong>
                      {item.name}
                    </span>
                    <span className="font-mono font-semibold text-foreground">{formatRupiah(item.amount)}</span>
                  </div>
                ))}
              </div>

              <div className="pt-3 border-t-2 border-border flex justify-between items-center">
                <span className="font-extrabold text-sm uppercase text-foreground">TOTAL ASET</span>
                <span className="font-mono text-base font-black text-primary">
                  {formatRupiah(balanceSheet.total_assets)}
                </span>
              </div>
            </div>

            {/* SISI KANAN: LIABILITAS & EKUITAS */}
            <div className="bg-surface border border-border p-5 rounded-2xl bg-subsurface space-y-5">
              {/* LIABILITAS */}
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <div className="flex items-center gap-2 text-warning font-bold">
                    <ShieldCheck size={18} />
                    <span className="uppercase tracking-wider text-xs">LIABILITAS (KEWAJIBAN & HUTANG)</span>
                  </div>
                  <span className="font-mono text-xs font-bold text-muted">Akun 2xxx</span>
                </div>

                <div className="space-y-1.5">
                  {balanceSheet.liabilities.map((item) => (
                    <div
                      key={item.id}
                      onClick={() => handleOpenDrilldown(item)}
                      className="flex justify-between items-center py-1.5 px-3 rounded-lg hover:bg-surface-hover cursor-pointer text-xs group transition-colors"
                    >
                      <span className="text-foreground group-hover:text-primary">
                        <strong className="text-warning mr-2 font-mono group-hover:underline">{item.code}</strong>
                        {item.name}
                      </span>
                      <span className="font-mono font-semibold text-foreground">{formatRupiah(item.amount)}</span>
                    </div>
                  ))}
                </div>

                <div className="flex justify-between items-center pt-2 text-xs font-bold text-muted">
                  <span>Subtotal Liabilitas</span>
                  <span className="font-mono text-foreground">{formatRupiah(balanceSheet.total_liabilities)}</span>
                </div>
              </div>

              {/* EKUITAS */}
              <div className="space-y-3 pt-3 border-t border-border">
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <div className="flex items-center gap-2 text-primary font-bold">
                    <PieChart size={18} />
                    <span className="uppercase tracking-wider text-xs">EKUITAS (MODAL & LABA)</span>
                  </div>
                  <span className="font-mono text-xs font-bold text-muted">Akun 3xxx</span>
                </div>

                <div className="space-y-1.5">
                  {balanceSheet.equity.map((item) => (
                    <div
                      key={item.id}
                      onClick={() => handleOpenDrilldown(item)}
                      className="flex justify-between items-center py-1.5 px-3 rounded-lg hover:bg-surface-hover cursor-pointer text-xs group transition-colors"
                    >
                      <span className="text-foreground group-hover:text-primary">
                        <strong className="text-primary mr-2 font-mono group-hover:underline">{item.code}</strong>
                        {item.name}
                      </span>
                      <span className="font-mono font-semibold text-foreground">{formatRupiah(item.amount)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between items-center py-1.5 px-3 rounded-lg text-xs bg-success-bg border border-primary/30 text-foreground">
                    <span className="font-semibold">Laba Bersih Periode Berjalan</span>
                    <span className="font-mono font-bold text-primary">
                      {formatRupiah(balanceSheet.current_net_profit)}
                    </span>
                  </div>
                </div>

                <div className="flex justify-between items-center pt-2 text-xs font-bold text-muted">
                  <span>Subtotal Ekuitas</span>
                  <span className="font-mono text-foreground">{formatRupiah(balanceSheet.total_equity)}</span>
                </div>
              </div>

              <div className="pt-3 border-t-2 border-border flex justify-between items-center">
                <span className="font-extrabold text-sm uppercase text-foreground">TOTAL LIABILITAS & EKUITAS</span>
                <span className="font-mono text-base font-black text-primary">
                  {formatRupiah(balanceSheet.total_liabilities_and_equity)}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. TAB: LABA RUGI AKUNTANSI (INCOME STATEMENT) */}
      {activeGlTab === 'income_statement' && incomeStatement && (
        <div className="bg-surface border border-border p-6 rounded-2xl bg-subsurface space-y-6 max-w-4xl mx-auto">
          <div className="border-b border-border pb-4">
            <h4 className="text-lg font-black text-foreground uppercase tracking-wider">Laporan Laba Rugi Akuntansi (General Ledger P&L)</h4>
            <p className="text-xs text-muted mt-0.5">Dihitung otomatis berdasarkan jurnal mutasi pendapatan, HPP Moving Average, dan beban terverifikasi.</p>
          </div>

          {/* REVENUE */}
          <div className="space-y-3">
            <h5 className="text-xs font-bold uppercase tracking-wider text-primary flex items-center gap-2">
              <ArrowUpRight size={16} />
              1. Pendapatan Usaha
            </h5>
            <div className="space-y-2 pl-4">
              {incomeStatement.revenues.map((r) => (
                <div
                  key={r.id}
                  onClick={() => handleOpenDrilldown(r)}
                  className="flex justify-between items-center py-1.5 border-b border-border text-xs font-mono hover:bg-surface-hover px-2 rounded cursor-pointer group transition-colors"
                >
                  <span className="font-sans text-foreground group-hover:text-primary group-hover:underline">
                    {r.name}
                  </span>
                  <span className="text-primary font-semibold">{formatRupiah(r.amount)}</span>
                </div>
              ))}
              <div className="flex justify-between items-center pt-2 text-xs font-bold font-mono">
                <span className="font-sans uppercase text-foreground">Total Pendapatan</span>
                <span className="text-primary text-sm">{formatRupiah(incomeStatement.total_revenue)}</span>
              </div>
            </div>
          </div>

          {/* COGS */}
          <div className="space-y-3">
            <h5 className="text-xs font-bold uppercase tracking-wider text-warning flex items-center gap-2">
              <ArrowDownRight size={16} />
              2. Harga Pokok Penjualan (HPP Bahan Terpakai)
            </h5>
            <div className="space-y-2 pl-4">
              {incomeStatement.cogs.map((c) => (
                <div
                  key={c.id}
                  onClick={() => handleOpenDrilldown(c)}
                  className="flex justify-between items-center py-1.5 border-b border-border text-xs font-mono hover:bg-surface-hover px-2 rounded cursor-pointer group transition-colors"
                >
                  <span className="font-sans text-foreground group-hover:text-primary group-hover:underline">
                    {c.name}
                  </span>
                  <span className="text-warning font-semibold">{formatRupiah(c.amount)}</span>
                </div>
              ))}
              <div className="flex justify-between items-center pt-2 text-xs font-bold font-mono">
                <span className="font-sans uppercase text-foreground">Total HPP</span>
                <span className="text-warning text-sm">({formatRupiah(incomeStatement.total_cogs)})</span>
              </div>
            </div>
          </div>

          {/* GROSS PROFIT */}
          <div className="p-3.5 rounded-xl bg-subsurface border border-border flex justify-between items-center font-mono">
            <span className="font-sans font-bold uppercase text-xs text-foreground">LABA KOTOR (GROSS PROFIT)</span>
            <span className="text-base font-black text-foreground">{formatRupiah(incomeStatement.gross_profit)}</span>
          </div>

          {/* OPERATING EXPENSES */}
          <div className="space-y-3">
            <h5 className="text-xs font-bold uppercase tracking-wider text-destructive flex items-center gap-2">
              <ArrowDownRight size={16} />
              3. Beban Operasional Usaha
            </h5>
            <div className="space-y-2 pl-4">
              {incomeStatement.expenses.map((e) => (
                <div
                  key={e.id}
                  onClick={() => handleOpenDrilldown(e)}
                  className="flex justify-between items-center py-1.5 border-b border-border text-xs font-mono hover:bg-surface-hover px-2 rounded cursor-pointer group transition-colors"
                >
                  <span className="font-sans text-foreground group-hover:text-primary group-hover:underline">
                    {e.name}
                  </span>
                  <span className="text-destructive font-semibold">{formatRupiah(e.amount)}</span>
                </div>
              ))}
              <div className="flex justify-between items-center pt-2 text-xs font-bold font-mono">
                <span className="font-sans uppercase text-foreground">Total Beban Operasional</span>
                <span className="text-destructive text-sm">({formatRupiah(incomeStatement.total_expenses)})</span>
              </div>
            </div>
          </div>

          {/* NET PROFIT */}
          <div className="p-4 rounded-xl bg-success-bg border border-primary/30 flex justify-between items-center font-mono">
            <div>
              <span className="font-sans font-black uppercase text-sm text-foreground block">
                LABA BERSIH BERJALAN (NET INCOME)
              </span>
              <span className="text-[10px] text-primary font-sans">
                Laba Kotor dikurangi Total Beban Operasional
              </span>
            </div>
            <span className="text-xl font-black text-primary">
              {formatRupiah(incomeStatement.net_profit)}
            </span>
          </div>
        </div>
      )}

      {/* 4. TAB: DRILLDOWN BUKU BESAR (GL EXPLORER) */}
      {activeGlTab === 'ledger_drilldown' && (
        <div className="space-y-4">
          <div className="flex items-center gap-4 flex-wrap">
            <label className="text-xs text-muted font-bold uppercase tracking-wider">Pilih Akun Buku Besar:</label>
            <select
              value={selectedAccountId}
              onChange={(e) => setSelectedAccountId(e.target.value)}
              className="bg-subsurface border border-border rounded-xl px-4 py-2 text-xs text-foreground focus:outline-none focus:border-ring"
            >
              {trialBalance?.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  [{a.code}] {a.name} ({a.category})
                </option>
              ))}
            </select>
          </div>

          {accountLedger && (
            <div className="space-y-3">
              <div className="flex justify-between items-center bg-subsurface p-3 rounded-xl border border-border">
                <div className="text-xs text-foreground">
                  Total Transaksi: <strong className="text-foreground font-mono">{accountLedger.rows.length} baris</strong>
                </div>
                <button
                  onClick={() => {
                    setEditingRow(null)
                    setTransForm({
                      tipe: accountLedger.account.category === 'REVENUE' ? 'Pemasukan' : 'Pengeluaran',
                      tanggal: new Date().toLocaleDateString('en-CA'),
                      pos: 'SALDO CASH',
                      kategori: categoriesList.length > 0 ? categoriesList[0].nama_kategori : 'Operasional',
                      nominal: '',
                      keterangan: '',
                      nama_karyawan: '',
                      plat_nomor: '',
                    })
                    setDrilldownAccount(accountLedger.account)
                    setShowTransModal(true)
                  }}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:bg-primary-hover shadow-md shadow-sm transition-all"
                >
                  <Plus size={13} />
                  + Catat Transaksi untuk Akun Ini
                </button>
              </div>

              <LedgerTable
                data={accountLedger.rows || []}
                keyExtractor={(row) => row.id}
                emptyMessage="Belum ada riwayat mutasi untuk akun ini."
                footerTotals={{
                  date: 'Saldo Akhir Akun',
                  running_balance: formatRupiah(accountLedger.closing_balance || 0),
                }}
                columns={[
                  {
                    key: 'date',
                    label: 'Tanggal',
                    className: 'font-mono text-muted text-xs',
                  },
                  {
                    key: 'entry_no',
                    label: 'No. Bukti / Ref',
                    className: 'font-mono font-bold text-primary',
                  },
                  {
                    key: 'memo',
                    label: 'Keterangan / Memo',
                    className: 'text-foreground font-medium',
                  },
                  {
                    key: 'debit',
                    label: 'Debit (Rp)',
                    numeric: true,
                    render: (val) => (val > 0 ? formatRupiah(val) : '-'),
                  },
                  {
                    key: 'credit',
                    label: 'Kredit (Rp)',
                    numeric: true,
                    render: (val) => (val > 0 ? formatRupiah(val) : '-'),
                  },
                  {
                    key: 'running_balance',
                    label: 'Saldo Berjalan (Rp)',
                    numeric: true,
                    className: 'font-bold text-foreground',
                    render: (val) => formatRupiah(val),
                  },
                  {
                    key: 'actions',
                    label: 'Aksi',
                    align: 'right',
                    render: (_, row) => (
                      <div className="flex justify-end gap-1.5 font-sans">
                        <button
                          onClick={() => {
                            setEditingRow(row)
                            setTransForm({
                              tipe: row.debit > 0 ? 'Pengeluaran' : 'Pemasukan',
                              tanggal: row.date,
                              pos: 'SALDO CASH',
                              kategori: categoriesList.length > 0 ? categoriesList[0].nama_kategori : 'Operasional',
                              nominal: (row.debit || row.credit || 0).toString(),
                              keterangan: row.memo,
                              nama_karyawan: '',
                              plat_nomor: '',
                            })
                            setDrilldownAccount(accountLedger.account)
                            setShowTransModal(true)
                          }}
                          className="p-1 rounded bg-subsurface text-muted hover:text-foreground hover:bg-border transition-colors"
                          title="Edit Transaksi Sumber"
                        >
                          <Edit3 size={12} />
                        </button>
                        <button
                          onClick={() => handleDeleteTransaction(row)}
                          className="p-1 rounded bg-destructive/10 text-destructive hover:bg-destructive/20 transition-colors"
                          title="Hapus Transaksi Sumber"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    ),
                  },
                ]}
              />
            </div>
          )}
        </div>
      )}
      {/* MODAL 1: DRILLDOWN RINCIAN TRANSAKSI (CLICKABLE ROW) */}
      {showDrilldownModal && drilldownAccount && (
        <div className="fixed inset-0 bg-subsurface flex items-center justify-center p-4 z-50 overflow-y-auto">
          <div className="bg-surface border border-border w-full max-w-4xl p-6 rounded-2xl shadow-2xl bg-subsurface text-foreground max-h-[90vh] flex flex-col justify-between">
            <div>
              <div className="flex justify-between items-start border-b border-border pb-4 mb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono px-2.5 py-0.5 rounded bg-success-bg text-primary font-black text-sm">
                      {drilldownAccount.code}
                    </span>
                    <h3 className="text-base font-bold text-foreground">
                      {drilldownAccount.name}
                    </h3>
                  </div>
                  <p className="text-xs text-muted mt-1">
                    Kategori: <strong className="text-foreground">{drilldownAccount.category}</strong> • Saldo Normal: <strong className="text-foreground">{drilldownAccount.normal_balance}</strong>
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      setEditingRow(null)
                      setTransForm({
                        tipe: drilldownAccount.category === 'REVENUE' ? 'Pemasukan' : 'Pengeluaran',
                        tanggal: new Date().toLocaleDateString('en-CA'),
                        pos: 'SALDO CASH',
                        kategori: categoriesList.length > 0 ? categoriesList[0].nama_kategori : 'Operasional',
                        nominal: '',
                        keterangan: '',
                        nama_karyawan: '',
                        plat_nomor: '',
                      })
                      setShowTransModal(true)
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary hover:bg-primary-hover text-primary-foreground text-xs font-bold shadow-md shadow-sm transition-all"
                  >
                    <Plus size={14} />
                    + Catat Transaksi Baru
                  </button>
                  <button
                    onClick={() => setShowDrilldownModal(false)}
                    className="p-1.5 rounded-lg bg-subsurface text-muted hover:text-foreground"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              {/* Tabel Transaksi Pembentuk */}
              <LedgerTable
                data={drilldownLedger?.rows || []}
                keyExtractor={(row) => row.id}
                emptyMessage="Belum ada transaksi pembentuk untuk akun ini."
                columns={[
                  {
                    key: 'date',
                    label: 'Tanggal',
                    className: 'font-mono text-muted text-xs',
                  },
                  {
                    key: 'entry_no',
                    label: 'No. Bukti / Ref',
                    className: 'font-mono font-bold text-primary',
                  },
                  {
                    key: 'memo',
                    label: 'Keterangan Sumber',
                    className: 'text-foreground font-medium',
                  },
                  {
                    key: 'debit',
                    label: 'Debit (Rp)',
                    numeric: true,
                    render: (val) => (val > 0 ? formatRupiah(val) : '-'),
                  },
                  {
                    key: 'credit',
                    label: 'Kredit (Rp)',
                    numeric: true,
                    render: (val) => (val > 0 ? formatRupiah(val) : '-'),
                  },
                  {
                    key: 'running_balance',
                    label: 'Saldo Berjalan',
                    numeric: true,
                    className: 'font-bold text-foreground',
                    render: (val) => formatRupiah(val),
                  },
                  {
                    key: 'actions',
                    label: 'Aksi',
                    align: 'right',
                    render: (_, row) => (
                      <div className="flex justify-end gap-1.5 font-sans">
                        <button
                          onClick={() => {
                            setEditingRow(row)
                            setTransForm({
                              tipe: row.debit > 0 ? 'Pengeluaran' : 'Pemasukan',
                              tanggal: row.date,
                              pos: 'SALDO CASH',
                              kategori: categoriesList.length > 0 ? categoriesList[0].nama_kategori : 'Operasional',
                              nominal: (row.debit || row.credit || 0).toString(),
                              keterangan: row.memo,
                              nama_karyawan: '',
                              plat_nomor: '',
                            })
                            setShowTransModal(true)
                          }}
                          className="p-1 rounded bg-subsurface text-muted hover:text-foreground hover:bg-border transition-colors"
                          title="Edit Transaksi Sumber"
                        >
                          <Edit3 size={12} />
                        </button>
                        <button
                          onClick={() => handleDeleteTransaction(row)}
                          className="p-1 rounded bg-destructive/10 text-destructive hover:bg-destructive/20 transition-colors"
                          title="Hapus Transaksi Sumber"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    ),
                  },
                ]}
              />
            </div>

            <div className="flex justify-between items-center pt-3 border-t border-border">
              <div className="text-xs text-muted">
                Saldo Terhitung: <strong className="font-mono text-foreground text-sm">{formatRupiah(drilldownLedger?.closing_balance || 0)}</strong>
              </div>
              <button
                onClick={() => setShowDrilldownModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-subsurface hover:bg-surface-hover text-foreground transition-colors"
              >
                Tutup Rincian
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: FORM CREATE / EDIT TRANSAKSI (TWO-WAY SYNC) */}
      {showTransModal && (
        <div className="fixed inset-0 bg-subsurface flex items-center justify-center p-4 z-60 overflow-y-auto">
          <div className="bg-surface border border-border w-full max-w-lg p-6 rounded-2xl shadow-2xl bg-subsurface text-foreground">
            <div className="flex justify-between items-center border-b border-border pb-3 mb-4">
              <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                <DollarSign className="text-primary" size={18} />
                <span>{editingRow ? 'Koreksi / Edit Transaksi Sumber' : 'Catat Transaksi Baru (Two-Way Sync)'}</span>
              </h3>
              <button
                onClick={() => setShowTransModal(false)}
                className="text-muted hover:text-foreground"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveTransaction} className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Jenis Arus
                  </label>
                  <select
                    value={transForm.tipe}
                    onChange={(e) => setTransForm(prev => ({ ...prev, tipe: e.target.value }))}
                    disabled={!!editingRow}
                    className="w-full bg-subsurface border border-border rounded-xl px-3 py-2 text-sm text-foreground focus:outline-none focus:border-ring disabled:opacity-50"
                  >
                    <option value="Pengeluaran">Pengeluaran (Beban)</option>
                    <option value="Pemasukan">Pemasukan (Pendapatan)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Tanggal
                  </label>
                  <input
                    type="date"
                    value={transForm.tanggal}
                    onChange={(e) => setTransForm(prev => ({ ...prev, tanggal: e.target.value }))}
                    className="w-full bg-subsurface border border-border rounded-xl px-3 py-2 text-sm text-foreground focus:outline-none focus:border-ring"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  Pos Uang / Rekening
                </label>
                <select
                  value={transForm.pos}
                  onChange={(e) => setTransForm(prev => ({ ...prev, pos: e.target.value }))}
                  className="w-full bg-subsurface border border-border rounded-xl px-3 py-2 text-sm text-foreground focus:outline-none focus:border-ring"
                >
                  <option value="SALDO CASH">SALDO CASH (Laci Tunai)</option>
                  <option value="SALDO BANK / QRIS">SALDO BANK / QRIS (Rekening)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  Kategori
                </label>
                <select
                  value={transForm.kategori}
                  onChange={(e) => setTransForm(prev => ({ ...prev, kategori: e.target.value }))}
                  className="w-full bg-subsurface border border-border rounded-xl px-3 py-2 text-sm text-foreground focus:outline-none focus:border-ring"
                >
                  {categoriesList.map(c => (
                    <option key={c.id} value={c.nama_kategori}>{c.nama_kategori} ({c.jenis})</option>
                  ))}
                  {categoriesList.length === 0 && (
                    <>
                      <option value="Operasional">Operasional</option>
                      <option value="Bahan Baku">Bahan Baku</option>
                      <option value="Sewa">Sewa</option>
                      <option value="Lain-lain">Lain-lain</option>
                    </>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  Nominal (Rp)
                </label>
                <input
                  type="number"
                  placeholder="0"
                  value={transForm.nominal}
                  onChange={(e) => setTransForm(prev => ({ ...prev, nominal: e.target.value }))}
                  className="w-full bg-subsurface border border-border rounded-xl px-3 py-2 text-sm text-foreground font-mono focus:outline-none focus:border-ring"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  Keterangan / Memo
                </label>
                <input
                  type="text"
                  placeholder="Contoh: Belanja bahan dapur tambahan, bayar teknisi carwash"
                  value={transForm.keterangan}
                  onChange={(e) => setTransForm(prev => ({ ...prev, keterangan: e.target.value }))}
                  className="w-full bg-subsurface border border-border rounded-xl px-3 py-2 text-sm text-foreground focus:outline-none focus:border-ring"
                  required
                />
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowTransModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-muted hover:text-foreground"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-primary hover:bg-primary-hover text-primary-foreground shadow-lg shadow-sm transition-all"
                >
                  {editingRow ? 'Simpan Pembaruan' : 'Posting Transaksi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(pendingDeleteRow)}
        onOpenChange={(open) => { if (!open) setPendingDeleteRow(null) }}
        title="Hapus Transaksi Jurnal?"
        description={pendingDeleteRow ? `Apakah Anda yakin ingin menghapus transaksi "${pendingDeleteRow.memo}"? Perubahan ini akan menghapus data di jurnal dan tabel operasional sumbernya.` : ''}
        confirmLabel="Hapus Permanen"
        variant="destructive"
        onConfirm={executeDeleteTransaction}
      />
    </div>
  )
}
