# 01. Business Requirement Document (BRD) — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-01-BRD` |
| **Produk** | RelayPOS (`jb-webapp`) — Multi-Tenant SaaS Micro-ERP |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |
| **Pemilik Dokumen** | Solo Founder & Product Lead |
| **Klasifikasi** | Internal & Stakeholder Bisnis |

---

## 1. Ringkasan Eksekutif

**RelayPOS** adalah platform perangkat lunak *Software-as-a-Service* (SaaS) **Micro-ERP Multi-Tenant** yang dirancang khusus untuk bisnis operasional gabungan dan spesifik pada sektor **F&B / Cafe**, **Cuci Mobil & Detailing (Carwash)**, serta usaha gabungan (**Hybrid Cafe + Carwash + Merchandise Retail**).

Berbeda dari aplikasi kasir (*Point of Sale*) konvensional yang hanya mencatat transaksi masuk, RelayPOS menggabungkan kasir garis depan dengan **alur estafet layanan (*Relay Workflow*)**, **pemotongan stok otomatis berbasis resep (*Bill of Materials / BOM*)**, **valuasi persediaan *Moving Average Cost* (MAC)**, **komisi kru cuci & kasbon**, **CRM loyalitas berbasis plat nomor**, **rekonsiliasi mutasi email bank (Bank Mandiri)**, hingga **pembukuan akuntansi berpasangan (*Double-Entry General Ledger*) berstandar SAK EMKM**.

---

## 2. Latar Belakang & Permasalahan Bisnis

### 2.1 Evolusi Produk
RelayPOS berevolusi dari kebutuhan nyata operasional **Jaya Bersama Cafe & Carwash** (*single-outlet POS*) menjadi platform SaaS B2B multi-tenant yang siap dikomersialkan secara luas:
1. **Masalah Kasir Terpisah & Bon Menggantung**: Pada usaha carwash-cafe, pelanggan sering menitipkan kendaraan (*drop-off*) lalu memesan makanan/minuman di cafe. Kasir konvensional kesulitan menggabungkan tagihan jasa cuci, pesanan cafe, dan produk ritel dalam satu nota (*shared cart*) maupun melacak kendaraan yang menginap (*overnight surcharge*).
2. **Kebocoran Bahan Baku & HPP Tidak Terukur**: Tanpa resep BOM otomatis, pemakaian biji kopi, susu, gula, maupun shampo/chemical cuci tidak tercatat saat penjualan terjadi, menyebabkan selisih stok dan margin kotor (*food cost*) tidak akurat.
3. **Manipulasi Komisi Kru & Sengketa Kasbon**: Perhitungan bagi hasil cuci mobil (solo 100% vs tim 50:50) dan pemotongan kasbon secara manual memakan waktu berjam-jam pada akhir periode *cut-off* (tanggal 16 s.d. 15).
4. **Pembukuan Tidak Seimbang & Risiko Pencurian Data**: Pemilik UMKM kesulitan mendapatkan Laporan Laba Rugi dan Neraca SAK EMKM yang seimbang secara matematis ($Aset = Liabilitas + Ekuitas$), sementara kasir tidak boleh melihat HPP bahan baku atau saldo rekening pribadi/perusahaan.
5. **Ketergantungan Jaringan**: Toko operasional membutuhkan mesin kasir yang tetap responsif dan dapat didemokan/diuji secara lokal tanpa ketergantungan jaringan (*Dual-Mode Engine*).

### 2.2 Visi & Misi Produk
- **Visi**: Menjadi sistem operasi bisnis (*Micro-ERP*) pilihan utama bagi pemilik usaha jasa otomotif (carwash/detailing) dan F&B/cafe di Indonesia dengan integrasi operasional dan akuntansi yang presisi.
- **Misi**: Memberikan transparansi arus kas, akurasi HPP/stok, efisiensi kasir estafet di bawah 1 detik cetak struk Bluetooth, dan kesiapan audit keuangan berstandar SAK EMKM dengan biaya langganan terjangkau bagi UMKM hingga grup multi-cabang.

---

