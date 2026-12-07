# 09. UI/UX Specification — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-09-UIUX` |
| **Design System** | **RelayPOS Design System v5.0 / v5.1** (*Fintech Cobalt + Pure Carbon Dark D1 + Tactile Estafet Instrument*) |
| **Sumber Kebenaran Desain** | `design-system/MASTER.md`, `src/index.css`, `src/styles/print-contracts.css` |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |

---

## 1. Filosofi Desain & Identitas Visual

RelayPOS mengusung estetika **Tactile Instrument & High-Density Financial ERP** (*Anti-AI Slop*):
- **Tanpa AI Slop**: Dilarang menggunakan efek neon glow berlebihan, gradien ungu/indigo dekoratif tanpa fungsi, maupun emoji mentah sebagai pengganti ikon navigasi sistem. Seluruh ikon antarmuka memakai **Lucide React** dengan ketebalan garis seragam `strokeWidth={1.75}`.
- **Dual-Mode Terkalibrasi**:
  - **Light Mode (`[data-theme="light"]` — *Warm Architectural Paper*)**: Latar kanvas hangat `#F5F3EE`, permukaan kartu `#FAF9F5`, sub-permukaan `#ECEAE2`, border `#DDD9CE`, teks utama `#111318`, aksen utama **Fintech Cobalt `#1E40AF`**.
  - **Dark Mode (`[data-theme="dark"]` — *Pure Carbon Dark D1*)**: Latar kanvas `#0B0C0E`, permukaan kartu `#131519`, sub-permukaan `#1C2027`, border `#282C35`, aksen utama **`#1D4ED8`**.
- **Pengelolaan Tema (`src/context/ThemeContext.jsx`)**: Mendukung pilihan `light`, `dark`, dan `auto` (mengikuti `prefers-color-scheme`), disimpan terisolasi per akun pengguna pada `relaypos_theme_mode_v5:<userId>`.
- **Aset Brand**: Logo matematis satu-jalur **Logo B3** (`src/components/brand/RelayLogo.jsx`, sumber SVG di `design-system/assets/relaypos-logo-b3-light.svg` dan `-dark.svg`) serta file desain referensi `design-system/RelayPOS-Rebrand.figcraft` (18 frame desktop + 7 frame responsif).

---

## 2. Arsitektur Design Tokens 3 Lapis (`src/index.css`, 644 Baris)

1. **Layer 1 — Primitives**: Skala biru `--rp-blue-*`, netral Warm Alabaster/Paper dan Crisp Carbon, serta skala semantik hijau (sukses), amber (peringatan), dan merah (destruktif).
2. **Layer 2 — Semantic Tokens**: Variabel `--canvas`, `--surface`, `--subsurface`, `--border`, `--foreground`, `--muted`, `--primary`, `--primary-foreground`, `--destructive`, plus kompatibilitas Radix/shadcn (`--background`, `--card`, `--popover`, `--sidebar-*`).
3. **Layer 3 — Tailwind CSS v4 `@theme` & Signature Motifs**:
   - Utilitas semantik: `bg-canvas`, `bg-surface`, `bg-subsurface`, `text-foreground`, `text-muted`, `card-surface`, `card-subsurface`.
   - Motif khas RelayPOS: `.btn-tactile-primary` (bayangan tekan fisik + `active:scale-[0.98]`), `.license-plate-badge` (bingkai plat nomor monospace uppercase), `.ticket-divider` (garis putus-putus struk), `.relay-baton-pill` & `.relay-baton-node`.
   - **Standar Angka Keuangan**: Seluruh nominal rupiah, kuantitas stok, dan angka laporan wajib menggunakan `font-mono text-right tabular-nums` agar kolom angka sejajar vertikal.

---

## 3. Katalog UI Primitives, Table Archetypes & 4 UI States

### 3.1 14 UI Primitives (`src/components/ui/`)
Dibangun di atas Tailwind CSS v4 + **Radix UI** (`dialog`, `dropdown-menu`, `popover`, `tabs`) + `class-variance-authority` (`cva`):
- `Button.jsx` (`buttonVariants`), `Badge.jsx` (`badgeVariants`), `Card.jsx` (`Card`, `CardHeader`, `CardContent`, `CardFooter`), `Containers.jsx` (`Canvas`, `SurfaceCard`, `SubsurfaceCard`, `HeaderPanel`, `GridContainer`), `Input.jsx` (`Input`, `SearchInput`, `CurrencyInput`, `FieldGroup`), `Stepper.jsx`, `StatCard.jsx`, `UIStates.jsx`, `Dialog.jsx`, `ConfirmDialog.jsx`, `Tabs.jsx`, `Table.jsx` (`useTableSort`, `TableContainer`, `Table`, `TableHeader`, `TableBody`, `TableRow`, `TableHead`, `TableSortHead`, `TableCell`, `TableEmpty`).

