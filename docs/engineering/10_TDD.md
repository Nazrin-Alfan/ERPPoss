# 10. Technical Design Document (TDD) — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-10-TDD` |
| **Produk** | RelayPOS (`jb-webapp`) |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |
| **Fokus** | Desain Teknis Mendalam 8 Subsistem Kritis |

---

## 1. Pipeline Checkout Atomik, Settlement Bon Pending & Void

### 1.1 `fn_execute_checkout` (`20261202000002` + `20261206000001`)
1. **Validasi Konteks**: Memeriksa `auth.uid()`, `profiles.is_active = TRUE`, akses cabang (`fn_has_operational_branch_access` menolak `NULL`), dan status lisensi aktif.
2. **Idempotensi & Zona Waktu**: Memeriksa `struk.payload_hash` untuk `tenant_id` terkait; jika sudah ada, mengembalikan hasil transaksi sebelumnya tanpa efek samping. Tanggal transaksi dihitung dalam zona waktu `Asia/Jakarta` (WIB).
3. **Mutasi POS & BOM Dual-Divisi**: Menyisipkan header `struk`, item `cafe`, dan item `carwash`. Loop BOM memotong `stok_barang` dan mencatat `barang_keluar` (`biaya_satuan`, `total_biaya`) baik untuk resep menu Cafe maupun resep chemical paket Carwash, lalu menyematkan snapshot `struk.total_cogs` dan `cogs_status`.
4. **Pembayaran, Split Guard & GL**: Jika lunas (`Selesai`), memvalidasi agar total komponen `SPLIT` (`nominal_cash + nominal_qris + nominal_transfer`) tidak melebihi `total_tagihan`, mencatat `cashflow` ke `pocket_id` terkait, dan memanggil `_fn_post_balanced_journal()` dengan penjagaan eksplisit `ACCOUNT_MAPPING_MISSING` jika kode akun CoA belum ada.
5. **Klaim Reward Terintegrasi**: Jika payload menyertakan penukaran reward, `redeem_customer_reward` dipanggil di dalam transaksi ACID yang sama.

### 1.2 `fn_settle_pending_bill` & `fn_void_or_cancel_receipt`
- **Settlement (`fn_settle_pending_bill`)**: Menggunakan `pg_advisory_xact_lock(hashtext(tenant_id || ':' || id_struk))` + `SELECT ... FOR UPDATE` pada `struk`. Memeriksa `settle_hash` kanonikal JSONB MD5 (menolak replay berbeda dengan `40900 IDEMPOTENCY_CONFLICT`). Diskon dan pajak diambil mutlak dari kolom `struk` tersimpan (`PRICE_MODIFICATION_FORBIDDEN` bila payload mencoba memodifikasi). Tambahan `biaya_inap` dibatasi Rp 500.000 (Kasir) dan Rp 5.000.000 (global), lalu dijurnal ke akun pendapatan layanan (`4103`/`4101`), bukan Cafe (`4102`). Tidak memotong stok ulang.
- **Void (`fn_void_or_cancel_receipt`)**: Mengubah status `struk` menjadi `'Batal'` (*Zero Hard Delete*), memulihkan stok `stok_barang` dan menghapus `barang_keluar` (pencocokan word-boundary regex pada `keterangan`), membatalkan log loyalitas & klaim reward dari `id_struk` tersebut, serta memposting `cashflow` pembalik (`CF-VOID-`) dan jurnal pembalik GL.

---

## 2. Double-Entry General Ledger, Immutability & Valuasi MAC

- **Deferred Balance Enforcement (`005_enforce_ledger_and_fk_invariants.sql`)**: Trigger `trg_defer_check_journal_balance` dan `trg_defer_check_lines_balance` dieksekusi sebagai `CONSTRAINT TRIGGER DEFERRABLE INITIALLY DEFERRED` di akhir transaksi untuk menjamin `SUM(debit) == SUM(credit)` dan minimal 2 baris saat `status = 'POSTED'`.
- **Immutability (`009` & `20261107000002`)**: Trigger `trg_prevent_posted_journal_mutation` mengizinkan transisi `DRAFT -> POSTED` (`RETURN NEW`), tetapi melempar `IMMUTABLE_POSTED_JOURNAL` untuk setiap upaya `UPDATE` atau `DELETE` pada header/baris yang sudah berstatus `POSTED`.
- **Sinkronisasi Dua Arah `pengeluaran` (`20261204000001`)**: Setiap perubahan `pengeluaran` otomatis menyinkronkan `cashflow` dan membalik jurnal lama melalui `_fn_reverse_unreversed_journals()` sebelum menerbitkan jurnal baru via `_fn_post_balanced_journal()`.
- **Valuasi MAC (`generalLedgerService.js` & `barang_masuk`)**: Setiap penerimaan barang menghitung rata-rata bergerak `(oldQty * oldCost + inQty * inPrice) / (oldQty + inQty)` hingga 4 angka desimal. Penghapusan `barang_masuk` membalik penambahan stok dengan penjagaan `tenant_id`.