## 3. Sasaran Strategis & Metrik Keberhasilan (KPI Bisnis)

| ID KPI | Sasaran Strategis | Target / Indikator Terukur |
| :--- | :--- | :--- |
| **KPI-01** | **Titik Impas Infrastruktur (*Break-Even Point*)** | Menutup biaya infrastruktur inti ~Rp 480.000/bln dengan **4 tenant Pro** atau **5 tenant campuran** (50% Starter : 40% Pro : 10% Enterprise) atau **8 tenant Starter**. |
| **KPI-02** | **Efisiensi Operasional Toko Klien** | Menghemat waktu rekap kasir & komisi manual serta menekan kebocoran stok bahan baku melalui BOM auto-deduct dan shift closing terstruktur. |
| **KPI-03** | **Akurasi Pembukuan (Zero Rounding Drift)** | 100% transaksi lunas terposting ke *General Ledger* dengan selisih $\sum \text{Debit} - \sum \text{Credit} = 0$ menggunakan presisi desimal `NUMERIC(18,4)`. |
| **KPI-04** | **Isolasi Keamanan Multi-Tenant** | 0 kebocoran data lintas-tenant maupun lintas-cabang (*cross-tenant/cross-branch leak*) dan 0 eksposur HPP/payroll ke peran Kasir. |
| **KPI-05** | **Kemudahan Onboarding Mandiri** | Pemilik usaha baru dapat mendaftar (Email atau Google OAuth), menyelesaikan wizard 3 langkah, dan melakukan transaksi pertama dalam < 10 menit dengan masa uji coba 30 hari. |

---

## 4. Pemangku Kepentingan & Persona Pengguna

### 4.1 Pemangku Kepentingan Internal (Platform)
- **Solo Founder / Super Admin**: Mengelola portofolio seluruh tenant, memantau MRR/ARR platform, menerbitkan atau memperpanjang lisensi tenant, menangani umpan balik beta (`beta_feedback`), serta mengisolasi konsol manajemen (`/founder`, `/database`) melalui flag build terpisah (`VITE_ENABLE_FOUNDER_CONSOLE`).

### 4.2 Persona Pengguna Klien (7 Peran Kanonikal)
1. **Owner (Pemilik Usaha)**: Pengambil keputusan bisnis; mengakses seluruh cabang miliknya melalui Konsolidasi Holding HQ (`/konsolidasi`), Laporan SAK EMKM (`/reports`), AI Studio (`/ai-studio`), tarik saldo/prive, pengaturan peran dinamis, dan pembayaran/aktivasi lisensi.
2. **Admin Pusat**: Manajer operasional tingkat perusahaan (lintas seluruh cabang dalam 1 tenant); mengelola katalog, staf, keuangan, CRM, dan API key sesuai izin yang diberikan Owner.
3. **Admin Cabang (`Admin`)**: Kepala toko yang terkunci secara ketat pada **1 cabang** (`branch_id`); mengelola operasional cabang, stok cabang, antrean, dan keuangan harian cabang tersebut.
4. **Kasir**: Operator garis depan di meja kasir; melayani transaksi POS (`/pos`), mencetak struk thermal 58mm/80mm, memantau antrean cuci, melihat stok gudang tanpa harga beli/HPP, mencatat pengeluaran laci kasir terbatas, tukar uang, dan tutup shift.
5. **Staff Kantor**: Staf administrasi/logistik; mengelola gudang multi-divisi (`/gudang`) dan dapat diberi akses keuangan terbatas melalui konfigurasi peran dinamis.
6. **Karyawan Cuci**: Operator bay cuci mobil; mendarat langsung di papan antrean (`/queue`) untuk memantau antrean kendaraan, menyelesaikan checklist QC 4 titik, dan mengupdate status pengerjaan.
7. **Pelanggan Akhir (Eksternal)**: Penerima layanan cafe/carwash yang menerima bukti order drop-off, bukti bayar thermal atau WhatsApp, serta poin/stamp loyalitas berbasis nomor plat kendaraan.

---

## 5. Model Bisnis & Diferensiator Produk

