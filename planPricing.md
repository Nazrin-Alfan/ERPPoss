# 📋 PLAN PRICING: Implementasi Paket Lisensi Skema B2 & Feature Gating RelayPOS

**Status:** Menunggu Persetujuan User (*Approval Gate*)  
**Agen Perancang:** `👑 [@Lead_Orchestrator]` + `📐 [@ERP_Architect]`  
**Target Sistem:** RelayPOS WebApp (`./src/`) & Supabase PostgreSQL (`./supabase/migrations/`)  
**Tanggal Penyusunan:** 5 Desember 2026  

---

## 1. Tujuan, Paket Tarif Final (Skema B2) & Asumsi Ekonomi

Menyelaraskan seluruh konfigurasi tarif, kuota, UI penawaran, konsol Founder/SuperAdmin, serta penegakan *feature gating* di aplikasi RelayPOS ke paket resmi **Skema B2** *(fokus 100% fitur eksisting tanpa WAHA VPS)*:

| Paket | Kode Tier | Kuota Keras (`max_branches` / `max_users`) | Mode Bisnis | Bulanan | 3 Bulanan | **Tahunan (Utama)** |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **STARTER** | `starter` | **1 Cabang** · **3 User** | Pilih 1 (`CAFE` *atau* `CARWASH`) | Rp 79.000/bln | Rp 207.000 *(Rp 69rb/bln)* | **Rp 720.000/thn** *(**Rp 60.000/bln**)* |
| **PRO** ⭐ | `pro` | **1 Cabang** · **15 User** | Semua termasuk **`HYBRID`** | Rp 199.000/bln | Rp 537.000 *(Rp 179rb/bln)* | **Rp 1.788.000/thn** *(**Rp 149.000/bln**)* |
| **ENTERPRISE** | `enterprise` | **3 Cabang** *(+Rp 99rb/cabang/bln · +Rp 990rb/cabang/thn)* · **50 User** | Semua termasuk **`HYBRID`** | Rp 399.000/bln | Rp 1.047.000 *(Rp 349rb/bln)* | **Rp 3.588.000/thn** *(**Rp 299.000/bln**)* |

> **Masa Uji Coba:** Beta Trial **30 Hari** (`trial` / `TRIAL_30D`) tetap memperoleh kapabilitas setara **PRO** (`1 Cabang`, `15 User`, fitur Hybrid + ERP lengkap) selama masa uji coba agar calon klien dapat mengevaluasi seluruh sistem sebelum memilih tier berbayar, diikuti **Grace Period 7 Hari**.

### Ringkasan Baseline Biaya & BEP *(Kurs Acuan `Rp 18.300 / USD`)*
- **Infrastruktur Inti (Cloudflare Pages Rp 0 + Supabase Pro USD 25 = Rp 457,5rb + Domain ~Rp 22,5rb):** **~Rp 480.000/bln** (`~Rp 5,76 jt/thn`). BEP = **5 tenant campuran** (mix 50% Starter : 40% Pro : 10% Enterprise, ARPU `Rp 119.500/bln`), atau **4 tenant Pro**, atau **8 tenant Starter**.
- **Jika Kelak Menambah Agentic AI Kualitas Optimal (Server Guardian `GPT-5-mini`/`Claude Sonnet 5` + Marketing `Claude Haiku 5.5`/`Claude Sonnet 5` + CF Workers/n8n + Search API):** Total beban menjadi **~Rp 830.000/bln** (Ramping) s.d. **~Rp 1.050.000/bln** (Aktif Penuh). BEP = **7–9 tenant campuran**, atau **6–8 tenant Pro**.

---

## 2. Matriks Feature Gating (`features` JSONB & `licenseCapabilities.js`)

Membuat modul terpusat `./src/utils/licenseCapabilities.js` dengan fungsi `normalizeTierCode()` dan `getLicenseCapabilities(licenseData)` yang tetap kompatibel mundur dengan tier lama (`BASIC_ANNUAL`/`basic` → `starter`, `PRO_ANNUAL`/`pro` → `pro`, `ENTERPRISE`/`ENTERPRISE_FOUNDER`/`enterprise` → `enterprise`, `trial`/`TRIAL_30D`/`DEMO_TRIAL` → `pro` sementara masa trial aktif).

