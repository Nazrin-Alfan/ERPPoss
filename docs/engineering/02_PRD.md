# 02. Product Requirement Document (PRD) — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-02-PRD` |
| **Produk** | RelayPOS (`jb-webapp`) |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |
| **Referensi Kode** | `src/App.jsx`, `src/pages/*`, `src/constants/roles.js`, `src/utils/businessCapabilities.js`, `src/utils/licenseHelpers.js` |

---

## 1. Ringkasan Produk

RelayPOS menyediakan **15 modul fungsional terintegrasi** yang melayani siklus operasional harian outlet (POS, Antrean, Gudang, Kasir), manajemen sumber daya dan keuangan (Finance, Akuntansi SAK EMKM, SDM/Komisi, CRM), tata kelola perusahaan (Admin Settings, Konsolidasi Multi-Cabang, AI Studio), hingga manajemen platform SaaS (Landing/Manual, Auth/Onboarding, Founder Console).

---

## 2. Peta Modul Fungsional & Rute Aplikasi

| # | Modul Produk | Rute (`src/App.jsx`) | Komponen Utama | Peran Default |
| :---: | :--- | :--- | :--- | :--- |
| 1 | **Landing Page & Katalog Harga** | `/`, `/welcome` | `LandingPage.jsx`, `PricingSection.jsx` | Publik (Belum Login) |
| 2 | **Panduan Pengguna Interaktif** | `/panduan`, `/manual` | `UserManualPage.jsx` | Publik / Semua Pengguna |
| 3 | **Autentikasi, OAuth & Pemulihan Sandi** | `/login`, `/forgot-password`, `/reset-password` | `Login.jsx`, `ForgotPassword.jsx`, `ResetPassword.jsx`, `OnboardingWizardModal.jsx` | Publik / Semua Pengguna |
| 4 | **Executive Cockpit Dashboard** | `/dashboard` | `Dashboard.jsx` | Super Admin, Owner, Admin Pusat, Admin |
| 5 | **All-in-One Hybrid POS (8-Tab)** | `/pos` | `CafePOS.jsx` → `POSDispatcher.jsx` → `HybridPOSPage.jsx` | Super Admin, Owner, Admin Pusat, Admin, Kasir |
| 6 | **Antrean Carwash & QC Estafet** | `/queue` | `CarwashQueue.jsx` | Super Admin, Owner, Admin Pusat, Admin, Kasir, Karyawan Cuci |
| 7 | **Multi-Gudang 3 Divisi** | `/gudang`, `/inventory` | `Gudang.jsx` | Super Admin, Owner, Admin Pusat, Admin, Kasir, Staff Kantor |
| 8 | **Keuangan & Bank Mandiri Inbox** | `/finance` | `Finance.jsx`, `BankMutationInboxTab.jsx`, `OwnerWithdrawalModal.jsx` | Super Admin, Owner, Admin Pusat, Admin |
| 9 | **Laporan Akuntansi SAK EMKM & GL** | `/reports` | `Reports.jsx`, `GeneralLedgerView.jsx` | Owner *(toggleable ON untuk Admin Pusat)* |
| 10 | **SDM, Payroll Komisi & Co-Owner** | `/karyawan` | `Karyawan.jsx`, `CoOwnerInviteCard.jsx` | Super Admin, Owner, Admin Pusat, Admin |
| 11 | **CRM & Program Loyalitas** | `/crm` | `CRM.jsx` | Super Admin, Owner, Admin Pusat, Admin *(mode `CARWASH`/`HYBRID`)* |
| 12 | **Master Admin, RBAC, Lisensi & API** | `/admin` | `Admin.jsx` (12 tab) | Super Admin, Owner, Admin Pusat |
| 13 | **Holding HQ Konsolidasi Multi-Cabang** | `/konsolidasi` | `ExecutiveLayout` + `Konsolidasi.jsx` | Super Admin, Owner |
| 14 | **AI Data & Prompt Studio** | `/ai-studio` | `AIStudio.jsx`, `ExecutivePromptStudio.jsx` | Super Admin, Owner, Admin Pusat, Admin |
| 15 | **Founder Mission Control & Dev DB** | `/founder`, `/super-admin`, `/database` | `FounderLayout` + `Founder.jsx`, `Database.jsx` | Super Admin *(hanya jika `VITE_ENABLE_FOUNDER_CONSOLE=true`)* |