### 5.1 Tiga Mode Operasional (`business_type`)
RelayPOS menyesuaikan menu navigasi, rute aktif, dan fitur antarmuka berdasarkan tipe usaha yang dipilih tenant (`src/utils/businessCapabilities.js`):
1. **`CAFE`**: Fokus pada F&B, katalog menu, resep BOM cafe, manajemen gudang bahan baku & merchandise, serta kasir cepat. Menyembunyikan modul antrean cuci & CRM kendaraan.
2. **`CARWASH`**: Fokus pada penerimaan plat nomor, varian & ukuran kendaraan, penugasan kru pencuci (Anggota 1 & 2), papan antrean estafet (`/queue`), CRM kendaraan (`/crm`), gudang chemical & merchandise.
3. **`HYBRID`**: Menggabungkan keduanya dalam **satu keranjang bersama (*Shared Cart*)** sehingga pelanggan yang mencuci mobil sambil nongkrong di cafe dapat menggabungkan jasa cuci, makanan/minuman, dan pembelian merchandise ke dalam satu struk transaksi.

### 5.2 Keunggulan Kompetitif (*Unique Selling Proposition*)
- **Alur Estafet (*Relay Workflow*)**: Integrasi mulus dari pendaftaran plat (`Drop-Off / Tunggu`) → antrean cuci di lapangan → pemesanan cafe di meja → pelunasan bon gantung (*Pending Bill*) + biaya inap → struk thermal Web Bluetooth bebas watermark pihak ketiga.
- **Akuntansi Sejati (*Real Double-Entry GL*)**: Bukan sekadar rekap pemasukan-pengeluaran, melainkan jurnal otomatis berpasangan dengan *Moving Average Cost* (MAC) dan laporan resmi SAK EMKM yang dapat di-*drilldown* dan disinkronkan dua arah.
- **Siap Integrasi AI Eksternal (Zero-PII Gateway)**: Tenant Enterprise dapat menerbitkan API Key baca-saja (`rpos_live_...`) untuk terhubung dengan agen AI eksternal melalui REST OpenAPI 3.1.0 maupun protokol **Remote MCP (Model Context Protocol)** tanpa mengekspos data pribadi pelanggan (*Zero-PII*).

---

## 6. Model Monetisasi & Analisis Ekonomi (Skema B2)

RelayPOS menggunakan model langganan SaaS bertingkat **Skema B2** (`src/utils/licenseHelpers.js` & RPC `fn_resolve_tier_profile`) yang mendukung pembayaran otomatis via **Midtrans Snap** (siklus 1 bulan, 3 bulan, 12 bulan) maupun aktivasi **Serial Key** via WhatsApp Sales.

### 6.1 Struktur Paket & Tarif Resmi

| Paket | Kode Tier | Kuota Cabang & User | Mode Bisnis | Bulanan | 3 Bulanan | Tahunan (Utama) |
| :--- | :---: | :--- | :--- | :---: | :---: | :---: |
| **STARTER** | `starter` | 1 Cabang · maks. 3 User | Pilih 1 (`CAFE` atau `CARWASH`) | Rp 79.000/bln | Rp 207.000 | **Rp 720.000/thn** (Rp 60rb/bln) |
| **PRO** | `pro` | 1 Cabang · maks. 15 User | Semua mode termasuk `HYBRID` | Rp 199.000/bln | Rp 537.000 | **Rp 1.788.000/thn** (Rp 149rb/bln) |
| **ENTERPRISE** | `enterprise` | 3 Cabang (+Rp 99rb/cabang/bln) · maks. 50 User | Semua mode + Multi-Cabang, API/MCP, Bank Email, Role Override, AI Studio | Rp 399.000/bln | Rp 1.047.000 | **Rp 3.588.000/thn** (Rp 299rb/bln) |

- **Beta Trial**: **30 Hari** dengan kapasitas setara **PRO** (`1 Cabang`, `15 User`) bagi tenant baru untuk mengevaluasi seluruh alur operasional sebelum berlangganan.
- **Grace Period**: **7 Hari** masa tenggang pasca kedaluwarsa sebelum `LicenseExpiredLockout` mengunci akses operasional (data tetap aman dan dapat diakses kembali setelah perpanjangan).

