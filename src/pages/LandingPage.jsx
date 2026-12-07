import React, { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useAppTheme } from '../context/ThemeContext'
import RelayLogo from '../components/brand/RelayLogo'
import PricingSection from '../components/billing/PricingSection'
import {
  ArrowRight,
  BookOpen,
  Building2,
  Car,
  CheckCircle2,
  Coffee,
  CreditCard,
  FileSpreadsheet,
  Layers,
  LogIn,
  Maximize2,
  Monitor,
  Moon,
  Package,
  Printer,
  ShieldCheck,
  Sun,
  Users,
  X
} from 'lucide-react'

const SCREENSHOT_SHOWCASE = [
  {
    id: 'pos-hybrid',
    tabLabel: 'POS Kasir Estafet',
    title: 'Split-Station POS (64:36) untuk Cafe, Carwash & Hybrid',
    description:
      'Satu layar kasir cepat untuk mencatat menu F&B sekaligus pendaftaran plat nomor cuci kendaraan, diskon, Split Payment, dan cetak struk Bluetooth.',
    image: '/screenshots/pos-hybrid.png',
    highlights: [
      'Smart Auto-Fill plat nomor & WhatsApp pelanggan lama otomatis',
      'Pembayaran Tunai, QRIS, Transfer, Split Payment, serta Open Bill',
      'Klaim reward loyalty cuci gratis & validasi tutup shift anti double-counting'
    ]
  },
  {
    id: 'carwash-queue',
    tabLabel: 'Antrean Carwash',
    title: 'Papan Kanban Antrean Kendaraan (Tunggu vs Tinggal)',
    description:
      'Pantau status pengerjaan cuci mobil secara real-time bersama alokasi Pencuci 1 & Pencuci 2 agar pelayanan pelanggan tetap rapi dan cepat.',
    image: '/screenshots/carwash-queue.png',
    highlights: [
      'Prioritas jelas antara pelanggan Tunggu dan Tinggal',
      'Status langsung tersinkron antara kasir dan pengawas area cuci',
      'Terhubung otomatis ke perhitungan komisi harian pencuci'
    ]
  },
  {
    id: 'executive-dashboard',
    tabLabel: 'Dashboard Eksekutif',
    title: 'Pusat Kendali Omzet, Laba Bersih & Kesehatan Stok',
    description:
      'Owner langsung melihat omzet harian/bulanan, estimasi margin bersih, saldo kas & rekening bank, serta peringatan stok kritis dalam satu layar.',
    image: '/screenshots/executive-dashboard.png',
    highlights: [
      'Pemisahan kinerja pendapatan divisi Cafe dan Carwash secara instan',
      'Operational Pulse: daftar bahan baku mendekati batas minimum stok',
      'Pintasan langsung ke laporan akuntansi resmi dan konsolidasi cabang'
    ]
  },
  {
    id: 'finance-reports',
    tabLabel: 'Laporan SAK EMKM',
    title: 'Buku Besar Double-Entry & Laporan Keuangan Siap Cetak',
    description:
      'Setiap checkout POS, potongan HPP resep, dan pengeluaran kasir otomatis mem-posting jurnal seimbang (Total Debit = Total Kredit).',
    image: '/screenshots/finance-reports.png',
    highlights: [
      'Laporan Laba Rugi, Neraca, dan Buku Besar standar SAK EMKM',
      'Rekonsiliasi real-time Laci Kasir Tunai dan Rekening Bank usaha',
      'Ekspor CSV aman dan mode cetak PDF bersih siap audit'
    ]
  },
  {
    id: 'crm-payroll',
    tabLabel: 'CRM & Payroll Kru',
    title: 'Loyalitas Pelanggan Plat Nomor & Rekap Komisi Cut-Off',
    description:
      'Bangun retensi pelanggan lewat stamp cuci gratis otomatis dan kelola gaji serta komisi pencuci periode cut-off tanggal 16-15 tanpa hitung manual.',
    image: '/screenshots/crm-payroll.png',
    highlights: [
      'Segmentasi VIP, Loyal, Baru, & At-Risk dengan tombol sapa WhatsApp',
      'Klaim reward cuci gratis terkunci atomik di database anti dobel-klaim',
      'Audit komisi harian kru cuci terhubung langsung ke kas keluar payroll'
    ]
  }
]

