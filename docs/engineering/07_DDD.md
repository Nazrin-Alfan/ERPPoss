# 07. Database Design Document (DDD) — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-07-DDD` |
| **Mesin Basis Data** | PostgreSQL 17 (Supabase Cloud `jutidxobdedygmjngmcq`) |
| **Inventaris Aktual** | **42 Tabel (100% RLS)** · **5 Views (`security_invoker`)** · **30 Triggers** · **85 RPC** · **54 Migrasi** |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |

---

## 1. Standar Desain Basis Data & Bootstrapping Kritis

### 1.1 Konvensi Tipe Data, Foreign Key & RLS
- **Presisi Finansial Mutlak**: Seluruh kolom uang dan kuantitas menggunakan `NUMERIC(18,4)`, `NUMERIC(15,2)`, atau `BIGINT` (`0` kolom `FLOAT`/`REAL`).
- **Composite Foreign Keys**: Tabel tenant/cabang memakai kunci unik `(tenant_id, id)` untuk menegakkan integritas referensi lintas tabel tanpa memungkinkan penautan baris milik tenant lain (mis. `fk_cashflow_pocket_composite`, `journal_entry_lines -> journal_entries`, `pos_balances -> branches/chart_of_accounts`, `bank_* -> bank_email_connections`).
- **Optimasi RLS (`initPlan`)**: Kebijakan RLS menggunakan pola `(SELECT current_tenant_id())` agar PostgreSQL mengevaluasi konteks sekali per statement, bukan per baris.
- **Keamanan Role `anon`/`PUBLIC`**: Seluruh akses `anon` dan `PUBLIC` dicabut; `TRUNCATE`, `REFERENCES`, dan `TRIGGER` dicabut dari `authenticated`.

### 1.2 Peringatan Bootstrapping Skema Kosong (CRITICAL)
> **Temuan Teknis Kritis**: File `001_initial_relaypos_cloud_schema.sql` hanya mendefinisikan **18 tabel**. Sebanyak **11 tabel dasar** (`tenant_licenses`, `kasir`, `metode_bayar`, `diskon`, `barang_masuk`, `karyawan_cuci`, `karyawan_kantor`, `crm_customers`, `crm_loyalty_programs`, `crm_loyalty_logs`, `customer_reward_claims`) dan **4 view kompatibilitas** (`bahan_baku`, `transaksi`, `akun_keuangan`, `finance_summary`) hanya didefinisikan di **`supabase/relaypos_unified_cloud_schema.sql`**.
>
> Oleh karena itu, inisialisasi database PostgreSQL kosong **WAJIB** mengeksekusi `supabase/relaypos_unified_cloud_schema.sql` terlebih dahulu sebelum menjalankan `supabase/migrations/` secara berurutan.

---

## 2. Diagram Entity-Relationship (ERD) 4 Domain Inti

```mermaid
erDiagram
    tenants ||--o{ branches : "memiliki"
    tenants ||--o{ profiles : "mempekerjakan"
    tenants ||--o{ tenant_memberships : "keanggotaan"
    tenants ||--o{ tenant_invitations : "mengundang Co-Owner"
    tenants ||--o{ tenant_licenses : "berlangganan"
    tenants ||--o{ license_payment_orders : "checkout Midtrans"
    tenants ||--o{ tenant_api_keys : "akses API/MCP"
    branches ||--o{ pos_balances : "kantong kas/bank"

    struk ||--o{ cafe : "berisi item F&B"
    struk ||--o{ carwash : "berisi jasa cuci"
    daftar_harga_menu ||--o{ resep : "komposisi BOM"
    carwash_packages ||--o{ resep : "chemical BOM"
    stok_barang ||--o{ resep : "bahan baku"
    stok_barang ||--o{ barang_masuk : "restock MAC"
    stok_barang ||--o{ barang_keluar : "pemakaian BOM"

    chart_of_accounts ||--o{ journal_entry_lines : "klasifikasi akun"
    journal_entries ||--o{ journal_entry_lines : "baris Debit=Credit"
    pos_balances ||--o{ cashflow : "mutasi pocket_id"
    cashflow ||--o| pengeluaran : "sinkronisasi id_cashflow"
    bank_email_connections ||--o{ bank_account_bindings : "last4 -> pocket"
    bank_email_connections ||--o{ bank_email_messages : "email masuk"
    bank_email_messages ||--o{ bank_transaction_drafts : "draft posting"

    karyawan_cuci ||--o{ carwash : "komisi Anggota 1 & 2"
    crm_loyalty_programs ||--o{ customer_reward_claims : "program hadiah"
    struk ||--o{ crm_loyalty_logs : "stamp & klaim lunas"
```

