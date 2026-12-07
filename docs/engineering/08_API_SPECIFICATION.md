# 08. API Specification — RelayPOS

| Atribut | Nilai |
| :--- | :--- |
| **ID Dokumen** | `DOC-08-API` |
| **Produk** | RelayPOS (`jb-webapp`) |
| **Versi** | 1.0 (As-Built Baseline) |
| **Tanggal** | 7 Desember 2026 |
| **Referensi Utama** | `supabase/functions/*`, `supabase/config.toml`, `scripts/midtransDevProxy.js`, `src/services/apiKeyService.js` |

---

## 1. Standar Global Komunikasi API

- **Base URL Cloud Supabase**: `https://jutidxobdedygmjngmcq.supabase.co`
  - PostgREST Data API: `/rest/v1/*` (`max_rows = 1000` di `supabase/config.toml`)
  - RPC Endpoint: `/rest/v1/rpc/<nama_fungsi>`
  - Edge Functions: `/functions/v1/<nama_fungsi>`
- **Rate Limiting Auth (GoTrue `supabase/config.toml`)**: `sign_in_sign_ups: 30` per 5 menit/IP, `token_refresh: 150` per 5 menit/IP, `token_verifications: 30` per 5 menit/IP, `email_sent: 2` per jam.
- **Format Error Standar Edge Functions**: JSON `{ "ok": false, "error": "pesan_atau_kode_error" }` dengan kode HTTP semantik (`400`, `401`, `403`, `404`, `405`, `500`, `502`).

---

## 2. Kontrak 4 Supabase Edge Functions (Deno 2)

| Edge Function | Metode | `verify_jwt` (`config.toml`) | Mekanisme Autentikasi | Catatan Operasional Deploy |
| :--- | :---: | :---: | :--- | :--- |
| `midtrans-license-checkout` | `OPTIONS`, `POST` | `false` | Bearer User JWT (`auth.getUser`) + role `Owner` / `Super Admin` | Aktif di `config.toml` |
| `midtrans-license-webhook` | `OPTIONS`, `POST` | `false` | Midtrans `SHA-512` `signature_key` (`timingSafeEqual`) | Aktif di `config.toml` |
| `bank-email-sync` | `OPTIONS`, `POST` | `false` (`config.toml`) | Header `x-erpposs-webhook-secret` (`timingSafeEqualStr`) | Terdaftar di `config.toml`; dicek sebelum parse JSON |
| `tenant-api` | `OPTIONS`, `GET`, `POST` | `false` (`config.toml`) | Publik untuk `/v1/openapi.json`; `rpos_live_*` SHA-256 untuk REST & MCP | Terdaftar di `config.toml`; butuh Enterprise `api_gateway` |

---

### 2.1 `POST /functions/v1/midtrans-license-checkout`
Menginisiasi transaksi pembayaran Midtrans Snap atau memeriksa status pembayaran order lisensi Skema B2.
- **Header Wajib**: `Authorization: Bearer <user_jwt>`, `Content-Type: application/json`
- **Validasi Server**: Memastikan pemanggil aktif di `profiles` dengan peran `Owner` (hanya untuk `tenant_id` miliknya) atau `Super Admin`. Nominal dihitung dari `SKEMA_B2_CATALOG` di server (bukan dari payload klien). `return_url` divalidasi terhadap `ALLOWED_APP_ORIGINS`/`APP_ORIGIN`, `localhost`, atau `https://*.pages.dev`.

**Aksi 1: `create` (Default)**
```json
// Request
{
  "action": "create",
  "tenant_id": "uuid-tenant",
  "tier_code": "starter | pro | enterprise",
  "billing_cycle": "MONTHLY | QUARTERLY | ANNUAL",
  "return_url": "https://erpposs.pages.dev/admin?tab=license"
}
```
```json
// Response 200 OK
{
  "ok": true,
  "order_id": "RPOS-PRO-...",
  "token": "snap-token-string",
  "redirect_url": "https://app.midtrans.com/snap/v4/redirection/...",
  "amount": 1788000,
  "tier_code": "pro",
  "billing_cycle": "ANNUAL",
  "duration_days": 365
}
```

