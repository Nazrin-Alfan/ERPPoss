# 11. Test Plan — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-11-TESTPLAN` |
| **Produk** | RelayPOS (`jb-webapp`) |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |
| **Referensi Utama** | `.github/workflows/qa-release-gate.yml`, `.agents/qa-project-context.md`, `docs/QA_ARCHITECTURE_AUDIT.md`, `package.json` |

---

## 1. Strategi & Piramida Pengujian (6 Lapis)

RelayPOS menerapkan strategi pengujian berbasis risiko (*Risk-Based Testing*) dan gerbang kualitas bertingkat (*Shift-Left & Zero-Defect Gate*) dengan bentuk piramida berat di backend & kontrak:

| Lapisan | Jenis Pengujian | Alat / Framework | Inventaris Aktual |
| :---: | :--- | :--- | :--- |
| **1** | **Static AST Scope, Linter & Deno Check** | `verifyNoUndeclaredVars.js`, `oxlint`, `deno check`, `npm audit` | Memindai `pages`, `components`, `hooks`; 4 Edge Functions; 0 errors gate |
| **2** | **Unit, Helper & Domain Logic** | Vitest (`src/utils/__tests__`, `src/context/__tests__`, `scripts/__tests__`, `tests/`) | **29 file** unit/konteks/skrip/konsolidasi |
| **3** | **Service, Integration, Contract & DB Parity** | Vitest (`src/services/__tests__`, `src/pages/**/__tests__`, `src/components/**/__tests__`) | **86 file** (termasuk 18 page + 24 subcomponent AST contracts & SQL DDL parity) |
| **4** | **PostgreSQL Real Runtime Security Harnesses** | `psql` (`supabase/tests/*.sql` + `scripts/test_*.sh` + `scripts/test_*.py`) | **12 file `.sql`** (2 fixture + 10 harness), **7 `.sh`**, **7 `.py`** |
| **5** | **Browser E2E, WCAG 2.2 AA, Web Vitals & Responsive** | Playwright Chromium (`scripts/qa_*.mjs`, `scripts/e2e_*.mjs`) | **9 skrip `.mjs`** (4 CI gates + 5 live/legacy termasuk `qa_prod_smoke_test.mjs`) |
| **6** | **Performance & Stress Benchmark** | Node.js Stress Script (`scripts/stress_test_audit.js`) | 50.000+ record aktif, 20.000 baris jurnal SAK EMKM |

> **Total Suite Vitest Saat Ini**: **115 file test** (berkembang dari baseline 97 file / 647 test pada audit `2026-11-27`).

---

## 2. Matriks Risiko 5×5 (`R-01` s.d. `R-11`)

Mengacu pada `.agents/qa-project-context.md` (dihitung dari dampak bisnis × probabilitas churn 3 bulan):

| ID | Area / Modul Risiko | Skor (I×P) | Zona | Fokus Pengujian Wajib |
| :--- | :--- | :---: | :--- | :--- |
| **R-01** | Hybrid POS Checkout & Pending Bill Settlement | **25** (5×5) | **KRITIS** | Lock konkurensi `pg_advisory_xact_lock`, SPLIT tender guard, surcharge isolation, idempotensi `settle_hash` |
| **R-02** | Double-Entry GL, Cashflow & Prive Pemilik | **25** (5×5) | **KRITIS** | Keseimbangan Debit=Credit, immutability jurnal `POSTED`, validasi UUID `branch_id` |
| **R-03** | Granular RBAC & Multi-Tenant / Branch RLS | **20** (5×4) | **KRITIS** | Uji isolasi lintas-tenant/cabang (`AC-01`–`AC-17`), anti-eskalasi `profiles.role` |
| **R-11** | Regresi UI/UX Rebranding (Field, Modal, Print) | **20** (5×4) | **KRITIS** | 5-Layer AST/SSR/DB-Parity/Playwright DOM contract gate |
| **R-04** | Stok POS, BOM Resep & HPP Masking Kasir | **16** (4×4) | **KRITIS** | Kasir dilarang membaca `harga_beli` (`fn_get_pos_inventory_stock`), pencegahan stok minus |
| **R-05** | Paritas Dual-Engine (Cloud vs Local Engine) | **16** (4×4) | **KRITIS** | Paritas signature 22 RPC lokal vs PostgreSQL Cloud |
| **R-07** | SDM, Payroll, Kasbon & Kru Carwash | **16** (4×4) | **KRITIS** | Cut-off tanggal 16–15, `fn_get_active_carwash_crew` bebas payroll |
| **R-08** | Onboarding Multi-Tenant, Founder & License Lockout | **15** (5×3) | **KRITIS** | Paywall `LicenseExpiredLockout`, aktivasi kunci, isolasi onboarding |
| **R-06** | CRM Stamp & Klaim Reward Atomik | **12** (4×3) | **TINGGI** | Hanya struk lunas unik, lock plat, idempotensi `request_key` |
| **R-09** | Executive Dashboard & Konsolidasi | **9** (3×3) | **SEDANG** | Akurasi agregasi lintas cabang tanpa duplikasi |
| **R-10** | Struk Thermal & Web Bluetooth Printer | **4** (2×2) | **RENDAH** | Unit test formatting `receiptHelpers` & `bluetoothPrinter` (tanpa hardware E2E di CI) |

