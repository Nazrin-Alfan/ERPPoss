-- ==============================================================================
-- MIGRATION: 20261129000001_tenant_role_overrides.sql
-- PURPOSE  : Guardrailed per-tenant role overrides (Tahap A + B RBAC Calibration):
--            1. Add public.tenants.role_overrides JSONB NOT NULL DEFAULT '{}'
--            2. Add IMMUTABLE fn_sanitize_role_overrides() enforcing the exact
--               10 whitelisted (role, permission) boolean pairs across the 4
--               active login roles (Admin Pusat, Admin, Kasir, Staff Kantor).
--            3. Add STABLE SECURITY DEFINER fn_tenant_role_allows() and
--               fn_update_tenant_role_overrides() (Owner / Super Admin only).
--            4. Patch fn_void_or_cancel_receipt to guard VOID of already-paid
--               receipts behind CAN_VOID_PAID_TRANSACTION (default OFF for Kasir).
--            5. Update RLS policies (cashflow, pengeluaran, chart_of_accounts,
--               journal_entries, journal_entry_lines, stok_barang, and catalog
--               tables) using (SELECT ...) initPlan optimization.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. SCHEMA ADDITION (ZERO-DOWNTIME)
-- ------------------------------------------------------------------------------
ALTER TABLE public.tenants
    ADD COLUMN IF NOT EXISTS role_overrides JSONB NOT NULL DEFAULT '{}'::jsonb;