---

## 3. Alur Pengguna Utama (*User Journeys*)

### 3.1 Alur Transaksi Estafet Hybrid, Drop-Off & Settlement

```mermaid
flowchart TD
    Start["Pelanggan Datang ke Outlet"] --> InputCW["Kasir Buka Tab Carwash: Input Plat, Model, Paket, Kru 1 dan 2"]
    InputCW --> ModeBayar{"Pilih Alur Pelanggan"}
    ModeBayar -- "Tunggu dan Pesan Cafe" --> SharedCart["Tambah Item Cafe dan Merchandise ke Shared Cart"]
    ModeBayar -- "Tinggal Kendaraan (Drop-Off)" --> HoldOrder["Simpan Status Pending (Open Bill)"]
    SharedCart --> PayChoice{"Lunas Sekarang atau Pending?"}
    PayChoice -- "Lunas Sekarang" --> ExecCheckout["Pilih CASH / QRIS / TRANSFER / SPLIT -> fn_execute_checkout"]
    PayChoice -- "Bayar Nanti" --> HoldOrder
    HoldOrder --> PrintOrder["Cetak Bukti Order Drop-Off (Thermal / WA)"]
    PrintOrder --> QueueWork["Papan Antrean (/queue): Pending -> Proses -> Checklist QC 4 Titik -> Selesai"]
    QueueWork --> NotifyWA["1-Klik Notifikasi WA Mobil Selesai"]
    NotifyWA --> SettleBill["Kasir Buka Tab Pending -> Tambah Biaya Inap (Opsional) -> fn_settle_pending_bill"]
    ExecCheckout --> PostGL["Stok Terpotong (BOM) + Cashflow + Jurnal GL Seimbang + Stamp Loyalty"]
    SettleBill --> PostGL
    PostGL --> PrintPaid["Cetak Bukti Bayar Lunas (Web Bluetooth ESC/POS 58mm/80mm)"]
```

### 3.2 Alur Aktivasi Lisensi & Pembayaran Mandiri Midtrans

```mermaid
flowchart TD
    NeedUpgrade["Owner Perlu Aktivasi / Upgrade Tier (Skema B2)"] --> ChooseMethod{"Pilih Metode"}
    ChooseMethod -- "Bayar Otomatis Online" --> SelectPlan["Pilih Paket (Starter / Pro / Enterprise) dan Siklus (1 / 3 / 12 Bln)"]
    SelectPlan --> CallSnap["Panggil Edge Function midtrans-license-checkout (create)"]
    CallSnap --> MidtransUI["Pelanggan Bayar via Midtrans Snap (QRIS / VA / Kartu)"]
    MidtransUI --> Webhook["Midtrans Kirim Webhook ke midtrans-license-webhook"]
    Webhook --> Fulfill["Verifikasi SHA-512 -> fn_fulfill_license_payment_order -> Update tenant_licenses"]
    ChooseMethod -- "Serial Key dari Sales" --> InputKey["Input Serial Key di LicenseManager / ActivateLicenseModal"]
    InputKey --> RpcKey["Panggil fn_activate_license_key"]
    RpcKey --> ActiveState["Lisensi Aktif: Kuota Cabang, Kuota User, dan Tanggal Berlaku Terbarui"]
    Fulfill --> ActiveState
```

---

## 4. User Stories & Acceptance Criteria

### US-01: Registrasi Owner, Google OAuth & Onboarding 3 Langkah
- **Sebagai** calon pemilik toko, **saya ingin** mendaftar dengan email/password atau Google OAuth dan langsung menyiapkan profil toko + printer + kasir pertama, **agar** toko saya siap beroperasi dalam hitungan menit.
- **Acceptance Criteria**:
  - **Given** pengguna belum terdaftar menekan "Lanjutkan dengan Google" pada mode daftar atau mengisi form registrasi Owner, **When** proses autentikasi berhasil dan wizard 3 langkah dikirim (`fn_complete_store_setup`), **Then** sistem membuat `tenants`, `branches` utama, `tenant_licenses` trial 30 hari, `chart_of_accounts` default, `pos_balances` awal, dan menandai `onboarding_completed = true`.
  - **Given** pengguna menekan Google login pada mode *Login* biasa dengan akun Google yang belum terdaftar sebagai tenant/undangan co-owner, **When** `fn_complete_google_oauth_flow` berjalan dalam mode intent login, **Then** akses ditolak dan user yatim (*orphan auth user*) dibersihkan agar tidak menciptakan tenant kosong tak disengaja.

