# 03. Software Requirement Specification (SRS) — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-03-SRS` |
| **Standar Acuan** | IEEE 830 / ISO/IEC/IEEE 29148 |
| **Produk** | RelayPOS (`jb-webapp`) |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |

---

## 1. Pendahuluan

### 1.1 Tujuan
Dokumen ini menetapkan spesifikasi formal kebutuhan fungsional (`FR`), antarmuka eksternal, aturan integritas matematis dan keamanan, serta kebutuhan non-fungsional (`NFR`) sistem **RelayPOS** sebagai acuan tunggal bagi tim pengembang, auditor keamanan, dan tim QA.

### 1.2 Ruang Lingkup Sistem
RelayPOS mencakup aplikasi web SPA React 19 (mode Cloud Supabase dan mode Local Engine), skema basis data PostgreSQL 17 dengan Row-Level Security (RLS), 4 Supabase Edge Functions (Deno 2), serta integrasi hardware printer thermal Web Bluetooth ESC/POS dan gateway pembayaran Midtrans.

### 1.3 Glosarium & Akronim
- **BOM (*Bill of Materials*)**: Daftar komposisi bahan baku (`resep`) yang dipotong otomatis saat menu cafe atau paket carwash terjual.
- **MAC (*Moving Average Cost*)**: Metode valuasi persediaan rata-rata bergerak setiap kali terjadi penerimaan barang masuk.
- **GL (*General Ledger*)**: Buku besar akuntansi berpasangan (`journal_entries` & `journal_entry_lines`) dengan invarian mutlak $\sum \text{Debit} = \sum \text{Credit}$.
- **SAK EMKM**: Standar Akuntansi Keuangan Entitas Mikro, Kecil, dan Menengah di Indonesia.
- **RLS (*Row-Level Security*)**: Kebijakan keamanan tingkat baris di PostgreSQL untuk memaksa isolasi `tenant_id` dan `branch_id`.
- **MCP (*Model Context Protocol*)**: Protokol JSON-RPC 2.0 untuk memaparkan alat baca data Zero-PII ke klien AI eksternal.
- **WIB**: Waktu Indonesia Barat (`Asia/Jakarta`, UTC+7).

---

## 2. Kebutuhan Antarmuka Eksternal

### 2.1 Antarmuka Pengguna (UI)
- Aplikasi web responsif berbasis React 19 + Tailwind CSS v4 dengan dukungan tema ganda (`light` Warm Architectural Paper dan `dark` Pure Carbon D1).
- Mendukung viewport Mobile (`390×844px`), Tablet (`1024×768px`), dan Desktop (`>=1280px`) tanpa *horizontal overflow*.
- Mendukung pencetakan fisik melalui dialog cetak browser (`@media print` untuk thermal 58mm/80mm dan laporan A4 `#print-area`).

### 2.2 Antarmuka Perangkat Keras (Hardware)
- **Printer Thermal Bluetooth ESC/POS**: Terhubung langsung dari browser melalui **Web Bluetooth API** (`src/utils/bluetoothPrinter.js`) menggunakan daftar UUID GATT printer standar, mendukung lebar 58mm (32 kolom) dan 80mm (48 kolom), chunked GATT write, perintah auto-cut, dan laci uang (*drawer kick*).

### 2.3 Antarmuka Perangkat Lunak & Layanan Eksternal
1. **Supabase Cloud (`jutidxobdedygmjngmcq.supabase.co`)**: PostgREST Data API (`max_rows = 1000`), GoTrue Auth (Email/Password & Google OAuth), Realtime WebSocket, dan Edge Runtime Deno 2.
2. **Midtrans Payment Gateway**: Snap API (`POST /snap/v1/transactions`), Core Status API (`GET /v2/{order_id}/status`), dan Webhook notifikasi dengan verifikasi SHA-512.
3. **Bank Mandiri Email Forwarder**: Mengirim payload transaksi email terstruktur ke Edge Function `bank-email-sync` menggunakan header rahasia `x-erpposs-webhook-secret`.
4. **Klien AI / Eksternal (REST & Remote MCP)**: Mengakses Edge Function `tenant-api` via `x-api-key` atau `Authorization: Bearer rpos_live_...`.

---

