# 05. High-Level Design (HLD) — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-05-HLD` |
| **Produk** | RelayPOS (`jb-webapp`) |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |
| **Referensi Utama** | `src/App.jsx`, `src/context/AuthContext.jsx`, `src/services/*`, `supabase/functions/*` |

---

## 1. Dekomposisi Subsistem

Sistem RelayPOS terbagi ke dalam **6 subsistem fungsional utama** yang berinteraksi melalui kontrak service dan RPC PostgreSQL:

```mermaid
flowchart LR
    SubAuth["1. Subsistem Auth, Tenant & RBAC (AuthContext, roles.js)"]
    SubPOS["2. Subsistem POS, Estafet Antrean & Thermal (HybridPOSPage, CarwashQueue, bluetoothPrinter)"]
    SubInv["3. Subsistem Multi-Gudang, BOM & MAC (Gudang, inventoryService, generalLedgerService)"]
    SubFin["4. Subsistem Keuangan, GL SAK EMKM & Bank Sync (Finance, Reports, bank-email-sync)"]
    SubCRM["5. Subsistem CRM, Loyalitas & SDM Payroll (CRM, Karyawan, crmService, payrollHelpers)"]
    SubPlat["6. Subsistem Lisensi Skema B2, Founder, AI & Gateway (midtrans-license-*, Founder, AIStudio, tenant-api)"]

    SubAuth --> SubPOS
    SubAuth --> SubFin
    SubAuth --> SubPlat
    SubPOS --> SubInv
    SubPOS --> SubFin
    SubPOS --> SubCRM
    SubInv --> SubFin
    SubCRM --> SubFin
    SubFin --> SubPlat
```

---

## 2. Peta Rute & Keamanan Halaman (`src/App.jsx`)

| Rute | Komponen Target | Permission (`requiredPermission`) | Feature / Flag | Mode Bisnis | Shell Layout |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/` | `RootDispatcher` | Publik / Auto-Redirect by Role | — | Semua | Standalone (unauth) |
| `/welcome` | `LandingPage` | Publik | — | Semua | Standalone |
| `/panduan` | `UserManualPage` | Publik | — | Semua | Standalone |
| `/manual` | Redirect → `/panduan` | Publik | — | Semua | Standalone |
| `/login` | `Login` | Publik | — | Semua | Standalone |
| `/forgot-password` | `ForgotPassword` | Publik | — | Semua | Standalone |
| `/reset-password` | `ResetPassword` | Publik | — | Semua | Standalone |
| `/ui-kit` | `UIKitPreview` | — | `DEV \|\| MODE==='test'` | Semua | Standalone |
| `/dashboard` | `Dashboard` | `CAN_VIEW_EXECUTIVE_DASHBOARD` | Global License Active | Semua | `Sidebar` |
| `/ai-studio` | `AIStudio` | `CAN_VIEW_EXECUTIVE_DASHBOARD` | Global License Active | Semua | `Sidebar` |
| `/konsolidasi` | `Konsolidasi` | `CAN_VIEW_CONSOLIDATION` | Global License Active | Semua | `ExecutiveLayout` |
| `/pos` | `CafePOS` (`POSDispatcher`) | `CAN_ACCESS_POS` | Global License Active | Semua | `Sidebar` |
| `/queue` | `CarwashQueue` | `CAN_ACCESS_QUEUE` | `requiredFeature="hasQueue"` | `CARWASH`, `HYBRID` | `Sidebar` |
| `/finance` | `Finance` | `CAN_VIEW_FINANCE` | Global License Active | Semua | `Sidebar` |
| `/reports` | `Reports` | `CAN_VIEW_REPORTS` | Global License Active | Semua | `Sidebar` |
| `/crm` | `CRM` | `CAN_ACCESS_CRM` | `requiredFeature="hasCRM"` | `CARWASH`, `HYBRID` | `Sidebar` |
| `/karyawan` | `Karyawan` | `CAN_MANAGE_STAFF` | Global License Active | Semua | `Sidebar` |
| `/admin` | `Admin` | `CAN_MANAGE_STORE_SETTINGS` \| `CATALOG` \| `API_KEYS` | Global License Active | Semua | `Sidebar` |
| `/gudang` | `Gudang` | `CAN_VIEW_INVENTORY_STOCK` | Global License Active | Semua | `Sidebar` |
| `/inventory` | Redirect → `/gudang` | — | — | Semua | — |
| `/founder` | `Founder` | `CAN_MANAGE_TENANTS` | `ENABLE_FOUNDER_CONSOLE` | Platform | `FounderLayout` |
| `/super-admin` | Redirect → `/founder` | `CAN_MANAGE_TENANTS` | `ENABLE_FOUNDER_CONSOLE` | Platform | — |
| `/database` | `Database` | `CAN_MANAGE_TENANTS` | `ENABLE_FOUNDER_CONSOLE` | Platform | `Sidebar` |

---

## 3. Diagram Sekuens Alur End-to-End

### 3.1 Alur Autentikasi Hybrid, Google OAuth & Klaim Co-Owner

```mermaid
sequenceDiagram
    actor User as Pengguna
    participant UI as Login / AuthContext
    participant Auth as Supabase GoTrue Auth
    participant DB as PostgreSQL RPC

    alt Login Staf / Username + PIN
        User->>UI: Input username/email, password, optional tenantSlug
        UI->>DB: fn_resolve_login_email(identifier, tenantSlug)
        DB-->>UI: Email terikat & status aktif
        UI->>Auth: signInWithPassword(email, password)
    else Login / Daftar Owner via Google OAuth
        User->>UI: Klik Lanjutkan dengan Google (intent: login/register)
        UI->>Auth: signInWithOAuth(google)
        Auth-->>UI: Session + User Metadata (email_confirmed_at)
        UI->>DB: fn_complete_google_oauth_flow(intent)
        alt Ada Undangan Co-Owner Pending dan Email Terkonfirmasi
            DB->>DB: fn_claim_pending_co_owner_invitations()
        else Mode Daftar Owner Baru
            DB->>DB: Buat tenant + branch + trial 30 hari
        else Mode Login Tanpa Akun Terdaftar
            DB-->>UI: Tolak & bersihkan orphan auth user
        end
    end
    UI->>DB: Fetch profiles + tenant_memberships + fn_get_my_tenant_license_status
    UI-->>User: Sinkronisasi Actor Context & arahkan ke Landing Route
