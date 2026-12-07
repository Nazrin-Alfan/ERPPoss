import {
  TableContainer,
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
  TableEmpty,
} from '../components/ui/Table'
import React, { useState, useEffect, useMemo } from 'react'
import { supabase } from '../supabaseClient'
import { financeService } from '../services/financeService'
import { useAuth } from '../context/AuthContext'
import { getTenantFeatures } from '../utils/businessCapabilities'
import { ROLES, hasPermission, isOwnerOrSuperAdmin } from '../constants/roles'
import { EXPENSE_CATEGORIES } from '../constants/transactionConstants'
import { MAX_ANALYTICS_PAGES, formatLocalIsoDate } from '../utils/tenantQueryHelpers'
import { 
  DollarSign, 
  ArrowUpRight, 
  ArrowDownRight, 
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  SlidersHorizontal,
  Plus,
  Minus,
  ArrowLeftRight,
  Trash2,
  AlertCircle,
  CheckCircle,
  Check,
  FileText,
  Wallet,
  TrendingDown,
  Car,
  Coffee,
  Download,
  Search,
  Filter,
  Calendar,
  Edit2,
  Eye,
  RefreshCw,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Layers,
  List,
  Receipt,
  RotateCcw,
  Mail
} from 'lucide-react'
import { formatRupiah, parseDateSafe, generateUUID } from '../utils/helpers'
import CustomSelect from '../components/common/CustomSelect'
import {
  validateExpenseForm,
  formatExpensePayload,
  validateIncomeForm,
  formatIncomePayload,
  validateEditCashflowForm,
  generateCSVString,
  downloadCSV,
  isPindahSaldo,
  isNonOperatingCashflow,
  groupDailyPosCashflows,
  normalizeCategory,
  normalizeJenis,
  getLockedCategoriesForJenis,
  formatCurrencyInput,
  parseCurrencyInput
} from '../utils/financeHelpers'
import OwnerWithdrawalModal from '../components/finance/OwnerWithdrawalModal'
import BankMutationInboxTab from '../components/finance/BankMutationInboxTab'
import { hasLicenseFeature } from '../utils/licenseHelpers'
import FeatureUpgradeGate from '../components/common/FeatureUpgradeGate'

