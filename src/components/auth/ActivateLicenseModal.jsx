import React from 'react'
import { useAuth } from '../../context/AuthContext'
import { DEVELOPER_CONFIG } from '../../constants/erpConfig'
import { buildWhatsAppRenewalLink } from '../../utils/licenseHelpers'
import { CompactLicenseCheckout } from '../billing/PricingSection'
import {
  MessageCircle,
  X,
  ShieldCheck
} from 'lucide-react'

export default function ActivateLicenseModal({ isOpen, onClose }) {
  const { activeTenant, licenseStatus, startLicensePayment, checkLicensePaymentStatus } = useAuth()

  if (!isOpen) return null

  const waLink = buildWhatsAppRenewalLink({
    developerPhone: DEVELOPER_CONFIG.whatsappNumber,
    tenantName: activeTenant?.nama || 'Outlet RelayPOS',
    tenantId: activeTenant?.id || 'tenant_unknown',
    planCode: 'PRO_ANNUAL',
    currentExpiry: licenseStatus?.valid_until || licenseStatus?.expires_at || ''
  })

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-surface border border-border rounded-2xl p-6 shadow-xl relative text-left text-foreground">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-border">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-primary-soft border border-primary/25 flex items-center justify-center text-primary">
              <ShieldCheck size={18} strokeWidth={1.75} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-foreground">Aktivasi Lisensi Resmi</h3>
              <p className="text-[11px] text-muted">RelayPOS Pro Enterprise</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal aktivasi lisensi"
            className="min-w-[40px] min-h-[40px] rounded-xl bg-subsurface border border-border text-muted hover:text-foreground flex items-center justify-center transition-colors cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* Checkout Midtrans */}
        <div className="mt-4 space-y-4">
          <CompactLicenseCheckout
            onStartPayment={startLicensePayment}
            onCheckStatus={checkLicensePaymentStatus}
          />
        </div>

        {/* Link WhatsApp */}
        <div className="mt-4 pt-3 border-t border-border text-center">
          <a
            href={waLink}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full min-h-[44px] px-3 py-2 inline-flex items-center justify-center gap-1.5 rounded-xl bg-success-bg border border-success/30 text-success hover:opacity-90 text-xs font-semibold transition-all"
          >
            <MessageCircle size={14} />
            <span>Butuh bantuan pembayaran? Hubungi Tim RelayPOS di WhatsApp</span>
          </a>
        </div>
      </div>
    </div>
  )
}
