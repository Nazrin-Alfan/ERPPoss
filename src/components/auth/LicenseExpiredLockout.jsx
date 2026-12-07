import React from 'react'
import { useAuth } from '../../context/AuthContext'
import { ROLES } from '../../constants/roles'
import { DEVELOPER_CONFIG } from '../../constants/erpConfig'
import { buildWhatsAppRenewalLink } from '../../utils/licenseHelpers'
import { CompactLicenseCheckout } from '../billing/PricingSection'
import {
  ShieldAlert,
  MessageCircle,
  LogOut,
  Clock
} from 'lucide-react'

export default function LicenseExpiredLockout() {
  const { user, profile, activeTenant, licenseStatus, startLicensePayment, checkLicensePaymentStatus, logout } = useAuth()

  const currentRole = profile?.role || user?.role || ROLES.KASIR
  const isOwner = currentRole === ROLES.OWNER || currentRole === ROLES.SUPER_ADMIN

  const waLink = buildWhatsAppRenewalLink({
    developerPhone: DEVELOPER_CONFIG.whatsappNumber,
    tenantName: activeTenant?.nama || 'Outlet RelayPOS',
    tenantId: activeTenant?.id || 'tenant_unknown',
    planCode: 'PRO_ANNUAL',
    currentExpiry: licenseStatus?.valid_until || licenseStatus?.expires_at || ''
  })

  return (
    <div className="fixed inset-0 z-50 bg-canvas flex items-center justify-center p-4 sm:p-6 overflow-y-auto text-foreground">
      <div className="w-full max-w-lg bg-surface border border-border rounded-2xl p-6 sm:p-8 shadow-lg relative text-left">
        {/* Header Icon & Status Badge */}
        <div className="flex items-center justify-between pb-5 border-b border-border">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-destructive-bg border border-destructive/25 flex items-center justify-center text-destructive shrink-0">
              <ShieldAlert size={22} strokeWidth={1.75} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold tracking-wider text-foreground uppercase">RELAYPOS</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full font-mono font-bold bg-destructive-bg text-destructive border border-destructive/30">
                  TRIAL EXPIRED
                </span>
              </div>
              <p className="text-xs text-muted font-medium mt-0.5">Gerbang Keamanan &amp; Lisensi ERP</p>
            </div>
          </div>
        </div>

        {/* Headline & Informasi Toko */}
        <div className="mt-5 space-y-2">
          <h2 className="text-lg font-bold text-foreground tracking-tight">
            Masa Uji Coba 30 Hari Telah Berakhir
          </h2>
          <p className="text-xs text-muted leading-relaxed">
            Akses operasional untuk <strong className="text-foreground font-semibold">{activeTenant?.nama || 'Toko Anda'}</strong> saat ini dikunci. Seluruh data transaksi, keuangan, dan inventori Anda tersimpan aman di cloud.
          </p>
        </div>

        {/* Ringkasan Akun */}
        <div className="mt-4 p-3.5 bg-subsurface border border-border rounded-xl space-y-2 text-xs">
          <div className="flex justify-between items-center text-muted">
            <span>Nama Outlet:</span>
            <span className="text-foreground font-semibold">{activeTenant?.nama || '-'}</span>
          </div>
          <div className="flex justify-between items-center text-muted">
            <span>ID Tenant:</span>
            <span className="text-foreground font-mono text-[11px] select-all">{activeTenant?.id || '-'}</span>
          </div>
          <div className="flex justify-between items-center text-muted">
            <span>Status Sistem:</span>
            <span className="text-destructive font-semibold flex items-center gap-1">
              <Clock size={12} /> Terkunci (Perlu Aktivasi)
            </span>
          </div>
        </div>

        {/* Konten untuk Owner vs Kasir/Staf */}
        {isOwner ? (
          <div className="mt-5 space-y-4">
            <CompactLicenseCheckout
              onStartPayment={startLicensePayment}
              onCheckStatus={checkLicensePaymentStatus}
            />

            <a
              href={waLink}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full min-h-[44px] flex items-center justify-center gap-2 py-2.5 px-4 rounded-full bg-success-bg hover:opacity-90 border border-success/30 text-success font-semibold text-xs transition-all active:scale-[0.98] cursor-pointer"
            >
              <MessageCircle size={15} className="shrink-0" />
              <span>Hubungi Tim RelayPOS via WhatsApp</span>
            </a>
          </div>
        ) : (
          <div className="mt-5 p-4 rounded-xl bg-subsurface border border-border text-xs text-muted space-y-2">
            <p className="font-semibold text-foreground">Perhatian untuk Staf / Kasir:</p>
            <p className="leading-relaxed">
              Masa uji coba toko ini telah selesai. Harap hubungi <strong className="text-foreground">Pemilik Toko (Owner)</strong> untuk mengaktifkan lisensi RelayPOS agar Anda dapat melanjutkan transaksi kasir.
            </p>
          </div>
        )}

        {/* Tombol Keluar Sesi */}
        <div className="mt-6 pt-4 border-t border-border flex justify-end">
          <button
            type="button"
            onClick={logout}
            className="min-h-[40px] px-3 inline-flex items-center gap-2 text-xs font-semibold text-muted hover:text-destructive transition-colors cursor-pointer"
          >
            <LogOut size={14} />
            <span>Keluar Sesi</span>
          </button>
        </div>
      </div>
    </div>
  )
}