### US-02: Login Kasir & Staf dengan Tenant Slug & Proteksi Sesi
- **Sebagai** kasir atau staf cabang, **saya ingin** masuk menggunakan username/email dan password/PIN tanpa akun Google, **agar** saya langsung masuk ke ruang kerja cabang saya.
- **Acceptance Criteria**:
  - **Given** staf mengetik username atau email beserta `tenantSlug` opsional, **When** `fn_resolve_login_email` mencocokkan akun aktif (`is_active = true`), **Then** sesi autentikasi dimulai, `AuthContext` menyinkronkan aktor, dan kasir diarahkan ke `/pos` sedangkan karyawan cuci diarahkan ke `/queue`.
  - **Given** pengguna tidak beraktivitas selama 2 jam berturut-turut, **When** timer idle 2 jam tercapai, **Then** sistem otomatis melakukan logout demi keamanan meja kasir.

### US-03: Checkout POS Terpadu, Split Payment, Open Bill & Void
- **Sebagai** kasir, **saya ingin** menggabungkan item cafe, layanan cuci mobil, dan merchandise dalam satu transaksi, memecah pembayaran, menunda tagihan (*Open Bill*), atau membatalkan struk (*Void*) dengan alasan resmi, **agar** transaksi lapangan yang dinamis tercatat akurat.
- **Acceptance Criteria**:
  - **Given** keranjang berisi item F&B dan Carwash, **When** kasir memilih metode `SPLIT` dengan komposisi `CASH` + `QRIS` + `TRANSFER`, **Then** sistem memvalidasi total pembayaran pas (menolak overpay `SPLIT`), memanggil `fn_execute_checkout`, memotong stok bahan baku sesuai BOM Cafe & Carwash, mencatat `cashflow`, dan memposting jurnal double-entry seimbang.
  - **Given** struk berstatus `Pending`, **When** kasir melunasi lewat `fn_settle_pending_bill` dan menambahkan biaya inap, **Then** sistem memakai nilai diskon/pajak asli yang tersimpan di server, memvalidasi batas biaya inap (maks Rp 500.000 untuk Kasir), dan membukukan biaya inap ke akun pendapatan carwash/layanan (bukan cafe).
  - **Given** kasir membatalkan struk lewat `VoidReasonModal`, **When** `fn_void_or_cancel_receipt` dijalankan, **Then** record tidak dihapus permanen (*Zero Hard Delete*), status menjadi `Batal`, stok bahan baku dipulihkan, poin loyalitas dari struk tersebut dibatalkan, dan jurnal pembalik diterbitkan.

### US-04: Tutup Shift Kasir & Tukar Uang Kas–Bank
- **Sebagai** kasir di akhir shift, **saya ingin** melakukan rekap kas laci terbuka (*Shift Closing*) dan mencatat tukar uang tunai ke QRIS/bank, **agar** selisih uang fisik dan laporan ke Owner transparan.
- **Acceptance Criteria**:
  - **Given** kasir membuka modal tutup shift, **When** sistem memanggil `fn_get_cashier_shift_preview` berdasarkan tanggal WIB (`Asia/Jakarta`), **Then** tampil modal awal, penjualan tunai, penjualan digital, pengeluaran kasir, tukar uang keluar, dan ekspektasi kas laci.
  - **Given** kasir menginput `kas_fisik` dan mengonfirmasi tutup shift, **When** `fn_close_cashier_shift` berhasil, **Then** rekap tersimpan permanen di `cashier_shift_closings` dan tersedia tombol kirim ringkasan via `wa.me` ke Owner.