---

## 3. Multi-Tenant RLS, Dynamic Role Overrides & Proyeksi Aman Kasir

- **Konteks & Isolasi Cabang**: `current_tenant_id()` dan `current_branch_id()` digabungkan dengan helper terpisah `fn_has_operational_branch_access()` (menolak `branch_id IS NULL` untuk data operasional) dan `fn_has_shared_catalog_access()` (mengizinkan katalog tingkat tenant).
- **Dynamic Role Overrides (`20261129000001` & `20261206000001`)**: `tenants.role_overrides` JSONB hanya dapat dimutasi lewat `fn_update_tenant_role_overrides` (dibatasi gate Enterprise `custom_roles`). Fungsi `fn_sanitize_role_overrides()` membuang kunci di luar daftar putih 10 `CONFIGURABLE_ROLE_SWITCHES`, dan `fn_tenant_role_allows()` mengevaluasi override langsung di dalam kebijakan RLS tabel terkait.
- **Proyeksi Aman Kasir (`20261107000002`)**: Kebijakan `stok_select_policy` menutup `SELECT` langsung `stok_barang` dari Kasir; Kasir memanggil `fn_get_pos_inventory_stock()` (tanpa `harga_beli`) dan `fn_get_active_carwash_crew()` (hanya `id, nama, is_active`, tanpa gaji).

---

## 4. Dual-Mode Offline Engine (`localDbEngine.js`, 5.725 Baris)

- **Arsitektur Emulasi**: `LocalDatabaseStore` menyimpan seluruh 42 tabel di memori dengan persistensi `localStorage` ter-debounce `300 ms` (mencegah *main-thread freeze* saat serialisasi ribuan record).
- **Paritas Query & RLS**: `LocalQueryBuilder` mengemulasi `.select()`, `.insert()`, `.update()`, `.upsert()`, `.delete()`, filter berantai (`.eq`, `.in`, `.gte`, `.lte`, `.ilike`), `{ count: 'exact' }`, dan auto-join relasi bersarang (`struk -> cafe[], carwash[]`).
- **Actor Context Enforcement**: Fungsi `setActiveActorContext()` menyinkronkan `userId`, `tenantId`, `branchId`, dan `role` dari `AuthContext`, sehingga `_executeSelect` dan `_executeUpsert` menolak akses lintas-tenant serta men-strip `harga_beli` dari Kasir persis seperti RLS PostgreSQL Cloud.
- **22 Emulator RPC**: Menjamin alur POS, settlement, void, shift closing, GL manual, konsolidasi, bank inbox, dan API key berjalan konsisten pada mode offline maupun CI E2E.

---

## 5. Midtrans Skema B2 Billing Engine, Anti-Tier-Stacking & Refund

- **Single Source of Truth (`fn_resolve_tier_profile`)**: Memetakan `starter` (`1/3`), `pro` (`1/15`), `enterprise` (`3/50`), dan `trial` (`1/15` + flag trial) beserta peta JSONB `features` di tingkat SQL `IMMUTABLE`.
- **Anti-Tier-Stacking (`20261206000001`)**: Baik `fn_activate_license_key` maupun `fn_fulfill_license_payment_order` memeriksa `tier` aktif saat ini. Jika tenant melakukan perubahan tier (mis. `starter -> pro` atau `enterprise -> pro`), masa aktif tidak dijumlahkan/ditumpuk dari sisa hari tier lama, melainkan dihitung bersih dari waktu aktivasi (`NOW() + duration_days`) agar sisa hari paket murah tidak memperpanjang paket lebih mahal secara curang.
- **Automated Refund Suspension (`fn_handle_license_payment_refund`)**: Webhook Midtrans dengan status `refund`, `partial_refund`, atau `chargeback` otomatis menandai order sebagai `REFUNDED` dan mengubah status `tenant_licenses` terkait menjadi `SUSPENDED`.