const BUSINESS_MODES = [
  {
    code: 'CAFE',
    name: 'Mode Cafe & Resto',
    icon: Coffee,
    accent: 'text-warning border-warning/30 bg-warning-bg',
    description: 'Fokus operasional F&B, meja open bill, resep HPP (BOM), dan stok dapur.',
    items: ['POS Katalog Menu & Modifier', 'Open Bill Meja Bayar Nanti', 'Pemotongan Stok Bahan Resep Otomatis']
  },
  {
    code: 'CARWASH',
    name: 'Mode Carwash & Detailing',
    icon: Car,
    accent: 'text-primary-soft-foreground border-primary/25 bg-primary-soft',
    description: 'Fokus layanan cuci kendaraan berdasarkan ukuran, antrean Kanban, dan komisi pencuci.',
    items: ['Matriks Tarif Small s.d. Extra Large', 'Antrean Kanban Tunggu vs Tinggal', 'Alokasi Komisi Kru & CRM Plat Nomor']
  },
  {
    code: 'HYBRID',
    name: 'Mode Hybrid Terpadu',
    icon: Layers,
    accent: 'text-success border-success/30 bg-success-bg',
    description: 'Gabungkan lini Carwash + Cafe dalam satu struk pelanggan dan satu pembukuan terpisah.',
    items: ['1 Struk Gabungan Cuci + Kopi/Makanan', 'Laporan Laba Rugi per Segmen Usaha', 'Konsolidasi Kas & Multi-Gudang Terpusat']
  }
]

const CORE_FEATURES = [
  {
    icon: Printer,
    title: 'Struk Bluetooth 58mm/80mm & WhatsApp',
    description:
      'Kustomisasi nama, alamat, dan footer struk tersimpan di database tenant; cetak via Web Bluetooth atau kirim nota langsung ke WhatsApp pelanggan.'
  },
  {
    icon: CreditCard,
    title: 'Split Payment & Tutup Shift Ter-Audit',
    description:
      'Terima tunai + QRIS/transfer sekaligus dalam satu transaksi dan lakukan rekonsiliasi fisik laci akhir shift tanpa menggandakan omzet.'
  },
  {
    icon: Package,
    title: 'Pemotongan Stok BOM & Kalkulator HPP',
    description:
      'Resep bahan baku otomatis berkurang setiap menu terjual lengkap dengan snapshot COGS (HPP) dan peringatan bahan baku menipis.'
  },
  {
    icon: Users,
    title: 'Pembagian Komisi Kru & Payroll Otomatis',
    description:
      'Sistem membagi jatah komisi Pencuci 1 & 2 secara otomatis dan merekap periode gaji cut-off 16-15 siap bayar.'
  },
  {
    icon: FileSpreadsheet,
    title: 'Jurnal Double-Entry & Laporan EMKM',
    description:
      'Invarian total debit = total kredit di setiap mutasi transaksi menghasilkan Laporan Laba Rugi dan Neraca yang konsisten.'
  },
  {
    icon: Building2,
    title: 'Multi-Outlet & Kontrol Akses RBAC',
    description:
      'Kelola banyak cabang dalam satu akun Owner dengan Row-Level Security di database serta pembatasan peran Kasir, Admin, dan Owner.'
  }
]