### 3.2 Empat Arketipe Tabel (`src/components/ui/tables/`)
| Arketipe | File | Karakteristik & Kegunaan |
| :--- | :--- | :--- |
| **OperationalTable** | `OperationalTable.jsx` | Padat, header lengket (*sticky*), `max-h-[380px]`, dioptimalkan untuk daftar antrean dan transaksi cepat kasir. |
| **LedgerTable** | `LedgerTable.jsx` | Bergaris zebra halus, angka otomatis `font-mono tabular-nums` rata kanan, serta baris `<tfoot>` `TOTAL` kontras tinggi (`footerTotals`). |
| **InventoryTable** | `InventoryTable.jsx` | Menampilkan SKU, gudang, konversi satuan, penyorotan ambang batas stok kritis, dan kesiapan aksi restock/opname. |
| **RelationTable** | `RelationTable.jsx` | Fokus pada entitas pelanggan (plat/HP) dan staf dengan badge segmen RFM & tombol aksi langsung. |

### 3.3 Empat Status UI Wajib (`UIStates.jsx`)
Setiap modul data wajib menangani 4 kondisi secara eksplisit:
1. **`LoadingState`**: Skeleton/spinner informatif selama kueri asinkron berjalan.
2. **`Success`**: Tampilan data penuh beserta kontrol aksi aktif.
3. **`EmptyState`**: Pesan kontekstual + tombol CTA aksi berikutnya (bukan layar kosong tanpa penjelasan).
4. **`ErrorState`**: Ringkasan error yang mudah dibaca + tombol muat ulang/coba lagi.

---

## 4. Arsitektur Shell Layout & Navigasi

| Komponen Shell | Peran & Perilaku Responsif |
| :--- | :--- |
| **`Sidebar.jsx` (882 baris)** | **Desktop/Tablet (`md:flex`)**: Dapat diciutkan antara `240px` (`w-60`) dan `72px` (`w-[72px]`) ikon-rail sirkular (otomatis menciut di `<1280px`, tersimpan di `relaypos_sidebar_collapsed`). **Mobile (`<768px`)**: Topbar `56px` (`h-14`) + *Bottom Navigation Bar* tetap `64px` (`data-testid="mobile-bottom-nav"`) menampilkan maksimal 4 rute prioritas sesuai RBAC + tombol `Menu` untuk membuka drawer `createPortal` (`role="dialog" aria-modal="true"`). |
| **`TenantSwitcher.jsx` (254 baris)** | Lencana baca-saja untuk Kasir/Admin/Staf; dropdown portal interaktif bagi **Owner** & **Super Admin** untuk berpindah outlet serta pintasan ke `/konsolidasi` dan `/founder` atau `/admin`. |
| **`ExecutiveLayout.jsx` (116 baris)** | Shell mandiri untuk Holding HQ (`/konsolidasi`) dengan topbar `60px`, tombol kembali ke kasir toko, dan tautan Console Founder (Super Admin). |
| **`FounderLayout.jsx` (91 baris)** | Shell mandiri untuk Platform Mission Control (`/founder`) yang mengunci `data-theme="dark"` (**Pure Carbon D1**) dan menyediakan tombol "Mode Owner" (`/konsolidasi`). |

---

## 5. Kontrak Cetak Terisolasi (`src/styles/print-contracts.css`, 143 Baris)

Untuk menjamin perubahan tema gelap/terang atau tata letak halaman tidak merusak pencetakan fisik:
1. **Struk Thermal Kasir (`body.has-thermal-receipt`)**: Saat `@media print`, seluruh elemen `#root` disembunyikan (`display: none`) dan hanya `.thermal-print-only` yang dirender dengan lebar terkunci `72mm` / `max-width: 80mm` dalam satu halaman utuh (mencegah bug halaman kedua kosong).
2. **Laporan Resmi A4 SAK EMKM (`#print-area`)**: Mengisolasi area `#print-area` agar laporan Neraca Saldo, Laba Rugi, dan Neraca tercetak bersih di kertas A4 tanpa elemen sidebar atau tombol navigasi.

---

## 6. Spesifikasi Responsivitas & Aksesibilitas (WCAG 2.2 AA)

- **Viewport Lock & Safe Area**: `html, body, #root { height: 100dvh; overflow: hidden }` dengan padding aman bawah `pb-24 md:pb-0` dan `env(safe-area-inset-bottom)` agar konten tidak tertutup *bottom nav* mobile.
- **Target Sentuh & Anti-Zoom**: Minimum area sentuh `44×44px` (`min-h-[44px]`), ukuran font minimal `16px` (`1rem`) pada input `<select>` dan tanggal/waktu di perangkat mobile.
- **Aksesibilitas Keyboard & Screen Reader**:
  - Tombol `Escape` menutup drawer mobile, popover, dan modal aktif.
  - Atribut `aria-label`, `aria-expanded`, `role="dialog"`, dan kontras warna teks `>= 4.5:1`.
  - `@media (prefers-reduced-motion: reduce)` menonaktifkan animasi transisi berulang.
- **Tata Letak Terverifikasi E2E**: Mobile (`390×844px`), Tablet (`1024×768px`), dan Desktop (`>=1280px`) wajib bebas *horizontal overflow* (`scrollWidth <= clientWidth`).
