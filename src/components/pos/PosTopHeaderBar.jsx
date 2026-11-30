import React from 'react'
import {
  Coffee,
  Car,
  ShoppingBag,
  ShoppingCart,
  History,
  Boxes,
  TrendingDown,
  ChevronDown,
  RefreshCw,
  AlertCircle,
  Wallet,
  X
} from 'lucide-react'

/**
 * Header workspace POS Kasir: tab stasiun penjualan, operasional kas/shift, dan laci kasir.
 */
export default function PosTopHeaderBar({
  activeTab,
  setActiveTab,
  features,
  pendingBills,
  todayTransactions,
  inventoryList,
  showCashOpsMenu,
  setShowCashOpsMenu,
  handleTutupKasir,
  profile,
  selectedCashier,
  getShiftForCashier,
  showCashDrawerDetail,
  setShowCashDrawerDetail,
  fetchCashierCash,
  todayStartingCapital,
  cashierCash,
  formatRupiah,
  canViewInventoryStock = true
}) {
  const drawerBalance = todayStartingCapital + cashierCash.todayIn - cashierCash.todayOut - (cashierCash.todayExchangeOut || 0)

  return (
    <>
      {/* Kiri: Grup Tab Stasiun Penjualan, Monitoring, & Operasional Kas */}
      <div className="flex items-center gap-2 w-full xl:w-auto min-w-0">
        <div className="flex flex-1 items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 flex-nowrap overscroll-x-contain min-w-0">
          {/* Grup 1: Penjualan / Transaksi Langsung */}
          <div className="flex items-center gap-1 bg-subsurface p-1 rounded-xl border border-border shrink-0">
            {features.hasCafe && (
              <button
                type="button"
                onClick={() => setActiveTab('cafe')}
                className={`min-h-[40px] flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold text-xs transition-all shrink-0 cursor-pointer ${
                  activeTab === 'cafe'
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                <Coffee size={14} />
                <span>Cafe</span>
              </button>
            )}
            {features.hasCarwash && (
              <button
                type="button"
                onClick={() => setActiveTab('carwash')}
                className={`min-h-[40px] flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold text-xs transition-all shrink-0 cursor-pointer ${
                  activeTab === 'carwash'
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                <Car size={14} />
                <span>Carwash</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveTab('merchandise')}
              className={`min-h-[40px] flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold text-xs transition-all shrink-0 cursor-pointer ${
                activeTab === 'merchandise'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted hover:text-foreground'
              }`}
            >
              <ShoppingBag size={14} />
              <span>Merchandise</span>
            </button>
          </div>

          <span className="text-border font-mono px-0.5 shrink-0">|</span>

          {/* Grup 2: Audit & Monitoring Lapangan */}
          <div className="flex items-center gap-1 bg-subsurface p-1 rounded-xl border border-border shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('pending')}
              className={`min-h-[40px] flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-bold text-xs transition-all shrink-0 border cursor-pointer ${
                activeTab === 'pending'
                  ? 'bg-warning-bg text-warning border-warning/40 shadow-sm'
                  : 'border-transparent text-muted hover:text-foreground'
              }`}
            >
              <ShoppingCart size={13} />
              <span className="whitespace-nowrap">Bon Pending</span>
              {pendingBills.length > 0 && (
                <span className={`text-[11px] px-1.5 py-0.5 rounded-full font-black tabular-nums ${
                  activeTab === 'pending' ? 'bg-warning text-ink-foreground' : 'bg-warning-bg text-warning'
                }`}>
                  {pendingBills.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`min-h-[40px] flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-bold text-xs transition-all shrink-0 cursor-pointer ${
                activeTab === 'history'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted hover:text-foreground'
              }`}
            >
              <History size={13} />
              <span className="whitespace-nowrap">Riwayat</span>
              <span className={`text-[11px] px-1.5 py-0.5 rounded-full font-black tabular-nums ${
                activeTab === 'history' ? 'bg-primary-hover text-primary-foreground' : 'bg-surface text-muted border border-border'
              }`}>
                {todayTransactions.length}
              </span>
            </button>

            {canViewInventoryStock && (
              <button
                type="button"
                onClick={() => setActiveTab('inventory')}
                className={`min-h-[40px] flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-bold text-xs transition-all shrink-0 cursor-pointer ${
                  activeTab === 'inventory'
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                <Boxes size={13} />
                <span className="whitespace-nowrap">Stok Gudang</span>
                <span className={`text-[11px] px-1.5 py-0.5 rounded-full font-black tabular-nums ${
                  activeTab === 'inventory' ? 'bg-primary-hover text-primary-foreground' : 'bg-surface text-muted border border-border'
                }`}>
                  {inventoryList.length}
                </span>
              </button>
            )}
          </div>
        </div>

        <span className="text-border font-mono px-0.5 shrink-0 hidden xl:inline">|</span>

        {/* Grup 3: Dropdown Operasional Kas & Shift (DI LUAR overflow-x-auto) */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setShowCashOpsMenu(!showCashOpsMenu)}
            className={`min-h-[44px] flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold text-xs transition-all border shrink-0 cursor-pointer ${
              activeTab === 'expense' || activeTab === 'exchange'
                ? 'bg-destructive-bg text-destructive border-destructive/40'
                : 'bg-surface text-foreground hover:bg-surface-hover border-border hover:border-border-hover'
            }`}
            title="Operasional Laci Kasir & Pergantian Shift"
          >
            <TrendingDown size={13} className="text-destructive" />
            <span className="whitespace-nowrap">
              {activeTab === 'expense' ? 'Pengeluaran' : activeTab === 'exchange' ? 'Tukar Uang' : 'Shift & Kas'}
            </span>
            <ChevronDown size={12} className={`transition-transform ${showCashOpsMenu ? 'rotate-180' : ''}`} />
          </button>

          {showCashOpsMenu && (
            <>
              <div className="fixed inset-0 z-10 bg-transparent" onClick={() => setShowCashOpsMenu(false)} />
              <div className="absolute right-0 xl:left-0 top-full mt-2 w-56 bg-surface border border-border rounded-xl p-1.5 shadow-2xl z-20 space-y-1 animate-slide-up">
                <button
                  type="button"
                  onClick={() => { setActiveTab('expense'); setShowCashOpsMenu(false); }}
                  className={`w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-semibold text-left transition-colors cursor-pointer ${
                    activeTab === 'expense' ? 'bg-destructive-bg text-destructive' : 'text-foreground hover:bg-subsurface'
                  }`}
                >
                  <TrendingDown size={14} className="text-destructive" />
                  <span>Catat Pengeluaran Kas</span>
                </button>

                <button
                  type="button"
                  onClick={() => { setActiveTab('exchange'); setShowCashOpsMenu(false); }}
                  className={`w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-semibold text-left transition-colors cursor-pointer ${
                    activeTab === 'exchange' ? 'bg-primary-soft text-primary-soft-foreground' : 'text-foreground hover:bg-subsurface'
                  }`}
                >
                  <RefreshCw size={14} className="text-primary" />
                  <span>Tukar Uang / Tarik Kas</span>
                </button>

                <div className="border-t border-border my-1" />

                <button
                  type="button"
                  onClick={() => { setShowCashOpsMenu(false); handleTutupKasir(); }}
                  className="w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-semibold text-left text-destructive hover:bg-destructive-bg transition-colors cursor-pointer"
                >
                  <AlertCircle size={14} />
                  <span>Tutup Shift Kasir</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Sisi Kanan: Kasir Aktif & Status Laci Kas Ringkas */}
      <div className="flex items-center gap-2 shrink-0 w-full xl:w-auto justify-between xl:justify-end pt-1.5 xl:pt-0 border-t border-border/50 xl:border-t-0">
        {/* Status Akun Kasir Login & Shift */}
        <div className="min-h-[40px] flex items-center gap-1.5 bg-subsurface border border-border rounded-xl px-2.5 py-1 text-xs min-w-0">
          <span className="w-2 h-2 rounded-full bg-success shrink-0"></span>
          <span className="text-muted-dark text-[11px] font-semibold hidden sm:inline uppercase tracking-wider">Kasir:</span>
          <span className="font-bold text-foreground uppercase text-xs tracking-wide truncate max-w-[130px] sm:max-w-none">
            {profile?.nama || selectedCashier || 'KASIR'}
          </span>
          <span className="text-border font-mono">|</span>
          <span className="text-primary-soft-foreground font-bold font-mono text-[11px] bg-primary-soft px-2 py-0.5 rounded border border-primary/20 whitespace-nowrap shrink-0">
            {getShiftForCashier(profile?.nama || selectedCashier)}
          </span>
        </div>

        {/* Pill Saldo Laci Kasir (Interactive Popover) */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => {
              if (!showCashDrawerDetail) {
                fetchCashierCash()
              }
              setShowCashDrawerDetail(!showCashDrawerDetail)
            }}
            className="min-h-[40px] flex items-center gap-2 bg-subsurface hover:bg-surface-hover border border-border rounded-lg px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Klik untuk melihat rincian modal & arus kas laci"
          >
            <Wallet size={13} className="text-primary shrink-0" />
            <span className="font-bold text-foreground font-mono text-xs tabular-nums whitespace-nowrap">
              {formatRupiah(drawerBalance)}
            </span>
            <ChevronDown size={12} className={`text-muted-dark transition-transform shrink-0 ${showCashDrawerDetail ? 'rotate-180' : ''}`} />
          </button>

          {/* Popover Rincian Arus Kas */}
          {showCashDrawerDetail && (
            <>
              <div
                className="fixed inset-0 z-10 bg-black/40"
                onClick={() => setShowCashDrawerDetail(false)}
              />
              <div className="absolute right-0 top-full mt-2 w-72 max-w-[calc(100vw-2rem)] bg-surface border border-border rounded-xl p-3.5 shadow-2xl z-20 space-y-2.5 animate-slide-up">
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <Wallet size={14} className="text-primary" />
                    Rincian Uang Kasir
                  </span>
                  <button
                    type="button"
                    aria-label="Tutup rincian uang kasir"
                    onClick={() => setShowCashDrawerDetail(false)}
                    className="w-8 h-8 rounded-lg flex items-center justify-center text-muted-dark hover:text-foreground hover:bg-subsurface transition-colors cursor-pointer"
                  >
                    <X size={14} />
                  </button>
                </div>
                <div className="space-y-1.5 text-xs">
                  <div className="flex justify-between items-center text-muted">
                    <span>Modal Awal</span>
                    <span className="font-mono text-foreground font-bold tabular-nums">{formatRupiah(todayStartingCapital)}</span>
                  </div>
                  <div className="flex justify-between items-center text-muted">
                    <span>Uang Masuk (Cash)</span>
                    <span className="font-mono text-success font-bold tabular-nums">+{formatRupiah(cashierCash.todayIn)}</span>
                  </div>
                  <div className="flex justify-between items-center text-muted">
                    <span>Uang Keluar (Cash)</span>
                    <span className="font-mono text-destructive font-bold tabular-nums">-{formatRupiah(cashierCash.todayOut)}</span>
                  </div>
                  {(cashierCash.todayExchangeOut || 0) > 0 && (
                    <div className="flex justify-between items-center text-muted">
                      <span>Tukar Uang (Cash Keluar)</span>
                      <span className="font-mono text-warning font-bold tabular-nums">-{formatRupiah(cashierCash.todayExchangeOut)}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-center text-muted">
                    <span>Total QRIS Masuk</span>
                    <span className="font-mono text-primary font-bold tabular-nums">{formatRupiah(cashierCash.todayQRIS)}</span>
                  </div>
                  <div className="border-t border-border pt-1.5 flex justify-between items-center font-bold text-foreground">
                    <span>Sisa Fisik di Laci</span>
                    <span className="font-mono text-primary font-black tabular-nums">
                      {formatRupiah(drawerBalance)}
                    </span>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  )
}
