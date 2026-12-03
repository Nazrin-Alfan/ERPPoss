# Handoff Catatan Audit Keuangan, Alur Kasir, dan Rencana Perbaikan

Dokumen ini disusun sebagai catatan serah-terima untuk agen berikutnya (per `2026-12-03`) agar konteks audit keuangan, keputusan arsitektur yang sudah disepakati user, dan daftar pekerjaan prioritas dapat langsung dilanjutkan tanpa mengulang investigasi dari awal.

---

## 1. Status Repositori & Infrastruktur Saat Ini

- **Branch Kerja**: `docs/finance-audit-handoff` (bercabang dari `main` di commit `a043032`).
- **Commit Terbaru di `main`**:
  - `a043032`: `fix(security): remove internal document.md from public assets`
  - `604012c`: `fix(security,pos,finance,auth,crm): apply P0-P2 remediation batches 1-3`
  - `3913aac`: `fix(dashboard): prevent KPI card status badges from overflowing containers`
- **Paket Skalabilitas P1**: `src/utils/tenantQueryHelpers.js`, pembatasan query di `src/pages/Dashboard.jsx` dan `src/pages/AIStudio.jsx`, serta `applyTenantFilter` di `src/pages/pos/HybridPOSPage.jsx` sudah tersedia dan lulus gate QA (`npm run qa:phase1.5` & `npm run test`).
- **Live Supabase Cloud**: Project `jutidxobdedygmjngmcq` (PostgreSQL 17.11, region `eu-north-1`).
- **Live Cloudflare Pages**: Project `erpposs` (`https://erpposs.pages.dev`).

### Peringatan Penting: 5 Migrasi SQL Belum Dijalankan di Supabase Cloud
Hasil pengecekan `list_migrations` pada `jutidxobdedygmjngmcq` menunjukkan migrasi cloud baru sampai versi `20261130000001` (`p0_security_rls_and_fk_indexes`). Terdapat **5 file migrasi** yang sudah masuk di `main` (`supabase/migrations/`) namun **belum tereksekusi di Supabase Cloud**:
1. `supabase/migrations/20261201000001_tenant_api_keys.sql`
2. `supabase/migrations/20261201000002_ai_agent_gateway_lean.sql`
3. `supabase/migrations/20261202000001_p0_security_rls_and_trigger_hardening.sql`
4. `supabase/migrations/20261202000002_p0_pos_checkout_void_shift_fixes.sql`
5. `supabase/migrations/20261202000003_p1_consolidation_and_license_fixes.sql`

> **Catatan Operasional Supabase MCP**: Tool write MCP (`apply_migration`, DDL `execute_sql`) sering ter-cancel otomatis oleh klien Antigravity. Pola kerja yang berhasil: buat file migrasi di `supabase/migrations/` + gabungkan menjadi SQL bundle siap tempel agar user mengeksekusinya di Supabase Dashboard SQL Editor, lalu verifikasi live via `execute_sql` (SELECT) dan `list_migrations`.

---

## 2. Keputusan Arsitektur & UX yang Sudah Disepakati User

1. **Pencatatan Real-time per Transaksi di Database (`cashflow` & `journal_entries`)**
   - Setiap transaksi POS lunas (langsung maupun pelunasan Pending), pengeluaran kasir, dan tukar cash ke QRIS tetap dicatat **real-time per transaksi** (bukan model batch Z-Report saat tutup shift), sehingga saldo Owner tetap live kapan saja dan Void akurat 1-lawan-1.
   - Saat **Tutup Kasir**, omzet tidak ditulis ulang ke `cashflow` agar tidak terjadi penggandaan.
2. **Tampilan Default "Ringkas Penjualan POS per Hari (Expandable)" di `src/pages/Finance.jsx`**
   - User menyampaikan kekhawatiran bahwa tabel buku kas `Finance.jsx` menjadi terlalu penuh oleh catatan struk-struk kecil.
   - **Wajib diimplementasikan di `src/pages/Finance.jsx`**:
     - Mode default **`Ringkas POS`** mengelompokkan baris pemasukan POS (`CF-POS-*` dan `CF-SETTLE-*`) pada tanggal dan kantong (`pocket_id`/`pos`) yang sama menjadi 1 baris ringkas yang dapat diklik (*expandable*) untuk melihat daftar struk rincinya.
     - Transaksi pengeluaran kasir, pengeluaran operasional, tukar cash ke QRIS, pindah saldo antar kantong, dan tarik prive Owner tetap tampil 1 baris per transaksi agar mudah diawasi.
     - Sediakan tombol toggle cepat antara **`Ringkas POS (Default)`** dan **`Detail Semua Struk`**.

---

## 3. Status Audit Alur Keuangan End-to-End

