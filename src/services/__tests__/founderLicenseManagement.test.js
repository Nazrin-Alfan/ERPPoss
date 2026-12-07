import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { generateLicenseRenewalPayload } from '../founderService'

describe('Founder Console license tier & renewal management', () => {
  it('generateLicenseRenewalPayload preserves existing expiry and serial_key when addMonths = 0 while changing plan', () => {
    const existingExpiry = '2029-11-24T16:35:21.629Z'
    const result = generateLicenseRenewalPayload(
      {
        id: 't-1',
        nama: 'Jaya Bersama Carwash',
        plan: 'trial',
        serial_key: 'RLPOS-STD-2026-77SU-B4M2',
        license_expires_at: existingExpiry
      },
      0,
      'enterprise'
    )

    expect(result.plan).toBe('enterprise')
    expect(result.license_expires_at).toBe(existingExpiry)
    expect(result.serial_key).toBe('RLPOS-STD-2026-77SU-B4M2')
    expect(result.subscription_status).toBe('ACTIVE')
    expect(result.is_active).toBe(true)
  })

  it('generateLicenseRenewalPayload extends expiry by addMonths and updates serial_key when addMonths > 0', () => {
    const baseExpiry = '2029-01-10T00:00:00.000Z'
    const result = generateLicenseRenewalPayload(
      {
        id: 't-2',
        nama: 'Toko Pro',
        plan: 'starter',
        serial_key: 'RLPOS-OLD-KEY',
        license_expires_at: baseExpiry
      },
      12,
      'pro'
    )

    expect(result.plan).toBe('pro')
    expect(new Date(result.license_expires_at).getUTCFullYear()).toBe(2030)
    expect(result.serial_key).not.toBe('RLPOS-OLD-KEY')
    expect(result.subscription_status).toBe('ACTIVE')
  })

  it('migration 20261207000001 enforces Super Admin check, fn_resolve_tier_profile, and bypass_tenant_guard', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'supabase/migrations/20261207000001_founder_update_tenant_license_rpc.sql'
    )
    const sql = fs.readFileSync(sqlPath, 'utf8')

    expect(sql).toContain('public.fn_founder_update_tenant_license')
    expect(sql).toContain("public.current_user_role() = 'Super Admin'")
    expect(sql).toContain('public.fn_resolve_tier_profile(p_plan)')
    expect(sql).toContain("app.bypass_tenant_guard', 'on'")
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.fn_founder_update_tenant_license')
  })
})
