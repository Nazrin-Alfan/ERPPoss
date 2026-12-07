import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { resolveCarwashWage } from '../../utils/carwashHelpers'
import { groupDailyPosCashflows, isNonOperatingCashflow, isPosReceiptIncomeRow } from '../../utils/financeHelpers'
import {
  createLocalClient,
  DEFAULT_TENANT_ID,
  DEFAULT_BRANCH_ID,
  generateLocalUuid,
  setActiveActorContext,
  resetActiveActorContext,
} from '../localDbEngine'

const ROOT = process.cwd()

describe('Fase A: Finance GL Sync, Carwash Wage, Shift Parity & Rollup UX', () => {
  let db

  beforeEach(() => {
    resetActiveActorContext()
    db = createLocalClient()
    db.erp.resetDatabase(true)
    db.localDb.store.data.journal_entries = []
    db.localDb.store.data.journal_entry_lines = []
    db.localDb.store.saveToStorage(true)
  })

  it('TC_01 (P1-5): resolveCarwashWage prioritizes gaji_pencuci, then gaji_anggota * crewCount, then legacy komisi', () => {
    expect(resolveCarwashWage({ gaji_pencuci: 25000, gaji_anggota: 12500, anggota_1: 'A', anggota_2: 'B' })).toBe(25000)
    expect(resolveCarwashWage({ gaji_pencuci: 0, gaji_anggota: 15000, anggota_1: 'A', anggota_2: 'B' })).toBe(30000)
    expect(resolveCarwashWage({ gaji_pencuci: 0, gaji_anggota: 15000, anggota_1: 'A', anggota_2: '' })).toBe(15000)
    expect(resolveCarwashWage({ komisi_1: 10000, komisi_2: 10000 })).toBe(20000)
    expect(resolveCarwashWage({})).toBe(0)

    const reportsSrc = fs.readFileSync(path.join(ROOT, 'src/pages/Reports.jsx'), 'utf8')
    const dashboardSrc = fs.readFileSync(path.join(ROOT, 'src/pages/Dashboard.jsx'), 'utf8')
    const glSvcSrc = fs.readFileSync(path.join(ROOT, 'src/services/generalLedgerService.js'), 'utf8')
    expect(reportsSrc).not.toContain('cw.komisi_1')
    expect(dashboardSrc).not.toContain('cw.komisi_1')
    expect(glSvcSrc).not.toContain('c.komisi_1')
  })

  it('TC_02 (P1-6): groupDailyPosCashflows rolls up only POS receipt income per (tanggal, pocket_id/pos)', () => {
    const rows = [
      { id_cashflow: 'cf-pos-1', id_sumber: 'CF-POS-001', tanggal: '2026-12-03', jenis: 'Pemasukan', kategori: 'Pendapatan Kasir', keterangan_transaksi: 'Penjualan Kasir POS #001', pos: 'SALDO CASH', pocket_id: 'pkt-cash', pemasukan: 50000, pengeluaran: 0, created_at: '2026-12-03T09:00:00Z' },
      { id_cashflow: 'cf-pos-2', id_sumber: 'CF-SETTLE-002', tanggal: '2026-12-03', jenis: 'Pemasukan', kategori: 'Pendapatan Kasir', keterangan_transaksi: 'Pelunasan POS Struk #002', pos: 'SALDO CASH', pocket_id: 'pkt-cash', pemasukan: 75000, pengeluaran: 0, created_at: '2026-12-03T10:00:00Z' },
      { id_cashflow: 'cf-pos-3', id_sumber: 'CF-POS-DIGITAL-003', tanggal: '2026-12-03', jenis: 'Pemasukan', kategori: 'Pendapatan Kasir', keterangan_transaksi: 'Penjualan Kasir QRIS #003', pos: 'SALDO REKENING Y', pocket_id: 'pkt-bank', pemasukan: 120000, pengeluaran: 0, created_at: '2026-12-03T11:00:00Z' },
      { id_cashflow: 'cf-exp-1', id_sumber: 'exp-1', tanggal: '2026-12-03', jenis: 'Pengeluaran Cafe', kategori: 'Operasional', keterangan_transaksi: 'Beli Es Batu', pos: 'SALDO CASH', pocket_id: 'pkt-cash', pemasukan: 0, pengeluaran: 20000, created_at: '2026-12-03T11:30:00Z' },
      { id_cashflow: 'cf-exch-1', id_sumber: 'EXCH-1', tanggal: '2026-12-03', jenis: 'Pindah', kategori: 'Tukar Uang', keterangan_transaksi: 'Tukar Uang Cash Keluar', pos: 'SALDO CASH', pocket_id: 'pkt-cash', pemasukan: 0, pengeluaran: 100000, created_at: '2026-12-03T12:00:00Z' },
      { id_cashflow: 'cf-void-1', id_sumber: 'CF-VOID-CF-POS-001', tanggal: '2026-12-03', jenis: 'Pengeluaran', kategori: 'Pembatalan / Void POS', keterangan_transaksi: 'Void Struk', pos: 'SALDO CASH', pocket_id: 'pkt-cash', pemasukan: 0, pengeluaran: 50000, created_at: '2026-12-03T12:15:00Z' },
      { id_cashflow: 'cf-inc-manual', id_sumber: null, tanggal: '2026-12-03', jenis: 'Pemasukan', kategori: 'Pendapatan Lain-lain', keterangan_transaksi: 'Sewa Tempat Promo', pos: 'SALDO CASH', pocket_id: 'pkt-cash', pemasukan: 200000, pengeluaran: 0, created_at: '2026-12-03T13:00:00Z' },
    ]

    expect(isPosReceiptIncomeRow(rows[0])).toBe(true)
    expect(isPosReceiptIncomeRow(rows[1])).toBe(true)
    expect(isPosReceiptIncomeRow(rows[5])).toBe(false)
    expect(isPosReceiptIncomeRow(rows[6])).toBe(false)

    const grouped = groupDailyPosCashflows(rows)
    const summaryRows = grouped.filter((r) => r.isPosSummaryGroup)
    const singleRows = grouped.filter((r) => !r.isPosSummaryGroup)

    expect(summaryRows).toHaveLength(2)
    const cashGroup = summaryRows.find((g) => g.pos === 'SALDO CASH')
    expect(cashGroup.txCount).toBe(2)
    expect(cashGroup.pemasukan).toBe(125000)
    expect(cashGroup.items).toHaveLength(2)

    const bankGroup = summaryRows.find((g) => g.pos === 'SALDO REKENING Y')
    expect(bankGroup.txCount).toBe(1)
    expect(bankGroup.pemasukan).toBe(120000)

    expect(singleRows.map((r) => r.id_cashflow)).toEqual(['cf-exp-1', 'cf-exch-1', 'cf-void-1', 'cf-inc-manual'])
  })

  it('TC_03 (P0-1 & P0-4): POS pengeluaran lifecycle (insert/update/delete) syncs cashflow + GL and shift preview reads Kasir & SALDO CASH', async () => {
    const expId = generateLocalUuid()
    const today = '2026-12-03'
    const store = db.localDb.store

    await db.from('pengeluaran').insert({
      id: expId,
      id_pengeluaran: expId,
      tenant_id: DEFAULT_TENANT_ID,
      branch_id: DEFAULT_BRANCH_ID,
      tanggal: today,
      jam: '09:00:00',
      jenis: 'Pengeluaran Cafe',
      kategori: 'Operasional',
      nama_pengeluaran: 'Beli Susu Cair',
      nominal: 50000,
      pos: 'SALDO CASH',
      apakah_stok: false,
      qty: 0,
    })

    // Legacy 'Kasir' expense row for shift closing parity
    const legacyId = generateLocalUuid()
    await db.from('pengeluaran').insert({
      id: legacyId,
      id_pengeluaran: legacyId,
      tenant_id: DEFAULT_TENANT_ID,
      branch_id: DEFAULT_BRANCH_ID,
      tanggal: today,
      jam: '09:30:00',
      jenis: 'Pengeluaran Cafe',
      kategori: 'Operasional',
      nama_pengeluaran: 'Es Kristal',
      nominal: 25000,
      pos: 'Kasir',
      apakah_stok: false,
      qty: 0,
    })

    const preview = await db.rpc('fn_get_cashier_shift_preview', {
      p_tenant_id: DEFAULT_TENANT_ID,
      p_branch_id: DEFAULT_BRANCH_ID,
      p_tanggal: today,
    })
    expect(preview.error).toBeNull()
    expect(preview.data.expenses).toBe(75000)

    let cfRow = store.getTable('cashflow').find((c) => c.id_sumber === expId)
    expect(cfRow).toBeDefined()
    expect(cfRow.pengeluaran).toBe(50000)
    expect(cfRow.pos).toBe('SALDO CASH')

    // Update nominal -> cashflow synced + reversal journal posted
    await db.from('pengeluaran').update({ nominal: 80000 }).eq('id', expId).eq('tenant_id', DEFAULT_TENANT_ID)
    cfRow = store.getTable('cashflow').find((c) => c.id_sumber === expId)
    expect(cfRow.pengeluaran).toBe(80000)
    const expJournals = store.getTable('journal_entries').filter((j) => j.source_id === expId)
    expect(expJournals.length).toBeGreaterThanOrEqual(2)

    // Delete -> linked cashflow removed & reversal posted
    await db.from('pengeluaran').delete().eq('id', expId).eq('tenant_id', DEFAULT_TENANT_ID)
    expect(store.getTable('cashflow').find((c) => c.id_sumber === expId)).toBeUndefined()

    // P0-4: CF-VOID-* excluded from non-operating cashflow
    expect(isNonOperatingCashflow({ id_sumber: 'CF-VOID-CF-POS-1', jenis: 'Pengeluaran', kategori: 'Pembatalan / Void POS', pengeluaran: 50000 })).toBe(true)
  })

  it('TC_04 (P0-2): fn_record_cashier_money_exchange posts balanced GL journals for fee > 0 and fee < 0', async () => {
    const store = db.localDb.store
    const resPosFee = await db.rpc('fn_record_cashier_money_exchange', {
      p_tenant_id: DEFAULT_TENANT_ID,
      p_branch_id: DEFAULT_BRANCH_ID,
      p_kasir: 'KASIR1',
      p_cash_out: 100000,
      p_qris_in: 105000,
      p_customer: 'Budi',
      p_tanggal: '2026-12-03',
    })
    expect(resPosFee.error).toBeNull()

    const je1 = store.getTable('journal_entries').find((j) => j.source_id === resPosFee.data.reference_id)
    expect(je1).toBeDefined()
    const lines1 = store.getTable('journal_entry_lines').filter((l) => l.journal_entry_id === je1.id)
    const dr1 = lines1.reduce((s, l) => s + Number(l.debit || 0), 0)
    const cr1 = lines1.reduce((s, l) => s + Number(l.credit || 0), 0)
    expect(dr1).toBe(105000)
    expect(cr1).toBe(105000)

    const resNegFee = await db.rpc('fn_record_cashier_money_exchange', {
      p_tenant_id: DEFAULT_TENANT_ID,
      p_branch_id: DEFAULT_BRANCH_ID,
      p_kasir: 'KASIR1',
      p_cash_out: 100000,
      p_qris_in: 98000,
      p_customer: 'Sari',
      p_tanggal: '2026-12-03',
    })
    expect(resNegFee.error).toBeNull()
    const je2 = store.getTable('journal_entries').find((j) => j.source_id === resNegFee.data.reference_id)
    expect(je2).toBeDefined()
    const lines2 = store.getTable('journal_entry_lines').filter((l) => l.journal_entry_id === je2.id)
    const dr2 = lines2.reduce((s, l) => s + Number(l.debit || 0), 0)
    const cr2 = lines2.reduce((s, l) => s + Number(l.credit || 0), 0)
    expect(dr2).toBe(100000)
    expect(cr2).toBe(100000)
  })

  it('TC_05 (P0-3 & Tenant Security): fn_record_manual_cashflow & fn_mutate_manual_cashflow keep cashflow, restock, and GL in sync while enforcing tenant & system guards', async () => {
    const store = db.localDb.store
    setActiveActorContext({ id: 'owner-1', role: 'Owner', tenant_id: DEFAULT_TENANT_ID, branch_id: DEFAULT_BRANCH_ID })

    const expRes = await db.rpc('fn_record_manual_cashflow', {
      p_tenant_id: DEFAULT_TENANT_ID,
      p_branch_id: DEFAULT_BRANCH_ID,
      p_payload: {
        mode: 'EXPENSE',
        tanggal: '2026-12-03',
        jenis: 'Pengeluaran Bersama',
        kategori: 'Listrik, Air & Utilitas',
        keterangan_transaksi: 'Tagihan PLN Desember',
        nominal: 250000,
        pos: 'SALDO CASH',
      },
      p_items: [],
    })
    expect(expRes.error).toBeNull()
    const cfId = expRes.data.cashflow_id
    expect(cfId).toBeTruthy()
    const jeExp = store.getTable('journal_entries').find((j) => j.source_id === expRes.data.id_cashflow)
    expect(jeExp).toBeDefined()
    expect(jeExp.total_amount).toBe(250000)

    const trfRes = await db.rpc('fn_record_manual_cashflow', {
      p_tenant_id: DEFAULT_TENANT_ID,
      p_branch_id: DEFAULT_BRANCH_ID,
      p_payload: {
        mode: 'TRANSFER',
        tanggal: '2026-12-03',
        pos_asal: 'SALDO CASH',
        pos_tujuan: 'SALDO REKENING Y',
        nominal: 300000,
        keterangan_transaksi: 'Setor Tunai ke Bank',
      },
      p_items: [],
    })
    expect(trfRes.error).toBeNull()
    const jeTrf = store.getTable('journal_entries').find((j) => j.source_id === trfRes.data.reference_id)
    expect(jeTrf).toBeDefined()
    expect(jeTrf.total_amount).toBe(300000)

    // Tenant B breach attempt on Tenant A cashflow MUST fail
    setActiveActorContext({ id: 'owner-b', role: 'Owner', tenant_id: 'tenant-other-999', branch_id: 'branch-other-1' })
    const breachRes = await db.rpc('fn_mutate_manual_cashflow', {
      p_action: 'DELETE',
      p_tenant_id: DEFAULT_TENANT_ID,
      p_cashflow_id: cfId,
    })
    expect(breachRes.error).not.toBeNull()

    // Owner A updates then deletes manual cashflow -> reversal journal created
    setActiveActorContext({ id: 'owner-1', role: 'Owner', tenant_id: DEFAULT_TENANT_ID, branch_id: DEFAULT_BRANCH_ID })
    const updRes = await db.rpc('fn_mutate_manual_cashflow', {
      p_action: 'UPDATE',
      p_tenant_id: DEFAULT_TENANT_ID,
      p_cashflow_id: cfId,
      p_payload: { nominal: 275000, keterangan_transaksi: 'Tagihan PLN Revisi' },
    })
    expect(updRes.error).toBeNull()
    const updatedCf = store.getTable('cashflow').find((c) => c.id === cfId)
    expect(updatedCf.pengeluaran).toBe(275000)

    const delRes = await db.rpc('fn_mutate_manual_cashflow', {
      p_action: 'DELETE',
      p_tenant_id: DEFAULT_TENANT_ID,
      p_cashflow_id: cfId,
    })
    expect(delRes.error).toBeNull()
    expect(store.getTable('cashflow').find((c) => c.id === cfId)).toBeUndefined()

    // Deleting one transfer leg deletes both paired legs & reverses transfer journal
    const trfUpdBlock = await db.rpc('fn_mutate_manual_cashflow', {
      p_action: 'UPDATE',
      p_tenant_id: DEFAULT_TENANT_ID,
      p_cashflow_id: trfRes.data.pair_cashflow_id,
      p_payload: { nominal: 100000 },
    })
    expect(trfUpdBlock.error).not.toBeNull()
    const trfDelRes = await db.rpc('fn_mutate_manual_cashflow', {
      p_action: 'DELETE',
      p_tenant_id: DEFAULT_TENANT_ID,
      p_cashflow_id: trfRes.data.pair_cashflow_id,
    })
    expect(trfDelRes.error).toBeNull()
    expect(store.getTable('cashflow').filter((c) => c.id_sumber === trfRes.data.reference_id)).toHaveLength(0)

    // Protected POS cashflow cannot be deleted via fn_mutate_manual_cashflow
    const posCfUuid = generateLocalUuid()
    store.getTable('cashflow').push({
      id: posCfUuid,
      id_cashflow: 'CF-POS-LOCKED-1',
      id_sumber: 'CF-POS-STRUK-1',
      tenant_id: DEFAULT_TENANT_ID,
      tanggal: '2026-12-03',
      jenis: 'Pemasukan',
      kategori: 'Pendapatan Kasir',
      pemasukan: 50000,
      pengeluaran: 0,
      pos: 'SALDO CASH',
    })
    const sysRes = await db.rpc('fn_mutate_manual_cashflow', {
      p_action: 'DELETE',
      p_tenant_id: DEFAULT_TENANT_ID,
      p_cashflow_id: posCfUuid,
    })
    expect(sysRes.error).not.toBeNull()
  })

  it('TC_06 (SQL Contract): 20261204000001_fase_a_finance_gl_sync_and_fixes.sql defines triggers, views, RPCs, and ACL lockdown', () => {
    const sqlPath = path.join(ROOT, 'supabase/migrations/20261204000001_fase_a_finance_gl_sync_and_fixes.sql')
    expect(fs.existsSync(sqlPath)).toBe(true)
    const sql = fs.readFileSync(sqlPath, 'utf8')

    expect(sql).toContain('trg_sync_pengeluaran_to_cashflow_and_gl')
    expect(sql).toContain("UPPER(TRIM(pos)) = 'KASIR'")
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_record_cashier_money_exchange(')
    expect(sql).toContain('CREATE OR REPLACE VIEW public.finance_summary')
    expect(sql).toContain('security_invoker = true')
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_record_manual_cashflow(')
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_mutate_manual_cashflow(')
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.fn_record_manual_cashflow(')
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.fn_mutate_manual_cashflow(')
  })
})
