-- ==============================================================================
-- MIGRATION: 20261207000002_input_length_and_media_bounds.sql
-- PURPOSE  : Anti-bypass PostgreSQL CHECK (octet_length <= N) bounds on all
--            user-writable TEXT columns and Base64 image fields (NOT VALID so
--            historical rows never block deployment while all new/updated rows
--            are strictly enforced).
-- ==============================================================================

BEGIN;

DO $$
DECLARE
    v_spec RECORD;
    v_con_name TEXT;
    v_relid OID;
BEGIN
    FOR v_spec IN
        SELECT * FROM (VALUES
            ('daftar_harga_menu', 'foto_url', 524288),
            ('daftar_harga_menu', 'deskripsi', 2000),
            ('stok_barang', 'foto_url', 524288),
            ('stok_barang', 'keterangan', 2000),
            ('beta_feedback', 'user_name', 200),
            ('beta_feedback', 'user_role', 100),
            ('beta_feedback', 'category', 100),
            ('beta_feedback', 'page_path', 300),
            ('beta_feedback', 'status', 50),
            ('beta_feedback', 'message', 4000),
            ('branches', 'alamat', 1000),
            ('carwash', 'barang_berharga', 1000),
            ('carwash', 'catatan_kendaraan', 1000),
            ('carwash', 'keterangan', 2000),
            ('carwash', 'kondisi_bodi', 1000),
            ('carwash_packages', 'description', 2000),
            ('carwash_packages', 'keterangan', 2000),
            ('cashflow', 'keterangan_transaksi', 2000),
            ('cashier_shift_closings', 'kasir', 200),
            ('cashier_shift_closings', 'catatan', 2000),
            ('crm_customers', 'catatan_khusus', 2000),
            ('struk', 'catatan', 2000),
            ('struk', 'catatan_inap', 2000),
            ('struk', 'keterangan', 2000),
            ('struk', 'idempotency_key', 200),
            ('struk', 'settle_hash', 200),
            ('tenant_invitations', 'email', 255),
            ('tenant_invitations', 'role', 100),
            ('tenant_invitations', 'status', 50),
            ('tenants', 'business_type', 50),
            ('license_keys', 'notes', 1000),
            ('license_keys', 'revocation_reason', 1000)
        ) AS t(tbl, col, max_bytes)
    LOOP
        v_con_name := 'chk_' || v_spec.tbl || '_' || v_spec.col || '_maxlen';
        v_relid := to_regclass('public.' || quote_ident(v_spec.tbl));

        IF v_relid IS NOT NULL AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = v_spec.tbl
              AND column_name = v_spec.col
        ) AND NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = v_relid
              AND conname = v_con_name
        ) THEN
            EXECUTE format(
                'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (%I IS NULL OR octet_length(%I) <= %s) NOT VALID',
                v_spec.tbl,
                v_con_name,
                v_spec.col,
                v_spec.col,
                v_spec.max_bytes
            );
        END IF;
    END LOOP;
END $$;

COMMIT;
