# 06. Low-Level Design (LLD) — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-06-LLD` |
| **Produk** | RelayPOS (`jb-webapp`) |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |
| **Referensi Utama** | `src/services/*`, `src/context/*`, `src/utils/*`, `src/hooks/domain/*` |

---

## 1. Peta Struktur Modul (`src/`)

```text
src/
├── App.jsx                    # Router, ProtectedRoute, RootDispatcher, Global License Banner
├── index.css                  # 3-Layer Design Tokens + import print-contracts.css
├── supabaseClient.js          # Dual-mode switcher (Cloud @supabase/supabase-js vs localDbEngine)
├── constants/
│   ├── roles.js               # 7 ROLES, ROLE_PERMISSIONS, 10 CONFIGURABLE_ROLE_SWITCHES
│   ├── erpConfig.js           # COA default, konfigurasi tenant/branch default
│   └── pageFieldContracts.js  # Kontrak 18 halaman + subkomponen untuk AST lock
├── context/
│   ├── AuthContext.jsx        # Session, Google OAuth, tenant switching, Midtrans, idle logout (1.081 baris)
│   └── ThemeContext.jsx       # Per-user theme persistence (light/dark/auto)
├── hooks/domain/
│   └── useCarwashQueue.js     # State papan antrean carwash + Realtime subscription (debounced 250ms)
├── services/                  # 17 modul layanan domain & dual-mode adapter
├── utils/                     # Helper bisnis murni (printer, payroll, MAC, lisensi, AST validator, CSV safety)
├── components/                # UI primitives (14), table archetypes (4), layout shells, modal domain
└── pages/                     # 15+ halaman rute aplikasi (termasuk pages/pos/ & pages/dev/)
```

---

## 2. Katalog Detail Layanan (`src/services/` — 17 File) & Hook Domain