### 6.2 Struktur Biaya & Break-Even Point (Baseline Skema B2)
Berdasarkan acuan `planPricing.md` (kurs Rp 18.300/USD):
- **Infrastruktur Inti (~Rp 480.000/bln / ~Rp 5,76 jt/thn)**: Cloudflare Pages (Rp 0) + Supabase Pro (USD 25 ≈ Rp 457.500) + Domain (~Rp 22.500).
- **Titik Impas (BEP)**: **4 tenant Pro**, atau **8 tenant Starter**, atau **5 tenant campuran** (ARPU Rp 119.500/bln).
- **Ekspansi Operasional Agentic AI (Opsional Masa Depan)**: Penambahan server guardian & marketing automation menggeser beban ke ~Rp 830.000–Rp 1.050.000/bln (BEP 7–9 tenant campuran).

---

## 7. Daftar Kebutuhan Bisnis (Business Requirements)

| ID | Kebutuhan Bisnis | Prioritas | Status |
| :--- | :--- | :---: | :---: |
| **BR-01** | Sistem wajib memisahkan data antar-perusahaan (`tenant_id`) dan antar-cabang (`branch_id`) secara mutlak di level basis data. | Kritis | As-Built |
| **BR-02** | Sistem wajib menerapkan kontrol akses berbasis peran (RBAC 7 peran) yang melindungi HPP bahan baku, gaji kru, dan saldo kas besar dari staf non-berwenang. | Kritis | As-Built |
| **BR-03** | Kasir harus dapat memproses transaksi Cafe, Carwash, dan Merchandise dalam satu keranjang gabungan (*Shared Cart*) dengan pembayaran tunai, non-tunai, split payment, maupun bon gantung (*Pending Bill*). | Kritis | As-Built |
| **BR-04** | Sistem harus menyediakan papan antrean carwash *real-time* dan pencetakan struk thermal 58mm/80mm instan tanpa watermark pihak ketiga. | Tinggi | As-Built |
| **BR-05** | Penjualan produk beresep dan jasa cuci harus memotong stok bahan baku secara otomatis berbasis BOM dan menghitung valuasi stok menggunakan *Moving Average Cost* (MAC). | Kritis | As-Built |
| **BR-06** | Setiap transaksi penjualan, pengadaan, pengeluaran, tukar uang, dan penarikan prive harus tercatat secara atomik ke buku besar berpasangan (*Double-Entry GL*) berstandar SAK EMKM. | Kritis | As-Built |
| **BR-07** | Pemilik usaha memerlukan rekonsiliasi saldo per kantong kas/bank serta kemampuan memverifikasi notifikasi mutasi email Bank Mandiri sebelum diposting ke kas resmi. | Tinggi | As-Built |
| **BR-08** | Sistem harus menghitung rekap komisi kru pencuci (solo/tim) dan potongan kasbon secara otomatis sesuai periode *cut-off* 16–15. | Tinggi | As-Built |
| **BR-09** | Sistem harus mencatat riwayat pelanggan berdasarkan plat nomor, segmentasi loyalitas (RFM), dan klaim *reward* yang aman dari penyalahgunaan transaksi belum lunas atau klaim ganda. | Sedang | As-Built |
| **BR-10** | Sistem harus mendukung monetisasi Skema B2 melalui pembayaran mandiri Midtrans Snap (webhook otomatis) serta aktivasi serial key oleh Owner/Founder. | Kritis | As-Built |
| **BR-11** | Pembatasan fitur antar-tier (`starter`, `pro`, `enterprise`) harus ditegakkan secara konsisten di database RPC dan dilengkapi UI upgrade gate di frontend. | Tinggi | As-Built (DB Gate `20261208000001` & `FeatureUpgradeGate.jsx` Aktif) |
| **BR-12** | Pemilik bisnis Enterprise memerlukan akses AI Studio internal serta API/MCP Gateway baca-saja (*Zero-PII*) untuk analisis bisnis oleh asisten AI eksternal. | Sedang | As-Built |
| **BR-13** | Aplikasi harus dapat dijalankan dalam mode Cloud Live (Supabase) maupun Local Offline Sandbox untuk demo, uji coba, dan ketahanan operasional. | Tinggi | As-Built |
| **BR-14** | Modul administratif platform (Founder Console) harus terisolasi secara fisik dari bundle klien publik untuk mencegah eksposur permukaan serangan. | Kritis | As-Built |