**Aksi 2: `status`**
```json
// Request
{ "action": "status", "tenant_id": "uuid-tenant", "order_id": "RPOS-PRO-..." }
```
```json
// Response 200 OK
{
  "ok": true,
  "status": "PAID | PENDING | EXPIRED | FAILED | REFUNDED",
  "order_id": "RPOS-PRO-...",
  "already_fulfilled": false,
  "fulfillment": { "status": "ACTIVE", "tier": "pro" }
}
```
- **Kode Status**: `200`, `400` (payload tidak valid), `401` (JWT invalid), `403` (bukan Owner/Super Admin), `404` (order tidak ditemukan), `405` (method salah), `500`, `502` (Midtrans upstream error / timeout 10s).

---

### 2.2 `POST /functions/v1/midtrans-license-webhook`
Menerima notifikasi asinkron dari Midtrans Payment Gateway.
- **Autentikasi**: Memverifikasi `signature_key === SHA512(order_id + status_code + gross_amount + MIDTRANS_SERVER_KEY)` menggunakan `timingSafeEqual` serta selisih nominal `Math.abs(gross_amount - db_amount) < 0.005`.
```json
// Request (dari Midtrans)
{
  "order_id": "RPOS-PRO-...",
  "status_code": "200",
  "gross_amount": "1788000.00",
  "signature_key": "sha512-hex",
  "transaction_status": "settlement",
  "fraud_status": "accept",
  "transaction_id": "midtrans-tx-id",
  "payment_type": "qris"
}
```
```json
// Response 200 OK
{
  "ok": true,
  "order_id": "RPOS-PRO-...",
  "status": "PAID",
  "fulfillment": { "activated": true }
}
```
- **Pemetaan Status**: `settlement` / `capture (accept)` → `fn_fulfill_license_payment_order`; `refund` / `partial_refund` / `chargeback` → `fn_handle_license_payment_refund` (menangguhkan lisensi menjadi `SUSPENDED`); `expire` → `EXPIRED`; `deny`/`cancel` → `FAILED`.

---

### 2.3 `POST /functions/v1/bank-email-sync`
Menerima payload email mutasi Bank Mandiri yang telah diparsing/diteruskan oleh forwarder eksternal.
- **Header Wajib**: `x-erpposs-webhook-secret: <secret>` (dicocokkan *constant-time* dengan `bank_email_connection_secrets.inbound_webhook_secret`).
```json
// Request
{
  "connection_id": "uuid-connection",
  "provider_message_id": "gmail-msg-12345",
  "sender_email": "notifikasi@bankmandiri.co.id",
  "sender_verified": true,
  "subject": "Notifikasi Transaksi Livin' Business",
  "received_at": "2026-12-07T10:15:00Z",
  "payload": {
    "account_last4": "4821",
    "direction": "CREDIT",
    "principal_amount": "250000.0000",
    "fee_amount": "0.0000",
    "bank_reference": "BMRI-20261207-001"
  }
}
```
```json
// Response 200 OK (langsung dari fn_ingest_mandiri_normalized_tx)
{
  "status": "INGESTED",
  "message_id": "uuid-msg",
  "draft_id": "uuid-draft",
  "review_status": "READY",
  "pocket_id": "uuid-pocket",
  "branch_id": "uuid-branch",
  "idempotent_replay": false
}
```

---

### 2.4 `tenant-api` (Zero-PII REST OpenAPI 3.1.0 & Remote MCP)
Melayani integrasi AI & BI eksternal khusus paket **Enterprise** (`api_gateway = true`, termasuk grace 7 hari).
- **Autentikasi**: Header `x-api-key: rpos_live_<40hex>` atau `Authorization: Bearer rpos_live_<40hex>` (dikecualikan untuk `GET /v1/openapi.json`). Kunci di-hash menggunakan WebCrypto `SHA-256` sebelum dikirim ke `fn_api_query_tenant_data`.
- **6 Scopes yang Didukung (`src/services/apiKeyService.js`)**: `read:insights`, `read:sales`, `read:cashflow`, `read:inventory`, `read:shifts`, `read:customers`.