## 3. Spesifikasi Kebutuhan Fungsional (Functional Requirements)

| ID | Nama Kebutuhan | Spesifikasi Perilaku & Aturan Bisnis Wajib |
| :--- | :--- | :--- |
| **FR-01** | **Autentikasi Hybrid, Google OAuth & Sesi** | Sistem harus mendukung login staf via username/email + `tenantSlug` (`fn_resolve_login_email`) dan login/daftar Owner via Google OAuth (`fn_complete_google_oauth_flow`). Akun dengan `is_active = false` wajib ditolak (`UNAUTHORIZED_OR_INACTIVE`). Co-Owner hanya dapat mengklaim undangan jika `email_confirmed_at IS NOT NULL`. Sistem wajib melakukan logout otomatis setelah 2 jam tidak ada aktivitas pengguna. |
| **FR-02** | **Isolasi Multi-Tenant, Cabang & RBAC Dinamis** | Seluruh 42 tabel wajib mengaktifkan RLS. Kueri operasional (`struk`, `cafe`, `carwash`, `pengeluaran`) wajib memvalidasi `branch_id` melalui `fn_has_operational_branch_access` (menolak `branch_id IS NULL` bagi non-manajer). Peran `Admin` (Admin Cabang) terkunci pada 1 cabang, sedangkan `Admin Pusat` dan `Owner` mencakup seluruh cabang dalam 1 tenant. Perubahan peran sendiri dan penghapusan Owner aktif terakhir wajib ditolak trigger `fn_protect_profile_role_and_tenant` dengan `pg_advisory_xact_lock`. |
| **FR-03** | **Eksekusi Checkout POS Atomik & Idempoten** | `fn_execute_checkout` harus memproses pembuatan `struk`, item `cafe`, item `carwash`, pemotongan stok BOM, pencatatan `cashflow`, dan posting GL dalam satu transaksi ACID. Tanggal transaksi wajib menggunakan waktu `Asia/Jakarta` (WIB). Transaksi `SPLIT` wajib menolak total pembayaran melebihi `total_tagihan`. Pengiriman ulang dengan `payload_hash` yang sama harus bersifat idempoten tanpa memotong stok atau menggandakan jurnal. |
| **FR-04** | **Pelunasan Tagihan Pending (*Open Bill Settlement*)** | `fn_settle_pending_bill` wajib menggunakan `pg_advisory_xact_lock` dan `FOR UPDATE`, menjamin stok tidak terpotong dua kali, serta mengambil diskon dan pajak dari baris `struk` tersimpan (`PRICE_MODIFICATION_FORBIDDEN` jika dimanipulasi). Penambahan `biaya_inap` dibatasi maksimal **Rp 500.000** untuk Kasir dan **Rp 5.000.000** secara global, dan wajib dibukukan ke akun pendapatan layanan/carwash (`4103`/`4101`), bukan cafe (`4102`). Idempotensi pelunasan ditegakkan melalui `settle_hash` (`40900 IDEMPOTENCY_CONFLICT`). |
| **FR-05** | **Pembatalan Transaksi (*Zero Hard Delete Void*)** | `fn_void_or_cancel_receipt` dilarang menghapus baris `struk`. Sistem wajib mengubah status menjadi `Batal` dengan alasan tercatat, mengembalikan kuantitas `stok_barang` dan membersihkan log `barang_keluar` terkait, membatalkan stamp/klaim loyalitas dari struk tersebut, serta menerbitkan entri `cashflow` pembalik (`CF-VOID-`) dan jurnal pembalik GL. |
| **FR-06** | **Manajemen Antrean Carwash Real-Time** | Papan antrean `/queue` harus menyinkronkan status (`Pending`, `Proses`, `Selesai`) via Realtime terfilter `tenant_id` (debounced 250ms), mendukung prioritas `TUNGGU` vs `TINGGAL`, serta checklist QC 4 titik sebelum notifikasi WhatsApp dikirim. |
| **FR-07** | **Inventori Multi-Gudang, BOM & Valuasi MAC** | Sistem mengelola 3 divisi gudang (`CAFE`, `CARWASH`, `MERCHANDISE`) dengan `CHECK (stok >= 0)`. Setiap pembelian/restock (`barang_masuk`) memperbarui harga pokok menggunakan rumus: $$\text{HPP}_{\text{baru}} = \frac{(\text{Stok}_{\text{lama}} \times \text{HPP}_{\text{lama}}) + (\text{Qty}_{\text{masuk}} \times \text{Harga}_{\text{beli}})}{\text{Stok}_{\text{lama}} + \text{Qty}_{\text{masuk}}}$$ Penghapusan bahan baku yang direferensikan oleh resep wajib ditolak (`trg_prevent_delete_referenced_stock`). Kasir dilarang membaca kolom `harga_beli` dan wajib menggunakan RPC `fn_get_pos_inventory_stock()`. |
| **FR-08** | **Double-Entry General Ledger & Laporan SAK EMKM** | Setiap posting jurnal (`POSTED`) wajib memenuhi $\sum \text{Debit} = \sum \text{Credit}$ dan memiliki minimal 2 baris (ditegakkan deferred constraint triggers). Jurnal berstatus `POSTED` bersifat *immutable* (perubahan/penghapusan diblokir oleh trigger; koreksi dilakukan lewat jurnal pembalik). Sistem harus menghasilkan Neraca Saldo, Laba Rugi, Neraca Keuangan, dan Buku Besar dengan sinkronisasi dua arah untuk transaksi manual. |
| **FR-09** | **Tutup Shift Kasir & Tukar Uang Kas–Bank** | `fn_get_cashier_shift_preview` dan `fn_close_cashier_shift` harus menghitung ekspektasi kas laci berdasarkan tanggal WIB dengan memperhitungkan modal awal, penjualan tunai, penjualan digital, pengeluaran kasir, dan `tukar_uang_keluar`. Penukaran uang kas ke bank (`fn_record_cashier_money_exchange`) harus memposting jurnal seimbang antar-kantong. |
| **FR-10** | **Rekonsiliasi Mutasi Email Bank Mandiri** | Edge Function `bank-email-sync` wajib mengautentikasi `x-erpposs-webhook-secret` dengan perbandingan *constant-time*. `fn_ingest_mandiri_normalized_tx` wajib menjalankan deduplikasi 3 lapis (`provider_message_id`, `bank_reference`, cek manual cashflow), memetakan `account_last4` ke kantong `pos_balances`, dan memposting draft ke kas resmi hanya melalui `fn_post_bank_transaction_draft` dengan *optimistic locking* (`version`). |
| **FR-11** | **SDM, Komisi Kru Cut-Off 16–15 & Kasbon** | Sistem harus menghitung bagi hasil cuci mobil per pekerjaan untuk Anggota 1 & 2 sesuai periode cut-off tanggal 16 bulan lalu s.d. 15 bulan berjalan, memotong kasbon tercatat di `cashflow`/`pengeluaran`, dan menyembunyikan data gaji dari kasir via proyeksi `fn_get_active_carwash_crew()`. |
| **FR-12** | **CRM Pelanggan & Klaim Reward Atomik** | Sistem mengelompokkan pelanggan per plat nomor ke segmen RFM. Penukaran hadiah via `redeem_customer_reward` wajib: (a) mengunci plat dengan `pg_advisory_xact_lock`, (b) hanya menghitung `COUNT(DISTINCT id_struk)` yang berstatus lunas (`Selesai`/`Lunas`), (c) menegakkan idempotensi `request_key` dan `entitlement_seq`, serta (d) menolak jika program nonaktif. |
| **FR-13** | **Manajemen Lisensi Skema B2, Kuota & Midtrans Billing** | Sistem harus menegakkan kuota `max_branches` (`1/1/3`) dan `max_users` (`3/15/50`) di DB melalui trigger. Checkout Midtrans wajib menghitung harga dari katalog server (`SKEMA_B2_CATALOG`) dan memvalidasi `return_url` terhadap origin tepercaya. Webhook Midtrans wajib memverifikasi tanda tangan `SHA512(order_id + status_code + gross_amount + server_key)` dan toleransi nominal `< 0.005`, mencegah *tier-stacking* lintas tingkat, dan otomatis menangguhkan lisensi (`SUSPENDED`) bila terjadi refund/chargeback. |
| **FR-14** | **Konsolidasi Multi-Cabang & Founder Mission Control** | Owner dapat memantau ringkasan omzet dan beban lintas cabang tanpa duplikasi kasbon/transfer internal/void melalui `fn_get_owner_consolidated_summary`. Super Admin mengelola tenant, perpanjangan manual (`fn_founder_update_tenant_license`), dan `beta_feedback` pada konsol `/founder` yang hanya dikompilasi bila `VITE_ENABLE_FOUNDER_CONSOLE=true`. |
| **FR-15** | **AI Insights & Tenant API/MCP Gateway (Zero-PII)** | `IntelligenceEngineService` menghitung metrik bisnis dan anomali deterministik tanpa mengirim PII. Tenant Enterprise dapat menerbitkan API Key (`rpos_live_...`, disimpan sebagai hash SHA-256) dengan cakupan granuler (`6` scope `read:*`) untuk mengakses REST `/v1/*` dan Remote MCP `POST /mcp` (`6` tools baca-saja) via `fn_api_query_tenant_data`. |
| **FR-16** | **Validasi Panjang Input & Parity Dual-Mode** | Basis data harus menegakkan 32 batasan `octet_length` pada kolom teks bebas dan batas 512 KB untuk `foto_url` Base64 (`20261207000002`). Seluruh alur utama di mode Cloud harus memiliki paritas perilaku di `localDbEngine.js` (22 RPC emulator). |