```

### 3.2 Alur Checkout POS Atomik & Cetak Thermal

```mermaid
sequenceDiagram
    actor Kasir
    participant POS as HybridPOSPage / posService
    participant DB as fn_execute_checkout (PostgreSQL)
    participant Printer as bluetoothPrinter.js (ESC/POS)

    Kasir->>POS: Isi cart (Cafe + Carwash + Merchandise), diskon, metode bayar
    POS->>POS: Generate payload_hash & validasi stok cepat
    POS->>DB: RPC fn_execute_checkout(tenant_id, branch_id, struk, cafe, carwash)
    DB->>DB: Cek auth, active profile, branch access, & lisensi aktif
    DB->>DB: Cek idempotensi payload_hash
    DB->>DB: Insert struk, cafe, carwash (tanggal WIB)
    DB->>DB: Potong stok_barang via resep (Cafe + Carwash BOM) & catat barang_keluar
    alt Status Bayar Selesai / Lunas
        DB->>DB: Validasi SPLIT tidak overpay & insert cashflow
        DB->>DB: _fn_post_balanced_journal (Debit Kas/Bank = Credit Pendapatan)
        opt Ada klaim reward
            DB->>DB: Panggil redeem_customer_reward (advisory lock plat)
        end
    end
    DB-->>POS: Return struk + metadata id_struk
    POS->>Printer: Kirim byte stream ESC/POS via Web Bluetooth GATT (atau HTML Print)
    Printer-->>Kasir: Struk 58mm/80mm tercetak (0.5s)
```

### 3.3 Alur Pelunasan Tagihan Pending (*Open Bill Settlement*)

```mermaid
sequenceDiagram
    actor Kasir
    participant POS as HybridPOSPage / posService
    participant DB as fn_settle_pending_bill (PostgreSQL)

    Kasir->>POS: Pilih bon Pending & tambah biaya_inap (opsional)
    POS->>POS: Hitung canonical settle_hash
    POS->>DB: RPC fn_settle_pending_bill(tenant_id, branch_id, settle_payload)
    DB->>DB: pg_advisory_xact_lock(tenant_id:id_struk) + SELECT FOR UPDATE
    DB->>DB: Cek idempotensi settle_hash (40900 jika duplikat)
    DB->>DB: Kunci diskon & pajak dari struk DB (tolak PRICE_MODIFICATION_FORBIDDEN)
    DB->>DB: Validasi limit biaya_inap (Kasir <= 500rb, Global <= 5jt)
    DB->>DB: Update status struk -> Selesai/Lunas, catat cashflow & GL (biaya_inap -> 4103/4101)
    DB-->>POS: Sukses & cetak Bukti Bayar Lunas