-- ------------------------------------------------------------------------------
-- 2. WHITELIST SANITIZER & GUARDRAILED POLICY EVALUATOR
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_sanitize_role_overrides(p_overrides JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
    v_result JSONB := '{}'::jsonb;
    v_role_key TEXT;
    v_perm_key TEXT;
    v_role_obj JSONB;
    v_clean_role JSONB;
    v_val JSONB;
    v_bool BOOLEAN;
BEGIN
    IF p_overrides IS NULL OR jsonb_typeof(p_overrides) <> 'object' THEN
        RETURN '{}'::jsonb;
    END IF;

    -- 11 Whitelisted switches across the 4 active login roles (operational WA is fixed ON and never restricted)
    FOR v_role_key IN SELECT unnest(ARRAY['Admin Pusat', 'Admin', 'Kasir', 'Staff Kantor']) LOOP
        v_role_obj := p_overrides -> v_role_key;
        IF v_role_obj IS NOT NULL AND jsonb_typeof(v_role_obj) = 'object' THEN
            v_clean_role := '{}'::jsonb;
            FOR v_perm_key IN
                SELECT CASE v_role_key
                    WHEN 'Admin Pusat' THEN unnest(ARRAY['CAN_VIEW_REPORTS', 'CAN_MANAGE_CATALOG'])
                    WHEN 'Admin' THEN unnest(ARRAY['CAN_VIEW_EXECUTIVE_DASHBOARD', 'CAN_DELETE_FINANCE', 'CAN_MANAGE_CATALOG', 'CAN_ACCESS_CRM'])
                    WHEN 'Kasir' THEN unnest(ARRAY['CAN_VOID_PAID_TRANSACTION', 'CAN_VIEW_INVENTORY_STOCK', 'CAN_ACCESS_CRM'])
                    WHEN 'Staff Kantor' THEN unnest(ARRAY['CAN_VIEW_FINANCE', 'CAN_OPNAME_INVENTORY'])
                END
            LOOP
                v_val := v_role_obj -> v_perm_key;
                IF v_val IS NOT NULL AND jsonb_typeof(v_val) = 'boolean' THEN
                    v_bool := (v_val)::boolean;
                    v_clean_role := v_clean_role || jsonb_build_object(v_perm_key, v_bool);
                END IF;
            END LOOP;

            IF v_clean_role <> '{}'::jsonb THEN
                v_result := v_result || jsonb_build_object(v_role_key, v_clean_role);
            END IF;
        END IF;
    END LOOP;

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_sanitize_role_overrides(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_sanitize_role_overrides(JSONB) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_tenant_role_allows(
    p_tenant_id UUID,
    p_role TEXT,
    p_permission TEXT,
    p_default BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_is_whitelisted BOOLEAN := FALSE;
    v_overrides JSONB;
    v_val JSONB;
BEGIN
    IF p_role IN ('Super Admin', 'Owner') THEN
        RETURN TRUE;
    END IF;

    IF p_tenant_id IS NULL OR p_role IS NULL OR p_permission IS NULL THEN
        RETURN COALESCE(p_default, FALSE);
    END IF;

    v_is_whitelisted := (
        (p_role = 'Admin Pusat' AND p_permission IN ('CAN_VIEW_REPORTS', 'CAN_MANAGE_CATALOG'))
        OR (p_role = 'Admin' AND p_permission IN ('CAN_VIEW_EXECUTIVE_DASHBOARD', 'CAN_DELETE_FINANCE', 'CAN_MANAGE_CATALOG', 'CAN_ACCESS_CRM'))
        OR (p_role = 'Kasir' AND p_permission IN ('CAN_VOID_PAID_TRANSACTION', 'CAN_VIEW_INVENTORY_STOCK', 'CAN_ACCESS_CRM'))
        OR (p_role = 'Staff Kantor' AND p_permission IN ('CAN_VIEW_FINANCE', 'CAN_OPNAME_INVENTORY'))
    );

    IF NOT v_is_whitelisted THEN
        RETURN COALESCE(p_default, FALSE);
    END IF;

    SELECT t.role_overrides
    INTO v_overrides
    FROM public.tenants t
    WHERE t.id = p_tenant_id
    LIMIT 1;

    IF v_overrides IS NULL OR jsonb_typeof(v_overrides) <> 'object' THEN
        RETURN COALESCE(p_default, FALSE);
    END IF;

    v_val := v_overrides -> p_role -> p_permission;
    IF v_val IS NOT NULL AND jsonb_typeof(v_val) = 'boolean' THEN
        RETURN (v_val)::boolean;
    END IF;

    RETURN COALESCE(p_default, FALSE);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_tenant_role_allows(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_tenant_role_allows(UUID, TEXT, TEXT, BOOLEAN) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_update_tenant_role_overrides(
    p_tenant_id UUID,
    p_overrides JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_caller_uid UUID;
    v_caller_role TEXT;
    v_caller_tenant UUID;
    v_caller_active BOOLEAN;
    v_is_member BOOLEAN := FALSE;
    v_clean JSONB;
BEGIN
    v_caller_uid := auth.uid();
    IF v_caller_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi pengguna diperlukan.' USING ERRCODE = '42501';
    END IF;

    v_caller_role := public.current_user_role();
    IF v_caller_role NOT IN ('Super Admin', 'Owner') THEN
        RAISE EXCEPTION 'FORBIDDEN: Hanya Owner atau Super Admin yang berwenang mengatur hak akses role.' USING ERRCODE = '42501';
    END IF;

    SELECT tenant_id, is_active
    INTO v_caller_tenant, v_caller_active
    FROM public.profiles
    WHERE id = v_caller_uid
    LIMIT 1;

    IF v_caller_active IS NOT TRUE THEN
        RAISE EXCEPTION 'USER_INACTIVE: Akun pengguna tidak aktif.' USING ERRCODE = '42501';
    END IF;

    IF p_tenant_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD: tenant_id wajib diisi.' USING ERRCODE = '22023';
    END IF;

    IF v_caller_role <> 'Super Admin' THEN
        IF v_caller_tenant = p_tenant_id THEN
            v_is_member := TRUE;
        ELSE
            SELECT EXISTS (
                SELECT 1
                FROM public.tenant_memberships m
                WHERE m.tenant_id = p_tenant_id
                  AND m.user_id = v_caller_uid
            ) INTO v_is_member;
        END IF;

        IF NOT v_is_member THEN
            RAISE EXCEPTION 'TENANT_FORBIDDEN: Anda tidak memiliki akses ke outlet ini.' USING ERRCODE = '42501';
        END IF;
    END IF;

    v_clean := public.fn_sanitize_role_overrides(p_overrides);

    UPDATE public.tenants
    SET role_overrides = v_clean,
        updated_at = NOW()
    WHERE id = p_tenant_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'TENANT_NOT_FOUND: Tenant tidak ditemukan.' USING ERRCODE = 'P0002';
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'tenant_id', p_tenant_id,
        'role_overrides', v_clean
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_update_tenant_role_overrides(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_update_tenant_role_overrides(UUID, JSONB) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. PATCH fn_void_or_cancel_receipt (GUARD VOID OF PAID RECEIPTS)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_void_or_cancel_receipt(p_tenant_id uuid, p_id_struk text, p_reason text DEFAULT 'Dibatalkan oleh Kasir/Owner'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_caller_id UUID;
    v_caller_tenant UUID;
    v_caller_branch UUID;
    v_caller_role TEXT;
    v_caller_active BOOLEAN;

    v_clean_id TEXT := TRIM(COALESCE(p_id_struk, ''));
    v_struk RECORD;
    v_was_paid BOOLEAN;
    v_bk RECORD;
    v_cf RECORD;
    v_orig_je RECORD;
    v_rev_je_id UUID;
    v_line RECORD;
    v_restored_items INT := 0;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi pengguna diperlukan.' USING ERRCODE = '42501';
    END IF;

    SELECT tenant_id, branch_id, LOWER(TRIM(role)), is_active
    INTO v_caller_tenant, v_caller_branch, v_caller_role, v_caller_active
    FROM public.profiles WHERE id = v_caller_id;

    IF NOT FOUND OR v_caller_active IS NOT TRUE THEN
        RAISE EXCEPTION 'USER_INACTIVE: Keanggotaan aktif diperlukan.' USING ERRCODE = '42501';
    END IF;
    IF p_tenant_id IS NULL OR v_caller_tenant IS DISTINCT FROM p_tenant_id THEN
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Akses lintas tenant ditolak.' USING ERRCODE = '42501';
    END IF;
    IF v_caller_role NOT IN ('super admin', 'owner', 'admin pusat', 'admin', 'kasir') OR v_caller_role IS NULL THEN
        RAISE EXCEPTION 'FORBIDDEN: Peran pengguna tidak diizinkan membatalkan transaksi.' USING ERRCODE = '42501';
    END IF;
    IF v_clean_id = '' THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD: ID Struk wajib diisi.' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(('x' || substr(md5('void:' || p_tenant_id::text || ':' || v_clean_id), 1, 15))::bit(64)::bigint);

    SELECT *
    INTO v_struk
    FROM public.struk
    WHERE tenant_id = p_tenant_id AND id_struk = v_clean_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RECEIPT_NOT_FOUND: Struk "%" tidak ditemukan.', v_clean_id USING ERRCODE = 'P0002';
    END IF;

    IF v_caller_role IN ('kasir', 'admin') AND v_caller_branch IS NOT NULL AND v_struk.branch_id IS DISTINCT FROM v_caller_branch THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Kasir tidak diizinkan membatalkan struk cabang lain.' USING ERRCODE = '42501';
    END IF;

    IF UPPER(TRIM(COALESCE(v_struk.status_bayar, ''))) = 'BATAL' THEN
        RETURN jsonb_build_object(
            'success', TRUE,
            'status', 'ALREADY_CANCELLED',
            'id_struk', v_clean_id,
            'was_replayed', TRUE
        );
    END IF;

    v_was_paid := UPPER(TRIM(COALESCE(v_struk.status_bayar, ''))) IN ('SELESAI', 'PAID', 'LUNAS');

    -- Tahap A+B Guard: Kasir can still cancel unpaid pending bills, but VOID on paid receipts requires CAN_VOID_PAID_TRANSACTION
    IF v_was_paid AND v_caller_role = 'kasir' THEN
        IF NOT public.fn_tenant_role_allows(p_tenant_id, 'Kasir', 'CAN_VOID_PAID_TRANSACTION', FALSE) THEN
            RAISE EXCEPTION 'VOID_FORBIDDEN: Pembatalan (VOID) struk yang sudah lunas memerlukan izin Admin atau Owner.' USING ERRCODE = '42501';
        END IF;
    END IF;

    -- 1. Restore inventory from barang_keluar
    FOR v_bk IN
        SELECT id, id_bahan_baku, id_barang, jumlah_keluar
        FROM public.barang_keluar
        WHERE tenant_id = p_tenant_id
          AND (
              id_struk = v_clean_id
              OR keterangan LIKE '%Struk: ' || v_clean_id || '%'
          )
    LOOP
        IF v_bk.id_bahan_baku IS NOT NULL AND COALESCE(v_bk.jumlah_keluar, 0) > 0 THEN
            UPDATE public.stok_barang
            SET stok = COALESCE(stok, 0) + v_bk.jumlah_keluar,
                stok_akhir = COALESCE(stok_akhir, stok, 0) + v_bk.jumlah_keluar,
                updated_at = NOW()
            WHERE id = v_bk.id_bahan_baku AND tenant_id = p_tenant_id;
            v_restored_items := v_restored_items + 1;
        END IF;
    END LOOP;

    -- 2. Mark struk, cafe, and carwash (zeroing commission) as Batal
    UPDATE public.struk
    SET status_bayar = 'Batal',
        status_pembayaran = 'Batal',
        catatan = TRIM(BOTH ' | ' FROM COALESCE(catatan, '') || ' | VOID: ' || COALESCE(NULLIF(TRIM(p_reason), ''), 'Dibatalkan')),
        updated_at = NOW()
    WHERE id = v_struk.id AND tenant_id = p_tenant_id;

    UPDATE public.cafe
    SET status = 'Batal'
    WHERE tenant_id = p_tenant_id AND id_struk = v_clean_id;

    UPDATE public.carwash
    SET status = 'Batal',
        gaji_anggota = 0.00,
        gaji_pencuci = 0.00
    WHERE tenant_id = p_tenant_id AND id_struk = v_clean_id;

    -- 3. Reverse Cashflow & General Ledger only if the receipt was previously Paid
    IF v_was_paid THEN
        FOR v_cf IN
            SELECT id_sumber, pocket_id, pos, pemasukan, branch_id
            FROM public.cashflow
            WHERE tenant_id = p_tenant_id
              AND jenis = 'Pemasukan'
              AND COALESCE(pemasukan, 0) > 0
              AND (
                  id_sumber IN (
                      'CF-POS-' || v_clean_id,
                      'CF-POS-CASH-' || v_clean_id,
                      'CF-POS-DIGITAL-' || v_clean_id,
                      'CF-SETTLE-' || v_clean_id,
                      'CF-SETTLE-CASH-' || v_clean_id,
                      'CF-SETTLE-DIGITAL-' || v_clean_id
                  )
              )
        LOOP
            INSERT INTO public.cashflow (
                id, tenant_id, branch_id, id_sumber, tanggal,
                keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
                pocket_id, pos, apakah_stok, created_at
            ) VALUES (
                gen_random_uuid(), p_tenant_id, COALESCE(v_cf.branch_id, v_struk.branch_id),
                'CF-VOID-' || v_cf.id_sumber, CURRENT_DATE,
                'Pembatalan / Void Struk POS: ' || v_clean_id || ' (' || COALESCE(NULLIF(TRIM(p_reason), ''), 'Void') || ')',
                'Pengeluaran', 'Pembatalan / Void POS', 0.00, v_cf.pemasukan,
                v_cf.pocket_id, v_cf.pos, FALSE, NOW()
            );
        END LOOP;

        FOR v_orig_je IN
            SELECT id, branch_id, entry_no, total_amount
            FROM public.journal_entries
            WHERE tenant_id = p_tenant_id
              AND status = 'POSTED'
              AND entry_no IN ('JE-POS-' || v_clean_id, 'JE-SETTLE-' || v_clean_id)
        LOOP
            v_rev_je_id := gen_random_uuid();
            INSERT INTO public.journal_entries (
                id, tenant_id, branch_id, entry_no, date, memo, total_amount, status, created_at
            ) VALUES (
                v_rev_je_id, p_tenant_id, COALESCE(v_orig_je.branch_id, v_struk.branch_id),
                'JE-VOID-' || v_orig_je.entry_no, CURRENT_DATE,
                'Reversal / Void ' || v_orig_je.entry_no || ': ' || COALESCE(NULLIF(TRIM(p_reason), ''), 'Dibatalkan'),
                v_orig_je.total_amount, 'DRAFT', NOW()
            );

            FOR v_line IN
                SELECT account_id, debit, credit, memo
                FROM public.journal_entry_lines
                WHERE tenant_id = p_tenant_id AND journal_entry_id = v_orig_je.id
            LOOP
                INSERT INTO public.journal_entry_lines (
                    id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
                ) VALUES (
                    gen_random_uuid(), p_tenant_id, v_rev_je_id, v_line.account_id,
                    v_line.credit, v_line.debit, 'VOID: ' || COALESCE(v_line.memo, v_clean_id), NOW()
                );
            END LOOP;

            UPDATE public.journal_entries
            SET status = 'POSTED'
            WHERE id = v_rev_je_id AND tenant_id = p_tenant_id;
        END LOOP;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'status', 'CANCELLED',
        'id_struk', v_clean_id,
        'was_paid', v_was_paid,
        'restored_stock_items', v_restored_items,
        'was_replayed', FALSE
    );
END;
$function$;

-- ------------------------------------------------------------------------------
-- 4. SYNCHRONIZED RLS POLICIES WITH TENANT ROLE OVERRIDES
-- ------------------------------------------------------------------------------

-- 4A. Cashflow (Split FOR ALL into granular SELECT/INSERT/UPDATE/DELETE)
DROP POLICY IF EXISTS cashflow_write_policy ON public.cashflow;
DROP POLICY IF EXISTS cashflow_select_policy ON public.cashflow;
DROP POLICY IF EXISTS cashflow_insert_policy ON public.cashflow;
DROP POLICY IF EXISTS cashflow_update_policy ON public.cashflow;
DROP POLICY IF EXISTS cashflow_delete_policy ON public.cashflow;

CREATE POLICY cashflow_select_policy ON public.cashflow
FOR SELECT TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.fn_is_tenant_wide_manager())
        OR ((SELECT public.current_user_role()) = 'Admin' AND branch_id = (SELECT public.current_branch_id()))
        OR (
            (SELECT public.current_user_role()) = 'Staff Kantor'
            AND branch_id = (SELECT public.current_branch_id())
            AND public.fn_tenant_role_allows(tenant_id, 'Staff Kantor', 'CAN_VIEW_FINANCE', FALSE)
        )
    )
);

CREATE POLICY cashflow_insert_policy ON public.cashflow
FOR INSERT TO authenticated
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.fn_is_tenant_wide_manager())
        OR ((SELECT public.current_user_role()) = 'Admin' AND branch_id = (SELECT public.current_branch_id()))
        OR (
            (SELECT public.current_user_role()) = 'Staff Kantor'
            AND branch_id = (SELECT public.current_branch_id())
            AND public.fn_tenant_role_allows(tenant_id, 'Staff Kantor', 'CAN_VIEW_FINANCE', FALSE)
        )
    )
);