---

## 3. Inventaris Lengkap Suite Pengujian

### 3.1 Suite Vitest (115 File)
- `src/services/__tests__/`: **57 file** (PR2–PR6 RBAC gates, isolasi multi-tenant, checkout/settlement regressions, GL double-entry, CRM/reward redemption, Mandiri email sync, Midtrans gateway, tenant API keys, role overrides, `backendShield.test.js`, `schemaFormParity.test.js`, `localDbEngine.test.js`, `intelligenceEngine.test.js`).
- `src/utils/__tests__/`: **21 file** (`bluetoothPrinter`, `cartHelpers`, `carwashHelpers`, `cashierDrawer`, `csvSafety`, `financeHelpers`, `hppCalculator`, `inputBoundsHardening`, `licenseHelpers`, `payrollHelpers`, `payrollPeriod`, `promoHelpers`, `receiptHelpers`, `staffHelpers`, `superAdminHelpers`, dll.).
- `src/components/**/__tests__/`: **16 file** (`Sidebar`, `SuperAdminNavigation`, `CarwashPackageManager`, `LicenseManager`, `MenuHppCalculator`, `TenantApiKeyManager`, `LicenseExpiredLockout`, `PricingSection`, `CoOwnerInviteCard`, `Table`, `TableArchetypes`, `Phase3Primitives`, dll.).
- `src/pages/**/__tests__/`: **13 file** (`AdminLiquidityAccount`, `CarwashQueueKanban`, `CRM`, `Finance`, `FinanceModals`, `LandingAndManual`, `pageFieldContracts.test.js`, `pageIntegrity.test.jsx`, dan 5 suite di `src/pages/pos/__tests__/`).
- `src/context/__tests__/`: **2 file** (`AuthContextSession.test.jsx`, `ThemeContext.test.jsx`).
- `scripts/__tests__/`: **3 file** (`midtransDevProxy.test.js`, `vault.test.js`, `verifyNoUndeclaredVars.test.js`).
- `tests/`: **3 file** (`consolidationSecurity.test.js`, `consolidationService.test.js`, `founderService.test.js`).

### 3.2 Suite PostgreSQL Security Harnesses (`supabase/tests/`, 12 File `.sql`)
- **Fixtures (2)**: `access_control_fixture.sql`, `checkout_fixture.sql`.
- **Harnesses (10)**: `access_control_harness.sql`, `bank_mandiri_email_integration.sql`, `checkout_isolation.sql`, `owner_auth_provisioning.sql`, `pending_settlement_isolation.sql`, `pocket_and_rbac_foundation.sql`, `pr2_lockdown_harness.sql`, `pr3_granular_rls_harness.sql`, `pr4_reward_rpc_harness.sql`, `pr6_release_gate_harness.sql` (menguji `AC-01` s.d. `AC-17` di bawah `SET ROLE authenticated` pada database sekali pakai `erpposs_qa_*`).

### 3.3 Suite Playwright Browser (`scripts/`, 9 File `.mjs`)
- **4 CI Gate Scripts** (dijalankan terhadap `dist/` preview dengan `USE_DIST_PREVIEW=true` dan `VITE_BACKEND_PROVIDER=local`):
  1. `qa_phase1_5_field_section_e2e.mjs` (15 cek DOM, tab, modal, `#print-area`, `tabular-nums` lintas 14 rute).
  2. `qa_tahap3_playwright_e2e.mjs` (9 perjalanan fungsional end-to-end).
  3. `qa_tahap4_a11y_perf_and_rbac_e2e.mjs` (7 cek WCAG 2.2 AA, Web Vitals `<2000ms`, & containment RBAC Kasir).
  4. `qa_responsive_viewport_e2e.mjs` (Mobile `390×844` & Tablet `1024×768` nol overflow horizontal).