#### Daftar Endpoint REST (`/functions/v1/tenant-api`)
| Endpoint | Metode | Scope Wajib | Query Parameter Didukung | Keterangan |
| :--- | :---: | :--- | :--- | :--- |
| `/v1/openapi.json` | `GET` | Publik | — | Spesifikasi skema OpenAPI 3.1.0 lengkap. |
| `/v1/health` | `GET` | Token valid | — | Status kesehatan gateway & informasi tenant terikat. |
| `/v1/ai/briefing` | `GET` | `read:insights` | `from`, `to`, `days`, `branch_id` | Ringkasan eksekutif bisnis bebas PII. |
| `/v1/sales` | `GET` | `read:sales` | `from`, `to`, `branch_id`, `status`, `page`, `limit` | Agregasi & transaksi struk bebas PII. |
| `/v1/cashflow` | `GET` | `read:cashflow` | `from`, `to`, `branch_id`, `pos`, `page`, `limit` | Arus kas terstruktur tanpa data sensitif staf. |
| `/v1/inventory` | `GET` | `read:inventory` | `branch_id`, `search`, `low_stock`, `page`, `limit` | Posisi stok & ambang batas kritis. |
| `/v1/shifts` | `GET` | `read:shifts` | `from`, `to`, `branch_id`, `page`, `limit` | Rekap tutup shift kasir & selisih laci. |
| `/v1/customers` | `GET` | `read:customers` | `branch_id`, `page`, `limit` | Segmentasi RFM agregat (*Zero-PII*: tanpa nomor telepon/nama pribadi). |

#### Endpoint Remote MCP (`POST /functions/v1/tenant-api/mcp`)
- **Protokol**: MCP Streamable HTTP JSON-RPC 2.0 (versi protokol `2025-03-26`).
- **Metode JSON-RPC**: `initialize`, `ping`, `notifications/initialized` (HTTP `202`), `tools/list`, `tools/call`.
- **6 Tools MCP Tersedia**: `get_business_briefing`, `get_sales`, `get_cashflow`, `get_inventory`, `get_shift_closings`, `get_customer_segments`.
```json
// Contoh Request POST /mcp
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "get_business_briefing",
    "arguments": { "days": 30 }
  }
}
```

---

## 3. Kontrak RPC PostgreSQL Utama (`/rest/v1/rpc/*`)