---

## 3. Kamus Data Lengkap 42 Tabel (8 Domain)

### Domain 1: Organisasi, Keanggotaan & Akses (5 Tabel)
| # | Tabel | Primary Key | Kunci Tenant / Cabang | Kolom & Constraint Penting | Strategi RLS |
| :---: | :--- | :--- | :--- | :--- | :--- |
| 1 | `tenants` | `id UUID` | — | `nama`, `slug`, `plan`, `status`, `business_type`, `is_test_tenant`, `onboarding_completed`, `receipt_config` JSONB, `role_overrides` JSONB; trigger `trg_protect_tenants_sensitive_columns` | SELECT milik sendiri/member/Super Admin; UPDATE Owner/Super Admin; DELETE Super Admin |
| 2 | `branches` | `id UUID` | `tenant_id` | `nama`, `kode`, `alamat`, `is_main`, `is_active`; `UQ (tenant_id, id)`; trigger kuota cabang | Baca tenant-wide; tulis manajemen |
| 3 | `profiles` | `id UUID` (`auth.users.id`) | `tenant_id`, `branch_id` | `nama`, `email`, `role` (`CHECK` 7 peran), `is_active`; trigger `trg_protect_profile_role` (anti-eskalasi & kunci Owner terakhir) | Baca terisolasi tenant; DELETE dicabut dari `authenticated` |
| 4 | `tenant_memberships` | `(user_id, tenant_id)` | `tenant_id`, `branch_id` | `role`, `is_default`; FK `tenants(id)` CASCADE, `branches(id)` SET NULL | Baca milik sendiri/Super Admin; tulis via RPC `SECURITY DEFINER` |
| 5 | `tenant_invitations` | `id UUID` | `tenant_id` | `email`, `role` (`CHECK ('Owner')`), `status`, `expires_at`, `invited_by`, `accepted_by`; partial UQ `(tenant_id, lower(email)) WHERE status='pending'` | SELECT/INSERT/UPDATE Owner/Super Admin (`WITH CHECK` terkunci ke tenant pemilik) |

### Domain 2: Lisensi, Penagihan Midtrans & API Gateway (4 Tabel)
| # | Tabel | Primary Key | Kunci Tenant / Cabang | Kolom & Tipe Moneter / Constraint | Strategi RLS |
| :---: | :--- | :--- | :--- | :--- | :--- |
| 6 | `tenant_licenses` | `id UUID` | `tenant_id` | `license_key`, `plan`, `tier`, `status`, `max_branches`, `max_users`, `features` JSONB, `valid_until`, `expires_at`, `notes` | SELECT Owner/member/Super Admin; tulis Super Admin / RPC |
| 7 | `license_keys` | `key_code VARCHAR(64)` | `used_by_tenant_id` | `tier`, `max_branches`, `max_users`, `duration_days`, `is_used`, `is_test`, `is_revoked`, `revocation_reason` | Dicabut dari `anon`/`authenticated`; Super Admin & `service_role` |
| 8 | `license_payment_orders` | `id UUID` | `tenant_id` | `order_id` UQ, `tier_code`, `billing_cycle`, `duration_days`, `amount BIGINT (>0)`, `status` (`PENDING/PAID/EXPIRED/FAILED/REFUNDED`), `snap_token`, `raw_notification` JSONB | SELECT-only untuk Owner & Super Admin; tulis `service_role` only |
| 9 | `tenant_api_keys` | `id UUID` | `tenant_id`, `branch_id` | `name`, `key_prefix`, `key_hash` UQ (SHA-256), `scopes TEXT[]`, `is_active`, `expires_at`, `last_used_at` | SELECT-only untuk `fn_is_tenant_wide_manager()`; tulis via RPC |

