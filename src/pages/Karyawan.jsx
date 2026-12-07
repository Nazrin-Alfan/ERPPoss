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
import { staffService } from '../services/staffService'
import { useAuth } from '../context/AuthContext'
import { aggregateCarwashWages } from '../utils/payrollHelpers'
import { 
  UserPlus, 
  Users, 
  Calendar, 
  DollarSign, 
  Plus, 
  Trash2, 
  CheckCircle, 
  AlertCircle,
  Briefcase,
  Shield,
  UserCheck,
  Lock
} from 'lucide-react'
import { formatRupiah } from '../utils/helpers'
import {
  syncStaffToKaryawanKantor,
  getRoleBadgeConfig,
  getPayrollPeriod,
  formatStaffLoginHandle,
  isValidUUID
} from '../utils/staffHelpers'
import { getTenantFeatures } from '../utils/businessCapabilities'
import { ROLES, isTenantWideManager } from '../constants/roles'
import InteractiveCalendar from '../components/InteractiveCalendar'
import CoOwnerInviteCard from '../components/karyawan/CoOwnerInviteCard'
import { useSearchParams } from 'react-router-dom'

const Karyawan = () => {
  const [searchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')
  const { registerKasir, manageStaff, activeTenant, profile } = useAuth()
  const features = getTenantFeatures(activeTenant?.business_type)
  const defaultTab = tabParam || (features.isCafeOnly ? 'office' : 'wages')
  const [activeTab, setActiveTab] = useState(defaultTab)

  useEffect(() => {
    if (tabParam) {
      setActiveTab(tabParam)
    }
  }, [tabParam])

  useEffect(() => {
    if (!tabParam && !features.hasCarwash && (activeTab === 'wages' || activeTab === 'crew')) {
      setActiveTab('office')
    }
  }, [features.hasCarwash, activeTab, tabParam])

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  // Database Data Lists
  const [karyawanCuciList, setKaryawanCuciList] = useState([])
  const [karyawanKantorList, setKaryawanKantorList] = useState([])
  const [staffList, setStaffList] = useState([])
  const [carwashWagesList, setCarwashWagesList] = useState([])
  const [cashflowList, setCashflowList] = useState([])
  const [pengeluaranList, setPengeluaranList] = useState([])
  const [showPayModal, setShowPayModal] = useState(false)
  const [payForm, setPayForm] = useState({
    workerId: null,
    workerName: '',
    calculatedOutstanding: 0,
    amountToPay: 0,
    fundSource: 'SALDO REKENING Y',
    note: ''
  })

  // States for forms
  const [newKaryawanCuci, setNewKaryawanCuci] = useState('')
  const [newKaryawanKantor, setNewKaryawanKantor] = useState('')
  
  // Wages report states
  const [initialWagesPeriod] = useState(() => getPayrollPeriod())
  const [wagesStartDate, setWagesStartDate] = useState(initialWagesPeriod.start)
  const [wagesEndDate, setWagesEndDate] = useState(initialWagesPeriod.end)
  const [showWagesCalendar, setShowWagesCalendar] = useState(false)
  const [selectedWageWorker, setSelectedWageWorker] = useState(null)
  const [selectedJobForCrosscheck, setSelectedJobForCrosscheck] = useState(null)

  // Staff registration form state
  const [staffForm, setStaffForm] = useState({
    email: '',
    password: '',
    nama: '',
    role: ROLES.KASIR,
    branchId: ''
  })
  const [tenantBranches, setTenantBranches] = useState([])
  const [pocketOptions, setPocketOptions] = useState([])

  // Custom Alert / Confirm Modal State
  const [customAlert, setCustomAlert] = useState(null)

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

  // Load Initial Karyawan Lists & Auto-sync Registered Staff to Karyawan Kantor
  const loadKaryawanData = async (isCancelled = () => false) => {
    const tid = activeTenant?.id || profile?.tenant_id
    if (!tid) {
      setKaryawanCuciList([])
      setKaryawanKantorList([])
      setStaffList([])
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      // 1. Fetch Karyawan Cuci (strict tenant filter)
      let realKaryawanCuci = []
      const { data: kc, error: kcErr } = await supabase
        .from('karyawan_cuci')
        .select('*')
        .eq('tenant_id', tid)
        .order('nama', { ascending: true })
      if (kcErr) throw kcErr
      realKaryawanCuci = kc || []
      if (isCancelled()) return
      setKaryawanCuciList(realKaryawanCuci)

      // 2. Fetch Karyawan Kantor Eksisting (strict tenant filter)
      let realKaryawanKantor = []
      const { data: kk, error: kkErr } = await supabase
        .from('karyawan_kantor')
        .select('*')
        .eq('tenant_id', tid)
        .order('nama', { ascending: true })
      if (kkErr) throw kkErr
      realKaryawanKantor = kk || []

      // 3. Fetch Profil Akun Staf (Daftar Staf Baru, strict tenant filter)
      let registeredStaff = []
      const { data: profs, error: profErr } = await supabase
        .from('profiles')
        .select('*')
        .eq('tenant_id', tid)
        .order('created_at', { ascending: false })
      if (profErr) throw profErr
      registeredStaff = profs || []
      if (isCancelled()) return
      setStaffList(registeredStaff)

      // 3B. Fetch Daftar Cabang & Kantong Saldo Aktif (untuk pendaftaran staf & sumber dana gaji)
      try {
        const { data: brData } = await supabase
          .from('branches')
          .select('id, nama, kode, is_active')
          .eq('tenant_id', tid)
          .order('created_at', { ascending: true })
        if (isCancelled()) return
        setTenantBranches((brData || []).filter(b => b.is_active !== false))
      } catch (e) {
        console.warn('branches read error:', e)
      }
      try {
        let { data: pkData, error: pkErr } = await supabase
          .from('v_pocket_balances')
          .select('id, pos, label, tipe, is_active')
          .eq('tenant_id', tid)
        if (pkErr || !Array.isArray(pkData)) {
          const fbRes = await supabase
            .from('pos_balances')
            .select('id, pos, label, tipe, is_active')
            .eq('tenant_id', tid)
          pkData = fbRes.data
        }
        if (isCancelled()) return
        setPocketOptions((pkData || []).filter(p => p.is_active !== false))
      } catch (e) {
        console.warn('pockets read error:', e)
      }

      // 4. Sinkronisasi Otomatis: Karyawan Kantor otomatis terisi jika ada data dari Daftar Staf Baru
      const { mergedList, newRecordsToInsert } = syncStaffToKaryawanKantor({
        staffProfiles: registeredStaff,
        existingKaryawanKantor: realKaryawanKantor
      })

      // Simpan record baru ke tabel karyawan_kantor secara batch agar tidak N+1
      if (newRecordsToInsert.length > 0) {
        try {
          const rowsToSave = newRecordsToInsert.map((newRec) => {
            const recToSave = { ...newRec, tenant_id: newRec.tenant_id || tid }
            if (!supabase.isLocal) {
              if (!isValidUUID(recToSave.branch_id)) delete recToSave.branch_id
              if (!isValidUUID(recToSave.tenant_id)) delete recToSave.tenant_id
              if (!isValidUUID(recToSave.profile_id)) delete recToSave.profile_id
            }
            return recToSave
          })
          const { error: syncErr } = await supabase.from('karyawan_kantor').insert(rowsToSave)
          if (syncErr) console.warn('Auto-sync insert into karyawan_kantor notice:', syncErr)
        } catch (syncErr) {
          console.warn('Auto-sync insert into karyawan_kantor notice:', syncErr)
        }
      }

      if (!isCancelled()) setKaryawanKantorList(mergedList)
    } catch (err) {
      console.error('Error loading employee lists:', err)
      if (!isCancelled()) setError(err?.message || 'Gagal memuat daftar karyawan.')
    } finally {
      if (!isCancelled()) setLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    loadKaryawanData(() => cancelled)
    return () => { cancelled = true }
  }, [activeTenant?.id])

  // Fetch Carwash Wages and Cashflow Deductions
  const fetchCarwashWages = async (isCancelled = () => false) => {
    setLoading(true)
    setError('')
    try {
      const { carwashWagesList: cwData, cashflowList: cfData, pengeluaranList: expData } =
        await staffService.fetchCarwashWagesData({
          tenantId: activeTenant?.id || profile?.tenant_id || null,
          startDate: wagesStartDate,
          endDate: wagesEndDate
        })
      if (isCancelled()) return
      setCarwashWagesList(cwData)
      setCashflowList(cfData)
      setPengeluaranList(expData)
    } catch (err) {
      console.error('Error fetching carwash wages/deductions:', err)
      if (!isCancelled()) setError('Gagal memuat data upah & potongan.')
    } finally {
      if (!isCancelled()) setLoading(false)
    }
  }

  useEffect(() => {
    if (activeTab !== 'wages') return undefined
    let cancelled = false
    fetchCarwashWages(() => cancelled)
    return () => { cancelled = true }
  }, [activeTab, wagesStartDate, wagesEndDate, activeTenant?.id])

  // Wages Report Aggregation logic (merujuk pada ID karyawan cuci terlebih dahulu)
  const wagesSummary = useMemo(() => {
    return aggregateCarwashWages({
      karyawanCuciList,
      carwashWagesList,
      pengeluaranList,
      cashflowList
    })
  }, [carwashWagesList, cashflowList, pengeluaranList, karyawanCuciList])

  const selectedWorkerDetails = selectedWageWorker
    ? wagesSummary.find(w => w.key === selectedWageWorker || w.name === selectedWageWorker)
    : null

  const handleOpenPayModal = (workerItem = null) => {
    const isWorkerObj = workerItem && typeof workerItem === 'object' && 'name' in workerItem
    const targetWorker = isWorkerObj
      ? workerItem
      : (selectedWageWorker ? wagesSummary.find(w => w.key === selectedWageWorker || w.name === selectedWageWorker) : null)
    if (!targetWorker) return

    setSelectedWageWorker(targetWorker.key)
    const defaultBankPocket =
      pocketOptions.find(p => p.pos === 'SALDO REKENING Y') ||
      pocketOptions.find(p => p.tipe === 'BANK') ||
      pocketOptions[0]
    setPayForm({
      workerId: targetWorker.id || null,
      workerName: targetWorker.name,
      calculatedOutstanding: targetWorker.netWage || 0,
      amountToPay: targetWorker.netWage || 0,
      fundSource: defaultBankPocket?.pos || 'SALDO REKENING Y',
      note: `Pelunasan Gaji ${targetWorker.name}`
    })
    setShowPayModal(true)
  }

  const handleProcessWagePayment = async (e) => {
    e.preventDefault()
    const tid = activeTenant?.id || profile?.tenant_id
    if (!tid) return setError('Tenant aktif tidak ditemukan.')
    const parsedPayAmount = parseFloat(payForm.amountToPay)
    if (!Number.isFinite(parsedPayAmount) || parsedPayAmount <= 0) {
      return setError('Nominal pembayaran gaji harus lebih besar dari 0.')
    }
    setLoading(true)
    setError('')
    setSuccess('')
    try {
      const matchedPocket = pocketOptions.find(p => p.pos === payForm.fundSource)
      const { error: err } = await supabase
        .from('cashflow')
        .insert({
          tenant_id: tid,
          id_cashflow: crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2),
          tanggal: new Date().toLocaleDateString('en-CA'),
          keterangan_transaksi: payForm.note,
          jenis: 'Pengeluaran',
          kategori: 'Gaji Karyawan',
          pemasukan: 0,
          pengeluaran: parsedPayAmount,
          pos: payForm.fundSource,
          ...(matchedPocket?.id && (supabase.isLocal || isValidUUID(matchedPocket.id)) ? { pocket_id: matchedPocket.id } : {}),
          ...(isValidUUID(payForm.workerId) ? { karyawan_id: payForm.workerId } : {})
        })
      if (err) throw err
      
      setSuccess(`Berhasil mencatat pembayaran gaji ${payForm.workerName} sebesar ${formatRupiah(parsedPayAmount)}!`)
      setShowPayModal(false)
      await fetchCarwashWages() // Refresh data
    } catch (err) {
      console.error('Error processing wage payment:', err)
      setError(`Gagal memproses pembayaran gaji: ${err.message}`)
    } finally {
      setLoading(false)
    }
  }

  // 1. Karyawan Cuci Handlers
  const handleAddKaryawanCuci = async (e) => {
    e.preventDefault()
    if (!newKaryawanCuci.trim()) return
    const tid = activeTenant?.id || profile?.tenant_id
    if (!tid) return setError('Tenant aktif tidak ditemukan.')
    setLoading(true)
    setError('')
    setSuccess('')
    try {
      const { error: err } = await supabase
        .from('karyawan_cuci')
        .insert({ tenant_id: tid, nama: newKaryawanCuci.trim().toUpperCase() })

      if (err) throw err
      
      setSuccess(`Karyawan cuci "${newKaryawanCuci.trim().toUpperCase()}" berhasil ditambahkan!`)
      setNewKaryawanCuci('')
      await loadKaryawanData()
    } catch (err) {
      console.error('Error adding karyawan cuci:', err)
      setError(err.message || 'Gagal menambahkan karyawan cuci.')
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteKaryawanCuci = async (id, name) => {
    const confirmed = await showConfirm(`Apakah Anda yakin ingin menghapus karyawan cuci "${name}"?`, 'Hapus Karyawan Cuci')
    if (!confirmed) return
    const tid = activeTenant?.id || profile?.tenant_id
    if (!tid) return setError('Tenant aktif tidak ditemukan.')
    setLoading(true)
    setError('')
    setSuccess('')
    try {
      const { error: err } = await supabase
        .from('karyawan_cuci')
        .delete()
        .eq('id', id)
        .eq('tenant_id', tid)

      if (err) throw err

      setSuccess(`Karyawan cuci "${name}" berhasil dihapus!`)
      await loadKaryawanData()
    } catch (err) {
      console.error('Error deleting karyawan cuci:', err)
      setError(err.message || 'Gagal menghapus karyawan cuci.')
    } finally {
      setLoading(false)
    }
  }

  // 2. Karyawan Kantor Handlers
  const handleAddKaryawanKantor = async (e) => {
    e.preventDefault()
    if (!newKaryawanKantor.trim()) return
    const tid = activeTenant?.id || profile?.tenant_id
    if (!tid) return setError('Tenant aktif tidak ditemukan.')
    setLoading(true)
    setError('')
    setSuccess('')
    try {
      const cleanName = newKaryawanKantor.trim().toUpperCase()
      const { error: err } = await supabase
        .from('karyawan_kantor')
        .insert({ 
          tenant_id: tid,
          id_karyawan: `kk_man_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          nama: cleanName,
          role: 'Staff Kantor',
          source: 'manual',
          created_at: new Date().toISOString()
        })

      if (err) throw err
      
      setSuccess(`Karyawan kantor "${cleanName}" berhasil ditambahkan!`)
      setNewKaryawanKantor('')
      await loadKaryawanData()
    } catch (err) {
      console.error('Error adding karyawan kantor:', err)
      setError(err.message || 'Gagal menambahkan karyawan kantor.')
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteKaryawanKantor = async (id, name, item = null) => {
    const cleanName = (name || '').trim().toUpperCase()
    const matchedStaff = staffList.find(
      (s) =>
        (item?.profile_id && s.id === item.profile_id) ||
        (item?.email && s.email && s.email.toLowerCase() === item.email.toLowerCase()) ||
        (!item?.profile_id && (s.nama || '').trim().toUpperCase() === cleanName)
    )
    const effectiveRole = item?.role || matchedStaff?.role || ''
    const isCallerSuperAdmin = profile?.role === ROLES.SUPER_ADMIN

    if (effectiveRole === ROLES.OWNER && !isCallerSuperAdmin) {
      return setError('Akun dengan peran Owner dilindungi dan tidak dapat dihapus atau dinonaktifkan oleh sesama Owner.')
    }

    const confirmMessage = matchedStaff
      ? `Menonaktifkan "${name}" akan menonaktifkan akun login staf (${effectiveRole || 'Kasir'}), menghapusnya dari daftar aktif Karyawan Kantor & Kasir POS, serta menjaga histori struk transaksi lama tetap utuh (Opsi A). Lanjutkan?`
      : `Apakah Anda yakin ingin menghapus karyawan kantor "${name}" dari daftar aktif?`

    const confirmed = await showConfirm(confirmMessage, 'Nonaktifkan / Hapus Karyawan Kantor')
    if (!confirmed) return
    setLoading(true)
    setError('')
    setSuccess('')
    try {
      if (matchedStaff?.id) {
        const res = await manageStaff({
          staffId: matchedStaff.id,
          action: 'DEACTIVATE'
        })
        if (!res.success) throw new Error(res.error)
        setSuccess(`Akun staf & karyawan kantor "${name}" berhasil dinonaktifkan secara terpadu (Opsi A)!`)
      } else {
        const tid = activeTenant?.id || profile?.tenant_id
        if (!tid) throw new Error('Tenant aktif tidak ditemukan.')
        const targetId = item?.id || id
        let err = null
        if (targetId) {
          const res = await supabase.from('karyawan_kantor').delete().eq('id', targetId).eq('tenant_id', tid)
          err = res.error
        } else {
          const res = await supabase.from('karyawan_kantor').delete().eq('nama', name).eq('tenant_id', tid)
          err = res.error
        }
        if (err) throw err
        setSuccess(`Karyawan kantor "${name}" berhasil dihapus dari daftar!`)
      }

      await loadKaryawanData()
    } catch (err) {
      console.error('Error deleting karyawan kantor:', err)
      setError(err.message || 'Gagal menghapus karyawan kantor.')
    } finally {
      setLoading(false)
    }
  }

  const handleChangeStaffRole = async (staf, newRole) => {
    if (!staf?.id || newRole === staf.role) return
    const isCallerSuperAdmin = profile?.role === ROLES.SUPER_ADMIN
    if (staf.role === ROLES.OWNER && !isCallerSuperAdmin) {
      return setError('Peran akun Owner dilindungi dan tidak dapat diubah oleh sesama Owner.')
    }

    const confirmed = await showConfirm(
      `Ubah peran hak akses "${staf.nama}" dari "${staf.role}" menjadi "${newRole}"? Perubahan akan disinkronkan ke Akun Staf, Kasir POS, dan Karyawan Kantor.`,
      'Ubah Peran Staf'
    )
    if (!confirmed) return

    setLoading(true)
    setError('')
    setSuccess('')
    try {
      const res = await manageStaff({
        staffId: staf.id,
        action: 'UPDATE_ROLE',
        newRole
      })
      if (!res.success) throw new Error(res.error)
      setSuccess(`Peran "${staf.nama}" berhasil diubah menjadi ${newRole}!`)
      await loadKaryawanData()
    } catch (err) {
      setError(err.message || 'Gagal mengubah peran staf.')
    } finally {
      setLoading(false)
    }
  }

  const handleToggleStaffStatus = async (staf) => {
    if (!staf?.id) return
    const isCallerSuperAdmin = profile?.role === ROLES.SUPER_ADMIN
    if (staf.role === ROLES.OWNER && !isCallerSuperAdmin) {
      return setError('Akun Owner dilindungi dan tidak dapat dinonaktifkan oleh sesama Owner.')
    }

    const isCurrentlyActive = staf.is_active !== false
    const nextAction = isCurrentlyActive ? 'DEACTIVATE' : 'ACTIVATE'
    const confirmed = await showConfirm(
      isCurrentlyActive
        ? `Nonaktifkan akun staf "${staf.nama}"? Staf ini tidak akan bisa login dan akan dinonaktifkan dari daftar Kasir POS serta Karyawan Kantor (histori struk lama tetap aman).`
        : `Aktifkan kembali akun staf "${staf.nama}"? Akses login, Kasir POS, dan Karyawan Kantor akan dipulihkan.`,
      isCurrentlyActive ? 'Nonaktifkan Akun Staf (Opsi A)' : 'Aktifkan Kembali Akun Staf'
    )
    if (!confirmed) return

    setLoading(true)
    setError('')
    setSuccess('')
    try {
      const res = await manageStaff({
        staffId: staf.id,
        action: nextAction
      })
      if (!res.success) throw new Error(res.error)
      setSuccess(
        isCurrentlyActive
          ? `Akun staf "${staf.nama}" berhasil dinonaktifkan di seluruh modul!`
          : `Akun staf "${staf.nama}" berhasil diaktifkan kembali!`
      )
      await loadKaryawanData()
    } catch (err) {
      setError(err.message || 'Gagal mengubah status akun staf.')
    } finally {
      setLoading(false)
    }
  }

  // 3. Registrasi Staff Baru Handler (Otomatis Mengisi Karyawan Kantor)
  const handleRegisterStaff = async (e) => {
    e.preventDefault()
    setError('')
    setSuccess('')
    if (!staffForm.email || !staffForm.password || !staffForm.nama) {
      return setError('Semua form wajib diisi.')
    }
    if (staffForm.password.length < 8) {
      return setError('Kata sandi minimal 8 karakter.')
    }

    try {
      setLoading(true)
      const cleanNama = staffForm.nama.trim().toUpperCase()
      const selectedBranchId = isTenantWideManager(profile?.role) && staffForm.branchId ? staffForm.branchId : null
      const res = await registerKasir(staffForm.email, staffForm.password, cleanNama, staffForm.role, null, selectedBranchId)
      if (!res.success) throw new Error(res.error)

      const createdProfileId = isValidUUID(res?.user?.id) ? res.user.id : null
      const tid = activeTenant?.id || profile?.tenant_id

      // 1. Jika role Kasir, pastikan tertaut via profile_id ke tabel kasir untuk dropdown POS
      if (staffForm.role === ROLES.KASIR && tid) {
        let existingKasir = null
        if (createdProfileId) {
          const { data: kByProf } = await supabase
            .from('kasir')
            .select('id')
            .eq('tenant_id', tid)
            .eq('profile_id', createdProfileId)
            .maybeSingle()
          existingKasir = kByProf
        }
        if (!existingKasir) {
          const { data: kByName } = await supabase
            .from('kasir')
            .select('id, profile_id')
            .eq('tenant_id', tid)
            .eq('nama', cleanNama)
            .maybeSingle()
          existingKasir = kByName
        }

        if (!existingKasir) {
          const { error: kasirErr } = await supabase
            .from('kasir')
            .insert({
              tenant_id: tid,
              nama: cleanNama,
              is_active: true,
              ...(createdProfileId ? { profile_id: createdProfileId } : {})
            })
          if (kasirErr) {
            console.warn('Gagal otomatis menambahkan ke tabel kasir:', kasirErr)
          }
        }
      }

      // 2. ARSITEKTUR SINKRONISASI: Otomatis tambahkan juga ke tabel karyawan_kantor (tautkan profile_id)
      if (tid) {
        try {
          let existingKk = null
          if (createdProfileId) {
            const { data: kkByProf } = await supabase
              .from('karyawan_kantor')
              .select('id')
              .eq('tenant_id', tid)
              .eq('profile_id', createdProfileId)
              .maybeSingle()
            existingKk = kkByProf
          }
          if (!existingKk) {
            const { data: kkByName } = await supabase
              .from('karyawan_kantor')
              .select('id')
              .eq('tenant_id', tid)
              .eq('nama', cleanNama)
              .maybeSingle()
            existingKk = kkByName
          }

          if (!existingKk) {
            const { error: kkInsErr } = await supabase.from('karyawan_kantor').insert({
              tenant_id: tid,
              id_karyawan: `kk_auto_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
              ...(createdProfileId ? { profile_id: createdProfileId } : {}),
              nama: cleanNama,
              role: staffForm.role,
              email: staffForm.email.trim(),
              source: 'staff_registration',
              created_at: new Date().toISOString()
            })
            if (kkInsErr) console.warn('Auto-insert to karyawan_kantor error:', kkInsErr)
          }
        } catch (kkSyncErr) {
          console.warn('Auto-insert to karyawan_kantor notice:', kkSyncErr)
        }
      }

      setSuccess(`Staf baru "${cleanNama}" (${staffForm.role}) berhasil didaftarkan dan otomatis tercatat di section Karyawan Kantor!`)
      setStaffForm({ email: '', password: '', nama: '', role: ROLES.KASIR, branchId: '' })
      
      // Muat ulang data agar tampilan Karyawan Kantor dan Staf langsung ter-update
      await loadKaryawanData()
    } catch (err) {
      setError(err.message || 'Gagal mendaftarkan staff.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="p-6 pb-24 md:pb-6 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex justify-between items-center flex-wrap gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-foreground flex items-center gap-3">
            <Users size={32} className="text-primary" />
            Kelola Karyawan
          </h1>
          <p className="text-muted text-sm mt-1">Registrasi staf baru, data upah gaji pencuci, karyawan kantor, & kru cuci</p>
        </div>
      </div>

      {/* Alert Banner */}
      {success && (
        <div className="p-4 rounded-xl bg-primary-soft border border-success/30 text-primary-soft-foreground text-sm flex items-center gap-3 animate-fade-in">
          <CheckCircle size={18} />
          <span>{success}</span>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-destructive-bg border border-destructive/30 text-destructive text-sm flex items-center gap-3 animate-fade-in">
          <AlertCircle size={18} />
          <span>{error}</span>
        </div>
      )}

      {/* Navigation Tab (Filtered by Tenant Model) */}
      <div className="flex gap-2 overflow-x-auto pb-1.5 border-b border-border scrollbar-thin">
        {features.hasCarwash && (
          <button
            onClick={() => { setActiveTab('wages'); setError(''); setSuccess('') }}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 ${
              activeTab === 'wages' ? 'bg-primary text-primary-foreground font-bold shadow-sm' : 'text-muted hover:text-foreground'
            }`}
          >
            Laporan Gaji Cuci
          </button>
        )}
        {features.hasCarwash && (
          <button
            onClick={() => { setActiveTab('crew'); setError(''); setSuccess('') }}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 ${
              activeTab === 'crew' ? 'bg-primary text-primary-foreground font-bold shadow-sm' : 'text-muted hover:text-foreground'
            }`}
          >
            Karyawan Cuci
          </button>
        )}
        <button
          onClick={() => { setActiveTab('office'); setError(''); setSuccess('') }}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 ${
            activeTab === 'office' ? 'bg-primary text-primary-foreground font-bold shadow-sm' : 'text-muted hover:text-foreground'
          }`}
        >
          {features.isCafeOnly ? 'Karyawan & Staf Toko' : 'Karyawan Kantor'}
        </button>
        <button
          onClick={() => { setActiveTab('staff'); setError(''); setSuccess('') }}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 ${
            activeTab === 'staff' ? 'bg-primary text-primary-foreground font-bold shadow-sm' : 'text-muted hover:text-foreground'
          }`}
        >
          Akun Kasir & Akses
        </button>
      </div>

      {/* CONTENT TAB 1: Laporan Gaji Cuci */}
      {activeTab === 'wages' && (
        <div className="space-y-6 animate-fade-in">
          <div className="bg-surface border border-border p-6 rounded-2xl space-y-6">
            <div className="relative z-[25] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                  <DollarSign className="text-primary" size={20} />
                  <span>Laporan Gaji Karyawan Cuci Mobil</span>
                </h3>
                <p className="text-xs text-muted-dark mt-1">Akumulasi upah karyawan cuci dari transaksi berstatus Selesai</p>
              </div>

              {/* Date Filters with InteractiveCalendar & Tambah Staf CTA */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setActiveTab(features.hasCarwash ? 'crew' : 'office')}
                  className="flex items-center gap-1.5 px-3.5 py-2 bg-primary hover:bg-primary-hover text-primary-foreground font-bold rounded-xl text-xs transition-all shadow-md shadow-sm cursor-pointer active:scale-[0.98]"
                >
                  <UserPlus size={14} />
                  <span>+ Tambah Staf</span>
                </button>

                <div className="relative flex items-center text-xs">
                  <button
                    type="button"
                    onClick={() => setShowWagesCalendar(!showWagesCalendar)}
                    className="flex items-center gap-2 px-4 py-2 bg-subsurface hover:bg-surface-hover border border-border hover:border-border-hover text-muted hover:text-foreground rounded-xl font-bold transition-all text-xs"
                  >
                    <Calendar size={14} className="text-primary" />
                    <span>Periode Gaji: {wagesStartDate || 'Mulai'} s/d {wagesEndDate || 'Selesai'}</span>
                  </button>

                  {showWagesCalendar && (
                    <div className="fixed inset-x-3 top-28 sm:inset-x-auto sm:absolute sm:right-0 sm:top-full sm:mt-2 z-30 flex justify-center sm:block">
                      <InteractiveCalendar
                        startDate={wagesStartDate}
                        endDate={wagesEndDate}
                        onChange={(start, end) => {
                          setWagesStartDate(start)
                          setWagesEndDate(end)
                        }}
                        onClose={() => setShowWagesCalendar(false)}
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Main Wages Summary Table (Full Width) */}
            <div className="space-y-6">
              <TableContainer>
                <Table dense>
                  <thead>
                    <tr className="border-b border-border text-muted-dark font-semibold text-[10px] uppercase tracking-wider bg-subsurface">
                      <th className="p-4">Nama Pencuci</th>
                      <th className="p-4 text-center">Jumlah Cuci (Mobil)</th>
                      <th className="p-4 text-right">Gaji Kotor (Rp)</th>
                      <th className="p-4 text-right">Potongan / Kasbon (Rp)</th>
                      <th className="p-4 text-right text-primary">Sisa Gaji Bersih (Rp)</th>
                      <th className="p-4 text-center">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {wagesSummary.map((item) => (
                      <tr 
                        key={item.key} 
                        className={`hover:bg-surface-hover transition-colors ${
                          selectedWageWorker === item.key ? 'bg-primary-soft' : ''
                        }`}
                      >
                        <td className="p-4 font-bold text-foreground text-sm">{item.name}</td>
                        <td className="p-4 text-center font-bold text-foreground text-sm font-mono">{item.totalCars}</td>
                        <td className="p-4 text-right text-foreground text-sm font-mono">{formatRupiah(item.totalWage)}</td>
                        <td className="p-4 text-right text-destructive text-sm font-mono">-{formatRupiah(item.totalWithdrawals)}</td>
                        <td className={`p-4 text-right font-black text-sm font-mono ${item.netWage <= 0 ? 'text-muted-dark line-through' : 'text-primary'}`}>
                          {formatRupiah(item.netWage)}
                        </td>
                        <td className="p-4 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              onClick={() => handleOpenPayModal(item)}
                              disabled={item.netWage <= 0}
                              className="px-2.5 py-1 bg-success-bg hover:bg-primary-hover border border-success/30 text-success font-bold rounded-lg text-[11px] transition-all active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1 cursor-pointer"
                              title="Eksekusi Bayar Gaji Pencuci"
                            >
                              <DollarSign size={12} />
                              <span>Bayar Gaji</span>
                            </button>
                            <button
                              onClick={() => setSelectedWageWorker(item.key)}
                              className="px-2.5 py-1 bg-subsurface hover:bg-surface-hover border border-border text-muted hover:text-foreground font-bold rounded-lg text-[11px] transition-all cursor-pointer"
                            >
                              Rincian
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </TableContainer>

              {/* Rincian Riwayat di Bawah (Full Width) */}
              {selectedWageWorker && selectedWorkerDetails && (
                <div id="print-area" className="bg-surface border border-border p-6 rounded-xl space-y-6 animate-fade-in">
                  <div className="border-b border-border pb-3 flex justify-between items-center">
                    <div>
                      <h4 className="font-extrabold text-base text-foreground">Detail Riwayat Pekerjaan: {selectedWorkerDetails.name}</h4>
                      <p className="text-xs text-muted-dark mt-0.5 font-medium">Rincian upah lengkap pada periode {wagesStartDate} s/d {wagesEndDate}</p>
                    </div>
                    <div className="flex gap-2">
                      <button 
                        onClick={() => handleOpenPayModal(selectedWorkerDetails)}
                        disabled={loading || (selectedWorkerDetails?.netWage || 0) <= 0}
                        className="px-3 py-1.5 bg-primary hover:bg-primary-soft disabled:opacity-50 text-primary-foreground text-xs font-bold rounded-lg transition-all active:scale-[0.98] flex items-center gap-1.5"
                      >
                        Bayar Gaji
                      </button>
                      <button 
                        onClick={() => window.print()}
                        className="px-3 py-1.5 bg-primary hover:bg-primary-soft text-primary-foreground text-xs font-bold rounded-lg transition-all active:scale-[0.98] flex items-center gap-1.5"
                      >
                        Cetak PDF
                      </button>
                      <button 
                        onClick={() => setSelectedWageWorker(null)}
                        className="px-3 py-1.5 bg-subsurface hover:bg-surface-hover text-muted hover:text-foreground text-xs font-bold rounded-lg border border-border transition-colors"
                      >
                        Tutup Riwayat
                      </button>
                    </div>
                  </div>

                  {/* Info Card Summary */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 p-4 rounded-xl bg-subsurface border border-border text-xs">
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-muted-dark block font-bold">Nama Pekerja</span>
                      <span className="text-sm font-bold text-foreground">{selectedWorkerDetails.name}</span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-muted-dark block font-bold">Total Pekerjaan</span>
                      <span className="text-sm font-bold text-foreground font-mono">{selectedWorkerDetails?.totalCars || 0} Mobil</span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-muted-dark block font-bold">Gaji Kotor</span>
                      <span className="text-sm font-bold text-foreground font-mono">{formatRupiah(selectedWorkerDetails?.totalWage || 0)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-muted-dark block font-bold">Total Potongan/Kasbon</span>
                      <span className="text-sm font-bold text-destructive font-mono">-{formatRupiah(selectedWorkerDetails?.totalWithdrawals || 0)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-primary block font-bold">Sisa Gaji Bersih</span>
                      <span className="text-sm font-black text-primary font-mono">
                        {formatRupiah(selectedWorkerDetails?.netWage || 0)}
                      </span>
                    </div>
                  </div>

                  {/* Job List Title */}
                  <div className="space-y-2">
                    <h5 className="text-xs font-bold text-muted uppercase tracking-wider">1. Rincian Pekerjaan Cuci</h5>
                    {/* Full Table of History details */}
                    <TableContainer>
                <Table dense>
                        <thead>
                          <tr className="border-b border-border text-muted-dark font-semibold text-[10px] uppercase tracking-wider bg-subsurface">
                            <th className="p-4">Tanggal & Waktu</th>
                            <th className="p-4">Plat Nomor</th>
                            <th className="p-4">Paket Cuci</th>
                            <th className="p-4">Varian & Ukuran</th>
                            <th className="p-4">Porsi Cuci</th>
                            <th className="p-4 text-right">Total Transaksi</th>
                            <th className="p-4 text-right">Bagian Upah</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {selectedWorkerDetails?.details.length === 0 ? (
                            <tr>
                              <td colSpan="7" className="p-8 text-center text-muted-dark italic">
                                Tidak ada riwayat pekerjaan.
                              </td>
                            </tr>
                          ) : (
                            selectedWorkerDetails?.details.map((job) => {
                              const dateParts = job.tanggal ? String(job.tanggal).split('T')[0].split('-') : []
                              const formattedDate = dateParts.length === 3
                                ? `${parseInt(dateParts[2], 10)} ${['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'][parseInt(dateParts[1], 10) - 1]} ${dateParts[0]}`
                                : (job.tanggal || '');

                              let formattedJam = job.jam ? job.jam.substring(0, 5) : ''
                              if (!formattedJam && job.created_at) {
                                const d = new Date(job.created_at)
                                if (!isNaN(d.getTime())) {
                                  formattedJam = d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
                                }
                              }
                              if (!formattedJam) formattedJam = '--:--'

                              const timeStr = `${formattedDate} ${formattedJam}`

                              return (
                                <tr 
                                  key={job.id} 
                                  onClick={() => setSelectedJobForCrosscheck(job)}
                                  className="hover:bg-surface-hover cursor-pointer transition-colors"
                                  title="Klik untuk rincian crosscheck transaksi"
                                >
                                  <td className="p-4 text-muted font-mono">{timeStr}</td>
                                  <td className="p-4 font-mono font-bold text-primary uppercase">{job.platNomor || 'PLAT KOSONG'}</td>
                                  <td className="p-4 font-bold text-foreground">{job.paket}</td>
                                  <td className="p-4 text-muted">{job.variant} • {job.ukuran}</td>
                                  <td className="p-4 font-medium text-foreground">
                                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                      job.split.includes('Split') 
                                        ? 'bg-warning-bg text-warning' 
                                        : 'bg-success-bg text-primary'
                                    }`}>
                                      {job.split}
                                    </span>
                                  </td>
                                  <td className="p-4 text-right text-muted font-mono">{formatRupiah(job.totalHarga)}</td>
                                  <td className="p-4 text-right font-black text-primary font-mono">{formatRupiah(job.shareWage)}</td>
                                </tr>
                              )
                            })
                          )}
                        </tbody>
                      </Table>
              </TableContainer>
                  </div>

                  {/* Withdrawal List Title */}
                  <div className="space-y-2">
                    <h5 className="text-xs font-bold text-muted uppercase tracking-wider">2. Riwayat Pengambilan Kasbon & Payout Gaji</h5>
                    <TableContainer>
                <Table dense>
                        <thead>
                          <tr className="border-b border-border text-muted-dark font-semibold text-[10px] uppercase tracking-wider bg-subsurface">
                            <th className="p-4">Tanggal Payout</th>
                            <th className="p-4">Keterangan Pengeluaran</th>
                            <th className="p-4">Sumber Dana (POS)</th>
                            <th className="p-4 text-right">Nominal Keluar</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {selectedWorkerDetails?.withdrawalsList.length === 0 ? (
                            <tr>
                              <td colSpan="4" className="p-8 text-center text-muted-dark italic">
                                Belum ada kasbon atau pembayaran gaji tercatat di cashflow pada periode ini.
                              </td>
                            </tr>
                          ) : (
                            selectedWorkerDetails?.withdrawalsList.map((w, idx) => (
                              <tr key={w.id || idx} className="hover:bg-surface-hover">
                                <td className="p-4 text-muted font-mono">
                                  {new Date(w.tanggal).toLocaleDateString('id-ID', {
                                    day: 'numeric',
                                    month: 'long',
                                    year: 'numeric'
                                  })}
                                </td>
                                <td className="p-4 text-foreground">{w.keterangan}</td>
                                <td className="p-4 font-mono font-bold text-muted">{w.pos}</td>
                                <td className="p-4 text-right font-bold text-destructive font-mono">-{formatRupiah(w.nominal)}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </Table>
              </TableContainer>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* CONTENT TAB 2: Daftar Karyawan Cuci */}
      {activeTab === 'crew' && (
        <div className="bg-surface border border-border p-6 rounded-2xl max-w-4xl mx-auto space-y-6 animate-fade-in">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-4">
            <div>
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <Users className="text-primary" size={20} />
                <span>Daftar Karyawan Cuci Mobil (Pencuci)</span>
              </h3>
              <p className="text-xs text-muted-dark mt-1">
                Kelola kru cuci mobil yang aktif. Daftar ini digunakan sebagai referensi pencucian di Kasir POS.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Form Tambah Karyawan */}
            <div className="bg-surface border border-border p-5 rounded-xl h-fit space-y-4">
              <h4 className="font-bold text-sm text-foreground">Tambah Karyawan Baru</h4>
              <form onSubmit={handleAddKaryawanCuci} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-[10px] text-muted-dark font-bold uppercase tracking-wider block">
                    Nama Karyawan
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Contoh: RIO"
                    value={newKaryawanCuci}
                    onChange={(e) => setNewKaryawanCuci(e.target.value)}
                    className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm focus:outline-none focus:border-ring font-bold uppercase font-sans tracking-wide"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 bg-primary hover:bg-primary-soft active:scale-[0.98] text-primary-foreground font-bold rounded-lg text-xs transition-all shadow-md shadow-sm"
                >
                  Tambah Karyawan
                </button>
              </form>
            </div>

            {/* List Karyawan */}
            <TableContainer className="md:col-span-2">
              <Table dense>
                <thead>
                  <tr className="border-b border-border text-muted-dark font-semibold text-[10px] uppercase tracking-wider bg-subsurface">
                    <th className="p-4">Nama Karyawan</th>
                    <th className="p-4 text-center">Tanggal Terdaftar</th>
                    <th className="p-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {karyawanCuciList.length === 0 ? (
                    <tr>
                      <td colSpan="3" className="p-8 text-center text-xs text-muted-dark font-medium italic">
                        Belum ada karyawan cuci terdaftar.
                      </td>
                    </tr>
                  ) : (
                    karyawanCuciList.map((k) => (
                      <tr key={k.id} className="hover:bg-surface-hover transition-colors">
                        <td className="p-4 font-bold text-foreground text-sm">{k.nama}</td>
                        <td className="p-4 text-center text-xs text-muted font-mono">
                          {new Date(k.created_at).toLocaleDateString('id-ID', {
                            day: 'numeric',
                            month: 'long',
                            year: 'numeric'
                          })}
                        </td>
                        <td className="p-4 text-right">
                          <button
                            onClick={() => handleDeleteKaryawanCuci(k.id, k.nama)}
                            className="px-2.5 py-1 bg-subsurface hover:bg-destructive-bg text-destructive border border-border hover:border-destructive/50 rounded-lg text-[10px] font-bold transition-all active:scale-[0.98]"
                          >
                            Hapus
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </Table>
              </TableContainer>
          </div>
        </div>
      )}

      {/* CONTENT TAB 3: Daftar Karyawan Kantor */}
      {activeTab === 'office' && (
        <div className="bg-surface border border-border p-6 rounded-2xl max-w-5xl mx-auto space-y-6 animate-fade-in">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-4">
            <div>
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <Briefcase className="text-primary" size={20} />
                <span>Daftar Karyawan Kantor</span>
              </h3>
              <p className="text-xs text-muted-dark mt-1">
                Kelola daftar karyawan bagian kantor & staf operasional. Terintegrasi langsung dengan data registrasi staf baru.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="px-3 py-1 rounded-lg bg-subsurface border border-border text-xs text-foreground font-semibold flex items-center gap-1.5">
                <Users size={14} className="text-primary" />
                <span>Total: {karyawanKantorList.length} Orang</span>
              </span>
            </div>
          </div>

          {/* Banner Integrasi Otomatis */}
          <div className="p-4 rounded-xl bg-primary-soft border border-primary/30 text-primary-soft-foreground text-xs flex items-start gap-3">
            <Briefcase size={18} className="shrink-0 mt-0.5 text-primary" />
            <div className="space-y-0.5">
              <p className="font-bold text-foreground">Sinkronisasi Otomatis Aktif</p>
              <p className="text-foreground leading-relaxed">
                Section Karyawan Kantor ini <strong>otomatis terisi</strong> jika ada data dari section <strong>Daftar Staf Baru</strong>. Anda juga dapat menambahkan staf operasional kantor non-login secara manual menggunakan form di bawah.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Form Tambah Karyawan Kantor Manual */}
            <div className="lg:col-span-4 bg-surface border border-border p-5 rounded-xl h-fit space-y-4">
              <div>
                <h4 className="font-bold text-sm text-foreground flex items-center gap-2">
                  <Plus size={16} className="text-primary" />
                  <span>Tambah Karyawan Manual</span>
                </h4>
                <p className="text-[11px] text-muted-dark mt-1">
                  Untuk staf kantor/operasional yang tidak memerlukan akses login aplikasi.
                </p>
              </div>
              <form onSubmit={handleAddKaryawanKantor} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-[10px] text-muted-dark font-bold uppercase tracking-wider block">
                    Nama Karyawan
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Contoh: INDAH"
                    value={newKaryawanKantor}
                    onChange={(e) => setNewKaryawanKantor(e.target.value)}
                    className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm focus:outline-none focus:border-ring font-bold uppercase font-sans tracking-wide"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 bg-primary hover:bg-primary-soft active:scale-[0.98] text-primary-foreground font-bold rounded-lg text-xs transition-all shadow-md shadow-sm"
                >
                  Tambah Karyawan
                </button>
              </form>
            </div>

            {/* List Karyawan Kantor */}
            <TableContainer className="lg:col-span-8">
              <Table dense>
                <thead>
                  <tr className="border-b border-border text-muted-dark font-semibold text-[10px] uppercase tracking-wider bg-subsurface">
                    <th className="p-3.5">Nama Karyawan</th>
                    <th className="p-3.5">Peran / Jabatan</th>
                    <th className="p-3.5">Sumber Data</th>
                    <th className="p-3.5 text-center">Terdaftar</th>
                    <th className="p-3.5 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {karyawanKantorList.length === 0 ? (
                    <tr>
                      <td colSpan="5" className="p-8 text-center text-xs text-muted-dark font-medium italic">
                        Belum ada karyawan kantor terdaftar.
                      </td>
                    </tr>
                  ) : (
                    karyawanKantorList.map((k, idx) => {
                      const roleBadge = getRoleBadgeConfig(k.role)
                      const isAutoSync = k.source === 'staff_registration' || k.email
                      const isOwnerProtected = k.role === ROLES.OWNER && profile?.role !== ROLES.SUPER_ADMIN
                      return (
                        <tr key={k.id || idx} className="hover:bg-surface-hover transition-colors">
                          <td className="p-3.5">
                            <div className="font-bold text-foreground text-sm">{k.nama}</div>
                            {k.email && (
                              <div className="text-[11px] text-muted-dark font-mono mt-0.5">
                                {formatStaffLoginHandle(k.email)}
                              </div>
                            )}
                          </td>
                          <td className="p-3.5">
                            <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-semibold border ${roleBadge.bgClass}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${roleBadge.dotClass}`} />
                              <span>{roleBadge.label}</span>
                            </span>
                          </td>
                          <td className="p-3.5">
                            {isAutoSync ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-primary-soft border border-primary/30 text-primary-soft-foreground text-[10px] font-medium">
                                <CheckCircle size={11} />
                                <span>Daftar Staf Baru</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-subsurface border border-border text-muted text-[10px] font-medium">
                                <span>Manual</span>
                              </span>
                            )}
                          </td>
                          <td className="p-3.5 text-center text-xs text-muted font-mono">
                            {k.created_at ? new Date(k.created_at).toLocaleDateString('id-ID', {
                              day: 'numeric',
                              month: 'short',
                              year: 'numeric'
                            }) : '-'}
                          </td>
                          <td className="p-3.5 text-right">
                            {isOwnerProtected ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-subsurface border border-border text-muted-dark text-[10px] font-semibold">
                                <Lock size={11} />
                                <span>Owner Terlindungi</span>
                              </span>
                            ) : (
                              <button
                                onClick={() => handleDeleteKaryawanKantor(k.id, k.nama, k)}
                                className="px-2.5 py-1 bg-subsurface hover:bg-destructive-bg text-destructive border border-border hover:border-destructive/50 rounded-lg text-[10px] font-bold transition-all active:scale-[0.98]"
                              >
                                {isAutoSync ? 'Nonaktifkan' : 'Hapus'}
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </Table>
              </TableContainer>
          </div>
        </div>
      )}

      {/* CONTENT TAB 4: Registrasi Staff */}
      {activeTab === 'staff' && (
        <div className="max-w-5xl mx-auto space-y-6 animate-fade-in">
          <CoOwnerInviteCard activeTenant={activeTenant} profile={profile} />

          {/* Header & Banner Penjelas Integrasi */}
          <div className="bg-surface border border-border p-6 rounded-2xl space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                  <UserPlus className="text-primary" />
                  <span>Daftarkan Staf Baru</span>
                </h3>
                <p className="text-xs text-muted-dark mt-1">
                  Buat akun login staf dan kasir. Akun staf baru otomatis tercatat ke dalam section Karyawan Kantor.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-3 py-1 rounded-lg bg-subsurface border border-border text-xs text-foreground font-semibold flex items-center gap-1.5">
                  <UserCheck size={14} className="text-primary" />
                  <span>Staf Terdaftar: {staffList.length} Akun</span>
                </span>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-primary-soft border border-success/30 text-primary-soft-foreground text-xs flex items-start gap-3">
              <Briefcase size={18} className="shrink-0 mt-0.5 text-primary" />
              <div className="space-y-0.5">
                <p className="font-bold text-foreground">Otomatis Terintegrasi ke Karyawan Kantor</p>
                <p className="text-foreground leading-relaxed">
                  Setiap staf yang didaftarkan di form ini akan <strong>langsung mengisi section Karyawan Kantor</strong> secara otomatis tanpa perlu penginputan manual berulang.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Form Registrasi Staf */}
            <div className="lg:col-span-5 bg-surface border border-border p-6 rounded-2xl space-y-5 h-fit">
              <div>
                <h4 className="font-bold text-sm text-foreground flex items-center gap-2">
                  <UserPlus size={16} className="text-primary" />
                  <span>Form Pendaftaran Akun Staf</span>
                </h4>
                <p className="text-[11px] text-muted-dark mt-1">
                  Kredensial login dapat digunakan untuk masuk ke RelayPOS.
                </p>
              </div>

              <form onSubmit={handleRegisterStaff} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Nama Lengkap Staf
                  </label>
                  <input
                    type="text"
                    placeholder="Ketik nama (misal: Alexa Syafa)"
                    value={staffForm.nama}
                    onChange={(e) => setStaffForm(prev => ({ ...prev, nama: e.target.value }))}
                    className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm focus:outline-none focus:border-ring font-bold tracking-wide"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Username / Email Login
                  </label>
                  <input
                    type="text"
                    placeholder="Masukkan username (tanpa spasi)..."
                    value={staffForm.email}
                    onChange={(e) => setStaffForm(prev => ({ ...prev, email: e.target.value }))}
                    className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm focus:outline-none focus:border-ring font-mono"
                    required
                  />
                  <p className="text-[11px] text-muted-dark mt-1">
                    Jika mengisi username tanpa email, staf login memakai format <span className="font-mono text-muted">username.kode-toko</span> yang tampil di daftar sebelah kanan.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Kata Sandi
                  </label>
                  <input
                    type="password"
                    placeholder="Minimal 8 karakter"
                    minLength={8}
                    autoComplete="new-password"
                    value={staffForm.password}
                    onChange={(e) => setStaffForm(prev => ({ ...prev, password: e.target.value }))}
                    className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm focus:outline-none focus:border-ring font-mono"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Peran Hak Akses (Role)
                  </label>
                  <select
                    value={staffForm.role}
                    onChange={(e) => setStaffForm(prev => ({ ...prev, role: e.target.value }))}
                    className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm focus:outline-none focus:border-ring"
                  >
                    <option value="Kasir">Kasir (Akses Transaksi POS &amp; Antrean Cabang)</option>
                    <option value="Staff Kantor">Staff Kantor (Gudang &amp; Stok Cabang)</option>
                    {isTenantWideManager(profile?.role) && (
                      <option value="Admin">Admin Cabang (Supervisor Terbatas 1 Cabang)</option>
                    )}
                    {(profile?.role === ROLES.OWNER || profile?.role === ROLES.SUPER_ADMIN) && (
                      <>
                        <option value="Admin Pusat">Admin Pusat (Semua Cabang dalam 1 Tenant)</option>
                        <option value="Owner">Owner (Akses Penuh Seluruh Modul &amp; Finansial)</option>
                      </>
                    )}
                  </select>
                </div>

                {isTenantWideManager(profile?.role) && tenantBranches.length > 1 && (
                  <div>
                    <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                      Penempatan Cabang
                    </label>
                    <select
                      value={staffForm.branchId}
                      onChange={(e) => setStaffForm(prev => ({ ...prev, branchId: e.target.value }))}
                      className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm focus:outline-none focus:border-ring"
                    >
                      <option value="">Cabang Utama (Default)</option>
                      {tenantBranches.map((br) => (
                        <option key={br.id} value={br.id}>
                          {br.nama}{br.kode ? ` (${br.kode})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 bg-primary hover:bg-primary-soft active:scale-[0.98] text-primary-foreground font-bold rounded-xl shadow-lg shadow-sm transition-all text-sm mt-2 disabled:opacity-50"
                >
                  {loading ? 'Mendaftarkan...' : 'Registrasikan Akun Staf'}
                </button>
              </form>
            </div>

            {/* Tabel Daftar Akun Staf Terdaftar */}
            <div className="lg:col-span-7 bg-surface border border-border p-6 rounded-2xl space-y-4">
              <div className="flex justify-between items-center">
                <div>
                  <h4 className="font-bold text-sm text-foreground flex items-center gap-2">
                    <Shield size={16} className="text-primary" />
                    <span>Daftar Akun Staf Terdaftar</span>
                  </h4>
                  <p className="text-[11px] text-muted-dark mt-1">
                    Seluruh akun staf yang aktif dan otomatis mengisi section Karyawan Kantor.
                  </p>
                </div>
              </div>

              <TableContainer>
                <Table dense>
                  <thead>
                    <tr className="border-b border-border text-muted-dark font-semibold text-[10px] uppercase tracking-wider bg-subsurface">
                      <th className="p-3.5">Nama & Username Login</th>
                      <th className="p-3.5">Peran Hak Akses</th>
                      <th className="p-3.5 text-center">Status</th>
                      <th className="p-3.5 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {staffList.length === 0 ? (
                      <tr>
                        <td colSpan="4" className="p-8 text-center text-xs text-muted-dark font-medium italic">
                          Belum ada staf terdaftar di sistem.
                        </td>
                      </tr>
                    ) : (
                      staffList.map((staf, idx) => {
                        const badge = getRoleBadgeConfig(staf.role)
                        const isActive = staf.is_active !== false
                        const isOwnerRow = staf.role === ROLES.OWNER || staf.role === ROLES.SUPER_ADMIN
                        const isCallerOwnerOrSuper = profile?.role === ROLES.OWNER || profile?.role === ROLES.SUPER_ADMIN
                        const isCallerAdminPusat = profile?.role === ROLES.ADMIN_PUSAT
                        const canManageRole =
                          (isCallerOwnerOrSuper && (!isOwnerRow || profile?.role === ROLES.SUPER_ADMIN)) ||
                          (isCallerAdminPusat && !isOwnerRow && staf.role !== ROLES.ADMIN_PUSAT)
                        const canToggleStatus =
                          (isCallerOwnerOrSuper || isCallerAdminPusat || profile?.role === ROLES.ADMIN) &&
                          (!isOwnerRow || profile?.role === ROLES.SUPER_ADMIN) &&
                          !(isCallerAdminPusat && staf.role === ROLES.ADMIN_PUSAT) &&
                          !(profile?.role === ROLES.ADMIN && (staf.role === ROLES.ADMIN || staf.role === ROLES.ADMIN_PUSAT))

                        return (
                          <tr
                            key={staf.id || idx}
                            className={`hover:bg-surface-hover transition-colors ${!isActive ? 'opacity-60' : ''}`}
                          >
                            <td className="p-3.5">
                              <div className="font-bold text-foreground text-sm">{staf.nama}</div>
                              <div className="text-[11px] text-muted-dark font-mono">
                                {formatStaffLoginHandle(staf.email)}
                              </div>
                            </td>
                            <td className="p-3.5">
                              {canManageRole ? (
                                <select
                                  value={staf.role || 'Kasir'}
                                  onChange={(e) => handleChangeStaffRole(staf, e.target.value)}
                                  disabled={loading}
                                  aria-label={`Ubah peran ${staf.nama}`}
                                  className="bg-subsurface border border-border hover:border-border-active rounded-lg py-1 px-2 text-xs font-semibold text-foreground focus:outline-none focus:border-ring"
                                >
                                  <option value="Kasir">Kasir</option>
                                  <option value="Admin">Admin Cabang (1 Cabang)</option>
                                  {isCallerOwnerOrSuper && (
                                    <option value="Admin Pusat">Admin Pusat (Semua Cabang)</option>
                                  )}
                                  <option value="Staff Kantor">Staff Kantor</option>
                                </select>
                              ) : (
                                <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-semibold border ${badge.bgClass}`}>
                                  <span className={`w-1.5 h-1.5 rounded-full ${badge.dotClass}`} />
                                  <span>{badge.label}</span>
                                </span>
                              )}
                            </td>
                            <td className="p-3.5 text-center">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                  isActive
                                    ? 'bg-success-bg text-success border-success/30'
                                    : 'bg-destructive-bg text-destructive border-destructive/30'
                                }`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${isActive ? 'bg-primary' : 'bg-rose-400'}`} />
                                <span>{isActive ? 'Aktif' : 'Nonaktif'}</span>
                              </span>
                            </td>
                            <td className="p-3.5 text-right">
                              {isOwnerRow && profile?.role !== ROLES.SUPER_ADMIN ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-subsurface border border-border text-muted-dark text-[10px] font-semibold">
                                  <Lock size={11} />
                                  <span>Owner Terlindungi</span>
                                </span>
                              ) : canToggleStatus ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleStaffStatus(staf)}
                                  disabled={loading}
                                  className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition-all active:scale-[0.98] ${
                                    isActive
                                      ? 'bg-subsurface hover:bg-destructive-bg text-destructive border-border hover:border-destructive/50'
                                      : 'bg-success-bg hover:bg-primary-hover text-success border-success/30'
                                  }`}
                                >
                                  {isActive ? 'Nonaktifkan' : 'Aktifkan'}
                                </button>
                              ) : (
                                <span className="text-[10px] text-muted-dark font-mono">-</span>
                              )}
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </Table>
              </TableContainer>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Bayar Gaji Karyawan */}
      {showPayModal && (
        <div className="fixed inset-0 bg-subsurface flex items-center justify-center p-4 z-50 overflow-y-auto">
          <div className="bg-surface border border-border w-full max-w-md p-6 rounded-2xl shadow-2xl space-y-4 animate-pop-in">
            <div className="flex justify-between items-center border-b border-border pb-3">
              <div>
                <h3 className="font-extrabold text-sm text-foreground">
                  Form Pembayaran Gaji Karyawan
                </h3>
                <p className="text-[10px] text-muted-dark">Membayar langsung sisa gaji ke cashflow (Uang Owner)</p>
              </div>
              <button 
                onClick={() => setShowPayModal(false)}
                className="text-muted hover:text-foreground text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleProcessWagePayment} className="space-y-4 text-xs">
              <div className="space-y-1">
                <span className="text-[10px] text-muted-dark font-bold uppercase tracking-wider block">Nama Karyawan</span>
                <input 
                  type="text" 
                  value={payForm.workerName} 
                  disabled 
                  readOnly 
                  className="w-full bg-subsurface border border-border opacity-50 rounded-lg py-2 px-3 text-foreground text-sm font-bold"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <span className="text-[10px] text-muted-dark font-bold uppercase tracking-wider block">Sisa Gaji (Sistem)</span>
                  <span className="text-sm font-black text-primary font-mono block pt-1.5">{formatRupiah(payForm.calculatedOutstanding)}</span>
                </div>
                <div className="space-y-1">
                  <span className="text-[10px] text-muted-dark font-bold uppercase tracking-wider block">Nominal Dibayarkan</span>
                  <input 
                    type="number" 
                    required 
                    value={payForm.amountToPay} 
                    onChange={(e) => setPayForm(prev => ({ ...prev, amountToPay: e.target.value }))}
                    className="w-full bg-subsurface border border-border rounded-lg py-1.5 px-2.5 text-foreground text-sm font-bold font-mono focus:outline-none focus:border-ring"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-[10px] text-muted-dark font-bold uppercase tracking-wider block">Sumber Dana Pembayaran (Cashflow POS)</span>
                <select 
                  value={payForm.fundSource} 
                  onChange={(e) => setPayForm(prev => ({ ...prev, fundSource: e.target.value }))}
                  className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-xs font-bold focus:outline-none focus:border-ring"
                >
                  {pocketOptions.length > 0 ? (
                    pocketOptions.map((pk) => (
                      <option key={pk.id || pk.pos} value={pk.pos}>
                        {pk.label || pk.pos} ({pk.pos})
                      </option>
                    ))
                  ) : (
                    <>
                      <option value="SALDO REKENING Y">SALDO REKENING Y (Transfer Bank)</option>
                      <option value="SALDO CASH">SALDO CASH (Laci Kasir POS)</option>
                    </>
                  )}
                </select>
              </div>

              <div className="space-y-1">
                <span className="text-[10px] text-muted-dark font-bold uppercase tracking-wider block">Keterangan Transaksi</span>
                <input 
                  type="text" 
                  required 
                  placeholder="Contoh: Pelunasan Gaji RAHMAN"
                  value={payForm.note} 
                  onChange={(e) => setPayForm(prev => ({ ...prev, note: e.target.value }))}
                  className="w-full bg-subsurface border border-border rounded-lg py-2 px-3 text-foreground text-sm focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border mt-4">
                <button
                  type="button"
                  onClick={() => setShowPayModal(false)}
                  className="px-4 py-2 bg-subsurface hover:bg-surface-hover font-bold rounded-xl text-xs text-foreground transition-colors w-24"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="px-4 py-2 bg-primary hover:bg-primary-soft disabled:opacity-50 text-primary-foreground font-bold rounded-xl text-xs transition-all w-24 active:scale-[0.98] shadow-md shadow-sm"
                >
                  {loading ? 'Menyimpan...' : 'Bayar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Crosscheck Detail Mobil Cuci */}
      {selectedJobForCrosscheck && (
        <div className="fixed inset-0 bg-subsurface flex items-center justify-center p-4 z-50 overflow-y-auto">
          <div className="bg-surface border border-border w-full max-w-md p-6 rounded-2xl shadow-2xl space-y-4 animate-pop-in">
            <div className="flex justify-between items-center border-b border-border pb-3">
              <div>
                <h3 className="font-black text-sm text-primary tracking-wider uppercase font-mono">
                  Detail Transaksi Mobil {selectedJobForCrosscheck.platNomor}
                </h3>
                <p className="text-[10px] text-muted-dark">Crosscheck data transaksi & pembagian gaji</p>
              </div>
              <button 
                onClick={() => setSelectedJobForCrosscheck(null)}
                className="text-muted hover:text-foreground text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3.5 text-xs">
              <div className="grid grid-cols-2 gap-2.5">
                <div className="p-2.5 rounded-lg bg-subsurface border border-border">
                  <span className="text-[9px] text-muted-dark font-bold uppercase block">ID Transaksi</span>
                  <span className="font-mono text-[9px] font-bold text-foreground select-all">{selectedJobForCrosscheck.id}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-subsurface border border-border">
                  <span className="text-[9px] text-muted-dark font-bold uppercase block">Waktu Input</span>
                  <span className="font-mono text-[9.5px] font-semibold text-foreground">
                    {(() => {
                      const dParts = selectedJobForCrosscheck.tanggal ? String(selectedJobForCrosscheck.tanggal).split('T')[0].split('-') : []
                      const dStr = dParts.length === 3
                        ? `${parseInt(dParts[2], 10)} ${['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'][parseInt(dParts[1], 10) - 1]} ${dParts[0]}`
                        : (selectedJobForCrosscheck.tanggal || '');
                      
                      let jStr = selectedJobForCrosscheck.jam ? selectedJobForCrosscheck.jam.substring(0, 5) : ''
                      if (!jStr && selectedJobForCrosscheck.created_at) {
                        const d = new Date(selectedJobForCrosscheck.created_at)
                        if (!isNaN(d.getTime())) {
                          jStr = d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
                        }
                      }
                      return `${dStr}${jStr ? ` • ${jStr} WIB` : ''}`
                    })()}
                  </span>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-subsurface border border-border space-y-2">
                <h5 className="font-bold text-[10px] text-muted uppercase tracking-wider border-b border-border pb-1 mb-1">Spesifikasi Layanan</h5>
                <div className="flex justify-between">
                  <span className="text-muted font-medium">Jenis Paket:</span>
                  <span className="font-bold text-foreground">{selectedJobForCrosscheck.paket}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted font-medium">Ukuran & Variant:</span>
                  <span className="font-bold text-foreground">{selectedJobForCrosscheck.ukuran} • {selectedJobForCrosscheck.variant}</span>
                </div>
                <div className="flex justify-between pt-1 border-t border-border">
                  <span className="text-muted font-medium">Total Harga Jasa:</span>
                  <span className="font-black text-primary">{formatRupiah(selectedJobForCrosscheck.totalHarga)}</span>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-subsurface border border-border space-y-2">
                <h5 className="font-bold text-[10px] text-muted uppercase tracking-wider border-b border-border pb-1 mb-1">Rincian Pembagian Gaji</h5>
                <div className="flex justify-between">
                  <span className="text-muted font-medium">Kru Pencuci 1:</span>
                  <span className="font-bold text-foreground">{selectedJobForCrosscheck.rawItem?.anggota_1 || '-'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted font-medium">Kru Pencuci 2:</span>
                  <span className="font-bold text-foreground">{selectedJobForCrosscheck.rawItem?.anggota_2 || 'Tidak ada (Solo)'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted font-medium">Tipe Pengerjaan:</span>
                  <span className="font-bold text-foreground font-mono text-[10px]">{selectedJobForCrosscheck.split}</span>
                </div>
                <div className="flex justify-between pt-1 border-t border-border">
                  <span className="text-muted font-bold">Porsi Gaji Diterima:</span>
                  <span className="font-black text-primary text-sm">{formatRupiah(selectedJobForCrosscheck.shareWage)}</span>
                </div>
              </div>
            </div>

            <button
              onClick={() => setSelectedJobForCrosscheck(null)}
              className="w-full py-2.5 bg-subsurface hover:bg-surface-hover font-bold rounded-xl text-xs text-foreground transition-colors"
            >
              Tutup Rincian
            </button>
          </div>
        </div>
      )}

      {/* CUSTOM ALERT/CONFIRM MODAL */}
      {customAlert && (
        <div className="fixed inset-0 bg-subsurface flex items-center justify-center p-4 z-[9999] animate-fade-in">
          <div className="bg-surface border border-border w-full max-w-sm p-6 rounded-2xl shadow-2xl shadow-sm animate-pop-in text-center">
            <div className="mb-4">
              {customAlert.title === 'Sukses' ? (
                <div className="w-12 h-12 mx-auto rounded-full bg-success-bg flex items-center justify-center">
                  <CheckCircle className="text-primary" size={24} />
                </div>
              ) : customAlert.title === 'Error' || customAlert.title === 'Hapus Karyawan Cuci' || customAlert.title === 'Hapus Karyawan Kantor' ? (
                <div className="w-12 h-12 mx-auto rounded-full bg-destructive-bg flex items-center justify-center">
                  <AlertCircle className="text-destructive" size={24} />
                </div>
              ) : (
                <div className="w-12 h-12 mx-auto rounded-full bg-warning-bg flex items-center justify-center">
                  <AlertCircle className="text-warning" size={24} />
                </div>
              )}
            </div>
            
            <h4 className="text-base font-extrabold text-foreground mb-2">
              {customAlert.title}
            </h4>
            <p className="text-xs text-muted leading-relaxed mb-6">
              {customAlert.message}
            </p>
            
            <div className="flex justify-center gap-3">
              {customAlert.type === 'confirm' && (
                <button
                  type="button"
                  onClick={customAlert.onCancel}
                  className="px-4 py-2 bg-subsurface hover:bg-surface-hover active:scale-[0.98] text-foreground font-bold rounded-xl text-xs transition-all w-24"
                >
                  Batal
                </button>
              )}
              <button
                type="button"
                onClick={customAlert.onConfirm}
                className={`px-4 py-2 active:scale-[0.98] font-bold rounded-xl text-xs transition-all w-24 ${
                  customAlert.title === 'Error' || customAlert.title === 'Hapus Karyawan Cuci' || customAlert.title === 'Hapus Karyawan Kantor'
                    ? 'bg-destructive-solid hover:opacity-90 text-white'
                    : 'bg-primary hover:bg-primary-soft text-primary-foreground'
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

export default Karyawan