### US-05: Papan Antrean Carwash & Checklist QC 4 Titik
- **Sebagai** operator cuci / kasir, **saya ingin** memantau antrean kendaraan secara *real-time* (Kanban & List) dan menyelesaikan checklist kualitas, **agar** mobil tidak terlewat dan pelanggan segera mendapat notifikasi.
- **Acceptance Criteria**:
  - **Given** struk carwash baru masuk, **When** antrean diperbarui di `/queue`, **Then** perubahan tersinkronisasi melalui channel Supabase Realtime terfilter `tenant_id` (debounced 250ms), mendukung prioritas `TUNGGU` vs `TINGGAL`, modal QC 4 titik (`bodyClean`, `interiorVacuum`, `glassClear`, `tireShine`), serta tombol kirim WA siap ambil.

### US-06: Manajemen Multi-Gudang 3 Divisi, Resep BOM & Perlindungan HPP
- **Sebagai** Owner/Admin/Staff Kantor, **saya ingin** mengelola stok Gudang Cafe, Carwash, dan Merchandise lengkap dengan konversi satuan, restock, dan opname, **sementara** Kasir hanya dapat memantau sisa stok.
- **Acceptance Criteria**:
  - **Given** pengguna berperan Owner/Admin/Staff Kantor membuka `/gudang`, **When** melakukan restock (`barang_masuk`), **Then** sistem menghitung ulang `harga_beli` menggunakan rumus *Moving Average Cost* (MAC) dan memposting jurnal persediaan.
  - **Given** pengguna berperan `Kasir` membuka `/gudang` atau tab Stok Gudang di `/pos`, **When** data stok dimuat, **Then** sistem memanggil RPC `fn_get_pos_inventory_stock()` yang menyembunyikan kolom HPP/`harga_beli` dan menonaktifkan aksi ubah/hapus.

### US-07: Keuangan Operasional, Tarik Prive & Inbox Mutasi Email Bank Mandiri
- **Sebagai** Owner atau Admin keuangan, **saya ingin** mencatat mutasi kas/bank per kantong, menarik prive pemilik, dan merekonsiliasi notifikasi email Bank Mandiri secara terverifikasi sebelum masuk buku kas resmi.
- **Acceptance Criteria**:
  - **Given** notifikasi email Bank Mandiri masuk melalui Edge Function `bank-email-sync`, **When** `fn_ingest_mandiri_normalized_tx` memproses payload, **Then** sistem melakukan deduplikasi 3 lapis, mencocokkan 4 digit terakhir rekening (`account_last4`) ke kantong `pos_balances`, dan menyimpannya sebagai draft (`READY` atau `NEEDS_REVIEW`) di `BankMutationInboxTab`.
  - **Given** Owner meninjau draft dan menekan Posting, **When** `fn_post_bank_transaction_draft` dijalankan dengan optimistic lock (`version`), **Then** mutasi masuk ke `cashflow` dan `journal_entries` tanpa duplikasi.

### US-08: Laporan Akuntansi SAK EMKM & Interactive Two-Way Drilldown
- **Sebagai** Owner, **saya ingin** melihat Neraca Saldo, Laporan Laba Rugi, dan Neraca Keuangan yang selalu seimbang serta mengklik baris akun untuk memeriksa atau mengoreksi transaksi pembentuknya.
- **Acceptance Criteria**:
  - **Given** Owner membuka `/reports` dalam mode General Ledger, **When** akun diklik (`ledger_drilldown`), **Then** tampil mutasi kronologis dengan saldo berjalan; Owner dapat mencatat, mengedit, atau menghapus transaksi manual (`fn_record_manual_cashflow`/`fn_mutate_manual_cashflow`) yang otomatis membalik jurnal lama (`_fn_reverse_unreversed_journals`) dan menulis jurnal baru.

### US-09: Penggajian Komisi Kru Cuci, Kasbon & Undangan Co-Owner
- **Sebagai** Owner/Admin, **saya ingin** menghitung upah komisi kru (cut-off tanggal 16–15) otomatis dipotong kasbon serta mengundang rekan pemilik (Co-Owner) via Gmail.
- **Acceptance Criteria**:
  - **Given** Owner membuka `/karyawan` tab `wages` dengan periode cut-off, **When** komisi dihitung dan dibayarkan, **Then** sistem memotong kasbon terkait dan mencatat beban gaji ke kas/jurnal.
  - **Given** Owner mengirim undangan ke email Co-Owner lewat `CoOwnerInviteCard`, **When** penerima masuk lewat Google OAuth dengan email terverifikasi (`email_confirmed_at IS NOT NULL`), **Then** `fn_claim_pending_co_owner_invitations` otomatis memberi peran `Owner` pada tenant terkait.

