# 📚 Indeks Master Dokumentasi Rekayasa Perangkat Lunak RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **Produk** | RelayPOS (`jb-webapp`) — Multi-Tenant SaaS Micro-ERP (Cafe, Carwash & Hybrid Retail) |
| **Versi Dokumen** | v1.0 (As-Built Baseline) |
| **Tanggal Penyusunan** | 7 Desember 2026 |
| **Bahasa** | Bahasa Indonesia |
| **Status Sistem** | Production-Ready (Cloudflare Pages `erpposs.pages.dev` + Supabase Cloud `jutidxobdedygmjngmcq`) |

---

## 1. Gambaran Umum Paket Dokumentasi

Direktori `docs/engineering/` merupakan **Pusat Dokumentasi Standar Rekayasa Perangkat Lunak RelayPOS** yang disusun langsung dari kode sumber, migrasi SQL, Edge Functions, desain sistem, dan suite pengujian aktual pada repositori `i:\Codi\Relaypos`. Paket ini mencakup seluruh **14 dokumen standar SDLC** mulai dari kebutuhan bisnis hingga rencana pemulihan bencana (*Disaster Recovery Plan*).

> **Catatan Hubungan dengan Dokumentasi Historis:**
> Dokumen lama di `Documentation/01_*` s.d. `Documentation/10_*` dan laporan point-in-time di `docs/` tetap dipertahankan sebagai **arsip historis** proyek. Untuk referensi spesifikasi terkini (*Single Source of Truth*), gunakan ke-14 dokumen pada direktori `docs/engineering/` ini.

---

## 2. Daftar 14 Dokumen Standar Rekayasa

| No | Dokumen | Tautan | Fungsi Utama | Target Audiens | Status |
| :---: | :--- | :--- | :--- | :--- | :---: |
| **01** | **BRD** (*Business Requirement Document*) | [01_BRD.md](./01_BRD.md) | Latar belakang bisnis, visi, persona, model bisnis Cafe/Carwash/Hybrid, skema monetisasi Skema B2 & BEP, serta scope As-Built vs Roadmap. | Founder, Investor, Product Lead, Business Analyst | As-Built v1.0 |
| **02** | **PRD** (*Product Requirement Document*) | [02_PRD.md](./02_PRD.md) | Peta 15 modul produk, User Stories & Acceptance Criteria, matriks fitur per mode bisnis, matriks RBAC 7 peran, dan alur pengguna. | Product Manager, UX Designer, Engineering, QA | As-Built v1.0 |
| **03** | **SRS** (*Software Requirement Specification*) | [03_SRS.md](./03_SRS.md) | Spesifikasi formal kebutuhan fungsional (`FR-01`–`FR-16`), antarmuka eksternal, aturan matematis akuntansi/BOM, dan NFR terukur (IEEE 830 / ISO 29148). | System Analyst, Backend/Frontend Dev, QA Lead | As-Built v1.0 |
| **04** | **SAD** (*Software Architecture Document*) | [04_SAD.md](./04_SAD.md) | Prinsip arsitektur, diagram konteks/kontainer, 8 ADR (*Architectural Decision Records*), pertahanan 7 lapis (*Defense-in-Depth*), & utang teknis. | Software Architect, Tech Lead, Security Auditor | As-Built v1.0 |
| **05** | **HLD** (*High-Level Design*) | [05_HLD.md](./05_HLD.md) | Dekomposisi 6 subsistem, pemetaan lengkap 20+ rute `App.jsx`, 6 diagram sekuens end-to-end, dan strategi isolasi tenant/cabang. | Tech Lead, Fullstack Engineer, DevOps | As-Built v1.0 |
| **06** | **LLD** (*Low-Level Design*) | [06_LLD.md](./06_LLD.md) | Spesifikasi modul internal (`src/services/*` 17 file, 22 RPC lokal), algoritma checkout/MAC/GL/Bluetooth/Mandiri, State Machines, & kode error. | Senior Developer, Code Reviewer, Maintainer | As-Built v1.0 |
| **07** | **DDD** (*Database Design Document*) | [07_DDD.md](./07_DDD.md) | Kamus data lengkap **42 tabel**, **5 views** (`security_invoker`), **30 triggers**, **85 RPC**, ERD 4 domain, **54 migrasi**, & aturan bootstrap unified schema. | DBA, Backend Engineer, Security Engineer | As-Built v1.0 |
| **08** | **API Specification** | [08_API_SPECIFICATION.md](./08_API_SPECIFICATION.md) | Kontrak **4 Supabase Edge Functions** (termasuk OpenAPI 3.1.0 & Remote MCP JSON-RPC 2.0), RPC inti, PostgREST, Realtime, & Midtrans Dev Proxy. | Backend/Frontend Dev, Integrator AI/MCP, QA | As-Built v1.0 |
| **09** | **UI/UX Specification** | [09_UIUX_SPECIFICATION.md](./09_UIUX_SPECIFICATION.md) | Design System v5.0/v5.1 (Fintech Cobalt & Carbon Dark D1), 3-layer tokens, 14 UI Primitives, 4 Table Archetypes, Print Contracts, & WCAG 2.2 AA. | UI/UX Designer, Frontend Engineer, A11y QA | As-Built v1.0 |
| **10** | **TDD** (*Technical Design Document*) | [10_TDD.md](./10_TDD.md) | Desain teknis mendalam 8 subsistem kritis (Atomic Checkout, GL/MAC, RLS+Overrides, Dual-Mode Engine, Midtrans B2, Zero-PII AI/MCP, ESC/POS, Strangler-Fig). | Senior Engineer, Architect, Security Reviewer | As-Built v1.0 |
| **11** | **Test Plan** | [11_TEST_PLAN.md](./11_TEST_PLAN.md) | Strategi piramida uji 6 lapis, Risk Matrix R-01–R-11, inventaris **115 Vitest + 12 SQL Harnesses + 9 Playwright + 3 AST Gates**, & CI 3-stage. | QA Engineer, SDET, Release Manager | As-Built v1.0 |
| **12** | **Deployment Plan** | [12_DEPLOYMENT_PLAN.md](./12_DEPLOYMENT_PLAN.md) | Topologi env, manajemen secret (AES-256-GCM & DPAPI), runbook deployment DB/Edge/Cloudflare Pages, smoke test, & prosedur rollback. | DevOps, Release Engineer, Solo Founder | As-Built v1.0 |
| **13** | **Operations Runbook** | [13_OPERATIONS_RUNBOOK.md](./13_OPERATIONS_RUNBOOK.md) | Jadwal monitoring rutin, SOP lisensi/Midtrans/Bank Mandiri/API Keys, matriks troubleshooting 10+ insiden lapangan, & klasifikasi SLA `SEV-1`–`SEV-4`. | SRE, Support Engineer, Solo Founder | As-Built v1.0 |
| **14** | **DRP** (*Disaster Recovery Plan*) | [14_DRP.md](./14_DRP.md) | Aset kritis, target RPO/RTO, celah backup saat ini (item roadmap 4.4), 6 playbook pemulihan bencana (`S1`–`S6`), verifikasi pasca-pulih, & jadwal DR Drill. | Infra Lead, DBA, Solo Founder, Security Lead | As-Built v1.0 |

