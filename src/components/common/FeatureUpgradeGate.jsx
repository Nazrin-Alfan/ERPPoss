import React from 'react'
import { useNavigate } from 'react-router-dom'
import { Lock, ArrowUpRight } from 'lucide-react'
import { FEATURE_REQUIRED_TIER } from '../../utils/licenseHelpers'

export default function FeatureUpgradeGate({ featureKey, onOpenActivate = null, compact = false }) {
  const navigate = useNavigate()
  const meta = FEATURE_REQUIRED_TIER[featureKey] || { tier: 'pro', label: 'Fitur Paket Berbayar' }
  const tierBadge = meta.tier === 'enterprise' ? 'ENTERPRISE' : 'PRO'

  const handleAction = () => {
    if (typeof onOpenActivate === 'function') {
      onOpenActivate()
      return
    }
    navigate('/admin?tab=license')
  }

  return (
    <div
      data-testid={`feature-upgrade-gate-${featureKey || 'default'}`}
      className={`card-surface border border-border rounded-2xl text-center flex flex-col items-center justify-center ${
        compact ? 'p-5 my-2' : 'p-8 max-w-lg mx-auto my-10'
      }`}
    >
      <div className="w-11 h-11 rounded-full bg-primary-soft text-primary-soft-foreground border border-primary/25 flex items-center justify-center mb-3">
        <Lock size={20} strokeWidth={1.75} />
      </div>
      <span className="text-[10px] font-bold tracking-wider uppercase px-2.5 py-0.5 rounded-full bg-primary-soft text-primary-soft-foreground border border-primary/25 mb-2">
        Paket {tierBadge}
      </span>
      <h3 className="text-base font-bold text-foreground mb-1">{meta.label}</h3>
      <p className="text-xs text-muted max-w-sm mb-4">
        Fitur ini tersedia mulai paket <strong>{tierBadge}</strong>. Upgrade paket atau aktivasi serial key untuk membukanya.
      </p>
      <button
        type="button"
        onClick={handleAction}
        className="btn-tactile-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer"
      >
        <span>Upgrade ke {tierBadge}</span>
        <ArrowUpRight size={14} strokeWidth={2} />
      </button>
    </div>
  )
}