| Capability Key | `starter` | `pro` / `trial` | `enterprise` | Target File / Modul Terdampak |
| :--- | :---: | :---: | :---: | :--- |
| `allowHybridMode` | `false` | `true` | `true` | [`OnboardingWizardModal.jsx`](./src/components/auth/OnboardingWizardModal.jsx), [`Admin.jsx`](./src/pages/Admin.jsx), [`AuthContext.jsx`](./src/context/AuthContext.jsx) |
| `maxPockets` | `2` | `unlimited` | `unlimited` | [`Admin.jsx`](./src/pages/Admin.jsx) (tab Master Akun Kas/Bank) |
| `allowSplitPayment` | `false` | `true` | `true` | [`HybridPOSPage.jsx`](./src/pages/pos/HybridPOSPage.jsx) |
| `allowOpenBill` | `false` | `true` | `true` | [`HybridPOSPage.jsx`](./src/pages/pos/HybridPOSPage.jsx) |
| `allowVoidWithRestore` | `false` *(void sederhana)* | `true` | `true` | [`HybridPOSPage.jsx`](./src/pages/pos/HybridPOSPage.jsx), [`VoidReasonModal.jsx`](./src/components/pos/VoidReasonModal.jsx) |
| `allowMultiWarehouseBomHpp` | `false` *(stok unit manual)* | `true` | `true` | [`Gudang.jsx`](./src/pages/Gudang.jsx), [`MenuHppCalculator.jsx`](./src/components/admin/MenuHppCalculator.jsx), [`Admin.jsx`](./src/pages/Admin.jsx) |
| `allowOwnerPrive` | `false` | `true` | `true` | [`Finance.jsx`](./src/pages/Finance.jsx), [`OwnerWithdrawalModal.jsx`](./src/components/finance/OwnerWithdrawalModal.jsx) |
| `allowAccountingEmkm` | `false` | `true` | `true` | [`App.jsx`](./src/App.jsx) (`/reports`), [`Sidebar.jsx`](./src/components/Sidebar.jsx), [`Reports.jsx`](./src/pages/Reports.jsx) |
| `allowFullPayrollCommission` | `false` *(rekap tugas cuci dasar)* | `true` | `true` | [`Karyawan.jsx`](./src/pages/Karyawan.jsx), [`CrewDailyCommissionModal.jsx`](./src/components/pos/CrewDailyCommissionModal.jsx) |
| `allowCRM` | `false` | `true` | `true` | [`App.jsx`](./src/App.jsx) (`/crm`), [`Sidebar.jsx`](./src/components/Sidebar.jsx), [`CRM.jsx`](./src/pages/CRM.jsx), [`CustomerLoyaltyBanner.jsx`](./src/components/pos/CustomerLoyaltyBanner.jsx) |
| `allowMultiBranchConsolidation` | `false` | `false` | `true` | [`App.jsx`](./src/App.jsx) (`/konsolidasi`), [`TenantSwitcher.jsx`](./src/components/TenantSwitcher.jsx), [`CoOwnerInviteCard.jsx`](./src/components/karyawan/CoOwnerInviteCard.jsx) |
| `allowBankEmailSync` | `false` | `false` | `true` | [`Admin.jsx`](./src/pages/Admin.jsx), [`BankEmailBindingModal.jsx`](./src/components/admin/BankEmailBindingModal.jsx), [`Finance.jsx`](./src/pages/Finance.jsx) (`BankMutationInboxTab`) |
| `allowAIStudio` | `false` | `false` | `true` | [`App.jsx`](./src/App.jsx) (`/ai-studio`), [`Sidebar.jsx`](./src/components/Sidebar.jsx), [`AIStudio.jsx`](./src/pages/AIStudio.jsx) |
| `allowApiGateway` | `false` | `false` | `true` | [`Admin.jsx`](./src/pages/Admin.jsx) (`api-keys`), [`TenantApiKeyManager.jsx`](./src/components/admin/TenantApiKeyManager.jsx) |
| `allowCustomRoleOverrides` | `false` | `false` | `true` | [`Admin.jsx`](./src/pages/Admin.jsx) (`role-access`), [`RoleAccessManager.jsx`](./src/components/admin/RoleAccessManager.jsx) |

