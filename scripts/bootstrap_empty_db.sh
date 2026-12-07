#!/usr/bin/env bash
# ==============================================================================
# Bootstrap Empty PostgreSQL Database Safely (DR / Fresh Staging Only)
# NOTE: For Production Disaster Recovery, ALWAYS prefer restoring the latest
#       encrypted .dump.enc via pg_restore rather than replaying 001..012.
# ==============================================================================
set -euo pipefail

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "Usage: DATABASE_URL=postgres://... bash scripts/bootstrap_empty_db.sh" >&2
  exit 1
fi

repo_dir="$(cd -- "$(dirname -- "$0")/.." && pwd)"
table_count="$(psql "$DATABASE_URL" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';")"

if [[ "$table_count" -ne 0 ]]; then
  echo "ABORT: Schema 'public' tidak kosong ($table_count tabel). Skrip ini hanya untuk DB kosong." >&2
  exit 1
fi

echo "[1/2] Menerapkan baseline terpadu supabase/relaypos_unified_cloud_schema.sql..."
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/relaypos_unified_cloud_schema.sql" >/dev/null

echo "[2/2] Menerapkan migrasi bertanggal (2026*.sql) secara berurutan..."
for migration in "$repo_dir"/supabase/migrations/2026*.sql; do
  echo "  -> $(basename "$migration")"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$migration" >/dev/null
done

echo "SUCCESS: Database kosong berhasil di-bootstrap ke skema RelayPOS terkini."