const HERO_PREVIEW_TABS = [
  {
    id: 'pos',
    label: 'POS Estafet',
    kpiTitle: 'LIVE REVENUE SHIFT • OUTLET SUDIRMAN',
    kpiValue: 'Rp 18.420.000',
    kpiBadge: '+14.2% vs Kemarin',
    leftTitle: 'KATALOG HYBRID',
    leftCount: '24 ITEM AKTIF',
    rows: [
      { name: 'Cuci Hidrolik + Wax (SUV)', amount: 'Rp 85.000' },
      { name: 'Es Kopi Susu Gula Aren', amount: 'Rp 24.000' },
      { name: 'Fogging Kabin Anti-Bakteri', amount: 'Rp 45.000' }
    ],
    rightTitle: 'CHECKOUT ESTAFET',
    plate: 'B 1842 KXZ · Bay 02',
    totalLabel: 'Total Tagihan',
    totalValue: 'Rp 154.000',
    cta: 'Bayar & Cetak Struk 58mm'
  },
  {
    id: 'kanban',
    label: 'Kanban Bay',
    kpiTitle: 'ANTRIAN LIVE • 3 BAY AKTIF',
    kpiValue: '6 Kendaraan',
    kpiBadge: 'Rata-rata 28 mnt',
    leftTitle: 'STATUS PENGERJAAN',
    leftCount: 'REAL-TIME SYNC',
    rows: [
      { name: 'Bay 01 · B 9012 UYZ (Cuci Salju)', amount: 'Proses · 14m' },
      { name: 'Bay 02 · B 1842 KXZ (Hidrolik + Wax)', amount: 'Selesai · Siap' },
      { name: 'Antre · D 4410 ABC (Interior Detailing)', amount: 'Menunggu' }
    ],
    rightTitle: 'ALOKASI KOMISI KRU',
    plate: 'Pencuci 1 & 2 · 50:50',
    totalLabel: 'Komisi Otomatis',
    totalValue: 'Rp 25.500',
    cta: 'Serahkan ke Kasir POS'
  },
  {
    id: 'emkm',
    label: 'SAK EMKM',
    kpiTitle: 'INVARIAN BUKU BESAR • PERIODE BERJALAN',
    kpiValue: 'Debit = Kredit',
    kpiBadge: '0 Selisih Jurnal',
    leftTitle: 'RINGKASAN LABA RUGI',
    leftCount: 'DOUBLE-ENTRY',
    rows: [
      { name: '4-101 Pendapatan Carwash & Cafe', amount: 'Rp 48.950.000' },
      { name: '5-101 Beban Pokok Bahan (BOM)', amount: 'Rp 14.210.000' },
      { name: '6-102 Beban Komisi & Operasional', amount: 'Rp 9.640.000' }
    ],
    rightTitle: 'SALDO LIKUIDITAS',
    plate: 'Kas Tunai + Bank/QRIS',
    totalLabel: 'Laba Bersih',
    totalValue: 'Rp 25.100.000',
    cta: 'Ekspor Laporan SAK EMKM'
  },
  {
    id: 'crm',
    label: 'CRM WA',
    kpiTitle: 'RETENSI PLAT NOMOR & KUPON',
    kpiValue: '1.284 Member',
    kpiBadge: '38% Repeat Rate',
    leftTitle: 'PELANGGAN TERDETEKSI',
    leftCount: 'STAMP LOYALTY',
    rows: [
      { name: 'B 1842 KXZ · Andi Pratama (9/10 Stamp)', amount: 'VIP · 1x Lagi' },
      { name: 'B 2719 RFS · Sinta Dewi (10/10 Stamp)', amount: 'Klaim Gratis' },
      { name: 'D 7711 KLM · Hendra Wijaya (4/10 Stamp)', amount: 'Loyal' }
    ],
    rightTitle: 'STRUK DIGITAL WA',
    plate: '0812-••••-8890',
    totalLabel: 'Klaim Reward',
    totalValue: 'Atomik DB',
    cta: 'Kirim Sapaan WhatsApp'
  }
]

const HERO_SPECS = [
  { value: '< 50ms', label: 'Checkout Lokal', tone: 'text-foreground' },
  { value: '100%', label: 'Jurnal Seimbang', tone: 'text-success' },
  { value: '58mm', label: 'Thermal Bluetooth', tone: 'text-foreground' }
]