### Domain 3: Akuntansi, Buku Besar & Keuangan (7 Tabel)
| # | Tabel | Primary Key | Kunci Tenant / Cabang | Kolom & Tipe Moneter / Constraint | Strategi RLS |
| :---: | :--- | :--- | :--- | :--- | :--- |
| 10 | `chart_of_accounts` | `id UUID` | `tenant_id` | `kode_akun`, `nama_akun`, `tipe`, `kategori`, `saldo_normal`, `saldo_awal NUMERIC(18,4)`, `UQ (tenant_id, id)` & `(tenant_id, kode_akun)` | SELECT Owner/Admin Pusat/Super Admin (+ override); tulis Owner/Super Admin |
| 11 | `pos_balances` | `id UUID` | `tenant_id`, `branch_id` | `pos`, `label`, `tipe`, `account_id`, `balance NUMERIC(18,4)`; composite FK `branches` & `chart_of_accounts`; `UQ NULLS NOT DISTINCT (tenant_id, branch_id, pos)` | Manajemen/Admin Pusat/Owner; Kasir diblokir dari base table |
| 12 | `master_categories` | `id UUID` | `tenant_id` | `nama_kategori`, `jenis`, `tipe`, `boleh_kasir`, `account_id` FK `chart_of_accounts` | SELECT tenant-wide; tulis Owner/Admin Pusat (+ override) |
| 13 | `journal_entries` | `id UUID` | `tenant_id`, `branch_id` | `entry_no`, `date`, `memo`, `total_amount NUMERIC(18,4)`, `status` (`DRAFT/POSTED`); trigger balance + immutability | SELECT Owner/Admin Pusat/Super Admin (+ override); mutasi `POSTED` ditolak trigger |
| 14 | `journal_entry_lines` | `id UUID` | `tenant_id` | `debit NUMERIC(18,4)`, `credit NUMERIC(18,4)`; composite FK `journal_entries` & `chart_of_accounts` | Sama dengan `journal_entries` |
| 15 | `cashflow` | `id UUID` | `tenant_id`, `branch_id` | `pemasukan`, `pengeluaran`, `saldo_kas`, `qty` `NUMERIC(18,4)`, `pocket_id`, `id_sumber`; composite FK `(tenant_id, pocket_id)->pos_balances` | Manajemen cabang / Owner; Kasir ditolak |
| 16 | `pengeluaran` | `id UUID` | `tenant_id`, `branch_id` | `nominal`, `qty` `NUMERIC(18,4)`, `id_pengeluaran`, `id_cashflow` composite FK `cashflow`, `apakah_stok`, `id_bahan_baku`, `pos` | Branch-scoped; Kasir hanya edit/hapus hari yang sama (WIB) |

### Domain 4: POS & Operasional Penjualan (3 Tabel)
| # | Tabel | Primary Key | Kunci Tenant / Cabang | Kolom & Tipe Moneter / Constraint | Strategi RLS |
| :---: | :--- | :--- | :--- | :--- | :--- |
| 17 | `struk` | `id UUID` | `tenant_id`, `branch_id` | `total_tagihan`, `nominal_cash/qris/transfer`, `diskon_*`, `pajak`, `uang_diterima`, `total_cogs`, `biaya_inap` (`NUMERIC(18,4)/(15,2)`), `id_struk`, `status_bayar`, `payload_hash`, `settle_hash` | `fn_has_operational_branch_access` (tolak `branch_id IS NULL`) |
| 18 | `cafe` | `id UUID` | `tenant_id`, `branch_id` | `id_struk`, `tanggal`, `nama_menu`, `qty`, `harga_satuan`, `subtotal` `NUMERIC(18,4)` | Branch-scoped + `trg_protect_cafe_branch` |
| 19 | `carwash` | `id UUID` | `tenant_id`, `branch_id` | `id_struk`, `tanggal`, `plat`, `model`, `ukuran`, `variant`, `paket`, `kehadiran`, `anggota_1`, `anggota_1_id`, `anggota_2`, `harga`, `gaji_anggota`, `gaji_pencuci` `NUMERIC(18,4)`, `status_pengerjaan` | Branch-scoped + `trg_protect_carwash_branch` |