### A. Yang Sudah Beres di Kode `main` (Commit `604012c` + Migrasi Lokal)
1. **Pemisahan Omzet Pending vs Lunas**: `src/pages/Reports.jsx` & `src/pages/Dashboard.jsx` sudah memakai `isUnpaidPendingStatus(...)` sehingga bon Pending tidak ikut diakui sebagai omzet laporan.
2. **Filter Non-Operating Cashflow pada `otherIncome`**: `src/pages/Reports.jsx` (baris 320) & `src/pages/Dashboard.jsx` sudah mengecek `!isNonOperatingCashflow(c)` sehingga transaksi `Pindah` / `Tukar Uang` tidak dihitung sebagai Pendapatan Lain-lain di Laba Rugi UI. *(Catatan: setelah migrasi `20261202000002` + patch selanjutnya diaplikasikan ke Cloud, view SQL juga harus sejalan).*
3. **Koreksi Kredit Bank pada `fn_record_cashier_money_exchange`** (`20261202000002` baris 2243): Pemasukan ke pocket Bank memakai `LEAST(v_cash_out, v_qris_in)` agar `qris_in < cash_out` tidak menciptakan saldo bank fiktif.
4. **Filter Tanggal Lintas Hari pada Shift Preview & Closing** (`20261202000002` baris 1933): Menggunakan `COALESCE((waktu_dibayar AT TIME ZONE 'Asia/Jakarta')::date, tanggal) = v_tanggal`.

### B. Yang Masih Terbuka (Prioritas Fase A: P0 + UX Ringkas Finance)

1. **P0-1: Pengeluaran Kasir POS (`pengeluaran`) Masih Putus dari `cashflow`, GL, dan Tutup Kasir**
   - **Bukti Live DB**: Tabel `pengeluaran` memiliki default kolom `pos = 'Kasir'` dan `id_cashflow = NULL`. Pada tenant `berkah auto` (`a432252e-3269-426d-a3e1-9a2f2895e6b5`), 2 baris pengeluaran kasir (`Rp 410.000`, `id_cashflow = NULL`) tercatat di `pengeluaran`, tetapi `cashflow` & `v_pocket_balances` untuk `SALDO CASH` tetap menunjukkan `total_out = 0` (`current_balance = Rp 218.000`), dan `journal_entries` tidak mencatat bebannya.
   - **Mismatch Tutup Kasir**: Di `supabase/migrations/20261202000002_p0_pos_checkout_void_shift_fixes.sql` (baris 1942 & 2075), RPC `fn_close_cashier_shift` & `fn_get_cashier_shift_preview` masih memakai filter:
     ```sql
     AND (pos IS NULL OR UPPER(pos) LIKE '%CASH%')
     ```
     Karena `pengeluaran.pos` bernilai `'Kasir'`, server RPC menghitung `pengeluaran_kasir = Rp 0`, sedangkan UI `HybridPOSPage.jsx` (`fetchCashierCash`) menghitung penuh tanpa filter `pos`, sehingga memicu selisih minus palsu saat tutup shift.
   - **Target Perbaikan**:
     - Buat RPC/trigger atomik untuk pengeluaran POS agar sinkron otomatis ke `cashflow` (`SALDO CASH`), `barang_masuk` (jika stok), dan `journal_entries` (`Dr 1103 Persediaan` jika `apakah_stok = true` atau `Dr 6102 Beban` jika non-stok, `Cr 1101 Kas`), termasuk saat edit/hapus.
     - Standarkan nilai `pos = 'SALDO CASH'` untuk pengeluaran laci kasir di `HybridPOSPage.jsx`, dan ubah filter di `fn_close_cashier_shift` & `fn_get_cashier_shift_preview` agar juga membaca `UPPER(pos) IN ('KASIR', 'SALDO CASH')` (kompatibel dengan data lama).

2. **P0-2: Tukar Cash ke QRIS Belum Posting Jurnal GL & View `finance_summary` Masih Menghitung `Pindah`**
   - `fn_record_cashier_money_exchange` belum membuat jurnal `Dr 1102 Bank / Cr 1101 Kas` (serta `Cr Pendapatan Lain-lain` bila `v_admin_fee > 0` atau `Dr Beban Selisih` bila `v_admin_fee < 0`), sehingga saldo `v_pocket_balances` dan General Ledger `1101`/`1102` langsung tidak sinkron.
   - View live `public.finance_summary` menjumlahkan seluruh `cashflow` tanpa mengecualikan `jenis = 'Pindah'`. Perbarui definisi view `finance_summary` agar mengecualikan perpindahan saldo / void non-operasional.