---

## 4. Spesifikasi Kebutuhan Non-Fungsional (NFR)

### 4.1 Performa (`NFR-PERF`)
- **NFR-PERF-01**: Kalkulasi laporan SAK EMKM (Trial Balance, P&L, Balance Sheet) pada 20.000 baris jurnal in-memory selesai dalam **< 200 ms** (terukur pada benchmark `stress_test_audit.js`: **33,90 ms**).
- **NFR-PERF-02**: Kueri multi-filter transaksi (10.000 baris) pada mesin lokal selesai dalam **< 50 ms** (terukur: **14,32 ms**), dan alokasi heap rata-rata tidak melebihi **1 KB/record** (terukur: **0,70 KB/record**).
- **NFR-PERF-03**: Waktu *page load* utama pada pengujian Web Vitals E2E (`qa_tahap4_a11y_perf_and_rbac_e2e.mjs`) harus berada di bawah anggaran **2.000 ms**.
- **NFR-PERF-04**: Kebijakan RLS menggunakan optimasi `(SELECT current_tenant_id())` (*initPlan*) dan indeks foreign key eksplisit untuk menghindari pemindaian berulang per baris di PostgreSQL 17.

### 4.2 Keamanan (`NFR-SEC`)
- **NFR-SEC-01**: **Zero `FLOAT` Money** — Seluruh kolom uang dan stok wajib bertipe `NUMERIC(18,4)`, `NUMERIC(15,2)`, atau `BIGINT`.
- **NFR-SEC-02**: **Fail-Closed & Least Privilege** — Seluruh 42 tabel mengaktifkan RLS; akses `anon` & `PUBLIC` dicabut; `TRUNCATE/REFERENCES/TRIGGER` dicabut dari `authenticated`; seluruh 5 view memakai `security_invoker = true`; seluruh fungsi `SECURITY DEFINER` mengunci `SET search_path`.
- **NFR-SEC-03**: **Proteksi Kredensial & HTTP Headers** — Rahasia bank (`bank_email_connection_secrets`) diblokir total dari klien (`USING (FALSE)`). HTTP header produksi di `public/_headers` wajib menegakkan `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security`, dan `Content-Security-Policy` ketat (`object-src 'none'`, `frame-ancestors 'none'`).
- **NFR-SEC-04**: **Kriptografi API Key & Vault** — API Key tenant di-hash dengan SHA-256; vault lokal (`scripts/vault.mjs`) memakai **AES-256-GCM + scrypt** (`N=16384, r=8, p=1`), dan vault Supabase Windows memakai DPAPI `CurrentUser`.
- **NFR-SEC-05**: **Anti-Injection Ekspor CSV** — Ekspor CSV pada Finance dan CRM wajib menetralkan karakter awal berbahaya (`=`, `+`, `-`, `@`) via `csvSafety.js`.