### Domain 5: Inventori, Gudang & Katalog Master (9 Tabel)
| # | Tabel | Primary Key | Kunci Tenant / Cabang | Kolom & Tipe Moneter / Constraint | Strategi RLS |
| :---: | :--- | :--- | :--- | :--- | :--- |
| 20 | `stok_barang` | `id UUID` | `tenant_id`, `branch_id` | `id_barang`, `nama_produk`, `satuan`, `stok`, `harga_satuan`, `harga_beli`, `min_stok` `NUMERIC(18,4)`, `foto_url` (<=512KB), `CHECK (stok >= 0)` | Direct SELECT hanya manajemen & Staff Kantor (Kasir pakai RPC tanpa HPP) |
| 21 | `barang_masuk` | `id UUID` | `tenant_id`, `branch_id` | `id_bahan_baku` FK, `jumlah_masuk`, `harga_beli`, `total_biaya` `NUMERIC(18,4)`; trigger update stok + guard `tenant_id` | Manajemen / Staff Kantor |
| 22 | `barang_keluar` | `id UUID` | `tenant_id`, `branch_id` | `id_bahan_baku` FK, `id_struk`, `jumlah_keluar NUMERIC(18,4)`, `biaya_satuan`/`total_biaya` `NUMERIC(15,4)/(15,2)` | Manajemen / Staff Kantor; mutasi checkout via RPC |
| 23 | `daftar_harga_menu` | `id UUID` | `tenant_id`, `branch_id` | `daftar_menu`, `kategori`, `harga NUMERIC(18,4)`, `foto_url` (<=512KB), `is_active` | `fn_has_shared_catalog_access`; tulis Owner/Admin (+ override) |
| 24 | `resep` | `id UUID` | `tenant_id` | `id_menu` FK CASCADE, `id_bahan_baku` & `stok_barang_id` FK RESTRICT, `carwash_package_id`, `jumlah NUMERIC(18,4)` | Shared catalog; tulis manajemen |
| 25 | `carwash_packages` | `id UUID` | `tenant_id`, `branch_id` | `name`, `variant`, `size`, `price NUMERIC(18,4)`, `is_active` | Shared catalog; tulis manajemen |
| 26 | `diskon` | `id UUID` | `tenant_id`, `branch_id` | `nama_diskon`, `tipe`, `scope`, `nilai_diskon NUMERIC(18,4)`, `is_active` | Shared catalog; tulis manajemen |
| 27 | `kasir` | `id UUID` | `tenant_id`, `branch_id` | `nama_kasir`, `profile_id` FK `profiles(id)` | Shared catalog; tulis manajemen |
| 28 | `metode_bayar` | `id UUID` | `tenant_id`, `branch_id` | `nama_metode`, `is_active` | Shared catalog; tulis manajemen |