- **5 Skrip Live / Legacy**: `qa_prod_smoke_test.mjs` (`SMOKE-01`–`SMOKE-05` di `https://erpposs.pages.dev`), `qa_live_pocket_rbac_e2e.mjs`, serta 3 skrip E2E legacy (`e2e_deep_workflow_verification.mjs`, `e2e_founder_full_audit.mjs`, `e2e_full_verification.mjs`).

### 3.4 Benchmark Performa (`scripts/stress_test_audit.js`)
- Ingest 10.000 POS + 10.000 Cashflow + 20.000 Journal Lines: **0,056 detik** (**179.914 txn/dtk**).
- Kueri multi-filter 10.000 data: **14,32 ms**.
- Kalkulasi SAK EMKM lengkap (20.000 baris jurnal): **33,90 ms** dengan selisih **Rp 0 (0.0000)**.
- Alokasi memori 50.000+ record aktif: **+33,94 MB** (~0,70 KB/record).

---

## 4. Pipeline CI 3-Stage & Perintah Eksekusi

Pipeline `.github/workflows/qa-release-gate.yml` berjalan pada setiap `push` (`main`, `chore/uiux-rebrand-plan`) dan `pull_request` (`main`):
1. **Stage 1 (`static-and-build-gate`)**: `npm audit --audit-level=high` → `deno check` (4 Edge Functions) → `node scripts/verifyNoUndeclaredVars.js` → `npm run lint` (`oxlint`) → `npm run build` → upload artefak `production-dist`.
2. **Stage 2 (`unit-and-integration-suite`)**: `npx vitest run`.
3. **Stage 2B (`postgres-sql-security-gate`)**: Berjalan paralel pada container `postgres:17` (`USE_DIRECT_PSQL=true`) mengeksekusi `owner_auth_provisioning.sql`, `test_pr6_release_gate.sh` (`AC-01`–`AC-17`), `test_checkout_isolation.sh`, dan `test_pending_settlement_isolation.sh`.
4. **Stage 3 (`playwright-e2e-and-a11y-gate`)**: Download `dist/` → jalankan ke-4 skrip Playwright Chromium.

### Perintah Eksekusi Lokal (PowerShell / Bash)
```powershell
# Gerbang cepat Phase 1.5 (AST Scope + Contracts + Oxlint + Vite Build)
npm run qa:phase1.5

# Seluruh suite Vitest (115 file)
npm test

# E2E DOM & Responsif
npm run test:e2e:fields
npm run test:e2e:responsive

# Post-deploy smoke test ke domain produksi
node scripts/qa_prod_smoke_test.mjs
```
```bash
# SQL Security Harness pada PostgreSQL lokal terisolasi (database erpposs_qa_*)
bash scripts/test_pr6_release_gate.sh
bash scripts/test_checkout_isolation.sh supabase/migrations/20261103003944_checkout_tenant_authorization_and_cash_tender.sql
```

---

## 5. Kriteria Entry/Exit & Utang Teknis QA

- **Entry Criteria**: Kode bebas syntax error, migrasi SQL memiliki rollback/guard, kontrak baru didaftarkan di `pageFieldContracts.js`.
- **Exit Criteria Rilis**: 0 undeclared vars, 0 `oxlint` errors, `deno check` lulus 4 Edge Functions, `vite build` sukses, 100% Vitest pass (0 skipped), 4 Playwright CI gates lulus, dan SQL harnesses AC-01–AC-17 lulus bila ada perubahan migrasi.
- **Utang Teknis QA Terlacak (`docs/QA_ARCHITECTURE_AUDIT.md`)**:
  1. **Belum ada `@vitest/coverage-v8` threshold** di CI.
  2. **39 panggilan `waitForTimeout`** masih ada di 4 skrip E2E legacy (0 di 4 CI gates).
  3. **416 warning `oxlint`** (0 error) pada file UI lama yang sedang dibersihkan seiring migrasi halaman.
  4. **1 dead handler** (`handleDeleteIngredient` di `Admin.jsx`) dan minimnya atribut `data-testid` (3 atribut saat audit `2026-11-27`).