---

## 8. Batasan Ruang Lingkup (As-Built vs Roadmap)

| Kategori | Cakupan **In-Scope (As-Built Saat Ini)** | Cakupan **Out-of-Scope / Roadmap** |
| :--- | :--- | :--- |
| **Gating Lisensi** | Penegakan kuota cabang & user di DB (`fn_resolve_tier_profile`), lock expiry global (`LicenseExpiredLockout`), DB gate 13 fitur Skema B2 (`20261208000001`), & UI `FeatureUpgradeGate.jsx` (`App.jsx`, `Sidebar.jsx`, `Admin.jsx`, `Finance.jsx`, `HybridPOSPage.jsx`). | Penegakan otomatis limit 2 kantong kas/bank pada UI `Admin.jsx` (secara DB/UI lanjutan). |
| **Komunikasi Pelanggan** | Tautan manual WhatsApp (`wa.me`) dengan normalisasi `628xxx` & template spintax pada POS, Antrean, dan CRM. | Integrasi add-on berbayar **WAHA WhatsApp Gateway Bot** otomatis di latar belakang (`TODO-4.1`). |
| **Routing Multi-Tenant** | Pemilihan tenant via `AuthContext` (`activeTenant`), `TenantSwitcher`, dan parameter optional `tenantSlug` saat login staf. | Wildcard subdomain routing dinamis (`*.relaypos.com`) & halaman `/find-store` (`TODO-2.1`, `TODO-2.2`). |
| **Backup & Pemulihan** | Backup bawaan Supabase Pro, ekspor snapshot manual Founder Console, & workflow harian `.github/workflows/db-offsite-backup.yml` (AES-256 + R2/Artifact). | Aktivasi GitHub Secrets (`SUPABASE_BACKUP_DB_URL`, `BACKUP_ENCRYPTION_PASSPHRASE`) di repo produksi. |
| **Pengadaan & Pajak** | Pencatatan penerimaan barang (`barang_masuk`) ke stok + MAC; input pajak/diskon pada transaksi POS. | Alur berjenjang *Purchase Request → Purchase Order → Approval* multi-level; modul toggle pajak daerah otomatis (PB1/PPN) per item di Admin. |

---

## 9. Risiko Bisnis & Mitigasi

| Risiko | Dampak | Strategi Mitigasi |
| :--- | :---: | :--- |
| **Pembajakan / Penyalahgunaan Kunci Demo Publik** | Tinggi | 12 kunci demo publik diblokir permanen di `fn_activate_license_key`; kunci `is_test` hanya berlaku pada `is_test_tenant`; aktivasi menggunakan `FOR UPDATE` row lock. |
| **Manipulasi Harga / Diskon / Void oleh Staf** | Kritis | Nilai diskon/pajak bon pending dikunci di server (`PRICE_MODIFICATION_FORBIDDEN`), batas `biaya_inap` Kasir dibatasi Rp 500.000, void wajib alasan (`Zero Hard Delete`), dan jurnal `POSTED` bersifat *immutable*. |
| **Kegagalan Layanan Cloud / Internet Outlet** | Tinggi | Tersedia mesin lokal (`localDbEngine.js`) untuk demo & isolasi pengembangan, serta pencetakan struk langsung ke printer Bluetooth tanpa server eksternal. |
| **Ketergantungan Tunggal pada Supabase Cloud tanpa Backup Off-Site Otomatis** | Tinggi | Didokumentasikan secara eksplisit pada `14_DRP.md` sebagai risiko prioritas tinggi untuk segera dilengkapi dengan cron `pg_dump` off-site terenkripsi. |