### Domain 6: SDM & CRM Loyalitas (6 Tabel)
| # | Tabel | Primary Key | Kunci Tenant / Cabang | Kolom & Tipe Moneter / Constraint | Strategi RLS |
| :---: | :--- | :--- | :--- | :--- | :--- |
| 29 | `karyawan_cuci` | `id UUID` | `tenant_id`, `branch_id` | `nama`, `is_active`, data komisi/kontak | Hanya Manajemen/Owner (Kasir baca nama via `fn_get_active_carwash_crew`) |
| 30 | `karyawan_kantor` | `id UUID` | `tenant_id`, `branch_id` | `nama`, `jabatan`, `is_active`, `status`, `profile_id` FK `profiles` | Hanya Manajemen/Owner |
| 31 | `crm_customers` | `id VARCHAR(100)` | `tenant_id` | `plat`, `nama`, `no_telepon`, `catatan_khusus` | Terisolasi tenant |
| 32 | `crm_loyalty_programs` | `id UUID` | `tenant_id`, `branch_id` | `target_stamps`, `vip_min_visits`, `loyal_min_visits`, `vip_min_spent NUMERIC(18,4)`, `is_active` | SELECT tenant/cabang; tulis Owner/Admin |
| 33 | `crm_loyalty_logs` | `id VARCHAR(100)` | `tenant_id`, `branch_id` | `plat`, `id_struk`, `entitlement_seq`, `request_key` | SELECT-only `authenticated`; tulis hanya via RPC `redeem_customer_reward` |
| 34 | `customer_reward_claims` | `id UUID` | `tenant_id`, `branch_id` | `reward_id` FK `crm_loyalty_programs(id)` | SELECT-only `authenticated`; tulis hanya via RPC |

### Domain 7: Shift, Analitik & Umpan Balik (3 Tabel)
| # | Tabel | Primary Key | Kunci Tenant / Cabang | Kolom & Tipe Moneter / Constraint | Strategi RLS |
| :---: | :--- | :--- | :--- | :--- | :--- |
| 35 | `cashier_shift_closings` | `id UUID` | `tenant_id`, `branch_id` | `modal_awal`, `penjualan_tunai`, `penjualan_digital`, `pengeluaran_kasir`, `tukar_uang_keluar`, `ekspektasi_kas`, `kas_fisik`, `selisih` `NUMERIC(15,2)`, `closed_by` | SELECT branch/tenant; tulis hanya via `fn_close_cashier_shift` |
| 36 | `intelligence_daily_snapshots` | `id UUID` | `tenant_id`, `branch_id` | `revenue_carwash/cafe/total`, `cash_drawer_variance`, `expense_total` `NUMERIC(18,4)` | SELECT-only untuk manajemen |
| 37 | `beta_feedback` | `id UUID` | `tenant_id` | `user_name`, `user_role`, `category`, `page_path`, `status`, `message` (batas panjang `CHECK`) | Insert `authenticated` tenant sendiri; Super Admin read |

### Domain 8: Integrasi Email Mutasi Bank Mandiri (5 Tabel)
| # | Tabel | Primary Key | Kunci Tenant / Cabang | Kolom & Constraint Penting | Strategi RLS |
| :---: | :--- | :--- | :--- | :--- | :--- |
| 38 | `bank_email_connections` | `id UUID` | `tenant_id` | `provider`, `email_address`, generated `normalized_email`, `status`; trigger anti-hijack Gmail | Split SELECT + write Owner/Admin Pusat/Super Admin |
| 39 | `bank_email_connection_secrets` | `connection_id UUID` | `tenant_id` | `encrypted_refresh_token`, `encrypted_access_token`, `oauth_state_hash`, `inbound_webhook_secret` | **Total client deny**: `REVOKE ALL` + `USING (FALSE)`; `service_role` only |
| 40 | `bank_account_bindings` | `id UUID` | `tenant_id` | `connection_id`, `bank_code` (`MANDIRI`), `account_last4` (`^[0-9]{4}$`), `pocket_id`, `import_start_date`; composite FK | Split SELECT + write Owner/Admin Pusat/Super Admin |
| 41 | `bank_email_messages` | `id UUID` | `tenant_id` | `connection_id`, `provider_message_id`, `content_sha256`, `sender_verified`, `parse_status` | Manajemen read; tulis via `fn_ingest_mandiri_normalized_tx` |
| 42 | `bank_transaction_drafts` | `id UUID` | `tenant_id`, `branch_id` | `principal_amount`, `fee_amount`, `total_debit` `NUMERIC(18,4)`, `review_status`, `version` (optimistic lock); 7 FK | Manajemen read; posting via `fn_post_bank_transaction_draft` |