CREATE POLICY cashflow_update_policy ON public.cashflow
FOR UPDATE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.fn_is_tenant_wide_manager())
        OR (
            (SELECT public.current_user_role()) = 'Admin'
            AND branch_id = (SELECT public.current_branch_id())
            AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_DELETE_FINANCE', FALSE)
        )
    )
)
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.fn_is_tenant_wide_manager())
        OR (
            (SELECT public.current_user_role()) = 'Admin'
            AND branch_id = (SELECT public.current_branch_id())
            AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_DELETE_FINANCE', FALSE)
        )
    )
);

CREATE POLICY cashflow_delete_policy ON public.cashflow
FOR DELETE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.fn_is_tenant_wide_manager())
        OR (
            (SELECT public.current_user_role()) = 'Admin'
            AND branch_id = (SELECT public.current_branch_id())
            AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_DELETE_FINANCE', FALSE)
        )
    )
);

-- 4B. Pengeluaran UPDATE & DELETE (Admin requires CAN_DELETE_FINANCE override)
DROP POLICY IF EXISTS pengeluaran_update_policy ON public.pengeluaran;
CREATE POLICY pengeluaran_update_policy ON public.pengeluaran
FOR UPDATE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.fn_is_tenant_wide_manager())
        OR (
            (SELECT public.current_user_role()) = 'Admin'
            AND branch_id = (SELECT public.current_branch_id())
            AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_DELETE_FINANCE', FALSE)
        )
        OR ((SELECT public.current_user_role()) = 'Kasir' AND branch_id = (SELECT public.current_branch_id()) AND tanggal = CURRENT_DATE AND id_cashflow IS NULL)
    )
)
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.fn_is_tenant_wide_manager())
        OR (
            (SELECT public.current_user_role()) = 'Admin'
            AND branch_id = (SELECT public.current_branch_id())
            AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_DELETE_FINANCE', FALSE)
        )
        OR ((SELECT public.current_user_role()) = 'Kasir' AND branch_id = (SELECT public.current_branch_id()) AND tanggal = CURRENT_DATE AND id_cashflow IS NULL)
    )
);