```

### 3.4 Alur Pembayaran Lisensi Midtrans Snap & Webhook

```mermaid
sequenceDiagram
    actor Owner
    participant UI as LicenseManager / AuthContext
    participant EF1 as Edge: midtrans-license-checkout
    participant MT as Midtrans Snap API
    participant EF2 as Edge: midtrans-license-webhook
    participant DB as PostgreSQL

    Owner->>UI: Pilih Tier (Starter/Pro/Enterprise) & Siklus (1/3/12 bln)
    UI->>EF1: POST (Bearer JWT, action: create, tier_code, billing_cycle)
    EF1->>DB: Verifikasi Owner/Super Admin + Insert license_payment_orders (PENDING)
    EF1->>MT: POST /snap/v1/transactions (nominal dari SKEMA_B2_CATALOG)
    MT-->>EF1: snap_token & redirect_url
    EF1-->>UI: Return token & order_id
    Owner->>MT: Selesaikan pembayaran di halaman Snap
    MT->>EF2: POST Webhook Notifikasi (signature_key SHA-512)
    EF2->>EF2: Verifikasi SHA-512 timingSafeEqual & toleransi gross_amount < 0.005
    alt Status settlement / capture
        EF2->>DB: RPC fn_fulfill_license_payment_order -> Update tenant_licenses
    else Status refund / chargeback
        EF2->>DB: RPC fn_handle_license_payment_refund -> Set SUSPENDED
    end
```

### 3.5 Alur Sinkronisasi Email Mutasi Bank Mandiri

```mermaid
sequenceDiagram
    participant Fwd as Gmail / Forwarder Eksternal
    participant EF as Edge: bank-email-sync
    participant DB as PostgreSQL (fn_ingest_mandiri_normalized_tx)
    actor Owner as Owner / Finance UI

    Fwd->>EF: POST payload email + header x-erpposs-webhook-secret
    EF->>DB: Bandingkan secret vs bank_email_connection_secrets (constant-time)
    EF->>DB: RPC fn_ingest_mandiri_normalized_tx(...)
    DB->>DB: Deduplikasi 3 lapis (message_id, bank_reference, manual cashflow)
    DB->>DB: Cocokkan account_last4 ke bank_account_bindings -> pocket_id
    DB-->>EF: Insert bank_email_messages & bank_transaction_drafts (READY/NEEDS_REVIEW)
    Owner->>DB: Tinjau di BankMutationInboxTab -> RPC fn_post_bank_transaction_draft(expected_version)
    DB->>DB: Optimistic lock version -> Insert cashflow & posting GL
```

### 3.6 Alur External REST & Remote MCP Gateway (`tenant-api`)

```mermaid
sequenceDiagram
    actor AI as Agen AI / Klien Eksternal
    participant EF as Edge: tenant-api
    participant DB as RPC fn_api_query_tenant_data

    AI->>EF: GET /v1/ai/briefing atau POST /mcp (tools/call) + rpos_live_...
    EF->>EF: WebCrypto SHA-256(apiKey) -> key_hash
    EF->>DB: RPC fn_api_query_tenant_data(key_hash, resource, params)
    DB->>DB: Validasi key aktif, scope, tenant aktif, & Enterprise api_gateway (+7d grace)
    DB->>DB: Agregasi metrik operasional Zero-PII (tanpa email/telepon/alamat pribadi)
    DB-->>EF: Return JSON teragregasi
    EF-->>AI: HTTP 200 (Cache-Control: no-store) atau JSON-RPC 2.0 MCP Result
```

---

## 4. Strategi Isolasi Multi-Tenant, Multi-Cabang & Penyimpanan Browser

1. **Tenant Context**: Disimpan dalam `AuthContext` (`activeTenant`, daftar `userTenants`), dipertahankan via `localStorage`, memicu event `relaypos:tenant_changed`, dan disinkronkan ke `setActiveActorContext()` pada `localDbEngine.js` agar mode lokal memiliki perilaku isolasi identik dengan RLS cloud.
2. **Pemisahan Akses Cabang**:
   - **Data Katalog Bersama** (`daftar_harga_menu`, `resep`, `carwash_packages`, `diskon`, `kasir`, `metode_bayar`): menggunakan `fn_has_shared_catalog_access()`, mengizinkan data tingkat tenant (`branch_id IS NULL`) dibaca oleh seluruh cabang tenant.
   - **Data Operasional & Keuangan** (`struk`, `cafe`, `carwash`, `pengeluaran`, `cashflow`, `cashier_shift_closings`): menggunakan `fn_has_operational_branch_access()`, yang mewajibkan kecocokan `branch_id` untuk peran `Admin` (Admin Cabang) dan `Kasir`, serta melarang `branch_id IS NULL`.
3. **Isolasi Penyimpanan Browser (`storageAdapter.js`)**: Setiap kunci lokal dibentuk dengan pola `relaypos:<tenantId>:<key>` agar perpindahan outlet oleh Owner/Super Admin melalui `TenantSwitcher` tidak mencampur data cache antar-outlet.
