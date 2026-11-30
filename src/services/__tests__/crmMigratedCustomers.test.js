import { describe, it, expect, beforeEach } from 'vitest'
import { createLocalClient, DEFAULT_TENANT_ID } from '../localDbEngine.js'
import { aggregateCustomerCRMData, lookupCustomerByPlate } from '../crmService.js'

/**
 * Wraps a localDbEngine client to simulate Supabase PostgREST's 1,000-row default
 * cap whenever a query does not explicitly pass `.range(from, to)`.
 */
function createPostgrestCappedDb(baseDb, maxRows = 1000) {
  return {
    isLocal: baseDb.isLocal,
    rpc: baseDb.rpc?.bind(baseDb),
    getActiveActorContext: baseDb.getActiveActorContext?.bind(baseDb),
    from(table) {
      const builder = baseDb.from(table)
      let hasExplicitRange = false
      const originalRange = builder.range.bind(builder)
      builder.range = (from, to) => {
        hasExplicitRange = true
        return originalRange(from, to)
      }
      const originalThen = builder.then.bind(builder)
      builder.then = (resolve, reject) => {
        return originalThen((res) => {
          if (!hasExplicitRange && Array.isArray(res?.data) && res.data.length > maxRows) {
            resolve({ ...res, data: res.data.slice(0, maxRows) })
          } else {
            resolve(res)
          }
        }, reject)
      }
      return builder
    },
  }
}

describe('CRM Migrated Customers (>1,000 rows & standalone crm_customers visibility)', () => {
  let db

  beforeEach(() => {
    db = createLocalClient()
    db.erp.resetDatabase(false)
  })

  it('displays standalone migrated crm_customers even when carwash table is empty and merges spaced/spaceless plates without duplicating', async () => {
    await db.from('crm_customers').insert([
      {
        id: 'crm_mig_bk1987leo',
        tenant_id: DEFAULT_TENANT_ID,
        plat: 'BK1987LEO',
        nama: 'BK1987LEO',
        nama_pelanggan: 'BK1987LEO',
        no_whatsapp: '081370924772',
        model_kendaraan: 'Xpander',
        catatan_khusus: '[Migrasi DB Lama] 15x kunjungan',
      },
      {
        id: 'crm_mig_bk1626wv',
        tenant_id: DEFAULT_TENANT_ID,
        plat: 'BK1626WV',
        nama: 'Pak Budi',
        nama_pelanggan: 'Pak Budi',
        no_whatsapp: '082273549791',
        model_kendaraan: 'Xenia',
        catatan_khusus: '[Migrasi DB Lama] 17x kunjungan',
      },
    ])

    // 1. Standalone (0 carwash rows)
    const standaloneList = await aggregateCustomerCRMData(db, DEFAULT_TENANT_ID)
    expect(standaloneList.length).toBe(2)

    const xenia = standaloneList.find((c) => c.plat === 'BK1626WV')
    expect(xenia).toBeDefined()
    expect(xenia.totalVisits).toBe(0)
    expect(xenia.model).toBe('Xenia')
    expect(xenia.noTelepon).toBe('082273549791')
    expect(xenia.catatanKhusus).toBe('[Migrasi DB Lama] 17x kunjungan')
    expect(xenia.favPkg).toBe('-')

    // 2. Add a spaced carwash transaction for BK1987LEO -> should merge without creating a duplicate row
    await db.from('carwash').insert([
      {
        tenant_id: DEFAULT_TENANT_ID,
        plat: 'BK 1987 LEO',
        model: 'Xpander',
        harga: 55000,
        paket: 'PAKET CUCI BIASA',
        tanggal: '2026-11-28',
      },
    ])

    const mergedList = await aggregateCustomerCRMData(db, DEFAULT_TENANT_ID)
    const leoMatches = mergedList.filter((c) => c.plat.replace(/\s+/g, '') === 'BK1987LEO')
    expect(leoMatches.length).toBe(1)
    expect(leoMatches[0].totalVisits).toBe(1)
    expect(leoMatches[0].noTelepon).toBe('081370924772')
    expect(leoMatches[0].catatanKhusus).toBe('[Migrasi DB Lama] 15x kunjungan')
  })

  it('paginates past 1,000 crm_customers rows in aggregateCustomerCRMData and isolates tenants strictly', async () => {
    const bulkRows = Array.from({ length: 1250 }, (_, idx) => {
      const code = String(idx + 1).padStart(4, '0')
      return {
        id: `crm_bulk_${code}`,
        tenant_id: DEFAULT_TENANT_ID,
        plat: `BK${code}TST`,
        nama: `Pelanggan ${code}`,
        nama_pelanggan: `Pelanggan ${code}`,
        no_whatsapp: `0812000${code}`,
        model_kendaraan: 'Avanza',
        catatan_khusus: '',
      }
    })
    bulkRows.push({
      id: 'crm_foreign_001',
      tenant_id: 'tenant_demo_carwash',
      plat: 'D9999OTH',
      nama: 'Foreign',
      nama_pelanggan: 'Foreign',
      no_whatsapp: '0899999999',
      model_kendaraan: 'Brio',
      catatan_khusus: '',
    })

    await db.from('crm_customers').insert(bulkRows)

    const cappedDb = createPostgrestCappedDb(db, 1000)
    const customers = await aggregateCustomerCRMData(cappedDb, DEFAULT_TENANT_ID)

    expect(customers.length).toBe(1250)
    expect(customers.find((c) => c.plat === 'BK1249TST')).toBeDefined()
    expect(customers.find((c) => c.plat === 'D9999OTH')).toBeUndefined()
  })

  it('finds customers beyond row 1,000 in lookupCustomerByPlate across spaceless/spaced/lowercase queries and isolates tenants', async () => {
    const bulkRows = Array.from({ length: 1250 }, (_, idx) => {
      const code = String(idx + 1).padStart(4, '0')
      return {
        id: `crm_lookup_${code}`,
        tenant_id: DEFAULT_TENANT_ID,
        plat: `BK${code}TST`,
        nama: `Customer ${code}`,
        nama_pelanggan: `Customer ${code}`,
        no_whatsapp: `0813000${code}`,
        model_kendaraan: 'Innova Reborn',
        catatan_khusus: 'Migrasi batch test',
      }
    })
    bulkRows.push({
      id: 'crm_lookup_foreign',
      tenant_id: 'tenant_demo_carwash',
      plat: 'BK8888FRG',
      nama: 'Tenant Lain',
      nama_pelanggan: 'Tenant Lain',
      no_whatsapp: '08199999999',
      model_kendaraan: 'Pajero',
      catatan_khusus: '',
    })

    await db.from('crm_customers').insert(bulkRows)

    const cappedDb = createPostgrestCappedDb(db, 1000)

    const resSpaceless = await lookupCustomerByPlate(cappedDb, DEFAULT_TENANT_ID, 'BK1249TST')
    expect(resSpaceless).not.toBeNull()
    expect(resSpaceless.model).toBe('Innova Reborn')
    expect(resSpaceless.noTelepon).toBe('08130001249')

    const resSpacedLower = await lookupCustomerByPlate(cappedDb, DEFAULT_TENANT_ID, 'bk 1249 tst')
    expect(resSpacedLower).not.toBeNull()
    expect(resSpacedLower.model).toBe('Innova Reborn')
    expect(resSpacedLower.noTelepon).toBe('08130001249')

    const resForeign = await lookupCustomerByPlate(cappedDb, DEFAULT_TENANT_ID, 'BK8888FRG')
    expect(resForeign).toBeNull()
  })
})