const Finance = () => {
  const { activeTenant, profile, tenantLicense } = useAuth()
  const currentRole = profile?.role || ROLES.KASIR
  const roleOverrides = activeTenant?.role_overrides || null
  const features = getTenantFeatures(activeTenant?.business_type)
  const isSuperAdmin = currentRole === ROLES.SUPER_ADMIN || profile?.is_super_admin
  const canWithdrawOwnerPrive = isOwnerOrSuperAdmin(currentRole)
  const canManageBankIntegration = hasPermission(currentRole, 'CAN_MANAGE_BANK_INTEGRATION', roleOverrides)
  const canDeleteFinance = hasPermission(currentRole, 'CAN_DELETE_FINANCE', roleOverrides)
  const canUseBankSync = hasLicenseFeature(tenantLicense, 'bank_email_sync', { isSuperAdmin, activeTenant })
  const canUseAccountingEmkm = hasLicenseFeature(tenantLicense, 'accounting_emkm', { isSuperAdmin, activeTenant })

  // Navigation & Loading States
  const [activeTab, setActiveTab] = useState('cashflow') // 'cashflow' | 'carwash' | 'cafe' | 'expenses' | 'bank_inbox'
  const [showWithdrawalModal, setShowWithdrawalModal] = useState(false)
  const [pendingBankDraftsCount, setPendingBankDraftsCount] = useState(0)

  useEffect(() => {
    if (activeTab === 'carwash' && !features.hasCarwash) {
      setActiveTab('cashflow')
    } else if (activeTab === 'cafe' && !features.hasCafe) {
      setActiveTab('cashflow')
    } else if (activeTab === 'bank_inbox' && !canManageBankIntegration) {
      setActiveTab('cashflow')
    }
  }, [activeTab, features.hasCarwash, features.hasCafe, canManageBankIntegration])

  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  // Universal Filter States
  const [filterPeriodMode, setFilterPeriodMode] = useState('month') // 'month' | 'quick' | 'custom'
  const [selectedMonth, setSelectedMonth] = useState(() => new Date().toLocaleDateString('en-CA').substring(0, 7))
  const [quickPreset, setQuickPreset] = useState('this_month') // 'all' | 'today' | 'yesterday' | '7days' | 'this_month'
  const [customStartDate, setCustomStartDate] = useState(() => {
    const d = new Date()
    return new Date(d.getFullYear(), d.getMonth(), 1).toLocaleDateString('en-CA')
  })
  const [customEndDate, setCustomEndDate] = useState(() => new Date().toLocaleDateString('en-CA'))
  const [searchQuery, setSearchQuery] = useState('')
  
  // Table Sorting States
  const [sortKey, setSortKey] = useState('tanggal') // 'tanggal' | 'nominal'
  const [sortOrder, setSortOrder] = useState('desc') // 'desc' (menurun) | 'asc' (menaik)

  // Specific Column Filters
  const [filterType, setFilterType] = useState('all') // 'all' | 'pemasukan' | 'pengeluaran' | 'pindah'
  const [filterPos, setFilterPos] = useState('all') // 'all' | 'SALDO CASH' | 'SALDO REKENING Y' | 'SALDO REKENING N' | 'SALDO REKENING R'
  const [filterCashflowJenis, setFilterCashflowJenis] = useState('all')
  const [filterCashflowKategori, setFilterCashflowKategori] = useState('all')
  const [filterExpenseJenis, setFilterExpenseJenis] = useState('all')
  const [filterExpenseCategory, setFilterExpenseCategory] = useState('all')
  const [filterCarwashPayment, setFilterCarwashPayment] = useState('all')
  const [filterCarwashStatus, setFilterCarwashStatus] = useState('all')
  const [filterCafeCategory, setFilterCafeCategory] = useState('all')

  // Pagination & View Mode State
  const [pageSize, setPageSize] = useState(25) // 25, 50, 100, 0 (all)
  const [currentPage, setCurrentPage] = useState(1)
  const [posViewMode, setPosViewMode] = useState('grouped') // 'grouped' | 'detail'
  const [expandedPosGroups, setExpandedPosGroups] = useState({})
  const togglePosGroup = (groupKey) => {
    setExpandedPosGroups(prev => ({ ...prev, [groupKey]: !prev[groupKey] }))
  }

  // Master Data Lists from Database
  const [cashflowList, setCashflowList] = useState([])
  const [carwashList, setCarwashList] = useState([])
  const [cafeList, setCafeList] = useState([])
  const [expensesList, setExpensesList] = useState([])
  const [masterCategories, setMasterCategories] = useState([])
  const [stokBahan, setStokBahan] = useState([])
  const [karyawanOptions, setKaryawanOptions] = useState([])
  const [karyawanDirectory, setKaryawanDirectory] = useState([])
  const [summary, setSummary] = useState({ totalIncome: 0, totalExpense: 0, totalBalance: 0 })

  // Modal States
  const [showExpenseModal, setShowExpenseModal] = useState(false)
  const [showIncomeModal, setShowIncomeModal] = useState(false)
  const [showTransferModal, setShowTransferModal] = useState(false)
  const [showEditModal, setShowEditModal] = useState(false)
  const [editingItem, setEditingItem] = useState(null)
  const [customAlert, setCustomAlert] = useState(null)

  // Form States
  const [expenseForm, setExpenseForm] = useState({
    tanggal: new Date().toLocaleDateString('en-CA'),
    jenis: 'Pengeluaran Bersama',
    kategori: 'Listrik, Air & Utilitas',
    pos: 'SALDO CASH',
    keterangan: '',
    total_harga: '',
    karyawan: '',
    karyawan_id: ''
  })
  const [incomeForm, setIncomeForm] = useState({
    tanggal: new Date().toLocaleDateString('en-CA'),
    nominal: '',
    keterangan: '',
    jenis: 'Pemasukan',
    kategori: 'Pemasukan Lain-lain',
    pos: 'SALDO CASH'
  })
  const [transferForm, setTransferForm] = useState({
    tanggal: new Date().toLocaleDateString('en-CA'),
    pos_asal: 'SALDO CASH',
    pos_tujuan: 'SALDO REKENING Y',
    nominal: '',
    keterangan: ''
  })
  const [barangMasukList, setBarangMasukList] = useState([])
  const [posAccountList, setPosAccountList] = useState([])
  const [isRestockDetail, setIsRestockDetail] = useState(false)

  // Edit Form State
  const [editForm, setEditForm] = useState({
    table: 'cashflow',
    id: null,
    tanggal: '',
    jam: '',
    keterangan: '',
    jenis: '',
    kategori: '',
    pos: 'SALDO CASH',
    pemasukan: 0,
    pengeluaran: 0,
    harga: 0,
    diskon: 0,
    metode_bayar: 'CASH',
    status: 'Selesai'
  })

  // Base Default Options (Concise, Clean & Standard Title Case - Filtered by Tenant Model)
  const defaultJenisOptions = useMemo(() => {
    if (features.isCafeOnly) {
      return ['Pengeluaran Cafe', 'Pengeluaran Bersama', 'Operasional', 'Casbon']
    }
    if (features.isCarwashOnly) {
      return ['Pengeluaran Carwash', 'Pengeluaran Bersama', 'Operasional', 'Casbon']
    }
    return ['Pengeluaran Cafe', 'Pengeluaran Carwash', 'Pengeluaran Bersama', 'Operasional', 'Casbon']
  }, [features.isCafeOnly, features.isCarwashOnly])

  const defaultKategoriOptions = ['Operasional', 'Bahan Baku', 'Sewa', 'Casbon', 'Lain-lain']

  const defaultIncomeJenisOptions = useMemo(() => {
    if (features.isCafeOnly) {
      return ['Pemasukan', 'Pemasukan Cafe']
    }
    if (features.isCarwashOnly) {
      return ['Pemasukan', 'Pemasukan Carwash']
    }
    return ['Pemasukan', 'Pemasukan Cafe', 'Pemasukan Carwash']
  }, [features.isCafeOnly, features.isCarwashOnly])

  const defaultIncomeKategoriOptions = ['Omzet Penjualan', 'Modal Awal', 'Pemasukan Lain-lain']

  // Custom Options State (tenant-scoped via financeService -> storageAdapter)
  const initialCustomOpts = financeService.getCustomFinanceOptions(activeTenant?.id)
  const [customJenisList, setCustomJenisList] = useState(initialCustomOpts.customJenisList)
  const [customKategoriList, setCustomKategoriList] = useState(initialCustomOpts.customKategoriList)
  const [customIncomeJenisList, setCustomIncomeJenisList] = useState(initialCustomOpts.customIncomeJenisList)
  const [customIncomeKategoriList, setCustomIncomeKategoriList] = useState(initialCustomOpts.customIncomeKategoriList)

  useEffect(() => {
    const next = financeService.getCustomFinanceOptions(activeTenant?.id)
    setCustomJenisList(next.customJenisList)
    setCustomKategoriList(next.customKategoriList)
    setCustomIncomeJenisList(next.customIncomeJenisList)
    setCustomIncomeKategoriList(next.customIncomeKategoriList)
  }, [activeTenant?.id])

  // Mode Custom input toggles
  const [isCustomExpenseJenis, setIsCustomExpenseJenis] = useState(false)
  const [isCustomExpenseKategori, setIsCustomExpenseKategori] = useState(false)
  const [isCustomIncomeJenis, setIsCustomIncomeJenis] = useState(false)
  const [isCustomIncomeKategori, setIsCustomIncomeKategori] = useState(false)

  const saveCustomOption = (type, val) => {
    if (!val || typeof val !== 'string' || !val.trim()) return
    const configByType = {
      jenis: { defaults: defaultJenisOptions, normalizer: normalizeJenis, setter: setCustomJenisList },
      kategori: { defaults: defaultKategoriOptions, normalizer: normalizeCategory, setter: setCustomKategoriList },
      income_jenis: { defaults: defaultIncomeJenisOptions, normalizer: normalizeJenis, setter: setCustomIncomeJenisList },
      income_kategori: { defaults: defaultIncomeKategoriOptions, normalizer: normalizeCategory, setter: setCustomIncomeKategoriList }
    }
    const cfg = configByType[type]
    if (!cfg) return
    const updated = financeService.saveCustomFinanceOption(activeTenant?.id, type, val, cfg.defaults, cfg.normalizer)
    if (updated) {
      cfg.setter(updated)
    }
  }

  // Combined options (Standard choices + intentional custom choices, normalized with deduplication)
  const allJenisOptions = useMemo(() => {
    const map = new Map()
    defaultJenisOptions.forEach(j => {
      const norm = normalizeJenis(j)
      if (norm) map.set(norm.toLowerCase(), norm)
    })
    customJenisList.forEach(j => {
      const norm = normalizeJenis(j)
      if (norm && !map.has(norm.toLowerCase())) map.set(norm.toLowerCase(), norm)
    })
    return Array.from(map.values())
  }, [customJenisList])

  const allKategoriOptions = useMemo(() => {
    const map = new Map()
    // Kategori dari Master Categories (Database)
    masterCategories.filter(c => c.tipe_arus === 'PENGELUARAN').forEach(c => {
      const norm = normalizeCategory(c.nama_kategori)
      if (norm) map.set(norm.toLowerCase(), norm)
    })
    defaultKategoriOptions.forEach(k => {
      const norm = normalizeCategory(k)
      if (norm && !map.has(norm.toLowerCase())) map.set(norm.toLowerCase(), norm)
    })
    customKategoriList.forEach(k => {
      const norm = normalizeCategory(k)
      if (norm && !map.has(norm.toLowerCase())) map.set(norm.toLowerCase(), norm)
    })
    return Array.from(map.values())
  }, [masterCategories, customKategoriList])

  const allIncomeJenisOptions = useMemo(() => {
    const map = new Map()
    defaultIncomeJenisOptions.forEach(j => {
      const norm = normalizeJenis(j)
      if (norm) map.set(norm.toLowerCase(), norm)
    })
    customIncomeJenisList.forEach(j => {
      const norm = normalizeJenis(j)
      if (norm && !map.has(norm.toLowerCase())) map.set(norm.toLowerCase(), norm)
    })
    return Array.from(map.values())
  }, [customIncomeJenisList])

  const allIncomeKategoriOptions = useMemo(() => {
    const map = new Map()
    // Kategori dari Master Categories (Database)
    masterCategories.filter(c => c.tipe_arus === 'PEMASUKAN').forEach(c => {
      const norm = normalizeCategory(c.nama_kategori)
      if (norm) map.set(norm.toLowerCase(), norm)
    })
    defaultIncomeKategoriOptions.forEach(k => {
      const norm = normalizeCategory(k)
      if (norm && !map.has(norm.toLowerCase())) map.set(norm.toLowerCase(), norm)
    })
    customIncomeKategoriList.forEach(k => {
      const norm = normalizeCategory(k)
      if (norm && !map.has(norm.toLowerCase())) map.set(norm.toLowerCase(), norm)
    })
    return Array.from(map.values())
  }, [masterCategories, customIncomeKategoriList])

  // Backward compatibility alias
  const jenisOptions = allJenisOptions
  const kategoriOptions = allKategoriOptions
  const incomeKategoriOptions = allIncomeKategoriOptions

  // Structured single-dropdown categorization for expenses & incomes
  const structuredExpenseCategories = useMemo(() => {
    const expenseCats = (masterCategories || []).filter(c => c.is_active !== false && (c.tipe_arus === 'PENGELUARAN' || !c.tipe_arus))
    const groups = {
      'Cafe (F&B)': [],
      'Carwash': [],
      'Operasional & Bersama': [],
      'Casbon & Personalia': [],
      'Lainnya': []
    }
    const processed = new Set()

    expenseCats.forEach(c => {
      const name = normalizeCategory(c.nama_kategori)
      if (!name || processed.has(name.toLowerCase())) return
      processed.add(name.toLowerCase())

      const j = (c.jenis || '').toLowerCase()
      const n = name.toLowerCase()

      let grp = 'Operasional & Bersama'
      if (j.includes('cafe') || n.includes('cafe') || n.includes('f&b')) {
        grp = 'Cafe (F&B)'
      } else if (j.includes('carwash') || n.includes('cuci') || n.includes('chemical') || n.includes('hidrolik')) {
        grp = 'Carwash'
      } else if (j.includes('casbon') || n.includes('casbon') || n.includes('gaji')) {
        grp = 'Casbon & Personalia'
      } else if (j.includes('bersama') || j.includes('operasional')) {
        grp = 'Operasional & Bersama'
      } else {
        grp = 'Lainnya'
      }

      groups[grp].push({
        kategori: name,
        jenis: c.jenis || (grp === 'Cafe (F&B)' ? 'Pengeluaran Cafe' : grp === 'Carwash' ? 'Pengeluaran Carwash' : 'Pengeluaran Bersama'),
        group: grp
      })
    })

    const defaults = [
      { kategori: 'Bahan Baku F&B', jenis: 'Pengeluaran Cafe', group: 'Cafe (F&B)' },
      { kategori: 'Operasional Cafe', jenis: 'Pengeluaran Cafe', group: 'Cafe (F&B)' },
      { kategori: 'Listrik Cafe', jenis: 'Pengeluaran Cafe', group: 'Cafe (F&B)' },
      { kategori: 'Servis Mesin Cafe', jenis: 'Pengeluaran Cafe', group: 'Cafe (F&B)' },

      { kategori: 'Bahan Cuci & Chemical', jenis: 'Pengeluaran Carwash', group: 'Carwash' },
      { kategori: 'Operasional Carwash', jenis: 'Pengeluaran Carwash', group: 'Carwash' },
      { kategori: 'Air PAM & Perawatan Mesin Air', jenis: 'Pengeluaran Carwash', group: 'Carwash' },
      { kategori: 'Servis Hidrolik & Kompresor', jenis: 'Pengeluaran Carwash', group: 'Carwash' },
      { kategori: 'Perlengkapan Cuci Mobil', jenis: 'Pengeluaran Carwash', group: 'Carwash' },

      { kategori: 'Sewa Tempat Usaha', jenis: 'Pengeluaran Bersama', group: 'Operasional & Bersama' },
      { kategori: 'Listrik, Air & Utilitas', jenis: 'Pengeluaran Bersama', group: 'Operasional & Bersama' },
      { kategori: 'Biaya Admin Bank / QRIS', jenis: 'Pengeluaran Bersama', group: 'Operasional & Bersama' },
      { kategori: 'Operasional Umum', jenis: 'Pengeluaran Bersama', group: 'Operasional & Bersama' },

      { kategori: 'Gaji Karyawan Tetap & Leader', jenis: 'Pengeluaran Bersama', group: 'Casbon & Personalia' },
      { kategori: 'Casbon Karyawan', jenis: 'Casbon', group: 'Casbon & Personalia' }
    ]

    defaults.forEach(d => {
      if (!processed.has(d.kategori.toLowerCase())) {
        processed.add(d.kategori.toLowerCase())
        groups[d.group].push({ kategori: d.kategori, jenis: d.jenis, group: d.group })
      }
    })

    ;(customKategoriList || []).forEach(name => {
      if (name && !processed.has(name.toLowerCase())) {
        processed.add(name.toLowerCase())
        groups['Lainnya'].push({ kategori: name, jenis: 'Pengeluaran Bersama', group: 'Lainnya' })
      }
    })

    return groups
  }, [masterCategories, customKategoriList])

  const flattenedExpenseCategoryOptions = useMemo(() => {
    const list = []
    Object.entries(structuredExpenseCategories).forEach(([groupName, items]) => {
      if (items.length > 0) {
        items.forEach(it => {
          list.push({
            value: it.kategori,
            label: it.kategori,
            badge: it.group,
            subtitle: it.jenis
          })
        })
      }
    })
    list.push({
      value: '__CUSTOM__',
      label: '+ Ketik Kategori Baru...',
      badge: 'CUSTOM'
    })
    return list
  }, [structuredExpenseCategories])

  const structuredIncomeCategories = useMemo(() => {
    const incCats = (masterCategories || []).filter(c => c.is_active !== false && c.tipe_arus === 'PEMASUKAN')
    const groups = {
      'Penjualan & Omzet': [],
      'Pendapatan Lain-lain & Non-Operasional': [],
      'Lainnya': []
    }
    const processed = new Set()

    incCats.forEach(c => {
      const name = normalizeCategory(c.nama_kategori)
      if (!name || processed.has(name.toLowerCase())) return
      processed.add(name.toLowerCase())

      const j = (c.jenis || '').toLowerCase()
      let grp = 'Pendapatan Lain-lain & Non-Operasional'
      if (j.includes('penjualan') || name.toLowerCase().includes('omzet') || name.toLowerCase().includes('penjualan')) {
        grp = 'Penjualan & Omzet'
      }

      groups[grp].push({
        kategori: name,
        jenis: c.jenis || (grp === 'Penjualan & Omzet' ? 'Penjualan' : 'Pemasukan Lain-lain'),
        group: grp
      })
    })

    const defaults = [
      { kategori: 'Omzet Penjualan F&B', jenis: 'Penjualan Cafe', group: 'Penjualan & Omzet' },
      { kategori: 'Omzet Penjualan Cuci', jenis: 'Penjualan Carwash', group: 'Penjualan & Omzet' },
      { kategori: 'Pendapatan Sewa Tenant', jenis: 'Pemasukan Lain-lain', group: 'Pendapatan Lain-lain & Non-Operasional' },
      { kategori: 'Suntikan Modal Pemilik', jenis: 'Pemasukan Lain-lain', group: 'Pendapatan Lain-lain & Non-Operasional' },
      { kategori: 'Pelunasan Casbon', jenis: 'Pemasukan Lain-lain', group: 'Pendapatan Lain-lain & Non-Operasional' },
      { kategori: 'Pemasukan Lain-lain', jenis: 'Pemasukan Lain-lain', group: 'Pendapatan Lain-lain & Non-Operasional' }
    ]

    defaults.forEach(d => {
      if (!processed.has(d.kategori.toLowerCase())) {
        processed.add(d.kategori.toLowerCase())
        groups[d.group].push({ kategori: d.kategori, jenis: d.jenis, group: d.group })
      }
    })

    return groups
  }, [masterCategories])

  const flattenedIncomeCategoryOptions = useMemo(() => {
    const list = []
    Object.entries(structuredIncomeCategories).forEach(([groupName, items]) => {
      if (items.length > 0) {
        items.forEach(it => {
          list.push({
            value: it.kategori,
            label: it.kategori,
            badge: it.group,
            subtitle: it.jenis
          })
        })
      }
    })
    list.push({
      value: '__CUSTOM__',
      label: '+ Ketik Kategori Baru...',
      badge: 'CUSTOM'
    })
    return list
  }, [structuredIncomeCategories])

  // Available Categories Locked to the Selected Jenis in Modal Forms
  const availableExpenseCategories = useMemo(() => {
    return getLockedCategoriesForJenis(expenseForm.jenis, masterCategories, customKategoriList, false)
  }, [expenseForm.jenis, masterCategories, customKategoriList])

  const availableIncomeCategories = useMemo(() => {
    return getLockedCategoriesForJenis(incomeForm.jenis, masterCategories, customIncomeKategoriList, true)
  }, [incomeForm.jenis, masterCategories, customIncomeKategoriList])

  const handleExpenseJenisSelect = (selectedJenis) => {
    if (selectedJenis === '__CUSTOM__') {
      setIsCustomExpenseJenis(true)
      setExpenseForm(prev => ({ ...prev, jenis: '' }))
    } else {
      const nextCats = getLockedCategoriesForJenis(selectedJenis, masterCategories, customKategoriList, false)
      setExpenseForm(prev => {
        const isCurrentValid = nextCats.some(c => c.toLowerCase() === (prev.kategori || '').toLowerCase())
        const newCat = isCurrentValid ? prev.kategori : (nextCats[0] || 'Operasional')
        return {
          ...prev,
          jenis: selectedJenis,
          kategori: newCat
        }
      })
      if (nextCats[0] !== 'Bahan Baku') setBarangMasukList([])
    }
  }

  const handleIncomeJenisSelect = (selectedJenis) => {
    if (selectedJenis === '__CUSTOM__') {
      setIsCustomIncomeJenis(true)
      setIncomeForm(prev => ({ ...prev, jenis: '' }))
    } else {
      const nextCats = getLockedCategoriesForJenis(selectedJenis, masterCategories, customIncomeKategoriList, true)
      setIncomeForm(prev => {
        const isCurrentValid = nextCats.some(c => c.toLowerCase() === (prev.kategori || '').toLowerCase())
        return {
          ...prev,
          jenis: selectedJenis,
          kategori: isCurrentValid ? prev.kategori : (nextCats[0] || 'Omzet Penjualan')
        }
      })
    }
  }

  // Dynamic filter options extracted from lists
  const cashflowJenisList = useMemo(() => {
    const map = new Map()
    cashflowList.forEach(item => {
      const j = item.jenis
      if (j && !map.has(j.toLowerCase())) map.set(j.toLowerCase(), j)
    })
    allJenisOptions.forEach(j => {
      if (j && !map.has(j.toLowerCase())) map.set(j.toLowerCase(), j)
    })
    allIncomeJenisOptions.forEach(j => {
      if (j && !map.has(j.toLowerCase())) map.set(j.toLowerCase(), j)
    })
    return Array.from(map.values())
  }, [cashflowList, allJenisOptions, allIncomeJenisOptions])

  const cashflowKategoriList = useMemo(() => {
    const map = new Map()
    cashflowList.forEach(item => {
      const k = item.kategori
      if (k && !map.has(k.toLowerCase())) map.set(k.toLowerCase(), k)
    })
    allKategoriOptions.forEach(k => {
      if (k && !map.has(k.toLowerCase())) map.set(k.toLowerCase(), k)
    })
    allIncomeKategoriOptions.forEach(k => {
      if (k && !map.has(k.toLowerCase())) map.set(k.toLowerCase(), k)
    })
    return Array.from(map.values())
  }, [cashflowList, allKategoriOptions, allIncomeKategoriOptions])

  const expenseJenisList = useMemo(() => {
    const map = new Map()
    expensesList.forEach(item => {
      const j = item.jenis
      if (j && !map.has(j.toLowerCase())) map.set(j.toLowerCase(), j)
    })
    allJenisOptions.forEach(j => {
      if (j && !map.has(j.toLowerCase())) map.set(j.toLowerCase(), j)
    })
    return Array.from(map.values())
  }, [expensesList, allJenisOptions])

  const expenseKategoriList = useMemo(() => {
    const map = new Map()
    expensesList.forEach(item => {
      const k = item.kategori
      if (k && !map.has(k.toLowerCase())) map.set(k.toLowerCase(), k)
    })
    allKategoriOptions.forEach(k => {
      if (k && !map.has(k.toLowerCase())) map.set(k.toLowerCase(), k)
    })
    return Array.from(map.values())
  }, [expensesList, allKategoriOptions])

  // Filtered Kategori lists locked by selected Jenis in table filter bars
  const cashflowFilteredKategoriOptions = useMemo(() => {
    if (filterCashflowJenis === 'all') return cashflowKategoriList
    return getLockedCategoriesForJenis(filterCashflowJenis, masterCategories, [], false)
  }, [filterCashflowJenis, cashflowKategoriList, masterCategories])

  const expenseFilteredKategoriOptions = useMemo(() => {
    if (filterExpenseJenis === 'all') return expenseKategoriList
    return getLockedCategoriesForJenis(filterExpenseJenis, masterCategories, [], false)
  }, [filterExpenseJenis, expenseKategoriList, masterCategories])

  const editAvailableCategories = useMemo(() => {
    const isInc = parseFloat(editForm.pemasukan || 0) > 0 || String(editForm.jenis || '').toLowerCase().includes('pemasukan')
    return getLockedCategoriesForJenis(editForm.jenis, masterCategories, [], isInc)
  }, [editForm.jenis, editForm.pemasukan, masterCategories])

  const handleFilterCashflowJenisChange = (newJenis) => {
    setFilterCashflowJenis(newJenis)
    if (newJenis !== 'all') {
      const validCats = getLockedCategoriesForJenis(newJenis, masterCategories, [], false)
      if (!validCats.some(k => k.toLowerCase() === (filterCashflowKategori || '').toLowerCase())) {
        setFilterCashflowKategori('all')
      }
    }
  }

  const handleFilterExpenseJenisChange = (newJenis) => {
    setFilterExpenseJenis(newJenis)
    if (newJenis !== 'all') {
      const validCats = getLockedCategoriesForJenis(newJenis, masterCategories, [], false)
      if (!validCats.some(k => k.toLowerCase() === (filterExpenseCategory || '').toLowerCase())) {
        setFilterExpenseCategory('all')
      }
    }
  }

  // Sort toggle handler
  const handleSortToggle = (colKey) => {
    if (sortKey === colKey) {
      setSortOrder(prev => (prev === 'desc' ? 'asc' : 'desc'))
    } else {
      setSortKey(colKey)
      setSortOrder('desc')
    }
  }

  // Reset all filters & sorting
  const handleResetFilters = () => {
    setFilterType('all')
    setFilterPos('all')
    setFilterCashflowJenis('all')
    setFilterCashflowKategori('all')
    setFilterExpenseJenis('all')
    setFilterExpenseCategory('all')
    setFilterCarwashPayment('all')
    setFilterCarwashStatus('all')
    setFilterCafeCategory('all')
    setSearchQuery('')
    setSortKey('tanggal')
    setSortOrder('desc')
  }

  // Alert & Confirm Helpers
  const showAlert = (message, title = 'Informasi') => {
    return new Promise((resolve) => {
      setCustomAlert({
        title,
        message,
        type: 'alert',
        onConfirm: () => {
          setCustomAlert(null)
          resolve(true)
        }
      })
    })
  }

  const showConfirm = (message, title = 'Konfirmasi') => {
    return new Promise((resolve) => {
      setCustomAlert({
        title,
        message,
        type: 'confirm',
        onConfirm: () => {
          setCustomAlert(null)
          resolve(true)
        },
        onCancel: () => {
          setCustomAlert(null)
          resolve(false)
        }
      })
    })
  }

  // 12 Months Dropdown Options
  const monthOptions = useMemo(() => {
    const options = []
    const currentDate = new Date()
    for (let i = 0; i < 12; i++) {
      const d = new Date(currentDate.getFullYear(), currentDate.getMonth() - i, 1)
      const value = d.toLocaleDateString('en-CA').substring(0, 7) // YYYY-MM
      const label = d.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })
      options.push({ value, label })
    }
    return options
  }, [])

  // Fetch All Finance Data from Supabase
  const fetchFinanceData = async (isCancelled = () => false) => {
    setLoading(true)
    setError('')
    try {
      const targetTenantId = activeTenant?.id || profile?.tenant_id

      // Compute date bounds for server-side pushdown
      let pushStart = null
      let pushEnd = null
      if (filterPeriodMode === 'month' && selectedMonth) {
        const [yStr, mStr] = selectedMonth.split('-')
        const y = Number(yStr)
        const m = Number(mStr)
        if (y && m) {
          pushStart = `${selectedMonth}-01`
          pushEnd = formatLocalIsoDate(new Date(y, m, 0))
        }
      } else if (filterPeriodMode === 'custom') {
        pushStart = customStartDate || null
        pushEnd = customEndDate || null
      } else if (filterPeriodMode === 'quick' && quickPreset !== 'all') {
        const now = new Date()
        const todayStr = formatLocalIsoDate(now)
        if (quickPreset === 'today') {
          pushStart = todayStr
          pushEnd = todayStr
        } else if (quickPreset === 'yesterday') {
          const yest = new Date(now)
          yest.setDate(yest.getDate() - 1)
          pushStart = formatLocalIsoDate(yest)
          pushEnd = pushStart
        } else if (quickPreset === '7days') {
          const d7 = new Date(now)
          d7.setDate(d7.getDate() - 7)
          pushStart = formatLocalIsoDate(d7)
          pushEnd = todayStr
        } else if (quickPreset === 'this_month') {
          pushStart = `${todayStr.substring(0, 7)}-01`
          pushEnd = todayStr
        }
      }

      // 1. Fetch Summary View
      let sumQuery = supabase.from('finance_summary').select('*')
      if (targetTenantId) sumQuery = sumQuery.eq('tenant_id', targetTenantId)
      const { data: sumData } = await sumQuery.maybeSingle()
      if (isCancelled()) return
      if (sumData) {
        setSummary({
          totalIncome: parseFloat(sumData.total_pemasukan || sumData.total_income) || 0,
          totalExpense: parseFloat(sumData.total_pengeluaran || sumData.total_expense) || 0,
          totalBalance: parseFloat(sumData.laba_bersih || sumData.total_balance) || 0
        })
      }

      // Helper to fetch paginated rows bounded by active date filter & MAX_ANALYTICS_PAGES
      const fetchAllData = async (table, select = '*', orderCol = null) => {
        let allData = []
        let from = 0
        const step = 1000
        let page = 0
        while (page < MAX_ANALYTICS_PAGES) {
          let query = supabase.from(table).select(select)
          if (targetTenantId) {
            query = query.eq('tenant_id', targetTenantId)
          }
          if (orderCol === 'tanggal') {
            if (pushStart && typeof query.gte === 'function') query = query.gte('tanggal', pushStart)
            if (pushEnd && typeof query.lte === 'function') query = query.lte('tanggal', pushEnd)
          }
          if (orderCol) {
            query = query.order(orderCol, { ascending: false })
          }
          if (typeof query.order === 'function') {
            query = query.order('id', { ascending: true })
          }
          const { data, error } = await query.range(from, from + step - 1)
          if (error) throw error
          if (!data || data.length === 0) break
          allData = allData.concat(data)
          if (data.length < step) break
          from += step
          page += 1
        }
        return allData
      }

      let mcQuery = supabase.from('master_categories').select('*')
      if (targetTenantId) mcQuery = mcQuery.eq('tenant_id', targetTenantId)

      let sbQuery = supabase.from('stok_barang').select('*')
      if (targetTenantId) sbQuery = sbQuery.eq('tenant_id', targetTenantId)

      let kcQuery = supabase.from('karyawan_cuci').select('*')
      if (targetTenantId) kcQuery = kcQuery.eq('tenant_id', targetTenantId)

      let kkQuery = supabase.from('karyawan_kantor').select('*')
      if (targetTenantId) kkQuery = kkQuery.eq('tenant_id', targetTenantId)

      const fetchPockets = async () => {
        let viewQ = supabase.from('v_pocket_balances').select('*')
        if (targetTenantId) viewQ = viewQ.eq('tenant_id', targetTenantId)
        const viewRes = await viewQ
        if (!viewRes?.error && Array.isArray(viewRes?.data)) return viewRes
        let pbQ = supabase.from('pos_balances').select('*')
        if (targetTenantId) pbQ = pbQ.eq('tenant_id', targetTenantId)
        return pbQ
      }

      const fetchBankDraftCount = async () => {
        try {
          let dq = supabase.from('bank_transaction_drafts').select('id, review_status')
          if (targetTenantId) dq = dq.eq('tenant_id', targetTenantId)
          const res = await dq
          if (!res?.error && Array.isArray(res?.data)) {
            return res.data.filter(
              (d) => d.review_status === 'READY' || d.review_status === 'NEEDS_REVIEW'
            ).length
          }
        } catch {
          // ignore if table not available
        }
        return 0
      }

      // 2-6. Fetch Cashflow, Carwash, Cafe, Expenses, Master Categories, Stok Barang, & POS Balances secara paralel
      const [
        cfData,
        cwData,
        cafeData,
        expData,
        resMc,
        resSb,
        resKc,
        resKk,
        resPb,
        bankPendingCount
      ] = await Promise.all([
        fetchAllData('cashflow', '*', 'tanggal'),
        fetchAllData('carwash', '*', 'tanggal'),
        fetchAllData('cafe', '*, struk(tanggal, jam, kasir, metode_bayar, status_bayar)', 'tanggal').catch(() => fetchAllData('cafe', '*', 'tanggal')),
        fetchAllData('pengeluaran', '*', 'tanggal'),
        mcQuery,
        sbQuery,
        kcQuery,
        kkQuery,
        fetchPockets(),
        fetchBankDraftCount()
      ])

      if (isCancelled()) return

      setPendingBankDraftsCount(bankPendingCount || 0)

      const mcData = resMc?.data
      const sbData = resSb?.data

      if (resPb?.data && Array.isArray(resPb.data)) {
        setPosAccountList(resPb.data)
      }

      const cuciRows = (resKc?.data || []).map(k => ({
        id: k.id || null,
        nama: (k.nama || '').toUpperCase().trim(),
        source: 'cuci'
      })).filter(k => k.nama)
      const kantorRows = (resKk?.data || []).map(k => ({
        id: k.id || null,
        nama: (k.nama || '').toUpperCase().trim(),
        source: 'kantor'
      })).filter(k => k.nama)

      const dirMap = new Map()
      ;[...cuciRows, ...kantorRows].forEach(row => {
        if (!dirMap.has(row.nama)) {
          dirMap.set(row.nama, row)
        }
      })
      const directory = Array.from(dirMap.values())
      setKaryawanDirectory(directory)
      setKaryawanOptions(directory.map(k => k.nama))

      setCashflowList(cfData || [])
      setCarwashList(cwData || [])
      setCafeList(cafeData || [])
      setExpensesList(expData || [])

      if (mcData && mcData.length > 0) {
        setMasterCategories(mcData)
      }

      const formattedStok = sbData?.length ? sbData.map(b => ({
        id: b.id,
        id_barang: b.id_barang || null,
        branch_id: b.branch_id || null,
        id_bahan_baku: b.id_bahan_baku || b.id || b.id_barang,
        nama_bahan: b.nama_produk || b.nama_barang || b.id_bahan_baku,
        nama_produk: b.nama_produk || b.nama_barang || b.id_bahan_baku,
        satuan: b.satuan || 'Gram'
      })) : []
      setStokBahan(formattedStok)

    } catch (err) {
      console.error('Error fetching finance data:', err)
      if (!isCancelled()) setError('Gagal memuat data keuangan: ' + (err.message || 'Error jaringan'))
    } finally {
      if (!isCancelled()) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }

  useEffect(() => {
    if (filterPeriodMode === 'custom' && (!customStartDate || !customEndDate)) return undefined
    let cancelled = false
    fetchFinanceData(() => cancelled)
    return () => { cancelled = true }
  }, [activeTenant?.id, profile?.tenant_id, filterPeriodMode, selectedMonth, quickPreset, customStartDate, customEndDate])

  // Universal Date Filter Matcher
  const isDateInRange = (itemDateStr) => {
    if (!itemDateStr) return true
    const dStr = String(itemDateStr).substring(0, 10)

    if (filterPeriodMode === 'month') {
      return dStr.startsWith(selectedMonth)
    }
    if (filterPeriodMode === 'custom') {
      if (customStartDate && dStr < customStartDate) return false
      if (customEndDate && dStr > customEndDate) return false
      return true
    }
    if (filterPeriodMode === 'quick') {
      const todayStr = new Date().toLocaleDateString('en-CA')
      if (quickPreset === 'today') return dStr === todayStr
      if (quickPreset === 'yesterday') {
        const y = new Date()
        y.setDate(y.getDate() - 1)
        return dStr === y.toLocaleDateString('en-CA')
      }
      if (quickPreset === '7days') {
        const d7 = new Date()
        d7.setDate(d7.getDate() - 7)
        return dStr >= d7.toLocaleDateString('en-CA') && dStr <= todayStr
      }
      if (quickPreset === 'this_month') {
        return dStr.startsWith(todayStr.substring(0, 7))
      }
      return true // 'all'
    }
    return true
  }

  // Active Period Label Description
  const activePeriodLabel = useMemo(() => {
    if (filterPeriodMode === 'month') {
      const opt = monthOptions.find(m => m.value === selectedMonth)
      return opt ? opt.label : selectedMonth
    }
    if (filterPeriodMode === 'custom') {
      return `${customStartDate || 'Awal'} s/d ${customEndDate || 'Sekarang'}`
    }
    if (filterPeriodMode === 'quick') {
      const map = {
        all: 'Semua Waktu',
        today: 'Hari Ini',
        yesterday: 'Kemarin',
        '7days': '7 Hari Terakhir',
        this_month: 'Bulan Ini'
      }
      return map[quickPreset] || 'Periode Aktif'
    }
    return 'Semua Periode'
  }, [filterPeriodMode, selectedMonth, monthOptions, quickPreset, customStartDate, customEndDate])

  // ==========================================
  // TAB 1: CASHFLOW FILTERED & METRICS
  // ==========================================
  const filteredCashflow = useMemo(() => {
    const list = cashflowList.filter(item => {
      if (!isDateInRange(item.tanggal)) return false

      const isPindah = isPindahSaldo(item)
      if (filterType === 'pemasukan' && (!(parseFloat(item.pemasukan || 0) > 0) || isPindah)) return false
      if (filterType === 'pengeluaran' && (!(parseFloat(item.pengeluaran || 0) > 0) || isPindah)) return false
      if (filterType === 'pindah' && !isPindah) return false

      if (filterPos !== 'all' && item.pos !== filterPos) return false

      if (filterCashflowJenis !== 'all' && String(item.jenis || '').toLowerCase() !== filterCashflowJenis.toLowerCase()) return false
      if (filterCashflowKategori !== 'all' && String(item.kategori || '').toLowerCase() !== filterCashflowKategori.toLowerCase()) return false

      if (searchQuery) {
        const q = searchQuery.toLowerCase()
        const matchKet = String(item.keterangan_transaksi || '').toLowerCase().includes(q)
        const matchJenis = String(item.jenis || '').toLowerCase().includes(q)
        const matchKat = String(item.kategori || '').toLowerCase().includes(q)
        const matchPos = String(item.pos || '').toLowerCase().includes(q)
        if (!matchKet && !matchJenis && !matchKat && !matchPos) return false
      }

      return true
    })

    return [...list].sort((a, b) => {
      if (sortKey === 'nominal') {
        const isIncA = parseFloat(a.pemasukan || 0) > 0
        const isIncB = parseFloat(b.pemasukan || 0) > 0
        const nomA = parseFloat(isIncA ? a.pemasukan : a.pengeluaran || 0)
        const nomB = parseFloat(isIncB ? b.pemasukan : b.pengeluaran || 0)
        return sortOrder === 'asc' ? nomA - nomB : nomB - nomA
      }
      // default: tanggal
      const dateA = String(a.tanggal || '')
      const dateB = String(b.tanggal || '')
      if (dateA !== dateB) {
        return sortOrder === 'asc' ? dateA.localeCompare(dateB) : dateB.localeCompare(dateA)
      }
      const createdA = String(a.created_at || a.id_cashflow || '')
      const createdB = String(b.created_at || b.id_cashflow || '')
      return sortOrder === 'asc' ? createdA.localeCompare(createdB) : createdB.localeCompare(createdA)
    })
  }, [cashflowList, filterPeriodMode, selectedMonth, quickPreset, customStartDate, customEndDate, filterType, filterPos, filterCashflowJenis, filterCashflowKategori, searchQuery, sortKey, sortOrder])

  // All-time real summary (Mengecualikan Pindah Saldo antar rekening)
  const allTimeSummary = useMemo(() => {
    let inc = 0
    let exp = 0
    cashflowList.forEach(item => {
      if (!isNonOperatingCashflow(item)) {
        inc += parseFloat(item.pemasukan || 0)
        exp += parseFloat(item.pengeluaran || 0)
      }
    })
    return {
      totalIncome: inc,
      totalExpense: exp,
      totalBalance: inc - exp
    }
  }, [cashflowList])

  // Saldo Fisik & Rekening Real-time (All-time per masing-masing POS / pocket_id)
  const posAllTimeBalances = useMemo(() => {
    let cash = 0
    let rekY = 0
    let rekN = 0
    let rekR = 0
    const byPos = {}
    const byPocketId = {}

    cashflowList.forEach(item => {
      const p = parseFloat(item.pemasukan || 0)
      const k = parseFloat(item.pengeluaran || 0)
      const net = p - k
      const posKey = item.pos || 'SALDO CASH'

      byPos[posKey] = (byPos[posKey] || 0) + net
      if (item.pocket_id) {
        byPocketId[item.pocket_id] = (byPocketId[item.pocket_id] || 0) + net
      }

      if (posKey === 'SALDO CASH') cash += net
      else if (posKey === 'SALDO REKENING Y') rekY += net
      else if (posKey === 'SALDO REKENING N') rekN += net
      else if (posKey === 'SALDO REKENING R') rekR += net
    })

    return { cash, rekY, rekN, rekR, byPos, byPocketId }
  }, [cashflowList])

  const dynamicPosAccounts = useMemo(() => {
    if (posAccountList && posAccountList.length > 0) {
      return posAccountList
        .filter(acc => acc.is_active !== false)
        .map(acc => {
          const hasViewBal = acc.current_balance !== undefined && acc.current_balance !== null
          const net = acc.id && posAllTimeBalances.byPocketId?.[acc.id] !== undefined
            ? posAllTimeBalances.byPocketId[acc.id]
            : (posAllTimeBalances.byPos?.[acc.pos] ?? 0)
          const initialBal = parseFloat(acc.opening_balance ?? acc.balance ?? 0)
          return {
            ...acc,
            type: acc.tipe || acc.type || 'BANK',
            label: acc.label || acc.nama_pos || acc.nama_bank || acc.pos,
            currentBalance: hasViewBal ? parseFloat(acc.current_balance) : (initialBal + net)
          }
        })
    }
    return [
      { pos: 'SALDO CASH', label: 'Kas Laci Kasir', type: 'CASH', tipe: 'CASH', currentBalance: posAllTimeBalances.cash }
    ]
  }, [posAccountList, posAllTimeBalances])

  const posOptions = useMemo(() => {
    if (dynamicPosAccounts && dynamicPosAccounts.length > 0) {
      return dynamicPosAccounts.map(a => a.pos)
    }
    return ['SALDO CASH']
  }, [dynamicPosAccounts])

  const cashflowKpis = useMemo(() => {
    let inc = 0
    let exp = 0
    let cashNet = 0
    let rekYNet = 0
    let rekNNet = 0
    let rekRNet = 0

    const pocketNetById = new Map()
    const pocketNetByPos = new Map()

    filteredCashflow.forEach(item => {
      const p = parseFloat(item.pemasukan || 0)
      const k = parseFloat(item.pengeluaran || 0)
      const isPindah = isNonOperatingCashflow(item)

      // Pemasukan & Pengeluaran murni di luar Pindah Saldo / Mutasi Rekening / Prive / Void
      if (!isPindah) {
        inc += p
        exp += k
      }

      // Mutasi per dompet kas (Laci Cash & Rekening Bank) tetap mencatat perpindahan fisik
      const net = p - k
      if (item.pocket_id) {
        pocketNetById.set(item.pocket_id, (pocketNetById.get(item.pocket_id) || 0) + net)
      }
      if (item.pos) {
        pocketNetByPos.set(item.pos, (pocketNetByPos.get(item.pos) || 0) + net)
      }
      if (item.pos === 'SALDO CASH') cashNet += net
      else if (item.pos === 'SALDO REKENING Y') rekYNet += net
      else if (item.pos === 'SALDO REKENING N') rekNNet += net
      else if (item.pos === 'SALDO REKENING R') rekRNet += net
    })

    const pocketNets = dynamicPosAccounts.map((acc) => {
      const net = acc.id && pocketNetById.has(acc.id)
        ? pocketNetById.get(acc.id)
        : (pocketNetByPos.get(acc.pos) || 0)
      return {
        id: acc.id || acc.pos,
        pos: acc.pos,
        label: acc.label || acc.pos,
        type: acc.type || 'BANK',
        net
      }
    })

    return {
      totalInc: inc,
      totalExp: exp,
      netKas: inc - exp,
      cashNet,
      rekYNet,
      rekNNet,
      rekRNet,
      bankNet: pocketNets.filter(p => p.type !== 'CASH').reduce((sum, p) => sum + p.net, 0),
      pocketNets
    }
  }, [filteredCashflow, dynamicPosAccounts])

  // ==========================================
  // TAB 2: CARWASH FILTERED & KPIS
  // ==========================================
  const filteredCarwash = useMemo(() => {
    const list = carwashList.filter(item => {
      if (!isDateInRange(item.tanggal)) return false

      if (filterCarwashPayment !== 'all' && item.metode_bayar !== filterCarwashPayment) return false
      if (filterCarwashStatus !== 'all' && item.status !== filterCarwashStatus) return false

      if (searchQuery) {
        const q = searchQuery.toLowerCase()
        const matchPlat = String(item.plat_nomor || '').toLowerCase().includes(q)
        const matchModel = String(item.model || '').toLowerCase().includes(q)
        const matchLayanan = String(item.layanan || '').toLowerCase().includes(q)
        const matchTipe = String(item.tipe_kendaraan || '').toLowerCase().includes(q)
        if (!matchPlat && !matchModel && !matchLayanan && !matchTipe) return false
      }

      return true
    })

    return [...list].sort((a, b) => {
      if (sortKey === 'nominal') {
        const nomA = parseFloat(a.harga || 0)
        const nomB = parseFloat(b.harga || 0)
        return sortOrder === 'asc' ? nomA - nomB : nomB - nomA
      }
      const dtA = `${a.tanggal || ''} ${a.jam || ''}`
      const dtB = `${b.tanggal || ''} ${b.jam || ''}`
      return sortOrder === 'asc' ? dtA.localeCompare(dtB) : dtB.localeCompare(dtA)
    })
  }, [carwashList, filterPeriodMode, selectedMonth, quickPreset, customStartDate, customEndDate, filterCarwashPayment, filterCarwashStatus, searchQuery, sortKey, sortOrder])

  const carwashKpis = useMemo(() => {
    let units = 0
    let grossRev = 0
    let discount = 0
    let netRev = 0

    filteredCarwash.forEach(c => {
      if (c.status === 'Selesai') {
        units += 1
        const h = parseFloat(c.harga || 0)
        const d = parseFloat(c.diskon || 0)
        grossRev += (h + d)
        discount += d
        netRev += h
      }
    })

    return { units, grossRev, discount, netRev }
  }, [filteredCarwash])

  const itemTotalHarga = (item) => {
    return item?.subtotal || item?.total_harga || ((parseFloat(item?.qty || item?.jumlah || 1)) * (parseFloat(item?.harga_satuan) || 0))
  }

  // ==========================================
  // TAB 3: CAFE FILTERED & KPIS
  // ==========================================
  const filteredCafe = useMemo(() => {
    const list = cafeList.filter(item => {
      const itemDate = item.struk?.tanggal || item.tanggal || ''
      if (!isDateInRange(itemDate)) return false

      const itemKat = item.kategori || 'Menu'
      if (filterCafeCategory !== 'all' && itemKat !== filterCafeCategory) return false

      if (searchQuery) {
        const q = searchQuery.toLowerCase()
        const matchItem = String(item.nama_menu || item.nama_item || item.daftar_menu || '').toLowerCase().includes(q)
        const matchKat = String(itemKat).toLowerCase().includes(q)
        const matchStruk = String(item.id_struk || '').toLowerCase().includes(q)
        const matchKasir = String(item.struk?.kasir || item.kasir || '').toLowerCase().includes(q)
        if (!matchItem && !matchKat && !matchStruk && !matchKasir) return false
      }

      return true
    })

    return [...list].sort((a, b) => {
      if (sortKey === 'nominal') {
        const totA = parseFloat(itemTotalHarga(a)) || 0
        const totB = parseFloat(itemTotalHarga(b)) || 0
        return sortOrder === 'asc' ? totA - totB : totB - totA
      }
      const dtA = `${a.struk?.tanggal || a.tanggal || ''} ${a.struk?.jam || a.jam || ''}`
      const dtB = `${b.struk?.tanggal || b.tanggal || ''} ${b.struk?.jam || b.jam || ''}`
      return sortOrder === 'asc' ? dtA.localeCompare(dtB) : dtB.localeCompare(dtA)
    })
  }, [cafeList, filterPeriodMode, selectedMonth, quickPreset, customStartDate, customEndDate, filterCafeCategory, searchQuery, sortKey, sortOrder])

  const cafeKpis = useMemo(() => {
    let totalItems = 0
    let totalRev = 0
    const countMap = {}

    filteredCafe.forEach(item => {
      const st = String(item.status || '').trim().toLowerCase()
      const parentSt = String(item.struk?.status_bayar || '').trim().toLowerCase()
      if (st === 'batal' || st === 'cancelled' || st === 'pending') return
      if (parentSt === 'batal' || parentSt === 'cancelled' || parentSt === 'pending') return
      const qty = parseFloat(item.qty || item.jumlah || 1)
      const tot = parseFloat(item.subtotal || item.total_harga || (qty * (parseFloat(item.harga_satuan) || 0)))
      totalItems += qty
      totalRev += tot

      const name = item.nama_menu || item.nama_item || 'Item Lain'
      countMap[name] = (countMap[name] || 0) + qty
    })

    let topSellingItem = '-'
    let maxCount = 0
    Object.entries(countMap).forEach(([name, count]) => {
      if (count > maxCount) {
        maxCount = count
        topSellingItem = `${name} (${count}x)`
      }
    })

    return { totalItems, totalRev, topSellingItem }
  }, [filteredCafe])

  const cafeCategoryOptions = useMemo(() => {
    const set = new Set()
    cafeList.forEach(c => {
      if (c.kategori) set.add(c.kategori)
    })
    return Array.from(set)
  }, [cafeList])

  // ==========================================
  // TAB 4: EXPENSES (PENGELUARAN) FILTERED & KPIS
  // ==========================================
  const filteredExpenses = useMemo(() => {
    const list = expensesList.filter(item => {
      if (!isDateInRange(item.tanggal)) return false
      if (isNonOperatingCashflow(item)) return false

      if (filterExpenseJenis !== 'all' && String(item.jenis || '').toLowerCase() !== filterExpenseJenis.toLowerCase()) return false
      if (filterExpenseCategory !== 'all' && String(item.kategori || '').toLowerCase() !== filterExpenseCategory.toLowerCase()) return false
      if (filterPos !== 'all' && item.pos !== filterPos) return false

      if (searchQuery) {
        const q = searchQuery.toLowerCase()
        const matchNama = String(item.nama_pengeluaran || item.keterangan || '').toLowerCase().includes(q)
        const matchJenis = String(item.jenis || '').toLowerCase().includes(q)
        const matchKat = String(item.kategori || '').toLowerCase().includes(q)
        if (!matchNama && !matchJenis && !matchKat) return false
      }

      return true
    })

    return [...list].sort((a, b) => {
      if (sortKey === 'nominal') {
        const nomA = parseFloat(a.nominal || a.total_harga || 0)
        const nomB = parseFloat(b.nominal || b.total_harga || 0)
        return sortOrder === 'asc' ? nomA - nomB : nomB - nomA
      }
      const dtA = `${a.tanggal || ''} ${a.jam || ''}`
      const dtB = `${b.tanggal || ''} ${b.jam || ''}`
      return sortOrder === 'asc' ? dtA.localeCompare(dtB) : dtB.localeCompare(dtA)
    })
  }, [expensesList, filterPeriodMode, selectedMonth, quickPreset, customStartDate, customEndDate, filterExpenseJenis, filterExpenseCategory, filterPos, searchQuery, sortKey, sortOrder])

  const expensesKpis = useMemo(() => {
    let opTotal = 0
    let rawTotal = 0
    let casbonTotal = 0
    let totalAll = 0

    filteredExpenses.forEach(item => {
      const nom = parseFloat(item.nominal || item.total_harga || 0)
      totalAll += nom
      const kat = String(item.kategori || '').toLowerCase()
      if (kat.includes('bahan baku')) rawTotal += nom
      else if (kat.includes('casbon')) casbonTotal += nom
      else opTotal += nom
    })

    return { opTotal, rawTotal, casbonTotal, totalAll }
  }, [filteredExpenses])

  // ==========================================
  // PAGINATION CONTROLLER
  // ==========================================
  const displayedCashflowRows = useMemo(() => {
    if (posViewMode === 'grouped') {
      return groupDailyPosCashflows(filteredCashflow)
    }
    return filteredCashflow
  }, [filteredCashflow, posViewMode])

  const currentActiveList = useMemo(() => {
    if (activeTab === 'cashflow') return displayedCashflowRows
    if (activeTab === 'carwash') return filteredCarwash
    if (activeTab === 'cafe') return filteredCafe
    if (activeTab === 'expenses') return filteredExpenses
    return []
  }, [activeTab, displayedCashflowRows, filteredCarwash, filteredCafe, filteredExpenses])

  const totalPages = useMemo(() => {
    if (pageSize === 0) return 1
    return Math.ceil(currentActiveList.length / pageSize) || 1
  }, [currentActiveList, pageSize])

  const paginatedList = useMemo(() => {
    if (pageSize === 0) return currentActiveList
    const start = (currentPage - 1) * pageSize
    return currentActiveList.slice(start, start + pageSize)
  }, [currentActiveList, currentPage, pageSize])

  useEffect(() => {
    setCurrentPage(1)
  }, [
    activeTab, 
    filterPeriodMode, 
    selectedMonth, 
    quickPreset, 
    customStartDate, 
    customEndDate, 
    searchQuery, 
    filterType, 
    filterPos, 
    filterCashflowJenis,
    filterCashflowKategori,
    filterExpenseJenis,
    filterExpenseCategory,
    filterCarwashPayment,
    filterCarwashStatus,
    filterCafeCategory,
    sortKey,
    sortOrder,
    pageSize,
    posViewMode
  ])

  // ==========================================
  // EXPORT CSV HANDLER
  // ==========================================
  const handleExportCSV = () => {
    const dateTag = filterPeriodMode === 'month' ? selectedMonth : 
                    filterPeriodMode === 'custom' ? `${customStartDate}_sd_${customEndDate}` : quickPreset
    const tenantSlug = (activeTenant?.nama || 'RelayPOS').replace(/[^a-zA-Z0-9_-]/g, '_')

    if (activeTab === 'cashflow') {
      const headers = [
        { label: 'ID Transaksi', key: 'id_cashflow' },
        { label: 'Tanggal', key: 'tanggal' },
        { label: 'Jenis', key: 'jenis' },
        { label: 'Kategori', key: 'kategori' },
        { label: 'Keterangan', key: 'keterangan_transaksi' },
        { label: 'POS Kas', key: 'pos' },
        { label: 'Pemasukan (Rp)', key: 'pemasukan' },
        { label: 'Pengeluaran (Rp)', key: 'pengeluaran' },
        { label: 'Waktu Input', key: 'created_at' }
      ]
      const csvStr = generateCSVString(headers, filteredCashflow)
      downloadCSV(csvStr, `Laporan_Cashflow_${tenantSlug}_${dateTag}`)
    } else if (activeTab === 'carwash') {
      const headers = [
        { label: 'ID Carwash', key: 'id_carwash' },
        { label: 'ID Struk', key: 'id_struk' },
        { label: 'Tanggal', key: 'tanggal' },
        { label: 'Jam', key: 'jam' },
        { label: 'Plat Nomor', key: 'plat_nomor' },
        { label: 'Tipe', key: 'tipe_kendaraan' },
        { label: 'Model', key: 'model' },
        { label: 'Layanan', key: 'layanan' },
        { label: 'Harga (Rp)', key: 'harga' },
        { label: 'Diskon (Rp)', key: 'diskon' },
        { label: 'Metode Bayar', key: 'metode_bayar' },
        { label: 'Status', key: 'status' }
      ]
      const csvStr = generateCSVString(headers, filteredCarwash)
      downloadCSV(csvStr, `Laporan_Carwash_${tenantSlug}_${dateTag}`)
    } else if (activeTab === 'cafe') {
      const headers = [
        { label: 'ID Detail', key: 'id_detail' },
        { label: 'ID Struk', key: 'id_struk' },
        { label: 'Tanggal', accessor: (r) => r.struk?.tanggal || '' },
        { label: 'Jam', accessor: (r) => r.struk?.jam || '' },
        { label: 'Kasir', accessor: (r) => r.struk?.kasir || '' },
        { label: 'Nama Menu', accessor: (r) => r.nama_menu || r.nama_item || '' },
        { label: 'Kategori', accessor: (r) => r.kategori || 'Menu' },
        { label: 'Qty', accessor: (r) => r.qty || r.jumlah || 1 },
        { label: 'Harga Satuan (Rp)', key: 'harga_satuan' },
        { label: 'Subtotal (Rp)', accessor: (r) => r.subtotal || r.total_harga || ((r.qty || r.jumlah || 1) * (r.harga_satuan || 0)) }
      ]
      const csvStr = generateCSVString(headers, filteredCafe)
      downloadCSV(csvStr, `Laporan_Cafe_${tenantSlug}_${dateTag}`)
    } else if (activeTab === 'expenses') {
      const headers = [
        { label: 'ID Pengeluaran', key: 'id_pengeluaran' },
        { label: 'Tanggal', key: 'tanggal' },
        { label: 'Jam', key: 'jam' },
        { label: 'Keterangan', accessor: (r) => r.nama_pengeluaran || r.keterangan || '' },
        { label: 'Jenis', key: 'jenis' },
        { label: 'Kategori', key: 'kategori' },
        { label: 'POS Kas', key: 'pos' },
        { label: 'Nominal (Rp)', accessor: (r) => r.nominal || r.total_harga || 0 }
      ]
      const csvStr = generateCSVString(headers, filteredExpenses)
      downloadCSV(csvStr, `Laporan_Pengeluaran_${tenantSlug}_${dateTag}`)
    }
  }

  // ==========================================
  // CRUD OPERATIONS
  // ==========================================
  
  // 1. Create Expense
  const handleSaveExpense = async (e) => {
    e.preventDefault()
    setError('')
    setSuccess('')

    const validation = validateExpenseForm(expenseForm, barangMasukList, isRestockDetail)
    if (!validation.isValid) return setError(validation.error)

    setSubmitting(true)
    try {
      const targetTenantId = activeTenant?.id || profile?.tenant_id
      const newCfId = generateUUID()
      const todayDate = new Date().toLocaleDateString('en-CA')
      const timestamp = new Date().toISOString()

      const payload = formatExpensePayload({
        form: expenseForm,
        barangMasukList,
        stokBahan,
        newCfId,
        todayDate,
        timestamp,
        isRestockDetail
      })

      const { error: rpcErr } = await supabase.rpc('fn_record_manual_cashflow', {
        p_tenant_id: targetTenantId,
        p_branch_id: profile?.branch_id || null,
        p_payload: {
          mode: 'EXPENSE',
          id_cashflow: payload.cashflow.id_cashflow,
          tanggal: payload.cashflow.tanggal,
          jenis: payload.cashflow.jenis,
          kategori: payload.cashflow.kategori,
          keterangan_transaksi: payload.cashflow.keterangan_transaksi,
          nominal: payload.cashflow.pengeluaran,
          pos: payload.cashflow.pos,
          karyawan_id: payload.cashflow.karyawan_id || null
        },
        p_items: payload.details || []
      })
      if (rpcErr) throw rpcErr

      // Save custom options if applicable
      saveCustomOption('jenis', expenseForm.jenis)
      saveCustomOption('kategori', expenseForm.kategori)

      setSuccess('Pengeluaran berhasil dicatat ke Cashflow & Buku Besar!')
      setExpenseForm({
        tanggal: new Date().toLocaleDateString('en-CA'),
        jenis: 'Pengeluaran Bersama',
        kategori: 'Listrik, Air & Utilitas',
        total_harga: '',
        keterangan: '',
        pos: 'SALDO CASH',
        karyawan: '',
        karyawan_id: ''
      })
      setIsCustomExpenseJenis(false)
      setIsCustomExpenseKategori(false)
      setIsRestockDetail(false)
      setBarangMasukList([])
      setShowExpenseModal(false)
      await fetchFinanceData()
      setTimeout(() => setSuccess(''), 3000)
    } catch (err) {
      console.error('Error saving expense:', err)
      setError(err.message || 'Gagal menyimpan pengeluaran.')
    } finally {
      setSubmitting(false)
    }
  }

  // 2. Create Income
  const handleSaveIncome = async (e) => {
    e.preventDefault()
    setError('')
    setSuccess('')

    const validation = validateIncomeForm(incomeForm)
    if (!validation.isValid) return setError(validation.error)

    setSubmitting(true)
    try {
      const targetTenantId = activeTenant?.id || profile?.tenant_id
      const newCfId = generateUUID()
      const todayDate = new Date().toLocaleDateString('en-CA')
      const timestamp = new Date().toISOString()

      const payload = formatIncomePayload({
        form: incomeForm,
        newCfId,
        todayDate,
        timestamp
      })

      const { error: rpcErr } = await supabase.rpc('fn_record_manual_cashflow', {
        p_tenant_id: targetTenantId,
        p_branch_id: profile?.branch_id || null,
        p_payload: {
          mode: 'INCOME',
          id_cashflow: payload.id_cashflow,
          tanggal: payload.tanggal,
          jenis: payload.jenis,
          kategori: payload.kategori,
          keterangan_transaksi: payload.keterangan_transaksi,
          nominal: payload.pemasukan,
          pos: payload.pos
        },
        p_items: []
      })
      if (rpcErr) throw rpcErr

      // Save custom options if applicable
      saveCustomOption('income_jenis', incomeForm.jenis)
      saveCustomOption('income_kategori', incomeForm.kategori)

      setSuccess('Pemasukan manual berhasil dicatat ke Cashflow & Buku Besar!')
      setIncomeForm({
        tanggal: new Date().toLocaleDateString('en-CA'),
        nominal: '',
        keterangan: '',
        jenis: 'Pemasukan',
        kategori: 'Pemasukan Lain-lain',
        pos: 'SALDO CASH'
      })
      setIsCustomIncomeJenis(false)
      setIsCustomIncomeKategori(false)
      setShowIncomeModal(false)
      await fetchFinanceData()
      setTimeout(() => setSuccess(''), 3000)
    } catch (err) {
      console.error('Error saving income:', err)
      setError(err.message || 'Gagal menyimpan pemasukan.')
    } finally {
      setSubmitting(false)
    }
  }

  // 2B. Process Pindah Saldo (Transfer Antar Rekening/Kas)
  const handleSaveTransfer = async (e) => {
    e.preventDefault()
    setError('')
    setSuccess('')

    const nom = parseFloat(transferForm.nominal)
    if (isNaN(nom) || nom <= 0) {
      return setError('Nominal perpindahan saldo harus lebih besar dari 0.')
    }
    if (transferForm.pos_asal === transferForm.pos_tujuan) {
      return setError('Pos asal dan Pos tujuan tidak boleh sama.')
    }

    setSubmitting(true)
    try {
      const targetTenantId = activeTenant?.id || profile?.tenant_id
      const ket = transferForm.keterangan?.trim() || `Pindah Saldo dari ${transferForm.pos_asal} ke ${transferForm.pos_tujuan}`

      const { error: rpcErr } = await supabase.rpc('fn_record_manual_cashflow', {
        p_tenant_id: targetTenantId,
        p_branch_id: profile?.branch_id || null,
        p_payload: {
          mode: 'TRANSFER',
          tanggal: transferForm.tanggal || new Date().toLocaleDateString('en-CA'),
          pos_asal: transferForm.pos_asal,
          pos_tujuan: transferForm.pos_tujuan,
          nominal: nom,
          keterangan_transaksi: ket
        },
        p_items: []
      })
      if (rpcErr) throw rpcErr

      setSuccess(`Berhasil memindahkan saldo sebesar ${formatRupiah(nom)} dari ${transferForm.pos_asal} ke ${transferForm.pos_tujuan}!`)
      setShowTransferModal(false)
      setTransferForm({
        tanggal: new Date().toLocaleDateString('en-CA'),
        pos_asal: 'SALDO CASH',
        pos_tujuan: 'SALDO REKENING Y',
        nominal: '',
        keterangan: ''
      })
      await fetchFinanceData()
      setTimeout(() => setSuccess(''), 4000)
    } catch (err) {
      console.error('Error transferring balance:', err)
      setError(err.message || 'Gagal memproses pindah saldo.')
    } finally {
      setSubmitting(false)
    }
  }

  const isUuid = (val) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val)

  // 3. Open Edit Modal
  const handleOpenEdit = (item, type) => {
    if (!canDeleteFinance) {
      setError('Akses ditolak: Role Anda tidak memiliki izin untuk mengedit atau menghapus transaksi buku kas.')
      return
    }
    setEditingItem(item)
    if (type === 'cashflow') {
      setEditForm({
        table: 'cashflow',
        id: item.id || item.id_cashflow,
        tanggal: item.tanggal || '',
        jam: '',
        keterangan: item.keterangan_transaksi || '',
        jenis: item.jenis || '',
        kategori: item.kategori || '',
        pos: item.pos || 'SALDO CASH',
        pemasukan: parseFloat(item.pemasukan) || 0,
        pengeluaran: parseFloat(item.pengeluaran) || 0
      })
    } else if (type === 'carwash') {
      setEditForm({
        table: 'carwash',
        id: item.id,
        tanggal: item.tanggal || '',
        jam: item.jam || '',
        keterangan: `${item.plat_nomor || item.plat || ''} - ${item.model || ''}`,
        plat_nomor: item.plat_nomor || item.plat || '',
        model: item.model || 'Mobil',
        layanan: item.layanan || item.paket || '',
        harga: parseFloat(item.harga) || 0,
        diskon: parseFloat(item.diskon) || 0,
        metode_bayar: item.metode_bayar || item.metode || 'CASH',
        status: item.status || 'Selesai'
      })
    } else if (type === 'cafe') {
      setEditForm({
        table: 'cafe',
        id: item.id || item.id_detail,
        tanggal: item.struk?.tanggal || item.tanggal || '',
        jam: item.struk?.jam || item.jam || '',
        nama_item: item.nama_item || item.nama_menu || '',
        kategori: item.kategori || '',
        jumlah: item.jumlah || item.qty || 1,
        harga_satuan: item.harga_satuan || 0,
        total_harga: item.total_harga || item.subtotal || 0,
        diskon: item.diskon || 0
      })
    } else if (type === 'expenses') {
      setEditForm({
        table: 'pengeluaran',
        id: item.id || item.id_pengeluaran,
        tanggal: item.tanggal || '',
        jam: item.jam || '',
        keterangan: item.nama_pengeluaran || item.keterangan || '',
        jenis: item.jenis || 'pengeluaran Cafe',
        kategori: item.kategori || 'Operasional',
        pos: item.pos || 'SALDO CASH',
        nominal: parseFloat(item.nominal || item.total_harga || 0)
      })
    }
    setShowEditModal(true)
  }

  // 4. Submit Edit Modal
  const handleSaveEdit = async (e) => {
    e.preventDefault()
    setError('')
    setSuccess('')
    setSubmitting(true)
    try {
      const targetTenantId = activeTenant?.id || profile?.tenant_id
      if (editForm.table === 'cashflow') {
        const validation = validateEditCashflowForm({
          keterangan_transaksi: editForm.keterangan,
          pemasukan: editForm.pemasukan,
          pengeluaran: editForm.pengeluaran
        })
        if (!validation.isValid) throw new Error(validation.error)

        const { error: rpcErr } = await supabase.rpc('fn_mutate_manual_cashflow', {
          p_action: 'UPDATE',
          p_tenant_id: targetTenantId,
          p_cashflow_id: editForm.id,
          p_payload: {
            tanggal: editForm.tanggal,
            keterangan_transaksi: editForm.keterangan,
            jenis: editForm.jenis,
            kategori: editForm.kategori,
            pos: editForm.pos,
            pemasukan: parseFloat(editForm.pemasukan) || 0,
            pengeluaran: parseFloat(editForm.pengeluaran) || 0
          }
        })
        if (rpcErr) throw rpcErr
      } else if (editForm.table === 'carwash') {
        let upd = supabase
          .from('carwash')
          .update({
            tanggal: editForm.tanggal,
            jam: editForm.jam,
            plat: editForm.plat_nomor,
            model: editForm.model,
            paket: editForm.layanan,
            harga: parseFloat(editForm.harga) || 0,
            status: editForm.status
          })
          .eq('id', editForm.id)
        if (targetTenantId && typeof upd.eq === 'function') upd = upd.eq('tenant_id', targetTenantId)
        const { error: updErr } = await upd
        if (updErr) throw updErr
      } else if (editForm.table === 'cafe') {
        const qtyVal = parseFloat(editForm.jumlah) || 1
        const totalVal = parseFloat(editForm.total_harga) || 0
        let upd = supabase
          .from('cafe')
          .update({
            nama_menu: editForm.nama_item,
            qty: qtyVal,
            harga_satuan: parseFloat(editForm.harga_satuan) || 0,
            subtotal: totalVal
          })
          .eq(isUuid(editForm.id) ? 'id' : 'id_detail', editForm.id)
        if (targetTenantId && typeof upd.eq === 'function') upd = upd.eq('tenant_id', targetTenantId)
        const { error: updErr } = await upd
        if (updErr) throw updErr
      } else if (editForm.table === 'pengeluaran') {
        let upd = supabase
          .from('pengeluaran')
          .update({
            tanggal: editForm.tanggal,
            jam: editForm.jam,
            nama_pengeluaran: editForm.keterangan,
            jenis: editForm.jenis,
            kategori: editForm.kategori,
            pos: editForm.pos,
            nominal: parseFloat(editForm.nominal) || 0
          })
          .eq(isUuid(editForm.id) ? 'id' : 'id_pengeluaran', editForm.id)
        if (targetTenantId && typeof upd.eq === 'function') upd = upd.eq('tenant_id', targetTenantId)
        const { error: updErr } = await upd
        if (updErr) throw updErr
      }

      setSuccess('Data transaksi berhasil diperbarui!')
      setShowEditModal(false)
      await fetchFinanceData()
      setTimeout(() => setSuccess(''), 3000)
    } catch (err) {
      console.error('Error updating transaction:', err)
      setError(err.message || 'Gagal memperbarui transaksi.')
    } finally {
      setSubmitting(false)
    }
  }

  // 5. Delete Action
  const handleDeleteItem = async (item, type) => {
    if (!canDeleteFinance) {
      setError('Akses ditolak: Role Anda tidak memiliki izin untuk menghapus transaksi buku kas.')
      return
    }
    const label = type === 'cashflow' ? item.keterangan_transaksi :
                  type === 'carwash' ? `${item.plat_nomor || item.plat || ''} (${item.layanan || item.paket || ''})` :
                  type === 'cafe' ? `${item.nama_item || item.nama_menu} (ID: ${item.id_detail || item.id})` :
                  (item.nama_pengeluaran || item.keterangan)

    const confirmed = await showConfirm(`Apakah Anda yakin ingin menghapus data: "${label}"?`, `Hapus Data ${type.toUpperCase()}`)
    if (!confirmed) return

    setLoading(true)
    setError('')
    setSuccess('')
    try {
      const targetTenantId = activeTenant?.id || profile?.tenant_id
      if (type === 'cashflow') {
        const cfKey = item.id || item.id_cashflow
        const { error: rpcErr } = await supabase.rpc('fn_mutate_manual_cashflow', {
          p_action: 'DELETE',
          p_tenant_id: targetTenantId,
          p_cashflow_id: cfKey,
          p_payload: {}
        })
        if (rpcErr) throw rpcErr
      } else if (type === 'carwash') {
        let delQ = supabase.from('carwash').delete().eq('id', item.id)
        if (targetTenantId && typeof delQ.eq === 'function') delQ = delQ.eq('tenant_id', targetTenantId)
        const { error: delErr } = await delQ
        if (delErr) throw delErr
      } else if (type === 'cafe') {
        const cafeKey = item.id || item.id_detail
        let delQ = supabase
          .from('cafe')
          .delete()
          .eq(isUuid(item.id) ? 'id' : 'id_detail', cafeKey)
        if (targetTenantId && typeof delQ.eq === 'function') delQ = delQ.eq('tenant_id', targetTenantId)
        const { error: delErr } = await delQ
        if (delErr) throw delErr
      } else if (type === 'expenses') {
        const expKey = item.id || item.id_pengeluaran
        let delQ = supabase
          .from('pengeluaran')
          .delete()
          .eq(isUuid(item.id) ? 'id' : 'id_pengeluaran', expKey)
        if (targetTenantId && typeof delQ.eq === 'function') delQ = delQ.eq('tenant_id', targetTenantId)
        const { error: delErr } = await delQ
        if (delErr) throw delErr
      }

      setSuccess('Data berhasil dihapus!')
      await fetchFinanceData()
      setTimeout(() => setSuccess(''), 3000)
    } catch (err) {
      console.error('Error deleting item:', err)
      setError(err.message || 'Gagal menghapus data.')
    } finally {
      setLoading(false)
    }
  }

  // Stock Material Helpers
  const addBarangMasukItem = () => {
    const first = stokBahan[0]
    const defaultBahan = first ? (first.id || first.id_bahan_baku || '') : ''
    const defaultSatuan = first?.satuan || 'Gram'
    setBarangMasukList(prev => [
      ...prev,
      { id_bahan_baku: defaultBahan, jumlah: '', harga_satuan: '', satuan: defaultSatuan }
    ])
  }
  const removeBarangMasukItem = (index) => {
    setBarangMasukList(prev => prev.filter((_, i) => i !== index))
  }
  const updateBarangMasukItem = (index, field, value) => {
    setBarangMasukList(prev => 
      prev.map((item, i) => {
        if (i === index) {
          const updated = { ...item, [field]: value }
          if (field === 'id_bahan_baku') {
            const match = stokBahan.find(
              b => b.id === value || b.id_bahan_baku === value || b.nama_bahan === value || b.nama_produk === value
            )
            if (match) updated.satuan = match.satuan
          }
          return updated
        }
        return item
      })
    )
  }

  useEffect(() => {
    if ((isRestockDetail || expenseForm.kategori === EXPENSE_CATEGORIES.BAHAN_BAKU) && barangMasukList.length > 0) {
      const computedTotal = barangMasukList.reduce((sum, item) => sum + ((parseFloat(item.jumlah) || 0) * (parseFloat(item.harga_satuan) || 0)), 0)
      setExpenseForm(prev => ({ ...prev, total_harga: computedTotal > 0 ? computedTotal : '' }))
    }
  }, [barangMasukList, expenseForm.kategori, isRestockDetail])

  return (
    <div className="p-4 md:p-6 pb-24 md:pb-8 space-y-6 max-w-7xl mx-auto">
      {/* Top Header */}
      <div className="flex justify-between items-center flex-wrap gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-foreground flex items-center gap-3">
            <DollarSign size={28} className="text-primary" />
            Monitoring Keuangan
          </h1>
          <p className="text-muted text-xs md:text-sm mt-0.5">
            Pusat pengelolaan cashflow, log carwash, log cafe, pengeluaran & ekspor data
          </p>
        </div>
        <div className="flex gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={() => { setRefreshing(true); fetchFinanceData(); }}
            disabled={loading || refreshing}
            className="min-h-[44px] flex items-center gap-1.5 px-3.5 py-2 bg-subsurface hover:bg-surface-hover text-foreground rounded-xl text-xs font-bold border border-border transition-all cursor-pointer"
            title="Refresh Data"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin text-primary' : ''} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setShowIncomeModal(true)}
            className="min-h-[44px] flex items-center gap-1.5 px-4 py-2 bg-primary hover:bg-primary-hover text-primary-foreground font-bold rounded-xl shadow-sm transition-all text-xs active:scale-[0.98] cursor-pointer"
          >
            <Plus size={15} />
            <span>Pemasukan</span>
          </button>
          <button
            type="button"
            onClick={() => setShowExpenseModal(true)}
            className="min-h-[44px] flex items-center gap-1.5 px-4 py-2 bg-destructive-solid hover:opacity-90 text-white font-bold rounded-xl shadow-sm transition-all text-xs active:scale-[0.98] cursor-pointer"
          >
            <Minus size={15} />
            <span>Pengeluaran</span>
          </button>
          <button
            type="button"
            onClick={() => setShowTransferModal(true)}
            className="min-h-[44px] flex items-center gap-1.5 px-4 py-2 bg-surface hover:bg-surface-hover text-foreground font-bold rounded-xl border border-border-hover shadow-xs transition-all text-xs active:scale-[0.98] cursor-pointer"
          >
            <ArrowLeftRight size={14} className="text-warning" />
            <span>Pindah Saldo</span>
          </button>
          {canWithdrawOwnerPrive && (
            <button
              type="button"
              onClick={() => setShowWithdrawalModal(true)}
              className="min-h-[44px] flex items-center gap-1.5 px-4 py-2 bg-ink hover:opacity-90 text-ink-foreground font-bold rounded-xl shadow-sm transition-all text-xs active:scale-[0.98] cursor-pointer"
              title="Tarik Prive Pemilik / Dividen tanpa merusak EBITDA"
            >
              <Wallet size={14} />
              <span>Tarik Prive Owner</span>
            </button>
          )}
        </div>
      </div>

      {/* Alert Notices */}
      {success && (
        <div className="p-3.5 rounded-xl bg-primary/10 border border-success/30 text-primary text-xs flex items-center gap-2.5 animate-fade-in">
          <CheckCircle size={16} />
          <span>{success}</span>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-xl bg-destructive-bg border border-destructive/30 text-destructive text-xs flex items-center gap-2.5 animate-fade-in">
          <AlertCircle size={16} />
          <span>{error}</span>
        </div>
      )}

      {/* Global Net Balance Summary Cards */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs text-muted px-1">
          <span className="font-bold uppercase tracking-wider text-[11px] text-muted">Ringkasan Finansial Akumulatif (Sepanjang Waktu)</span>
          <span className="text-[11px] text-muted-dark">Total riil sistem sejak awal operasional</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <div className="bg-surface border border-border p-4.5 rounded-2xl hover:border-border-hover transition-colors">
            <p className="text-muted-dark text-[11px] font-semibold uppercase tracking-wider">Total Kas Bersih (All-time)</p>
            <h3 className={`text-2xl font-black mt-1.5 ${allTimeSummary.totalBalance >= 0 ? 'text-primary' : 'text-destructive'}`}>
              {formatRupiah(allTimeSummary.totalBalance)}
            </h3>
            <span className="text-[11px] text-muted-dark mt-1 block">Net akumulasi seluruh pemasukan riil - pengeluaran riil</span>
          </div>
          <div className="bg-surface border border-border p-4.5 rounded-2xl hover:border-border-hover transition-colors">
            <div className="flex justify-between items-center">
              <p className="text-muted-dark text-[11px] font-semibold uppercase tracking-wider">Total Pemasukan Riil (All-time)</p>
              <ArrowUpRight size={16} className="text-primary" />
            </div>
            <h3 className="text-2xl font-bold text-foreground mt-1.5">{formatRupiah(allTimeSummary.totalIncome)}</h3>
            <span className="text-[11px] text-muted-dark mt-1 block">Akumulasi struk lunas & kas masuk (di luar pindah saldo)</span>
          </div>
          <div className="bg-surface border border-border p-4.5 rounded-2xl hover:border-border-hover transition-colors">
            <div className="flex justify-between items-center">
              <p className="text-muted-dark text-[11px] font-semibold uppercase tracking-wider">Total Pengeluaran Riil (All-time)</p>
              <ArrowDownRight size={16} className="text-destructive" />
            </div>
            <h3 className="text-2xl font-bold text-foreground mt-1.5">{formatRupiah(allTimeSummary.totalExpense)}</h3>
            <span className="text-[11px] text-muted-dark mt-1 block">Akumulasi beban operasional riil (di luar pindah saldo)</span>
          </div>
        </div>
      </div>

      {/* Real-Time Wallet Balances Cards (Laci Cash, Mandiri Utama, Mandiri Ops, Rekening R & Akun Tambahan) */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted px-1">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="font-bold uppercase tracking-wider text-[11px] text-muted">Posisi Saldo Riil per Dompet / Rekening</span>
            <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-primary-soft text-primary-soft-foreground border border-primary/30 whitespace-nowrap shrink-0">REAL-TIME</span>
          </div>
          <span className="text-[11px] text-muted-dark">Saldo fisik kasir & mutasi perbankan terintegrasi</span>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {dynamicPosAccounts.map((acc, idx) => {
            const isCash = acc.type === 'CASH' || acc.tipe === 'CASH' || (acc.pos && (acc.pos.toUpperCase().includes('CASH') || acc.pos.toUpperCase().includes('KAS')))
            const isQris = acc.type === 'QRIS' || acc.tipe === 'QRIS' || (acc.pos && acc.pos.toUpperCase().includes('QRIS'))
            const bal = acc.currentBalance ?? (parseFloat(acc.balance) || 0)
            const shortBadge = isCash ? 'CASH' : isQris ? 'QRIS' : (acc.type || acc.tipe || 'BANK')
            return (
              <div key={acc.pos || acc.id || idx} className="bg-surface border border-border p-3.5 rounded-xl flex items-center justify-between hover:border-border-hover transition-colors">
                <div className="min-w-0 pr-2">
                  <span className="text-muted-dark text-[11px] font-bold uppercase tracking-wider block truncate" title={acc.label || acc.pos}>
                    {acc.label || acc.pos}
                  </span>
                  <h4 className={`text-base md:text-lg font-black mt-0.5 truncate ${bal >= 0 ? (isCash ? 'text-foreground' : isQris ? 'text-warning' : 'text-primary') : 'text-destructive'}`}>
                    {formatRupiah(bal)}
                  </h4>
                </div>
                <div className={`px-2 py-1 h-7 rounded-lg flex items-center justify-center font-bold text-[11px] tracking-wider shrink-0 ${
                  isCash ? 'bg-subsurface text-foreground' : isQris ? 'bg-warning-bg text-warning border border-warning/30' : 'bg-primary-soft text-primary-soft-foreground border border-primary/30'
                }`}>
                  {shortBadge}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* Universal Flexible Filter Panel */}
      <div className="bg-surface border border-border p-4 md:p-5 rounded-2xl space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Calendar size={18} className="text-primary" />
            <span className="text-xs font-bold text-foreground uppercase tracking-wider">Filter Rentang Waktu:</span>
            <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded bg-primary-soft text-primary-soft-foreground border border-primary/30">
              {activePeriodLabel}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex bg-subsurface p-1 rounded-xl border border-border">
              <button
                onClick={() => setFilterPeriodMode('month')}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                  filterPeriodMode === 'month' ? 'bg-primary text-primary-foreground font-bold shadow-sm' : 'text-muted hover:text-foreground'
                }`}
              >
                Pilih Bulan
              </button>
              <button
                onClick={() => setFilterPeriodMode('quick')}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                  filterPeriodMode === 'quick' ? 'bg-primary text-primary-foreground font-bold shadow-sm' : 'text-muted hover:text-foreground'
                }`}
              >
                Preset Cepat
              </button>
              <button
                onClick={() => setFilterPeriodMode('custom')}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                  filterPeriodMode === 'custom' ? 'bg-primary text-primary-foreground font-bold shadow-sm' : 'text-muted hover:text-foreground'
                }`}
              >
                Kustom Tanggal
              </button>
            </div>
          </div>
        </div>

        {/* Dynamic Period Inputs */}
        <div className="flex flex-wrap items-center gap-3">
          {filterPeriodMode === 'month' && (
            <div className="flex items-center gap-2">
              <label className="text-xs text-muted font-semibold">Bulan:</label>
              <CustomSelect
                value={selectedMonth}
                onChange={(val) => setSelectedMonth(val)}
                options={monthOptions}
                size="xs"
                variant="blue"
                className="w-48"
              />
            </div>
          )}

          {filterPeriodMode === 'quick' && (
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'today', label: 'Hari Ini' },
                { id: 'yesterday', label: 'Kemarin' },
                { id: '7days', label: '7 Hari Terakhir' },
                { id: 'this_month', label: 'Bulan Ini' },
                { id: 'all', label: 'Semua Waktu' }
              ].map(p => (
                <button
                  key={p.id}
                  onClick={() => setQuickPreset(p.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                    quickPreset === p.id ? 'bg-subsurface text-foreground border border-primary/30' : 'bg-subsurface text-muted hover:text-foreground border border-border'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}

          {filterPeriodMode === 'custom' && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-xs text-muted">
                <span>Dari:</span>
                <input
                  type="date"
                  aria-label="Tanggal mulai filter"
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(e.target.value)}
                  className="min-h-[44px] bg-subsurface border border-border-hover rounded-xl px-3 py-1.5 text-foreground text-base"
                />
              </div>
              <div className="flex items-center gap-1.5 text-xs text-muted">
                <span>Sampai:</span>
                <input
                  type="date"
                  aria-label="Tanggal akhir filter"
                  value={customEndDate}
                  onChange={(e) => setCustomEndDate(e.target.value)}
                  className="min-h-[44px] bg-subsurface border border-border-hover rounded-xl px-3 py-1.5 text-foreground text-base"
                />
              </div>
            </div>
          )}

          {/* Search Bar */}
          <div className="flex-1 min-w-[200px] relative ml-auto">
            <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-dark pointer-events-none" />
            <input
              type="text"
              aria-label="Cari keterangan, menu, plat nomor, kategori"
              placeholder="Cari keterangan, menu, plat nomor, kategori..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full min-h-[44px] bg-subsurface border border-border-hover rounded-xl pl-10 pr-10 py-2 text-base text-foreground placeholder:text-muted-dark focus:outline-none focus:border-ring"
            />
            {searchQuery && (
              <button type="button" aria-label="Hapus pencarian" onClick={() => setSearchQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-full text-muted-dark hover:text-foreground cursor-pointer">
                <X size={15} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Dynamic Main Tabs Navigation based on Tenant Capabilities */}
      <div className="flex border-b border-border gap-2 overflow-x-auto pb-1">
        {[
          { id: 'cashflow', label: '1. Arus Kas (Cashflow)', icon: DollarSign, count: filteredCashflow.length, visible: true },
          { id: 'carwash', label: '2. Log Carwash', icon: Car, count: filteredCarwash.length, visible: features.hasCarwash },
          { id: 'cafe', label: '3. Log Cafe (F&B)', icon: Coffee, count: filteredCafe.length, visible: features.hasCafe },
          { id: 'expenses', label: '4. Pengeluaran (Expenses)', icon: Receipt, count: filteredExpenses.length, visible: true },
          { id: 'bank_inbox', label: '5. Inbox Mutasi Bank', icon: Mail, count: pendingBankDraftsCount, visible: canManageBankIntegration }
        ].filter(t => t.visible).map(tab => {
          const Icon = tab.icon
          const isActive = activeTab === tab.id
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-3 font-bold text-xs md:text-sm border-b-2 transition-all whitespace-nowrap ${
                isActive 
                  ? 'border-success/30 text-primary bg-primary/5' 
                  : 'border-transparent text-muted hover:text-foreground hover:bg-surface-hover'
              }`}
            >
              <Icon size={16} />
              <span>{tab.label}</span>
              <span className={`text-[11px] px-2 py-0.5 rounded-full font-mono font-bold ${
                isActive ? 'bg-primary text-primary-foreground' : 'bg-subsurface text-muted'
              }`}>
                {tab.count}
              </span>
            </button>
          )
        })}
      </div>

      {/* TAB CONTENT 1: CASHFLOW */}
      {activeTab === 'cashflow' && (
        <div className="space-y-6 animate-fade-in">
          {/* Mini KPI Bar */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="p-3 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Pemasukan Periode</span>
              <p className="text-sm md:text-base font-black font-mono tabular-nums text-primary mt-1">{formatRupiah(cashflowKpis.totalInc)}</p>
            </div>
            <div className="p-3 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Pengeluaran Periode</span>
              <p className="text-sm md:text-base font-black font-mono tabular-nums text-destructive mt-1">{formatRupiah(cashflowKpis.totalExp)}</p>
            </div>
            {cashflowKpis.pocketNets.map((pk) => (
              <div key={pk.id} className="p-3 rounded-xl bg-subsurface border border-border">
                <span className="text-[11px] text-muted-dark font-bold uppercase block truncate" title={`Net ${pk.label}`}>
                  Net {pk.label}
                </span>
                <p
                  className={`text-sm md:text-base font-black font-mono tabular-nums mt-1 ${
                    pk.net < 0 ? 'text-destructive' : pk.type === 'CASH' ? 'text-foreground' : 'text-primary'
                  }`}
                >
                  {formatRupiah(pk.net)}
                </p>
              </div>
            ))}
          </div>

          {/* Cashflow Table Section */}
          <div className="bg-surface border border-border p-5 rounded-2xl space-y-4">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-foreground">Log Transaksi Cashflow</h3>
                
                {/* Specific Filters: Arus */}
                <CustomSelect
                  value={filterType}
                  onChange={(val) => setFilterType(val)}
                  options={[
                    { value: 'all', label: 'Semua Arus' },
                    { value: 'pemasukan', label: 'Pemasukan Murni (+)' },
                    { value: 'pengeluaran', label: 'Pengeluaran Murni (-)' },
                    { value: 'pindah', label: 'Pindah Saldo (Mutasi)' }
                  ]}
                  size="xs"
                  variant="emerald"
                />

                {/* Specific Filters: Jenis */}
                <CustomSelect
                  value={filterCashflowJenis}
                  onChange={(val) => handleFilterCashflowJenisChange(val)}
                  options={[
                    { value: 'all', label: 'Semua Jenis' },
                    ...cashflowJenisList.map(j => ({ value: j, label: j }))
                  ]}
                  searchable={cashflowJenisList.length > 5}
                  size="xs"
                  variant="emerald"
                />

                {/* Specific Filters: Kategori (Terkunci sesuai jenis yang dipilih) */}
                <CustomSelect
                  value={filterCashflowKategori}
                  onChange={(val) => setFilterCashflowKategori(val)}
                  options={[
                    { value: 'all', label: `Semua Kategori ${filterCashflowJenis !== 'all' ? `(${filterCashflowJenis})` : ''}` },
                    ...cashflowFilteredKategoriOptions.map(k => ({ value: k, label: k }))
                  ]}
                  searchable={cashflowFilteredKategoriOptions.length > 5}
                  size="xs"
                  variant="emerald"
                />

                {/* Specific Filters: POS Kas */}
                <CustomSelect
                  value={filterPos}
                  onChange={(val) => setFilterPos(val)}
                  options={[
                    { value: 'all', label: 'Semua POS Kas' },
                    ...posOptions.map(p => ({ value: p, label: p }))
                  ]}
                  size="xs"
                  variant="emerald"
                />

                {/* Reset filter button if active */}
                {(filterType !== 'all' || filterCashflowJenis !== 'all' || filterCashflowKategori !== 'all' || filterPos !== 'all' || searchQuery !== '' || sortKey !== 'tanggal' || sortOrder !== 'desc') && (
                  <button
                    onClick={handleResetFilters}
                    className="flex items-center gap-1 text-[11px] text-warning hover:text-warning font-bold px-2 py-1 rounded bg-warning-bg border border-warning/30 transition-colors"
                    title="Reset Filter Tabel"
                  >
                    <RotateCcw size={12} />
                    Reset
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="inline-flex items-center rounded-xl bg-subsurface border border-border p-0.5" role="group" aria-label="Mode tampilan penjualan POS">
                  <button
                    type="button"
                    onClick={() => setPosViewMode('grouped')}
                    className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                      posViewMode === 'grouped' ? 'bg-primary text-primary-foreground shadow-xs' : 'text-muted hover:text-foreground'
                    }`}
                  >
                    <Layers size={13} />
                    <span>Ringkas POS</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPosViewMode('detail')}
                    className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                      posViewMode === 'detail' ? 'bg-primary text-primary-foreground shadow-xs' : 'text-muted hover:text-foreground'
                    }`}
                  >
                    <List size={13} />
                    <span>Detail Semua Struk</span>
                  </button>
                </div>

                <button
                  onClick={handleExportCSV}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-subsurface hover:bg-surface-hover text-foreground rounded-xl text-xs font-bold border border-border transition-colors"
                >
                  <Download size={14} className="text-primary" />
                  Unduh CSV
                </button>
              </div>
            </div>

            {/* Mobile Card-List (< 768px) */}
            <div className="md:hidden space-y-2.5">
              {paginatedList.length === 0 ? (
                <div className="py-8 px-4 text-center text-muted bg-subsurface rounded-xl border border-border">
                  <DollarSign size={28} className="mx-auto text-muted-dark mb-2 opacity-60" />
                  <p className="font-bold text-sm text-foreground">Tidak ada log cashflow pada periode ini ({activePeriodLabel})</p>
                  <button
                    type="button"
                    onClick={() => { setFilterPeriodMode('quick'); setQuickPreset('all'); }}
                    className="mt-3 min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary-soft text-primary-soft-foreground border border-primary/30 text-xs font-bold transition-all cursor-pointer"
                  >
                    Tampilkan Semua Waktu ({cashflowList.length} Transaksi)
                  </button>
                </div>
              ) : (
                paginatedList.map(item => {
                  if (item.isPosSummaryGroup) {
                    const isExpanded = Boolean(expandedPosGroups[item.groupKey])
                    return (
                      <div key={`mob-${item.id_cashflow}`} className="bg-subsurface border border-border rounded-xl p-3.5 space-y-2">
                        <button
                          type="button"
                          onClick={() => togglePosGroup(item.groupKey)}
                          aria-expanded={isExpanded}
                          className="w-full text-left flex items-start justify-between gap-2 cursor-pointer"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] font-mono text-muted">{item.tanggal}</span>
                              <span className="px-2 py-0.5 rounded text-[11px] font-bold uppercase bg-primary-soft text-primary-soft-foreground border border-primary/30">
                                Ringkas POS ({item.txCount} struk)
                              </span>
                            </div>
                            <p className="text-sm font-bold text-foreground leading-snug flex items-center gap-1.5">
                              {isExpanded ? <ChevronDown size={14} className="text-primary shrink-0" /> : <ChevronRight size={14} className="text-muted shrink-0" />}
                              <span>Penjualan POS Harian</span>
                            </p>
                          </div>
                          <span className="font-mono tabular-nums font-bold text-sm whitespace-nowrap shrink-0 text-primary">
                            + {formatRupiah(item.pemasukan)}
                          </span>
                        </button>
                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-border">
                          <span className="px-2 py-0.5 rounded font-mono text-[11px] text-muted bg-surface border border-border">
                            {item.pos}
                          </span>
                          <button
                            type="button"
                            onClick={() => togglePosGroup(item.groupKey)}
                            className="text-xs font-bold text-primary hover:underline cursor-pointer"
                          >
                            {isExpanded ? 'Tutup Rincian' : `Lihat ${item.txCount} Struk`}
                          </button>
                        </div>
                        {isExpanded && (
                          <div className="pt-2 border-t border-border space-y-2">
                            {item.items.map(sub => (
                              <div key={`mob-sub-${sub.id_cashflow || sub.id}`} className="bg-surface border border-border rounded-lg p-2.5 flex items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-foreground truncate">{sub.keterangan_transaksi}</p>
                                  <span className="text-[11px] font-mono tabular-nums text-primary font-bold">+ {formatRupiah(sub.pemasukan)}</span>
                                </div>
                                {canDeleteFinance && (
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button type="button" onClick={() => handleOpenEdit(sub, 'cashflow')} className="p-1.5 rounded-lg bg-subsurface border border-border text-muted hover:text-primary cursor-pointer" title="Edit Transaksi"><Edit2 size={14} /></button>
                                    <button type="button" onClick={() => handleDeleteItem(sub, 'cashflow')} className="p-1.5 rounded-lg bg-subsurface border border-border text-muted hover:text-destructive cursor-pointer" title="Hapus Transaksi"><Trash2 size={14} /></button>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  }
                  const isPindah = isPindahSaldo(item)
                  const isInc = parseFloat(item.pemasukan || 0) > 0
                  const nominal = isInc ? item.pemasukan : item.pengeluaran
                  return (
                    <div key={`mob-${item.id_cashflow}`} className="bg-subsurface border border-border rounded-xl p-3.5 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-mono text-muted">{item.tanggal}</span>
                            {isPindah ? (
                              <span className="px-2 py-0.5 rounded text-[11px] font-bold uppercase bg-primary-soft text-primary-soft-foreground border border-primary/30">
                                Pindah Saldo
                              </span>
                            ) : (
                              <span className={`px-2 py-0.5 rounded text-[11px] font-bold uppercase ${isInc ? 'bg-primary-soft text-primary-soft-foreground' : 'bg-destructive-bg text-destructive'}`}>
                                {item.jenis || (isInc ? 'Pemasukan' : 'Pengeluaran')}
                              </span>
                            )}
                          </div>
                          <p className="text-sm font-bold text-foreground leading-snug">{item.keterangan_transaksi}</p>
                        </div>
                        <span className={`font-mono tabular-nums font-bold text-sm whitespace-nowrap shrink-0 ${isPindah ? 'text-primary' : (isInc ? 'text-primary' : 'text-destructive')}`}>
                          {isInc ? '+' : '-'} {formatRupiah(nominal)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-border">
                        <span className="px-2 py-0.5 rounded font-mono text-[11px] text-muted bg-surface border border-border">
                          {item.pos}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {canDeleteFinance && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(item, 'cashflow')}
                                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-surface border border-border text-muted hover:text-primary transition-colors cursor-pointer"
                                title="Edit Transaksi"
                                aria-label="Edit Transaksi"
                              >
                                <Edit2 size={16} />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteItem(item, 'cashflow')}
                                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-surface border border-border text-muted hover:text-destructive transition-colors cursor-pointer"
                                title="Hapus Transaksi"
                                aria-label="Hapus Transaksi"
                              >
                                <Trash2 size={16} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })
              )}
            </div>

            {/* Desktop Table (>= 768px) */}
            <div className="hidden md:block">
            <TableContainer>
              <Table>
                <thead>
                  <tr className="bg-subsurface/90 border-b border-border text-muted font-bold uppercase text-[11px] sm:text-xs">
                    <th 
                      className="p-3 cursor-pointer select-none hover:bg-surface-hover transition-colors group"
                      onClick={() => handleSortToggle('tanggal')}
                      title="Klik untuk mengurutkan tanggal (menaik/menurun)"
                    >
                      <div className="flex items-center gap-1.5">
                        <span>Tanggal</span>
                        {sortKey === 'tanggal' ? (
                          sortOrder === 'desc' ? (
                            <ArrowDown size={14} className="text-primary" />
                          ) : (
                            <ArrowUp size={14} className="text-primary" />
                          )
                        ) : (
                          <ArrowUpDown size={14} className="text-muted-dark group-hover:text-foreground" />
                        )}
                      </div>
                    </th>
                    <th className="p-3">
                      <div className="flex items-center gap-1.5">
                        <span>Jenis / Kategori</span>
                        {(filterCashflowJenis !== 'all' || filterCashflowKategori !== 'all') && (
                          <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" title="Filter Jenis/Kategori Aktif" />
                        )}
                      </div>
                    </th>
                    <th className="p-3">Keterangan</th>
                    <th className="p-3">POS Kas</th>
                    <th 
                      className="p-3 text-right cursor-pointer select-none hover:bg-surface-hover transition-colors group"
                      onClick={() => handleSortToggle('nominal')}
                      title="Klik untuk mengurutkan nominal (menaik/menurun)"
                    >
                      <div className="flex items-center justify-end gap-1.5">
                        <span>Nominal</span>
                        {sortKey === 'nominal' ? (
                          sortOrder === 'desc' ? (
                            <ArrowDown size={14} className="text-primary" />
                          ) : (
                            <ArrowUp size={14} className="text-primary" />
                          )
                        ) : (
                          <ArrowUpDown size={14} className="text-muted-dark group-hover:text-foreground" />
                        )}
                      </div>
                    </th>
                    <th className="p-3 text-center">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {paginatedList.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-muted">
                        <DollarSign size={32} className="mx-auto text-muted-dark mb-2 opacity-60" />
                        <p className="font-bold text-sm text-foreground">Tidak ada log cashflow pada periode ini ({activePeriodLabel})</p>
                        <p className="text-xs text-muted-dark mt-1 max-w-md mx-auto">
                          Gunakan filter tanggal di atas atau klik tombol berikut untuk melihat riwayat:
                        </p>
                        <button
                          onClick={() => { setFilterPeriodMode('quick'); setQuickPreset('all'); }}
                          className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-primary/10 hover:bg-primary/20 text-primary border border-success/30 text-xs font-bold transition-all"
                        >
                          Tampilkan Semua Waktu ({cashflowList.length} Transaksi)
                        </button>
                      </td>
                    </tr>
                  ) : (
                    paginatedList.map(item => {
                      if (item.isPosSummaryGroup) {
                        const isExpanded = Boolean(expandedPosGroups[item.groupKey])
                        return (
                          <React.Fragment key={item.id_cashflow}>
                            <tr
                              onClick={() => togglePosGroup(item.groupKey)}
                              className="bg-subsurface/60 hover:bg-surface-hover transition-colors cursor-pointer"
                            >
                              <td className="p-3 text-muted font-mono">{item.tanggal}</td>
                              <td className="p-3">
                                <span className="px-2 py-0.5 rounded text-[11px] font-bold uppercase bg-primary-soft text-primary-soft-foreground border border-primary/30">
                                  Ringkas POS
                                </span>
                                <span className="ml-1.5 text-[11px] font-mono text-muted-dark">{item.txCount} struk</span>
                              </td>
                              <td className="p-3 font-semibold text-foreground">
                                <div className="flex items-center gap-1.5">
                                  {isExpanded ? <ChevronDown size={14} className="text-primary shrink-0" /> : <ChevronRight size={14} className="text-muted shrink-0" />}
                                  <span>Penjualan POS Harian ({item.txCount} transaksi)</span>
                                </div>
                              </td>
                              <td className="p-3">
                                <span className="px-2 py-0.5 rounded font-mono text-[11px] text-muted bg-surface border border-border">
                                  {item.pos}
                                </span>
                              </td>
                              <td className="p-3 text-right font-mono tabular-nums font-bold text-primary">
                                + {formatRupiah(item.pemasukan)}
                              </td>
                              <td className="p-3 text-center">
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); togglePosGroup(item.groupKey) }}
                                  aria-expanded={isExpanded}
                                  className="px-2 py-1 rounded-lg text-[11px] font-bold text-primary bg-primary/10 hover:bg-primary/20 transition-colors cursor-pointer"
                                >
                                  {isExpanded ? 'Tutup' : 'Rincian'}
                                </button>
                              </td>
                            </tr>
                            {isExpanded && item.items.map(sub => (
                              <tr key={`${item.groupKey}-${sub.id_cashflow || sub.id}`} className="bg-surface hover:bg-surface-hover/60 transition-colors">
                                <td className="p-2.5 pl-6 text-muted-dark font-mono text-[11px]">└ {sub.tanggal}</td>
                                <td className="p-2.5">
                                  <span className="px-2 py-0.5 rounded text-[11px] font-bold uppercase bg-primary/10 text-primary">
                                    {sub.jenis || 'Pemasukan'}
                                  </span>
                                  {sub.kategori && <span className="ml-1 text-[11px] text-muted-dark">({sub.kategori})</span>}
                                </td>
                                <td className="p-2.5 text-xs text-foreground max-w-xs truncate">{sub.keterangan_transaksi}</td>
                                <td className="p-2.5">
                                  <span className="px-2 py-0.5 rounded font-mono text-[11px] text-muted bg-subsurface border border-border">
                                    {sub.pos}
                                  </span>
                                </td>
                                <td className="p-2.5 text-right font-mono tabular-nums text-xs font-semibold text-primary">
                                  + {formatRupiah(sub.pemasukan)}
                                </td>
                                <td className="p-2.5 text-center">
                                  <div className="flex items-center justify-center gap-1.5">
                                    {canDeleteFinance && (
                                      <>
                                        <button type="button" onClick={() => handleOpenEdit(sub, 'cashflow')} className="p-1 text-muted hover:text-primary transition-colors cursor-pointer" title="Edit Transaksi"><Edit2 size={14} /></button>
                                        <button type="button" onClick={() => handleDeleteItem(sub, 'cashflow')} className="p-1 text-muted hover:text-destructive transition-colors cursor-pointer" title="Hapus Transaksi"><Trash2 size={14} /></button>
                                      </>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </React.Fragment>
                        )
                      }
                      const isPindah = isPindahSaldo(item)
                      const isInc = parseFloat(item.pemasukan || 0) > 0
                      const nominal = isInc ? item.pemasukan : item.pengeluaran
                      return (
                        <tr key={item.id_cashflow} className="hover:bg-surface-hover transition-colors">
                          <td className="p-3 text-muted font-mono">{item.tanggal}</td>
                          <td className="p-3">
                            {isPindah ? (
                              <span className="px-2 py-0.5 rounded text-[11px] font-bold uppercase bg-primary-soft text-primary-soft-foreground border border-primary/30">
                                ⇄ Pindah Saldo
                              </span>
                            ) : (
                              <span className={`px-2 py-0.5 rounded text-[11px] font-bold uppercase ${
                                isInc ? 'bg-primary/10 text-primary' : 'bg-destructive-bg text-destructive'
                              }`}>
                                {item.jenis || (isInc ? 'Pemasukan' : 'Pengeluaran')}
                              </span>
                            )}
                            {item.kategori && !isPindah && <span className="ml-1 text-[11px] text-muted-dark font-sans">({item.kategori})</span>}
                          </td>
                          <td className="p-3 font-semibold text-foreground max-w-xs truncate">{item.keterangan_transaksi}</td>
                          <td className="p-3">
                            <span className="px-2 py-0.5 rounded font-mono text-[11px] text-muted bg-subsurface border border-border">
                              {item.pos}
                            </span>
                          </td>
                          <td className={`p-3 text-right font-mono font-bold ${
                            isPindah ? 'text-primary' : (isInc ? 'text-primary' : 'text-destructive')
                          }`}>
                            {isInc ? '+' : '-'} {formatRupiah(nominal)}
                            {isPindah && <span className="text-[11px] text-muted-dark block font-sans font-normal">[Mutasi Kas/Bank]</span>}
                          </td>
                          <td className="p-3 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              {canDeleteFinance && (
                                <>
                                  <button
                                    onClick={() => handleOpenEdit(item, 'cashflow')}
                                    className="p-1 text-muted hover:text-primary transition-colors"
                                    title="Edit Transaksi"
                                  >
                                    <Edit2 size={14} />
                                  </button>
                                  <button
                                    onClick={() => handleDeleteItem(item, 'cashflow')}
                                    className="p-1 text-muted hover:text-destructive transition-colors"
                                    title="Hapus Transaksi"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </Table>
            </TableContainer>
            </div>

            {/* Pagination Controls */}
            <div className="flex flex-col sm:flex-row justify-between items-center gap-3 pt-2 text-xs text-muted border-t border-border">
              <div className="flex items-center gap-2">
                <span>Baris per halaman:</span>
                <select
                  aria-label="Jumlah baris per halaman"
                  value={pageSize}
                  onChange={(e) => setPageSize(parseInt(e.target.value))}
                  className="min-h-[44px] bg-subsurface border border-border-hover rounded-lg px-2.5 py-1 text-foreground text-base font-semibold focus:outline-none focus:border-ring cursor-pointer"
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={0}>Semua</option>
                </select>
                <span>
                  Total: <strong className="text-foreground">{displayedCashflowRows.length}</strong> baris
                  {posViewMode === 'grouped' && displayedCashflowRows.length !== filteredCashflow.length ? ` (${filteredCashflow.length} log)` : ''}
                </span>
              </div>

              {pageSize > 0 && totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="p-1.5 rounded bg-subsurface hover:bg-surface-hover disabled:opacity-30 text-foreground"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span>Halaman <strong className="text-foreground">{currentPage}</strong> dari {totalPages}</span>
                  <button
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    className="p-1.5 rounded bg-subsurface hover:bg-surface-hover disabled:opacity-30 text-foreground"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT 2: CARWASH LOG */}
      {activeTab === 'carwash' && (
        <div className="space-y-6 animate-fade-in">
          {/* Mini KPI Bar */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Total Unit Dicuci</span>
              <p className="text-base md:text-lg font-black text-foreground mt-1">{carwashKpis.units} Kendaraan</p>
            </div>
            <div className="p-3.5 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Total Omzet Kotor</span>
              <p className="text-base md:text-lg font-black text-primary mt-1">{formatRupiah(carwashKpis.grossRev)}</p>
            </div>
            <div className="p-3.5 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Total Diskon Diberikan</span>
              <p className="text-base md:text-lg font-black text-destructive mt-1">{formatRupiah(carwashKpis.discount)}</p>
            </div>
            <div className="p-3.5 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Omzet Bersih (Pemasukan)</span>
              <p className="text-base md:text-lg font-black text-primary mt-1">{formatRupiah(carwashKpis.netRev)}</p>
            </div>
          </div>

          {/* Carwash Table Section */}
          <div className="bg-surface border border-border p-5 rounded-2xl space-y-4">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-foreground">Log Transaksi Carwash</h3>
                <CustomSelect
                  value={filterCarwashPayment}
                  onChange={(val) => setFilterCarwashPayment(val)}
                  options={[
                    { value: 'all', label: 'Semua Metode Bayar' },
                    { value: 'CASH', label: 'CASH' },
                    { value: 'QRIS', label: 'QRIS' },
                    { value: 'SPLIT', label: 'SPLIT' }
                  ]}
                  size="xs"
                  variant="blue"
                />
                <CustomSelect
                  value={filterCarwashStatus}
                  onChange={(val) => setFilterCarwashStatus(val)}
                  options={[
                    { value: 'all', label: 'Semua Status' },
                    { value: 'Selesai', label: 'Selesai' },
                    { value: 'Proses', label: 'Proses' },
                    { value: 'Antre', label: 'Antre' }
                  ]}
                  size="xs"
                  variant="blue"
                />
              </div>

              <button
                onClick={handleExportCSV}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-subsurface hover:bg-surface-hover text-foreground rounded-xl text-xs font-bold border border-border transition-colors"
              >
                <Download size={14} className="text-primary" />
                Unduh CSV
              </button>
            </div>

            <TableContainer>
              <Table>
                <thead>
                  <tr className="bg-subsurface/90 border-b border-border text-muted font-bold uppercase text-[11px] sm:text-xs">
                    <th 
                      className="p-3 cursor-pointer select-none hover:bg-surface-hover transition-colors group"
                      onClick={() => handleSortToggle('tanggal')}
                      title="Klik untuk mengurutkan tanggal (menaik/menurun)"
                    >
                      <div className="flex items-center gap-1.5">
                        <span>Tanggal & Jam</span>
                        {sortKey === 'tanggal' ? (
                          sortOrder === 'desc' ? (
                            <ArrowDown size={14} className="text-primary" />
                          ) : (
                            <ArrowUp size={14} className="text-primary" />
                          )
                        ) : (
                          <ArrowUpDown size={14} className="text-muted-dark group-hover:text-foreground" />
                        )}
                      </div>
                    </th>
                    <th className="p-3">Plat & Model</th>
                    <th className="p-3">Layanan</th>
                    <th className="p-3">Metode Bayar</th>
                    <th className="p-3">Status</th>
                    <th 
                      className="p-3 text-right cursor-pointer select-none hover:bg-surface-hover transition-colors group"
                      onClick={() => handleSortToggle('nominal')}
                      title="Klik untuk mengurutkan harga (menaik/menurun)"
                    >
                      <div className="flex items-center justify-end gap-1.5">
                        <span>Harga Bersih</span>
                        {sortKey === 'nominal' ? (
                          sortOrder === 'desc' ? (
                            <ArrowDown size={14} className="text-primary" />
                          ) : (
                            <ArrowUp size={14} className="text-primary" />
                          )
                        ) : (
                          <ArrowUpDown size={14} className="text-muted-dark group-hover:text-foreground" />
                        )}
                      </div>
                    </th>
                    <th className="p-3 text-center">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {paginatedList.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-muted">
                        <Car size={32} className="mx-auto text-muted-dark mb-2 opacity-60" />
                        <p className="font-bold text-sm text-foreground">Tidak ada log carwash pada periode ini ({activePeriodLabel})</p>
                        <p className="text-xs text-muted-dark mt-1 max-w-md mx-auto">
                          Gunakan filter tanggal di atas atau klik tombol berikut untuk melihat riwayat:
                        </p>
                        <button
                          onClick={() => { setFilterPeriodMode('quick'); setQuickPreset('all'); }}
                          className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-primary/10 hover:bg-primary/20 text-primary border border-success/30 text-xs font-bold transition-all"
                        >
                          Tampilkan Semua Waktu ({carwashList.length} Kendaraan)
                        </button>
                      </td>
                    </tr>
                  ) : (
                    paginatedList.map(item => (
                      <tr key={item.id_carwash} className="hover:bg-subsurface/60 transition-colors">
                        <td className="p-3 font-mono text-muted">
                          {item.tanggal} <span className="text-[11px] text-muted-dark">{item.jam || ''}</span>
                        </td>
                        <td className="p-3">
                          <span className="font-extrabold text-foreground font-mono">{item.plat_nomor}</span>
                          <span className="text-[11px] text-muted block">{item.model || item.tipe_kendaraan}</span>
                        </td>
                        <td className="p-3 font-semibold text-foreground">{item.layanan}</td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-subsurface text-foreground">
                            {item.metode_bayar || 'CASH'}
                          </span>
                        </td>
                        <td className="p-3">
                          <span className={`px-2 py-0.5 rounded text-[11px] font-bold uppercase ${
                            item.status === 'Selesai' ? 'bg-primary/10 text-primary' : 'bg-warning-bg text-warning'
                          }`}>
                            {item.status}
                          </span>
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-primary">
                          {formatRupiah(item.harga)}
                          {parseFloat(item.diskon) > 0 && (
                            <span className="text-[11px] text-muted-dark block font-normal line-through">
                              {formatRupiah(parseFloat(item.harga) + parseFloat(item.diskon))}
                            </span>
                          )}
                        </td>
                        <td className="p-3 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            {canDeleteFinance && (
                              <>
                                <button
                                  onClick={() => handleOpenEdit(item, 'carwash')}
                                  className="p-1 text-muted hover:text-primary transition-colors"
                                  title="Edit Transaksi"
                                >
                                  <Edit2 size={14} />
                                </button>
                                <button
                                  onClick={() => handleDeleteItem(item, 'carwash')}
                                  className="p-1 text-muted hover:text-destructive transition-colors"
                                  title="Hapus Transaksi"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </Table>
            </TableContainer>

            {/* Pagination Controls */}
            <div className="flex flex-col sm:flex-row justify-between items-center gap-3 pt-2 text-xs text-muted border-t border-border">
              <div className="flex items-center gap-2">
                <span>Baris:</span>
                <select
                  aria-label="Jumlah baris per halaman"
                  value={pageSize}
                  onChange={(e) => setPageSize(parseInt(e.target.value))}
                  className="min-h-[44px] bg-subsurface border border-border-hover rounded-lg px-2.5 py-1 text-foreground text-base font-semibold focus:outline-none focus:border-ring cursor-pointer"
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={0}>Semua</option>
                </select>
                <span>Total: <strong className="text-foreground">{filteredCarwash.length}</strong> data</span>
              </div>

              {pageSize > 0 && totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} className="p-1.5 rounded bg-subsurface hover:bg-surface-hover disabled:opacity-30 text-foreground">
                    <ChevronLeft size={14} />
                  </button>
                  <span>Halaman <strong className="text-foreground">{currentPage}</strong> dari {totalPages}</span>
                  <button onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} className="p-1.5 rounded bg-subsurface hover:bg-surface-hover disabled:opacity-30 text-foreground">
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT 3: CAFE LOG */}
      {activeTab === 'cafe' && (
        <div className="space-y-6 animate-fade-in">
          {/* Mini KPI Bar */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Total Item / Porsi Terjual</span>
              <p className="text-base md:text-lg font-black text-foreground mt-1">{cafeKpis.totalItems} Porsi/Item</p>
            </div>
            <div className="p-3.5 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Menu Terlaris (Top Seller)</span>
              <p className="text-base md:text-lg font-black text-primary mt-1 truncate">{cafeKpis.topSellingItem}</p>
            </div>
            <div className="p-3.5 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Total Omzet Cafe (F&B)</span>
              <p className="text-base md:text-lg font-black text-primary mt-1">{formatRupiah(cafeKpis.totalRev)}</p>
            </div>
          </div>

          {/* Cafe Table Section */}
          <div className="bg-surface border border-border p-5 rounded-2xl space-y-4">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-foreground">Log Detail Penjualan Cafe</h3>
                <CustomSelect
                  value={filterCafeCategory}
                  onChange={(val) => setFilterCafeCategory(val)}
                  options={[
                    { value: 'all', label: 'Semua Kategori Menu' },
                    ...cafeCategoryOptions.map(c => ({ value: c, label: c }))
                  ]}
                  searchable={cafeCategoryOptions.length > 5}
                  size="xs"
                  variant="blue"
                />
              </div>

              <button
                onClick={handleExportCSV}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-subsurface hover:bg-surface-hover text-foreground rounded-xl text-xs font-bold border border-border transition-colors"
              >
                <Download size={14} className="text-primary" />
                Unduh CSV
              </button>
            </div>

            <TableContainer>
              <Table>
                <thead>
                  <tr className="bg-subsurface/90 border-b border-border text-muted font-bold uppercase text-[11px] sm:text-xs">
                    <th 
                      className="p-3 cursor-pointer select-none hover:bg-surface-hover transition-colors group"
                      onClick={() => handleSortToggle('tanggal')}
                      title="Klik untuk mengurutkan waktu/tanggal (menaik/menurun)"
                    >
                      <div className="flex items-center gap-1.5">
                        <span>Waktu & Struk</span>
                        {sortKey === 'tanggal' ? (
                          sortOrder === 'desc' ? (
                            <ArrowDown size={14} className="text-primary" />
                          ) : (
                            <ArrowUp size={14} className="text-primary" />
                          )
                        ) : (
                          <ArrowUpDown size={14} className="text-muted-dark group-hover:text-foreground" />
                        )}
                      </div>
                    </th>
                    <th className="p-3">Nama Menu</th>
                    <th className="p-3">
                      <div className="flex items-center gap-1.5">
                        <span>Kategori</span>
                        {filterCafeCategory !== 'all' && (
                          <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" title="Filter Kategori Aktif" />
                        )}
                      </div>
                    </th>
                    <th className="p-3 text-center">Qty</th>
                    <th className="p-3 text-right">Harga Satuan</th>
                    <th 
                      className="p-3 text-right cursor-pointer select-none hover:bg-surface-hover transition-colors group"
                      onClick={() => handleSortToggle('nominal')}
                      title="Klik untuk mengurutkan total tagihan (menaik/menurun)"
                    >
                      <div className="flex items-center justify-end gap-1.5">
                        <span>Total Tagihan</span>
                        {sortKey === 'nominal' ? (
                          sortOrder === 'desc' ? (
                            <ArrowDown size={14} className="text-primary" />
                          ) : (
                            <ArrowUp size={14} className="text-primary" />
                          )
                        ) : (
                          <ArrowUpDown size={14} className="text-muted-dark group-hover:text-foreground" />
                        )}
                      </div>
                    </th>
                    <th className="p-3 text-center">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {paginatedList.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-muted">
                        <Coffee size={32} className="mx-auto text-muted-dark mb-2 opacity-60" />
                        <p className="font-bold text-sm text-foreground">Tidak ada log cafe pada periode ini ({activePeriodLabel})</p>
                        <p className="text-xs text-muted-dark mt-1 max-w-md mx-auto">
                          Data transaksi cafe di database berada pada periode April – Juli 2026. Anda dapat mengganti filter bulan di atas atau klik tombol berikut:
                        </p>
                        <button
                          onClick={() => { setFilterPeriodMode('quick'); setQuickPreset('all'); }}
                          className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-primary-soft hover:bg-primary-hover text-primary-soft-foreground border border-primary/30 text-xs font-bold transition-all"
                        >
                          Tampilkan Semua Waktu ({cafeList.length} Item)
                        </button>
                      </td>
                    </tr>
                  ) : (
                    paginatedList.map(item => (
                      <tr key={item.id_detail} className="hover:bg-surface-hover transition-colors">
                        <td className="p-3 font-mono text-muted">
                          {item.struk?.tanggal || '-'}
                          <span className="text-[11px] text-muted-dark block">Kasir: {item.struk?.kasir || 'Admin'}</span>
                        </td>
                        <td className="p-3 font-extrabold text-foreground">{item.nama_menu || item.nama_item || 'Menu'}</td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-subsurface text-foreground">
                            {item.kategori || 'Menu'}
                          </span>
                        </td>
                        <td className="p-3 text-center font-mono font-bold text-primary">{item.qty || item.jumlah || 1}x</td>
                        <td className="p-3 text-right font-mono text-foreground">{formatRupiah(item.harga_satuan)}</td>
                        <td className="p-3 text-right font-mono font-bold text-primary">
                          {formatRupiah(item.subtotal || item.total_harga || ((item.qty || item.jumlah || 1) * (item.harga_satuan || 0)))}
                        </td>
                        <td className="p-3 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            {canDeleteFinance && (
                              <>
                                <button
                                  onClick={() => handleOpenEdit(item, 'cafe')}
                                  className="p-1 text-muted hover:text-primary transition-colors"
                                  title="Edit Transaksi"
                                >
                                  <Edit2 size={14} />
                                </button>
                                <button
                                  onClick={() => handleDeleteItem(item, 'cafe')}
                                  className="p-1 text-muted hover:text-destructive transition-colors"
                                  title="Hapus Transaksi"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </Table>
            </TableContainer>

            {/* Pagination Controls */}
            <div className="flex flex-col sm:flex-row justify-between items-center gap-3 pt-2 text-xs text-muted border-t border-border">
              <div className="flex items-center gap-2">
                <span>Baris:</span>
                <select
                  aria-label="Jumlah baris per halaman"
                  value={pageSize}
                  onChange={(e) => setPageSize(parseInt(e.target.value))}
                  className="min-h-[44px] bg-subsurface border border-border-hover rounded-lg px-2.5 py-1 text-foreground text-base font-semibold focus:outline-none focus:border-ring cursor-pointer"
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={0}>Semua</option>
                </select>
                <span>Total: <strong className="text-foreground">{filteredCafe.length}</strong> data</span>
              </div>

              {pageSize > 0 && totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} className="p-1.5 rounded bg-subsurface hover:bg-surface-hover disabled:opacity-30 text-foreground">
                    <ChevronLeft size={14} />
                  </button>
                  <span>Halaman <strong className="text-foreground">{currentPage}</strong> dari {totalPages}</span>
                  <button onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} className="p-1.5 rounded bg-subsurface hover:bg-surface-hover disabled:opacity-30 text-foreground">
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT 4: EXPENSES LOG */}
      {activeTab === 'expenses' && (
        <div className="space-y-6 animate-fade-in">
          {/* Mini KPI Bar */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Beban Operasional Murni</span>
              <p className="text-base md:text-lg font-black text-destructive mt-1">{formatRupiah(expensesKpis.opTotal)}</p>
            </div>
            <div className="p-3.5 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Belanja Bahan Baku</span>
              <p className="text-base md:text-lg font-black text-warning mt-1">{formatRupiah(expensesKpis.rawTotal)}</p>
            </div>
            <div className="p-3.5 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Kasbon Karyawan</span>
              <p className="text-base md:text-lg font-black text-primary mt-1">{formatRupiah(expensesKpis.casbonTotal)}</p>
            </div>
            <div className="p-3.5 rounded-xl bg-subsurface border border-border">
              <span className="text-[11px] text-muted-dark font-bold uppercase">Total Seluruh Pengeluaran</span>
              <p className="text-base md:text-lg font-black text-foreground mt-1">{formatRupiah(expensesKpis.totalAll)}</p>
            </div>
          </div>

          {/* Expenses Table Section */}
          <div className="bg-surface border border-border p-5 rounded-2xl space-y-4">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-foreground">Log Pengeluaran Lengkap</h3>
                
                {/* Specific Filters: Jenis */}
                <CustomSelect
                  value={filterExpenseJenis}
                  onChange={(val) => handleFilterExpenseJenisChange(val)}
                  options={[
                    { value: 'all', label: 'Semua Jenis' },
                    ...expenseJenisList.map(j => ({ value: j, label: j }))
                  ]}
                  searchable={expenseJenisList.length > 5}
                  size="xs"
                  variant="rose"
                />

                {/* Specific Filters: Kategori (Terkunci sesuai jenis pengeluaran) */}
                <CustomSelect
                  value={filterExpenseCategory}
                  onChange={(val) => setFilterExpenseCategory(val)}
                  options={[
                    { value: 'all', label: `Semua Kategori ${filterExpenseJenis !== 'all' ? `(${filterExpenseJenis})` : ''}` },
                    ...expenseFilteredKategoriOptions.map(k => ({ value: k, label: k }))
                  ]}
                  searchable={expenseFilteredKategoriOptions.length > 5}
                  size="xs"
                  variant="rose"
                />

                {/* Specific Filters: POS Kas */}
                <CustomSelect
                  value={filterPos}
                  onChange={(val) => setFilterPos(val)}
                  options={[
                    { value: 'all', label: 'Semua POS Kas' },
                    ...posOptions.map(p => ({ value: p, label: p }))
                  ]}
                  size="xs"
                  variant="rose"
                />

                {/* Reset filter button if active */}
                {(filterExpenseJenis !== 'all' || filterExpenseCategory !== 'all' || filterPos !== 'all' || searchQuery !== '' || sortKey !== 'tanggal' || sortOrder !== 'desc') && (
                  <button
                    onClick={handleResetFilters}
                    className="flex items-center gap-1 text-[11px] text-warning hover:text-warning font-bold px-2 py-1 rounded bg-warning-bg border border-warning/30 transition-colors"
                    title="Reset Filter Tabel"
                  >
                    <RotateCcw size={12} />
                    Reset
                  </button>
                )}
              </div>

              <button
                onClick={handleExportCSV}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-subsurface hover:bg-surface-hover text-foreground rounded-xl text-xs font-bold border border-border transition-colors"
              >
                <Download size={14} className="text-primary" />
                Unduh CSV
              </button>
            </div>

            <TableContainer>
              <Table>
                <thead>
                  <tr className="bg-subsurface/90 border-b border-border text-muted font-bold uppercase text-[11px] sm:text-xs">
                    <th 
                      className="p-3 cursor-pointer select-none hover:bg-surface-hover transition-colors group"
                      onClick={() => handleSortToggle('tanggal')}
                      title="Klik untuk mengurutkan tanggal (menaik/menurun)"
                    >
                      <div className="flex items-center gap-1.5">
                        <span>Tanggal & Jam</span>
                        {sortKey === 'tanggal' ? (
                          sortOrder === 'desc' ? (
                            <ArrowDown size={14} className="text-destructive" />
                          ) : (
                            <ArrowUp size={14} className="text-destructive" />
                          )
                        ) : (
                          <ArrowUpDown size={14} className="text-muted-dark group-hover:text-foreground" />
                        )}
                      </div>
                    </th>
                    <th className="p-3">Keterangan / Item</th>
                    <th className="p-3">
                      <div className="flex items-center gap-1.5">
                        <span>Jenis & Kategori</span>
                        {(filterExpenseJenis !== 'all' || filterExpenseCategory !== 'all') && (
                          <span className="w-1.5 h-1.5 rounded-full bg-destructive-solid animate-pulse" title="Filter Jenis/Kategori Aktif" />
                        )}
                      </div>
                    </th>
                    <th className="p-3">POS Kas</th>
                    <th 
                      className="p-3 text-right cursor-pointer select-none hover:bg-surface-hover transition-colors group"
                      onClick={() => handleSortToggle('nominal')}
                      title="Klik untuk mengurutkan nominal beban (menaik/menurun)"
                    >
                      <div className="flex items-center justify-end gap-1.5">
                        <span>Nominal</span>
                        {sortKey === 'nominal' ? (
                          sortOrder === 'desc' ? (
                            <ArrowDown size={14} className="text-destructive" />
                          ) : (
                            <ArrowUp size={14} className="text-destructive" />
                          )
                        ) : (
                          <ArrowUpDown size={14} className="text-muted-dark group-hover:text-foreground" />
                        )}
                      </div>
                    </th>
                    <th className="p-3 text-center">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {paginatedList.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-muted">
                        <Receipt size={32} className="mx-auto text-muted-dark mb-2 opacity-60" />
                        <p className="font-bold text-sm text-foreground">Tidak ada log pengeluaran pada periode ini ({activePeriodLabel})</p>
                        <p className="text-xs text-muted-dark mt-1 max-w-md mx-auto">
                          Gunakan filter tanggal di atas atau klik tombol berikut untuk melihat riwayat:
                        </p>
                        <button
                          onClick={() => { setFilterPeriodMode('quick'); setQuickPreset('all'); }}
                          className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-destructive-bg hover:opacity-90 text-destructive border border-destructive/30 text-xs font-bold transition-all"
                        >
                          Tampilkan Semua Waktu ({expensesList.length} Pengeluaran)
                        </button>
                      </td>
                    </tr>
                  ) : (
                    paginatedList.map(item => (
                      <tr key={item.id_pengeluaran} className="hover:bg-surface-hover transition-colors">
                        <td className="p-3 font-mono text-muted">
                          {item.tanggal} <span className="text-[11px] text-muted-dark">{item.jam || ''}</span>
                        </td>
                        <td className="p-3 font-semibold text-foreground max-w-xs truncate">
                          {item.nama_pengeluaran || item.keterangan || '-'}
                        </td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-subsurface text-foreground">
                            {item.kategori || item.jenis || 'Operasional'}
                          </span>
                        </td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded font-mono text-[11px] text-muted bg-subsurface border border-border">
                            {item.pos || 'SALDO CASH'}
                          </span>
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-destructive">
                          -{formatRupiah(item.nominal || item.total_harga || 0)}
                        </td>
                        <td className="p-3 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            {canDeleteFinance && (
                              <>
                                <button
                                  onClick={() => handleOpenEdit(item, 'expenses')}
                                  className="p-1 text-muted hover:text-primary transition-colors"
                                  title="Edit Pengeluaran"
                                >
                                  <Edit2 size={14} />
                                </button>
                                <button
                                  onClick={() => handleDeleteItem(item, 'expenses')}
                                  className="p-1 text-muted hover:text-destructive transition-colors"
                                  title="Hapus Pengeluaran"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </Table>
            </TableContainer>

            {/* Pagination Controls */}
            <div className="flex flex-col sm:flex-row justify-between items-center gap-3 pt-2 text-xs text-muted border-t border-border">
              <div className="flex items-center gap-2">
                <span>Baris:</span>
                <select
                  aria-label="Jumlah baris per halaman"
                  value={pageSize}
                  onChange={(e) => setPageSize(parseInt(e.target.value))}
                  className="min-h-[44px] bg-subsurface border border-border-hover rounded-lg px-2.5 py-1 text-foreground text-base font-semibold focus:outline-none focus:border-ring cursor-pointer"
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={0}>Semua</option>
                </select>
                <span>Total: <strong className="text-foreground">{filteredExpenses.length}</strong> data</span>
              </div>

              {pageSize > 0 && totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} className="p-1.5 rounded bg-subsurface hover:bg-surface-hover disabled:opacity-30 text-foreground">
                    <ChevronLeft size={14} />
                  </button>
                  <span>Halaman <strong className="text-foreground">{currentPage}</strong> dari {totalPages}</span>
                  <button onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} className="p-1.5 rounded bg-subsurface hover:bg-surface-hover disabled:opacity-30 text-foreground">
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT 5: INBOX MUTASI BANK MANDIRI */}
      {activeTab === 'bank_inbox' && canManageBankIntegration && (
        canUseBankSync ? (
          <BankMutationInboxTab
            pockets={dynamicPosAccounts}
            cashflowList={cashflowList}
            expenseCategories={allKategoriOptions}
            onPosted={fetchFinanceData}
            onPendingCountChange={setPendingBankDraftsCount}
          />
        ) : (
          <FeatureUpgradeGate featureKey="bank_email_sync" compact />
        )
      )}

      {/* MODAL 1: CATAT PENGELUARAN BARU */}
      {showExpenseModal && (
        <div className="fixed inset-0 bg-[var(--overlay-backdrop)] flex items-center justify-center p-4 z-50 overflow-y-auto">
          <div className="bg-surface border border-border w-full max-w-2xl p-6 rounded-2xl shadow-2xl max-h-[90vh] flex flex-col justify-between">
            <div>
              <div className="flex justify-between items-center border-b border-border pb-4 mb-4">
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                  <TrendingDown className="text-destructive" />
                  Catat Pengeluaran Baru
                </h3>
                <button 
                  onClick={() => { setShowExpenseModal(false); setBarangMasukList([]); }}
                  className="text-muted hover:text-foreground"
                >
                  ✕
                </button>
              </div>

              {error && (
                <div className="mb-4 p-4 rounded-xl bg-destructive-bg border border-destructive/30 text-destructive text-xs flex items-center gap-2">
                  <AlertCircle size={16} />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleSaveExpense} className="space-y-4 overflow-y-auto max-h-[60vh] pr-2">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Tanggal */}
                  <div>
                    <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                      Tanggal Transaksi
                    </label>
                    <input
                      type="date"
                      value={expenseForm.tanggal}
                      onChange={(e) => setExpenseForm(prev => ({ ...prev, tanggal: e.target.value }))}
                      className="w-full bg-subsurface border border-border rounded-lg py-2.5 px-3 text-foreground text-sm focus:outline-none focus:border-destructive"
                      required
                    />
                  </div>

                  {/* POS Kas / Rekening */}
                  <div>
                    <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                      POS Kas / Sumber Dana
                    </label>
                    <CustomSelect
                      value={expenseForm.pos}
                      onChange={(val) => setExpenseForm(prev => ({ ...prev, pos: val }))}
                      options={dynamicPosAccounts.map(p => ({
                        value: p.pos,
                        label: `${p.label || p.pos} (Saldo: ${formatRupiah(p.currentBalance)})`,
                        badge: p.type || 'KAS'
                      }))}
                      size="md"
                      variant="rose"
                      className="w-full"
                    />
                    {(() => {
                      const currentAcc = dynamicPosAccounts.find(p => p.pos === expenseForm.pos)
                      const currentBal = currentAcc?.currentBalance ?? 0
                      const expenseNom = parseFloat(expenseForm.total_harga || 0)
                      const remBal = currentBal - expenseNom
                      const isOverdraft = remBal < 0
                      return (
                        <div className={`mt-1.5 px-2.5 py-1 rounded-lg text-[11px] font-mono flex items-center justify-between border ${
                          isOverdraft ? 'bg-destructive-bg border-destructive/30 text-destructive' : 'bg-subsurface border-border text-muted'
                        }`}>
                          <span>Saldo Kas: {formatRupiah(currentBal)}</span>
                          <span className={isOverdraft ? 'text-destructive font-bold' : 'text-muted'}>
                            Sisa: {formatRupiah(remBal)} {isOverdraft ? '⚠️ (Overdraft)' : ''}
                          </span>
                        </div>
                      )
                    })()}
                  </div>

                  {/* Kategori Pengeluaran */}
                  <div className="md:col-span-2">
                    <div className="flex justify-between items-center mb-1.5">
                      <label className="block text-xs font-semibold text-muted uppercase tracking-wider">
                        Kategori Pengeluaran
                      </label>
                      <button
                        type="button"
                        onClick={() => setIsCustomExpenseKategori(!isCustomExpenseKategori)}
                        className="text-[11px] text-primary hover:underline font-medium"
                      >
                        {isCustomExpenseKategori ? '← Pilih dari Daftar' : '+ Ketik Kategori Baru'}
                      </button>
                    </div>
                    {isCustomExpenseKategori ? (
                      <input
                        type="text"
                        placeholder="Ketik kategori pengeluaran..."
                        value={expenseForm.kategori}
                        onChange={(e) => {
                          const newCat = e.target.value
                          setExpenseForm(prev => ({ 
                            ...prev, 
                            kategori: newCat,
                            jenis: prev.jenis || 'Pengeluaran Bersama'
                          }))
                        }}
                        className="w-full bg-subsurface border border-destructive/30 rounded-xl py-2.5 px-3 text-foreground text-xs md:text-sm focus:outline-none"
                        autoFocus
                      />
                    ) : (
                      <CustomSelect
                        value={expenseForm.kategori}
                        onChange={(val) => {
                          if (val === '__CUSTOM__') {
                            setIsCustomExpenseKategori(true)
                            setExpenseForm(prev => ({ ...prev, kategori: '' }))
                          } else {
                            const flatList = Object.values(structuredExpenseCategories).flat()
                            const found = flatList.find(x => x.kategori.toLowerCase() === val.toLowerCase())
                            const assignedJenis = found?.jenis || 'Pengeluaran Bersama'
                            setExpenseForm(prev => ({ 
                              ...prev, 
                              kategori: val,
                              jenis: assignedJenis
                            }))
                          }
                        }}
                        options={flattenedExpenseCategoryOptions}
                        size="md"
                        searchable={true}
                        searchPlaceholder="Ketik untuk mencari kategori..."
                        variant="rose"
                        className="w-full"
                      />
                    )}
                  </div>
                </div>

                {/* Input Karyawan Penerima Kasbon jika kategori terkait Casbon / Kasbon */}
                {(String(expenseForm.kategori || '').toLowerCase().includes('casbon') ||
                  String(expenseForm.kategori || '').toLowerCase().includes('kasbon') ||
                  String(expenseForm.jenis || '').toLowerCase().includes('casbon') ||
                  String(expenseForm.jenis || '').toLowerCase().includes('kasbon')) && (
                  <div className="p-3 rounded-xl bg-warning-bg border border-warning/30 space-y-2">
                    <label className="block text-xs font-bold text-warning uppercase tracking-wider">
                      Pilih Karyawan Penerima Kasbon
                    </label>
                    <CustomSelect
                      value={expenseForm.karyawan}
                      onChange={(val) => {
                        const matched = karyawanDirectory.find(k => k.nama === val)
                        setExpenseForm(prev => ({
                          ...prev,
                          karyawan: val,
                          karyawan_id: matched?.id || '',
                          keterangan: prev.keterangan || (val ? `Casbon ${val}` : '')
                        }))
                      }}
                      options={[
                        { value: '', label: '-- Pilih Nama Karyawan --' },
                        ...karyawanOptions.map(name => ({ value: name, label: name }))
                      ]}
                      size="md"
                      variant="rose"
                      className="w-full"
                    />
                    <span className="text-[11px] text-muted">
                      * Otomatis memotong gaji bersih saat pembayaran upah di modul Karyawan.
                    </span>
                  </div>
                )}

                {/* Keterangan Transaksi */}
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Keterangan
                  </label>
                  <textarea
                    placeholder="Contoh: Beli sabun cuci mobil, bayar tagihan listrik, servis kompresor..."
                    value={expenseForm.keterangan}
                    onChange={(e) => setExpenseForm(prev => ({ ...prev, keterangan: e.target.value }))}
                    maxLength={1000}
                    className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm h-16 placeholder:text-muted-dark focus:outline-none focus:border-destructive"
                  />
                </div>

                {/* Nominal Input dengan Formatting Ribuan */}
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Total Nominal Pengeluaran (Rp)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="0"
                    disabled={isRestockDetail}
                    value={formatCurrencyInput(expenseForm.total_harga)}
                    onChange={(e) => {
                      const parsed = parseCurrencyInput(e.target.value)
                      setExpenseForm(prev => ({ ...prev, total_harga: parsed }))
                    }}
                    className="w-full bg-subsurface border border-border rounded-lg py-2.5 px-3 text-foreground text-base font-mono font-bold focus:outline-none focus:border-destructive disabled:opacity-60"
                  />
                  {parseFloat(expenseForm.total_harga || 0) > 0 && !isRestockDetail && (
                    <div className="flex items-center gap-1.5 text-xs text-destructive font-medium mt-1">
                      <Check size={14} />
                      <span>Terbaca: {formatRupiah(expenseForm.total_harga)}</span>
                    </div>
                  )}
                </div>

                {/* Toggle Detail Restok SKU Barang Masuk */}
                <div className="space-y-3 pt-2">
                  <div className="p-3 rounded-xl bg-subsurface border border-border">
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={isRestockDetail}
                        onChange={(e) => {
                          const checked = e.target.checked
                          setIsRestockDetail(checked)
                          if (!checked) {
                            setBarangMasukList([])
                          } else if (stokBahan.length > 0 && barangMasukList.length === 0) {
                            const first = stokBahan[0]
                            setBarangMasukList([{
                              id_bahan_baku: first.id || first.id_bahan_baku,
                              nama_bahan: first.nama_produk,
                              satuan: first.satuan || 'Pcs',
                              jumlah: 1,
                              harga_satuan: 0,
                              subtotal: 0
                            }])
                          }
                        }}
                        className="w-4 h-4 rounded border-border text-destructive focus:ring-destructive"
                      />
                      <span className="text-xs font-semibold text-foreground">
                        Catat Rincian Restok Barang Masuk (Sinkron ke Gudang / Inventori)
                      </span>
                    </label>
                    <p className="text-[11px] text-muted-dark mt-1 ml-6">
                      Aktifkan jika Anda ingin mencatat penambahan stok fisik SKU dan HPP per item ke database inventori. Jika tidak dicentang, transaksi dicatat cepat sebagai pengeluaran biaya langsung.
                    </p>
                  </div>

                  {isRestockDetail && (
                    <div className="space-y-3 p-3.5 rounded-xl bg-subsurface border border-border">
                      <div className="flex justify-between items-center">
                        <span className="text-xs font-bold text-muted uppercase tracking-wider">
                          Daftar Item Barang Masuk ({barangMasukList.length})
                        </span>
                        <button
                          type="button"
                          onClick={addBarangMasukItem}
                          className="px-3 py-1 bg-primary-soft border border-primary/30 text-primary-soft-foreground font-bold rounded-lg text-xs hover:bg-primary-hover transition-colors"
                        >
                          + Tambah Item
                        </button>
                      </div>

                      {barangMasukList.map((item, idx) => (
                        <div key={idx} className="flex flex-wrap sm:flex-nowrap gap-2 items-center p-3 rounded-lg bg-surface border border-border">
                          <div className="flex-1 min-w-[140px]">
                            <select
                              value={item.id_bahan_baku}
                              onChange={(e) => updateBarangMasukItem(idx, 'id_bahan_baku', e.target.value)}
                              className="w-full bg-subsurface border border-border rounded py-1.5 px-2 text-foreground text-xs font-semibold focus:outline-none focus:border-destructive"
                            >
                              {stokBahan.map(b => {
                                const optionVal = b.id || b.id_bahan_baku
                                return (
                                  <option key={optionVal} value={optionVal}>
                                    {b.nama_produk} ({b.satuan})
                                  </option>
                                )
                              })}
                            </select>
                          </div>
                          <div className="w-20">
                            <input
                              type="number"
                              placeholder="Qty"
                              value={item.jumlah}
                              onChange={(e) => updateBarangMasukItem(idx, 'jumlah', e.target.value)}
                              className="w-full bg-subsurface border border-border rounded py-1.5 px-2 text-foreground text-xs text-center font-mono focus:outline-none focus:border-destructive"
                            />
                          </div>
                          <span className="text-[11px] text-muted w-12 font-mono truncate">{item.satuan}</span>
                          <div className="flex-1 min-w-[120px]">
                            <input
                              type="text"
                              placeholder="Harga Satuan"
                              value={formatCurrencyInput(item.harga_satuan)}
                              onChange={(e) => updateBarangMasukItem(idx, 'harga_satuan', parseCurrencyInput(e.target.value))}
                              className="w-full bg-subsurface border border-border rounded py-1.5 px-2 text-foreground text-xs text-right font-mono focus:outline-none focus:border-destructive"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => removeBarangMasukItem(idx)}
                            className="text-destructive hover:text-destructive p-1.5 hover:bg-destructive-bg rounded-lg transition-colors"
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      ))}

                      <div className="p-3 rounded-lg bg-destructive-bg border border-destructive/30 flex justify-between items-center text-xs font-bold">
                        <span className="text-muted">Total Biaya Restok (Otomatis Dihitung)</span>
                        <span className="text-destructive text-sm font-black">{formatRupiah(expenseForm.total_harga)}</span>
                      </div>
                    </div>
                  )}
                </div>
              </form>
            </div>

            <div className="flex justify-end gap-3 border-t border-border pt-4 mt-6">
              <button
                type="button"
                onClick={() => { setShowExpenseModal(false); setBarangMasukList([]); }}
                className="px-4 py-2 bg-subsurface hover:bg-surface-hover text-foreground font-bold rounded-xl text-sm"
              >
                Batal
              </button>
              <button
                type="submit"
                onClick={handleSaveExpense}
                disabled={submitting}
                className="px-4 py-2 bg-destructive-solid hover:opacity-90 active:bg-rose-600 text-white font-bold rounded-xl text-sm disabled:opacity-50"
              >
                {submitting ? 'Menyimpan...' : 'Simpan Transaksi'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: CATAT PEMASUKAN BARU */}
      {showIncomeModal && (
        <div className="fixed inset-0 bg-[var(--overlay-backdrop)] flex items-center justify-center p-4 z-50 overflow-y-auto">
          <div className="bg-surface border border-border w-full max-w-xl p-6 rounded-2xl shadow-2xl max-h-[90vh] flex flex-col justify-between">
            <div>
              <div className="flex justify-between items-center border-b border-border pb-4 mb-4">
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                  <Plus className="text-primary" />
                  Catat Pemasukan Baru
                </h3>
                <button onClick={() => setShowIncomeModal(false)} className="text-muted hover:text-foreground">✕</button>
              </div>

              {error && (
                <div className="mb-4 p-4 rounded-xl bg-destructive-bg border border-destructive/30 text-destructive text-xs flex items-center gap-2">
                  <AlertCircle size={16} />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleSaveIncome} className="space-y-4 overflow-y-auto max-h-[60vh] pr-2">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Tanggal */}
                  <div>
                    <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                      Tanggal Transaksi
                    </label>
                    <input
                      type="date"
                      value={incomeForm.tanggal}
                      onChange={(e) => setIncomeForm(prev => ({ ...prev, tanggal: e.target.value }))}
                      className="w-full bg-subsurface border border-border rounded-lg py-2.5 px-3 text-foreground text-sm focus:outline-none focus:border-ring"
                      required
                    />
                  </div>

                  {/* POS Kas Tujuan */}
                  <div>
                    <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                      POS Kas Tujuan
                    </label>
                    <CustomSelect
                      value={incomeForm.pos}
                      onChange={(val) => setIncomeForm(prev => ({ ...prev, pos: val }))}
                      options={dynamicPosAccounts.map(p => ({
                        value: p.pos,
                        label: `${p.label || p.pos} (Saldo: ${formatRupiah(p.currentBalance)})`,
                        badge: p.type || 'KAS'
                      }))}
                      size="md"
                      variant="emerald"
                      className="w-full"
                    />
                    {(() => {
                      const currentAcc = dynamicPosAccounts.find(p => p.pos === incomeForm.pos)
                      const currentBal = currentAcc?.currentBalance ?? 0
                      const incNom = parseFloat(incomeForm.nominal || 0)
                      const nextBal = currentBal + incNom
                      return (
                        <div className="mt-1.5 px-2.5 py-1 rounded-lg text-[11px] font-mono flex items-center justify-between border bg-subsurface border-border text-muted">
                          <span>Saldo Kas: {formatRupiah(currentBal)}</span>
                          <span className="text-success font-bold">
                            Setelah Masuk: {formatRupiah(nextBal)}
                          </span>
                        </div>
                      )
                    })()}
                  </div>

                  {/* Kategori Pemasukan */}
                  <div className="md:col-span-2">
                    <div className="flex justify-between items-center mb-1.5">
                      <label className="block text-xs font-semibold text-muted uppercase tracking-wider">
                        Kategori Pemasukan
                      </label>
                      <button
                        type="button"
                        onClick={() => setIsCustomIncomeKategori(!isCustomIncomeKategori)}
                        className="text-[11px] text-primary hover:underline font-medium"
                      >
                        {isCustomIncomeKategori ? '← Pilih dari Daftar' : '+ Ketik Kategori Baru'}
                      </button>
                    </div>
                    {isCustomIncomeKategori ? (
                      <input
                        type="text"
                        placeholder="Ketik kategori pemasukan baru..."
                        value={incomeForm.kategori}
                        onChange={(e) => setIncomeForm(prev => ({ 
                          ...prev, 
                          kategori: e.target.value,
                          jenis: prev.jenis || 'Pemasukan Lain-lain'
                        }))}
                        className="w-full bg-subsurface border border-success/30 rounded-xl py-2.5 px-3 text-foreground text-xs md:text-sm focus:outline-none"
                        autoFocus
                      />
                    ) : (
                      <CustomSelect
                        value={incomeForm.kategori}
                        onChange={(val) => {
                          if (val === '__CUSTOM__') {
                            setIsCustomIncomeKategori(true)
                            setIncomeForm(prev => ({ ...prev, kategori: '' }))
                          } else {
                            const flatList = Object.values(structuredIncomeCategories).flat()
                            const found = flatList.find(x => x.kategori.toLowerCase() === val.toLowerCase())
                            const assignedJenis = found?.jenis || 'Pemasukan Lain-lain'
                            setIncomeForm(prev => ({ 
                              ...prev, 
                              kategori: val,
                              jenis: assignedJenis
                            }))
                          }
                        }}
                        options={flattenedIncomeCategoryOptions}
                        size="md"
                        searchable={true}
                        searchPlaceholder="Ketik untuk mencari kategori pemasukan..."
                        variant="emerald"
                        className="w-full"
                      />
                    )}
                  </div>
                </div>

                {/* Keterangan */}
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Keterangan
                  </label>
                  <input
                    type="text"
                    placeholder="Contoh: Setoran modal awal owner, pendapatan sewa tenant luar, pelunasan casbon..."
                    value={incomeForm.keterangan}
                    onChange={(e) => setIncomeForm(prev => ({ ...prev, keterangan: e.target.value }))}
                    className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm focus:outline-none focus:border-ring"
                  />
                </div>

                {/* Nominal Input dengan Formatting Ribuan */}
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Nominal Pemasukan (Rp)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="0"
                    value={formatCurrencyInput(incomeForm.nominal)}
                    onChange={(e) => {
                      const parsed = parseCurrencyInput(e.target.value)
                      setIncomeForm(prev => ({ ...prev, nominal: parsed }))
                    }}
                    className="w-full bg-subsurface border border-border rounded-lg py-2.5 px-3 text-foreground text-base font-mono font-bold focus:outline-none focus:border-ring"
                  />
                  {parseFloat(incomeForm.nominal || 0) > 0 && (
                    <div className="flex items-center gap-1.5 text-xs text-success font-medium mt-1">
                      <Check size={14} />
                      <span>Terbaca: {formatRupiah(incomeForm.nominal)}</span>
                    </div>
                  )}
                </div>
              </form>
            </div>

            <div className="flex justify-end gap-3 border-t border-border pt-4 mt-6">
              <button
                type="button"
                onClick={() => setShowIncomeModal(false)}
                className="px-4 py-2 bg-subsurface hover:bg-surface-hover text-foreground font-bold rounded-xl text-sm"
              >
                Batal
              </button>
              <button
                type="submit"
                onClick={handleSaveIncome}
                disabled={submitting}
                className="px-4 py-2 bg-primary hover:bg-primary-hover active:bg-primary-hover text-primary-foreground font-bold rounded-xl text-sm disabled:opacity-50"
              >
                {submitting ? 'Menyimpan...' : 'Simpan Transaksi'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2B: PINDAH SALDO (TRANSFER ANTAR REKENING/KAS) */}
      {showTransferModal && (
        <div className="fixed inset-0 bg-[var(--overlay-backdrop)] flex items-center justify-center p-4 z-50 overflow-y-auto animate-fade-in">
          <div className="bg-surface border border-border w-full max-w-xl p-6 rounded-2xl shadow-2xl max-h-[90vh] flex flex-col justify-between animate-pop-in">
            <div>
              <div className="flex justify-between items-center border-b border-border pb-4 mb-4">
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                  <RotateCcw className="text-primary" />
                  Pindah Saldo (Mutasi Kas / Bank)
                </h3>
                <button onClick={() => setShowTransferModal(false)} className="text-muted hover:text-foreground">✕</button>
              </div>

              {error && (
                <div className="mb-4 p-4 rounded-xl bg-destructive-bg border border-destructive/30 text-destructive text-xs flex items-center gap-2">
                  <AlertCircle size={16} />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleSaveTransfer} className="space-y-4">
                {/* Tanggal */}
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Tanggal Perpindahan
                  </label>
                  <input
                    type="date"
                    value={transferForm.tanggal}
                    onChange={(e) => setTransferForm(prev => ({ ...prev, tanggal: e.target.value }))}
                    className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm font-mono focus:outline-none focus:border-ring"
                    required
                  />
                </div>

                {/* Dropdowns Dari POS Asal ke POS Tujuan */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-3.5 rounded-xl bg-subsurface border border-border space-y-2">
                    <label className="block text-xs font-bold text-destructive uppercase tracking-wider">
                      1. Dari Pos Kas (Sumber / Asal)
                    </label>
                    <CustomSelect
                      value={transferForm.pos_asal}
                      onChange={(val) => setTransferForm(prev => ({ ...prev, pos_asal: val }))}
                      options={dynamicPosAccounts.map(p => ({
                        value: p.pos,
                        label: `${p.label || p.pos} (Saldo: ${formatRupiah(p.currentBalance)})`,
                        badge: p.type || 'KAS'
                      }))}
                      size="sm"
                      variant="rose"
                      className="w-full"
                    />
                    {(() => {
                      const asalAcc = dynamicPosAccounts.find(p => p.pos === transferForm.pos_asal)
                      const asalBal = asalAcc?.currentBalance ?? 0
                      const tfNom = parseFloat(transferForm.nominal || 0)
                      const remBal = asalBal - tfNom
                      const isOverdraft = remBal < 0
                      return (
                        <div className={`px-2 py-1 rounded text-[11px] font-mono flex justify-between border ${
                          isOverdraft ? 'bg-destructive-bg border-destructive/30 text-destructive' : 'bg-surface border-border text-muted'
                        }`}>
                          <span>Saldo Asal: {formatRupiah(asalBal)}</span>
                          <span className={isOverdraft ? 'text-destructive font-bold' : 'text-muted'}>
                            Sisa: {formatRupiah(remBal)} {isOverdraft ? '⚠️ Kurang' : ''}
                          </span>
                        </div>
                      )
                    })()}
                  </div>

                  <div className="p-3.5 rounded-xl bg-subsurface border border-border space-y-2">
                    <label className="block text-xs font-bold text-primary uppercase tracking-wider">
                      2. Ke Pos Kas (Tujuan)
                    </label>
                    <CustomSelect
                      value={transferForm.pos_tujuan}
                      onChange={(val) => setTransferForm(prev => ({ ...prev, pos_tujuan: val }))}
                      options={dynamicPosAccounts.map(p => ({
                        value: p.pos,
                        label: `${p.label || p.pos} (Saldo: ${formatRupiah(p.currentBalance)})`,
                        badge: p.type || 'KAS'
                      }))}
                      size="sm"
                      variant="emerald"
                      className="w-full"
                    />
                    {(() => {
                      const tujAcc = dynamicPosAccounts.find(p => p.pos === transferForm.pos_tujuan)
                      const tujBal = tujAcc?.currentBalance ?? 0
                      const tfNom = parseFloat(transferForm.nominal || 0)
                      const nextBal = tujBal + tfNom
                      return (
                        <div className="px-2 py-1 rounded text-[11px] font-mono flex justify-between border bg-surface border-border text-muted">
                          <span>Saldo Tujuan: {formatRupiah(tujBal)}</span>
                          <span className="text-success font-bold">Setelah Masuk: {formatRupiah(nextBal)}</span>
                        </div>
                      )
                    })()}
                  </div>
                </div>

                {/* Nominal */}
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Nominal Perpindahan (Rp)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="Contoh: 1.500.000"
                    value={formatCurrencyInput(transferForm.nominal)}
                    onChange={(e) => {
                      const parsed = parseCurrencyInput(e.target.value)
                      setTransferForm(prev => ({ ...prev, nominal: parsed }))
                    }}
                    className="w-full bg-subsurface border border-border rounded-lg py-2.5 px-3 text-foreground text-base font-mono font-bold focus:outline-none focus:border-ring"
                    required
                  />
                  {parseFloat(transferForm.nominal || 0) > 0 && (
                    <div className="flex items-center gap-1.5 text-xs text-primary font-medium mt-1">
                      <Check size={14} />
                      <span>Terbaca: {formatRupiah(transferForm.nominal)}</span>
                    </div>
                  )}
                </div>

                {/* Keterangan */}
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Keterangan / Catatan (Opsional)
                  </label>
                  <input
                    type="text"
                    placeholder={`Pindah Saldo dari ${transferForm.pos_asal} ke ${transferForm.pos_tujuan}`}
                    value={transferForm.keterangan}
                    onChange={(e) => setTransferForm(prev => ({ ...prev, keterangan: e.target.value }))}
                    className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm focus:outline-none focus:border-ring"
                  />
                </div>

                {/* Preview Mutasi Box */}
                {parseFloat(transferForm.nominal) > 0 && (
                  <div className="p-3 rounded-xl bg-primary-soft border border-primary/30 text-xs text-primary-soft-foreground flex items-center justify-between">
                    <span>Mutasi Antar Kas:</span>
                    <strong className="font-mono">{transferForm.pos_asal} ➔ {transferForm.pos_tujuan} ({formatRupiah(parseFloat(transferForm.nominal))})</strong>
                  </div>
                )}
              </form>
            </div>

            <div className="flex justify-end gap-3 border-t border-border pt-4 mt-6">
              <button
                type="button"
                onClick={() => setShowTransferModal(false)}
                className="px-4 py-2 bg-subsurface hover:bg-surface-hover text-foreground font-bold rounded-xl text-sm"
              >
                Batal
              </button>
              <button
                type="submit"
                onClick={handleSaveTransfer}
                disabled={submitting || !parseFloat(transferForm.nominal)}
                className="px-5 py-2 bg-primary hover:bg-primary-hover active:bg-sky-600 text-primary-foreground font-black rounded-xl text-sm disabled:opacity-50 flex items-center gap-2 shadow-lg shadow-sky-500/20 transition-all"
              >
                {submitting ? 'Memproses...' : 'Konfirmasi Pindah Saldo'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL PENARIKAN SALDO / PRIVE OWNER */}
      {canWithdrawOwnerPrive && (
        canUseAccountingEmkm ? (
          <OwnerWithdrawalModal
            isOpen={showWithdrawalModal}
            onClose={() => setShowWithdrawalModal(false)}
            onSuccess={() => {
              setSuccess('Penarikan dana prive pemilik berhasil dicatat!')
              fetchFinanceData()
            }}
            currentBalances={dynamicPosAccounts}
          />
        ) : showWithdrawalModal && (
          <div className="fixed inset-0 bg-[var(--overlay-backdrop)] flex items-center justify-center p-4 z-50">
            <div className="w-full max-w-md relative">
              <button
                type="button"
                onClick={() => setShowWithdrawalModal(false)}
                className="absolute top-3 right-3 text-xs text-muted hover:text-foreground px-2 py-1 rounded-lg bg-subsurface border border-border cursor-pointer"
              >
                Tutup
              </button>
              <FeatureUpgradeGate featureKey="accounting_emkm" compact />
            </div>
          </div>
        )
      )}

      {/* MODAL 3: EDIT TRANSAKSI (UNIVERSAL) */}
      {showEditModal && editForm.id && (
        <div className="fixed inset-0 bg-[var(--overlay-backdrop)] flex items-center justify-center p-4 z-50 overflow-y-auto">
          <div className="bg-surface border border-border w-full max-w-xl p-6 rounded-2xl shadow-2xl max-h-[90vh] flex flex-col justify-between">
            <div>
              <div className="flex justify-between items-center border-b border-border pb-3 mb-4">
                <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                  <Edit2 className="text-primary" size={18} />
                  Edit Data Transaksi ({editForm.table.toUpperCase()})
                </h3>
                <button onClick={() => setShowEditModal(false)} className="text-muted hover:text-foreground">✕</button>
              </div>

              {error && (
                <div className="mb-4 p-3 rounded-xl bg-destructive-bg border border-destructive/30 text-destructive text-xs flex items-center gap-2">
                  <AlertCircle size={15} />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleSaveEdit} className="space-y-3.5">
                {/* Tanggal & Jam */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Tanggal</label>
                    <input
                      type="date"
                      value={editForm.tanggal}
                      onChange={(e) => setEditForm(prev => ({ ...prev, tanggal: e.target.value }))}
                      className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs"
                      required
                    />
                  </div>
                  {editForm.table !== 'cashflow' && (
                    <div>
                      <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Jam</label>
                      <input
                        type="time"
                        value={editForm.jam}
                        onChange={(e) => setEditForm(prev => ({ ...prev, jam: e.target.value }))}
                        className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs"
                      />
                    </div>
                  )}
                </div>

                {/* Fields for CASHFLOW */}
                {editForm.table === 'cashflow' && (
                  <>
                    <div>
                      <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Keterangan</label>
                      <input
                        type="text"
                        value={editForm.keterangan}
                        onChange={(e) => setEditForm(prev => ({ ...prev, keterangan: e.target.value }))}
                        className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs"
                        required
                      />
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">POS Kas</label>
                        <select
                          value={editForm.pos}
                          onChange={(e) => setEditForm(prev => ({ ...prev, pos: e.target.value }))}
                          className="w-full bg-subsurface border border-border rounded-xl py-2 px-3 text-foreground text-xs font-semibold focus:outline-none focus:border-ring cursor-pointer"
                        >
                          {posOptions.map(p => <option key={p} value={p}>{p}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Jenis</label>
                        <input
                          type="text"
                          list="edit-cf-jenis-list"
                          placeholder="Jenis transaksi"
                          value={editForm.jenis || ''}
                          onChange={(e) => {
                            const newJ = e.target.value
                            const nextCats = getLockedCategoriesForJenis(newJ, masterCategories, [], parseFloat(editForm.pemasukan || 0) > 0)
                            setEditForm(prev => {
                              const isCurrentValid = nextCats.some(c => c.toLowerCase() === (prev.kategori || '').toLowerCase())
                              return {
                                ...prev,
                                jenis: newJ,
                                kategori: isCurrentValid ? prev.kategori : (nextCats[0] || prev.kategori)
                              }
                            })
                          }}
                          className="w-full bg-subsurface border border-border rounded-xl py-2 px-3 text-foreground text-xs font-semibold focus:outline-none focus:border-ring"
                        />
                        <datalist id="edit-cf-jenis-list">
                          {Array.from(new Set([...allJenisOptions, ...allIncomeJenisOptions])).map((opt, i) => (
                            <option key={i} value={opt} />
                          ))}
                        </datalist>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Kategori (Terkunci)</label>
                        <input
                          type="text"
                          list="edit-cf-kategori-list"
                          placeholder="Kategori transaksi"
                          value={editForm.kategori || ''}
                          onChange={(e) => setEditForm(prev => ({ ...prev, kategori: e.target.value }))}
                          className="w-full bg-subsurface border border-border rounded-xl py-2 px-3 text-foreground text-xs font-semibold focus:outline-none focus:border-ring"
                        />
                        <datalist id="edit-cf-kategori-list">
                          {editAvailableCategories.map((opt, i) => (
                            <option key={i} value={opt} />
                          ))}
                        </datalist>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Pemasukan (Rp)</label>
                        <input
                          type="number"
                          value={editForm.pemasukan}
                          onChange={(e) => setEditForm(prev => ({ ...prev, pemasukan: parseFloat(e.target.value) || 0 }))}
                          className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Pengeluaran (Rp)</label>
                        <input
                          type="number"
                          value={editForm.pengeluaran}
                          onChange={(e) => setEditForm(prev => ({ ...prev, pengeluaran: parseFloat(e.target.value) || 0 }))}
                          className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs font-mono"
                        />
                      </div>
                    </div>
                  </>
                )}

                {/* Fields for CARWASH */}
                {editForm.table === 'carwash' && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Plat Nomor</label>
                        <input
                          type="text"
                          value={editForm.plat_nomor}
                          onChange={(e) => setEditForm(prev => ({ ...prev, plat_nomor: e.target.value }))}
                          className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs font-mono font-bold"
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Model Mobil/Motor</label>
                        <input
                          type="text"
                          value={editForm.model}
                          onChange={(e) => setEditForm(prev => ({ ...prev, model: e.target.value }))}
                          className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Paket Layanan</label>
                        <input
                          type="text"
                          value={editForm.layanan}
                          onChange={(e) => setEditForm(prev => ({ ...prev, layanan: e.target.value }))}
                          className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs"
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Metode Bayar</label>
                        <CustomSelect
                          value={editForm.metode_bayar}
                          onChange={(val) => setEditForm(prev => ({ ...prev, metode_bayar: val }))}
                          options={[
                            { value: 'CASH', label: 'CASH' },
                            { value: 'QRIS', label: 'QRIS' },
                            { value: 'SPLIT', label: 'SPLIT' }
                          ]}
                          size="xs"
                          variant="blue"
                          className="w-full"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Harga Bersih (Rp)</label>
                        <input
                          type="number"
                          value={editForm.harga}
                          onChange={(e) => setEditForm(prev => ({ ...prev, harga: parseFloat(e.target.value) || 0 }))}
                          className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs font-mono"
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Status</label>
                        <CustomSelect
                          value={editForm.status}
                          onChange={(val) => setEditForm(prev => ({ ...prev, status: val }))}
                          options={[
                            { value: 'Selesai', label: 'Selesai' },
                            { value: 'Proses', label: 'Proses' },
                            { value: 'Antre', label: 'Antre' }
                          ]}
                          size="xs"
                          variant="blue"
                          className="w-full"
                        />
                      </div>
                    </div>
                  </>
                )}

                {/* Fields for CAFE */}
                {editForm.table === 'cafe' && (
                  <>
                    <div>
                      <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Nama Menu</label>
                      <input
                        type="text"
                        value={editForm.nama_item}
                        onChange={(e) => setEditForm(prev => ({ ...prev, nama_item: e.target.value }))}
                        className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs"
                        required
                      />
                    </div>
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Qty</label>
                        <input
                          type="number"
                          value={editForm.jumlah}
                          onChange={(e) => {
                            const q = parseFloat(e.target.value) || 1
                            setEditForm(prev => ({ ...prev, jumlah: q, total_harga: q * prev.harga_satuan }))
                          }}
                          className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs text-center font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Harga Satuan</label>
                        <input
                          type="number"
                          value={editForm.harga_satuan}
                          onChange={(e) => {
                            const hs = parseFloat(e.target.value) || 0
                            setEditForm(prev => ({ ...prev, harga_satuan: hs, total_harga: prev.jumlah * hs }))
                          }}
                          className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Total Tagihan</label>
                        <input
                          type="number"
                          value={editForm.total_harga}
                          onChange={(e) => setEditForm(prev => ({ ...prev, total_harga: parseFloat(e.target.value) || 0 }))}
                          className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs font-mono font-bold"
                        />
                      </div>
                    </div>
                  </>
                )}

                {/* Fields for PENGELUARAN */}
                {editForm.table === 'pengeluaran' && (
                  <>
                    <div>
                      <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Keterangan / Nama Beban</label>
                      <input
                        type="text"
                        value={editForm.keterangan}
                        onChange={(e) => setEditForm(prev => ({ ...prev, keterangan: e.target.value }))}
                        className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs"
                        required
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Kategori (Terkunci)</label>
                        <input
                          type="text"
                          list="edit-exp-kategori-list"
                          placeholder="Kategori beban"
                          value={editForm.kategori || ''}
                          onChange={(e) => setEditForm(prev => ({ ...prev, kategori: e.target.value }))}
                          className="w-full bg-subsurface border border-border rounded-xl py-2 px-3 text-foreground text-xs font-semibold focus:outline-none focus:border-destructive"
                        />
                        <datalist id="edit-exp-kategori-list">
                          {editAvailableCategories.map((k, i) => (
                            <option key={i} value={k} />
                          ))}
                        </datalist>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted uppercase mb-1">POS Kas</label>
                        <CustomSelect
                          value={editForm.pos}
                          onChange={(val) => setEditForm(prev => ({ ...prev, pos: val }))}
                          options={posOptions.map(p => ({ value: p, label: p }))}
                          size="xs"
                          variant="rose"
                          className="w-full"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-muted uppercase mb-1">Nominal Beban (Rp)</label>
                      <input
                        type="number"
                        value={editForm.nominal}
                        onChange={(e) => setEditForm(prev => ({ ...prev, nominal: e.target.value }))}
                        className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-3 text-foreground text-xs font-mono font-bold focus:outline-none focus:border-ring"
                        required
                      />
                    </div>
                  </>
                )}
              </form>
            </div>

            <div className="flex justify-end gap-2.5 border-t border-border pt-3.5 mt-5">
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="px-3.5 py-1.5 bg-subsurface hover:bg-surface-hover text-foreground font-bold rounded-xl text-xs"
              >
                Batal
              </button>
              <button
                type="submit"
                onClick={handleSaveEdit}
                disabled={submitting}
                className="px-4 py-1.5 bg-primary hover:bg-primary-hover text-primary-foreground font-bold rounded-xl text-xs disabled:opacity-50"
              >
                {submitting ? 'Menyimpan...' : 'Simpan Perubahan'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CUSTOM POPUP MODAL: Alert / Confirm */}
      {customAlert && (
        <div className="fixed inset-0 bg-[var(--overlay-backdrop)] flex items-center justify-center p-4 z-[9999] animate-fade-in">
          <div className="bg-surface border border-border w-full max-w-sm p-6 rounded-2xl shadow-2xl animate-pop-in text-center">
            <div className="mb-4">
              {customAlert.title.includes('Hapus') || customAlert.title === 'Error' ? (
                <div className="w-12 h-12 mx-auto rounded-full bg-destructive-bg flex items-center justify-center">
                  <AlertCircle className="text-destructive" size={24} />
                </div>
              ) : customAlert.title === 'Sukses' ? (
                <div className="w-12 h-12 mx-auto rounded-full bg-success-bg flex items-center justify-center">
                  <CheckCircle className="text-success" size={24} />
                </div>
              ) : (
                <div className="w-12 h-12 mx-auto rounded-full bg-warning-bg flex items-center justify-center">
                  <AlertCircle className="text-warning" size={24} />
                </div>
              )}
            </div>
            
            <h4 className="text-base font-extrabold text-foreground mb-2">{customAlert.title}</h4>
            <p className="text-xs text-foreground leading-relaxed mb-6">{customAlert.message}</p>
            
            <div className="flex justify-center gap-3">
              {customAlert.type === 'confirm' && (
                <button
                  type="button"
                  onClick={customAlert.onCancel}
                  className="px-4 py-2 bg-subsurface hover:bg-surface-hover text-foreground font-bold rounded-xl text-xs w-24"
                >
                  Batal
                </button>
              )}
              <button
                type="button"
                onClick={customAlert.onConfirm}
                className={`px-4 py-2 font-bold rounded-xl text-xs w-24 ${
                  customAlert.title.includes('Hapus') || customAlert.title === 'Error'
                    ? 'bg-destructive-solid hover:opacity-90 text-white'
                    : 'bg-primary hover:bg-primary-hover text-primary-foreground'
                }`}
              >
                {customAlert.type === 'confirm' ? 'Ya' : 'OK'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default Finance
