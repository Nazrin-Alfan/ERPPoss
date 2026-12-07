# 12. Deployment Plan — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-12-DEPLOY` |
| **Produk** | RelayPOS (`jb-webapp`) |
| **Target Produksi** | **Cloudflare Pages** (`erpposs` → `https://erpposs.pages.dev`) & **Supabase Cloud** (`jutidxobdedygmjngmcq`) |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |

---

## 1. Topologi Lingkungan & Pemisahan Build

| Lingkungan | Mode Backend | Target Hosting / Runtime | `VITE_ENABLE_FOUNDER_CONSOLE` | Tujuan |
| :--- | :--- | :--- | :---: | :--- |
| **Local Offline Sandbox** | `local` | Vite Dev Server (`127.0.0.1:5173`) + `localDbEngine.js` | `true` / `false` | Pengembangan harian, demo offline, CI E2E |
| **Cloud Dev / Staging** | `cloud` | Vite Preview + Midtrans Sandbox (`/__midtrans-dev/checkout`) | `false` / `true` | Pengujian integrasi dengan Supabase & Midtrans Sandbox |
| **Production Client** | `cloud` | Cloudflare Pages (`erpposs.pages.dev`) | **`false` (Wajib)** | Aplikasi operasional seluruh tenant & Owner |
| **Isolated Founder Build** | `cloud` | Build terpisah khusus Solo Founder / lokal aman | **`true`** | Pengelolaan platform (`/founder`, `/database`) |

---

## 2. Manajemen Environment Variables & Secret Vaults

