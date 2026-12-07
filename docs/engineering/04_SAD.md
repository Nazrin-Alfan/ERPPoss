# 04. Software Architecture Document (SAD) — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-04-SAD` |
| **Produk** | RelayPOS (`jb-webapp`) |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |
| **Referensi Utama** | `src/supabaseClient.js`, `src/App.jsx`, `supabase/migrations/*`, `supabase/functions/*`, `docs/UIUX_REBRANDING_PLAN.md` |

---

## 1. Visi & Prinsip Arsitektur

Arsitektur **RelayPOS** dibangun di atas lima prinsip inti untuk menjamin integritas finansial, isolasi multi-tenant, dan ketahanan operasional UMKM hingga grup multi-cabang:
1. **Database-First ACID Integrity**: Seluruh mutasi keuangan berisiko tinggi (checkout POS, pelunasan open bill, void struk, tutup shift, mutasi kas manual, pemenuhan lisensi, dan klaim reward) dieksekusi secara atomik di dalam fungsi PostgreSQL `SECURITY DEFINER` dengan penguncian transaksi (`pg_advisory_xact_lock` / `FOR UPDATE`), bukan melalui beberapa panggilan HTTP klien terpisah.
2. **Fail-Closed Multi-Tenant & Branch Isolation**: Isolasi data tidak hanya bergantung pada filter UI, melainkan ditegakkan di lapisan basis data melalui Row-Level Security (RLS) pada seluruh 42 tabel dan trigger anti-bypass `branch_id`.
3. **Dual-Mode Parity (Cloud Live vs Local Sandbox)**: Klien web berkomunikasi melalui adapter tunggal (`src/supabaseClient.js` dan `src/services/apiAdapter.js`) sehingga dapat beralih antara Supabase Cloud (`VITE_BACKEND_PROVIDER=cloud`) dan mesin lokal in-memory (`VITE_BACKEND_PROVIDER=local` via `localDbEngine.js`).
4. **Zero-Exposure Founder Build**: Kode antarmuka administrasi platform (`/founder`, `/database`) dihilangkan dari bundle produksi klien publik melalui *compile-time flag* `VITE_ENABLE_FOUNDER_CONSOLE=false`.
5. **Zero-PII External Intelligence**: Analisis AI internal dan gerbang API eksternal (`tenant-api`) dirancang memproses agregasi metrik tanpa mengekspor nomor telepon, email, atau identitas pribadi pelanggan.

---

## 2. Diagram Konteks & Kontainer Sistem

```mermaid
flowchart TD
    UserBrowser["Pengguna Browser (Owner / Admin / Kasir / Kru / Founder)"]
    ExternalAI["Klien AI / Integrator Eksternal (REST & Remote MCP)"]
    MidtransGW["Midtrans Snap & Core API"]
    GoogleOAuth["Google OAuth Provider"]
    BankForwarder["Bank Mandiri Email Forwarder"]
    ThermalHW["Printer Thermal Bluetooth 58mm/80mm (ESC/POS)"]

    subgraph EdgeHosting ["Cloudflare Pages (erpposs.pages.dev)"]
        SPA["RelayPOS React 19 SPA (Vite 8 + Tailwind v4)"]
        Headers["Security Headers (public/_headers: CSP, HSTS, X-Frame-Options)"]
    end

    subgraph SupabaseCloud ["Supabase Cloud (jutidxobdedygmjngmcq)"]
        GoTrue["Supabase Auth (GoTrue JWT & OAuth)"]
        PostgREST["PostgREST Data API (max_rows=1000)"]
        Realtime["Supabase Realtime WebSocket"]
        EF_Checkout["Edge Function: midtrans-license-checkout"]
        EF_Webhook["Edge Function: midtrans-license-webhook"]
        EF_Bank["Edge Function: bank-email-sync"]
        EF_TenantAPI["Edge Function: tenant-api (REST + MCP)"]
        PG17["PostgreSQL 17 (42 Tabel RLS, 5 Views, 30 Triggers, 85 RPC)"]
    end

    subgraph LocalSandbox ["Mode Local Sandbox / Dev"]
        LocalDB["localDbEngine.js (22 RPC Emulators + In-Memory/localStorage)"]
        DevProxy["Vite Midtrans Dev Proxy (/__midtrans-dev/checkout)"]
    end

    UserBrowser -- "HTTPS" --> SPA
    UserBrowser -- "Web Bluetooth GATT" --> ThermalHW
    SPA -- "Auth / JWT" --> GoTrue
    SPA -- "SQL Queries & RPC" --> PostgREST
    SPA -- "Queue Live Updates" --> Realtime
    SPA -- "Invoke Checkout" --> EF_Checkout
    SPA -- "OAuth Redirect" --> GoogleOAuth
    GoogleOAuth --> GoTrue

    MidtransGW -- "Webhook SHA-512" --> EF_Webhook
    EF_Checkout -- "HTTPS Snap/Status" --> MidtransGW
    BankForwarder -- "x-erpposs-webhook-secret" --> EF_Bank
    ExternalAI -- "rpos_live_ API Key" --> EF_TenantAPI

    EF_Checkout --> PG17
    EF_Webhook --> PG17
    EF_Bank --> PG17
    EF_TenantAPI --> PG17
    PostgREST --> PG17
    GoTrue --> PG17
    Realtime --> PG17

    SPA -. "VITE_BACKEND_PROVIDER=local" .-> LocalDB
    SPA -. "Vite Serve Only" .-> DevProxy
```