DROP POLICY IF EXISTS pengeluaran_delete_policy ON public.pengeluaran;
CREATE POLICY pengeluaran_delete_policy ON public.pengeluaran
FOR DELETE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.fn_is_tenant_wide_manager())
        OR (
            (SELECT public.current_user_role()) = 'Admin'
            AND branch_id = (SELECT public.current_branch_id())
            AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_DELETE_FINANCE', FALSE)
        )
        OR ((SELECT public.current_user_role()) = 'Kasir' AND branch_id = (SELECT public.current_branch_id()) AND tanggal = CURRENT_DATE AND id_cashflow IS NULL)
    )
);

-- 4C. General Ledger / Reports SELECT (Admin Pusat unlocked only when CAN_VIEW_REPORTS override is ON)
DROP POLICY IF EXISTS coa_select_policy ON public.chart_of_accounts;
CREATE POLICY coa_select_policy ON public.chart_of_accounts
FOR SELECT TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR (
            (SELECT public.current_user_role()) = 'Admin Pusat'
            AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_VIEW_REPORTS', FALSE)
        )
    )
);

DROP POLICY IF EXISTS je_select_policy ON public.journal_entries;
CREATE POLICY je_select_policy ON public.journal_entries
FOR SELECT TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR (
            (SELECT public.current_user_role()) = 'Admin Pusat'
            AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_VIEW_REPORTS', FALSE)
        )
    )
);

