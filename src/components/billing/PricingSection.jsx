import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, CreditCard, RefreshCw, Star } from 'lucide-react'
import { buttonVariants } from '../ui/Button'
import { cn } from '../../lib/cn'
import {
  SKEMA_B2_PLANS,
  clearMidtransReturnOrderId,
  normalizeTierCode,
  parseMidtransReturnOrderId,
  resolveBillingPlan
} from '../../utils/licenseHelpers'

const CYCLES = [
  { key: 'MONTHLY', label: 'Bulanan', badge: null },
  { key: 'QUARTERLY', label: '3 Bulanan', badge: null },
  { key: 'ANNUAL', label: 'Tahunan', badge: 'Hemat s.d. 25%' }
]

const formatIdr = (amount) => Number(amount || 0).toLocaleString('id-ID')

export default function PricingSection({
  variant = 'landing',
  isAuthenticated = false,
  initialCycle = 'ANNUAL',
  activeTier = null,
  loadingPlanKey = '',
  onSelectPlan = null,
  title = 'Paket Transparan Mulai Rp 60.000 / Bulan',
  description = 'Masa uji coba gratis 30 hari mendapat akses fitur PRO penuh (+7 hari tenggang). Pilih paket Skema B2 sesuai skala outlet Anda.'
}) {
  const normalizedInitialCycle = ['MONTHLY', 'QUARTERLY', 'ANNUAL'].includes(String(initialCycle || '').toUpperCase())
    ? String(initialCycle).toUpperCase()
    : 'ANNUAL'
  const [cycle, setCycle] = useState(normalizedInitialCycle)
  const normalizedActiveTier = activeTier ? normalizeTierCode(activeTier) : null
  const isCheckout = variant === 'checkout'

  const cycleSwitch = (
    <div
      role="group"
      aria-label="Pilih siklus tagihan"
      className="inline-flex flex-wrap items-center justify-center gap-1 p-1 rounded-full bg-subsurface border border-border shadow-xs"
    >
      {CYCLES.map((item) => {
        const isSelected = cycle === item.key
        return (
          <button
            key={item.key}
            type="button"
            aria-pressed={isSelected}
            onClick={() => setCycle(item.key)}
            className={cn(
              'min-h-[36px] px-3.5 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer select-none active:scale-[0.98]',
              isSelected
                ? 'bg-primary text-primary-foreground font-bold shadow-xs'
                : 'text-muted hover:text-foreground hover:bg-surface'
            )}
          >
            <span>{item.label}</span>
            {item.badge && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-primary-soft text-primary-soft-foreground">
                {item.badge}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )

  return (
    <div className={isCheckout ? 'space-y-5' : 'space-y-8'}>
      {isCheckout ? (
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          {(title || description) && (
            <div className="space-y-1">
              {title && (
                <h2 className="text-base font-bold tracking-tight text-foreground">
                  {title}
                </h2>
              )}
              {description && (
                <p className="text-xs text-muted leading-relaxed">
                  {description}
                </p>
              )}
            </div>
          )}
          <div className="shrink-0">{cycleSwitch}</div>
        </div>
      ) : (
        <>
          {(title || description) && (
            <div className="text-center max-w-3xl mx-auto space-y-2.5">
              <span className="inline-flex items-center px-3 py-1 rounded-full bg-primary-soft border border-primary/25 text-primary-soft-foreground text-[11px] font-bold uppercase tracking-wider">
                Skema B2 Resmi • Aktivasi Instan
              </span>
              {title && (
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
                  {title}
                </h2>
              )}
              {description && (
                <p className="text-xs sm:text-sm text-muted leading-relaxed">
                  {description}
                </p>
              )}
            </div>
          )}
          <div className="flex justify-center">{cycleSwitch}</div>
        </>
      )}

      {/* 3-Column Pricing Cards Grid */}
      <div
        className={cn(
          'grid grid-cols-1 items-stretch',
          isCheckout ? 'lg:grid-cols-3 gap-4' : 'md:grid-cols-3 gap-5'
        )}
      >
        {SKEMA_B2_PLANS.map((plan) => {
          const cycleInfo = plan.cycles[cycle] || plan.cycles.ANNUAL
          const isCurrent = normalizedActiveTier === plan.code
          const planKey = `${plan.code}_${cycle}`
          const isLoading = loadingPlanKey === planKey
          const ctaLabel = isCheckout
            ? plan.isPopular
              ? 'Bayar Pro'
              : `Pilih ${plan.name}`
            : plan.isPopular
              ? 'Coba PRO 30 Hari'
              : `Pilih ${plan.name}`
          const cycleUnit = cycle === 'MONTHLY' ? 'bln' : cycle === 'QUARTERLY' ? '3 bln' : 'thn'

          return (
            <div
              key={plan.code}
              className={cn(
                'rounded-2xl bg-surface flex flex-col justify-between transition-colors duration-150',
                isCheckout ? 'p-5' : 'p-6',
                plan.isPopular
                  ? 'border border-primary/60 ring-1 ring-primary/20 shadow-sm'
                  : 'border border-border shadow-xs'
              )}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <p
                    className={cn(
                      'text-xs font-bold uppercase tracking-wider',
                      plan.isPopular ? 'text-primary' : 'text-muted'
                    )}
                  >
                    {plan.name}
                  </p>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {isCurrent && (
                      <span className="px-2 py-0.5 rounded-full bg-success-bg border border-success/30 text-success text-[10px] font-bold">
                        Aktif Saat Ini
                      </span>
                    )}
                    {plan.isPopular && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary-soft border border-primary/25 text-primary-soft-foreground text-[10px] font-bold">
                        <Star size={11} strokeWidth={2} className="fill-current" />
                        <span>Populer</span>
                      </span>
                    )}
                  </div>
                </div>
                <p className="text-xs text-muted leading-snug mt-1.5">{plan.tagline}</p>

                <div className="mt-4 pt-4 border-t border-border/70 space-y-1">
                  <div className="flex items-baseline gap-1 whitespace-nowrap">
                    <span className="text-xs font-semibold text-muted">Rp</span>
                    <span className="text-2xl font-extrabold font-mono tabular-nums tracking-tight text-foreground">
                      {formatIdr(cycleInfo.monthlyEquivalent)}
                    </span>
                    <span className="text-xs font-medium text-muted">/bln</span>
                  </div>
                  <p className="text-[11px] text-muted font-mono tabular-nums whitespace-nowrap">
                    Ditagih Rp {formatIdr(cycleInfo.totalPrice)} / {cycleUnit}
                  </p>
                </div>

                <ul className="mt-4 pt-4 border-t border-border/70 space-y-2 text-xs text-foreground">
                  {plan.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2">
                      <Check size={14} strokeWidth={2} className="text-primary shrink-0 mt-0.5" />
                      <span className="text-left leading-snug">{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-5 pt-4 border-t border-border/70 space-y-2">
                {variant === 'landing' ? (
                  <Link
                    to={
                      isAuthenticated
                        ? `/admin?tab=license&plan=${plan.code}&cycle=${cycle}`
                        : `/login?mode=register&plan=${plan.code}&cycle=${cycle}`
                    }
                    className={cn(
                      buttonVariants({
                        variant: plan.isPopular ? 'primary' : 'outline',
                        size: 'md',
                        shape: 'rounded'
                      }),
                      'w-full h-auto min-h-[42px] py-2.5 whitespace-nowrap text-xs'
                    )}
                  >
                    {ctaLabel}
                  </Link>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(loadingPlanKey)}
                    onClick={() => onSelectPlan?.(plan.code, cycle)}
                    className={cn(
                      buttonVariants({
                        variant: plan.isPopular ? 'primary' : 'outline',
                        size: 'md',
                        shape: 'rounded'
                      }),
                      'w-full h-auto min-h-[42px] py-2.5 whitespace-nowrap text-xs'
                    )}
                  >
                    {isLoading ? 'Menyiapkan Midtrans...' : ctaLabel}
                  </button>
                )}

                <p className="text-[11px] text-muted leading-snug">
                  {isCheckout ? `QRIS / VA / E-Wallet • ${plan.description}` : plan.description}
                </p>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function CompactLicenseCheckout({
  defaultTier = 'pro',
  onStartPayment,
  onCheckStatus
}) {
  const [tierCode, setTierCode] = useState(() => normalizeTierCode(defaultTier))
  const [cycle, setCycle] = useState('ANNUAL')
  const [pendingOrderId, setPendingOrderId] = useState(() =>
    typeof window !== 'undefined' ? parseMidtransReturnOrderId(window.location.search) : ''
  )
  const [isPaying, setIsPaying] = useState(false)
  const [isChecking, setIsChecking] = useState(false)
  const [statusMsg, setStatusMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const autoCheckedRef = useRef('')

  const selected = resolveBillingPlan(tierCode, cycle)

  const verifyOrder = useCallback(async (orderId) => {
    if (!orderId || !onCheckStatus) return
    try {
      setIsChecking(true)
      setErrorMsg('')
      const res = await onCheckStatus(orderId)
      if (res?.status === 'PAID') {
        setStatusMsg('Pembayaran terverifikasi! Lisensi toko sudah aktif.')
        setPendingOrderId('')
        clearMidtransReturnOrderId()
      } else {
        setStatusMsg(`Status order ${orderId}: ${res?.status || 'PENDING'}. Selesaikan pembayaran lalu cek kembali.`)
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Gagal memeriksa status pembayaran.')
    } finally {
      setIsChecking(false)
    }
  }, [onCheckStatus])

  useEffect(() => {
    if (!pendingOrderId || !onCheckStatus || autoCheckedRef.current === pendingOrderId) return undefined
    autoCheckedRef.current = pendingOrderId
    let active = true
    onCheckStatus(pendingOrderId)
      .then((res) => {
        if (!active) return
        if (res?.status === 'PAID') {
          setStatusMsg('Pembayaran terverifikasi! Lisensi toko sudah aktif.')
          setPendingOrderId('')
          clearMidtransReturnOrderId()
        } else {
          setStatusMsg(`Status order ${pendingOrderId}: ${res?.status || 'PENDING'}. Selesaikan pembayaran lalu cek kembali.`)
        }
      })
      .catch((err) => {
        autoCheckedRef.current = ''
        if (active) setErrorMsg(err?.message || 'Gagal memeriksa status pembayaran.')
      })
    return () => { active = false }
  }, [pendingOrderId, onCheckStatus])

  const handlePay = async () => {
    if (!onStartPayment) return
    try {
      setIsPaying(true)
      setErrorMsg('')
      setStatusMsg('')
      const res = await onStartPayment({ tierCode: selected.tierCode, billingCycle: selected.billingCycle })
      if (res?.simulated || res?.status === 'PAID') {
        setStatusMsg('Pembayaran sandbox berhasil & lisensi langsung diperpanjang!')
        return
      }
      if (res?.orderId) setPendingOrderId(res.orderId)
      if (res?.redirectUrl && typeof window !== 'undefined') {
        window.location.assign(res.redirectUrl)
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Gagal memulai pembayaran Midtrans.')
    } finally {
      setIsPaying(false)
    }
  }

  return (
    <div className="p-3.5 rounded-xl bg-subsurface border border-primary/25 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
          <CreditCard size={14} strokeWidth={1.75} className="text-primary" />
          <span>Bayar Instan via Midtrans (QRIS / VA / E-Wallet)</span>
        </span>
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        {SKEMA_B2_PLANS.map((p) => (
          <button
            key={p.code}
            type="button"
            onClick={() => setTierCode(p.code)}
            className={cn(
              'min-h-[38px] px-2 py-1.5 rounded-lg text-[11px] font-bold border transition-all cursor-pointer',
              tierCode === p.code
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-surface text-foreground border-border hover:border-border-hover'
            )}
          >
            {p.name}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        {CYCLES.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setCycle(c.key)}
            className={cn(
              'min-h-[34px] px-2 py-1 rounded-lg text-[11px] font-semibold border transition-all cursor-pointer',
              cycle === c.key
                ? 'bg-primary-soft text-primary-soft-foreground border-primary/40 font-bold'
                : 'bg-surface text-muted border-border hover:text-foreground'
            )}
          >
            {c.label}
          </button>
        ))}
      </div>

      <div className="flex items-center justify-between text-xs px-1">
        <span className="text-muted">Total ({selected.durationMonths} bln · {selected.maxBranches} cab/{selected.maxUsers} user):</span>
        <span className="font-mono tabular-nums font-bold text-foreground">
          Rp {formatIdr(selected.totalPrice)}
        </span>
      </div>

      {errorMsg && <p className="text-[11px] text-destructive font-medium">{errorMsg}</p>}
      {statusMsg && <p className="text-[11px] text-success font-medium">{statusMsg}</p>}

      <button
        type="button"
        disabled={isPaying}
        onClick={handlePay}
        className={cn(buttonVariants({ variant: 'primary', size: 'md', shape: 'pill' }), 'w-full text-xs')}
      >
        <CreditCard size={14} strokeWidth={1.75} />
        <span>{isPaying ? 'Menghubungkan ke Midtrans...' : `Bayar Online Rp ${formatIdr(selected.totalPrice)}`}</span>
      </button>

      {pendingOrderId && (
        <button
          type="button"
          disabled={isChecking}
          onClick={() => verifyOrder(pendingOrderId)}
          className={cn(buttonVariants({ variant: 'outline', size: 'sm', shape: 'pill' }), 'w-full text-[11px]')}
        >
          <RefreshCw size={12} strokeWidth={1.75} className={isChecking ? 'animate-spin' : ''} />
          <span>{isChecking ? 'Memeriksa...' : `Cek Status Pembayaran (${pendingOrderId})`}</span>
        </button>
      )}
    </div>
  )
}
