# 14. Disaster Recovery Plan (DRP) — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-14-DRP` |
| **Produk** | RelayPOS (`jb-webapp`) |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |
| **Ruang Lingkup** | Pemulihan Infrastruktur Cloud, Basis Data PostgreSQL 17, Edge Functions, Secrets, dan Kelangsungan Operasional Outlet |

---

## 1. Inventaris Aset Kritis & Ketergantungan

| Aset / Komponen | Lokasi / Penyedia | Tingkat Kekritisan | Ketergantungan Kunci |
| :--- | :--- | :---: | :--- |
| **Basis Data PostgreSQL 17 + Auth** | Supabase Cloud (`jutidxobdedygmjngmcq`) | **Tier-0 (Vital)** | Supabase Pro storage, 54 migrasi + `relaypos_unified_cloud_schema.sql` |
| **Aplikasi Web SPA (`dist/`)** | Cloudflare Pages (`erpposs`) | **Tier-1 (Tinggi)** | Repository Git + Cloudflare DNS/Edge + `public/_headers` |
| **4 Supabase Edge Functions** | Supabase Deno 2 Runtime | **Tier-1 (Tinggi)** | Secrets (`MIDTRANS_SERVER_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) |
| **Kunci Rahasia & Vault** | Supabase Secrets, `midtrans.vault`, Windows DPAPI | **Tier-0 (Vital)** | Passphrase vault AES-256-GCM & akun Windows administrator |
| **Integrasi Eksternal** | Midtrans API, Google OAuth, Bank Email Forwarder | **Tier-2 (Sedang)** | Ketersediaan pihak ketiga & endpoint webhook |

---

## 2. Target RPO & RTO

| Komponen / Domain | RPO (*Recovery Point Objective*) | RTO (*Recovery Time Objective*) | Mekanisme Pencapaian Target |
| :--- | :---: | :---: | :--- |
| **Database PostgreSQL (Supabase Pro)** | **<= 5 menit** *(dengan PITR aktif)* / **<= 24 jam** *(Daily Backup standar)* | **< 2 jam** | Supabase Pro Point-in-Time Recovery (PITR) / Daily Backup Restore |
| **Frontend Cloudflare Pages** | **0** *(Source di Git)* | **< 15 menit** | 1-Click Rollback Cloudflare Pages atau redeploy `npm run build` |
| **Edge Functions (4 Fungsi)** | **0** *(Source di Git)* | **< 30 menit** | `supabase functions deploy` + injeksi ulang Secrets |
| **Kasir Outlet (Darurat Jaringan)** | **Session-scoped** | **< 5 menit** | Beralih sementara ke mode demo/lokal terisolasi atau pencatatan manual terstruktur untuk backfill |

---

## 3. Kondisi Backup Saat Ini & Celah Teridentifikasi (*Explicit Gaps*)

> **Status Backup Off-Site & Bootstrapping**:
> 1. **Backup Off-Site Terenkripsi Otomatis**: Workflow `.github/workflows/db-offsite-backup.yml` melakukan `pg_dump` (PostgreSQL 17) harian pukul 02:00 WIB, memverifikasi `pg_restore --list`, mengenkripsi dengan AES-256-CBC PBKDF2, serta mengunggah artefak terenkripsi (retensi 30 hari) dan opsional ke Cloudflare R2/S3. Pastikan GitHub Secrets `SUPABASE_BACKUP_DB_URL` dan `BACKUP_ENCRYPTION_PASSPHRASE` selalu aktif.
> 2. **Bootstrapping Skema Kosong**: Pemulihan ke instansi PostgreSQL baru **tidak dapat** hanya menjalankan `supabase/migrations/`. Gunakan **`scripts/bootstrap_empty_db.sh`** (mengeksekusi `supabase/relaypos_unified_cloud_schema.sql` lalu `2026*.sql`), atau lebih disarankan memulihkan langsung arsip `.dump.enc` terbaru via `pg_restore`.

---

## 4. Playbook Pemulihan 6 Skenario Bencana (`S1` – `S6`)

### Skenario S1: Kerusakan Data / Kesalahan Migrasi pada Database Supabase
1. **Bekukan Mutasi**: Aktifkan mode pemeliharaan atau cabut sementara traffic jika terjadi korupsi data masif.
2. **Pemulihan PITR / Backup Supabase Pro**: Masuk ke Supabase Dashboard → Project `jutidxobdedygmjngmcq` → Database → Backups/PITR; pilih titik waktu sebelum insiden (`T - delta`).
3. **Pemulihan ke Proyek / Instansi PostgreSQL Baru (Jika Proyek Utama Tidak Dapat Dipulihkan)**:
   - Buat proyek Supabase / PostgreSQL 17 baru.
   - Eksekusi **`supabase/relaypos_unified_cloud_schema.sql`** lebih dulu.
   - Terapkan seluruh **54 file migrasi** di `supabase/migrations/` secara berurutan.
   - Pulihkan dump data operasional terakhir dan set ulang Supabase Secrets + Auth Google OAuth (`scripts/setup_google_auth.py`).

### Skenario S2: Frontend Cloudflare Pages Rusak / Build Regresi / Defacement
1. Buka Cloudflare Dashboard → Workers & Pages → `erpposs` → Deployments.
2. Pilih deployment stabil terakhir dan klik **Rollback to this deployment** (RTO < 5 menit).
3. Jika perlu rebuild bersih dari Git: checkout commit stabil, pastikan `VITE_ENABLE_FOUNDER_CONSOLE=false`, jalankan `npm run qa:phase1.5 && npm run build`, lalu jalankan `python scripts/deploy_to_pages.py`.

### Skenario S3: Kebocoran Rahasia (`SUPABASE_SERVICE_ROLE_KEY`, `MIDTRANS_SERVER_KEY`, `inbound_webhook_secret`, `rpos_live_*`)
1. **Supabase `service_role` / JWT Secret**: Segera lakukan rotasi di Supabase Dashboard → Project Settings → API, perbarui vault lokal (`scripts/supabase_vault.mjs`), dan redeploy environment/Edge Functions yang bergantung.
2. **Midtrans Server Key**: Regenerasi key di Midtrans MAP Dashboard, jalankan `supabase secrets set MIDTRANS_SERVER_KEY=...`, lalu update `midtrans.vault` via `npm run vault -- midtrans-setup`.
3. **Bank Webhook Secret**: Perbarui `bank_email_connection_secrets.inbound_webhook_secret` di DB dan update header forwarder email klien.
4. **Tenant API Key (`rpos_live_*`)**: Owner/Super Admin mencabut key melalui `fn_revoke_tenant_api_key` di `/admin`.

### Skenario S4: Kegagalan Edge Functions Supabase (`midtrans-*`, `tenant-api`, `bank-email-sync`)
1. Periksa log runtime di Supabase Edge Function Logs.
2. Pastikan secret tersedia dan jalankan ulang deploy dengan flag JWT yang benar (`--no-verify-jwt` wajib untuk `tenant-api` dan `bank-email-sync`).
3. Uji `deno check` secara lokal terhadap keempat file `index.ts`.

### Skenario S5: Gangguan Internet / Supabase Outage Saat Jam Operasional Outlet
1. Informasikan kepada tenant terdampak melalui kanal WhatsApp/status resmi agar kasir tidak mengulang klik checkout berulang kali (mencegah duplikasi manual jika jaringan tersendat; `payload_hash` melindungi idempotensi saat koneksi pulih sebagian).
2. Jika outage berlangsung lama (> 30 menit), outlet dapat mencetak nota manual / menggunakan mode sandbox lokal sementara untuk pencatatan internal, kemudian melakukan entry transaksi susulan ke tanggal historis yang sesuai setelah layanan cloud pulih.

### Skenario S6: Gangguan Midtrans Payment Gateway / Webhook Delay
1. Pelanggan yang sudah membayar namun lisensinya masih `PENDING` tidak perlu membayar ulang.
2. Setelah Midtrans pulih, gunakan tombol cek status pada UI (`midtrans-license-checkout` `action: "status"`) atau skrip rekonsiliasi untuk menarik status final dari Midtrans Core API dan memicu `fn_fulfill_license_payment_order`.
3. Jika klien terlanjur masuk masa grace 7 hari akibat gangguan Midtrans, perpanjang sementara via `fn_founder_update_tenant_license` oleh Super Admin.

---

## 5. Checklist Verifikasi Pasca-Pemulihan (*Post-Recovery Verification*)

Sebelum menyatakan sistem pulih sepenuhnya pasca-insiden `S1`–`S4`:
1. **Audit Skema & RLS**: Jalankan `python scripts/comprehensive_db_audit.py` dan pastikan 42 tabel mengaktifkan RLS serta 5 views berstatus `security_invoker = true`.
2. **Uji Harnesses Keamanan**: Jalankan `bash scripts/test_pr6_release_gate.sh` pada DB uji terisolasi jika ada perubahan migrasi/pemulihan.
3. **Verifikasi Keseimbangan Akuntansi**: Pastikan seluruh tenant aktif memiliki selisih neraca saldo **0** ($\sum \text{Debit} = \sum \text{Credit}$) dan tidak ada jurnal `POSTED` yang rusak.
4. **Verifikasi Produksi Live**: Jalankan `node scripts/qa_prod_smoke_test.mjs` dan pastikan `SMOKE-01` s.d. `SMOKE-05` lulus 100%.

---

## 6. Protokol Komunikasi & Jadwal Latihan Pemulihan (*DR Drill*)

- **Komunikasi Insiden**: Pemberitahuan awal ke Owner terdampak dalam **<= 30 menit** untuk insiden `SEV-1`, pembaruan berkala tiap **60 menit**, dan laporan ringkas pasca-insiden dalam **48 jam**.
- **Jadwal DR Drill (Kuartalan — Setiap 3 Bulan)**:
  1. Uji pemulihan penuh ke instansi PostgreSQL kosong menggunakan `relaypos_unified_cloud_schema.sql` + 54 migrasi.
  2. Uji verifikasi dekripsi `midtrans.vault` dan kesiapan deploy ulang 4 Edge Functions.
  3. Uji smoke test `qa_prod_smoke_test.mjs` dan validasi integritas General Ledger.
