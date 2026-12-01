import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { describe, it, expect, beforeEach } from 'vitest'
import { createLocalClient } from '../localDbEngine'
import { ROLES, hasPermission } from '../../constants/roles'

const ROOT = process.cwd()

describe('Tenant API Key Management & Security Contracts (TDD)', () => {
  let db

  beforeEach(() => {
    db = createLocalClient()
    db.erp.resetDatabase()
  })

  it('TC_API_01: restricts CAN_MANAGE_API_KEYS strictly to Super Admin, Owner, and Admin Pusat (even with roleOverrides)', () => {
    const maliciousOverrides = {
      Admin: { CAN_MANAGE_API_KEYS: true },
      Kasir: { CAN_MANAGE_API_KEYS: true },
      'Staff Kantor': { CAN_MANAGE_API_KEYS: true },
      'Karyawan Cuci': { CAN_MANAGE_API_KEYS: true }
    }

    expect(hasPermission(ROLES.SUPER_ADMIN, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(true)
    expect(hasPermission(ROLES.OWNER, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(true)
    expect(hasPermission(ROLES.ADMIN_PUSAT, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(true)

    expect(hasPermission(ROLES.ADMIN, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(false)
    expect(hasPermission(ROLES.KASIR, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(false)
    expect(hasPermission(ROLES.STAFF_KANTOR, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(false)
    expect(hasPermission(ROLES.KARYAWAN_CUCI, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(false)
  })

  it('TC_API_02: Owner can create & revoke tenant API key, stores SHA-256 hash (not plaintext), and rejects cross-tenant & non-privileged roles', async () => {
    // 1. Login as Owner of default tenant
    const { data: ownerLogin } = await db.auth.signInWithPassword({
      email: 'owner@relaypos.com',
      password: 'password123'
    })
    const ownerTenantId = ownerLogin.user.tenant_id

    const createRes = await db.rpc('fn_create_tenant_api_key', {
      p_tenant_id: ownerTenantId,
      p_name: 'Integrasi BI & Akuntansi',
      p_scopes: ['read:sales', 'read:cashflow', 'read:inventory', 'read:shifts', 'read:customers'],
      p_branch_id: null,
      p_expires_in_days: 90
    })

    expect(createRes.error).toBeNull()
    expect(createRes.data?.success).toBe(true)
    const rawKey = createRes.data?.api_key
    expect(typeof rawKey).toBe('string')
    expect(rawKey.startsWith('rpos_live_')).toBe(true)
    expect(rawKey.length).toBeGreaterThanOrEqual(32)

    const record = createRes.data?.record
    expect(record?.tenant_id).toBe(ownerTenantId)
    expect(record?.name).toBe('Integrasi BI & Akuntansi')
    expect(record?.is_active).toBe(true)
    expect(record?.scopes).toEqual(['read:sales', 'read:cashflow', 'read:inventory', 'read:shifts', 'read:customers'])

    // Verify stored row uses SHA-256 hash and NEVER stores plaintext rawKey
    const expectedHash = crypto.createHash('sha256').update(rawKey).digest('hex')
    const { data: storedRows } = await db.from('tenant_api_keys').select('*')
    const stored = (storedRows || []).find((r) => r.id === record.id)
    expect(stored).toBeDefined()
    expect(stored.key_hash).toBe(expectedHash)
    expect(stored.key_hash).not.toBe(rawKey)
    expect(stored.key_prefix).toBe(rawKey.slice(0, 18))

    // 2. Cross-tenant create must fail with TENANT_FORBIDDEN
    const crossTenantRes = await db.rpc('fn_create_tenant_api_key', {
      p_tenant_id: '00000000-0000-4000-8000-000000009999',
      p_name: 'Cross Tenant Attack',
      p_scopes: ['read:sales']
    })
    expect(crossTenantRes.error).toBeTruthy()
    expect(String(crossTenantRes.error.message)).toMatch(/TENANT_FORBIDDEN/i)

    // 3. Admin (Cabang) & Kasir must be rejected with FORBIDDEN
    await db.auth.signInWithPassword({ email: 'admin@relaypos.com', password: 'password123' })
    const adminRes = await db.rpc('fn_create_tenant_api_key', {
      p_tenant_id: ownerTenantId,
      p_name: 'Admin Cabang Attempt',
      p_scopes: ['read:sales']
    })
    expect(adminRes.error).toBeTruthy()
    expect(String(adminRes.error.message)).toMatch(/FORBIDDEN/i)

    await db.auth.signInWithPassword({ email: 'kasir@relaypos.com', password: 'password123' })
    const kasirRevokeRes = await db.rpc('fn_revoke_tenant_api_key', {
      p_tenant_id: ownerTenantId,
      p_key_id: record.id
    })
    expect(kasirRevokeRes.error).toBeTruthy()
    expect(String(kasirRevokeRes.error.message)).toMatch(/FORBIDDEN/i)

    // 4. Owner revokes key cleanly
    await db.auth.signInWithPassword({ email: 'owner@relaypos.com', password: 'password123' })
    const revokeRes = await db.rpc('fn_revoke_tenant_api_key', {
      p_tenant_id: ownerTenantId,
      p_key_id: record.id
    })
    expect(revokeRes.error).toBeNull()
    expect(revokeRes.data?.success).toBe(true)
    expect(revokeRes.data?.is_active).toBe(false)

    const { data: afterRows } = await db.from('tenant_api_keys').select('*')
    const updatedRow = (afterRows || []).find((r) => r.id === record.id)
    expect(updatedRow?.is_active).toBe(false)
    expect(updatedRow?.revoked_at).toBeTruthy()
  })

  it('TC_API_03: SQL migration enforces SHA-256 hashing, fn_is_tenant_wide_manager RLS, and revokes direct table writes', () => {
    const migPath = path.join(ROOT, 'supabase/migrations/20261201000001_tenant_api_keys.sql')
    expect(fs.existsSync(migPath)).toBe(true)
    const sql = fs.readFileSync(migPath, 'utf8')

    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.tenant_api_keys')
    expect(sql).toContain('fn_create_tenant_api_key')
    expect(sql).toContain('fn_revoke_tenant_api_key')
    expect(sql).toContain('fn_is_tenant_wide_manager()')
    expect(sql).toContain('sha256')
    expect(sql).toMatch(/REVOKE\s+INSERT,\s*UPDATE,\s*DELETE\s+ON\s+TABLE\s+public\.tenant_api_keys\s+FROM\s+authenticated/i)
  })

  it('TC_API_04: Edge Function tenant-api exposes all 5 tenant-scoped endpoints with SHA-256 key validation', () => {
    const fnPath = path.join(ROOT, 'supabase/functions/tenant-api/index.ts')
    expect(fs.existsSync(fnPath)).toBe(true)
    const src = fs.readFileSync(fnPath, 'utf8')

    expect(src).toContain('x-api-key')
    expect(src).toContain('SHA-256')
    expect(src).toContain('tenant_api_keys')
    expect(src).toContain(".eq('tenant_id', keyRow.tenant_id)")
    expect(src).toContain('read:sales')
    expect(src).toContain('read:cashflow')
    expect(src).toContain('read:inventory')
    expect(src).toContain('read:shifts')
    expect(src).toContain('read:customers')
    expect(src).toContain("'struk'")
    expect(src).toContain("'cashflow'")
    expect(src).toContain("'v_pocket_balances'")
    expect(src).toContain("'stok_barang'")
    expect(src).toContain("'cashier_shift_closings'")
    expect(src).toContain("'crm_customers'")
  })
})