> **Penanganan Downgrade Trial (`HYBRID`) ke `STARTER`:** Jika tenant yang sedang dalam mode `HYBRID` mengaktifkan kunci `starter`, UI di [`Admin.jsx`](./src/pages/Admin.jsx) dan [`CafePOS.jsx`](./src/pages/CafePOS.jsx) menampilkan prompt pemilihan 1 mode operasional aktif (`CAFE` atau `CARWASH`) serta opsi upgrade ke `PRO` tanpa menghapus data historis.

---

## 3. Rincian Perubahan per Lapisan

### A. Lapisan Database & Server Enforcement (`./supabase/migrations/`)
1. **Migrasi Baru `supabase/migrations/20261205000001_skema_b2_tier_quotas_and_gating.sql`:**
   - Fungsi utilitas `public.fn_resolve_tier_profile(p_tier TEXT)` yang memetakan:
     - `starter` (`basic` / `basic_annual`) → `max_branches = 1`, `max_users = 3`, `features` JSONB Starter.
     - `pro` (`pro_annual`) → `max_branches = 1`, `max_users = 15`, `features` JSONB Pro.
     - `enterprise` (`enterprise_annual`) → `max_branches = 3`, `max_users = 50`, `features` JSONB Enterprise.
     - `trial` (`trial_30d`) → `max_branches = 1`, `max_users = 15`, `features` JSONB Pro + `{"trial": true}`.
   - Perbarui `fn_admin_generate_license_key` agar mendukung durasi `30` (1 bln), `90` (3 bln), `365` (1 thn) hari serta mengisi default kuota & `features` sesuai tier jika parameter opsional tidak diisi.
   - Perbarui `fn_activate_license_key` agar saat aktivasi kunci mengisi `plan`, `tier`, `max_branches`, `max_users`, dan `features` dari `fn_resolve_tier_profile`.
   - Perbarui `fn_founder_create_tenant` agar berhenti meng-hardcode `max_branches = 5, max_users = 15` dan memakai `fn_resolve_tier_profile(v_plan)`.
   - Tambahkan penegakan server-side untuk kapabilitas Enterprise di RPC sensitif:
     - `fn_create_tenant_api_key`: tolak dengan `FEATURE_REQUIRES_ENTERPRISE` bila tier tenant bukan `enterprise`.
     - `fn_get_owner_consolidated_summary`: wajibkan minimal 1 tenant aktif berlisensi `enterprise` (atau `Super Admin`) untuk akses konsolidasi multi-outlet.
     - `fn_create_owner_additional_store`: izinkan tambah outlet cabang baru hanya jika tenant aktif bertier `enterprise` (atau `Super Admin`).
     - Trigger/guard pada `tenants.business_type = 'HYBRID'` saat `tier = 'starter'`.

### B. Lapisan Konstanta, Helper & Service (`./src/`)
1. **`./src/utils/licenseCapabilities.js` (Baru):** Sumber kebenaran aturan kapabilitas fitur & kuota per tier.
2. **[`./src/utils/licenseHelpers.js`](./src/utils/licenseHelpers.js):**
   - Definisikan `LICENSE_TIERS` resmi Skema B2 (`STARTER`, `PRO`, `ENTERPRISE` dengan variasi siklus `1`, `3`, `12` bulan: `79k/207k/720k`, `199k/537k/1.788k`, `399k/1.047k/3.588k`) serta alias kompatibilitas untuk kode legacy `BASIC_ANNUAL` & `PRO_ANNUAL`.
   - Perbarui `buildWhatsAppRenewalLink` agar menyertakan pilihan siklus (`1 Bulan` / `3 Bulan` / `12 Bulan`) dan harga yang akurat.