| File Service | Baris | Fungsi / Simbol Utama | Tanggung Jawab Teknis |
| :--- | :---: | :--- | :--- |
| `apiAdapter.js` | 687 | `BACKEND_PROVIDER`, `api.auth.*`, `api.master.*`, `api.transaksi.*` | Lapis abstraksi tunggal untuk autentikasi, master data, BOM deletion, transaksi POS, settlement, void, dan shift closing. |
| `localDbEngine.js` | 5.725 | `localSupabase`, `LocalDatabaseStore`, `LocalQueryBuilder`, `setActiveActorContext`, **22 RPC Emulator** | Mesin database in-memory + `localStorage` dengan chainable query builder, RLS simulator, SHA-256 auth, dan 22 emulator RPC. |
| `posService.js` | 514 | `PosCheckoutError`, `parseCheckoutError`, `executeCheckout`, `settlePendingBill`, `voidTransaction`, `closeCashierShift`, `recordMoneyExchange`, `validateCartStock` | Orkestrasi transaksi POS, manajemen `idempotency_key`/`settle_hash`, dan normalisasi error kode bisnis POS. |
| `generalLedgerService.js` | 807 | `calculateMovingAverageCost`, `GeneralLedgerService` (`getTrialBalance`, `getIncomeStatement`, `getBalanceSheet`, `getAccountLedger`, `backfillHistoricalJournals`) | Mesin akuntansi Double-Entry SAK EMKM dan valuasi persediaan MAC presisi 4 desimal. |
| `crmService.js` | 1.002 | `calculateRFMSegment`, `calculateLoyaltyStamps`, `aggregateCustomerCRMData`, `redeemCustomerReward`, `parseSpintax`, `compileWhatsAppTemplate`, `lookupCustomerByPlate` | Segmentasi RFM berbasis plat nomor, manajemen program stamp, klaim reward atomik, dan kompilasi pesan WhatsApp. |
| `financeService.js` | 79 | `getCustomFinanceOptions`, `saveCustomFinanceOption`, `fetchPocketBalances`, `fetchMasterCategories` | Pengambilan saldo kantong (`v_pocket_balances`), kategori master, dan opsi kas kustom per tenant. |
| `inventoryService.js` | 73 | `normalizeInventoryRow`, `fetchWarehouseInventory` | Pengambilan stok multi-gudang dengan fallback otomatis ke `fn_get_pos_inventory_stock` untuk peran Kasir (HPP di-null-kan). |
| `staffService.js` | 118 | `fetchStaffDirectory`, `fetchCarwashWagesData` | Paginasi data karyawan cuci, karyawan kantor, dan akun profil untuk perhitungan komisi & kasbon. |
| `consolidationService.js` | 234 | `getValidTransactions`, `calculateConsolidatedMetrics`, `calculateOutletBreakdown`, `calculateRevenueContribution` | Agregasi performa multi-cabang untuk `/konsolidasi`. |
| `founderService.js` | 110 | `calculateFounderPlatformMetrics`, `toggleTenantSubscriptionStatus`, `generateLicenseRenewalPayload` | Kalkulasi MRR/ARR platform, status langganan, dan payload perpanjangan untuk `/founder`. |
| `apiKeyService.js` | 108 | `API_KEY_SCOPES` (6 scopes), `getTenantApiBaseUrl`, `apiKeyService` (`listKeys`, `listBranches`, `createKey`, `revokeKey`) | Pengelolaan kunci API Enterprise (`rpos_live_...`) melalui RPC database. |
| `mandiriEmailParser.js` | 466 | `normalizeEmailIdentity`, `isTrustedMandiriSender`, `parseIdrDecimal4`, `extractAccountLast4`, `parseMandiriNotificationEmail` | Parser email notifikasi Bank Mandiri menjadi nominal 4 desimal, nomor referensi, dan 4 digit rekening. |
| `intelligenceEngineService.js` | 973 | `IntelligenceEngineService` (18 metode analisis & `calculateHistoricalComparison`) | Mesin analitik deterministik Zero-PII (keuangan, trafik per jam, sinergi carwash-cafe, kohort, elastisitas harga, deteksi anomali). |
| `aiContextBuilder.js` | 1.461 | `STRATEGY_PRESETS`, `getAdaptedPresets`, `MODULAR_DATA_GROUPS`, `AIContextBuilder` | Pembuat prompt Markdown & ekspor JSON bersih berdasarkan mode bisnis dan metrik AI Studio. |
| `storageAdapter.js` | 97 | `storageAdapter` (`buildKey`, `getItem`, `setItem`, `getJSON`, `setJSON`) | Isolasi `localStorage` dengan namespace `relaypos:<tenantId>:<key>`. |
| `rbacStore.js` | 87 | `PERMISSIONS`, `BUILTIN_ROLE_IDS`, `checkPermission` | Helper manajemen definisi izin dan pemeriksaan akses peran. |
| `demoMockSeed.js` | 1.053 | `DEMO_MOCK_SEED_VERSION`, `applyDevMockSeedData` | Injeksi dataset demo terstruktur (`syntheticSeedData.json`) untuk lingkungan lokal/pengujian. |
| `hooks/domain/useCarwashQueue.js` | — | `useCarwashQueue`, `subscribeCarwashQueueRealtime` | Hook status antrean carwash dan langganan Realtime Postgres ter-debounce 250ms. |

### Daftar 22 Emulator RPC di `localDbEngine.js`
`fn_get_pos_inventory_stock`, `fn_get_active_carwash_crew`, `redeem_customer_reward`, `fn_manage_tenant_staff`, `fn_resolve_login_email`, `fn_complete_google_oauth_flow`, `fn_complete_store_setup`, `fn_switch_active_tenant`, `fn_update_tenant_receipt_config`, `fn_update_tenant_role_overrides`, `fn_get_cashier_shift_preview`, `fn_close_cashier_shift`, `fn_create_owner_outlet`, `fn_execute_checkout`, `fn_record_cashier_money_exchange`, `fn_record_manual_cashflow`, `fn_mutate_manual_cashflow`, `fn_get_owner_consolidated_summary`, `fn_ingest_mandiri_normalized_tx`, `fn_post_bank_transaction_draft`, `fn_create_tenant_api_key`, dan `fn_revoke_tenant_api_key`.

---

## 3. Rancangan Algoritma & Komponen Inti

