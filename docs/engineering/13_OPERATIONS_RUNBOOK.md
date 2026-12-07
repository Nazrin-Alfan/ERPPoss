# 13. Operations Runbook — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-13-OPS` |
| **Produk** | RelayPOS (`jb-webapp`) |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |
| **Operator Target** | Solo Founder, SRE, Support Engineering |

---

## 1. Jadwal Pemeliharaan & Pemantauan Rutin

| Frekuensi | Aktivitas Operasional | Alat / Jalur Pemeriksaan |
| :--- | :--- | :--- |
| **Harian** | Pantau status live production & security headers; periksa `beta_feedback` dari tenant baru; pantau log error Edge Functions (`midtrans-license-*`, `bank-email-sync`, `tenant-api`). | `node scripts/qa_prod_smoke_test.mjs`, Konsol `/founder`, Supabase Edge Function Logs |
| **Mingguan** | Tinjau order Midtrans yang tertahan `PENDING`, pantau jumlah tenant mendekati akhir trial 30 hari / grace 7 hari, cek `bank_transaction_drafts` berstatus `NEEDS_REVIEW` atau `AMBIGUOUS_POCKET`. | Konsol `/founder`, Supabase Table/SQL Editor |
| **Bulanan** | Jalankan audit skema & RLS menyeluruh; tinjau penggunaan `tenant_api_keys` aktif; evaluasi kuota DB & koneksi Supabase Pro; uji backup restore lokal. | `python scripts/comprehensive_db_audit.py`, `python scripts/inspect_cloud_schema.py` |

---

## 2. Standard Operating Procedures (SOP) Operasional

### SOP-01: Override Tier / Perpanjangan Manual Lisensi oleh Founder
Gunakan saat klien melakukan pembayaran transfer manual atau membutuhkan penyesuaian kompensasi masa aktif:
1. Buka **Founder Mission Control** (`/founder`, pada build terisolasi dengan `VITE_ENABLE_FOUNDER_CONSOLE=true`).
2. Pilih tenant target dan periksa status pada `tenant_licenses`.
3. Eksekusi pembaruan via antarmuka Founder (memanggil RPC `fn_founder_update_tenant_license(p_tenant_id, p_plan, p_add_months, p_notes)`).
4. Sistem secara atomik menyelaraskan `plan`, `tier`, `max_branches`, `max_users`, dan `features` dari `fn_resolve_tier_profile` serta menambah durasi `0–120` bulan dengan catatan audit.

### SOP-02: Penerbitan & Pencabutan Serial Key Lisensi
1. **Generate Serial Key**: RPC `fn_admin_generate_license_key` terkunci hanya untuk **`service_role`** (bukan `authenticated`). Jalankan melalui skrip administratif terautentikasi `service_role` dengan memilih tier (`starter`/`pro`/`enterprise`) dan durasi (`30`/`90`/`365` hari).
2. **Aktivasi oleh Klien**: Serahkan serial key ke Owner agar dimasukkan di `/admin` tab Lisensi (`LicenseManager`) atau `ActivateLicenseModal`.
3. **Catatan Anti-Tier-Stacking**: Jika klien berpindah tier (mis. `starter -> pro`), masa aktif dihitung ulang dari tanggal aktivasi baru (`NOW() + duration_days`) sesuai migrasi `20261206000001`.

### SOP-03: Rekonsiliasi Order Midtrans Stuck atau Refund
1. **Order `PENDING` Padahal Pelanggan Sudah Membayar**:
   - Minta Owner menekan tombol cek status pada UI (memanggil `midtrans-license-checkout` dengan `action: "status"`).
   - Edge Function akan meng-query Midtrans Core Status API (`GET /v2/{order_id}/status`) dan jika berstatus `settlement`/`capture`, otomatis memanggil `fn_fulfill_license_payment_order`.
2. **Kasus Refund / Chargeback**:
   - Webhook `midtrans-license-webhook` otomatis memanggil `fn_handle_license_payment_refund`, mengubah `license_payment_orders.status = 'REFUNDED'`, dan menangguhkan `tenant_licenses.status = 'SUSPENDED'`.

### SOP-04: Pemeliharaan Bank Mandiri Email Sync & Rotasi Webhook Secret
1. Periksa koneksi di `bank_email_connections` dan binding 4 digit rekening (`bank_account_bindings`).
2. Jika `inbound_webhook_secret` pada `bank_email_connection_secrets` bocor atau perlu dirotasi, perbarui secret via koneksi `service_role` di Supabase dan perbarui header `x-erpposs-webhook-secret` pada layanan forwarder Gmail/email klien.
3. Ingatkan Owner untuk meninjau draft `AMBIGUOUS_POCKET` di `/finance` tab **Mutasi Bank** sebelum menekan Posting (`fn_post_bank_transaction_draft`).

### SOP-05: Manajemen Tenant API Key (`rpos_live_...`) & Rotasi Vault
1. Owner Enterprise membuat dan mencabut API key langsung di `/admin` tab **API Keys** (`TenantApiKeyManager`).
2. Jika terjadi dugaan kebocoran key, segera klik **Cabut (Revoke)** (`fn_revoke_tenant_api_key`); akses `tenant-api` REST dan MCP langsung terhenti secara *real-time*.
3. Rotasi sandi vault lokal dilakukan lewat `npm run vault -- change-password`.

---

## 3. Matriks Troubleshooting Insiden Lapangan