3. **[`./src/utils/promoHelpers.js`](./src/utils/promoHelpers.js):**
   - Selaraskan `PRICING_TIERS` (`starter`, `pro`, `enterprise` + alias `ultimate` bila perlu untuk kompatibilitas) ke Skema B2:
     - `starter`: `monthlyPrice: 79000`, `quarterlyPrice: 207000`, `annualMonthlyPrice: 60000`, `annualTotalPrice: 720000`.
     - `pro`: `monthlyPrice: 199000`, `quarterlyPrice: 537000`, `annualMonthlyPrice: 149000`, `annualTotalPrice: 1788000`.
     - `enterprise`: `monthlyPrice: 399000`, `quarterlyPrice: 1047000`, `annualMonthlyPrice: 299000`, `annualTotalPrice: 3588000`.
4. **[`./src/constants/erpConfig.js`](./src/constants/erpConfig.js) & [`./src/utils/superAdminHelpers.js`](./src/utils/superAdminHelpers.js):**
   - Perbarui `standardAnnualPrice = 1788000` (Pro Tahunan) dan `generateSerialLicenseKey` untuk prefix `STA`, `PRO`, `ENT` serta `createCleanTenantPayload` agar kuota cabang & user mengikuti tier (`1/3`, `1/15`, `3/50`).
5. **[`./src/context/AuthContext.jsx`](./src/context/AuthContext.jsx):**
   - Ekspos `licenseCapabilities` dari `getLicenseCapabilities(tenantLicense)` di `AuthContext.Provider` dan perbaiki fallback lokal `activateLicenseKey` agar membaca prefix `STA`/`PRO`/`ENT` secara dinamis.

### C. Lapisan UI, Navigasi, Upgrade Gate & Landing Page (`./src/pages/`, `./src/components/`)
1. **Komponen `TierUpgradeGate` (`./src/components/auth/TierUpgradeGate.jsx` - Baru):**
   - Tampilan profesional berbasis token UI resmi (tanpa AI slop) ketika rute/tab/modal dikunci oleh tier: menjelaskan fitur yang terkunci, paket minimum yang dibutuhkan (`PRO` / `ENTERPRISE`), serta tombol langsung **Aktivasi Serial Key** atau **Upgrade via WhatsApp**.
2. **Route & Sidebar Enforcement:**
   - [`./src/App.jsx`](./src/App.jsx): Tambah properti `requiredLicenseFeature` pada `ProtectedRoute` untuk `/reports` (`allowAccountingEmkm`), `/crm` (`allowCRM`), `/ai-studio` (`allowAIStudio`), dan `/konsolidasi` (`allowMultiBranchConsolidation`).
   - [`./src/components/Sidebar.jsx`](./src/components/Sidebar.jsx): Tampilkan penanda `PRO` / `ENT` atau sembunyikan/kunci navigasi sesuai `licenseCapabilities` (dengan tetap mengizinkan Owner melihat ajakan upgrade yang informatif, sementara staf/kasir langsung tersembunyi rapi).
3. **Feature-Level Gating di Halaman Operasional:**
   - [`./src/pages/pos/HybridPOSPage.jsx`](./src/pages/pos/HybridPOSPage.jsx): Nonaktifkan tombol **Split Payment**, **Open Bill / Pending**, dan **Loyalty Banner** pada tier `starter` (tampilkan badge paket `PRO`).
   - [`./src/pages/Gudang.jsx`](./src/pages/Gudang.jsx): Pada `starter`, tampilkan pengelolaan stok barang manual tanpa modul kalkulasi HPP/BOM otomatis & sinkronisasi resep.
   - [`./src/pages/Finance.jsx`](./src/pages/Finance.jsx): Kunci `OwnerWithdrawalModal` (Prive) & `BankMutationInboxTab` sesuai tier (`PRO` / `ENTERPRISE`).
   - [`./src/pages/Karyawan.jsx`](./src/pages/Karyawan.jsx): Pada `starter`, tampilkan pengelolaan staf (maks 3 user) & rekap tugas dasar; kunci kalkulasi komisi bertingkat/tim 50:50, kasbon, & `CrewDailyCommissionModal` (`PRO`).
   - [`./src/pages/Admin.jsx`](./src/pages/Admin.jsx): Kunci tab `hpp` (`MenuHppCalculator`), tab `role-access` (`RoleAccessManager`), tab `api-keys` (`TenantApiKeyManager`), modal `BankEmailBindingModal`, batas maks 2 kantong kas/bank pada `starter`, serta opsi `HYBRID` pada `starter`.
