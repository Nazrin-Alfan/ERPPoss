import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react'
import { supabase } from '../supabaseClient'
import { api } from '../services/apiAdapter'
import { DEFAULT_TENANT_ID, DEFAULT_BRANCH_ID } from '../constants/erpConfig'
import { ROLES, sanitizeRoleOverrides } from '../constants/roles'
import { evaluateLicenseStatus, resolveBillingPlan, hasLicenseFeature } from '../utils/licenseHelpers'
import { DEFAULT_RECEIPT_CONFIG, getReceiptConfig, saveReceiptConfig } from '../utils/receiptHelpers'
import { filterOwnerAccessibleTenants } from '../services/consolidationService'

const ACTIVE_TENANT_STORAGE_KEY = 'relaypos_active_tenant_id'

const AuthContext = createContext({
  user: null,
  profile: null,
  loading: true,
  activeTenant: null,
  roleOverrides: {},
  userTenants: [],
  tenantLicense: null,
  licenseStatus: null,
  isLicenseLoading: false,
  oauthError: '',
  clearOAuthError: () => {},
  loadTenantLicense: async () => {},
  startLicensePayment: async () => {},
  checkLicensePaymentStatus: async () => {},
  refreshLicense: async () => {},
  switchTenant: () => {},
  refreshTenants: async () => {},
  updateTenantRoleOverrides: async () => ({ success: false }),
  login: async () => {},
  loginWithGoogle: async () => {},
  registerTenantOwner: async () => {},
  logout: async () => {},
  registerKasir: async () => {},
})

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null)
  const [profile, setProfile] = useState(null)
  const [loading, setLoading] = useState(true)
  const [activeTenant, setActiveTenant] = useState(null)
  const [userTenants, setUserTenants] = useState([])
  const [tenantLicense, setTenantLicense] = useState(null)
  const [licenseStatus, setLicenseStatus] = useState(null)
  const [isLicenseLoading, setIsLicenseLoading] = useState(false)
  const [oauthError, setOauthError] = useState('')
  const clearOAuthError = useCallback(() => setOauthError(''), [])

  // Ref stabil untuk mencegah re-trigger siklus render cascading
  const profileRef = useRef(profile)
  profileRef.current = profile
  const userRef = useRef(user)
  userRef.current = user
  const activeTenantRef = useRef(activeTenant)
  activeTenantRef.current = activeTenant
  const switchSeqRef = useRef(0)

  // Synchronize runtime actor context with local engine (no-op in Cloud mode) for RBAC & multi-tenant containment
  useEffect(() => {
    if (profile) {
      supabase?.setActiveActorContext?.({
        role: profile.role || null,
        branchId: profile.branch_id || null,
        userId: profile.id || null,
        tenant_id: profile.tenant_id || activeTenant?.id || null,
        is_active: profile.is_active !== false
      })
    } else {
      supabase?.resetActiveActorContext?.()
    }
  }, [profile, activeTenant])

  // Helper untuk memuat lisensi tenant aktif (Stabil dengan timeout proteksi)
  const loadTenantLicense = useCallback(async (tenantId, currentProfile = null) => {
    if (!tenantId) {
      setTenantLicense(null)
      setLicenseStatus(null)
      return null
    }

    const effectiveProfile = currentProfile || profileRef.current
    const effectiveRole = effectiveProfile?.role || userRef.current?.role
    const isSuperAdmin = effectiveRole === ROLES.SUPER_ADMIN || effectiveProfile?.is_super_admin || userRef.current?.is_super_admin

    // Founder / Super Admin selalu bebas dari pembatasan lisensi
    if (isSuperAdmin) {
      const founderStatus = {
        status: 'ACTIVE',
        isActive: true,
        isGracePeriod: false,
        isExpired: false,
        isTrial: false,
        isFounder: true,
        daysRemaining: 9999,
        message: 'Founder Enterprise Master License',
        color: 'emerald'
      }
      setTenantLicense({
        tier: 'ENTERPRISE_FOUNDER',
        plan: 'enterprise',
        status: 'ACTIVE'
      })
      setLicenseStatus(founderStatus)
      return founderStatus
    }

    try {
      setIsLicenseLoading(true)
      let lic = null

      if (api.isCloud && typeof supabase.rpc === 'function') {
        const rpcPromise = supabase.rpc('fn_get_my_tenant_license_status')
        const { data: rpcLic, error: rpcErr } = await Promise.race([
          rpcPromise,
          new Promise((_, reject) => setTimeout(() => reject(new Error('License fetch timeout')), 3000))
        ])
        if (!rpcErr && rpcLic) {
          lic = rpcLic
        } else if (rpcErr && (effectiveProfile?.role === 'Owner' || effectiveProfile?.role === 'Super Admin')) {
          const { data } = await supabase
            .from('tenant_licenses')
            .select('id, tenant_id, plan, tier, status, valid_until, expires_at, max_branches, max_users, features, created_at, updated_at')
            .eq('tenant_id', tenantId)
            .order('created_at', { ascending: false })
            .limit(1)
          lic = Array.isArray(data) && data.length > 0 ? data[0] : null
        }
      } else {
        const fetchPromise = supabase
          .from('tenant_licenses')
          .select('*')
          .eq('tenant_id', tenantId)
          .order('created_at', { ascending: false })
          .limit(1)

        // Timeout 3 detik agar tidak memblokir UI jika koneksi lambat
        const { data } = await Promise.race([
          fetchPromise,
          new Promise((_, reject) => setTimeout(() => reject(new Error('License fetch timeout')), 3000))
        ])
        lic = Array.isArray(data) && data.length > 0 ? data[0] : null
      }

      setTenantLicense(lic)
      const evaluated = evaluateLicenseStatus(lic)
      setLicenseStatus(evaluated)
      return evaluated
    } catch (err) {
      console.warn('Gagal memuat lisensi tenant:', err?.message || err)
      const fallback = evaluateLicenseStatus(null)
      setTenantLicense(null)
      setLicenseStatus(fallback)
      return fallback
    } finally {
      setIsLicenseLoading(false)
    }
  }, [])

  // Helper untuk memuat daftar tenant dan menentukan tenant aktif
  const loadTenantsForUser = useCallback(async (currentProfile = null) => {
    const prof = currentProfile || profileRef.current
    try {
      const fetchTenants = supabase.from('tenants').select('*')
      const fetchMemberships = prof?.id
        ? supabase.from('tenant_memberships').select('tenant_id').eq('user_id', prof.id)
        : Promise.resolve({ data: [] })

      const [tenantsRes, membershipsRes] = await Promise.all([
        Promise.race([
          fetchTenants,
          new Promise((_, reject) => setTimeout(() => reject(new Error('Tenants fetch timeout')), 3000))
        ]),
        Promise.race([
          fetchMemberships,
          new Promise((resolve) => setTimeout(() => resolve({ data: [] }), 2500))
        ]).catch(() => ({ data: [] }))
      ])

      const { data: allTenants, error } = tenantsRes
      if (error) throw error

      const tenantList = Array.isArray(allTenants) ? allTenants : []
      const membershipTenantIds = new Set(
        (Array.isArray(membershipsRes?.data) ? membershipsRes.data : [])
          .map((m) => m?.tenant_id)
          .filter(Boolean)
      )
      let allowedTenants = []

      const role = prof?.role || ROLES.KASIR
      const fallbackDefaultTenant = api.isCloud ? null : DEFAULT_TENANT_ID
      const userTenantId = prof?.tenant_id || fallbackDefaultTenant

      if (role === ROLES.SUPER_ADMIN) {
        // Super admin memiliki akses penuh ke semua tenant
        allowedTenants = tenantList.length > 0 ? tenantList : (
          fallbackDefaultTenant
            ? [{ id: fallbackDefaultTenant, nama: 'RelayPOS Enterprise', slug: 'relaypos-enterprise', plan: 'ENTERPRISE', status: 'ACTIVE' }]
            : []
        )
      } else if (role === ROLES.OWNER) {
        // Owner mengakses outlet miliknya melalui profil, tenant_memberships, maupun RLS Cloud
        const myTenants = filterOwnerAccessibleTenants({
          tenants: tenantList,
          profile: prof,
          membershipTenantIds,
          trustRlsResult: api.isCloud
        })

        allowedTenants = myTenants.length > 0 ? myTenants : (
          userTenantId
            ? [{ id: userTenantId, nama: prof?.nama ? `Outlet ${prof.nama}` : 'Outlet Utama Owner', slug: 'outlet-owner', plan: 'ENTERPRISE', status: 'ACTIVE' }]
            : []
        )
      } else {
        // Kasir dan Staf 100% terkunci pada tenant_id profil mereka
        allowedTenants = userTenantId ? tenantList.filter(t => t.id === userTenantId) : []
        if (allowedTenants.length === 0 && userTenantId) {
          allowedTenants = [{ id: userTenantId, nama: 'Outlet Toko Kasir', slug: 'outlet-kasir', plan: 'BASIC', status: 'ACTIVE' }]
        }
      }

      // Pastikan seluruh tenant memiliki business_type
      const normalizedTenants = allowedTenants.map((t) => {
        if (!t.business_type) {
          const text = `${t.nama || ''} ${t.slug || ''}`.toLowerCase()
          let bType = 'HYBRID'
          if (text.includes('cafe') || text.includes('kopi') || text.includes('resto') || text.includes('bistro')) {
            bType = 'CAFE'
          } else if (text.includes('carwash') || text.includes('cuci') || text.includes('wash') || text.includes('detailing')) {
            bType = 'CARWASH'
          }
          return { ...t, business_type: bType }
        }
        return t
      })

      setUserTenants(normalizedTenants)

      // Cek apakah ada tenant yang tersimpan sebelumnya di localStorage
      const savedTenantId = localStorage.getItem(ACTIVE_TENANT_STORAGE_KEY)
      let resolvedTenant = normalizedTenants.find(t => t.id === savedTenantId)

      // Jika role Kasir, wajib abaikan storage yang tidak sesuai dan gunakan tenant miliknya
      if (role === ROLES.KASIR || !resolvedTenant) {
        resolvedTenant = normalizedTenants.find(t => t.id === userTenantId) || normalizedTenants[0]
      }

      if (resolvedTenant) {
        if (
          api.isCloud &&
          resolvedTenant.id &&
          resolvedTenant.id !== prof?.tenant_id &&
          (role === ROLES.OWNER || role === ROLES.SUPER_ADMIN) &&
          typeof supabase.rpc === 'function'
        ) {
          try {
            const { data: syncRes, error: syncErr } = await supabase.rpc('fn_switch_active_tenant', {
              p_tenant_id: resolvedTenant.id
            })
            if (syncErr) {
              console.warn('Gagal menyinkronkan tenant tersimpan ke server, fallback ke tenant profil:', syncErr)
              resolvedTenant = normalizedTenants.find(t => t.id === userTenantId) || resolvedTenant
            } else if (syncRes?.branch_id || syncRes?.tenant_id) {
              const syncedTenantId = resolvedTenant.id
              setProfile(prev => prev ? {
                ...prev,
                tenant_id: syncedTenantId,
                branch_id: syncRes.branch_id || prev.branch_id
              } : prev)
            }
          } catch (err) {
            console.warn('Error syncing saved tenant on bootstrap:', err)
          }
        }

        setActiveTenant(resolvedTenant)
        localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, resolvedTenant.id)
        supabase?.setActiveTenantId?.(resolvedTenant.id)
        await loadTenantLicense(resolvedTenant.id, prof)

        // Sinkronkan identitas cabang aktif ke header struk jika masih memakai nilai default
        try {
          const { data: branchRows } = await supabase
            .from('branches')
            .select('nama, alamat, telepon, is_main, kode')
            .eq('tenant_id', resolvedTenant.id)
          const mainBranch = Array.isArray(branchRows)
            ? branchRows.find((b) => b.is_main || b.kode === 'MAIN') || branchRows[0]
            : null
          const currentCfg = getReceiptConfig()
          const dbCfg = resolvedTenant.receipt_config && typeof resolvedTenant.receipt_config === 'object'
            ? resolvedTenant.receipt_config
            : null
          const patch = { ...(dbCfg || {}) }
          if (!dbCfg?.storeName && resolvedTenant.nama && currentCfg.storeName === DEFAULT_RECEIPT_CONFIG.storeName) {
            patch.storeName = resolvedTenant.nama
          }
          if (!dbCfg?.storeAddress && mainBranch?.alamat && currentCfg.storeAddress === DEFAULT_RECEIPT_CONFIG.storeAddress) {
            patch.storeAddress = mainBranch.alamat
          }
          if (!dbCfg?.storePhone && mainBranch?.telepon && currentCfg.storePhone === DEFAULT_RECEIPT_CONFIG.storePhone) {
            patch.storePhone = mainBranch.telepon
          }
          if (Object.keys(patch).length > 0) {
            saveReceiptConfig(patch)
          }
        } catch {
          // Non-blocking sync
        }
      }
    } catch (err) {
      console.warn('Gagal memuat daftar tenant pengguna:', err?.message || err)
      const fallbackTenant = {
        id: prof?.tenant_id || DEFAULT_TENANT_ID,
        nama: prof?.nama ? `Outlet ${prof.nama}` : 'RelayPOS Demo Holding',
        slug: 'relaypos-demo',
        business_type: 'HYBRID',
        plan: 'ENTERPRISE',
        status: 'ACTIVE'
      }
      setUserTenants([fallbackTenant])
      setActiveTenant(fallbackTenant)
      supabase?.setActiveTenantId?.(fallbackTenant.id)
      await loadTenantLicense(fallbackTenant.id, prof)
    }
  }, [loadTenantLicense])

  // Fungsi mengubah tipe/model bisnis tenant aktif (Cafe / Carwash / Hybrid)
  const updateTenantBusinessType = useCallback(async (newBusinessType) => {
    if (!activeTenant) return false

    // M2 Fix: Otorisasi role - Hanya Owner dan Super Admin yang berhak mengubah model bisnis
    const userRole = profile?.role || user?.role || ROLES.KASIR
    if (userRole !== ROLES.OWNER && userRole !== ROLES.SUPER_ADMIN) {
      console.warn('Akses ditolak: Hanya Owner dan Super Admin yang berhak mengubah tipe bisnis tenant.')
      return false
    }

    const validTypes = ['HYBRID', 'CARWASH', 'CAFE']
    const upper = (newBusinessType || '').toUpperCase()
    if (!validTypes.includes(upper)) return false

    if (
      upper === 'HYBRID' &&
      !hasLicenseFeature(tenantLicense, 'hybrid_mode', {
        isSuperAdmin: userRole === ROLES.SUPER_ADMIN,
        activeTenant
      })
    ) {
      console.warn('Akses ditolak: Mode bisnis HYBRID membutuhkan paket PRO atau ENTERPRISE.')
      return false
    }

    try {
      const updated = { ...activeTenant, business_type: upper }
      await supabase.from('tenants').update({ business_type: upper }).eq('id', activeTenant.id)
      
      setActiveTenant(updated)
      setUserTenants(prev => prev.map(t => t.id === updated.id ? updated : t))

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('relaypos:tenant_changed', { 
          detail: { tenantId: updated.id, tenant: updated } 
        }))
      }
      return true
    } catch (err) {
      console.error('Gagal memperbarui tipe bisnis tenant:', err)
      return false
    }
  }, [activeTenant, profile, user, tenantLicense])

  const updateTenantRoleOverrides = useCallback(async (nextOverrides) => {
    if (!activeTenant?.id) {
      return { success: false, error: 'Tidak ada outlet/tenant aktif.' }
    }

    const userRole = profile?.role || user?.role || ROLES.KASIR
    if (userRole !== ROLES.OWNER && userRole !== ROLES.SUPER_ADMIN) {
      return { success: false, error: 'Hanya Owner atau Super Admin yang berwenang mengatur hak akses role.' }
    }

    const cleanOverrides = sanitizeRoleOverrides(nextOverrides)
    let savedOverrides = cleanOverrides

    try {
      if (typeof supabase.rpc === 'function') {
        const { data: rpcData, error: rpcErr } = await supabase.rpc('fn_update_tenant_role_overrides', {
          p_tenant_id: activeTenant.id,
          p_overrides: cleanOverrides
        })
        if (rpcErr) {
          const errMsg = String(rpcErr.message || '')
          const isMissingRpc = /function .* does not exist|42883|PGRST202/i.test(errMsg)
          if (!isMissingRpc) {
            throw rpcErr
          }
          const { error: updateErr } = await supabase
            .from('tenants')
            .update({ role_overrides: cleanOverrides })
            .eq('id', activeTenant.id)
          if (updateErr) throw updateErr
        } else if (rpcData?.role_overrides) {
          savedOverrides = sanitizeRoleOverrides(rpcData.role_overrides)
        }
      } else {
        const { error: updateErr } = await supabase
          .from('tenants')
          .update({ role_overrides: cleanOverrides })
          .eq('id', activeTenant.id)
        if (updateErr) throw updateErr
      }

      const updatedTenant = { ...activeTenant, role_overrides: savedOverrides }
      setActiveTenant(updatedTenant)
      setUserTenants((prev) => prev.map((t) => (t.id === updatedTenant.id ? updatedTenant : t)))

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('relaypos:tenant_changed', {
          detail: { tenantId: updatedTenant.id, tenant: updatedTenant }
        }))
      }

      return { success: true, role_overrides: savedOverrides }
    } catch (err) {
      console.error('Gagal menyimpan pengaturan hak akses role:', err)
      return { success: false, error: err?.message || 'Gagal menyimpan pengaturan hak akses role.' }
    }
  }, [activeTenant, profile, user, tenantLicense])

  // Fungsi ganti tenant aktif (Hanya untuk Owner & Super Admin)
  const switchTenant = useCallback(async (tenantId) => {
    const seq = ++switchSeqRef.current
    let targetTenant = userTenants.find(t => t.id === tenantId)

    // Jika Super Admin berpindah ke tenant yang baru saja dibuat di mode sandbox lokal
    if (import.meta.env.VITE_BACKEND_PROVIDER !== 'cloud' && !targetTenant && (profile?.role === ROLES.SUPER_ADMIN || user?.role === ROLES.SUPER_ADMIN)) {
      try {
        const storedTenants = JSON.parse(localStorage.getItem('relaypos_real_sandbox_v2') || '{}').tenants || []
        targetTenant = storedTenants.find(t => t.id === tenantId)
        if (targetTenant) {
          setUserTenants(prev => [...prev.filter(t => t.id !== targetTenant.id), targetTenant])
        }
      } catch {
        // ignore
      }
    }

    if (!targetTenant) {
      console.warn(`Tenant ID ${tenantId} tidak ditemukan dalam daftar akses user.`)
      return false
    }

    // Sinkronkan tenant aktif ke backend RLS (Opsi B: fn_switch_active_tenant)
    if (typeof supabase.rpc === 'function') {
      try {
        const { data: switchRes, error: switchErr } = await supabase.rpc('fn_switch_active_tenant', {
          p_tenant_id: targetTenant.id
        })
        if (switchErr) {
          console.error('Gagal berpindah outlet di server:', switchErr)
          return false
        }
        if (switchRes?.branch_id || switchRes?.tenant_id) {
          setProfile(prev => prev ? {
            ...prev,
            tenant_id: targetTenant.id,
            branch_id: switchRes.branch_id || prev.branch_id
          } : prev)
        }
      } catch (err) {
        if (api.isCloud) {
          console.error('Gagal memanggil fn_switch_active_tenant:', err)
          return false
        }
      }
    }

    if (seq !== switchSeqRef.current) return false

    setActiveTenant(targetTenant)
    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, targetTenant.id)
    supabase?.setActiveTenantId?.(targetTenant.id)
    if (targetTenant.receipt_config && typeof targetTenant.receipt_config === 'object' && Object.keys(targetTenant.receipt_config).length > 0) {
      saveReceiptConfig(targetTenant.receipt_config)
    }
    await loadTenantLicense(targetTenant.id, profile)
    if (seq !== switchSeqRef.current) return false

    // Trigger event ke seluruh aplikasi
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('relaypos:tenant_changed', { 
        detail: { tenantId: targetTenant.id, tenant: targetTenant } 
      }))
    }
    return true
  }, [userTenants, profile, user, loadTenantLicense])

  const refreshTenants = useCallback(async () => {
    const prof = profileRef.current
    if (prof) {
      await loadTenantsForUser(prof)
    }
  }, [loadTenantsForUser])

  useEffect(() => {
    let isMounted = true
    let inFlightOAuthPromise = null
    let lastProcessedSessionKey = null
    let activeSyncPromise = null

    // Safety guard timeout: JANGAN PERNAH biarkan pengguna stuck di "Memuat Sesi..." lebih dari 3.5 detik
    const safetyTimer = setTimeout(() => {
      if (isMounted) {
        console.warn('⚠️ Sesi auth loading safety timeout dipicu (3.5s). Membuka gate UI...')
        setLoading(false)
      }
    }, 3500)

    const syncSession = async (session) => {
      const sessionKey = session?.user ? `${session.user.id}:${session.access_token || ''}` : 'ANONYMOUS'
      if (session?.user && sessionKey === lastProcessedSessionKey && activeSyncPromise) {
        return activeSyncPromise
      }
      if (session?.user) {
        lastProcessedSessionKey = sessionKey
      } else {
        lastProcessedSessionKey = null
      }

      let run = null
      run = (async () => {
        try {
          if (session && session.user) {
            // Sinkronisasi data profil lengkap dan tenant dengan batas waktu maksimum 5 detik
            const profilePromise = api.auth.getProfile(session.user.id).catch(() => null)
            let p = await Promise.race([
              profilePromise,
              new Promise((resolve) => setTimeout(() => resolve(null), 5000))
            ])

            if (!p && typeof supabase.rpc === 'function') {
              let intent = { mode: 'login', tenantName: '', businessType: 'HYBRID', nama: '' }
              try {
                const rawIntent = localStorage.getItem('relaypos_google_oauth_intent')
                if (rawIntent) {
                  intent = { ...intent, ...JSON.parse(rawIntent) }
                }
              } catch {
                // ignore storage errors
              }

              const isGoogleSession =
                session.user.app_metadata?.provider === 'google' ||
                session.user.user_metadata?.iss?.includes('google') ||
                (Array.isArray(session.user.app_metadata?.providers) &&
                  session.user.app_metadata.providers.includes('google'))

              if (isGoogleSession) {
                if (!inFlightOAuthPromise) {
                  inFlightOAuthPromise = (async () => {
                    try {
                      return await supabase.rpc('fn_complete_google_oauth_flow', {
                        p_mode: intent.mode || 'login',
                        p_tenant_name: intent.tenantName || null,
                        p_business_type: intent.businessType || 'HYBRID',
                        p_owner_name: intent.nama || null,
                      })
                    } catch (rpcException) {
                      return { data: null, error: rpcException }
                    } finally {
                      try {
                        localStorage.removeItem('relaypos_google_oauth_intent')
                      } catch {
                        // ignore storage errors
                      }
                      inFlightOAuthPromise = null
                    }
                  })()
                }
                const { data: rpcRes, error: rpcErr } = await inFlightOAuthPromise

                if (rpcErr || !rpcRes || rpcRes?.status === 'UNREGISTERED' || rpcRes?.status === 'INACTIVE') {
                  const errMsg =
                    rpcRes?.message ||
                    rpcErr?.message ||
                    'email belum memiliki tenant, silahkan klik DAFTAR untuk memulai'
                  if (isMounted) {
                    setOauthError(errMsg)
                    setUser(null)
                    setProfile(null)
                    setActiveTenant(null)
                    setUserTenants([])
                    setTenantLicense(null)
                    setLicenseStatus(null)
                  }
                  await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
                  return
                }

                if (rpcRes?.status === 'REGISTERED_NEW_TENANT' || rpcRes?.status === 'EXISTING_USER') {
                  p = await api.auth.getProfile(session.user.id).catch(() => null)
                }
              }
            }

            if (p && p.is_active === false) {
              if (isMounted) {
                setOauthError('ACCOUNT_INACTIVE: Akun staf ini telah dinonaktifkan oleh Owner.')
                setUser(null)
                setProfile(null)
                setActiveTenant(null)
                setUserTenants([])
                setTenantLicense(null)
                setLicenseStatus(null)
              }
              await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
              return
            }

            if (!p && api.isCloud) {
              if (isMounted) {
                setOauthError('Gagal memuat profil akun Anda. Silakan muat ulang atau masuk kembali.')
                setUser(null)
                setProfile(null)
                setActiveTenant(null)
                setUserTenants([])
                setTenantLicense(null)
                setLicenseStatus(null)
              }
              return
            }

            if (isMounted) {
              if (api.isCloud && typeof supabase.rpc === 'function') {
                await Promise.resolve(supabase.rpc('fn_claim_pending_co_owner_invitations')).catch(() => null)
              }
              const finalProfile = p || {
                id: session.user.id,
                email: session.user.email,
                nama: session.user.email || 'Pengguna RelayPOS',
                role: ROLES.KASIR,
                tenant_id: DEFAULT_TENANT_ID
              }
              setOauthError('')
              setUser(session.user)
              setProfile(finalProfile)
              await loadTenantsForUser(finalProfile)
            }
          } else {
            if (isMounted) {
              setUser(null)
              setProfile(null)
              setActiveTenant(null)
              setUserTenants([])
              setTenantLicense(null)
              setLicenseStatus(null)
            }
          }
        } catch (err) {
          console.error('Error syncing auth session:', err)
          if (isMounted) {
            setUser(null)
            setProfile(null)
            setActiveTenant(null)
            setUserTenants([])
            setTenantLicense(null)
            setLicenseStatus(null)
          }
        } finally {
          if (isMounted) {
            clearTimeout(safetyTimer)
            setLoading(false)
          }
          if (run && activeSyncPromise === run) {
            activeSyncPromise = null
          }
        }
      })()

      activeSyncPromise = run
      return run
    }

    // Listener tunggal perubahan sesi (INITIAL_SESSION menangani sesi awal secara otomatis)
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (
        event === 'INITIAL_SESSION' ||
        event === 'SIGNED_IN' ||
        event === 'SIGNED_OUT' ||
        event === 'USER_UPDATED' ||
        event === 'TOKEN_REFRESHED'
      ) {
        syncSession(session)
      }
    })

    return () => {
      isMounted = false
      clearTimeout(safetyTimer)
      if (subscription && subscription.unsubscribe) {
        subscription.unsubscribe()
      }
    }
  }, [loadTenantsForUser])

  // Fungsi Login Universal (Username/Email, Password/PIN & Opsional Kode Toko / Tenant Slug)
  const login = async (usernameOrEmail, password, tenantSlug = null) => {
    try {
      const res = await api.auth.login(usernameOrEmail, password, tenantSlug)
      if (!res.user || !res.profile) {
        return { success: false, error: 'Profil akun tidak ditemukan.' }
      }
      const resolvedProfile = res.profile
      setUser(res.user)
      setProfile(resolvedProfile)
      if (tenantSlug && String(tenantSlug).trim()) {
        try {
          localStorage.setItem('relaypos_last_tenant_slug', String(tenantSlug).trim().toLowerCase())
        } catch {
          // ignore storage errors
        }
      }
      if (resolvedProfile.tenant_id) {
        localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, resolvedProfile.tenant_id)
        supabase?.setActiveTenantId?.(resolvedProfile.tenant_id)
      }
      await loadTenantsForUser(resolvedProfile)
      return {
        success: true,
        user: res.user,
        profile: resolvedProfile
      }
    } catch (err) {
      console.error('Login error:', err)
      return { success: false, error: err.message || 'Login gagal.' }
    }
  }

  // Fungsi Login / Register Cepat dengan Google OAuth
  const loginWithGoogle = async (customPayload = {}) => {
    try {
      const res = await api.auth.signInWithGoogle(customPayload)
      if (res.user) {
        setUser(res.user)
        setProfile(res.profile)
        await loadTenantsForUser(res.profile)
      }
      return { success: true, user: res.user, profile: res.profile, tenant: res.tenant }
    } catch (err) {
      console.error('Google OAuth error:', err)
      return { success: false, error: err.message || 'Login dengan Google gagal.' }
    }
  }

  // Fungsi Pendaftaran Mandiri Toko Baru (Owner Onboarding)
  const registerTenantOwner = async ({ email, password, nama, tenantName, businessType }) => {
    try {
      const res = await api.auth.registerOwner({
        email,
        password,
        nama,
        tenantName,
        businessType
      })
      if (res.user && !res.requiresEmailConfirmation) {
        setUser(res.user)
        setProfile(res.profile)
        await loadTenantsForUser(res.profile)
      }
      return { success: true, user: res.user, profile: res.profile, tenant: res.tenant, requiresEmailConfirmation: Boolean(res.requiresEmailConfirmation) }
    } catch (err) {
      console.error('Owner registration error:', err)
      return { success: false, error: err.message || 'Pendaftaran toko gagal.' }
    }
  }

  // Fungsi Logout Universal
  const logout = useCallback(async () => {
    setLoading(true)
    try {
      await api.auth.logout()
      setUser(null)
      setProfile(null)
      setActiveTenant(null)
      setUserTenants([])
      localStorage.removeItem(ACTIVE_TENANT_STORAGE_KEY)
    } catch (err) {
      console.error('Logout error:', err)
    } finally {
      setLoading(false)
    }
  }, [])

  // Auto-logout saat perangkat kasir/ERP diam selama 2 jam untuk keamanan terminal bersama
  useEffect(() => {
    if (!user || typeof window === 'undefined' || import.meta.env?.MODE === 'test') return undefined
    const IDLE_TIMEOUT_MS = 2 * 60 * 60 * 1000
    let timerId = null
    let lastResetAt = 0

    const resetIdleTimer = () => {
      const now = Date.now()
      if (timerId && now - lastResetAt < 15000) return
      lastResetAt = now
      clearTimeout(timerId)
      timerId = setTimeout(() => {
        logout()
      }, IDLE_TIMEOUT_MS)
    }

    resetIdleTimer()
    window.addEventListener('pointerdown', resetIdleTimer, { passive: true })
    window.addEventListener('keydown', resetIdleTimer, { passive: true })
    return () => {
      clearTimeout(timerId)
      window.removeEventListener('pointerdown', resetIdleTimer)
      window.removeEventListener('keydown', resetIdleTimer)
    }
  }, [user, logout])

  // Fungsi Pendaftaran Kasir / Staf Baru
  const registerKasir = async (usernameOrEmail, password, nama, role = 'Kasir', explicitTenantId = null, explicitBranchId = null) => {
    try {
      const targetTenantId = explicitTenantId || activeTenant?.id || null
      const res = await api.auth.registerKasir(usernameOrEmail, password, nama, role, targetTenantId, explicitBranchId)
      return { success: true, user: res.user }
    } catch (err) {
      console.error('Registration error:', err)
      return { success: false, error: err.message }
    }
  }

  // Fungsi Kelola Siklus Hidup Staf (Ubah Role, Nonaktifkan / Soft Delete Opsi A, Aktifkan)
  const manageStaff = async ({ staffId, action, newRole = null }) => {
    try {
      const res = await api.auth.manageStaff({ staffId, action, newRole })
      return { success: true, data: res }
    } catch (err) {
      console.error('Manage staff error:', err)
      return { success: false, error: err.message || 'Gagal memperbarui akun staf.' }
    }
  }

  // Fungsi Ganti Password Pengguna Aktif
  const changePassword = async ({ currentPassword, newPassword }) => {
    try {
      if (!currentPassword || !String(currentPassword).trim()) {
        return { success: false, error: 'Kata sandi saat ini wajib diisi.' }
      }
      if (!newPassword || newPassword.length < 8) {
        return { success: false, error: 'Kata sandi baru minimal 8 karakter.' }
      }
      if (currentPassword === newPassword) {
        return { success: false, error: 'Kata sandi baru tidak boleh sama dengan kata sandi saat ini.' }
      }
      const res = await api.auth.changePassword({ currentPassword, newPassword })
      return res || { success: true }
    } catch (err) {
      console.error('Ganti password gagal:', err)
      return { success: false, error: err.message || 'Gagal mengubah kata sandi.' }
    }
  }

  const MIDTRANS_DEV_ORDER_PREFIX = 'relaypos_midtrans_dev_order_'

  const applyLocalLicenseUpgrade = async (tenantId, plan, orderId) => {
    const now = new Date()
    const { data: existingLic } = await supabase
      .from('tenant_licenses')
      .select('id, valid_until, expires_at')
      .eq('tenant_id', tenantId)
      .limit(1)
    const current = Array.isArray(existingLic) && existingLic.length > 0 ? existingLic[0] : null
    const currExpiryRaw = current?.valid_until || current?.expires_at
    const baseDate = currExpiryRaw && new Date(currExpiryRaw) > now ? new Date(currExpiryRaw) : now
    const newExpiry = new Date(baseDate.getTime() + plan.durationDays * 86400000).toISOString()

    if (current) {
      await supabase
        .from('tenant_licenses')
        .update({
          license_key: `MID-${orderId}`,
          status: 'ACTIVE',
          tier: plan.tierCode,
          plan: plan.tierCode,
          max_branches: plan.maxBranches,
          max_users: plan.maxUsers,
          valid_until: newExpiry,
          expires_at: newExpiry,
          updated_at: now.toISOString()
        })
        .eq('tenant_id', tenantId)
    } else {
      await supabase.from('tenant_licenses').insert({
        id: `lic_${Date.now()}`,
        tenant_id: tenantId,
        license_key: `MID-${orderId}`,
        status: 'ACTIVE',
        tier: plan.tierCode,
        plan: plan.tierCode,
        max_branches: plan.maxBranches,
        max_users: plan.maxUsers,
        started_at: now.toISOString(),
        valid_until: newExpiry,
        expires_at: newExpiry,
        created_at: now.toISOString(),
        updated_at: now.toISOString()
      })
    }
    await loadTenantLicense(tenantId, profile)
  }

  // Mulai transaksi Midtrans Snap untuk pembayaran lisensi tenant
  const startLicensePayment = async ({ tierCode = 'pro', billingCycle = 'ANNUAL', returnUrl = null } = {}) => {
    if (!activeTenant?.id) throw new Error('Tidak ada tenant aktif terpilih.')
    const resolved = resolveBillingPlan(tierCode, billingCycle)

    if (api.isCloud && typeof supabase.functions?.invoke === 'function') {
      const targetReturnUrl = returnUrl || (typeof window !== 'undefined' ? window.location.href : undefined)
      const { data, error } = await supabase.functions.invoke('midtrans-license-checkout', {
        body: {
          action: 'create',
          tenant_id: activeTenant.id,
          tier_code: resolved.tierCode,
          billing_cycle: resolved.billingCycle,
          return_url: targetReturnUrl
        }
      })
      if (error || !data?.redirect_url) {
        throw new Error(data?.error || error?.message || 'Gagal memulai pembayaran Midtrans.')
      }
      return {
        orderId: data.order_id,
        redirectUrl: data.redirect_url,
        amount: data.amount,
        tierCode: data.tier_code,
        billingCycle: data.billing_cycle
      }
    }

    if (import.meta.env.DEV && import.meta.env.VITE_MIDTRANS_DEV_PROXY === 'true' && typeof fetch === 'function') {
      const targetReturnUrl = returnUrl || (typeof window !== 'undefined' ? window.location.href : undefined)
      const res = await fetch('/__midtrans-dev/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          tenant_id: activeTenant.id,
          tier_code: resolved.tierCode,
          billing_cycle: resolved.billingCycle,
          return_url: targetReturnUrl,
          customer_name: profile?.nama || 'Owner',
          customer_email: profile?.email || user?.email || undefined
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.redirect_url) {
        throw new Error(data?.error || 'Gagal memulai pembayaran Midtrans Sandbox.')
      }
      try {
        localStorage.setItem(
          `${MIDTRANS_DEV_ORDER_PREFIX}${data.order_id}`,
          JSON.stringify({
            tenantId: activeTenant.id,
            tierCode: resolved.tierCode,
            billingCycle: resolved.billingCycle,
            durationDays: resolved.durationDays,
            maxBranches: resolved.maxBranches,
            maxUsers: resolved.maxUsers,
            totalPrice: resolved.totalPrice
          })
        )
      } catch {
        // ignore storage errors in restricted contexts
      }
      return {
        orderId: data.order_id,
        redirectUrl: data.redirect_url,
        token: data.token,
        amount: data.amount,
        tierCode: data.tier_code,
        billingCycle: data.billing_cycle
      }
    }

    // shortcut: local sandbox simulates Midtrans Snap settlement when dev proxy is disabled (Vitest / no key)
    const orderId = `RLPOS-LOCAL-${Date.now().toString(36).toUpperCase()}`
    await applyLocalLicenseUpgrade(activeTenant.id, resolved, orderId)
    return {
      simulated: true,
      status: 'PAID',
      orderId,
      amount: resolved.totalPrice,
      tierCode: resolved.tierCode,
      billingCycle: resolved.billingCycle
    }
  }

  // Verifikasi manual/callback status order Midtrans ke server
  const checkLicensePaymentStatus = async (orderId) => {
    if (!activeTenant?.id || !orderId) throw new Error('Order ID pembayaran tidak ditemukan.')
    if (api.isCloud && typeof supabase.functions?.invoke === 'function') {
      const { data, error } = await supabase.functions.invoke('midtrans-license-checkout', {
        body: {
          action: 'status',
          tenant_id: activeTenant.id,
          order_id: orderId
        }
      })
      if (error) throw new Error(error.message || 'Gagal memeriksa status pembayaran.')
      if (data?.status === 'PAID') {
        await loadTenantLicense(activeTenant.id, profile)
      }
      return data
    }

    if (import.meta.env.DEV && import.meta.env.VITE_MIDTRANS_DEV_PROXY === 'true' && typeof fetch === 'function') {
      const res = await fetch('/__midtrans-dev/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'status', order_id: orderId })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data?.error || 'Gagal memeriksa status pembayaran Midtrans Sandbox.')
      }
      if (data?.status === 'PAID') {
        let pendingMeta = null
        try {
          const raw = localStorage.getItem(`${MIDTRANS_DEV_ORDER_PREFIX}${orderId}`)
          if (raw) pendingMeta = JSON.parse(raw)
        } catch {
          pendingMeta = null
        }
        const planToApply = pendingMeta || data?.plan || null
        if (planToApply && (!planToApply.tenantId || planToApply.tenantId === activeTenant.id)) {
          await applyLocalLicenseUpgrade(activeTenant.id, planToApply, orderId)
          try {
            localStorage.removeItem(`${MIDTRANS_DEV_ORDER_PREFIX}${orderId}`)
          } catch {
            // ignore
          }
        } else {
          await loadTenantLicense(activeTenant.id, profile)
        }
      }
      return data
    }

    // shortcut: local sandbox already settled synchronously in startLicensePayment
    await loadTenantLicense(activeTenant.id, profile)
    return { status: 'PAID', order_id: orderId, simulated: true }
  }

  return (
    <AuthContext.Provider value={{ 
      user, 
      profile, 
      loading, 
      activeTenant,
      roleOverrides: activeTenant?.role_overrides || {},
      userTenants,
      tenantLicense,
      licenseStatus,
      isLicenseLoading,
      oauthError,
      clearOAuthError,
      loadTenantLicense,
      startLicensePayment,
      checkLicensePaymentStatus,
      refreshLicense: () => loadTenantLicense(activeTenant?.id, profile),
      switchTenant,
      refreshTenants,
      updateTenantBusinessType,
      updateTenantRoleOverrides,
      login, 
      loginWithGoogle,
      registerTenantOwner, 
      logout, 
      registerKasir,
      manageStaff,
      changePassword
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