3. **P0-3: Transaksi Manual di `src/pages/Finance.jsx` Belum Posting ke Buku Besar (`journal_entries`)**
   - Input Pengeluaran, Pemasukan, Restok, Pindah Saldo, dan Tarik Prive di `Finance.jsx` baru menulis ke `cashflow` (dan `barang_masuk`), belum menulis jurnal ganda ke `journal_entries`/`journal_entry_lines`.
   - **Bukti Live DB**: Tenant `QA V3.1 179447...` memiliki `cf_cash_net = Rp 1.685.000` vs `gl_1101_kas = Rp 1.941.000` (selisih Rp 256.000 dari pengeluaran manual); tenant `QA V32 Hybrid Store` memiliki `cf_cash_net = -Rp 149.000` vs `gl_1101_kas = Rp 101.000` (selisih Rp 250.000 dari beban listrik di `Finance.jsx`); akun `6101` & `6102` masih Rp 0 dan `1103` bersaldo kredit negatif `-Rp 6.416,60`.
   - **Target Perbaikan**: Arahkan mutasi kas `Finance.jsx` melalui RPC/service atomik yang menulis `cashflow` dan `journal_entries` secara bersamaan.

4. **P0-4: Pastikan `CF-VOID-*` Tidak Masuk Sebagai Beban Pengeluaran di Laba Rugi**
   - Verifikasi `isNonOperatingCashflow(c)` pada loop pengeluaran di `src/pages/Reports.jsx` (sekitar baris 362) & `src/pages/Dashboard.jsx` agar baris `CF-VOID-*` / `Pembatalan / Void POS` di `cashflow` tidak terhitung sebagai beban operasional setelah transaksi batal dikeluarkan dari omzet.

5. **P1-5: Kolom Komisi Carwash di `Reports.jsx` & `Dashboard.jsx` Masih Membaca Kolom Non-Eksis**
   - Di `src/pages/Reports.jsx:295` (dan cek juga `src/pages/Dashboard.jsx`), komisi masih dihitung dengan `parseFloat(cw.komisi_1 || 0) + parseFloat(cw.komisi_2 || 0)`.
   - Di skema live `public.carwash`, kolom yang ada adalah `gaji_pencuci` dan `gaji_anggota` (`numeric(18,4)`), bukan `komisi_1`/`komisi_2`. Akibatnya beban komisi carwash selalu Rp 0.

6. **P1-6: UX Mode "Ringkas Penjualan POS per Hari" di `src/pages/Finance.jsx`**
   - Implementasikan grouping default baris `CF-POS-*` & `CF-SETTLE-*` per `(tanggal, pocket_id/pos)` dengan expand/collapse rincian struk + toggle ke detail penuh.

### C. Backlog Lanjutan (Fase B & C)
- **Siklus Shift Kasir DB (`cashier_shifts`)**: Pindahkan penyimpanan Modal Awal dari `localStorage` ke tabel DB `cashier_shifts`, dukung multi-shift/multi-kasir per hari (`shift_id`), cegah double-closing shift (idempotency), dukungan timezone per tenant (tidak hardcode `Asia/Jakarta`), serta opsi jurnal Selisih Kas (Cash Over/Short).
- **Hardening `GeneralLedgerView.jsx` & `generalLedgerService.js`**:
  - Tambahkan paginasi penuh di `src/components/reports/GeneralLedgerView.jsx` (baris 77-84 saat ini `.select('*')` tanpa paginasi, terpotong di 1.000 baris).
  - Pastikan `getTrialBalance` memfilter `journal_entries.status === 'POSTED'` dan memperhitungkan `chart_of_accounts.saldo_awal`.
  - Seragamkan penamaan tipe/saldo normal COA (`ASET`/`ASSET`, `PENDAPATAN`/`REVENUE`, `KREDIT`/`CREDIT`) serta bersihkan kebingungan kode akun `1001` vs `1101`.

---

## 4. Checklist Teknis untuk Agen Berikutnya

- **File Untracked Lokal (JANGAN di-commit ke Git)**:
  - `scripts/backup_old_supabase_readonly.mjs`
  - `scripts/generate_master_migration_sql.mjs`
  *(Berisi kredensial/URL environment lama; biarkan tetap untracked atau jangan sertakan saat `git add`.)*
- **Quality Gates Wajib Lulus Setelah Edit**:
  - `npm run qa:phase1.5` (AST scope check, schema/page contracts, `oxlint`, dan `vite build`).
  - `npm run test` (seluruh test suite Vitest).
- **Standar Kode Proyek**:
  - Hormati token semantik & zero raw hex/banned Tailwind classes yang diuji oleh `src/components/ui/__tests__/Phase3Primitives.test.jsx`.
  - Ikuti aturan `AGENTS.md` (tampilkan badge agen aktif dan patuhi Approval Gate sebelum push/deploy ke produksi).