---

## 4. Katalog Views (5), Triggers (30) & RPC Functions (85)

### 4.1 Views (Seluruhnya `WITH (security_invoker = true)`)
1. `public.bahan_baku` — View kompatibilitas atas `stok_barang`.
2. `public.transaksi` — View kompatibilitas atas `struk`.
3. `public.akun_keuangan` — View kompatibilitas atas `chart_of_accounts`.
4. `public.finance_summary` (`20261204000001`) — Agregasi `cashflow` per `tenant_id`, mengecualikan transfer internal, tukar uang, prive pemilik, dan pembatalan (`CF-VOID-`).
5. `public.v_pocket_balances` (`20261123000001`) — Saldo relasional per kantong (`opening_balance + net_cashflow`) menggabungkan `pos_balances` dan `cashflow(tenant_id, pocket_id)`.

### 4.2 Ringkasan 30 Triggers Aktif
- **Auth & Profil**: `trg_on_auth_user_created`, `trg_protect_profile_role`, `trg_sync_profile_to_tenant_membership`, `trg_protect_tenants_sensitive_columns`.
- **Cabang Operasional**: `trg_protect_struk_branch`, `trg_protect_cafe_branch`, `trg_protect_carwash_branch`, `trg_protect_pengeluaran_branch`.
- **Integritas & Immutability GL**: `trg_defer_check_journal_balance`, `trg_defer_check_lines_balance`, `trg_enforce_journal_immutability`, `trg_enforce_lines_immutability`, `trg_prevent_posted_journal_mutation`, `trg_prevent_posted_journal_line_mutation`.
- **Kuota & Lisensi**: `trg_enforce_tenant_branch_limit`, `trg_enforce_tenant_user_limit`, `trg_enforce_license_on_struk_settle`.
- **Sinkronisasi Inventori, Pengeluaran & Pocket**: `trg_apply_barang_masuk_to_stock`, `trg_sync_pengeluaran_to_inventory`, `trg_sync_pengeluaran_to_cashflow_and_gl`, `trg_sync_pengeluaran_ud`, `trg_prevent_delete_referenced_stock`, `trg_propagate_menu_rename_to_resep`, `trg_propagate_stock_rename_to_resep`, `trg_sync_cashflow_pocket`, `trg_propagate_pocket_rename_to_cashflow`, `trg_normalize_pengeluaran_identifiers`, plus `trg_guard_bank_email_connection_ownership`, `trg_update_updated_at_*`.

