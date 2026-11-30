import React, { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  CheckCircle,
  KeyRound,
  Lock,
  RotateCcw,
  Save,
  ShieldCheck,
  Users
} from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import {
  CONFIGURABLE_ROLE_SWITCHES,
  hasPermission,
  sanitizeRoleOverrides
} from '../../constants/roles'
import { ConfirmDialog } from '../ui/ConfirmDialog'

export default function RoleAccessManager() {
  const { activeTenant, roleOverrides: ctxRoleOverrides, updateTenantRoleOverrides } = useAuth()
  const savedOverrides = useMemo(
    () => sanitizeRoleOverrides(activeTenant?.role_overrides ?? ctxRoleOverrides ?? {}),
    [activeTenant?.role_overrides, ctxRoleOverrides]
  )

  const [selectedRole, setSelectedRole] = useState(CONFIGURABLE_ROLE_SWITCHES[0]?.role || 'Admin Pusat')
  const [draftOverrides, setDraftOverrides] = useState(savedOverrides)
  const [saving, setSaving] = useState(false)
  const [confirmResetOpen, setConfirmResetOpen] = useState(false)
  const [feedback, setFeedback] = useState({ type: '', message: '' })

  useEffect(() => {
    setDraftOverrides(savedOverrides)
  }, [savedOverrides])

  const hasUnsavedChanges = useMemo(
    () => JSON.stringify(sanitizeRoleOverrides(draftOverrides)) !== JSON.stringify(savedOverrides),
    [draftOverrides, savedOverrides]
  )

  const totalCustomSwitches = useMemo(
    () => Object.values(draftOverrides).reduce((sum, roleObj) => sum + Object.keys(roleObj || {}).length, 0),
    [draftOverrides]
  )

  const activeGroup = useMemo(
    () => CONFIGURABLE_ROLE_SWITCHES.find((g) => g.role === selectedRole) || CONFIGURABLE_ROLE_SWITCHES[0],
    [selectedRole]
  )

  const handleToggleSwitch = (role, switchMeta) => {
    setFeedback({ type: '', message: '' })
    const currentEffective = hasPermission(role, switchMeta.key, draftOverrides)
    const nextValue = !currentEffective

    setDraftOverrides((prev) => {
      const next = { ...prev }
      const nextRoleMap = { ...(next[role] || {}) }
      if (nextValue === switchMeta.defaultValue) {
        delete nextRoleMap[switchMeta.key]
      } else {
        nextRoleMap[switchMeta.key] = nextValue
      }

      if (Object.keys(nextRoleMap).length === 0) {
        delete next[role]
      } else {
        next[role] = nextRoleMap
      }
      return sanitizeRoleOverrides(next)
    })
  }

  const handleSave = async () => {
    if (typeof updateTenantRoleOverrides !== 'function') return
    setSaving(true)
    setFeedback({ type: '', message: '' })
    try {
      const clean = sanitizeRoleOverrides(draftOverrides)
      const res = await updateTenantRoleOverrides(clean)
      if (!res?.success) {
        throw new Error(res?.error || 'Gagal menyimpan pengaturan hak akses role.')
      }
      setFeedback({
        type: 'success',
        message: 'Pengaturan hak akses role outlet berhasil disimpan dan langsung berlaku.'
      })
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Gagal menyimpan pengaturan hak akses role.'
      })
    } finally {
      setSaving(false)
    }
  }

  const handleConfirmReset = async () => {
    setConfirmResetOpen(false)
    setDraftOverrides({})
    if (typeof updateTenantRoleOverrides !== 'function') return
    setSaving(true)
    setFeedback({ type: '', message: '' })
    try {
      const res = await updateTenantRoleOverrides({})
      if (!res?.success) {
        throw new Error(res?.error || 'Gagal mereset pengaturan hak akses role.')
      }
      setFeedback({
        type: 'success',
        message: 'Seluruh hak akses role dikembalikan ke pengaturan bawaan yang aman.'
      })
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Gagal mereset pengaturan hak akses role.'
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-5">
      {/* Header & Top Actions */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-surface border border-border rounded-2xl p-4 sm:p-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <KeyRound size={18} className="text-primary shrink-0" />
            <h2 className="text-lg font-bold text-foreground">Hak Akses Role</h2>
            <span className="text-[11px] font-mono font-bold px-2.5 py-0.5 rounded-full bg-subsurface border border-border text-muted">
              {totalCustomSwitches > 0 ? `${totalCustomSwitches} Kustom` : 'Semua Bawaan'}
            </span>
          </div>
          <p className="text-xs text-muted max-w-2xl">
            Atur kelonggaran operasional per role untuk outlet{' '}
            <strong className="text-foreground">{activeTenant?.nama || 'aktif'}</strong> tanpa mengorbankan
            isolasi cabang dan keamanan akun Owner.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setConfirmResetOpen(true)}
            disabled={saving || (totalCustomSwitches === 0 && Object.keys(savedOverrides).length === 0)}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-border bg-subsurface hover:bg-surface-hover text-foreground font-semibold text-xs inline-flex items-center gap-2 transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <RotateCcw size={14} />
            <span>Reset ke Bawaan</span>
          </button>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving || !hasUnsavedChanges}
            className="min-h-[44px] px-5 py-2 rounded-xl bg-primary hover:bg-primary-hover text-primary-foreground font-bold text-xs inline-flex items-center gap-2 shadow-sm transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <Save size={14} />
            <span>{saving ? 'Menyimpan...' : 'Simpan Perubahan'}</span>
          </button>
        </div>
      </div>

      {/* Inline Feedback Banner */}
      {feedback.message && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-2.5 p-3.5 rounded-xl border text-xs font-medium ${
            feedback.type === 'error'
              ? 'bg-destructive-bg border-destructive/30 text-destructive'
              : 'bg-success-bg border-success/30 text-success'
          }`}
        >
          {feedback.type === 'error' ? (
            <AlertCircle size={16} className="shrink-0 mt-0.5" />
          ) : (
            <CheckCircle size={16} className="shrink-0 mt-0.5" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {/* Two-Column Selector + Switches */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: 4 Active Login Role Cards */}
        <div className="lg:col-span-4 space-y-2.5" role="tablist" aria-label="Pilih Role Operasional">
          {CONFIGURABLE_ROLE_SWITCHES.map((group) => {
            const customCount = Object.keys(draftOverrides[group.role] || {}).length
            const isSelected = activeGroup?.role === group.role
            return (
              <button
                key={group.role}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => setSelectedRole(group.role)}
                className={`w-full text-left p-4 rounded-2xl border transition-all active:scale-[0.99] cursor-pointer min-h-[72px] ${
                  isSelected
                    ? 'bg-surface border-primary ring-2 ring-primary/20 shadow-sm'
                    : 'bg-surface border-border hover:border-border-hover hover:bg-surface-hover'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-bold text-sm text-foreground flex items-center gap-2">
                    <Users size={15} className={isSelected ? 'text-primary' : 'text-muted'} />
                    {group.displayLabel}
                  </span>
                  <span
                    className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded-full border shrink-0 ${
                      customCount > 0
                        ? 'bg-primary-soft text-primary-soft-foreground border-primary/30'
                        : 'bg-subsurface text-muted border-border'
                    }`}
                  >
                    {customCount > 0 ? `${customCount} Kustom` : 'Bawaan'}
                  </span>
                </div>
                <p className="text-xs text-muted leading-relaxed">{group.roleDescription}</p>
              </button>
            )
          })}
        </div>

        {/* Right: Active Role Policy Switches */}
        {activeGroup && (
          <div className="lg:col-span-8 bg-surface border border-border rounded-2xl p-4 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-border">
              <div>
                <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                  <ShieldCheck size={18} className="text-primary shrink-0" />
                  Kebijakan Akses: {activeGroup.displayLabel}
                </h3>
                <p className="text-xs text-muted mt-0.5">{activeGroup.roleDescription}</p>
              </div>
              <span className="text-[11px] font-mono text-muted bg-subsurface border border-border px-2.5 py-1 rounded-full self-start sm:self-center">
                {activeGroup.switches.length} Sakelar Kebijakan
              </span>
            </div>

            <div className="space-y-3">
              {activeGroup.switches.map((sw) => {
                const isEnabled = hasPermission(activeGroup.role, sw.key, draftOverrides)
                const isCustomized = isEnabled !== sw.defaultValue

                return (
                  <div
                    key={`${activeGroup.role}-${sw.key}`}
                    className="p-4 rounded-xl bg-subsurface border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-foreground">{sw.label}</span>
                        <span
                          className={`text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full border ${
                            isCustomized
                              ? 'bg-warning-bg text-warning border-warning/30'
                              : 'bg-surface text-muted border-border'
                          }`}
                        >
                          {isCustomized
                            ? `Kustom (Bawaan: ${sw.defaultValue ? 'Aktif' : 'Nonaktif'})`
                            : `Bawaan: ${sw.defaultValue ? 'Aktif' : 'Nonaktif'}`}
                        </span>
                      </div>
                      <p className="text-xs text-muted leading-relaxed">{sw.description}</p>
                      {sw.impactNote && (
                        <p className="text-[11px] text-subtle-foreground leading-relaxed">{sw.impactNote}</p>
                      )}
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={isEnabled}
                      aria-label={sw.label}
                      onClick={() => handleToggleSwitch(activeGroup.role, sw)}
                      className="min-h-[44px] px-3 py-2 rounded-xl bg-surface border border-border hover:border-border-hover inline-flex items-center justify-between gap-3 transition-all active:scale-[0.98] shrink-0 cursor-pointer"
                    >
                      <span
                        className={`text-xs ${
                          isEnabled ? 'text-primary font-bold' : 'text-muted font-semibold'
                        }`}
                      >
                        {isEnabled ? 'Diizinkan' : 'Diblokir'}
                      </span>
                      <span
                        aria-hidden="true"
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                          isEnabled ? 'bg-primary' : 'bg-border'
                        }`}
                      >
                        <span
                          className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                            isEnabled ? 'translate-x-5' : 'translate-x-0.5'
                          }`}
                        />
                      </span>
                    </button>
                  </div>
                )
              })}
            </div>

            {/* Hard Ceiling Security Notice */}
            <div className="p-3.5 rounded-xl bg-canvas border border-border flex items-start gap-2.5">
              <Lock size={15} className="text-muted shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="text-xs font-bold text-foreground">Batas Keamanan Tetap (Terkunci Sistem)</p>
                <p className="text-xs text-muted leading-relaxed">{activeGroup.hardCeilingNote}</p>
              </div>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmResetOpen}
        onOpenChange={setConfirmResetOpen}
        title="Reset Hak Akses Role ke Bawaan?"
        description="Seluruh penyesuaian kustom untuk Admin Pusat, Admin Cabang, Kasir, dan Staff Kantor di outlet ini akan dikembalikan ke standar keamanan awal."
        confirmLabel="Ya, Reset ke Bawaan"
        cancelLabel="Batal"
        variant="destructive"
        onConfirm={handleConfirmReset}
      />
    </div>
  )
}