4. **Manajemen Lisensi, Console Founder & Landing Page:**
   - [`./src/components/admin/LicenseManager.jsx`](./src/components/admin/LicenseManager.jsx), [`./src/components/auth/ActivateLicenseModal.jsx`](./src/components/auth/ActivateLicenseModal.jsx), & [`./src/components/auth/LicenseExpiredLockout.jsx`](./src/components/auth/LicenseExpiredLockout.jsx): Tampilkan pemilih paket (`Starter`, `Pro`, `Enterprise`) + siklus (`1 Bulan`, `3 Bulan`, `1 Tahun`) agar Owner bisa langsung pesan via WhatsApp sesuai paket & siklus yang diinginkan.
   - [`./src/pages/Founder.jsx`](./src/pages/Founder.jsx) & [`./src/pages/SuperAdmin.jsx`](./src/pages/SuperAdmin.jsx): Dropdown tier resmi (`starter`, `pro`, `enterprise`), durasi (`1 / 3 / 12` bulan), & kalkulasi estimasi MRR/ARR yang akurat terhadap Skema B2.
   - [`./src/pages/LandingPage.jsx`](./src/pages/LandingPage.jsx): Tambah section **Paket & Harga (`#harga`)** dengan toggle siklus (`Tahunan` · `3 Bulanan` · `Bulanan`), 3 kartu paket Skema B2, perbandingan fitur ringkas, transparansi harga *"Mulai Rp 60.000/bln (ditagih tahunan Rp 720.000 · bulanan Rp 79.000)"*, dan link `#harga` di navbar.
5. **Cloudflare Pages Production Headers:**
   - Tambahkan `./public/_headers` dan `./public/_redirects` yang mengekspor kebijakan keamanan CSP/HSTS/X-Frame-Options & SPA fallback rewrite dari `vercel.json` agar langsung aktif di Cloudflare Pages.

---

## 4. Rencana Pengujian TDD & Verifikasi Kualitas

1. **Fase TDD (*RED* -> *GREEN*):**
   - Buat unit test baru `./src/utils/__tests__/licenseCapabilities.test.js` (uji matriks fitur `starter` vs `pro` vs `enterprise` vs `trial`, fallback legacy key, dan downgrade guard).
   - Perbarui unit & integrasi test terdampak:
     - [`./src/utils/__tests__/licenseHelpers.test.js`](./src/utils/__tests__/licenseHelpers.test.js)
     - [`./src/utils/__tests__/promoHelpers.test.js`](./src/utils/__tests__/promoHelpers.test.js)
     - [`./src/utils/__tests__/superAdminHelpers.test.js`](./src/utils/__tests__/superAdminHelpers.test.js)
     - [`./src/services/__tests__/e2eIntegration.test.js`](./src/services/__tests__/e2eIntegration.test.js)
     - [`./src/services/__tests__/tenantOnboardingAndIsolation.test.js`](./src/services/__tests__/tenantOnboardingAndIsolation.test.js)
     - [`./src/services/__tests__/licenseIntegration.test.js`](./src/services/__tests__/licenseIntegration.test.js)
   - Perbarui/tambah test komponen SSR untuk `TierUpgradeGate`, `LandingPage` (pricing section), `LicenseManager`, dan `ProtectedRoute` tier gating.
   - Periksa dan pertahankan kepatuhan kontrak di [`./src/constants/pageFieldContracts.js`](./src/constants/pageFieldContracts.js) bila ada tab/handler baru.
2. **Audit Akhir (Zero Tolerance):**
   - Jalankan `npm run qa:phase1.5` (`test:ast-scope`, `test:contracts`, `lint`, `build`) dan `npm test` (seluruh suite Vitest).
   - Audit visual `@UIUX_Design_Auditor` (anti-AI slop, tabular numbers, kontras, light/dark mode) dan audit keamanan `@QA_ERP_Auditor` (multi-tenant isolation, server-side RPC tier bypass checks).