| Nama RPC | Pemanggil Sah | Parameter Inti | Ringkasan Output / Error |
| :--- | :--- | :--- | :--- |
| `fn_execute_checkout` | Owner, Admin Pusat, Admin, Kasir | `(p_tenant_id, p_branch_id, p_struk_payload, p_cafe_items, p_carwash_payload)` | JSON struk + `id_struk`; error `ACCOUNT_MAPPING_MISSING`, `INSUFFICIENT_STOCK` |
| `fn_settle_pending_bill` | Owner, Admin Pusat, Admin, Kasir | `(p_tenant_id, p_branch_id, p_settle_payload)` | JSON struk lunas; error `PRICE_MODIFICATION_FORBIDDEN`, `40900 IDEMPOTENCY_CONFLICT` |
| `fn_void_or_cancel_receipt` | Owner, Admin Pusat, Admin, Kasir | `(p_tenant_id, p_id_struk, p_reason)` | Status `Batal`, stok & poin dipulihkan, jurnal pembalik |
| `fn_get_cashier_shift_preview` | Owner, Admin Pusat, Admin, Kasir | `(p_tenant_id, p_branch_id, p_kasir_name, p_tanggal)` | Ringkasan kas laci WIB & ekspektasi kas |
| `fn_close_cashier_shift` | Owner, Admin Pusat, Admin, Kasir | `(p_tenant_id, p_branch_id, p_payload)` | Record `cashier_shift_closings` + selisih laci |
| `fn_record_cashier_money_exchange` | Owner, Admin Pusat, Admin, Kasir | `(p_tenant_id, p_branch_id, p_payload)` | Mutasi kas <-> bank & jurnal GL seimbang |
| `fn_record_manual_cashflow` | Owner, Admin Pusat, Admin | `(p_tenant_id, p_branch_id, p_payload)` | Record `cashflow` + GL dua arah |
| `fn_mutate_manual_cashflow` | Owner, Admin Pusat, Admin | `(p_tenant_id, p_cashflow_id, p_action, p_payload)` | Pembaruan/penghapusan transaksi manual + reversal GL lama |
| `fn_get_pos_inventory_stock` | Semua peran operasional (khususnya Kasir) | `(p_tenant_id, p_branch_id)` | Daftar stok **tanpa** `harga_beli` / HPP |
| `fn_get_active_carwash_crew` | Semua peran operasional | `(p_tenant_id, p_branch_id)` | `{ id, nama, is_active }` **tanpa** kolom gaji/payroll |
| `redeem_customer_reward` | Owner, Admin Pusat, Admin, Kasir | `(p_tenant_id, p_branch_id, p_plat, p_id_struk, p_request_key)` | Stamp terverifikasi lunas + `entitlement_seq` atau `LOYALTY_PROGRAM_UNAVAILABLE` |
| `fn_post_bank_transaction_draft` | Owner, Admin Pusat, Super Admin | `(p_draft_id, p_expected_version, p_pocket_id, ...)` | Posting mutasi Bank Mandiri dengan optimistic lock |
| `fn_activate_license_key` | Owner, Super Admin | `(p_license_key, p_tenant_id)` | Status lisensi terbarui (blokir 12 kunci demo & cross-tier stacking) |
| `fn_founder_update_tenant_license` | Super Admin / `service_role` | `(p_tenant_id, p_plan, p_add_months, p_notes)` | Override tier & tanggal kedaluwarsa ACID |
| `fn_create_tenant_api_key` | Owner, Admin Pusat, Super Admin (Enterprise) | `(p_tenant_id, p_name, p_scopes, p_branch_id, ...)` | Plaintext key `rpos_live_...` (tampil 1x) + metadata hash |
| `fn_update_tenant_role_overrides` | Owner, Super Admin (Enterprise) | `(p_tenant_id, p_role_overrides)` | Payload override tersanitasi (maks 10 switch whitelist) |
| `fn_get_owner_consolidated_summary` | Owner, Super Admin | `(p_start_date, p_end_date)` | Rekap omzet, beban terdeduplikasi, dan saldo kantong lintas outlet |
| `fn_switch_active_tenant` | Owner, Super Admin | `(p_tenant_id)` | Validasi `tenant_memberships` Owner & perbarui `profiles.tenant_id` |

---

## 4. Realtime Channel & Midtrans Dev Proxy Lokal

1. **Supabase Realtime (`src/hooks/domain/useCarwashQueue.js`)**:
   - Channel: `carwash-queue-realtime` berlangganan event `postgres_changes` pada tabel `carwash` dengan filter `tenant_id=eq.<activeTenantId>` dan *debounce* `250 ms` untuk mencegah badai re-fetch di papan antrean.
2. **Vite Local Midtrans Dev Proxy (`scripts/midtransDevProxy.js`)**:
   - Endpoint dev-only: `POST /__midtrans-dev/checkout` (hanya aktif saat `vite serve` / `command === 'serve'`).
   - Menolak `Origin` selain `localhost` / `127.0.0.1` (`403`) dan menolak konfigurasi `MIDTRANS_ENV=production` (`503 PRODUCTION_BLOCKED_IN_DEV`).
   - Membaca kunci Sandbox dari `.env` atau `MIDTRANS KEY.txt` dan berkomunikasi ke `app.sandbox.midtrans.com` / `api.sandbox.midtrans.com` (timeout 10 detik).