### 3.1 `AuthContext.jsx` (1.081 Baris)
- **Sinkronisasi Aktor**: Setiap perubahan `user` atau `profile` memanggil `setActiveActorContext(...)` untuk menyinkronkan isolasi mesin lokal dan penyimpanan browser.
- **Idle Auto-Logout**: Memasang listener aktivitas DOM (`mousemove`, `keydown`, `click`, `scroll`) dengan batas **2 jam** (`7.200.000 ms`) sebelum mengeksekusi `logout()`.
- **Routing Pembayaran Lisensi**: Pada mode Cloud memanggil `supabase.functions.invoke('midtrans-license-checkout')`; pada mode dev lokal memanggil `fetch('/__midtrans-dev/checkout')` (Vite proxy) atau simulasi lokal jika proxy tidak dikonfigurasi.

### 3.2 Mesin Printer Thermal Web Bluetooth ESC/POS (`src/utils/bluetoothPrinter.js`, 553 Baris)
- Mencari perangkat GATT dengan daftar UUID layanan printer thermal standar (`000018f0-...`, `e7810a71-...`, `49535343-...`, dll.).
- Mengubah objek struk (Bukti Order Drop-Off atau Bukti Pembayaran Lunas) menjadi byte array ESC/POS (`ESC @` init, `ESC a` alignment, `ESC !` bold/double-height, `GS V` auto-cut, `ESC p` cash drawer kick).
- Membagi payload menjadi *chunk* GATT (maks 20–512 byte per tulis sesuai MTU BLE) dengan jeda antar-chunk untuk mencegah buffer overflow pada printer kasir 58mm (32 karakter/baris) dan 80mm (48 karakter/baris).

### 3.3 Valuasi MAC & Sinkronisasi Dua Arah GL (`src/services/generalLedgerService.js`)
- `calculateMovingAverageCost(oldQty, oldCost, inQty, inPrice)`: Menangani kasus awal (`oldQty <= 0` → `inPrice`), mencegah pembagian nol, dan menjaga presisi hingga 4 angka di belakang koma.
- `GeneralLedgerService`: Mengagregasi `journal_entry_lines` menjadi Trial Balance, Income Statement (Pendapatan - HPP - Beban), dan Balance Sheet (`Total Aset === Total Liabilitas + Ekuitas + Laba Berjalan`).

### 3.4 Parser Email Mutasi Bank Mandiri (`src/services/mandiriEmailParser.js`)
- `isTrustedMandiriSender(email)`: Memvalidasi domain pengirim resmi Bank Mandiri (`bankmandiri.co.id`, dll.).
- `parseIdrDecimal4(raw)`: Menormalisasi format angka Indonesia (`1.250.000,00`) maupun internasional menjadi string desimal presisi 4 digit.
- `extractAccountLast4(body)`: Mengekstrak 4 digit terakhir nomor rekening yang disamarkan (`****1234` / `xxxx1234`) untuk dicocokkan ke `bank_account_bindings`.

---

## 4. Diagram State Machine Entitas Kritis

### 4.1 Siklus Hidup Struk (`struk.status_bayar`)

```mermaid
stateDiagram-v2
    [*] --> Pending : "fn_execute_checkout (Open Bill / Drop-Off)"
    [*] --> Selesai : "fn_execute_checkout (Bayar Lunas Langsung)"
    Pending --> Selesai : "fn_settle_pending_bill (Lunas + Optional biaya_inap)"
    Pending --> Batal : "fn_void_or_cancel_receipt (Restore Stok & Contra GL)"
    Selesai --> Batal : "fn_void_or_cancel_receipt (Restore Stok, Reversal Loyalty & GL)"
    Batal --> [*]
```

### 4.2 Siklus Hidup Antrean Carwash (`carwash.status_pengerjaan`)

```mermaid
stateDiagram-v2
    [*] --> Pending : "Masuk dari POS Carwash/Hybrid"
    Pending --> Proses : "Kru Mulai Pengerjaan di Bay"
    Proses --> Selesai : "Lolos Checklist QC 4 Titik"
    Selesai --> [*] : "Notifikasi WA Dikirim ke Pelanggan"
```

### 4.3 Siklus Hidup Draft Mutasi Bank Mandiri (`bank_transaction_drafts.review_status`)

```mermaid
stateDiagram-v2
    [*] --> READY : "Ingest Cocok 1 Pocket Binding"
    [*] --> NEEDS_REVIEW : "Nominal/Kategori Perlu Tinjauan"
    [*] --> AMBIGUOUS_POCKET : "Lebih dari 1 Binding Cocok"
    [*] --> IGNORED_UNBOUND_ACCOUNT : "last4 Tidak Terdaftar"
    [*] --> IGNORED_BEFORE_START_DATE : "Sebelum import_start_date"
    READY --> POSTED : "fn_post_bank_transaction_draft (Optimistic Lock Version)"
    NEEDS_REVIEW --> POSTED : "Owner Pilih Kantong & Posting"
    AMBIGUOUS_POCKET --> POSTED : "Owner Tentukan Kantong Target"
```