---

## 6. Analitik Zero-PII (`IntelligenceEngineService`) & Gateway REST/MCP

- **Mesin Analitik Lokal (`src/services/intelligenceEngineService.js`)**: Menyediakan 18 metode deterministik di sisi browser (Margin Kontribusi, Trafik Per Jam, Sinergi Cross-Selling Carwash–Cafe, Analisis Kohort Retensi, Elastisitas Harga, Turnover Inventori, serta Deteksi Anomali Z-Score/IQR) yang disusun oleh `AIContextBuilder` menjadi prompt Markdown terstruktur tanpa PII.
- **Gateway Eksternal (`supabase/functions/tenant-api/gateway.ts` + `fn_api_query_tenant_data`)**:
  - Kunci API menggunakan format `rpos_live_<40hex>` dan di-hash dengan WebCrypto `SHA-256`.
  - RPC `fn_api_query_tenant_data` hanya dapat dipanggil `service_role`, memeriksa `is_active`, kedaluwarsa kunci, scope spesifik, `branch_id` jika terkunci cabang, dan hak Enterprise `api_gateway` (termasuk grace 7 hari).
  - Menjawab request REST maupun MCP `2025-03-26` dengan `Cache-Control: no-store` dan tanpa kolom PII pelanggan (`no_telepon`, `email`, `nama` pribadi disanitasi/diagregasi).

---

## 7. Web Bluetooth ESC/POS Engine & Kontrak Cetak Terisolasi

- **Web Bluetooth (`src/utils/bluetoothPrinter.js`)**: Menggunakan `navigator.bluetooth.requestDevice` untuk mendeteksi karakteristik GATT *write/writeWithoutResponse*. Mengonversi string teks struk berformat monospace 32-kolom (58mm) atau 48-kolom (80mm) menjadi byte buffer ESC/POS, mengirimnya dalam potongan kecil (*chunked transfer*) agar kompatibel dengan printer thermal portable murah (VSC, Panda, Eppos, Bellav) tanpa aplikasi perantara RawBT dan 100% bebas watermark pihak ketiga.
- **Fallback HTML Print (`src/styles/print-contracts.css`)**: Memakai `ReactDOM.createPortal` ke `.thermal-print-only` dengan class `body.has-thermal-receipt` yang menyembunyikan `#root` saat `@media print`.

---

## 8. Strangler-Fig Refactoring & 5-Layer AST/Schema Contract Lock

Untuk mengamankan refactor bertahap pada 4 *God-Pages* (`HybridPOSPage`, `Finance`, `Admin`, `Dashboard`), tim rekayasa menerapkan 5 lapis penguncian kontrak otomatis:
1. **Static AST Scope Gate (`scripts/verifyNoUndeclaredVars.js`)**: Mem-parsing seluruh JSX/JS menggunakan Oxc parser Vite (`transformWithOxc` + `parseAst`) untuk menangkap variabel tak terdeklarasi sebelum runtime.
2. **Page & Subcomponent Contract Registry (`src/constants/pageFieldContracts.js`)**: Mendefinisikan kontrak 18 halaman + 24 subkomponen interaktif (`renderedComponents`, `inputBindings`, `wiredHandlers`, `dbColumns`, `printContracts`).
3. **AST Contract Validator (`src/utils/astContractValidator.js` + `pageFieldContracts.test.js`)**: Memastikan binding input benar-benar terpasang ke JSX dan payload mutasi (kebal terhadap state mati), lengkap dengan 5 tes *negative mutation guard*.
4. **SQL Schema–Form Parity (`schemaFormParity.test.js`)**: Mem-parsing `CREATE TABLE` dan `ALTER TABLE ADD COLUMN` di seluruh 54 migrasi SQL untuk memastikan setiap kolom `dbColumns` di kontrak UI eksis di DDL nyata dan tabel operasional memiliki `tenant_id`.
5. **Live DOM Contract E2E (`qa_phase1_5_field_section_e2e.mjs`)**: Memverifikasi 15 skenario rendering field, modal, `#print-area`, dan `tabular-nums` secara nyata di Chromium.