DROP POLICY IF EXISTS jel_select_policy ON public.journal_entry_lines;
CREATE POLICY jel_select_policy ON public.journal_entry_lines
FOR SELECT TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR (
            (SELECT public.current_user_role()) = 'Admin Pusat'
            AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_VIEW_REPORTS', FALSE)
        )
    )
);

-- 4D. Inventory Opname (Staff Kantor allowed on own branch when CAN_OPNAME_INVENTORY is ON)
DROP POLICY IF EXISTS stok_write_policy_update ON public.stok_barang;
CREATE POLICY stok_write_policy_update ON public.stok_barang
FOR UPDATE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.fn_is_management_role())
        OR (
            (SELECT public.current_user_role()) = 'Staff Kantor'
            AND public.fn_tenant_role_allows(tenant_id, 'Staff Kantor', 'CAN_OPNAME_INVENTORY', FALSE)
        )
    )
    AND public.fn_has_operational_branch_access(tenant_id, branch_id)
)
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.fn_is_management_role())
        OR (
            (SELECT public.current_user_role()) = 'Staff Kantor'
            AND public.fn_tenant_role_allows(tenant_id, 'Staff Kantor', 'CAN_OPNAME_INVENTORY', FALSE)
        )
    )
    AND public.fn_has_operational_branch_access(tenant_id, branch_id)
);

