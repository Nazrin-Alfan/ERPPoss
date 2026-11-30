import { beforeEach, describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToString } from 'react-dom/server'
import {
  ROLES,
  CONFIGURABLE_ROLE_SWITCHES,
  hasPermission,
  sanitizeRoleOverrides,
  isConfigurableRoleSwitch
} from '../../constants/roles.js'
import {
  createLocalClient,
  setActiveActorContext,
  resetActiveActorContext
} from '../localDbEngine.js'
import RoleAccessManager from '../../components/admin/RoleAccessManager.jsx'

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    profile: { role: ROLES.OWNER, nama: 'Owner Test' },
    activeTenant: {
      id: 'tenant-1',
      nama: 'RelayPOS Outlet',
      role_overrides: {
        Kasir: { CAN_VOID_PAID_TRANSACTION: true }
      }
    },
    roleOverrides: {
      Kasir: { CAN_VOID_PAID_TRANSACTION: true }
    },
    updateTenantRoleOverrides: vi.fn(async () => ({ success: true }))
  })
}))

describe('TDD: Guardrailed Tenant Role Overrides (Tahap A + B)', () => {
  let db

  beforeEach(() => {
    db = createLocalClient()
    db.erp.resetDatabase()
    resetActiveActorContext()
  })

  it('TC_RO_01: Exposes exactly 4 login roles & 11 whitelisted switches without Karyawan Cuci or operational WA toggle', () => {
    expect(Array.isArray(CONFIGURABLE_ROLE_SWITCHES)).toBe(true)
    const configuredRoles = CONFIGURABLE_ROLE_SWITCHES.map((g) => g.role)
    expect(configuredRoles).toEqual([
      ROLES.ADMIN_PUSAT,
      ROLES.ADMIN,
      ROLES.KASIR,
      ROLES.STAFF_KANTOR
    ])
    expect(configuredRoles).not.toContain(ROLES.KARYAWAN_CUCI)
    expect(configuredRoles).not.toContain(ROLES.OWNER)
    expect(configuredRoles).not.toContain(ROLES.SUPER_ADMIN)

    const allSwitches = CONFIGURABLE_ROLE_SWITCHES.flatMap((g) =>
      g.switches.map((s) => ({ role: g.role, ...s }))
    )
    expect(allSwitches).toHaveLength(11)

    const kasirWa = allSwitches.find(
      (s) => s.role === ROLES.KASIR && s.key === 'CAN_NOTIFY_CUSTOMER_WA'
    )
    const kasirCrm = allSwitches.find(
      (s) => s.role === ROLES.KASIR && s.key === 'CAN_ACCESS_CRM'
    )
    const adminCrm = allSwitches.find(
      (s) => s.role === ROLES.ADMIN && s.key === 'CAN_ACCESS_CRM'
    )
    const kasirVoid = allSwitches.find(
      (s) => s.role === ROLES.KASIR && s.key === 'CAN_VOID_PAID_TRANSACTION'
    )
    expect(kasirWa).toBeUndefined()
    expect(kasirCrm?.defaultValue).toBe(false)
    expect(adminCrm?.defaultValue).toBe(true)
    expect(kasirVoid?.defaultValue).toBe(false)
  })

  it('TC_RO_02: sanitizeRoleOverrides strips unknown roles, non-booleans, CAN_NOTIFY_CUSTOMER_WA, and hard-ceiling keys', () => {
    const dirty = {
      [ROLES.OWNER]: { CAN_MANAGE_TENANTS: true },
      [ROLES.KARYAWAN_CUCI]: { CAN_NOTIFY_CUSTOMER_WA: true },
      HackerRole: { CAN_ACCESS_POS: true },
      [ROLES.KASIR]: {
        CAN_VOID_PAID_TRANSACTION: true,
        CAN_ACCESS_CRM: true,
        CAN_NOTIFY_CUSTOMER_WA: false,
        CAN_MANAGE_STORE_SETTINGS: true,
        CAN_VIEW_FINANCE: true,
        CAN_VIEW_INVENTORY_COST: 'yes'
      },
      [ROLES.ADMIN]: {
        CAN_ACCESS_CRM: false
      },
      [ROLES.ADMIN_PUSAT]: {
        CAN_VIEW_REPORTS: true,
        CAN_MANAGE_TENANTS: true,
        CAN_VIEW_CONSOLIDATION: true
      }
    }

    const clean = sanitizeRoleOverrides(dirty)
    expect(clean[ROLES.OWNER]).toBeUndefined()
    expect(clean[ROLES.KARYAWAN_CUCI]).toBeUndefined()
    expect(clean.HackerRole).toBeUndefined()
    expect(clean[ROLES.KASIR]).toEqual({
      CAN_VOID_PAID_TRANSACTION: true,
      CAN_ACCESS_CRM: true
    })
    expect(clean[ROLES.ADMIN]).toEqual({
      CAN_ACCESS_CRM: false
    })
    expect(clean[ROLES.ADMIN_PUSAT]).toEqual({
      CAN_VIEW_REPORTS: true
    })
  })

  it('TC_RO_03: hasPermission toggles CRM & whitelisted switches while keeping Kasir WA unconditional and ceilings locked', () => {
    // Baseline defaults
    expect(hasPermission(ROLES.KASIR, 'CAN_NOTIFY_CUSTOMER_WA')).toBe(true)
    expect(hasPermission(ROLES.KASIR, 'CAN_ACCESS_CRM')).toBe(false)
    expect(hasPermission(ROLES.ADMIN, 'CAN_ACCESS_CRM')).toBe(true)
    expect(hasPermission(ROLES.KASIR, 'CAN_VOID_PAID_TRANSACTION')).toBe(false)
    expect(hasPermission(ROLES.ADMIN, 'CAN_DELETE_FINANCE')).toBe(false)
    expect(hasPermission(ROLES.ADMIN, 'CAN_VIEW_EXECUTIVE_DASHBOARD')).toBe(true)
    expect(hasPermission(ROLES.ADMIN_PUSAT, 'CAN_VIEW_REPORTS')).toBe(false)
    expect(hasPermission(ROLES.STAFF_KANTOR, 'CAN_VIEW_FINANCE')).toBe(false)

    // Tenant custom overrides + attempts to disable WA or breach hard ceilings
    const customAndBreachOverrides = {
      [ROLES.KASIR]: {
        CAN_VOID_PAID_TRANSACTION: true,
        CAN_ACCESS_CRM: true,
        CAN_NOTIFY_CUSTOMER_WA: false,
        CAN_VIEW_FINANCE: true,
        CAN_VIEW_INVENTORY_COST: true,
        CAN_MANAGE_STORE_SETTINGS: true
      },
      [ROLES.ADMIN]: {
        CAN_ACCESS_CRM: false
      },
      [ROLES.ADMIN_PUSAT]: {
        CAN_VIEW_REPORTS: true,
        CAN_VIEW_CONSOLIDATION: true,
        CAN_MANAGE_TENANTS: true
      },
      [ROLES.STAFF_KANTOR]: {
        CAN_VIEW_FINANCE: true,
        CAN_OPNAME_INVENTORY: true,
        CAN_MANAGE_STAFF: true
      }
    }

    // Whitelisted CRM & operational overrides take effect
    expect(hasPermission(ROLES.KASIR, 'CAN_VOID_PAID_TRANSACTION', customAndBreachOverrides)).toBe(true)
    expect(hasPermission(ROLES.KASIR, 'CAN_ACCESS_CRM', customAndBreachOverrides)).toBe(true)
    expect(hasPermission(ROLES.ADMIN, 'CAN_ACCESS_CRM', customAndBreachOverrides)).toBe(false)
    expect(hasPermission(ROLES.ADMIN_PUSAT, 'CAN_VIEW_REPORTS', customAndBreachOverrides)).toBe(true)
    expect(hasPermission(ROLES.STAFF_KANTOR, 'CAN_VIEW_FINANCE', customAndBreachOverrides)).toBe(true)
    expect(hasPermission(ROLES.STAFF_KANTOR, 'CAN_OPNAME_INVENTORY', customAndBreachOverrides)).toBe(true)

    // Operational WA for Kasir cannot be disabled via role_overrides
    expect(isConfigurableRoleSwitch(ROLES.KASIR, 'CAN_NOTIFY_CUSTOMER_WA')).toBe(false)
    expect(hasPermission(ROLES.KASIR, 'CAN_NOTIFY_CUSTOMER_WA', customAndBreachOverrides)).toBe(true)

    // Hard-ceiling permissions remain strictly blocked
    expect(isConfigurableRoleSwitch(ROLES.KASIR, 'CAN_MANAGE_STORE_SETTINGS')).toBe(false)
    expect(hasPermission(ROLES.KASIR, 'CAN_VIEW_FINANCE', customAndBreachOverrides)).toBe(false)
    expect(hasPermission(ROLES.KASIR, 'CAN_VIEW_INVENTORY_COST', customAndBreachOverrides)).toBe(false)
    expect(hasPermission(ROLES.KASIR, 'CAN_MANAGE_STORE_SETTINGS', customAndBreachOverrides)).toBe(false)
    expect(hasPermission(ROLES.ADMIN_PUSAT, 'CAN_VIEW_CONSOLIDATION', customAndBreachOverrides)).toBe(false)
    expect(hasPermission(ROLES.ADMIN_PUSAT, 'CAN_MANAGE_TENANTS', customAndBreachOverrides)).toBe(false)
    expect(hasPermission(ROLES.STAFF_KANTOR, 'CAN_MANAGE_STAFF', customAndBreachOverrides)).toBe(false)
  })

  it('TC_RO_04: localDbEngine fn_update_tenant_role_overrides persists for Owner and blocks non-Owners & cross-tenant', async () => {
    setActiveActorContext({
      userId: 'user_super_admin',
      role: ROLES.SUPER_ADMIN,
      is_active: true
    })
    const { data: tenants } = await db.from('tenants').select('*')
    const tenantAId = tenants[0].id
    const tenantBId = '22222222-2222-2222-2222-222222222222'
    await db.from('tenants').insert({
      id: tenantBId,
      nama: 'Tenant B Laundry',
      business_type: 'CARWASH',
      role_overrides: {}
    })

    // Owner Tenant A succeeds & sanitizes
    setActiveActorContext({
      userId: 'user_owner_a',
      role: ROLES.OWNER,
      tenant_id: tenantAId,
      is_active: true
    })
    const okRes = await db.rpc('fn_update_tenant_role_overrides', {
      p_tenant_id: tenantAId,
      p_overrides: {
        Kasir: { CAN_VOID_PAID_TRANSACTION: true, CAN_MANAGE_STORE_SETTINGS: true },
        'Admin Pusat': { CAN_VIEW_REPORTS: true }
      }
    })
    expect(okRes.error).toBeNull()
    expect(okRes.data.role_overrides).toEqual({
      Kasir: { CAN_VOID_PAID_TRANSACTION: true },
      'Admin Pusat': { CAN_VIEW_REPORTS: true }
    })

    // Cross-tenant breach blocked
    const crossRes = await db.rpc('fn_update_tenant_role_overrides', {
      p_tenant_id: tenantBId,
      p_overrides: { Kasir: { CAN_VOID_PAID_TRANSACTION: true } }
    })
    expect(crossRes.error).toBeDefined()
    expect(crossRes.error.message).toMatch(/TENANT_FORBIDDEN/i)

    // Non-owner roles blocked
    for (const badRole of [ROLES.KASIR, ROLES.ADMIN, ROLES.ADMIN_PUSAT, ROLES.STAFF_KANTOR]) {
      setActiveActorContext({
        userId: `user_${badRole}`,
        role: badRole,
        tenant_id: tenantAId,
        is_active: true
      })
      const denyRes = await db.rpc('fn_update_tenant_role_overrides', {
        p_tenant_id: tenantAId,
        p_overrides: { Kasir: { CAN_VOID_PAID_TRANSACTION: true } }
      })
      expect(denyRes.error).toBeDefined()
      expect(denyRes.error.message).toMatch(/FORBIDDEN/i)
    }
  })

  it('TC_RO_05: RoleAccessManager renders 4 active login role cards without Karyawan Cuci', () => {
    const html = renderToString(React.createElement(RoleAccessManager))
    expect(html).toContain('Hak Akses Role')
    expect(html).toContain('Admin Pusat')
    expect(html).toContain('Admin Cabang')
    expect(html).toContain('Kasir')
    expect(html).toContain('Staff Kantor')
    expect(html).not.toContain('Karyawan Cuci')
    expect(html).toContain('Reset ke Bawaan')
    expect(html).toContain('Simpan Perubahan')
  })

  it('TC_RO_06: Blocks Kasir from voiding paid receipts unless Owner enables CAN_VOID_PAID_TRANSACTION', async () => {
    setActiveActorContext({
      userId: 'user_owner_setup',
      role: ROLES.OWNER,
      is_active: true
    })
    const { data: tenants } = await db.from('tenants').select('*')
    const tenantId = tenants[0].id

    await db.from('struk').insert({
      id: 'struk-paid-1',
      id_struk: 'STRK-PAID-001',
      tenant_id: tenantId,
      status_bayar: 'Selesai',
      total_tagihan: 50000
    })

    // Kasir denied by default
    setActiveActorContext({
      userId: 'user_kasir_1',
      role: ROLES.KASIR,
      tenant_id: tenantId,
      is_active: true
    })
    const denied = await db
      .from('struk')
      .update({ status_bayar: 'Batal', catatan: 'Tes void' })
      .eq('id_struk', 'STRK-PAID-001')
    expect(denied.error).toBeDefined()
    expect(denied.error.message).toMatch(/VOID_FORBIDDEN/i)

    // Owner enables CAN_VOID_PAID_TRANSACTION for Kasir -> allowed
    setActiveActorContext({
      userId: 'user_owner_setup',
      role: ROLES.OWNER,
      tenant_id: tenantId,
      is_active: true
    })
    const overrideRes = await db.rpc('fn_update_tenant_role_overrides', {
      p_tenant_id: tenantId,
      p_overrides: { [ROLES.KASIR]: { CAN_VOID_PAID_TRANSACTION: true } }
    })
    expect(overrideRes.error).toBeNull()

    setActiveActorContext({
      userId: 'user_kasir_1',
      role: ROLES.KASIR,
      tenant_id: tenantId,
      is_active: true
    })
    const allowed = await db
      .from('struk')
      .update({ status_bayar: 'Batal', catatan: 'Void diizinkan' })
      .eq('id_struk', 'STRK-PAID-001')
    expect(allowed.error).toBeNull()
    expect(allowed.data[0].status_bayar).toBe('Batal')
  })
})