### 4.3 Keandalan & Integritas Data (`NFR-REL`)
- **NFR-REL-01**: Seluruh operasi checkout, pelunasan bon, void, tutup shift, dan mutasi kas manual berjalan atomik ACID.
- **NFR-REL-02**: Idempotensi transaksi dijamin pada 3 titik: `struk.payload_hash`, `struk.settle_hash`, dan `crm_loyalty_logs.request_key` + `bank_email_messages(connection_id, provider_message_id)`.
- **NFR-REL-03**: Semua skrip UI/halaman wajib lulus audit AST `verifyNoUndeclaredVars.js` (0 `ReferenceError` akibat variabel tak terdeklarasi).

### 4.4 Aksesibilitas & Usabilitas (`NFR-ACC`)
- **NFR-ACC-01**: Memenuhi standar **WCAG 2.2 AA** (rasio kontras teks >= 4.5:1 pada light & dark mode, navigasi keyboard penuh, landmark semantik, dialog `role="dialog" aria-modal="true"`, serta dukungan `prefers-reduced-motion: reduce`).
- **NFR-ACC-02**: Target sentuh minimum `44×44px` dan ukuran font input/select mobile `>=16px` untuk mencegah *auto-zoom* pada perangkat Android/iOS kasir.

### 4.5 Kepatuhan & Pemeliharaan (`NFR-COMP` & `NFR-MAINT`)
- **NFR-COMP-01**: Format laporan keuangan sesuai struktur **SAK EMKM** (Neraca Saldo, Laba Rugi, Neraca).
- **NFR-MAINT-01**: Setiap halaman dan subkomponen interaktif dijaga oleh kontrak 5 lapis (`pageFieldContracts.js` & `schemaFormParity.test.js`) serta gerbang CI 3 tahap (`.github/workflows/qa-release-gate.yml`).