### US-10: CRM Pelanggan & Klaim Reward Atomik
- **Sebagai** kasir atau manajer outlet, **saya ingin** mencari pelanggan berdasarkan plat nomor, melihat segmen loyalitas (VIP, Loyal, Need Attention, At Risk, New), dan menukarkan reward cuci gratis secara aman.
- **Acceptance Criteria**:
  - **Given** pelanggan memiliki stamp cukup dari struk **lunas unik** (`status_bayar IN ('Selesai', 'Lunas')`), **When** kasir mengeksekusi penukaran reward (`redeem_customer_reward`), **Then** database mengunci plat dengan `pg_advisory_xact_lock`, mencegah klaim ganda melalui `request_key` & `entitlement_seq`, dan menolak struk `Pending` atau `Batal`.

### US-11: Pengaturan Toko, Dynamic Role Overrides & API/MCP Gateway
- **Sebagai** Owner, **saya ingin** mengatur katalog, kantong kas/bank, kustomisasi struk 58mm/80mm, menyesuaikan izin peran staf, serta mengelola API Key untuk integrasi AI eksternal.
- **Acceptance Criteria**:
  - **Given** Owner berada di `/admin` tab `role-access`, **When** mengubah toggle pada salah satu dari 10 switch di `CONFIGURABLE_ROLE_SWITCHES`, **Then** sistem memvalidasi hak Enterprise `custom_roles` di DB (`fn_update_tenant_role_overrides`) dan batas keras keamanan (misal `Kasir` tidak pernah bisa mengakses `CAN_VIEW_REPORTS` atau `CAN_MANAGE_STORE_SETTINGS`).
  - **Given** Owner Enterprise membuat API key di tab `api-keys`, **When** `fn_create_tenant_api_key` berjalan, **Then** kunci `rpos_live_...` hanya ditampilkan 1 kali saat pembuatan dan yang disimpan di database hanyalah hash SHA-256.

### US-12: Konsolidasi Holding HQ, AI Studio & Founder Console
- **Sebagai** Owner multi-cabang, **saya ingin** membandingkan omzet dan kontribusi antar-outlet di `/konsolidasi` serta menghasilkan prompt analisis bisnis bebas PII di `/ai-studio`.
- **Sebagai** Solo Founder, **saya ingin** memantau MRR platform, mengelola status/lisensi tenant, membaca `beta_feedback`, dan menginspeksi data di `/founder` yang terisolasi dari build klien.
- **Acceptance Criteria**:
  - **Given** build klien publik dikompilasi dengan `VITE_ENABLE_FOUNDER_CONSOLE=false`, **When** pengguna mengakses `/founder` atau `/database`, **Then** komponen halaman Founder tidak dibundel ke aplikasi klien.

---

## 5. Matriks Kapabilitas per Mode Bisnis (`businessCapabilities.js`)

| Kapabilitas / Modul | `CAFE` | `CARWASH` | `HYBRID` |
| :--- | :---: | :---: | :---: |
| Katalog Menu F&B & Resep BOM (`hasCafe`, `hasRecipeBOM`) | ✅ | ❌ | ✅ |
| Pendaftaran Plat, Paket Cuci & Komisi Kru (`hasCarwash`, `hasCrewCommission`) | ❌ | ✅ | ✅ |
| Antrean Carwash Real-Time `/queue` (`hasQueue`) | ❌ | ✅ | ✅ |
| CRM & Loyalitas Kendaraan `/crm` (`hasCRM`) | ❌ | ✅ | ✅ |
| Gudang Cafe (`hasCafeWarehouse`) | ✅ | ❌ | ✅ |
| Gudang Carwash (`hasCarwashWarehouse`) | ❌ | ✅ | ✅ |
| Merchandise Retail & Gudang Retail (`hasMerchandise`, `hasRetailWarehouse`) | ✅ | ✅ | ✅ |
| Keuangan, Double-Entry GL SAK EMKM & Multi-Gudang | ✅ | ✅ | ✅ |

---

## 6. Matriks Hak Akses RBAC (7 Peran & 10 Switch Dinamis)

### 6.1 Matriks Default `ROLE_PERMISSIONS` (`src/constants/roles.js`)

