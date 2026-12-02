import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { isNonOperatingCashflow } from '../../utils/financeHelpers'
import { isCarwashCrewPayrollSettlement } from '../../utils/reportClassificationHelpers'
import { calculateFounderPlatformMetrics } from '../founderService'
import { evaluateLicenseStatus } from '../../utils/licenseHelpers'
import { getRoleLandingRoute, ROLES } from '../../constants/roles'
import { parseMandiriNotificationEmail } from '../mandiriEmailParser'
import { lookupCustomerByPlate, upsertCRMCustomerProfile } from '../crmService'

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
const readRepoFile = (relPath) => fs.readFileSync(path.join(repoRoot, relPath), 'utf8')

describe('Batch 3: Finance/P&L Parity, Founder, License, Auth & CRM fixes', () => {
  it('excludes non-operating cashflow movements and carwash crew payroll settlements (Accrual basis)', () => {
    expect(isNonOperatingCashflow({ jenis: 'Mutasi Internal', kategori: 'Transfer Saldo', keterangan_transaksi: 'Pindah Saldo Kas' })).toBe(true)
    expect(isNonOperatingCashflow({ kategori: 'Prive Pemilik', keterangan_transaksi: 'Tarik Prive' })).toBe(true)
    expect(isNonOperatingCashflow({ kategori: 'Operasional', keterangan_transaksi: 'Beli sabun cuci' })).toBe(false)

    const crewIds = new Set(['cw-1'])
    const crewNames = new Set(['budi'])

    expect(
      isCarwashCrewPayrollSettlement(
        { jenis: 'pengeluaran', kategori: 'Gaji Karyawan', karyawan_id: 'cw-1', keterangan_transaksi: 'Pelunasan Gaji Budi' },
        crewIds,
        crewNames
      )
    ).toBe(true)

    expect(
      isCarwashCrewPayrollSettlement(
        { jenis: 'pengeluaran', kategori: 'Gaji Karyawan', keterangan_transaksi: 'Pelunasan Gaji Budi' },
        crewIds,
        crewNames
      )
    ).toBe(true)

    expect(
      isCarwashCrewPayrollSettlement(
        { jenis: 'pengeluaran', kategori: 'Gaji Karyawan', karyawan_id: 'office-9', keterangan_transaksi: 'Gaji Staff Admin Sinta' },
        crewIds,
        crewNames
      )
    ).toBe(false)
  })

  it('calculates TRIAL MRR as 0 and detects lowercase archived/suspended tenants in calculateFounderPlatformMetrics', () => {
    const metrics = calculateFounderPlatformMetrics({
      tenants: [
        { id: 't1', plan: 'TRIAL', status: 'active' },
        { id: 't2', plan: 'PRO', status: 'archived' },
        { id: 't3', plan: 'BASIC', subscription_status: 'suspended' },
        { id: 't4', plan: 'STARTER', status: 'active' }
      ],
      transactions: []
    })

    expect(metrics.totalTenants).toBe(4)
    expect(metrics.activeTenants).toBe(2)
    expect(metrics.suspendedTenants).toBe(2)
    expect(metrics.estimatedMRR).toBe(149000)
  })

  it('rejects REVOKED/SUSPENDED/EXPIRED licenses even when expiry date is in the future', () => {
    const future = new Date(Date.now() + 30 * 86400 * 1000).toISOString()

    for (const status of ['REVOKED', 'SUSPENDED', 'EXPIRED', 'INACTIVE']) {
      const res = evaluateLicenseStatus({ status, expires_at: future, plan: 'pro' })
      expect(res.status).toBe('EXPIRED')
      expect(res.isExpired).toBe(true)
      expect(res.isActive).toBe(false)
    }
  })

  it('routes roles accurately based on enableFounderConsole and loop-free role defaults', () => {
    expect(getRoleLandingRoute(ROLES.SUPER_ADMIN, { enableFounderConsole: false })).toBe('/superadmin')
    expect(getRoleLandingRoute(ROLES.SUPER_ADMIN, { enableFounderConsole: true })).toBe('/founder')
    expect(getRoleLandingRoute(ROLES.KARYAWAN_CUCI, { hasQueue: false })).toBe('/queue')
    expect(getRoleLandingRoute(ROLES.KARYAWAN_CUCI, { hasQueue: true })).toBe('/queue')
  })

  it('uses WIB timezone fallback for Mandiri email book_date near midnight UTC', () => {
    const parsed = parseMandiriNotificationEmail({
      subject: "Bukti Transaksi Transfer BI-FAST - Livin' by Mandiri",
      from: 'noreply.livin@bankmandiri.co.id',
      body: '<table><tr><td>Status Transaksi</td><td>Berhasil</td></tr><tr><td>Sumber Dana</td><td>13700****1122</td></tr><tr><td>Nominal Transfer</td><td>Rp 50.000,00</td></tr></table>',
      receivedAt: '2026-12-01T18:30:00.000Z'
    })

    expect(parsed.postable).toBe(true)
    expect(parsed.book_date).toBe('2026-12-02')
  })

  it('computes CRM RFM churn accurately and filters out Batal/Pending while scoping CRM updates by tenant_id', async () => {
    const olderVisitDate = new Date(Date.now() - 60 * 86400 * 1000).toISOString().slice(0, 10)
    const oldVisitDate = new Date(Date.now() - 45 * 86400 * 1000).toISOString().slice(0, 10)
    const recentDate = new Date().toISOString().slice(0, 10)

    const createTableChain = (rows) => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        range: async () => ({ data: rows, error: null }),
        in: async () => ({ data: rows, error: null }),
        ilike: () => chain,
        limit: async () => ({ data: rows, error: null }),
        then: (resolve) => resolve({ data: rows, error: null })
      }
      return chain
    }

    const mockDb = {
      from: (table) => {
        if (table === 'crm_settings') return createTableChain([])
        if (table === 'carwash') {
          return createTableChain([
            { id: 'cw1', tenant_id: 't1', plat_nomor: 'B 1234 XYZ', harga: 50000, tanggal: oldVisitDate, status_cuci: 'Selesai' },
            { id: 'cw2', tenant_id: 't1', plat_nomor: 'B 1234 XYZ', harga: 50000, tanggal: olderVisitDate, status_cuci: 'Selesai' },
            { id: 'cw3', tenant_id: 't1', plat_nomor: 'B 1234 XYZ', harga: 90000, tanggal: recentDate, status_cuci: 'Batal' }
          ])
        }
        if (table === 'struk') {
          return createTableChain([
            { id: 's1', tenant_id: 't1', nama_pelanggan: 'B 1234 XYZ', total_tagihan: 25000, tanggal: oldVisitDate, status: 'Lunas' },
            { id: 's2', tenant_id: 't1', nama_pelanggan: 'B 1234 XYZ', total_tagihan: 40000, tanggal: recentDate, status: 'Pending' }
          ])
        }
        if (table === 'crm_customers') {
          return createTableChain([
            { id: 'c1', tenant_id: 't1', plat: 'B 1234 XYZ', nama_pelanggan: 'Andi' }
          ])
        }
        return createTableChain([])
      }
    }

    const customer = await lookupCustomerByPlate(mockDb, 't1', 'B1234XYZ')
    expect(customer).not.toBeNull()
    expect(customer.totalVisits).toBe(2)
    expect(customer.totalSpent).toBe(125000)
    expect(customer.segment.code).toBe('AT_RISK')
    expect(customer.segment.isChurnRisk).toBe(true)

    const eqCalls = []
    const updateDb = {
      from: (table) => {
        if (table !== 'crm_customers') return createTableChain([])
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({ data: [{ id: 'c1' }], error: null })
            })
          }),
          update: () => ({
            eq: (col, val) => {
              eqCalls.push([col, val])
              return {
                eq: async (col2, val2) => {
                  eqCalls.push([col2, val2])
                  return { data: [{ id: 'c1' }], error: null }
                }
              }
            }
          })
        }
      }
    }

    const upsertRes = await upsertCRMCustomerProfile(updateDb, {
      tenant_id: 't1',
      plat: 'B 1234 XYZ',
      nama_pelanggan: 'Andi Baru'
    })
    expect(upsertRes.error).toBeNull()
    expect(eqCalls).toContainEqual(['id', 'c1'])
    expect(eqCalls).toContainEqual(['tenant_id', 't1'])
  })

  it('preserves SQL consolidation, license, service, and UI hardening invariants across Batch 3 files', () => {
    const sql = readRepoFile('supabase/migrations/20261202000003_p1_consolidation_and_license_fixes.sql')
      .replace(/--.*$/gm, '')
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_get_owner_consolidated_summary(')
    expect(sql).toContain('FROM public.cashflow')
    expect(sql).toContain("'super admin'")
    expect(sql).toMatch(/ORDER BY created_at DESC\s+LIMIT 1\s+FOR UPDATE/)

    const financeSvc = readRepoFile('src/services/financeService.js')
    expect(financeSvc).toContain("select('id, pos, label, tipe, opening_balance, current_balance, is_active')")
    expect(financeSvc).toContain("select('id, pos, label, tipe, balance, is_active')")

    const invSvc = readRepoFile('src/services/inventoryService.js')
    expect(invSvc).not.toContain('p_tenant_id')

    const financePage = readRepoFile('src/pages/Finance.jsx')
    expect(financePage).toContain('isNonOperatingCashflow')
    expect(financePage).not.toContain('catatan_customer')

    const dbPage = readRepoFile('src/pages/Database.jsx')
    expect(dbPage).not.toContain('saldo_cash')
    expect(dbPage).toContain('saldo_kas')
    expect(dbPage).toContain(".eq('tenant_id', activeTenant.id)")

    const loginPage = readRepoFile('src/pages/Login.jsx')
    expect(loginPage).not.toContain("!cleanIdentifier.includes('.')")
    expect(loginPage).not.toContain("!identifier.includes('.')")

    const superAdminPage = readRepoFile('src/pages/SuperAdmin.jsx')
    expect(superAdminPage).toContain('valid_until')
    expect(superAdminPage).toContain('Purge transaksi otomatis hanya tersedia di mode sandbox lokal')

    const authCtx = readRepoFile('src/context/AuthContext.jsx')
    expect(authCtx).toContain('switchSeqRef')
    expect(authCtx).toContain('fn_switch_active_tenant')
  })
})