---

## 5. Matriks Keterlacakan (`BR -> FR -> Verifikasi`)

| Business Req | Functional / NFR | Mekanisme Implementasi Kunci | Bukti Verifikasi Utama |
| :--- | :--- | :--- | :--- |
| `BR-01`, `BR-02` | `FR-01`, `FR-02`, `NFR-SEC-02` | 42 RLS tabel, `fn_protect_profile_role_and_tenant`, 7 peran + 10 overrides | `pr2`–`pr6` SQL Harnesses, `qa_tahap4_a11y_perf_and_rbac_e2e.mjs` |
| `BR-03`, `BR-04` | `FR-03`–`FR-06`, `NFR-REL-01/02` | `fn_execute_checkout`, `fn_settle_pending_bill`, `fn_void_or_cancel_receipt`, `bluetoothPrinter.js` | `checkout_isolation.sql`, `pending_settlement_isolation.sql`, `qa_tahap3` |
| `BR-05` | `FR-07`, `NFR-SEC-01` | `stok_barang`, `resep`, `calculateMovingAverageCost`, `fn_get_pos_inventory_stock` | `generalLedger.test.js`, `verify_batch2_integrity.py` |
| `BR-06`, `BR-07` | `FR-08`–`FR-10`, `NFR-COMP-01` | `journal_entries`/`lines` deferred triggers, `v_pocket_balances`, `bank-email-sync` | `bank_mandiri_email_integration.sql`, `fase_a` GL tests |
| `BR-08`, `BR-09` | `FR-11`, `FR-12` | `karyawan_cuci`, `payrollHelpers.js`, `redeem_customer_reward` | `pr4_reward_rpc_harness.sql`, `payrollHelpers.test.js` |
| `BR-10`, `BR-11` | `FR-13`, `FR-14` | `fn_resolve_tier_profile`, `midtrans-license-checkout`/`webhook`, `Founder.jsx` | `midtransDevProxy.test.js`, `e2e_founder_full_audit.mjs` |
| `BR-12` | `FR-15` | `IntelligenceEngineService`, `tenant_api_keys`, `tenant-api` (REST & MCP) | `deno check`, `apiKeyService` unit tests |
| `BR-13`, `BR-14` | `FR-16`, `NFR-PERF`, `NFR-ACC` | `localDbEngine.js`, `VITE_ENABLE_FOUNDER_CONSOLE`, `print-contracts.css` | `qa-release-gate.yml` (115 Vitest + 4 Playwright + Oxlint + AST) |