---

## 3. Alur Keterkaitan SDLC (14 Dokumen)

```mermaid
flowchart LR
    BRD["01. BRD (Kebutuhan Bisnis)"] --> PRD["02. PRD (Fitur & User Story)"]
    PRD --> SRS["03. SRS (Spesifikasi Fungsional & NFR)"]
    SRS --> SAD["04. SAD (Arsitektur & ADR)"]
    SAD --> HLD["05. HLD (Subsistem & Sekuens)"]
    HLD --> LLD["06. LLD (Detail Layanan & State)"]
    HLD --> DDD["07. DDD (Skema 42 Tabel & RLS)"]
    HLD --> API["08. API Spec (Edge & MCP)"]
    PRD --> UIUX["09. UI/UX Spec (Design System v5.1)"]
    LLD --> TDD["10. TDD (Desain Teknis Kritis)"]
    DDD --> TDD
    API --> TDD
    SRS --> TP["11. Test Plan (115 Vitest + SQL + E2E)"]
    TDD --> TP
    TP --> DEP["12. Deployment Plan (CI/CD & Rollback)"]
    DEP --> OPS["13. Operations Runbook (SOP & Insiden)"]
    OPS --> DRP["14. DRP (RPO/RTO & Pemulihan)"]
```

---

## 4. Matriks Ketertelusuran Lintas Dokumen