-- 4E. Shared Catalog Tables (Admin Pusat default ON, Admin default OFF, controllable by Owner)
DROP POLICY IF EXISTS menu_write_policy_insert ON public.daftar_harga_menu;
CREATE POLICY menu_write_policy_insert ON public.daftar_harga_menu
FOR INSERT TO authenticated
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

DROP POLICY IF EXISTS menu_write_policy_update ON public.daftar_harga_menu;
CREATE POLICY menu_write_policy_update ON public.daftar_harga_menu
FOR UPDATE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
)
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

DROP POLICY IF EXISTS menu_write_policy_delete ON public.daftar_harga_menu;
CREATE POLICY menu_write_policy_delete ON public.daftar_harga_menu
FOR DELETE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

DROP POLICY IF EXISTS packages_write_policy_insert ON public.carwash_packages;
CREATE POLICY packages_write_policy_insert ON public.carwash_packages
FOR INSERT TO authenticated
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

DROP POLICY IF EXISTS packages_write_policy_update ON public.carwash_packages;
CREATE POLICY packages_write_policy_update ON public.carwash_packages
FOR UPDATE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
)
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

DROP POLICY IF EXISTS packages_write_policy_delete ON public.carwash_packages;
CREATE POLICY packages_write_policy_delete ON public.carwash_packages
FOR DELETE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

