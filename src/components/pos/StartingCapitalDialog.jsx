import React from 'react'
import RelayLogo from '../brand/RelayLogo'

/**
 * Modal input saldo kas awal laci kasir saat memulai shift POS.
 */
export default function StartingCapitalModal({
  open,
  onClose,
  isDark,
  startingCapitalInput,
  setStartingCapitalInput,
  error,
  setError,
  loading,
  onSubmit
}) {
  if (!open) return null

  return (
    <div className="fixed inset-0 bg-[var(--overlay-backdrop)] flex items-center justify-center p-4 z-[60] animate-fade-in">
      <div className="bg-surface w-full max-w-md p-6 rounded-2xl shadow-2xl border border-border animate-pop-in">
        <div className="text-center mb-5">
          <RelayLogo size="md" variant={isDark ? 'dark' : 'light'} className="mx-auto mb-3 justify-center" />
          <h3 className="text-lg font-bold text-foreground">Masukkan Modal Kasir Hari Ini</h3>
          <p className="text-muted text-xs mt-1">Isi saldo kas awal laci kasir atau lewati untuk langsung melihat menu.</p>
        </div>

        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor="pos-starting-capital-input" className="block text-xs font-semibold text-muted uppercase tracking-wider mb-2">
              Nominal Modal Awal (Rp)
            </label>
            <input
              id="pos-starting-capital-input"
              type="number"
              placeholder="0 jika tanpa kas awal"
              value={startingCapitalInput}
              onChange={(e) => {
                setStartingCapitalInput(e.target.value)
                if (error) setError('')
              }}
              className="w-full min-h-[48px] bg-subsurface border border-border-hover rounded-xl py-3 px-4 text-foreground text-base text-center font-mono font-black tabular-nums focus:outline-none focus:border-ring placeholder:text-muted-dark"
              min="0"
            />

            {/* Quick Presets */}
            <div className="grid grid-cols-4 gap-1.5 mt-2.5">
              {[0, 50000, 100000, 200000].map((amt) => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => {
                    setStartingCapitalInput(String(amt))
                    if (error) setError('')
                  }}
                  className="min-h-[44px] py-1 px-1.5 text-xs font-bold bg-subsurface hover:bg-surface-hover text-foreground rounded-lg border border-border transition-all active:scale-95 font-mono tabular-nums cursor-pointer"
                >
                  {amt === 0 ? 'Rp 0' : `${amt / 1000}rb`}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div role="alert" className="p-3 rounded-xl bg-destructive-bg border border-destructive/30 text-destructive text-xs text-center font-semibold">
              {error}
            </div>
          )}

          <div className="flex gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 min-h-[44px] py-3 bg-subsurface hover:bg-surface-hover text-foreground font-bold rounded-xl border border-border transition-all text-xs tap-tactile cursor-pointer"
            >
              Lewati (Lihat Menu Saja)
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 min-h-[44px] py-3 bg-primary hover:bg-primary-hover text-primary-foreground font-bold rounded-full shadow-sm transition-all text-xs disabled:opacity-50 tap-tactile cursor-pointer"
            >
              {loading ? 'Menyimpan...' : 'Mulai Shift'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