| Gejala di Lapangan | Akar Masalah Umum | Langkah Diagnosa | Solusi / Pemulihan |
| :--- | :--- | :--- | :--- |
| **Staf gagal login meski sandi benar (`UNAUTHORIZED_OR_INACTIVE`)** | Akun staf dinonaktifkan (`profiles.is_active = false`), salah `tenantSlug`, atau kasir mencoba login di konsol Founder. | Cek `profiles.is_active` & `tenants.slug` di `/founder` atau SQL Editor. | Aktifkan kembali akun di `/karyawan` atau koreksi `tenantSlug` saat login. |
| **Printer Bluetooth tidak terdeteksi / struk terpotong** | Browser bukan Chrome/Edge berbasis Web Bluetooth, MTU BLE terlalu besar, atau mode cetak HTML membuka halaman ke-2. | Cek console browser pada `bluetoothPrinter.js` atau `ThermalReceiptModal`. | Gunakan Chrome/Edge Android/Desktop dengan izin Bluetooth aktif; gunakan tombol Cetak HTML fallback (sudah terkunci `print-contracts.css`). |
| **Checkout ditolak: `ACCOUNT_MAPPING_MISSING`** | Tenant baru/terimpor belum memiliki akun Chart of Accounts standar lengkap (`1001`, `1002`, `4101`, `4102`, `4103`, `5001`, dll.). | Cek tabel `chart_of_accounts` untuk `tenant_id` terkait. | Jalankan `fn_initialize_tenant_defaults(tenant_id)` atau lengkapi kode akun di CoA. |
| **Checkout / Settlement gagal: `PRICE_MODIFICATION_FORBIDDEN` atau `40900`** | Klien mengirim ulang permintaan pelunasan bon dengan nilai diskon/pajak diubah atau `settle_hash` bentrok. | Periksa Network tab payload vs data `struk` di DB. | Muat ulang halaman kasir POS agar state bon pending sinkron dengan `struk` terbaru di DB. |
| **Mutasi GL ditolak: `IMMUTABLE_POSTED_JOURNAL` / `DOUBLE_ENTRY_VIOLATION`** | Upaya mengubah jurnal `POSTED` langsung atau baris jurnal tidak seimbang. | Cek stack trace RPC / trigger PostgreSQL. | Gunakan `fn_mutate_manual_cashflow` atau terbitkan jurnal pembalik, bukan `UPDATE` langsung ke `journal_entries`. |
| **Edge Function `tenant-api` / `bank-email-sync` mengembalikan `401 Invalid JWT`** | Fungsi ter-deploy tanpa flag `--no-verify-jwt`, sehingga gateway Supabase menolak `rpos_live_*` atau webhook secret sebelum masuk ke Deno handler. | Cek `supabase/config.toml` dan response header gateway Supabase. | Deploy ulang dengan `supabase functions deploy <fn> --no-verify-jwt`. |
| **Webhook Midtrans gagal (`401 Invalid signature`)** | Ketidakcocokan `MIDTRANS_SERVER_KEY` antara mode Sandbox vs Production di Supabase Secrets. | Cek nilai `MIDTRANS_IS_PRODUCTION` dan prefix `SB-Mid-server-` vs `Mid-server-`. | Perbaiki secret via `supabase secrets set` lalu redeploy/uji ulang status order. |
| **Layar putih / asset diblokir CSP di browser** | Script/URL eksternal baru belum diizinkan di `public/_headers`. | Periksa DevTools Console untuk pesan `Content-Security-Policy`. | Tambahkan domain resmi yang terverifikasi ke `public/_headers`, build, dan deploy ulang. |
| **Data cabang lama masih muncul setelah Owner pindah outlet** | Cache browser lama sebelum event `relaypos:tenant_changed`. | Periksa `localStorage` key `relaypos_active_tenant_id`. | Lakukan hard refresh atau bersihkan key `relaypos:*` di `localStorage`. |
| **Selisih Tutup Shift Kasir tidak cocok dengan perhitungan manual** | Kasir mencatat tukar uang atau pengeluaran setelah tengah malam melewati batas hari WIB (`Asia/Jakarta`), atau modal awal belum diisi. | Bandingkan jam transaksi WIB dengan `cashier_shift_closings`. | Verifikasi transaksi hari WIB pada tab Riwayat dan `StartingCapitalDialog`. |

---

## 4. Klasifikasi Insiden, SLA & Template Catatan Pasca-Insiden

| Tingkat | Definisi | Contoh Insiden | Target Respons Awal | Target Pemulihan |
| :---: | :--- | :--- | :---: | :---: |
| **SEV-1 (Kritis)** | Seluruh tenant produksi lumpuh, kebocoran data lintas-tenant, atau kegagalan checkout massal. | Down Cloudflare/Supabase total, bug RLS lintas-tenant, bug checkout produksi. | **< 15 menit** | **< 2 jam** |
| **SEV-2 (Tinggi)** | Fitur inti terganggu pada sebagian tenant atau pembayaran lisensi gagal diproses. | Webhook Midtrans gagal verifikasi, `tenant-api` 401, printer/PDF rusak di build baru. | **< 1 jam** | **< 4 jam** |
| **SEV-3 (Sedang)** | Gangguan non-blokir dengan workaround tersedia. | Draft Bank Mandiri masuk `NEEDS_REVIEW`, satu item UI overlap di tablet. | **< 4 jam** | **1 hari kerja** |
| **SEV-4 (Rendah)** | Masalah kosmetik, warning linter, atau pertanyaan SOP. | Typo label UI, permintaan fitur minor. | **1 hari kerja** | **Sprint berikutnya** |

### Template Ringkas Catatan Pasca-Insiden
```markdown
- ID Insiden & Tanggal: INC-YYYYMMDD-01
- Severity & Durasi Dampak: SEV-X (Mulai - Selesai WIB)
- Ringkasan Gejala & Tenant Terdampak:
- Akar Masalah (5 Whys):
- Tindakan Mitigasi Segera:
- Tindakan Pencegahan Permanen (Migrasi / Test Regresi / Runbook):
```
