import React, { useEffect, useRef, useState } from 'react'
import {
  ShieldCheck,
  AlertTriangle,
  Key,
  CheckCircle,
  Calendar,
  RefreshCw
} from 'lucide-react'
import {
  evaluateLicenseStatus,
  LICENSE_TIERS,
  clearMidtransReturnOrderId,
  parseMidtransReturnOrderId,
  resolveBillingPlan
} from '../../utils/licenseHelpers'
import PricingSection from '../billing/PricingSection'

const LicenseManager = ({
  licenseData,
  onStartMidtransPayment,
  onCheckPaymentStatus
}) => {
  const [activationError, setActivationError] = useState('')
  const [activationSuccess, setActivationSuccess] = useState('')
  const [loadingPlanKey, setLoadingPlanKey] = useState('')
  const [pendingOrderId, setPendingOrderId] = useState(() =>
    typeof window !== 'undefined' ? parseMidtransReturnOrderId(window.location.search) : ''
  )
  const [isCheckingOrder, setIsCheckingOrder] = useState(false)
  const initialCycle = typeof window !== 'undefined'
    ? (new URLSearchParams(window.location.search).get('cycle') || 'ANNUAL').toUpperCase()
    : 'ANNUAL'
  const autoCheckedRef = useRef('')

  const licenseStatus = evaluateLicenseStatus(licenseData)
  const resolvedCurrent = resolveBillingPlan(licenseData?.tier || 'pro', 'ANNUAL')
  const currentPlan = LICENSE_TIERS[licenseData?.tier] || LICENSE_TIERS[resolvedCurrent.tierCode] || LICENSE_TIERS.PRO_ANNUAL

  const handleCheckPaymentOrder = async (orderId) => {
    if (!orderId || !onCheckPaymentStatus) return
    try {
      setIsCheckingOrder(true)
      setActivationError('')
      const res = await onCheckPaymentStatus(orderId)
      if (res?.status === 'PAID') {
        setActivationSuccess(`Pembayaran order ${orderId} terverifikasi! Masa aktif lisensi telah diperpanjang.`)
        setPendingOrderId('')
        clearMidtransReturnOrderId()
      } else {
        setActivationSuccess(`Status pembayaran order ${orderId}: ${res?.status || 'PENDING'}.`)
      }
    } catch (err) {
      setActivationError(err?.message || 'Gagal memeriksa status pembayaran Midtrans.')
    } finally {
      setIsCheckingOrder(false)
    }
  }

  useEffect(() => {
    if (!pendingOrderId || !onCheckPaymentStatus || autoCheckedRef.current === pendingOrderId) return undefined
    autoCheckedRef.current = pendingOrderId
    let active = true
    onCheckPaymentStatus(pendingOrderId)
      .then((res) => {
        if (!active) return
        if (res?.status === 'PAID') {
          setActivationSuccess(`Pembayaran order ${pendingOrderId} terverifikasi! Masa aktif lisensi telah diperpanjang.`)
          setPendingOrderId('')
          clearMidtransReturnOrderId()
        } else {
          setActivationSuccess(`Status pembayaran order ${pendingOrderId}: ${res?.status || 'PENDING'}.`)
        }
      })
      .catch((err) => {
        autoCheckedRef.current = ''
        if (active) setActivationError(err?.message || 'Gagal memeriksa status pembayaran Midtrans.')
      })
    return () => { active = false }
  }, [pendingOrderId, onCheckPaymentStatus])

  const handleSelectMidtransPlan = async (tierCode, billingCycle) => {
    if (!onStartMidtransPayment) {
      setActivationError('Layanan pembayaran Midtrans belum tersambung di sesi ini.')
      return
    }
    const key = `${tierCode}_${billingCycle}`
    try {
      setLoadingPlanKey(key)
      setActivationError('')
      setActivationSuccess('')
      const returnUrl = typeof window !== 'undefined' ? `${window.location.origin}/admin?tab=license` : undefined
      const res = await onStartMidtransPayment({ tierCode, billingCycle, returnUrl })
      if (res?.simulated || res?.status === 'PAID') {
        setActivationSuccess(`Pembayaran sandbox (${res?.orderId || 'LOCAL'}) berhasil! Lisensi diperpanjang otomatis.`)
        return
      }
      if (res?.orderId) setPendingOrderId(res.orderId)
      if (res?.redirectUrl && typeof window !== 'undefined') {
        window.location.assign(res.redirectUrl)
      }
    } catch (err) {
      setActivationError(err?.message || 'Gagal membuat transaksi Midtrans Snap.')
    } finally {
      setLoadingPlanKey('')
    }
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header Info */}
      <div className="bg-surface border border-border shadow-sm p-5 rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck size={22} className="text-primary" />
            <h3 className="text-lg font-black text-foreground uppercase tracking-wide">
              Status Lisensi & Hak Penggunaan Software
            </h3>
          </div>
          <p className="text-xs text-muted mt-1">
            Informasi masa aktif lisensi, pembayaran otomatis Midtrans Snap, dan bantuan perpanjangan.
          </p>
        </div>

        {/* Badge Status */}
        <div className="flex items-center gap-3">
          <div className={`px-4 py-2 rounded-xl border flex items-center gap-2 font-bold text-xs ${
            licenseStatus.status === 'ACTIVE'
              ? 'bg-success-bg border-success/30 text-success'
              : licenseStatus.status === 'GRACE_PERIOD'
              ? 'bg-destructive-bg border-destructive/30 text-destructive animate-pulse'
              : 'bg-destructive-bg border-destructive/30 text-destructive'
          }`}>
            {licenseStatus.status === 'ACTIVE' ? (
              <CheckCircle size={16} />
            ) : (
              <AlertTriangle size={16} />
            )}
            <span>{licenseStatus.message}</span>
          </div>
        </div>
      </div>

      {/* Pilihan Paket & Checkout Otomatis Midtrans Snap (Skema B2) */}
      <div className="bg-surface border border-border shadow-sm p-4 sm:p-5 rounded-2xl space-y-4">
        <PricingSection
          variant="checkout"
          initialCycle={initialCycle}
          activeTier={licenseData?.tier}
          loadingPlanKey={loadingPlanKey}
          onSelectPlan={handleSelectMidtransPlan}
          title="Perpanjang atau Upgrade Paket (Midtrans Snap)"
          description="Bayar via QRIS, Virtual Account, atau E-Wallet. Lisensi aktif otomatis setelah lunas."
        />

        {pendingOrderId && (
          <div className="p-3.5 rounded-xl bg-primary-soft border border-primary/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <span className="text-primary-soft-foreground font-semibold">
              Menunggu konfirmasi order Midtrans <span className="font-mono font-bold">{pendingOrderId}</span>
            </span>
            <button
              type="button"
              disabled={isCheckingOrder}
              onClick={() => handleCheckPaymentOrder(pendingOrderId)}
              className="min-h-[38px] px-4 rounded-full bg-primary text-primary-foreground font-bold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={13} className={isCheckingOrder ? 'animate-spin' : ''} />
              <span>{isCheckingOrder ? 'Memeriksa...' : 'Cek Status Pembayaran'}</span>
            </button>
          </div>
        )}

        {activationError && (
          <div className="p-3 rounded-xl bg-destructive-bg border border-destructive/30 text-destructive text-xs flex items-center gap-2">
            <AlertTriangle size={14} className="shrink-0" />
            <span>{activationError}</span>
          </div>
        )}

        {activationSuccess && (
          <div className="p-3 rounded-xl bg-success-bg border border-success/30 text-success text-xs flex items-center gap-2">
            <CheckCircle size={14} className="shrink-0" />
            <span>{activationSuccess}</span>
          </div>
        )}
      </div>

      {/* Card Rincian Lisensi */}
      <div className="bg-surface border border-border shadow-sm p-5 rounded-2xl space-y-4">
        <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
          <Key size={16} className="text-warning" />
          Paket Lisensi Berjalan
        </h4>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="p-3.5 rounded-xl bg-subsurface border border-border">
            <span className="text-muted block text-[10px] uppercase font-bold tracking-wider">Tipe Lisensi</span>
            <span className="text-foreground font-extrabold text-sm mt-0.5 block">{currentPlan.name}</span>
          </div>
          <div className="p-3.5 rounded-xl bg-subsurface border border-border">
            <span className="text-muted block text-[10px] uppercase font-bold tracking-wider">ID Tenant Terdaftar</span>
            <span className="text-primary font-mono font-bold text-xs mt-0.5 block">{licenseData?.tenant_id || 'tenant_jb_enterprise'}</span>
          </div>
          <div className="p-3.5 rounded-xl bg-subsurface border border-border">
            <span className="text-muted block text-[10px] uppercase font-bold tracking-wider">Referensi Order / Lisensi</span>
            <span className="text-muted font-mono text-xs mt-0.5 block">{licenseData?.license_key || 'RLPOS-DEMO-XXXX-YYYY'}</span>
          </div>
          <div className="p-3.5 rounded-xl bg-subsurface border border-border">
            <span className="text-muted block text-[10px] uppercase font-bold tracking-wider">Masa Berlaku Sampai</span>
            <span className="text-warning font-bold text-xs mt-0.5 block flex items-center gap-1.5">
              <Calendar size={13} />
              {licenseData?.expires_at ? new Date(licenseData.expires_at).toLocaleDateString('id-ID', {
                day: 'numeric',
                month: 'long',
                year: 'numeric'
              }) : '14 Hari Uji Coba'}
            </span>
          </div>
        </div>

        {/* Checklist Fitur */}
        <div className="pt-2 border-t border-border">
          <span className="text-muted text-xs font-bold block mb-2">Fitur Enterprise Termasuk:</span>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
            {currentPlan.features.map((feat, idx) => (
              <div key={idx} className="flex items-start gap-2 text-muted">
                <CheckCircle size={14} className="text-success mt-0.5 shrink-0" />
                <span>{feat}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

export default LicenseManager