| Domain | Kebutuhan Bisnis (`01_BRD`) | Fitur Produk (`02_PRD`) | Spesifikasi (`03_SRS`) | Desain & Implementasi (`04`–`10`) | Verifikasi & Operasi (`11`–`14`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Multi-Tenancy & RBAC** | `BR-01`, `BR-02` | Auth, Onboarding, Role Access, Konsolidasi | `FR-01`, `FR-02`, `NFR-SEC` | `ADR-01`, `ADR-06`, `tenants`/`profiles`/`tenant_memberships`, `role_overrides` | `pr2`–`pr6` SQL Harnesses, `qa_tahap4`, Runbook RBAC |
| **POS Hybrid & Estafet** | `BR-03`, `BR-04` | Hybrid POS 8-Tab, Queue Kanban/QC, Thermal | `FR-03`, `FR-04`, `FR-05` | `fn_execute_checkout`, `fn_settle_pending_bill`, `fn_void_or_cancel_receipt`, `bluetoothPrinter.js` | `checkout_isolation.sql`, `qa_tahap3`, Troubleshooting Printer |
| **Inventori BOM & MAC** | `BR-05` | Multi-Gudang 3 Divisi, Resep BOM, HPP | `FR-06`, `FR-07` | `stok_barang`, `resep`, `barang_masuk`/`keluar`, `calculateMovingAverageCost` | `schemaFormParity.test.js`, `generalLedger.test.js` |
| **Akuntansi SAK EMKM & Kas** | `BR-06`, `BR-07` | Finance 5-Tab, Reports Dual-Mode, Prive, Mandiri Inbox | `FR-08`, `FR-09`, `FR-10` | `journal_entries`/`lines`, `v_pocket_balances`, `bank_*`, `GeneralLedgerService` | `verify_batch2_integrity.py`, `bank_mandiri_email_integration.sql` |
| **CRM & Komisi SDM** | `BR-08`, `BR-09` | CRM RFM/Loyalty, Karyawan & Payroll 16–15 | `FR-11`, `FR-12` | `redeem_customer_reward`, `karyawan_cuci`, `crmService.js`, `payrollHelpers.js` | `pr4_reward_rpc_harness.sql`, `payrollHelpers.test.js` |
| **Lisensi Skema B2 & Billing** | `BR-10`, `BR-11` | Skema B2, Midtrans Snap, Founder Console | `FR-13`, `FR-14` | `fn_resolve_tier_profile`, `license_payment_orders`, `midtrans-license-*` | `midtrans_license_gateway` tests, Runbook Midtrans & Founder |
| **AI Insights & MCP Gateway** | `BR-12` | AI Studio, Tenant API Keys, Remote MCP | `FR-15`, `NFR-SEC` | `IntelligenceEngineService`, `tenant_api_keys`, `tenant-api` Edge + MCP | `deno check`, `apiKeyService` tests, Runbook API Key |
| **Offline Dual-Mode & Kualitas** | `BR-13`, `BR-14` | Local Sandbox Engine, Design System v5.1, Print | `FR-16`, `NFR-PERF`, `NFR-ACC` | `localDbEngine.js` (22 RPC), `MASTER.md`, `print-contracts.css`, AST Lock | `qa-release-gate.yml` (3 stages), `qa_prod_smoke_test.mjs`, `DRP` |

---

## 5. Catatan Status As-Built vs Roadmap

Untuk menjaga kejujuran teknis, seluruh dokumen secara konsisten membedakan status fitur **As-Built** (sudah berjalan di kode/database saat ini) dan **Roadmap** (direncanakan namun belum aktif di produksi):
1. **Skema B2**: Struktur harga (`starter`/`pro`/`enterprise`/`trial`), Midtrans Snap & Webhook, kuota cabang/user di DB, gerbang DB (`20261208000001_skema_b2_feature_gates.sql`), serta gerbang UI (`FeatureUpgradeGate.jsx` pada `App.jsx`, `Sidebar.jsx`, `Admin.jsx`, `Finance.jsx`, `HybridPOSPage.jsx`) sudah **As-Built**.
2. **Database Bootstrapping & Backup Off-Site**: `supabase/migrations/` bergantung pada 11 tabel dasar + 4 view dari `supabase/relaypos_unified_cloud_schema.sql`. Tersedia `scripts/bootstrap_empty_db.sh` untuk DB kosong serta workflow backup terenkripsi harian `.github/workflows/db-offsite-backup.yml` (membutuhkan GitHub Secrets `SUPABASE_BACKUP_DB_URL` dan `BACKUP_ENCRYPTION_PASSPHRASE`).
3. **Edge Functions & CI SQL Harnesses**: Seluruh 4 Edge Functions (`midtrans-*`, `tenant-api`, `bank-email-sync`) telah dikonfigurasi `verify_jwt = false` di `supabase/config.toml`, dan harness SQL PostgreSQL 17 dijalankan otomatis di `.github/workflows/qa-release-gate.yml`.