---

## 3. Architectural Decision Records (ADR)

| ID | Keputusan Arsitektur | Konteks & Alasan | Konsekuensi & Trade-Off |
| :--- | :--- | :--- | :--- |
| **ADR-01** | **Row-Level Multi-Tenancy dengan Composite Foreign Keys `(tenant_id, id)`** | Satu klaster PostgreSQL 17 melayani banyak tenant & cabang secara hemat biaya (~Rp 480rb/bln) tanpa overhead schema/DB per tenant. | Membutuhkan disiplin RLS pada 42 tabel dan indeks komposit, tetapi menjamin pencegahan kebocoran lintas-tenant bahkan jika query frontend salah. |
| **ADR-02** | **PostgreSQL RPC Atomik (`SECURITY DEFINER`) untuk Transaksi Finansial** | Checkout melibatkan `struk`, `cafe`, `carwash`, `resep`, `stok_barang`, `barang_keluar`, `cashflow`, `journal_entries`, dan `crm_loyalty_logs`. Eksekusi terpisah dari browser rawan partial failure. | Logika bisnis inti berada di PL/pgSQL (`fn_execute_checkout`, `fn_settle_pending_bill`, `fn_void_or_cancel_receipt`); perubahan alur wajib lewat migrasi SQL. |
| **ADR-03** | **Tipe Data Moneter `NUMERIC(18,4)` / `BIGINT` & Deferred GL Triggers** | Tipe `FLOAT` menimbulkan *rounding drift*. Buku besar wajib menjamin $\sum \text{Debit} = \sum \text{Credit}$ sebelum commit. | Nol selisih pembulatan pada laporan SAK EMKM; seluruh `journal_entry_lines` diverifikasi constraint trigger sebelum transaksi selesai. |
| **ADR-04** | **Dual-Mode Engine (`cloud` vs `localDbEngine.js`)** | Outlet sering membutuhkan demo cepat tanpa jaringan, dan pengembang/CI perlu menjalankan 115 unit suite + 4 Playwright gate tanpa DB cloud hidup. | Menjaga 22 emulator RPC di `localDbEngine.js` (5.725 baris) membutuhkan pengujian paritas berkesinambungan terhadap migrasi SQL. |
| **ADR-05** | **Pemisahan Fisik Konsol Founder via `VITE_ENABLE_FOUNDER_CONSOLE`** | Halaman `/founder` dan `/database` memiliki kapabilitas manajemen lintas-tenant yang tidak boleh terekspos ke kode JS klien publik. | Ketika bernilai `false`, Vite melakukan tree-shaking/dead-branch elimination terhadap modul Founder; butuh 2 target build terpisah bila konsol Founder di-deploy. |
| **ADR-06** | **RBAC 7 Peran + 10 Guardrailed Dynamic Role Overrides** | Setiap UMKM memiliki struktur organisasi berbeda (mis. Admin Pusat vs Admin Cabang), tetapi peran Kasir tidak boleh diberi akses ke Laporan SAK EMKM atau Pengaturan Toko. | `tenants.role_overrides` dibatasi whitelist 10 switch (`CONFIGURABLE_ROLE_SWITCHES`) dan divalidasi di frontend maupun server (`fn_update_tenant_role_overrides`). |
| **ADR-07** | **Zero-PII Tenant API + Remote MCP Streamable HTTP (`tenant-api`)** | Klien Enterprise ingin menghubungkan asisten AI modern (Claude/ChatGPT/agen internal) ke data omzet & inventori tanpa membocorkan nomor HP/identitas pelanggan. | `tenant-api` menyajikan OpenAPI 3.1.0 dan MCP `2025-03-26` melalui SHA-256 hashed API key dan `fn_api_query_tenant_data` (`service_role` only). |
| **ADR-08** | **Strangler-Fig Refactoring + 5-Layer AST/Schema Contract Lock** | 4 halaman utama tumbuh menjadi *God-Pages* dengan 184 panggilan `supabase.*` langsung. Refactoring total sekaligus berisiko merusak field/handler aktif. | Migrasi UI/Service dilakukan bertahap halaman demi halaman, dijaga oleh `pageFieldContracts.test.js` dan `schemaFormParity.test.js`. |