### 2.1 Variabel Build Frontend (`.env.example` & `vite.config.js`)
| Variabel | Lingkungan | Keterangan |
| :--- | :--- | :--- |
| `VITE_BACKEND_PROVIDER` | Frontend Build | `'cloud'` (default di `PROD`) atau `'local'` |
| `VITE_SUPABASE_URL` | Frontend Build | `https://jutidxobdedygmjngmcq.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | Frontend Build | Publishable Anon Key Supabase (aman untuk publik karena dilindungi RLS) |
| `VITE_ENABLE_FOUNDER_CONSOLE` | Frontend Build | **Wajib `'false'`** untuk build produksi klien publik |

### 2.2 Supabase Edge Function Secrets (Server-Only — DILARANG Pakai Prefix `VITE_`)
Disetel melalui `supabase secrets set`:
- `MIDTRANS_SERVER_KEY` (Sandbox `SB-Mid-server-...` atau Production `Mid-server-...`)
- `MIDTRANS_IS_PRODUCTION` (`'false'` untuk Sandbox, `'true'` untuk Production)
- `ALLOWED_APP_ORIGINS` / `APP_ORIGIN` (origin tepercaya untuk `return_url` Midtrans Snap)
- `SUPABASE_SERVICE_ROLE_KEY` & `SUPABASE_URL` (tersedia otomatis di Edge Runtime Supabase)

### 2.3 Secret Vaults Lokal
- **Midtrans & Credential Vault (`scripts/vault.mjs` / `npm run vault`)**: Mengenkripsi `midtrans.vault` (gitignored via `*.vault`) menggunakan **AES-256-GCM** dengan derivasi kunci **scrypt** (`N=16384, r=8, p=1`, salt acak 32 byte, IV 12 byte, permission file `0o600`).
- **Supabase DPAPI Vault (`scripts/supabase_vault.mjs`)**: Menyimpan kredensial administrasi terenkripsi di Windows menggunakan **DPAPI (`CurrentUser`)**.

---

## 3. Runbook Deployment Langkah-demi-Langkah

### Tahap 1: Pre-Flight Quality Gate
Jalankan seluruh pemeriksaan lokal (atau pastikan pipeline `.github/workflows/qa-release-gate.yml` berstatus hijau):
```powershell
npm run qa:phase1.5
npm test
```
Pastikan `deno check` lulus untuk seluruh 4 Edge Functions dan tidak ada perubahan yang menyisakan `VITE_ENABLE_FOUNDER_CONSOLE=true` pada konfigurasi build publik.

### Tahap 2: Deployment Skema & Migrasi Database PostgreSQL
> **Peringatan Kritis Inisialisasi DB Baru**: Jika men-deploy ke proyek PostgreSQL/Supabase **kosong**, gunakan skrip **`scripts/bootstrap_empty_db.sh`** yang mengeksekusi `supabase/relaypos_unified_cloud_schema.sql` terlebih dahulu sebelum menerapkan migrasi `2026*.sql` berurutan.

Untuk proyek produksi yang sudah aktif (`jutidxobdedygmjngmcq`):
1. Tinjau file migrasi baru di `supabase/migrations/*.sql` (termasuk `20261208000001_skema_b2_feature_gates.sql`).
2. Terapkan migrasi secara berurutan ke Supabase Cloud (`supabase db push` atau skrip deploy migrasi terverifikasi), lalu jalankan `scripts/comprehensive_db_audit.py` atau `scripts/inspect_cloud_schema.py` untuk memastikan seluruh tabel RLS aktif dan `0` view non-`security_invoker`.

### Tahap 3: Deployment 4 Supabase Edge Functions
1. Pastikan seluruh secrets (`MIDTRANS_SERVER_KEY`, `MIDTRANS_IS_PRODUCTION`, `ALLOWED_APP_ORIGINS`) sudah terpasang di Supabase Secrets.
2. Keempat fungsi sudah memiliki `verify_jwt = false` di `supabase/config.toml` dan tetap dapat di-deploy secara eksplisit:
```powershell
supabase functions deploy midtrans-license-checkout
supabase functions deploy midtrans-license-webhook
supabase functions deploy tenant-api --no-verify-jwt
supabase functions deploy bank-email-sync --no-verify-jwt
```

### Tahap 4: Sinkronisasi Integrasi Eksternal
1. **Google OAuth**: Pastikan `site_url` (`https://erpposs.pages.dev`) dan `uri_allow_list` (`https://erpposs.pages.dev/**`) sesuai di Supabase Auth (terotomasi melalui `scripts/setup_google_auth.py`).
2. **Midtrans Dashboard**: Pastikan Payment Notification URL mengarah ke `https://jutidxobdedygmjngmcq.supabase.co/functions/v1/midtrans-license-webhook`.
3. **Security Headers (`public/_headers`)**: Pastikan file `public/_headers` ikut terbawa ke `dist/_headers` saat `npm run build`. *(Catatan: `public/_redirects` tidak ada; SPA fallback ditangani otomatis oleh Cloudflare Pages karena tidak ada `404.html` di `dist/`).*

### Tahap 5: Build & Deploy Frontend ke Cloudflare Pages
```powershell
# Pastikan mode cloud & founder console dimatikan untuk klien publik
$env:VITE_BACKEND_PROVIDER="cloud"
$env:VITE_ENABLE_FOUNDER_CONSOLE="false"
npm run build

# Deploy folder dist/ ke proyek Cloudflare Pages 'erpposs'
python scripts/deploy_to_pages.py
```

### Tahap 6: Verifikasi Pasca-Deploy (*Post-Deploy Smoke Test*)
Jalankan skrip `scripts/qa_prod_smoke_test.mjs` terhadap domain live:
```powershell
node scripts/qa_prod_smoke_test.mjs
```
Pastikan 5 pemeriksaan berikut lulus 100%:
- `SMOKE-01`: HTTP `200` pada `/login` dengan header `x-content-type-options: nosniff` dan `x-frame-options: DENY`.
- `SMOKE-02`: Entry bundle code-split `index-*.js` aktif.
- `SMOKE-03`: Form login (`Username atau Email`, `PIN / Kata Sandi`, tombol `Masuk`) ter-render dan aksesibel.
- `SMOKE-04`: Akses unauthenticated ke `/finance` otomatis redirect ke `/login`.
- `SMOKE-05`: Nol `pageerror` dan nol `console.error` tak terduga di edge produksi.

---

## 4. Strategi Rollback & Go/No-Go Checklist

### 4.1 Prosedur Rollback
| Lapisan | Mekanisme Rollback |
| :--- | :--- |
| **Frontend (Cloudflare Pages)** | Lakukan *1-Click Rollback* ke deployment sebelumnya melalui Cloudflare Dashboard → Pages → `erpposs` → Deployments (< 1 menit). |
| **Edge Functions** | Checkout commit stabil sebelumnya di Git lalu deploy ulang fungsi terkait (`supabase functions deploy <nama>`). |
| **Database (PostgreSQL)** | **Dilarang `DROP` / downgrade destruktif** pada tabel produksi. Gunakan **Forward-Fix Compensating Migration** (migrasi baru untuk mengembalikan definisi RPC/policy/trigger sebelumnya), atau lakukan PITR jika terjadi kerusakan data masif. |

### 4.2 Go / No-Go Release Checklist
- [ ] Seluruh 3 tahap GitHub Actions `.github/workflows/qa-release-gate.yml` berstatus **PASS**.
- [ ] `VITE_ENABLE_FOUNDER_CONSOLE=false` pada build klien `erpposs.pages.dev`.
- [ ] Seluruh migrasi SQL baru telah diuji pada DB terisolasi (`supabase/tests/*`) dan diverifikasi `security_invoker` + RLS.
- [ ] `tenant-api` dan `bank-email-sync` di-deploy dengan `--no-verify-jwt` agar tidak ditolak 401 oleh gateway Supabase.
- [ ] `node scripts/qa_prod_smoke_test.mjs` lulus `SMOKE-01` s.d. `SMOKE-05` pasca-deploy.