### 4.3 Inventaris 85 RPC Functions (Dikelompokkan per Domain)
1. **Keamanan, Konteks & RBAC (14)**: `current_tenant_id`, `current_branch_id`, `current_user_role`, `_fn_assert_tenant_access`, `fn_is_tenant_wide_manager`, `fn_is_management_role`, `fn_has_operational_branch_access`, `fn_has_shared_catalog_access`, `fn_require_explicit_tenant_context`, `fn_sanitize_role_overrides`, `fn_tenant_role_allows`, `fn_update_tenant_role_overrides`, `fn_get_pos_inventory_stock`, `fn_get_active_carwash_crew`.
2. **POS Checkout, Settlement & Void (8)**: `fn_execute_checkout`, `fn_settle_pending_bill`, `fn_void_or_cancel_receipt`, `fn_get_cashier_shift_preview`, `fn_close_cashier_shift`, `fn_record_cashier_money_exchange`, `fn_compute_checkout_hash`, `fn_validate_struk_totals`.
3. **GL, Keuangan & Pengadaan (12)**: `_fn_resolve_coa_id`, `_fn_post_balanced_journal`, `_fn_reverse_unreversed_journals`, `fn_record_manual_cashflow`, `fn_mutate_manual_cashflow`, `fn_record_stock_purchase`, `fn_sync_barang_masuk`, `fn_backfill_tenant_journals`, `fn_calibrate_pocket_balance`, `fn_get_pocket_summary`, `fn_calculate_mac`, `fn_post_operational_expense`.
4. **Onboarding, Auth & Multi-Tenant (15)**: `handle_new_user_profile`, `fn_resolve_login_email`, `fn_complete_google_oauth_flow`, `fn_complete_google_owner_onboarding`, `fn_complete_store_setup`, `fn_initialize_tenant_defaults`, `fn_create_owner_outlet`, `fn_switch_active_tenant`, `fn_claim_pending_co_owner_invitations`, `fn_register_tenant_staff`, `fn_manage_tenant_staff`, `fn_update_tenant_receipt_config`, `fn_get_owner_consolidated_summary`, `fn_create_owner_additional_store`, `fn_founder_create_tenant`.
5. **Lisensi, Midtrans, Bank, CRM & Gateway (20+)**: `fn_resolve_tier_profile`, `fn_activate_license_key`, `fn_admin_generate_license_key`, `fn_fulfill_license_payment_order`, `fn_handle_license_payment_refund`, `fn_founder_update_tenant_license`, `fn_assert_active_tenant_license`, `fn_get_my_tenant_license_status`, `redeem_customer_reward`, `fn_normalize_email_identity`, `fn_ingest_mandiri_normalized_tx`, `fn_post_bank_transaction_draft`, `fn_create_tenant_api_key`, `fn_revoke_tenant_api_key`, `fn_api_query_tenant_data`, serta helper fungsi trigger internal (total 85 fungsi di schema `public`).

---

## 5. Kronologi 54 Migrasi Database (`supabase/migrations/`)

| Rentang Migrasi | Tema Utama |
| :--- | :--- |
| `001` – `005` | Skema dasar 18 tabel, `cafe.tanggal`, `intelligence_daily_snapshots`, provisioning Owner, `security_invoker = true` pada 4 view, deferred GL balance triggers. |
| `006` – `012` | `fn_execute_checkout` atomik, trigger kuota cabang/user, `license_keys`, GL immutability, POS `payload_hash`, rekonsiliasi audit & registrasi. |
| `20261103` – `20261107` | Otorisasi tenant checkout + `uang_diterima`, `fn_settle_pending_bill`, PR-2 s.d. PR-4 (`fn_protect_profile_role_and_tenant`, granular RLS 26+ tabel, proyeksi HPP/payroll aman, `redeem_customer_reward`, indeks FK, konsolidasi RLS, `fn_manage_tenant_staff`). |
| `20261115` – `20261119` | Remediasi v3.1 (`trg_enforce_license_on_struk_settle`), Google OAuth onboarding + intent guard, guided setup 3 langkah, sync pengeluaran ke stok, `tenant_memberships`, `cashier_shift_closings`, `beta_feedback`, tukar uang kasir. |
| `20261121` – `20261124` | Integritas ID relasional (`resep`, `carwash`), login slug hardening, `v_pocket_balances` & composite FK pocket, peran ke-7 `'Admin Pusat'` + initPlan RLS, 5 tabel Bank Mandiri Email Sync, serta `tenant_invitations` Co-Owner. |
| `20261129` – `20261202` | `tenants.role_overrides` (10 switch), `tenant_api_keys` + `fn_api_query_tenant_data` (Zero-PII), P0 RLS cleanup (hapus 6 policy lama, wajib `email_confirmed_at`), rewrite checkout/settlement/void/shift WIB + Carwash BOM + SPLIT guard, perbaikan `fn_get_owner_consolidated_summary`. |
| `20261204` – `20261207` | Fase A sinkronisasi `pengeluaran -> cashflow -> GL` & `finance_summary`, Midtrans Skema B2 (`fn_resolve_tier_profile`, `license_payment_orders`), P0 security hardening (`_fn_assert_tenant_access`, anti-tier-stacking, Enterprise feature gates, refund suspend), `fn_founder_update_tenant_license`, dan 32 batas `octet_length` + 512KB media. |