| Izin (`PERMISSIONS`) | Super Admin | Owner | Admin Pusat | Admin Cabang | Kasir | Staff Kantor | Karyawan Cuci |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `CAN_MANAGE_TENANTS` (`/founder`, `/database`) | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `CAN_VIEW_CONSOLIDATION` (`/konsolidasi`) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `CAN_VIEW_EXECUTIVE_DASHBOARD` (`/dashboard`, `/ai-studio`) | ✅ | ✅ | ✅ | ✅ *(toggle)* | ❌ | ❌ | ❌ |
| `CAN_MANAGE_STORE_SETTINGS` (`/admin` settings) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `CAN_MANAGE_API_KEYS` | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `CAN_MANAGE_CATALOG` (`/admin` katalog) | ✅ | ✅ | ✅ | ❌ *(toggle)* | ❌ | ❌ | ❌ |
| `CAN_VIEW_REPORTS` (`/reports` SAK EMKM) | ❌ | ✅ | ❌ *(toggle)* | ❌ | ❌ | ❌ | ❌ |
| `CAN_VIEW_FINANCE` (`/finance`) | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ *(toggle)* | ❌ |
| `CAN_MANAGE_STAFF` (`/karyawan`) | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| `CAN_ACCESS_CRM` (`/crm`) | ✅ | ✅ | ✅ | ✅ *(toggle)* | ❌ *(toggle)* | ❌ | ❌ |
| `CAN_ACCESS_POS` (`/pos`) | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ |
| `CAN_ACCESS_QUEUE` (`/queue`) | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| `CAN_VIEW_INVENTORY_STOCK` (`/gudang`) | ✅ | ✅ | ✅ | ✅ | ✅ *(toggle)* | ✅ | ❌ |

> **Catatan Konfigurasi Dinamis (`CONFIGURABLE_ROLE_SWITCHES`)**: Terdapat tepat 10 izin yang dapat diubah oleh Owner per-tenant melalui `tenants.role_overrides` (dibatasi gate Enterprise `custom_roles` pada RPC `fn_update_tenant_role_overrides`): `Admin Pusat` (`CAN_VIEW_REPORTS`), `Admin` (`CAN_VIEW_EXECUTIVE_DASHBOARD`, `CAN_ACCESS_CRM`, `CAN_MANAGE_CATALOG`, `CAN_MANAGE_DISCOUNTS`, `CAN_MANAGE_CATEGORIES`), `Kasir` (`CAN_ACCESS_CRM`, `CAN_VIEW_INVENTORY_STOCK`, `CAN_CREATE_EXPENSE`), dan `Staff Kantor` (`CAN_VIEW_FINANCE`).

---

## 7. Matriks Gating Skema B2: Status As-Built vs Roadmap

| Fitur / Batasan Skema B2 | `starter` | `pro` / `trial` | `enterprise` | Status Implementasi Saat Ini |
| :--- | :---: | :---: | :---: | :--- |
| Kuota `max_branches` / `max_users` | 1 / 3 | 1 / 15 | 3 / 50 | **As-Built** (Ditegakkan trigger DB `trg_enforce_tenant_*_limit` & `fn_resolve_tier_profile`) |
| Harga Checkout Midtrans (`1/3/12` bln) | 79k / 207k / 720k | 199k / 537k / 1.788k | 399k / 1.047k / 3.588k | **As-Built** (`licenseHelpers.js` & `midtrans-license-checkout`) |
| API & MCP Gateway (`api_gateway`) | ❌ | ❌ | ✅ | **As-Built** (Ditegakkan DB RPC `fn_create_tenant_api_key` & `fn_api_query_tenant_data`) |
| Custom Role Overrides (`custom_roles`) | ❌ | ❌ | ✅ | **As-Built** (Ditegakkan DB RPC `fn_update_tenant_role_overrides`) |
| Gating UI & DB Fitur Skema B2 (`FeatureUpgradeGate.jsx`, `licenseHelpers.js`, `20261208000001_skema_b2_feature_gates.sql`) | ❌ *(kecuali `pos`, `inventory`)* | ✅ *(kecuali 5 fitur Enterprise)* | ✅ | **As-Built** (`ProtectedRoute`, `Sidebar`, `Admin`, `Finance`, `HybridPOSPage`, `AuthContext` + DB Triggers/RPC) |
