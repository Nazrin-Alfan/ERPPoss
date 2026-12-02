import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { calculateCashierDrawerStatus } from '../../utils/helpers'

const ROOT = process.cwd()

describe('Batch 2: P0 POS Checkout, Loyalty, Void & Shift Closing Fixes', () => {
  it('calculateCashierDrawerStatus attributes overnight settled bill only to settlement date and excludes Pending bills', () => {
    const day1 = '2026-12-01'
    const day2 = '2026-12-02'
    const settledNextDay = {
      id_struk: 'STRUK-OVERNIGHT-1',
      total_tagihan: 150000,
      metode_bayar: 'CASH',
      nominal_cash: 150000,
      status_bayar: 'Selesai',
      tanggal: day1,
      waktu_dibayar: '2026-12-02T03:30:00.000Z'
    }
    const stillPending = {
      id_struk: 'STRUK-PENDING-1',
      total_tagihan: 75000,
      metode_bayar: 'CASH',
      status_bayar: 'Pending',
      tanggal: day1,
      waktu_dibayar: null
    }

    const day1Status = calculateCashierDrawerStatus({
      strukList: [settledNextDay, stillPending],
      expenses: [],
      startingCapital: 100000,
      targetDate: day1
    })
    expect(day1Status.todayIn).toBe(0)
    expect(day1Status.physicalDrawerCash).toBe(100000)

    const day2Status = calculateCashierDrawerStatus({
      strukList: [settledNextDay, stillPending],
      expenses: [],
      startingCapital: 100000,
      targetDate: day2
    })
    expect(day2Status.todayIn).toBe(150000)
    expect(day2Status.physicalDrawerCash).toBe(250000)
  })

  it('ShiftClosingModal uses toLocaleString (no TypeError) and resets state when re-opened', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/components/pos/ShiftClosingModal.jsx'), 'utf8')
    expect(src).not.toContain('toLocaleDateString(\'id-ID\', { dateStyle:')
    expect(src).toContain("toLocaleString('id-ID', { dateStyle: 'full', timeStyle: 'short' })")
    expect(() => new Date().toLocaleString('id-ID', { dateStyle: 'full', timeStyle: 'short' })).not.toThrow()
    expect(src).toMatch(/useEffect\(\(\)\s*=>\s*\{[\s\S]*if\s*\(isOpen\)\s*\{[\s\S]*setIsSuccessClosed\(false\)/)
  })

  it('VoidReasonModal resets on open and updates customReason when switching presets', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/components/pos/VoidReasonModal.jsx'), 'utf8')
    expect(src).toMatch(/useEffect\(\(\)\s*=>\s*\{[\s\S]*if\s*\(isOpen\)/)
    const presetFnMatch = src.match(/const handleSelectPreset = [\s\S]*?\n\s*\}/)
    expect(presetFnMatch).not.toBeNull()
    expect(presetFnMatch[0]).not.toContain('if (!customReason)')
    expect(presetFnMatch[0]).toContain('setCustomReason(reason)')
  })

  it('HybridPOSPage fixes SPLIT uang_diterima, adds sync submit lock, preserves CRM customer name, and shows loyalty discount on receipt', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/pages/pos/HybridPOSPage.jsx'), 'utf8')
    expect(src).toContain('checkoutInFlightRef = useRef(false)')
    expect(src).toContain('if (checkoutInFlightRef.current) return')
    expect(src).toContain("paymentUpper === 'SPLIT' ? nCash : (nCash + nQris)")
    expect(src).toContain('branchId: profile?.branch_id || null')
    expect(src).toContain("nama_pelanggan: ''")
    expect(src).toContain('diskon_carwash: totalDiskonCarwash')
  })

  it('CarwashQueue excludes Batal vehicles and stops optimistic update on DB write error', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/pages/CarwashQueue.jsx'), 'utf8')
    expect(src).toContain("toLowerCase() !== 'batal'")
    expect(src).toMatch(/if\s*\(error\)\s*\{[\s\S]*setQueueError[\s\S]*return\s*\}/)
    expect(src).toContain("upd.eq('tenant_id', activeTenant.id)")
  })

  it('20261202000002 migration fixes loyalty double-discount, Pending edits, carwash BOM, void reversals, WIB dates, cross-day shifts, and money exchange', () => {
    const sqlPath = path.join(ROOT, 'supabase/migrations/20261202000002_p0_pos_checkout_void_shift_fixes.sql')
    expect(fs.existsSync(sqlPath)).toBe(true)
    const sql = fs.readFileSync(sqlPath, 'utf8')

    // 1. Named args + idempotent loyalty discount
    expect(sql).toContain('p_request_key => v_id_struk')
    expect(sql).toContain('v_diskon_carwash := v_total_carwash;')
    expect(sql).toContain('v_diskon := v_diskon_cafe + v_diskon_carwash;')

    // 2. Pending edit cleanup & Batal rejection
    expect(sql).toContain("BILL_CANCELLED")
    expect(sql).toContain('DELETE FROM public.barang_keluar WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;')
    expect(sql).toContain('DELETE FROM public.cafe WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;')
    expect(sql).toContain('DELETE FROM public.carwash WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;')

    // 3. Carwash BOM + operational columns + waktu_dibayar
    expect(sql).toContain('AND carwash_package_id = v_cw_package_id')
    expect(sql).toContain('kehadiran, kondisi_bodi, barang_berharga')
    expect(sql).toContain('v_waktu_dibayar')

    // 4. Void reversal of barang_keluar + loyalty logs/claims + WIB dates
    const sqlNoComments = sql.replace(/--.*$/gm, '')
    expect(sql).toContain('DELETE FROM public.crm_loyalty_logs')
    expect(sql).toContain("SET status = 'VOIDED'")
    expect(sql).toContain("AT TIME ZONE 'Asia/Jakarta')::date")
    expect(sqlNoComments).not.toContain('CURRENT_DATE')

    // 5. Cross-day shift filter + money exchange LEAST(v_cash_out, v_qris_in)
    expect(sql).toContain("COALESCE((waktu_dibayar AT TIME ZONE 'Asia/Jakarta')::date, tanggal) = v_tanggal")
    expect(sql).toContain('LEAST(v_cash_out, v_qris_in)')
  })
})