### 4.4 Siklus Hidup Order Pembayaran Lisensi (`license_payment_orders.status`)

```mermaid
stateDiagram-v2
    [*] --> PENDING : "midtrans-license-checkout (create)"
    PENDING --> PAID : "Webhook settlement/capture -> fn_fulfill_license_payment_order"
    PENDING --> EXPIRED : "Webhook expire"
    PENDING --> FAILED : "Webhook deny / cancel"
    PAID --> REFUNDED : "Webhook refund/chargeback -> fn_handle_license_payment_refund (SUSPENDED)"
```

---

## 5. Daftar Kode Error Domain & Batas Validasi Input

### 5.1 Kode Error & SQLSTATE Domain Utama
| Kode / Pesan Error | Lokasi Pembuat | Arti & Tindakan Penanganan |
| :--- | :--- | :--- |
| `UNAUTHORIZED_OR_INACTIVE` | Trigger / RPC Keamanan | Pengguna tidak terautentikasi atau `profiles.is_active = false`. Hentikan aksi & paksa logout. |
| `FORBIDDEN_ROLE_ESCALATION` | `fn_protect_profile_role_and_tenant` | Percobaan mengubah `role`, `branch_id`, atau `is_active` secara ilegal. |
| `IMMUTABLE_POSTED_JOURNAL` | `fn_prevent_posted_journal_mutation` | Percobaan UPDATE/DELETE pada jurnal `POSTED`. Gunakan jurnal pembalik (*contra reversal*). |
| `DOUBLE_ENTRY_VIOLATION` | `_fn_post_balanced_journal` / Deferred Trigger | Selisih $\sum \text{Debit} \neq \sum \text{Credit}$ atau jumlah baris < 2. Transaksi di-rollback otomatis. |
| `ACCOUNT_MAPPING_MISSING` | `fn_execute_checkout` / GL RPC | Kode akun CoA target belum tersedia untuk `tenant_id` bersangkutan. |
| `PRICE_MODIFICATION_FORBIDDEN` | `fn_settle_pending_bill` | Payload pelunasan mencoba mengubah diskon/pajak yang sudah terkunci di baris `struk`. |
| `40900 / IDEMPOTENCY_CONFLICT` | `fn_settle_pending_bill` | Pengulangan permintaan pelunasan bon dengan `settle_hash` berbeda untuk bon yang sedang/sudah diproses. |
| `LOYALTY_PROGRAM_UNAVAILABLE` | `redeem_customer_reward` | Program loyalitas nonaktif atau target stamp = 0. |
| `FORBIDDEN_CROSS_TENANT_REDEEM` | `redeem_customer_reward` | Aktor tenant lain mencoba menukarkan reward pada kendaraan tenant target. |
| `FEATURE_REQUIRES_ENTERPRISE` | `fn_create_tenant_api_key`, `fn_update_tenant_role_overrides` | Paket aktif tenant bukan `enterprise`. Tampilkan pesan upgrade paket. |
| `PRODUCTION_BLOCKED_IN_DEV` (503) | `scripts/midtransDevProxy.js` | Dev proxy menolak kunci Midtrans mode production agar tidak terjadi transaksi uang nyata saat development. |

### 5.2 Batas Panjang Input & Media (`20261207000002_input_length_and_media_bounds.sql`)
Migrasi `20261207000002` menegakkan **32 batasan `CHECK (octet_length(col) <= N) NOT VALID`** pada tabel `tenants`, `branches`, `profiles`, `stok_barang`, `daftar_harga_menu`, `carwash_packages`, `struk`, `cafe`, `carwash`, `pengeluaran`, `cashflow`, `crm_customers`, dan `beta_feedback`, termasuk batas **512 KB (`524288` byte)** untuk kolom `foto_url` berformat Base64 pada `stok_barang` dan `daftar_harga_menu` guna mencegah pembengkakan payload database dan serangan DoS penyimpanan.
