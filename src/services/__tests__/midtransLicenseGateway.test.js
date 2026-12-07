import { describe, it, expect } from 'vitest'
import {
  SKEMA_B2_CATALOG,
  resolveServerBillingPlan,
  computeMidtransSignature,
  verifyMidtransSignature,
  mapMidtransTransactionState
} from '../../../supabase/functions/_shared/midtransCore.ts'
import {
  resolveBillingPlan,
  parseMidtransReturnOrderId
} from '../../utils/licenseHelpers.js'

describe('Midtrans Skema B2 Gateway Core (TDD)', () => {
  it('TC_PG_01: server catalog enforces exact Skema B2 IDR prices and durations', () => {
    expect(SKEMA_B2_CATALOG.starter.cycles.MONTHLY).toEqual({ amount: 79000, durationDays: 30 })
    expect(SKEMA_B2_CATALOG.starter.cycles.QUARTERLY).toEqual({ amount: 207000, durationDays: 90 })
    expect(SKEMA_B2_CATALOG.starter.cycles.ANNUAL).toEqual({ amount: 720000, durationDays: 365 })

    expect(SKEMA_B2_CATALOG.pro.cycles.MONTHLY).toEqual({ amount: 199000, durationDays: 30 })
    expect(SKEMA_B2_CATALOG.pro.cycles.QUARTERLY).toEqual({ amount: 537000, durationDays: 90 })
    expect(SKEMA_B2_CATALOG.pro.cycles.ANNUAL).toEqual({ amount: 1788000, durationDays: 365 })

    expect(SKEMA_B2_CATALOG.enterprise.cycles.MONTHLY).toEqual({ amount: 399000, durationDays: 30 })
    expect(SKEMA_B2_CATALOG.enterprise.cycles.QUARTERLY).toEqual({ amount: 1047000, durationDays: 90 })
    expect(SKEMA_B2_CATALOG.enterprise.cycles.ANNUAL).toEqual({ amount: 3588000, durationDays: 365 })

    const resolved = resolveServerBillingPlan('PRO_ANNUAL', 'ANNUAL')
    expect(resolved.tierCode).toBe('pro')
    expect(resolved.amount).toBe(1788000)
    expect(resolved.durationDays).toBe(365)
    expect(resolved.maxBranches).toBe(1)
    expect(resolved.maxUsers).toBe(15)
  })

  it('TC_PG_02: rejects unknown tier or billing cycle cleanly', () => {
    expect(() => resolveServerBillingPlan('FREE_HACK', 'ANNUAL')).toThrow()
    expect(() => resolveServerBillingPlan('pro', 'WEEKLY')).toThrow()
  })

  it('TC_PG_03: verifies SHA-512 Midtrans webhook signature and rejects tampered gross_amount', async () => {
    const serverKey = 'SB-Mid-server-TESTKEY123'
    const sig = await computeMidtransSignature('RLPOS-PRO-001', '200', '1788000.00', serverKey)

    expect(
      await verifyMidtransSignature({
        orderId: 'RLPOS-PRO-001',
        statusCode: '200',
        grossAmount: '1788000.00',
        signatureKey: sig,
        serverKey
      })
    ).toBe(true)

    expect(
      await verifyMidtransSignature({
        orderId: 'RLPOS-PRO-001',
        statusCode: '200',
        grossAmount: '1000.00', // tampered amount
        signatureKey: sig,
        serverKey
      })
    ).toBe(false)
  })

  it('TC_PG_04: maps Midtrans transaction_status and fraud_status accurately', () => {
    expect(mapMidtransTransactionState('settlement', 'accept')).toBe('PAID')
    expect(mapMidtransTransactionState('capture', 'accept')).toBe('PAID')
    expect(mapMidtransTransactionState('capture', 'challenge')).toBe('PENDING')
    expect(mapMidtransTransactionState('capture', 'deny')).toBe('FAILED')
    expect(mapMidtransTransactionState('pending', '')).toBe('PENDING')
    expect(mapMidtransTransactionState('expire', '')).toBe('EXPIRED')
    expect(mapMidtransTransactionState('cancel', '')).toBe('FAILED')
    expect(mapMidtransTransactionState('deny', '')).toBe('FAILED')
    expect(mapMidtransTransactionState('refund', '')).toBe('REFUNDED')
    expect(mapMidtransTransactionState('partial_refund', '')).toBe('REFUNDED')
    expect(mapMidtransTransactionState('chargeback', '')).toBe('REFUNDED')
    expect(mapMidtransTransactionState('partial_chargeback', '')).toBe('REFUNDED')
  })

  it('TC_PG_05: client helpers resolve Skema B2 plans and Midtrans callback query param', () => {
    const plan = resolveBillingPlan('BASIC_ANNUAL', 'QUARTERLY')
    expect(plan.tierCode).toBe('starter')
    expect(plan.totalPrice).toBe(207000)
    expect(plan.durationMonths).toBe(3)

    expect(parseMidtransReturnOrderId('?tab=license&midtrans_order_id=RLPOS-ABC123')).toBe('RLPOS-ABC123')
    expect(parseMidtransReturnOrderId('?order_id=RLPOS-SBX-999&status_code=200&transaction_status=settlement')).toBe('RLPOS-SBX-999')
    expect(parseMidtransReturnOrderId('?order_id=OTHER-123')).toBe('')
    expect(parseMidtransReturnOrderId('?tab=license')).toBe('')
  })
})