---

## 4. Arsitektur Keamanan Berlapis (*Defense-in-Depth*)

| Lapis | Mekanisme Pertahanan | Cakupan Perlindungan |
| :---: | :--- | :--- |
| **Lapis 1** | **Transport & Edge Headers** (`public/_headers`) | HSTS (`max-age=31536000`), `X-Frame-Options: DENY`, `nosniff`, `Permissions-Policy`, dan CSP ketat (`object-src 'none'`, `frame-ancestors 'none'`). |
| **Lapis 2** | **Compile-Time Surface Reduction** | `VITE_ENABLE_FOUNDER_CONSOLE=false` menyingkirkan modul `/founder` & `/database`; `MIDTRANS_SERVER_KEY` terisolasi di Supabase Secrets (tidak pernah memakai prefix `VITE_`). |
| **Lapis 3** | **Client Route & Session Guard** | `ProtectedRoute` memeriksa sesi, `isExpired`, RBAC dinamis, dan `business_type`; idle timer 2 jam; `storageAdapter` mengisolasi kunci `localStorage` per `tenant_id`. |
| **Lapis 4** | **Edge Function & Webhook Auth** | Bearer JWT check + active profile role check (`midtrans-license-checkout`), `SHA-512` `timingSafeEqual` (`midtrans-license-webhook`), per-connection secret (`bank-email-sync`), dan SHA-256 `rpos_live_` hash (`tenant-api`). |
| **Lapis 5** | **PostgREST Privilege Containment** | `REVOKE ALL` dari `anon` & `PUBLIC`; `TRUNCATE`, `REFERENCES`, `TRIGGER` dicabut dari `authenticated`; seluruh 5 views memakai `security_invoker = true`. |
| **Lapis 6** | **Row-Level Security (RLS) & Safe Projections** | RLS aktif pada 42 tabel; `branch_id = NULL` ditolak pada tabel operasional; `fn_get_pos_inventory_stock()` dan `fn_get_active_carwash_crew()` mencegah kebocoran HPP & gaji ke Kasir; `bank_email_connection_secrets` tertutup total (`USING (FALSE)`). |
| **Lapis 7** | **Trigger & Database Invariants** | `trg_protect_profile_role`, `trg_protect_tenants_sensitive_columns`, `trg_defer_check_journal_balance`, `trg_prevent_posted_journal_mutation`, `pg_advisory_xact_lock`, serta 32 batas panjang `octet_length`. |

---

## 5. Utang Teknis Arsitektur & Strategi Evolusi

Berdasarkan audit `docs/UIUX_REBRANDING_PLAN.md`, `docs/QA_ARCHITECTURE_AUDIT.md`, dan temuan migrasi basis data:
1. **4 God-Pages & Panggilan DB Langsung**: `HybridPOSPage.jsx` (5.264 baris), `Finance.jsx` (4.554 baris), `Admin.jsx` (4.084 baris), dan `Dashboard.jsx` (2.896 baris), serta ~184 panggilan `supabase.*` langsung di `src/pages/` sedang diekstrak bertahap ke layer `src/services/` dan `src/hooks/domain/` di bawah proteksi kontrak AST.
2. **Ketergantungan Bootstrapping Skema DB**: `supabase/migrations/` mengasumsikan 11 tabel dasar + 4 views dari `supabase/relaypos_unified_cloud_schema.sql` sudah tersedia (dibahas rinci di `07_DDD.md` & `12_DEPLOYMENT_PLAN.md`).
3. **Gating UI Skema B2 & Konfigurasi `verify_jwt`**: Pemisahan UI per tier (`TierUpgradeGate`) masih berada pada fase rencana (`planPricing.md`), sementara `tenant-api` dan `bank-email-sync` perlu deklarasi `verify_jwt = false` di `supabase/config.toml` atau flag `--no-verify-jwt` saat deploy agar tidak terblokir gateway JWT Supabase sebelum masuk ke logika auth kustomnya.