DROP POLICY IF EXISTS diskon_write_policy_insert ON public.diskon;
CREATE POLICY diskon_write_policy_insert ON public.diskon
FOR INSERT TO authenticated
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

DROP POLICY IF EXISTS diskon_write_policy_update ON public.diskon;
CREATE POLICY diskon_write_policy_update ON public.diskon
FOR UPDATE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
)
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

DROP POLICY IF EXISTS diskon_write_policy_delete ON public.diskon;
CREATE POLICY diskon_write_policy_delete ON public.diskon
FOR DELETE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

DROP POLICY IF EXISTS resep_write_policy_insert ON public.resep;
CREATE POLICY resep_write_policy_insert ON public.resep
FOR INSERT TO authenticated
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
);

DROP POLICY IF EXISTS resep_write_policy_update ON public.resep;
CREATE POLICY resep_write_policy_update ON public.resep
FOR UPDATE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
)
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
);

DROP POLICY IF EXISTS resep_write_policy_delete ON public.resep;
CREATE POLICY resep_write_policy_delete ON public.resep
FOR DELETE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
);

DROP POLICY IF EXISTS categories_write_policy_insert ON public.master_categories;
CREATE POLICY categories_write_policy_insert ON public.master_categories
FOR INSERT TO authenticated
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
);

DROP POLICY IF EXISTS categories_write_policy_update ON public.master_categories;
CREATE POLICY categories_write_policy_update ON public.master_categories
FOR UPDATE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
)
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
);

DROP POLICY IF EXISTS categories_write_policy_delete ON public.master_categories;
CREATE POLICY categories_write_policy_delete ON public.master_categories
FOR DELETE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner')
        OR ((SELECT public.current_user_role()) = 'Admin Pusat' AND public.fn_tenant_role_allows(tenant_id, 'Admin Pusat', 'CAN_MANAGE_CATALOG', TRUE))
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_MANAGE_CATALOG', FALSE))
    )
);

-- 4F. CRM & Loyalty Program Policies (Controllable by Owner between Admin Cabang & Kasir)
DROP POLICY IF EXISTS crm_loyalty_programs_write_policy_insert ON public.crm_loyalty_programs;
CREATE POLICY crm_loyalty_programs_write_policy_insert ON public.crm_loyalty_programs
FOR INSERT TO authenticated
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner', 'Admin Pusat')
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_ACCESS_CRM', TRUE))
        OR ((SELECT public.current_user_role()) = 'Kasir' AND public.fn_tenant_role_allows(tenant_id, 'Kasir', 'CAN_ACCESS_CRM', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

DROP POLICY IF EXISTS crm_loyalty_programs_write_policy_update ON public.crm_loyalty_programs;
CREATE POLICY crm_loyalty_programs_write_policy_update ON public.crm_loyalty_programs
FOR UPDATE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner', 'Admin Pusat')
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_ACCESS_CRM', TRUE))
        OR ((SELECT public.current_user_role()) = 'Kasir' AND public.fn_tenant_role_allows(tenant_id, 'Kasir', 'CAN_ACCESS_CRM', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
)
WITH CHECK (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner', 'Admin Pusat')
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_ACCESS_CRM', TRUE))
        OR ((SELECT public.current_user_role()) = 'Kasir' AND public.fn_tenant_role_allows(tenant_id, 'Kasir', 'CAN_ACCESS_CRM', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

DROP POLICY IF EXISTS crm_loyalty_programs_write_policy_delete ON public.crm_loyalty_programs;
CREATE POLICY crm_loyalty_programs_write_policy_delete ON public.crm_loyalty_programs
FOR DELETE TO authenticated
USING (
    tenant_id = (SELECT public.current_tenant_id())
    AND (
        (SELECT public.current_user_role()) IN ('Super Admin', 'Owner', 'Admin Pusat')
        OR ((SELECT public.current_user_role()) = 'Admin' AND public.fn_tenant_role_allows(tenant_id, 'Admin', 'CAN_ACCESS_CRM', TRUE))
        OR ((SELECT public.current_user_role()) = 'Kasir' AND public.fn_tenant_role_allows(tenant_id, 'Kasir', 'CAN_ACCESS_CRM', FALSE))
    )
    AND public.fn_has_shared_catalog_access(tenant_id, branch_id)
);

COMMIT;