const LandingPage = () => {
  const { user } = useAuth()
  const themeCtx = useAppTheme() || {}
  const resolvedMode = themeCtx.resolvedMode || 'light'
  const toggleSurfaceMode = themeCtx.toggleSurfaceMode || (() => {})
  const [heroTabId, setHeroTabId] = useState(HERO_PREVIEW_TABS[0].id)
  const [selectedScreenshotId, setSelectedScreenshotId] = useState(SCREENSHOT_SHOWCASE[0].id)
  const [zoomedShot, setZoomedShot] = useState(null)

  const activeHeroTab =
    HERO_PREVIEW_TABS.find((t) => t.id === heroTabId) || HERO_PREVIEW_TABS[0]
  const activeShot =
    SCREENSHOT_SHOWCASE.find((s) => s.id === selectedScreenshotId) || SCREENSHOT_SHOWCASE[0]

  return (
    <div className="min-h-screen bg-canvas text-foreground">
      {/* Sticky Navbar */}
      <header className="sticky top-0 z-40 h-16 bg-surface border-b border-border">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-2.5 shrink-0">
            <RelayLogo size="sm" />
            <div className="leading-none whitespace-nowrap">
              <span className="font-bold text-sm tracking-wide text-foreground uppercase">RelayPOS</span>
              <span className="hidden xl:block text-[10px] text-muted mt-0.5">
                SaaS ERP &amp; Kasir Estafet
              </span>
            </div>
          </Link>

          <nav className="hidden lg:flex items-center gap-6 text-xs font-semibold text-muted whitespace-nowrap">
            <a href="#screenshots" className="hover:text-foreground transition-colors whitespace-nowrap">
              Tampilan
            </a>
            <a href="#model-bisnis" className="hover:text-foreground transition-colors whitespace-nowrap">
              Mode Bisnis
            </a>
            <a href="#fitur" className="hover:text-foreground transition-colors whitespace-nowrap">
              Fitur
            </a>
            <a href="#harga" className="hover:text-foreground transition-colors whitespace-nowrap">
              Harga
            </a>
            <Link
              to="/panduan"
              className="inline-flex items-center gap-1.5 text-primary hover:underline transition-colors whitespace-nowrap"
            >
              <BookOpen size={14} strokeWidth={1.75} />
              <span>Panduan</span>
            </Link>
          </nav>

          <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
            <button
              type="button"
              onClick={toggleSurfaceMode}
              aria-label={resolvedMode === 'dark' ? 'Ubah ke mode terang' : 'Ubah ke mode gelap'}
              title={resolvedMode === 'dark' ? 'Mode Terang (Light)' : 'Mode Gelap (Pure Carbon)'}
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 rounded-lg bg-subsurface hover:bg-surface-hover border border-border text-xs font-semibold text-foreground transition-all active:scale-[0.98] cursor-pointer whitespace-nowrap"
            >
              {resolvedMode === 'dark' ? (
                <Sun size={15} strokeWidth={1.75} className="text-warning" />
              ) : (
                <Moon size={15} strokeWidth={1.75} className="text-primary" />
              )}
              <span className="hidden sm:inline">{resolvedMode === 'dark' ? 'Terang' : 'Gelap'}</span>
            </button>
            <Link
              to="/panduan"
              className="lg:hidden inline-flex items-center gap-1 min-h-[40px] px-3 py-1.5 rounded-lg bg-subsurface border border-border text-xs font-semibold text-primary whitespace-nowrap"
            >
              <BookOpen size={13} strokeWidth={1.75} />
              <span>Panduan</span>
            </Link>
            {user ? (
              <Link
                to="/dashboard"
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground text-xs font-semibold btn-tactile-primary transition-all whitespace-nowrap"
              >
                <span>Buka Aplikasi</span>
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-1.5 rounded-lg bg-surface hover:bg-surface-hover border border-border text-xs font-semibold text-foreground transition-all active:scale-[0.98] whitespace-nowrap"
                >
                  <LogIn size={13} strokeWidth={1.75} />
                  <span>Masuk</span>
                </Link>
                <Link
                  to="/login?mode=register"
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground text-xs font-semibold btn-tactile-primary transition-all whitespace-nowrap"
                >
                  <span>Coba Gratis 30 Hari</span>
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Hero Section: Asymmetric Split (Fintech Frame 13) */}
      <section className="px-4 sm:px-6 pt-10 pb-12 sm:pt-14 sm:pb-16 border-b border-border bg-canvas">
        <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
          {/* Left Narrative + CTAs + Tight Spec Figures */}
          <div className="lg:col-span-6 space-y-5">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-success-bg border border-success/25 text-[11px] font-bold uppercase tracking-wider text-success">
              <span className="inline-flex items-center gap-1" aria-hidden="true">
                <span className="relay-baton-pill" />
                <span className="relay-baton-node" />
              </span>
              <span>Beta Publik Gratis 30 Hari · Tanpa Kartu Kredit</span>
            </div>

            <h1 className="text-3xl sm:text-[42px] font-bold tracking-tight text-foreground leading-[1.12]">
              Kelola Kasir, Antrean Bay &amp; Pembukuan Multi-Cabang Tanpa Putus Koneksi.
            </h1>

            <p className="text-sm sm:text-base text-muted leading-relaxed max-w-xl">
              Satu platform kasir estafet untuk bisnis Cafe, Carwash, dan Hybrid — lengkap dengan pemotongan
              stok resep BOM, pembagian komisi kru, dan laporan keuangan standar SAK EMKM.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                to="/login?mode=register"
                className="min-h-[46px] px-6 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground text-sm font-semibold inline-flex items-center gap-2 transition-all btn-tactile-primary whitespace-nowrap"
              >
                <span>Mulai Uji Coba Gratis 30 Hari</span>
                <ArrowRight size={16} strokeWidth={2} />
              </Link>
              <Link
                to="/panduan"
                className="min-h-[46px] px-5 rounded-lg bg-surface hover:bg-surface-hover border border-border text-foreground text-sm font-semibold inline-flex items-center gap-2 transition-all active:scale-[0.98] whitespace-nowrap"
              >
                <BookOpen size={16} strokeWidth={1.75} className="text-primary" />
                <span>Pelajari Panduan SOP</span>
              </Link>
              <Link
                to="/login"
                className="min-h-[44px] px-2 text-muted hover:text-foreground text-xs font-semibold inline-flex items-center whitespace-nowrap"
              >
                <span>Sudah punya akun? Masuk</span>
              </Link>
            </div>

            <div className="pt-4 border-t border-border grid grid-cols-3 gap-4 max-w-md">
              {HERO_SPECS.map((spec) => (
                <div key={spec.label} className="space-y-0.5">
                  <span className={`block text-lg sm:text-xl font-bold font-mono tabular-nums ${spec.tone}`}>
                    {spec.value}
                  </span>
                  <span className="block text-[11px] font-medium text-muted">
                    {spec.label}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Right Interactive Operational Workbench Preview */}
          <div className="lg:col-span-6">
            <div className="rounded-2xl bg-[#131519] text-[#FAFAFA] border border-[#282C35] p-4 sm:p-5 shadow-lg space-y-4">
              {/* Module Switcher Tabs */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5" role="tablist" aria-label="Pratinjau modul RelayPOS">
                {HERO_PREVIEW_TABS.map((tab) => {
                  const isActive = tab.id === activeHeroTab.id
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setHeroTabId(tab.id)}
                      className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                        isActive
                          ? 'bg-[#2563EB] text-white font-bold shadow-xs'
                          : 'bg-[#0B0C0E] text-[#A1A1AA] border border-[#282C35] hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  )
                })}
              </div>

              {/* Live Shift Telemetry Header */}
              <div className="rounded-xl bg-[#0B0C0E] border border-[#282C35] p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <span className="block text-[10px] font-mono font-semibold uppercase tracking-wider text-[#A1A1AA]">
                    {activeHeroTab.kpiTitle}
                  </span>
                  <span className="block text-xl sm:text-2xl font-bold font-mono tabular-nums text-white">
                    {activeHeroTab.kpiValue}
                  </span>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-[#052E16] border border-[#166534] text-[#4ADE80] text-[11px] font-mono font-bold">
                  {activeHeroTab.kpiBadge}
                </span>
              </div>

              {/* Dual-Station Preview Inside Card */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-7 rounded-xl bg-[#0B0C0E] border border-[#282C35] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between text-[10px] font-mono font-bold uppercase tracking-wider">
                    <span className="text-[#A1A1AA]">{activeHeroTab.leftTitle}</span>
                    <span className="text-[#60A5FA]">{activeHeroTab.leftCount}</span>
                  </div>
                  <div className="space-y-2">
                    {activeHeroTab.rows.map((row) => (
                      <div
                        key={row.name}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-[#1C2027] border border-[#282C35] text-xs"
                      >
                        <span className="text-[#FAFAFA] font-medium truncate">{row.name}</span>
                        <span className="font-mono tabular-nums font-bold text-[#FAFAFA] shrink-0">
                          {row.amount}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="sm:col-span-5 rounded-xl bg-[#0B0C0E] border border-[#282C35] p-3.5 flex flex-col justify-between gap-3">
                  <div className="space-y-2.5">
                    <span className="block text-[10px] font-mono font-bold uppercase tracking-wider text-[#A1A1AA]">
                      {activeHeroTab.rightTitle}
                    </span>
                    <div className="px-2.5 py-1.5 rounded-md bg-[#1C2027] border border-[#3B4250] text-[11px] font-mono font-bold text-[#93C5FD]">
                      {activeHeroTab.plate}
                    </div>
                    <div className="flex items-baseline justify-between gap-2 pt-1 border-t border-dashed border-[#282C35]">
                      <span className="text-[11px] text-[#A1A1AA]">{activeHeroTab.totalLabel}</span>
                      <span className="text-sm font-bold font-mono tabular-nums text-white">
                        {activeHeroTab.totalValue}
                      </span>
                    </div>
                  </div>
                  <Link
                    to="/login?mode=register"
                    className="w-full min-h-[38px] px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold inline-flex items-center justify-center transition-colors"
                  >
                    {activeHeroTab.cta}
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Application Screenshot Showcase */}
      <section id="screenshots" className="px-4 sm:px-6 py-14 border-b border-border bg-surface">
        <div className="max-w-7xl mx-auto space-y-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-1.5">
              <span className="text-xs font-semibold text-primary">
                Tampilan Asli Aplikasi
              </span>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
                Lihat Modul Operasional RelayPOS Sebelum Mendaftar
              </h2>
              <p className="text-xs sm:text-sm text-muted max-w-2xl">
                Pilih modul di bawah untuk melihat tangkapan layar antarmuka asli yang digunakan kasir,
                pengawas cuci, dan owner setiap hari.
              </p>
            </div>
            <Link
              to="/panduan"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-primary hover:underline shrink-0"
            >
              <span>Pelajari SOP di User Manual</span>
            </Link>
          </div>

          {/* Tab Selector */}
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Galeri screenshot modul aplikasi">
            {SCREENSHOT_SHOWCASE.map((item) => {
              const active = item.id === activeShot.id
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelectedScreenshotId(item.id)}
                  className={`min-h-[40px] px-4 rounded-lg text-xs font-semibold border transition-all active:scale-[0.98] cursor-pointer ${
                    active
                      ? 'bg-selected-surface border-border-active text-primary-soft-foreground'
                      : 'bg-subsurface border-border text-muted hover:text-foreground hover:border-border-hover'
                  }`}
                >
                  {item.tabLabel}
                </button>
              )
            })}
          </div>

          {/* Frame Showcase */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-8 rounded-xl border border-border bg-subsurface overflow-hidden">
              <div className="px-4 py-2.5 border-b border-border flex items-center justify-between gap-2 bg-surface">
                <div className="flex items-center gap-2 text-xs text-muted font-mono">
                  <Monitor size={14} strokeWidth={1.75} className="text-primary" />
                  <span>{activeShot.tabLabel}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setZoomedShot(activeShot)}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1 rounded-lg bg-subsurface hover:bg-surface-hover border border-border text-[11px] font-semibold text-foreground transition-all cursor-pointer"
                >
                  <Maximize2 size={12} strokeWidth={1.75} />
                  <span>Perbesar Preview</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setZoomedShot(activeShot)}
                className="block w-full text-left cursor-zoom-in"
                aria-label={`Perbesar screenshot ${activeShot.tabLabel}`}
              >
                <img
                  src={activeShot.image}
                  alt={activeShot.title}
                  className="w-full h-auto object-cover"
                />
              </button>
            </div>

            <div className="lg:col-span-4 bg-canvas border border-border rounded-xl p-5 space-y-4">
              <span className="inline-block px-2.5 py-0.5 rounded-md bg-primary-soft border border-primary/25 text-[11px] font-semibold text-primary-soft-foreground">
                Detail Modul
              </span>
              <h3 className="text-lg font-bold text-foreground leading-snug">{activeShot.title}</h3>
              <p className="text-xs sm:text-sm text-muted leading-relaxed">{activeShot.description}</p>

              <ul className="space-y-2.5 pt-1">
                {activeShot.highlights.map((hl) => (
                  <li key={hl} className="flex items-start gap-2.5 text-xs text-foreground leading-relaxed">
                    <CheckCircle2 size={15} strokeWidth={1.75} className="text-success shrink-0 mt-0.5" />
                    <span>{hl}</span>
                  </li>
                ))}
              </ul>

              <div className="pt-3 border-t border-border flex flex-wrap gap-2">
                <Link
                  to="/login?mode=register"
                  className="w-full min-h-[44px] rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground text-xs font-semibold flex items-center justify-center gap-1.5 transition-all btn-tactile-primary"
                >
                  <span>Coba Modul Ini Gratis 30 Hari</span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 3 Adaptive Business Modes */}
      <section id="model-bisnis" className="px-4 sm:px-6 py-14 border-b border-border bg-canvas">
        <div className="max-w-7xl mx-auto space-y-8">
          {/* Signature Estafet Workflow Bar */}
          <div className="bg-surface border border-border rounded-xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-0.5">
              <span className="text-xs font-semibold text-primary">Arsitektur Estafet</span>
              <p className="text-sm font-bold text-foreground">Serah-terima data otomatis antar stasiun tanpa input ulang</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <span className="px-2.5 py-1.5 rounded-md bg-subsurface border border-border font-semibold text-foreground">01 Kasir &amp; Plat</span>
              <span className="inline-flex items-center gap-1" aria-hidden="true">
                <span className="relay-baton-pill" />
                <span className="relay-baton-node" />
              </span>
              <span className="px-2.5 py-1.5 rounded-md bg-subsurface border border-border font-semibold text-foreground">02 Bay Cuci</span>
              <span className="inline-flex items-center gap-1" aria-hidden="true">
                <span className="relay-baton-pill" />
                <span className="relay-baton-node" />
              </span>
              <span className="px-2.5 py-1.5 rounded-md bg-primary-soft border border-primary/25 font-semibold text-primary-soft-foreground">03 Jurnal EMKM &amp; WA</span>
            </div>
          </div>

          <div className="space-y-1.5 max-w-2xl">
            <span className="text-xs font-semibold text-primary">
              Menyesuaikan Jenis Usaha Anda
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
              Tiga Mode Operasional dalam Satu Platform
            </h2>
            <p className="text-xs sm:text-sm text-muted">
              Pilih tipe usaha saat pendaftaran. Menu kasir, antrean, gudang, dan starter data langsung
              menyesuaikan agar staf tidak melihat modul yang tidak dibutuhkan.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {BUSINESS_MODES.map((mode) => {
              const Icon = mode.icon
              return (
                <div
                  key={mode.code}
                  className="bg-surface border border-border rounded-xl p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className={`w-10 h-10 rounded-lg border flex items-center justify-center ${mode.accent}`}>
                        <Icon size={18} strokeWidth={1.75} />
                      </div>
                      <span className="font-mono text-[11px] font-bold px-2.5 py-0.5 rounded-md bg-subsurface border border-border text-muted">
                        {mode.code}
                      </span>
                    </div>
                    <h3 className="text-base font-bold text-foreground">{mode.name}</h3>
                    <p className="text-xs text-muted leading-relaxed">{mode.description}</p>
                    <ul className="space-y-2 pt-1">
                      {mode.items.map((item) => (
                        <li key={item} className="flex items-start gap-2 text-xs text-foreground">
                          <CheckCircle2 size={14} strokeWidth={1.75} className="text-success shrink-0 mt-0.5" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </section>

      {/* 6 Core Capabilities (Architectural 2x3 Spec Matrix) */}
      <section id="fitur" className="px-4 sm:px-6 py-14 border-b border-border bg-surface">
        <div className="max-w-7xl mx-auto space-y-6">
          <div className="space-y-1.5 max-w-2xl">
            <span className="text-xs font-semibold text-primary">
              Arsitektur Pengendalian Internal
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
              Dirancang untuk Mencegah Kebocoran Kas &amp; Stok
            </h2>
          </div>

          <div className="border border-border rounded-xl overflow-hidden grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 bg-border gap-[1px]">
            {CORE_FEATURES.map((feat, idx) => {
              const Icon = feat.icon
              return (
                <div
                  key={feat.title}
                  className="bg-surface p-5 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <div className="w-9 h-9 rounded-lg bg-subsurface border border-border flex items-center justify-center text-primary">
                      <Icon size={17} strokeWidth={1.75} />
                    </div>
                    <span className="font-mono text-xs font-semibold text-muted">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                  </div>
                  <h3 className="text-sm font-bold text-foreground">{feat.title}</h3>
                  <p className="text-xs text-muted leading-relaxed">{feat.description}</p>
                </div>
              )
            })}
          </div>
        </div>
      </section>

      {/* Pricing Section (Skema B2) */}
      <section id="harga" className="px-4 sm:px-6 py-14 border-b border-border bg-canvas">
        <div className="max-w-7xl mx-auto">
          <PricingSection variant="landing" isAuthenticated={Boolean(user)} />
        </div>
      </section>

      {/* Beta 30 Days + User Manual Banner */}
      <section id="beta" className="px-4 sm:px-6 py-14 bg-canvas">
        <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 bg-surface border border-primary/25 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2 text-primary text-xs font-semibold">
              <ShieldCheck size={16} strokeWidth={1.75} />
              <span>Program Beta Publik Terbuka</span>
            </div>
            <h2 className="text-xl sm:text-2xl font-bold text-foreground">
              Gratis Penuh 30 Hari + Tenggang 7 Hari untuk Outlet Pertama Anda
            </h2>
            <p className="text-xs sm:text-sm text-muted leading-relaxed">
              Daftarkan bisnis Anda sekarang tanpa biaya setup. Gunakan seluruh fitur POS, antrean, gudang,
              payroll, dan laporan SAK EMKM selama 30 hari penuh, serta kirim masukan langsung dari dalam
              aplikasi.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                to="/login?mode=register"
                className="min-h-[44px] px-5 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-all btn-tactile-primary"
              >
                <span>Daftar &amp; Mulai Beta Sekarang</span>
              </Link>
              <Link
                to="/login"
                className="min-h-[44px] px-4 rounded-lg bg-subsurface border border-border text-xs sm:text-sm font-semibold text-foreground inline-flex items-center gap-2 hover:bg-surface-hover"
              >
                <span>Masuk ke Akun</span>
              </Link>
            </div>
          </div>

          <div className="lg:col-span-5 bg-surface border border-border rounded-xl p-6 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="w-10 h-10 rounded-lg bg-subsurface border border-border flex items-center justify-center text-primary">
                <BookOpen size={18} strokeWidth={1.75} />
              </div>
              <h3 className="text-lg font-bold text-foreground">User Manual &amp; SOP Staf</h3>
              <p className="text-xs sm:text-sm text-muted leading-relaxed">
                Bingung alur kasir, split payment, klaim loyalty, atau tutup shift akhir hari? Baca panduan
                resmi 8 bab yang dapat difilter berdasarkan peran dan dicetak sebagai PDF untuk tim Anda.
              </p>
            </div>
            <Link
              to="/panduan"
              className="min-h-[44px] px-4 rounded-lg bg-primary-soft hover:opacity-90 border border-primary/25 text-primary-soft-foreground text-xs sm:text-sm font-semibold inline-flex items-center justify-between transition-all active:scale-[0.98]"
            >
              <span>Buka Halaman User Manual (/panduan)</span>
              <ArrowRight size={15} strokeWidth={1.75} />
            </Link>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-border px-4 sm:px-6 py-6 bg-surface">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-muted">
          <div className="flex items-center gap-2">
            <RelayLogo size="xs" />
            <span>&copy; 2026 RelayPOS Enterprise | Sistem Kasir Estafet &amp; ERP Akuntansi Multi-Tenant.</span>
          </div>
          <div className="flex items-center gap-4 font-semibold text-muted">
            <Link to="/panduan" className="hover:text-foreground transition-colors">
              Panduan Pengguna
            </Link>
            <Link to="/login" className="hover:text-foreground transition-colors">
              Masuk
            </Link>
            <Link to="/login?mode=register" className="text-primary hover:underline transition-colors">
              Daftar Beta 30 Hari
            </Link>
          </div>
        </div>
      </footer>

      {/* Lightbox Modal untuk Perbesar Screenshot */}
      {zoomedShot && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${zoomedShot.tabLabel}`}
          onClick={() => setZoomedShot(null)}
        >
          <div
            className="w-full max-w-6xl bg-surface border border-border rounded-2xl overflow-hidden shadow-2xl text-foreground"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-foreground">{zoomedShot.title}</p>
                <p className="text-xs text-muted">{zoomedShot.tabLabel}</p>
              </div>
              <button
                type="button"
                onClick={() => setZoomedShot(null)}
                aria-label="Tutup preview"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-subsurface border border-border text-muted hover:text-foreground cursor-pointer"
              >
                <X size={16} strokeWidth={1.75} />
              </button>
            </div>
            <img src={zoomedShot.image} alt={zoomedShot.title} className="w-full h-auto max-h-[82dvh] object-contain bg-subsurface" />
          </div>
        </div>
      )}
    </div>
  )
}

export default LandingPage
