-- ==============================================================================
-- MIGRATION: 20261206000001_security_and_integrity_hardening.sql
-- PURPOSE  : Batch 1 Security & Data Integrity Hardening
--   1. Cross-tenant Owner privilege escalation & branch validation fixes
--   2. Sensitive column protection trigger on public.tenants
--   3. Void receipt boundary regex, Cashflow/GL parity (CF-EXP-), COA guards
--   4. Enterprise feature-gate checks (api_gateway / custom_roles)
--   5. Anti tier-stacking on license renewal & Midtrans refund revocation RPC
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. PRIVATE HELPER: Resolve effective tenant role & branch for caller
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._fn_assert_tenant_access(
    p_uid UUID,
    p_tenant_id UUID,
    OUT out_role TEXT,
    OUT out_branch_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_prof RECORD;
    v_tm RECORD;
BEGIN
    IF p_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi pengguna diperlukan.' USING ERRCODE = '42501';
    END IF;

    SELECT tenant_id, branch_id, role, is_active
    INTO v_prof
    FROM public.profiles
    WHERE id = p_uid;

    IF NOT FOUND OR v_prof.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'USER_INACTIVE: Akun staf tidak aktif.' USING ERRCODE = '42501';
    END IF;

    IF p_tenant_id IS NULL THEN
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Tenant ID wajib disertakan.' USING ERRCODE = '42501';
    END IF;

    IF v_prof.role = 'Super Admin' THEN
        out_role := 'Super Admin';
        out_branch_id := v_prof.branch_id;
        RETURN;
    END IF;

    IF v_prof.tenant_id = p_tenant_id THEN
        out_role := v_prof.role;
        out_branch_id := v_prof.branch_id;
        RETURN;
    END IF;

    SELECT tm.role, tm.branch_id
    INTO v_tm
    FROM public.tenant_memberships tm
    WHERE tm.user_id = p_uid
      AND tm.tenant_id = p_tenant_id
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Akses lintas tenant ditolak.' USING ERRCODE = '42501';
    END IF;

    out_role := v_tm.role;
    out_branch_id := v_tm.branch_id;
END;
$$;

REVOKE ALL ON FUNCTION public._fn_assert_tenant_access(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 2. CROSS-TENANT OWNER ESCALATION FIXES (tenant_memberships role = 'Owner')
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_switch_active_tenant(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid           UUID := auth.uid();
    v_profile       RECORD;
    v_membership    RECORD;
    v_target_tenant RECORD;
    v_target_branch UUID;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi pengguna diperlukan.' USING ERRCODE = '42501';
    END IF;

    SELECT id, role, is_active, tenant_id, branch_id
    INTO v_profile
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR v_profile.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'USER_INACTIVE: Akun tidak aktif.' USING ERRCODE = '42501';
    END IF;

    IF p_tenant_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_TENANT: Tenant ID wajib diisi.';
    END IF;

    SELECT id, nama, status, business_type
    INTO v_target_tenant
    FROM public.tenants
    WHERE id = p_tenant_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'TENANT_NOT_FOUND: Outlet tidak ditemukan.';
    END IF;

    IF v_profile.role <> 'Super Admin' THEN
        IF v_profile.role <> 'Owner' THEN
            RAISE EXCEPTION 'FORBIDDEN: Hanya Owner atau Super Admin yang dapat berpindah outlet.' USING ERRCODE = '42501';
        END IF;

        IF v_profile.tenant_id IS DISTINCT FROM p_tenant_id THEN
            SELECT tenant_id, branch_id
            INTO v_membership
            FROM public.tenant_memberships
            WHERE user_id = v_uid
              AND tenant_id = p_tenant_id
              AND LOWER(TRIM(role)) = 'owner';

            IF NOT FOUND THEN
                RAISE EXCEPTION 'TENANT_FORBIDDEN: Anda tidak memiliki akses Owner ke outlet ini.' USING ERRCODE = '42501';
            END IF;
        END IF;
    END IF;

    SELECT id INTO v_target_branch
    FROM public.branches
    WHERE tenant_id = p_tenant_id AND is_active = TRUE
    ORDER BY (id = v_membership.branch_id) DESC NULLS LAST, (is_main = TRUE) DESC, (kode = 'MAIN') DESC, created_at ASC
    LIMIT 1;

    PERFORM pg_catalog.set_config(
        'relaypos.trusted_tenant_switch',
        v_uid::text || ':' || p_tenant_id::text,
        TRUE
    );

    BEGIN
        UPDATE public.profiles
        SET tenant_id = p_tenant_id,
            branch_id = v_target_branch,
            updated_at = NOW()
        WHERE id = v_uid;
    EXCEPTION WHEN OTHERS THEN
        PERFORM pg_catalog.set_config('relaypos.trusted_tenant_switch', '', TRUE);
        RAISE;
    END;

    PERFORM pg_catalog.set_config('relaypos.trusted_tenant_switch', '', TRUE);

    RETURN jsonb_build_object(
        'success', TRUE,
        'tenant_id', p_tenant_id,
        'branch_id', v_target_branch
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_switch_active_tenant(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_switch_active_tenant(UUID) TO authenticated, service_role;

-- Patch fn_protect_profile_role_and_tenant to require tm.role = 'Owner' on switch
DO $$
DECLARE
    v_fn_def TEXT;
BEGIN
    SELECT pg_get_functiondef('public.fn_protect_profile_role_and_tenant()'::regprocedure) INTO v_fn_def;
    IF v_fn_def IS NOT NULL AND position('LOWER(TRIM(tm.role)) = ''owner''' in v_fn_def) = 0 THEN
        v_fn_def := replace(
            v_fn_def,
            'WHERE tm.user_id = v_caller_uid' || E'\n' || '                  AND tm.tenant_id = NEW.tenant_id',
            'WHERE tm.user_id = v_caller_uid' || E'\n' || '                  AND tm.tenant_id = NEW.tenant_id' || E'\n' || '                  AND LOWER(TRIM(tm.role)) = ''owner'''
        );
        -- Also handle CRLF or single-line formatting
        IF position('LOWER(TRIM(tm.role)) = ''owner''' in v_fn_def) = 0 THEN
            v_fn_def := regexp_replace(
                v_fn_def,
                '(FROM\s+public\.tenant_memberships\s+tm\s+WHERE\s+tm\.user_id\s*=\s*v_caller_uid\s+AND\s+tm\.tenant_id\s*=\s*NEW\.tenant_id)',
                '\1 AND LOWER(TRIM(tm.role)) = ''owner''',
                'i'
            );
        END IF;
        EXECUTE v_fn_def;
    END IF;
END $$;

-- Patch RLS tenant_licenses_read
DROP POLICY IF EXISTS tenant_licenses_read ON public.tenant_licenses;
CREATE POLICY tenant_licenses_read ON public.tenant_licenses
  FOR SELECT TO authenticated
  USING (
    ((SELECT public.current_user_role())::text = 'Super Admin'::text)
    OR (
      ((SELECT public.current_user_role())::text = 'Owner'::text)
      AND (
        (tenant_id = (SELECT public.current_tenant_id()))
        OR (EXISTS (
          SELECT 1 FROM public.tenant_memberships m
          WHERE m.tenant_id = tenant_licenses.tenant_id
            AND m.user_id = (SELECT auth.uid())
            AND LOWER(TRIM(m.role)) = 'owner'
        ))
      )
    )
  );

-- Patch fn_get_owner_consolidated_summary
DO $$
DECLARE
    v_fn_def TEXT;
BEGIN
    SELECT pg_get_functiondef('public.fn_get_owner_consolidated_summary(date, date)'::regprocedure) INTO v_fn_def;
    IF v_fn_def IS NOT NULL AND position('LOWER(TRIM(m.role)) = ''owner''' in v_fn_def) = 0 THEN
        v_fn_def := regexp_replace(
            v_fn_def,
            '(FROM\s+public\.tenant_memberships\s+m\s+WHERE\s+m\.tenant_id\s*=\s*t\.id\s+AND\s+m\.user_id\s*=\s*v_uid)',
            '\1 AND LOWER(TRIM(m.role)) = ''owner''',
            'i'
        );
        EXECUTE v_fn_def;
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 3. PROTECT SENSITIVE COLUMNS ON public.tenants
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_protect_tenants_sensitive_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_jwt_role TEXT := '';
BEGIN
    IF COALESCE(pg_catalog.current_setting('app.bypass_tenant_guard', TRUE), '') = 'on' THEN
        RETURN NEW;
    END IF;

    IF current_user IN ('postgres', 'supabase_admin', 'service_role') THEN
        RETURN NEW;
    END IF;

    BEGIN
        v_jwt_role := COALESCE(
            NULLIF(pg_catalog.current_setting('request.jwt.claim.role', TRUE), ''),
            pg_catalog.current_setting('request.jwt.claims', TRUE)::jsonb->>'role',
            ''
        );
    EXCEPTION WHEN OTHERS THEN
        v_jwt_role := '';
    END;

    IF v_jwt_role = 'service_role' OR public.current_user_role() = 'Super Admin' THEN
        RETURN NEW;
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.plan IS DISTINCT FROM OLD.plan
       OR NEW.is_test_tenant IS DISTINCT FROM OLD.is_test_tenant
       OR NEW.slug IS DISTINCT FROM OLD.slug
       OR NEW.role_overrides IS DISTINCT FROM OLD.role_overrides THEN
        RAISE EXCEPTION 'TENANT_PROTECTED_COLUMN: Perubahan status, plan, slug, is_test_tenant, atau role_overrides hanya diizinkan melalui sistem/RPC resmi.'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_protect_tenants_sensitive_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_tenants_sensitive_columns ON public.tenants;
CREATE TRIGGER trg_protect_tenants_sensitive_columns
BEFORE UPDATE ON public.tenants
FOR EACH ROW
EXECUTE FUNCTION public.fn_protect_tenants_sensitive_columns();

-- Patch fn_update_tenant_role_overrides: require tm.role = 'owner', custom_roles license feature, and bypass GUC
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
    v_lic RECORD;
    v_expiry TIMESTAMPTZ;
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
                  AND LOWER(TRIM(m.role)) = 'owner'
            ) INTO v_is_member;
        END IF;

        IF NOT v_is_member THEN
            RAISE EXCEPTION 'TENANT_FORBIDDEN: Anda tidak memiliki akses Owner ke outlet ini.' USING ERRCODE = '42501';
        END IF;

        SELECT status, expires_at, valid_until, features
        INTO v_lic
        FROM public.tenant_licenses
        WHERE tenant_id = p_tenant_id
        ORDER BY created_at DESC
        LIMIT 1;

        v_expiry := COALESCE(v_lic.expires_at, v_lic.valid_until);
        IF NOT FOUND
           OR UPPER(TRIM(COALESCE(v_lic.status, ''))) NOT IN ('ACTIVE', 'TRIAL')
           OR (v_expiry IS NOT NULL AND (v_expiry + INTERVAL '7 days') < NOW())
           OR COALESCE((v_lic.features->>'custom_roles')::boolean, FALSE) IS NOT TRUE THEN
            RAISE EXCEPTION 'FEATURE_LOCKED: Kustomisasi hak akses role hanya tersedia untuk paket Enterprise aktif.' USING ERRCODE = '42501';
        END IF;
    END IF;

    v_clean := public.fn_sanitize_role_overrides(p_overrides);

    PERFORM pg_catalog.set_config('app.bypass_tenant_guard', 'on', TRUE);
    BEGIN
        UPDATE public.tenants
        SET role_overrides = v_clean,
            updated_at = NOW()
        WHERE id = p_tenant_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'TENANT_NOT_FOUND: Tenant tidak ditemukan.' USING ERRCODE = 'P0002';
        END IF;
    EXCEPTION WHEN OTHERS THEN
        PERFORM pg_catalog.set_config('app.bypass_tenant_guard', '', TRUE);
        RAISE;
    END;
    PERFORM pg_catalog.set_config('app.bypass_tenant_guard', '', TRUE);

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
-- 4. PATCH 5 FINANCE & SHIFT RPCs (effective tm.role + branch ownership)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_close_cashier_shift(
    p_tenant_id uuid,
    p_branch_id uuid DEFAULT NULL::uuid,
    p_kasir text DEFAULT 'KASIR'::text,
    p_tanggal date DEFAULT NULL::date,
    p_modal_awal numeric DEFAULT 0,
    p_kas_fisik numeric DEFAULT 0,
    p_catatan text DEFAULT ''::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_uid               UUID := auth.uid();
    v_eff_role          TEXT;
    v_eff_branch        UUID;
    v_branch            UUID;
    v_tanggal           DATE := COALESCE(p_tanggal, (NOW() AT TIME ZONE 'Asia/Jakarta')::date);
    v_kasir             TEXT := COALESCE(NULLIF(btrim(COALESCE(p_kasir, '')), ''), 'KASIR');
    v_cash_sales        NUMERIC(15, 2) := 0.00;
    v_digital_sales     NUMERIC(15, 2) := 0.00;
    v_expenses          NUMERIC(15, 2) := 0.00;
    v_exchange_cash_out NUMERIC(15, 2) := 0.00;
    v_expected          NUMERIC(15, 2) := 0.00;
    v_physical          NUMERIC(15, 2) := COALESCE(p_kas_fisik, 0);
    v_discrepancy       NUMERIC(15, 2) := 0.00;
    v_closing_id        UUID := gen_random_uuid();
BEGIN
    SELECT out_role, out_branch_id INTO v_eff_role, v_eff_branch
    FROM public._fn_assert_tenant_access(v_uid, p_tenant_id);

    IF v_eff_role NOT IN ('Super Admin', 'Owner', 'Admin Pusat', 'Admin', 'Kasir') THEN
        RAISE EXCEPTION 'FORBIDDEN: Peran ini tidak berwenang menutup shift kasir.' USING ERRCODE = '42501';
    END IF;

    PERFORM public.fn_assert_active_tenant_license(p_tenant_id);

    v_branch := COALESCE(p_branch_id, v_eff_branch);

    IF v_eff_role IN ('Kasir', 'Admin') AND v_eff_branch IS NOT NULL AND v_branch IS DISTINCT FROM v_eff_branch THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Kasir hanya dapat menutup shift pada cabangnya sendiri.' USING ERRCODE = '42501';
    END IF;

    IF v_branch IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.branches
        WHERE id = v_branch AND tenant_id = p_tenant_id AND is_active IS TRUE
    ) THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Cabang tidak terdaftar atau tidak aktif dalam tenant ini.' USING ERRCODE = '42501';
    END IF;

    SELECT
        COALESCE(SUM(
            CASE
                WHEN UPPER(COALESCE(metode_bayar, '')) = 'SPLIT' THEN COALESCE(nominal_cash, 0)
                WHEN UPPER(COALESCE(metode_bayar, '')) IN ('CASH', 'TUNAI') THEN COALESCE(total_tagihan, 0)
                ELSE 0
            END
        ), 0),
        COALESCE(SUM(
            CASE
                WHEN UPPER(COALESCE(metode_bayar, '')) = 'SPLIT' THEN COALESCE(nominal_qris, 0) + COALESCE(nominal_transfer, 0)
                WHEN UPPER(COALESCE(metode_bayar, '')) NOT IN ('CASH', 'TUNAI') THEN COALESCE(total_tagihan, 0)
                ELSE 0
            END
        ), 0)
    INTO v_cash_sales, v_digital_sales
    FROM public.struk
    WHERE tenant_id = p_tenant_id
      AND (v_branch IS NULL OR branch_id = v_branch)
      AND COALESCE((waktu_dibayar AT TIME ZONE 'Asia/Jakarta')::date, tanggal) = v_tanggal
      AND UPPER(COALESCE(status_bayar, '')) IN ('SELESAI', 'LUNAS', 'PAID');

    SELECT COALESCE(SUM(COALESCE(nominal, 0)), 0)
    INTO v_expenses
    FROM public.pengeluaran
    WHERE tenant_id = p_tenant_id
      AND (v_branch IS NULL OR branch_id = v_branch)
      AND tanggal = v_tanggal
      AND (pos IS NULL OR UPPER(pos) LIKE '%CASH%' OR UPPER(TRIM(pos)) = 'KASIR')
      AND LOWER(COALESCE(jenis, '')) NOT LIKE '%pindah%';

    SELECT COALESCE(SUM(COALESCE(pengeluaran, 0)), 0)
    INTO v_exchange_cash_out
    FROM public.cashflow
    WHERE tenant_id = p_tenant_id
      AND (v_branch IS NULL OR branch_id = v_branch)
      AND tanggal = v_tanggal
      AND kategori = 'Tukar Uang'
      AND UPPER(COALESCE(pos, '')) LIKE '%CASH%';

    v_expected := COALESCE(p_modal_awal, 0) + v_cash_sales - v_expenses - v_exchange_cash_out;
    v_discrepancy := v_physical - v_expected;

    INSERT INTO public.cashier_shift_closings (
        id, tenant_id, branch_id, tanggal, kasir,
        modal_awal, penjualan_tunai, penjualan_digital, pengeluaran_kasir,
        tukar_uang_keluar, ekspektasi_kas, kas_fisik, selisih, catatan, closed_by
    ) VALUES (
        v_closing_id, p_tenant_id, v_branch, v_tanggal, UPPER(v_kasir),
        COALESCE(p_modal_awal, 0), v_cash_sales, v_digital_sales, v_expenses,
        v_exchange_cash_out, v_expected, v_physical, v_discrepancy, NULLIF(btrim(COALESCE(p_catatan, '')), ''), v_uid
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'closing_id', v_closing_id,
        'tanggal', v_tanggal,
        'kasir', UPPER(v_kasir),
        'modal_awal', COALESCE(p_modal_awal, 0),
        'penjualan_tunai', v_cash_sales,
        'penjualan_digital', v_digital_sales,
        'pengeluaran_kasir', v_expenses,
        'tukar_uang_keluar', v_exchange_cash_out,
        'ekspektasi_kas', v_expected,
        'kas_fisik', v_physical,
        'selisih', v_discrepancy
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_close_cashier_shift(uuid, uuid, text, date, numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_close_cashier_shift(uuid, uuid, text, date, numeric, numeric, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_get_cashier_shift_preview(
    p_tenant_id uuid,
    p_branch_id uuid DEFAULT NULL::uuid,
    p_tanggal date DEFAULT NULL::date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_uid               UUID := auth.uid();
    v_eff_role          TEXT;
    v_eff_branch        UUID;
    v_branch            UUID;
    v_tanggal           DATE := COALESCE(p_tanggal, (NOW() AT TIME ZONE 'Asia/Jakarta')::date);
    v_cash_sales        NUMERIC(15, 2) := 0.00;
    v_digital_sales     NUMERIC(15, 2) := 0.00;
    v_expenses          NUMERIC(15, 2) := 0.00;
    v_exchange_cash_out NUMERIC(15, 2) := 0.00;
BEGIN
    SELECT out_role, out_branch_id INTO v_eff_role, v_eff_branch
    FROM public._fn_assert_tenant_access(v_uid, p_tenant_id);

    IF v_eff_role NOT IN ('Super Admin', 'Owner', 'Admin Pusat', 'Admin', 'Kasir') THEN
        RAISE EXCEPTION 'FORBIDDEN: Peran ini tidak berwenang melihat rekap shift kasir.' USING ERRCODE = '42501';
    END IF;

    v_branch := COALESCE(p_branch_id, v_eff_branch);

    IF v_eff_role IN ('Kasir', 'Admin') AND v_eff_branch IS NOT NULL AND v_branch IS DISTINCT FROM v_eff_branch THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Kasir hanya dapat melihat rekap shift cabangnya sendiri.' USING ERRCODE = '42501';
    END IF;

    IF v_branch IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.branches
        WHERE id = v_branch AND tenant_id = p_tenant_id AND is_active IS TRUE
    ) THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Cabang tidak terdaftar atau tidak aktif dalam tenant ini.' USING ERRCODE = '42501';
    END IF;

    SELECT
        COALESCE(SUM(
            CASE
                WHEN UPPER(COALESCE(metode_bayar, '')) = 'SPLIT' THEN COALESCE(nominal_cash, 0)
                WHEN UPPER(COALESCE(metode_bayar, '')) IN ('CASH', 'TUNAI') THEN COALESCE(total_tagihan, 0)
                ELSE 0
            END
        ), 0),
        COALESCE(SUM(
            CASE
                WHEN UPPER(COALESCE(metode_bayar, '')) = 'SPLIT' THEN COALESCE(nominal_qris, 0) + COALESCE(nominal_transfer, 0)
                WHEN UPPER(COALESCE(metode_bayar, '')) NOT IN ('CASH', 'TUNAI') THEN COALESCE(total_tagihan, 0)
                ELSE 0
            END
        ), 0)
    INTO v_cash_sales, v_digital_sales
    FROM public.struk
    WHERE tenant_id = p_tenant_id
      AND (v_branch IS NULL OR branch_id = v_branch)
      AND COALESCE((waktu_dibayar AT TIME ZONE 'Asia/Jakarta')::date, tanggal) = v_tanggal
      AND UPPER(COALESCE(status_bayar, '')) IN ('SELESAI', 'LUNAS', 'PAID');

    SELECT COALESCE(SUM(COALESCE(nominal, 0)), 0)
    INTO v_expenses
    FROM public.pengeluaran
    WHERE tenant_id = p_tenant_id
      AND (v_branch IS NULL OR branch_id = v_branch)
      AND tanggal = v_tanggal
      AND (pos IS NULL OR UPPER(pos) LIKE '%CASH%' OR UPPER(TRIM(pos)) = 'KASIR')
      AND LOWER(COALESCE(jenis, '')) NOT LIKE '%pindah%';

    SELECT COALESCE(SUM(COALESCE(pengeluaran, 0)), 0)
    INTO v_exchange_cash_out
    FROM public.cashflow
    WHERE tenant_id = p_tenant_id
      AND (v_branch IS NULL OR branch_id = v_branch)
      AND tanggal = v_tanggal
      AND kategori = 'Tukar Uang'
      AND UPPER(COALESCE(pos, '')) LIKE '%CASH%';

    RETURN jsonb_build_object(
        'success', TRUE,
        'tanggal', v_tanggal,
        'branch_id', v_branch,
        'cash_sales', v_cash_sales,
        'digital_sales', v_digital_sales,
        'expenses', v_expenses,
        'exchange_cash_out', v_exchange_cash_out
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_get_cashier_shift_preview(uuid, uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_get_cashier_shift_preview(uuid, uuid, date) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_record_cashier_money_exchange(
    p_tenant_id UUID,
    p_branch_id UUID DEFAULT NULL,
    p_kasir TEXT DEFAULT 'KASIR',
    p_cash_out NUMERIC DEFAULT 0,
    p_qris_in NUMERIC DEFAULT 0,
    p_customer TEXT DEFAULT 'Umum',
    p_tanggal DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_caller_id UUID := auth.uid();
    v_caller_branch UUID;
    v_caller_role TEXT;
    v_effective_branch_id UUID;
    v_cash_out NUMERIC(18, 4) := ROUND(COALESCE(p_cash_out, 0), 4);
    v_qris_in NUMERIC(18, 4) := ROUND(COALESCE(p_qris_in, 0), 4);
    v_admin_fee NUMERIC(18, 4);
    v_customer TEXT := COALESCE(NULLIF(BTRIM(p_customer), ''), 'Umum');
    v_kasir TEXT := UPPER(COALESCE(NULLIF(BTRIM(p_kasir), ''), 'KASIR'));
    v_tanggal DATE := COALESCE(p_tanggal, (NOW() AT TIME ZONE 'Asia/Jakarta')::date);
    v_tx_ref TEXT := 'EXCH-' || to_char(clock_timestamp() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDDHH24MISS') || '-' || upper(substr(md5(random()::text), 1, 4));
    v_cash_row RECORD;
    v_bank_row RECORD;
    v_bank_pos TEXT := 'SALDO REKENING Y';
    v_new_cash_bal NUMERIC(18, 4);
    v_new_bank_bal NUMERIC(18, 4);
    v_coa_kas UUID;
    v_coa_bank UUID;
    v_coa_other_inc UUID;
    v_coa_exp UUID;
    v_lines JSONB := '[]'::jsonb;
BEGIN
    SELECT LOWER(TRIM(out_role)), out_branch_id INTO v_caller_role, v_caller_branch
    FROM public._fn_assert_tenant_access(v_caller_id, p_tenant_id);

    IF v_caller_role NOT IN ('super admin', 'owner', 'admin pusat', 'admin', 'kasir') OR v_caller_role IS NULL THEN
        RAISE EXCEPTION 'FORBIDDEN: Peran pengguna tidak diizinkan mencatat tukar uang.' USING ERRCODE = '42501';
    END IF;

    PERFORM public.fn_assert_active_tenant_license(p_tenant_id);

    v_effective_branch_id := COALESCE(p_branch_id, v_caller_branch);
    IF v_effective_branch_id IS NULL THEN
        SELECT id INTO v_effective_branch_id
        FROM public.branches
        WHERE tenant_id = p_tenant_id AND is_active IS TRUE
        ORDER BY is_main DESC NULLS LAST, created_at ASC
        LIMIT 1;
    END IF;

    IF v_caller_role IN ('kasir', 'admin') AND v_caller_branch IS NOT NULL AND v_effective_branch_id IS DISTINCT FROM v_caller_branch THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Peran ini hanya dapat mencatat mutasi pada cabangnya sendiri.' USING ERRCODE = '42501';
    END IF;

    IF v_effective_branch_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.branches
        WHERE id = v_effective_branch_id AND tenant_id = p_tenant_id AND is_active IS TRUE
    ) THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Cabang tidak terdaftar atau tidak aktif dalam tenant ini.' USING ERRCODE = '42501';
    END IF;

    IF v_cash_out <= 0 OR v_qris_in <= 0 THEN
        RAISE EXCEPTION 'INVALID_EXCHANGE_AMOUNT: Nominal uang tunai dan transfer QRIS wajib lebih dari 0.';
    END IF;

    v_admin_fee := v_qris_in - v_cash_out;

    SELECT id, pos, balance, account_id INTO v_cash_row
    FROM public.pos_balances
    WHERE tenant_id = p_tenant_id
      AND (pos = 'SALDO CASH' OR UPPER(COALESCE(tipe, '')) = 'CASH')
      AND (branch_id = v_effective_branch_id OR branch_id IS NULL)
    ORDER BY (pos = 'SALDO CASH') DESC, (branch_id = v_effective_branch_id) DESC NULLS LAST, updated_at DESC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        INSERT INTO public.pos_balances (tenant_id, branch_id, pos, label, tipe, balance, color, is_active)
        VALUES (p_tenant_id, v_effective_branch_id, 'SALDO CASH', 'Kas Tunai Laci Kasir', 'CASH', 0.0000, 'emerald', TRUE)
        RETURNING id, pos, balance, account_id INTO v_cash_row;
    END IF;

    SELECT id, pos, balance, account_id INTO v_bank_row
    FROM public.pos_balances
    WHERE tenant_id = p_tenant_id
      AND UPPER(COALESCE(tipe, 'BANK')) = 'BANK'
      AND (branch_id = v_effective_branch_id OR branch_id IS NULL)
    ORDER BY (pos = 'SALDO REKENING Y') DESC, (branch_id = v_effective_branch_id) DESC NULLS LAST, is_active DESC, updated_at ASC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        INSERT INTO public.pos_balances (tenant_id, branch_id, pos, label, tipe, balance, color, is_active)
        VALUES (p_tenant_id, v_effective_branch_id, 'SALDO REKENING Y', 'Rekening QRIS & Transfer Utama', 'BANK', 0.0000, 'blue', TRUE)
        RETURNING id, pos, balance, account_id INTO v_bank_row;
    END IF;

    v_bank_pos := v_bank_row.pos;

    INSERT INTO public.cashflow (
        id, tenant_id, branch_id, pocket_id, id_cashflow, id_sumber, tanggal,
        keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
        pos, saldo_kas, apakah_stok, created_at
    ) VALUES
        (
            gen_random_uuid(), p_tenant_id, v_effective_branch_id, v_cash_row.id,
            v_tx_ref || '-CASH', v_tx_ref, v_tanggal,
            'Tukar Uang Cash Keluar (' || v_kasir || ') - Cust: ' || v_customer,
            'Pindah', 'Tukar Uang', 0.0000, v_cash_out,
            v_cash_row.pos, 0.0000, FALSE, NOW()
        ),
        (
            gen_random_uuid(), p_tenant_id, v_effective_branch_id, v_bank_row.id,
            v_tx_ref || '-BANK', v_tx_ref, v_tanggal,
            'Tukar Uang QRIS Masuk (' || v_kasir || ') - Cust: ' || v_customer,
            'Pindah', 'Tukar Uang', LEAST(v_cash_out, v_qris_in), 0.0000,
            v_bank_pos, 0.0000, FALSE, NOW()
        );

    IF v_admin_fee > 0 THEN
        INSERT INTO public.cashflow (
            id, tenant_id, branch_id, pocket_id, id_cashflow, id_sumber, tanggal,
            keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
            pos, saldo_kas, apakah_stok, created_at
        ) VALUES (
            gen_random_uuid(), p_tenant_id, v_effective_branch_id, v_bank_row.id,
            v_tx_ref || '-FEE', v_tx_ref, v_tanggal,
            'Biaya Admin Tukar Uang (' || v_kasir || ') - Cust: ' || v_customer,
            'Pemasukan', 'Pendapatan Lain-lain', v_admin_fee, 0.0000,
            v_bank_pos, 0.0000, FALSE, NOW()
        );
    END IF;

    v_coa_kas := COALESCE(v_cash_row.account_id, public._fn_resolve_coa_id(p_tenant_id, ARRAY['1101', '1001']));
    v_coa_bank := COALESCE(v_bank_row.account_id, public._fn_resolve_coa_id(p_tenant_id, ARRAY['1102', '1002']));
    v_coa_other_inc := public._fn_resolve_coa_id(p_tenant_id, ARRAY['4202', '4102', '4101']);
    v_coa_exp := public._fn_resolve_coa_id(p_tenant_id, ARRAY['6102', '6101']);

    IF v_coa_kas IS NOT NULL AND v_coa_bank IS NOT NULL THEN
        v_lines := jsonb_build_array(
            jsonb_build_object('account_id', v_coa_bank, 'debit', v_qris_in, 'credit', 0, 'memo', 'QRIS Masuk Tukar Uang ' || v_tx_ref),
            jsonb_build_object('account_id', v_coa_kas, 'debit', 0, 'credit', v_cash_out, 'memo', 'Kas Tunai Keluar Tukar Uang ' || v_tx_ref)
        );
        IF v_admin_fee > 0 AND v_coa_other_inc IS NOT NULL THEN
            v_lines := v_lines || jsonb_build_array(
                jsonb_build_object('account_id', v_coa_other_inc, 'debit', 0, 'credit', v_admin_fee, 'memo', 'Biaya Admin Tukar Uang ' || v_tx_ref)
            );
        ELSIF v_admin_fee < 0 AND v_coa_exp IS NOT NULL THEN
            v_lines := v_lines || jsonb_build_array(
                jsonb_build_object('account_id', v_coa_exp, 'debit', ABS(v_admin_fee), 'credit', 0, 'memo', 'Selisih Kurang Tukar Uang ' || v_tx_ref)
            );
        END IF;

        IF (v_admin_fee = 0)
           OR (v_admin_fee > 0 AND v_coa_other_inc IS NOT NULL)
           OR (v_admin_fee < 0 AND v_coa_exp IS NOT NULL) THEN
            PERFORM public._fn_post_balanced_journal(
                p_tenant_id, v_effective_branch_id, 'JE-' || v_tx_ref, v_tanggal,
                'Tukar Cash ke QRIS (' || v_kasir || ') - Cust: ' || v_customer,
                v_lines, v_caller_id
            );
        END IF;
    END IF;

    SELECT v_cash_row.balance + COALESCE(SUM(COALESCE(pemasukan, 0) - COALESCE(pengeluaran, 0)), 0)
    INTO v_new_cash_bal
    FROM public.cashflow
    WHERE tenant_id = p_tenant_id AND pocket_id = v_cash_row.id;

    SELECT v_bank_row.balance + COALESCE(SUM(COALESCE(pemasukan, 0) - COALESCE(pengeluaran, 0)), 0)
    INTO v_new_bank_bal
    FROM public.cashflow
    WHERE tenant_id = p_tenant_id AND pocket_id = v_bank_row.id;

    RETURN jsonb_build_object(
        'success', TRUE,
        'reference_id', v_tx_ref,
        'cash_out', v_cash_out,
        'qris_in', v_qris_in,
        'admin_fee', v_admin_fee,
        'cash_pocket_id', v_cash_row.id,
        'bank_pocket_id', v_bank_row.id,
        'cash_balance', v_new_cash_bal,
        'bank_balance', v_new_bank_bal,
        'bank_pos', v_bank_pos
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_record_cashier_money_exchange(UUID, UUID, TEXT, NUMERIC, NUMERIC, TEXT, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_record_cashier_money_exchange(UUID, UUID, TEXT, NUMERIC, NUMERIC, TEXT, DATE) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_record_manual_cashflow(
    p_tenant_id UUID,
    p_branch_id UUID DEFAULT NULL,
    p_payload JSONB DEFAULT '{}'::jsonb,
    p_items JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_eff_role TEXT;
    v_eff_branch UUID;
    v_branch UUID;
    v_mode TEXT := UPPER(COALESCE(NULLIF(BTRIM(p_payload->>'mode'), ''), 'EXPENSE'));
    v_tanggal DATE := COALESCE(NULLIF(BTRIM(p_payload->>'tanggal'), '')::date, (NOW() AT TIME ZONE 'Asia/Jakarta')::date);
    v_nominal NUMERIC(18, 4) := ROUND(COALESCE((p_payload->>'nominal')::numeric, 0), 4);
    v_jenis TEXT := COALESCE(NULLIF(BTRIM(p_payload->>'jenis'), ''), CASE WHEN v_mode = 'INCOME' THEN 'Pemasukan' WHEN v_mode = 'PRIVE' THEN 'Mutasi Internal' WHEN v_mode = 'TRANSFER' THEN 'Pindah' ELSE 'Pengeluaran Bersama' END);
    v_kategori TEXT := COALESCE(NULLIF(BTRIM(p_payload->>'kategori'), ''), CASE WHEN v_mode = 'INCOME' THEN 'Pemasukan Lain-lain' WHEN v_mode = 'PRIVE' THEN 'Prive / Penarikan Owner' WHEN v_mode = 'TRANSFER' THEN 'Pindah' ELSE 'Operasional' END);
    v_ket TEXT := COALESCE(NULLIF(BTRIM(p_payload->>'keterangan_transaksi'), ''), 'Transaksi Manual Buku Kas');
    v_pos TEXT := COALESCE(NULLIF(BTRIM(p_payload->>'pos'), ''), 'SALDO CASH');
    v_pos_asal TEXT := COALESCE(NULLIF(BTRIM(p_payload->>'pos_asal'), ''), v_pos);
    v_pos_tujuan TEXT := NULLIF(BTRIM(p_payload->>'pos_tujuan'), '');
    v_karyawan_id UUID := CASE WHEN COALESCE(p_payload->>'karyawan_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (p_payload->>'karyawan_id')::uuid ELSE NULL END;
    v_cf_uuid UUID := gen_random_uuid();
    v_cf_code TEXT := COALESCE(NULLIF(BTRIM(p_payload->>'id_cashflow'), ''), 'CF-MAN-' || substr(v_cf_uuid::text, 1, 8));
    v_pair_uuid UUID;
    v_ref_id TEXT;
    v_pocket RECORD;
    v_pocket_to RECORD;
    v_item JSONB;
    v_stock RECORD;
    v_item_qty NUMERIC(18, 4);
    v_item_price NUMERIC(18, 4);
    v_total_qty NUMERIC(18, 4) := 0;
    v_has_items BOOLEAN := FALSE;
    v_coa_pocket UUID;
    v_coa_pocket_to UUID;
    v_coa_counter UUID;
    v_counter_codes TEXT[];
    v_entry_no TEXT;
    v_journal_id UUID;
BEGIN
    SELECT out_role, out_branch_id INTO v_eff_role, v_eff_branch
    FROM public._fn_assert_tenant_access(v_uid, p_tenant_id);

    IF v_mode = 'PRIVE' AND v_eff_role NOT IN ('Super Admin', 'Owner') THEN
        RAISE EXCEPTION 'FORBIDDEN: Hanya Owner atau Super Admin yang dapat menarik prive.' USING ERRCODE = '42501';
    ELSIF v_eff_role NOT IN ('Super Admin', 'Owner', 'Admin Pusat', 'Admin') THEN
        RAISE EXCEPTION 'FORBIDDEN: Peran ini tidak berwenang mencatat mutasi buku kas.' USING ERRCODE = '42501';
    END IF;

    PERFORM public.fn_assert_active_tenant_license(p_tenant_id);

    IF v_nominal <= 0 THEN
        RAISE EXCEPTION 'INVALID_AMOUNT: Nominal transaksi harus lebih besar dari 0.';
    END IF;

    v_branch := COALESCE(p_branch_id, v_eff_branch);
    IF v_eff_role = 'Admin' AND v_eff_branch IS NOT NULL AND v_branch IS DISTINCT FROM v_eff_branch THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Admin Cabang hanya dapat mencatat mutasi pada cabangnya sendiri.' USING ERRCODE = '42501';
    END IF;

    IF v_branch IS NULL THEN
        SELECT id INTO v_branch
        FROM public.branches
        WHERE tenant_id = p_tenant_id AND is_active IS TRUE
        ORDER BY is_main DESC NULLS LAST, created_at ASC
        LIMIT 1;
    ELSIF NOT EXISTS (
        SELECT 1 FROM public.branches
        WHERE id = v_branch AND tenant_id = p_tenant_id AND is_active IS TRUE
    ) THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Cabang tidak terdaftar atau tidak aktif dalam tenant ini.' USING ERRCODE = '42501';
    END IF;

    IF v_mode = 'TRANSFER' THEN
        IF v_pos_tujuan IS NULL OR UPPER(v_pos_asal) = UPPER(v_pos_tujuan) THEN
            RAISE EXCEPTION 'INVALID_TRANSFER: POS asal dan tujuan wajib berbeda.';
        END IF;

        SELECT id, pos, tipe, account_id INTO v_pocket
        FROM public.pos_balances
        WHERE tenant_id = p_tenant_id AND UPPER(pos) = UPPER(v_pos_asal)
        ORDER BY (branch_id = v_branch) DESC NULLS LAST
        LIMIT 1;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'POCKET_NOT_FOUND: Kantong asal "%" tidak ditemukan.', v_pos_asal;
        END IF;

        SELECT id, pos, tipe, account_id INTO v_pocket_to
        FROM public.pos_balances
        WHERE tenant_id = p_tenant_id AND UPPER(pos) = UPPER(v_pos_tujuan)
        ORDER BY (branch_id = v_branch) DESC NULLS LAST
        LIMIT 1;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'POCKET_NOT_FOUND: Kantong tujuan "%" tidak ditemukan.', v_pos_tujuan;
        END IF;

        v_pair_uuid := gen_random_uuid();
        v_ref_id := 'TRF-' || substr(v_cf_uuid::text, 1, 8);

        INSERT INTO public.cashflow (
            id, tenant_id, branch_id, pocket_id, id_cashflow, id_sumber, tanggal,
            keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran, pos, apakah_stok, created_at
        ) VALUES
            (v_cf_uuid, p_tenant_id, v_branch, v_pocket.id, v_ref_id || '-OUT', v_ref_id, v_tanggal, v_ket, 'Pindah', 'Pindah', 0.0000, v_nominal, v_pocket.pos, FALSE, NOW()),
            (v_pair_uuid, p_tenant_id, v_branch, v_pocket_to.id, v_ref_id || '-IN', v_ref_id, v_tanggal, v_ket, 'Pindah', 'Pindah', v_nominal, 0.0000, v_pocket_to.pos, FALSE, NOW());

        v_coa_pocket := COALESCE(v_pocket.account_id, public._fn_resolve_coa_id(p_tenant_id, CASE WHEN UPPER(COALESCE(v_pocket.tipe, '')) = 'CASH' OR UPPER(v_pocket.pos) LIKE '%CASH%' THEN ARRAY['1101', '1001'] ELSE ARRAY['1102', '1002'] END));
        v_coa_pocket_to := COALESCE(v_pocket_to.account_id, public._fn_resolve_coa_id(p_tenant_id, CASE WHEN UPPER(COALESCE(v_pocket_to.tipe, '')) = 'CASH' OR UPPER(v_pocket_to.pos) LIKE '%CASH%' THEN ARRAY['1101', '1001'] ELSE ARRAY['1102', '1002'] END));

        IF v_coa_pocket IS NOT NULL AND v_coa_pocket_to IS NOT NULL THEN
            v_entry_no := 'JE-TRF-' || v_ref_id;
            v_journal_id := public._fn_post_balanced_journal(
                p_tenant_id, v_branch, v_entry_no, v_tanggal, v_ket,
                jsonb_build_array(
                    jsonb_build_object('account_id', v_coa_pocket_to, 'debit', v_nominal, 'credit', 0, 'memo', 'Transfer Masuk ' || v_pocket_to.pos),
                    jsonb_build_object('account_id', v_coa_pocket, 'debit', 0, 'credit', v_nominal, 'memo', 'Transfer Keluar ' || v_pocket.pos)
                ),
                v_uid
            );
        END IF;

        RETURN jsonb_build_object(
            'success', TRUE,
            'mode', v_mode,
            'cashflow_id', v_cf_uuid,
            'pair_cashflow_id', v_pair_uuid,
            'id_cashflow', v_ref_id,
            'reference_id', v_ref_id,
            'journal_id', v_journal_id
        );
    END IF;

    SELECT id, pos, tipe, account_id INTO v_pocket
    FROM public.pos_balances
    WHERE tenant_id = p_tenant_id
      AND (UPPER(pos) = UPPER(v_pos) OR (UPPER(v_pos) LIKE '%CASH%' AND UPPER(COALESCE(tipe, '')) = 'CASH'))
      AND (branch_id = v_branch OR branch_id IS NULL)
    ORDER BY (UPPER(pos) = UPPER(v_pos)) DESC, (branch_id = v_branch) DESC NULLS LAST
    LIMIT 1;

    IF NOT FOUND THEN
        INSERT INTO public.pos_balances (tenant_id, branch_id, pos, label, tipe, balance, color, is_active)
        VALUES (p_tenant_id, v_branch, v_pos, v_pos, CASE WHEN UPPER(v_pos) LIKE '%CASH%' THEN 'CASH' ELSE 'BANK' END, 0.0000, 'emerald', TRUE)
        RETURNING id, pos, tipe, account_id INTO v_pocket;
    END IF;

    v_has_items := (v_mode = 'EXPENSE' AND p_items IS NOT NULL AND jsonb_typeof(p_items) = 'array' AND jsonb_array_length(p_items) > 0);
    IF v_has_items THEN
        FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
            v_total_qty := v_total_qty + COALESCE((v_item->>'jumlah_masuk')::numeric, (v_item->>'jumlah')::numeric, 0);
        END LOOP;
    END IF;

    INSERT INTO public.cashflow (
        id, tenant_id, branch_id, pocket_id, id_cashflow, id_sumber, tanggal,
        keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
        pos, apakah_stok, qty, karyawan_id, created_at
    ) VALUES (
        v_cf_uuid, p_tenant_id, v_branch, v_pocket.id, v_cf_code, NULL, v_tanggal,
        v_ket, v_jenis, v_kategori,
        CASE WHEN v_mode = 'INCOME' THEN v_nominal ELSE 0.0000 END,
        CASE WHEN v_mode IN ('EXPENSE', 'PRIVE') THEN v_nominal ELSE 0.0000 END,
        v_pocket.pos, v_has_items, v_total_qty, v_karyawan_id, NOW()
    );

    IF v_has_items THEN
        FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
            v_item_qty := COALESCE((v_item->>'jumlah_masuk')::numeric, (v_item->>'jumlah')::numeric, 0);
            v_item_price := COALESCE((v_item->>'harga_satuan')::numeric, 0);
            IF v_item_qty > 0 THEN
                SELECT id, id_barang, COALESCE(nama_produk, nama_barang) AS nama_item
                INTO v_stock
                FROM public.stok_barang
                WHERE tenant_id = p_tenant_id
                  AND (
                      (COALESCE(v_item->>'id_bahan_baku', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND id = (v_item->>'id_bahan_baku')::uuid)
                      OR LOWER(TRIM(COALESCE(id_barang, ''))) = LOWER(TRIM(COALESCE(v_item->>'id_barang', v_item->>'id_bahan_baku', '')))
                      OR LOWER(TRIM(COALESCE(nama_produk, nama_barang, ''))) = LOWER(TRIM(COALESCE(v_item->>'nama_produk', '')))
                  )
                LIMIT 1;

                IF FOUND THEN
                    INSERT INTO public.barang_masuk (
                        id, tenant_id, branch_id, id_cashflow, id_bahan_baku, id_barang,
                        nama_produk, nama_barang, nama_bahan_baku, tanggal,
                        jumlah_masuk, harga_satuan, harga_beli, total_harga, total_biaya, created_at
                    ) VALUES (
                        gen_random_uuid(), p_tenant_id, v_branch, v_cf_code, v_stock.id, COALESCE(v_stock.id_barang, v_stock.id::text),
                        v_stock.nama_item, v_stock.nama_item, v_stock.nama_item, v_tanggal,
                        v_item_qty, v_item_price, v_item_price, ROUND(v_item_qty * v_item_price, 4), ROUND(v_item_qty * v_item_price, 4), NOW()
                    );
                END IF;
            END IF;
        END LOOP;
    END IF;

    v_coa_pocket := COALESCE(v_pocket.account_id, public._fn_resolve_coa_id(p_tenant_id, CASE WHEN UPPER(COALESCE(v_pocket.tipe, '')) = 'CASH' OR UPPER(v_pocket.pos) LIKE '%CASH%' THEN ARRAY['1101', '1001'] ELSE ARRAY['1102', '1002'] END));

    IF v_mode = 'PRIVE' THEN
        v_counter_codes := ARRAY['3102', '3101'];
    ELSIF v_mode = 'INCOME' THEN
        IF LOWER(v_jenis) LIKE '%carwash%' THEN
            v_counter_codes := ARRAY['4101', '4202'];
        ELSIF LOWER(v_jenis) LIKE '%cafe%' THEN
            v_counter_codes := ARRAY['4102', '4202'];
        ELSE
            v_counter_codes := ARRAY['4202', '4102', '4101'];
        END IF;
    ELSIF v_has_items THEN
        v_counter_codes := ARRAY['1103', '5101', '6102'];
    ELSIF LOWER(v_kategori || ' ' || v_jenis) ~ '(gaji|komisi|casbon|kasbon|upah)' THEN
        v_counter_codes := ARRAY['6101', '6102'];
    ELSIF LOWER(v_kategori) LIKE '%bahan%' THEN
        v_counter_codes := ARRAY['5101', '6102'];
    ELSE
        v_counter_codes := ARRAY['6102', '6101'];
    END IF;

    v_coa_counter := public._fn_resolve_coa_id(p_tenant_id, v_counter_codes);

    IF v_coa_pocket IS NOT NULL AND v_coa_counter IS NOT NULL THEN
        v_entry_no := 'JE-CF-' || substr(v_cf_uuid::text, 1, 12) || '-' || substr(gen_random_uuid()::text, 1, 6);
        IF v_mode = 'INCOME' THEN
            v_journal_id := public._fn_post_balanced_journal(
                p_tenant_id, v_branch, v_entry_no, v_tanggal, v_ket,
                jsonb_build_array(
                    jsonb_build_object('account_id', v_coa_pocket, 'debit', v_nominal, 'credit', 0, 'memo', 'Kas/Bank Masuk (' || v_pocket.pos || ')'),
                    jsonb_build_object('account_id', v_coa_counter, 'debit', 0, 'credit', v_nominal, 'memo', v_ket)
                ),
                v_uid
            );
        ELSE
            v_journal_id := public._fn_post_balanced_journal(
                p_tenant_id, v_branch, v_entry_no, v_tanggal, v_ket,
                jsonb_build_array(
                    jsonb_build_object('account_id', v_coa_counter, 'debit', v_nominal, 'credit', 0, 'memo', v_ket),
                    jsonb_build_object('account_id', v_coa_pocket, 'debit', 0, 'credit', v_nominal, 'memo', 'Kas/Bank Keluar (' || v_pocket.pos || ')')
                ),
                v_uid
            );
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'mode', v_mode,
        'cashflow_id', v_cf_uuid,
        'id_cashflow', v_cf_code,
        'pocket_id', v_pocket.id,
        'pos', v_pocket.pos,
        'journal_id', v_journal_id
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_record_manual_cashflow(UUID, UUID, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_record_manual_cashflow(UUID, UUID, JSONB, JSONB) TO authenticated, service_role;

-- Patch fn_mutate_manual_cashflow: effective role, CF-EXP- protection, reject negative & dual non-zero amounts
CREATE OR REPLACE FUNCTION public.fn_mutate_manual_cashflow(
    p_action TEXT,
    p_tenant_id UUID,
    p_cashflow_id UUID,
    p_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_eff_role TEXT;
    v_eff_branch UUID;
    v_cf RECORD;
    v_action TEXT := UPPER(COALESCE(NULLIF(BTRIM(p_action), ''), ''));
    v_new_tanggal DATE;
    v_new_ket TEXT;
    v_new_jenis TEXT;
    v_new_kategori TEXT;
    v_new_pos TEXT;
    v_new_inc NUMERIC(18, 4);
    v_new_exp NUMERIC(18, 4);
    v_pocket RECORD;
    v_coa_pocket UUID;
    v_coa_counter UUID;
    v_counter_codes TEXT[];
    v_is_inc BOOLEAN;
    v_nom NUMERIC(18, 4);
    v_entry_no TEXT;
BEGIN
    SELECT out_role, out_branch_id INTO v_eff_role, v_eff_branch
    FROM public._fn_assert_tenant_access(v_uid, p_tenant_id);

    IF v_eff_role NOT IN ('Super Admin', 'Owner', 'Admin Pusat') THEN
        RAISE EXCEPTION 'FORBIDDEN: Anda tidak memiliki izin untuk mengubah atau menghapus cashflow.' USING ERRCODE = '42501';
    END IF;

    IF v_action NOT IN ('UPDATE', 'DELETE') THEN
        RAISE EXCEPTION 'INVALID_ACTION: Aksi harus UPDATE atau DELETE.';
    END IF;

    SELECT * INTO v_cf
    FROM public.cashflow
    WHERE id = p_cashflow_id AND tenant_id = p_tenant_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Data cashflow tidak ditemukan pada tenant ini.' USING ERRCODE = 'P0002';
    END IF;

    IF COALESCE(v_cf.id_sumber, '') ~ '^(CF-POS-|CF-SETTLE-|CF-VOID-|CF-EXP-|EXCH-|BANK-IMP-)'
       OR COALESCE(v_cf.id_cashflow, '') ~ '^(CF-POS-|CF-SETTLE-|CF-VOID-|CF-EXP-|EXCH-|CF-BNK-)' THEN
        RAISE EXCEPTION 'SYSTEM_CASHFLOW_PROTECTED: Transaksi otomatis POS/Pengeluaran/Bank harus dibatalkan lewat menu Void/Modul asalnya.';
    END IF;

    IF COALESCE(v_cf.id_sumber, '') LIKE 'TRF-%' THEN
        IF v_action = 'UPDATE' THEN
            RAISE EXCEPTION 'TRANSFER_EDIT_UNSUPPORTED: Pindah Saldo terdiri dari dua sisi kas. Hapus lalu input ulang pindah saldo agar saldo tetap seimbang.';
        END IF;

        PERFORM public._fn_reverse_unreversed_journals(
            p_tenant_id, v_cf.branch_id,
            'JE-TRF-' || v_cf.id_sumber || '%',
            (NOW() AT TIME ZONE 'Asia/Jakarta')::date,
            'DELETE Transfer ' || v_cf.id_sumber,
            v_uid
        );

        DELETE FROM public.cashflow
        WHERE tenant_id = p_tenant_id
          AND (id = v_cf.id OR id_sumber = v_cf.id_sumber);

        RETURN jsonb_build_object('success', TRUE, 'action', 'DELETE', 'cashflow_id', v_cf.id, 'paired_deleted', TRUE);
    END IF;

    PERFORM public._fn_reverse_unreversed_journals(
        p_tenant_id, v_cf.branch_id,
        'JE-CF-' || substr(v_cf.id::text, 1, 12) || '-%',
        (NOW() AT TIME ZONE 'Asia/Jakarta')::date,
        v_action || ' Cashflow ' || COALESCE(v_cf.id_cashflow, v_cf.id::text),
        v_uid
    );

    IF v_action = 'DELETE' THEN
        DELETE FROM public.barang_masuk
        WHERE tenant_id = p_tenant_id
          AND id_cashflow IN (v_cf.id_cashflow, v_cf.id::text);

        DELETE FROM public.cashflow
        WHERE id = v_cf.id AND tenant_id = p_tenant_id;

        RETURN jsonb_build_object('success', TRUE, 'action', 'DELETE', 'cashflow_id', v_cf.id);
    END IF;

    v_new_tanggal := COALESCE(NULLIF(BTRIM(p_payload->>'tanggal'), '')::date, v_cf.tanggal);
    v_new_ket := COALESCE(NULLIF(BTRIM(p_payload->>'keterangan_transaksi'), ''), v_cf.keterangan_transaksi);
    v_new_jenis := COALESCE(NULLIF(BTRIM(p_payload->>'jenis'), ''), v_cf.jenis);
    v_new_kategori := COALESCE(NULLIF(BTRIM(p_payload->>'kategori'), ''), v_cf.kategori);
    v_new_pos := COALESCE(NULLIF(BTRIM(p_payload->>'pos'), ''), v_cf.pos);
    v_new_inc := ROUND(COALESCE((p_payload->>'pemasukan')::numeric, v_cf.pemasukan, 0), 4);
    v_new_exp := ROUND(COALESCE((p_payload->>'pengeluaran')::numeric, v_cf.pengeluaran, 0), 4);

    IF v_new_inc < 0 OR v_new_exp < 0 THEN
        RAISE EXCEPTION 'INVALID_AMOUNT: Nominal pemasukan atau pengeluaran tidak boleh negatif.';
    END IF;
    IF v_new_inc > 0 AND v_new_exp > 0 THEN
        RAISE EXCEPTION 'INVALID_AMOUNT: Satu baris cashflow tidak boleh memiliki pemasukan dan pengeluaran sekaligus.';
    END IF;
    IF v_new_inc <= 0 AND v_new_exp <= 0 THEN
        RAISE EXCEPTION 'INVALID_AMOUNT: Nominal pemasukan atau pengeluaran wajib lebih dari 0.';
    END IF;

    SELECT id, pos, tipe, account_id INTO v_pocket
    FROM public.pos_balances
    WHERE tenant_id = p_tenant_id AND UPPER(pos) = UPPER(v_new_pos)
    ORDER BY (branch_id = v_cf.branch_id) DESC NULLS LAST
    LIMIT 1;

    UPDATE public.cashflow
    SET tanggal = v_new_tanggal,
        keterangan_transaksi = v_new_ket,
        jenis = v_new_jenis,
        kategori = v_new_kategori,
        pos = COALESCE(v_pocket.pos, v_new_pos),
        pocket_id = COALESCE(v_pocket.id, pocket_id),
        pemasukan = v_new_inc,
        pengeluaran = v_new_exp
    WHERE id = v_cf.id AND tenant_id = p_tenant_id;

    v_is_inc := (v_new_inc > 0);
    v_nom := CASE WHEN v_is_inc THEN v_new_inc ELSE v_new_exp END;

    IF LOWER(COALESCE(v_new_jenis, '')) NOT LIKE '%pindah%' AND LOWER(COALESCE(v_new_kategori, '')) <> 'pindah' THEN
        v_coa_pocket := COALESCE(v_pocket.account_id, public._fn_resolve_coa_id(p_tenant_id, CASE WHEN UPPER(COALESCE(v_pocket.tipe, '')) = 'CASH' OR UPPER(v_new_pos) LIKE '%CASH%' THEN ARRAY['1101', '1001'] ELSE ARRAY['1102', '1002'] END));

        IF LOWER(COALESCE(v_new_kategori, '') || ' ' || COALESCE(v_new_jenis, '')) ~ '(prive|penarikan owner|mutasi internal)' THEN
            v_counter_codes := ARRAY['3102', '3101'];
        ELSIF v_is_inc THEN
            v_counter_codes := ARRAY['4202', '4102', '4101'];
        ELSIF v_cf.apakah_stok IS TRUE THEN
            v_counter_codes := ARRAY['1103', '5101', '6102'];
        ELSIF LOWER(COALESCE(v_new_kategori, '') || ' ' || COALESCE(v_new_jenis, '')) ~ '(gaji|komisi|casbon|kasbon|upah)' THEN
            v_counter_codes := ARRAY['6101', '6102'];
        ELSE
            v_counter_codes := ARRAY['6102', '6101'];
        END IF;
        v_coa_counter := public._fn_resolve_coa_id(p_tenant_id, v_counter_codes);

        IF v_coa_pocket IS NOT NULL AND v_coa_counter IS NOT NULL THEN
            v_entry_no := 'JE-CF-' || substr(v_cf.id::text, 1, 12) || '-' || substr(gen_random_uuid()::text, 1, 6);
            IF v_is_inc THEN
                PERFORM public._fn_post_balanced_journal(
                    p_tenant_id, v_cf.branch_id, v_entry_no, v_new_tanggal, v_new_ket,
                    jsonb_build_array(
                        jsonb_build_object('account_id', v_coa_pocket, 'debit', v_nom, 'credit', 0, 'memo', 'Kas/Bank Masuk'),
                        jsonb_build_object('account_id', v_coa_counter, 'debit', 0, 'credit', v_nom, 'memo', v_new_ket)
                    ),
                    v_uid
                );
            ELSE
                PERFORM public._fn_post_balanced_journal(
                    p_tenant_id, v_cf.branch_id, v_entry_no, v_new_tanggal, v_new_ket,
                    jsonb_build_array(
                        jsonb_build_object('account_id', v_coa_counter, 'debit', v_nom, 'credit', 0, 'memo', v_new_ket),
                        jsonb_build_object('account_id', v_coa_pocket, 'debit', 0, 'credit', v_nom, 'memo', 'Kas/Bank Keluar')
                    ),
                    v_uid
                );
            END IF;
        END IF;
    END IF;

    RETURN jsonb_build_object('success', TRUE, 'action', 'UPDATE', 'cashflow_id', v_cf.id);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_mutate_manual_cashflow(TEXT, UUID, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_mutate_manual_cashflow(TEXT, UUID, UUID, JSONB) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 5. PATCH fn_sync_pengeluaran_to_cashflow_and_gl (UPDATE pos & pocket_id parity)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_sync_pengeluaran_to_cashflow_and_gl()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_exp_ref TEXT;
    v_cf_uuid UUID;
    v_cash_pocket RECORD;
    v_coa_kas UUID;
    v_coa_debit UUID;
    v_debit_codes TEXT[];
    v_memo TEXT;
    v_entry_no TEXT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF COALESCE(NEW.nominal, 0) <= 0 OR LOWER(COALESCE(NEW.jenis, '')) LIKE '%pindah%' OR LOWER(COALESCE(NEW.kategori, '')) LIKE '%tukar%' THEN
            RETURN NEW;
        END IF;

        v_exp_ref := COALESCE(NULLIF(BTRIM(NEW.id_pengeluaran), ''), NEW.id::text);

        IF NEW.id_cashflow IS NULL THEN
            SELECT id, pos, account_id
            INTO v_cash_pocket
            FROM public.pos_balances
            WHERE tenant_id = NEW.tenant_id
              AND (
                  (NULLIF(BTRIM(NEW.pos), '') IS NOT NULL AND UPPER(pos) = UPPER(BTRIM(NEW.pos)))
                  OR pos = 'SALDO CASH'
                  OR UPPER(COALESCE(tipe, '')) = 'CASH'
              )
              AND (branch_id = NEW.branch_id OR branch_id IS NULL)
            ORDER BY (UPPER(pos) = UPPER(COALESCE(NULLIF(BTRIM(NEW.pos), ''), 'SALDO CASH'))) DESC,
                     (pos = 'SALDO CASH') DESC,
                     (branch_id = NEW.branch_id) DESC NULLS LAST,
                     updated_at DESC
            LIMIT 1;

            IF NOT FOUND THEN
                INSERT INTO public.pos_balances (tenant_id, branch_id, pos, label, tipe, balance, color, is_active)
                VALUES (NEW.tenant_id, NEW.branch_id, 'SALDO CASH', 'Kas Tunai Laci Kasir', 'CASH', 0.0000, 'emerald', TRUE)
                RETURNING id, pos, account_id INTO v_cash_pocket;
            END IF;

            IF NOT EXISTS (
                SELECT 1 FROM public.cashflow c
                WHERE c.tenant_id = NEW.tenant_id AND c.id_sumber IN (v_exp_ref, NEW.id::text)
            ) THEN
                v_cf_uuid := gen_random_uuid();
                INSERT INTO public.cashflow (
                    id, tenant_id, branch_id, pocket_id, id_cashflow, id_sumber, tanggal,
                    keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
                    pos, saldo_kas, apakah_stok, id_bahan_baku, qty, created_at
                ) VALUES (
                    v_cf_uuid, NEW.tenant_id, NEW.branch_id, v_cash_pocket.id,
                    'CF-EXP-' || substr(NEW.id::text, 1, 8), v_exp_ref, NEW.tanggal,
                    'Pengeluaran ' || COALESCE(NEW.jenis, 'Kasir') || ' (' || COALESCE(NEW.kategori, '-') || '): ' || COALESCE(NEW.nama_pengeluaran, ''),
                    COALESCE(NEW.jenis, 'Pengeluaran Cafe'), COALESCE(NEW.kategori, 'Operasional'),
                    0.0000, NEW.nominal, COALESCE(v_cash_pocket.pos, 'SALDO CASH'), 0.0000,
                    COALESCE(NEW.apakah_stok, FALSE), NEW.id_bahan_baku, COALESCE(NEW.qty, 0), NOW()
                );
                NEW.id_cashflow := v_cf_uuid;
            END IF;
        END IF;

        v_coa_kas := COALESCE(v_cash_pocket.account_id, public._fn_resolve_coa_id(NEW.tenant_id, ARRAY['1101', '1001']));
        IF NEW.apakah_stok IS TRUE THEN
            v_debit_codes := ARRAY['1103', '5101', '6102'];
        ELSIF LOWER(COALESCE(NEW.kategori, '') || ' ' || COALESCE(NEW.jenis, '')) ~ '(gaji|komisi|casbon|kasbon|upah)' THEN
            v_debit_codes := ARRAY['6101', '6102'];
        ELSE
            v_debit_codes := ARRAY['6102', '6101'];
        END IF;
        v_coa_debit := public._fn_resolve_coa_id(NEW.tenant_id, v_debit_codes);

        IF v_coa_kas IS NOT NULL AND v_coa_debit IS NOT NULL THEN
            v_memo := 'Pengeluaran POS (' || COALESCE(NEW.kategori, '-') || '): ' || COALESCE(NEW.nama_pengeluaran, '');
            v_entry_no := 'JE-EXP-' || substr(NEW.id::text, 1, 12) || '-' || substr(gen_random_uuid()::text, 1, 6);
            PERFORM public._fn_post_balanced_journal(
                NEW.tenant_id, NEW.branch_id, v_entry_no, NEW.tanggal, v_memo,
                jsonb_build_array(
                    jsonb_build_object('account_id', v_coa_debit, 'debit', NEW.nominal, 'credit', 0, 'memo', v_memo),
                    jsonb_build_object('account_id', v_coa_kas, 'debit', 0, 'credit', NEW.nominal, 'memo', 'Kas Keluar POS')
                ),
                auth.uid()
            );
        END IF;

        RETURN NEW;

    ELSIF TG_OP = 'UPDATE' THEN
        v_exp_ref := COALESCE(NULLIF(BTRIM(OLD.id_pengeluaran), ''), OLD.id::text);

        IF OLD.nominal IS DISTINCT FROM NEW.nominal
           OR OLD.tanggal IS DISTINCT FROM NEW.tanggal
           OR OLD.jenis IS DISTINCT FROM NEW.jenis
           OR OLD.kategori IS DISTINCT FROM NEW.kategori
           OR OLD.nama_pengeluaran IS DISTINCT FROM NEW.nama_pengeluaran
           OR OLD.apakah_stok IS DISTINCT FROM NEW.apakah_stok
           OR OLD.pos IS DISTINCT FROM NEW.pos THEN

            PERFORM public._fn_reverse_unreversed_journals(
                OLD.tenant_id, OLD.branch_id,
                'JE-EXP-' || substr(OLD.id::text, 1, 12) || '-%',
                NEW.tanggal,
                'Edit Pengeluaran ' || v_exp_ref,
                auth.uid()
            );

            SELECT id, pos, tipe, account_id INTO v_cash_pocket
            FROM public.pos_balances
            WHERE tenant_id = NEW.tenant_id
              AND (
                  (NULLIF(BTRIM(NEW.pos), '') IS NOT NULL AND UPPER(pos) = UPPER(BTRIM(NEW.pos)))
                  OR pos = 'SALDO CASH'
                  OR UPPER(COALESCE(tipe, '')) = 'CASH'
              )
              AND (branch_id = NEW.branch_id OR branch_id IS NULL)
            ORDER BY (UPPER(pos) = UPPER(COALESCE(NULLIF(BTRIM(NEW.pos), ''), 'SALDO CASH'))) DESC,
                     (pos = 'SALDO CASH') DESC,
                     (branch_id = NEW.branch_id) DESC NULLS LAST,
                     updated_at DESC
            LIMIT 1;

            UPDATE public.cashflow
            SET tanggal = NEW.tanggal,
                keterangan_transaksi = 'Pengeluaran ' || COALESCE(NEW.jenis, 'Kasir') || ' (' || COALESCE(NEW.kategori, '-') || '): ' || COALESCE(NEW.nama_pengeluaran, ''),
                jenis = COALESCE(NEW.jenis, jenis),
                kategori = COALESCE(NEW.kategori, kategori),
                pos = COALESCE(v_cash_pocket.pos, NULLIF(BTRIM(NEW.pos), ''), pos),
                pocket_id = COALESCE(v_cash_pocket.id, pocket_id),
                pengeluaran = COALESCE(NEW.nominal, 0),
                apakah_stok = COALESCE(NEW.apakah_stok, FALSE),
                id_bahan_baku = NEW.id_bahan_baku,
                qty = COALESCE(NEW.qty, 0)
            WHERE tenant_id = OLD.tenant_id
              AND (id = OLD.id_cashflow OR id_sumber IN (v_exp_ref, OLD.id::text));

            IF COALESCE(NEW.nominal, 0) > 0 AND LOWER(COALESCE(NEW.jenis, '')) NOT LIKE '%pindah%' THEN
                v_coa_kas := COALESCE(
                    v_cash_pocket.account_id,
                    public._fn_resolve_coa_id(
                        NEW.tenant_id,
                        CASE
                            WHEN UPPER(COALESCE(v_cash_pocket.tipe, '')) = 'BANK'
                                 OR (NULLIF(BTRIM(NEW.pos), '') IS NOT NULL AND UPPER(BTRIM(NEW.pos)) NOT LIKE '%CASH%')
                            THEN ARRAY['1102', '1002']
                            ELSE ARRAY['1101', '1001']
                        END
                    )
                );
                IF NEW.apakah_stok IS TRUE THEN
                    v_debit_codes := ARRAY['1103', '5101', '6102'];
                ELSIF LOWER(COALESCE(NEW.kategori, '') || ' ' || COALESCE(NEW.jenis, '')) ~ '(gaji|komisi|casbon|kasbon|upah)' THEN
                    v_debit_codes := ARRAY['6101', '6102'];
                ELSE
                    v_debit_codes := ARRAY['6102', '6101'];
                END IF;
                v_coa_debit := public._fn_resolve_coa_id(NEW.tenant_id, v_debit_codes);

                IF v_coa_kas IS NOT NULL AND v_coa_debit IS NOT NULL THEN
                    v_memo := 'Pengeluaran POS (Revisi): ' || COALESCE(NEW.nama_pengeluaran, '');
                    v_entry_no := 'JE-EXP-' || substr(NEW.id::text, 1, 12) || '-' || substr(gen_random_uuid()::text, 1, 6);
                    PERFORM public._fn_post_balanced_journal(
                        NEW.tenant_id, NEW.branch_id, v_entry_no, NEW.tanggal, v_memo,
                        jsonb_build_array(
                            jsonb_build_object('account_id', v_coa_debit, 'debit', NEW.nominal, 'credit', 0, 'memo', v_memo),
                            jsonb_build_object('account_id', v_coa_kas, 'debit', 0, 'credit', NEW.nominal, 'memo', 'Kas Keluar POS')
                        ),
                        auth.uid()
                    );
                END IF;
            END IF;
        END IF;

        RETURN NEW;

    ELSIF TG_OP = 'DELETE' THEN
        v_exp_ref := COALESCE(NULLIF(BTRIM(OLD.id_pengeluaran), ''), OLD.id::text);

        PERFORM public._fn_reverse_unreversed_journals(
            OLD.tenant_id, OLD.branch_id,
            'JE-EXP-' || substr(OLD.id::text, 1, 12) || '-%',
            (NOW() AT TIME ZONE 'Asia/Jakarta')::date,
            'Hapus Pengeluaran ' || v_exp_ref,
            auth.uid()
        );

        DELETE FROM public.cashflow
        WHERE tenant_id = OLD.tenant_id
          AND (id = OLD.id_cashflow OR id_sumber IN (v_exp_ref, OLD.id::text));

        RETURN OLD;
    END IF;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_sync_pengeluaran_to_cashflow_and_gl() FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 6. PATCH fn_void_or_cancel_receipt (word-boundary regex instead of LIKE)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_fn_def TEXT;
    v_regex_expr TEXT := $rx$keterangan ~* ('(^|[^a-zA-Z0-9_-])Struk:\s*' || regexp_replace(v_clean_id, '([.$^*+?()[\]{}|\\])', '\\\1', 'g') || '($|[^a-zA-Z0-9_-])')$rx$;
BEGIN
    SELECT pg_get_functiondef('public.fn_void_or_cancel_receipt(uuid, text, text)'::regprocedure) INTO v_fn_def;
    IF v_fn_def IS NOT NULL AND position('keterangan LIKE ''%Struk: '' || v_clean_id || ''%''' in v_fn_def) > 0 THEN
        v_fn_def := replace(
            v_fn_def,
            'keterangan LIKE ''%Struk: '' || v_clean_id || ''%''',
            v_regex_expr
        );
        EXECUTE v_fn_def;
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 7. PATCH fn_execute_checkout (explicit ACCOUNT_MAPPING_MISSING COA guards)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_fn_def TEXT;
    v_old_block TEXT := '        IF (v_coa_rev_cw IS NOT NULL OR v_coa_rev_cafe IS NOT NULL) THEN';
    v_new_block TEXT := $blk$        v_net_cw := CASE WHEN v_subtotal_kotor > 0 THEN ROUND((v_total_tagihan - v_pajak) * (v_total_carwash / v_subtotal_kotor), 2) ELSE 0.00 END;
        v_net_cafe := GREATEST(0.00, (v_total_tagihan - v_pajak) - v_net_cw);

        IF v_net_cw > 0.00 AND v_coa_rev_cw IS NULL THEN
            RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun pendapatan carwash (4101) belum dikonfigurasi pada bagan akun (COA).' USING ERRCODE = '28000';
        END IF;
        IF v_net_cafe > 0.00 AND v_coa_rev_cafe IS NULL THEN
            RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun pendapatan cafe (4102) belum dikonfigurasi pada bagan akun (COA).' USING ERRCODE = '28000';
        END IF;
        IF v_total_cogs > 0.00 AND (v_coa_cogs IS NULL OR v_coa_inv IS NULL) THEN
            RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun HPP (5101) atau Persediaan (1103) belum dikonfigurasi pada bagan akun (COA).' USING ERRCODE = '28000';
        END IF;

        IF (v_coa_rev_cw IS NOT NULL OR v_coa_rev_cafe IS NOT NULL) THEN$blk$;
BEGIN
    SELECT pg_get_functiondef('public.fn_execute_checkout(uuid, uuid, jsonb, jsonb, jsonb)'::regprocedure) INTO v_fn_def;
    IF v_fn_def IS NOT NULL AND position('Akun pendapatan carwash (4101) belum dikonfigurasi' in v_fn_def) = 0 THEN
        IF position(v_old_block in v_fn_def) > 0 THEN
            v_fn_def := replace(v_fn_def, v_old_block, v_new_block);
            EXECUTE v_fn_def;
        END IF;
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 8. API GATEWAY ENTERPRISE FEATURE GATE
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_fn_def TEXT;
    v_gate_sql TEXT := $g$
    IF v_role <> 'super admin' THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.tenant_licenses tl
            WHERE tl.tenant_id = p_tenant_id
              AND UPPER(TRIM(COALESCE(tl.status, ''))) IN ('ACTIVE', 'TRIAL')
              AND (COALESCE(tl.expires_at, tl.valid_until) IS NULL OR (COALESCE(tl.expires_at, tl.valid_until) + INTERVAL '7 days') >= NOW())
              AND COALESCE((tl.features->>'api_gateway')::boolean, FALSE) IS TRUE
        ) THEN
            RAISE EXCEPTION 'FEATURE_LOCKED: API Gateway hanya tersedia untuk paket Enterprise aktif.' USING ERRCODE = '42501';
        END IF;
    END IF;$g$;
    v_query_def TEXT;
    v_query_gate TEXT := $qg$
    IF NOT EXISTS (
        SELECT 1 FROM public.tenant_licenses tl
        WHERE tl.tenant_id = v_key.tenant_id
          AND UPPER(TRIM(COALESCE(tl.status, ''))) IN ('ACTIVE', 'TRIAL')
          AND (COALESCE(tl.expires_at, tl.valid_until) IS NULL OR (COALESCE(tl.expires_at, tl.valid_until) + INTERVAL '7 days') >= NOW())
          AND COALESCE((tl.features->>'api_gateway')::boolean, FALSE) IS TRUE
    ) THEN
        RETURN jsonb_build_object('ok', FALSE, 'status', 403, 'error', 'FORBIDDEN: API Gateway memerlukan lisensi Enterprise yang aktif.');
    END IF;$qg$;
BEGIN
    SELECT pg_get_functiondef('public.fn_create_tenant_api_key(uuid, text, text[], uuid, integer)'::regprocedure) INTO v_fn_def;
    IF v_fn_def IS NOT NULL AND position('API Gateway hanya tersedia untuk paket Enterprise' in v_fn_def) = 0 THEN
        v_fn_def := replace(
            v_fn_def,
            'v_clean_name := LEFT(TRIM(COALESCE(p_name, '''')), 100);',
            v_gate_sql || E'\n\n    v_clean_name := LEFT(TRIM(COALESCE(p_name, '''')), 100);'
        );
        EXECUTE v_fn_def;
    END IF;

    SELECT pg_get_functiondef('public.fn_api_query_tenant_data(text, text, jsonb)'::regprocedure) INTO v_query_def;
    IF v_query_def IS NOT NULL AND position('API Gateway memerlukan lisensi Enterprise yang aktif' in v_query_def) = 0 THEN
        v_query_def := regexp_replace(
            v_query_def,
            '(IF\s+NOT\s+FOUND\s+OR\s+LOWER\(COALESCE\(v_tenant\.status,\s*''active''\)\)\s+IN\s*\(''suspended'',\s*''inactive'',\s*''disabled''\)\s+THEN\s+RETURN\s+jsonb_build_object\(''ok'',\s*FALSE,\s*''status'',\s*403,\s*''error'',\s*''FORBIDDEN:\s*Status\s+tenant\s+tidak\s+aktif\s+atau\s+ditangguhkan\.''\);\s+END\s+IF;)',
            '\1' || E'\n' || v_query_gate,
            'i'
        );
        IF position('API Gateway memerlukan lisensi Enterprise yang aktif' in v_query_def) = 0 THEN
            RAISE EXCEPTION 'PATCH_FAILED: fn_api_query_tenant_data pattern not found';
        END IF;
        EXECUTE v_query_def;
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 9. PREVENT LICENSE TIER-STACKING & SUPPORT MIDTRANS REFUND REVOCATION
-- ------------------------------------------------------------------------------
ALTER TABLE public.license_payment_orders
    DROP CONSTRAINT IF EXISTS license_payment_orders_status_check;
ALTER TABLE public.license_payment_orders
    ADD CONSTRAINT license_payment_orders_status_check
    CHECK (status IN ('PENDING', 'PAID', 'EXPIRED', 'FAILED', 'REFUNDED'));

-- Patch fn_activate_license_key & fn_fulfill_license_payment_order
-- 1) Only stack remaining expiry when existing plan resolves to the same tier
-- 2) Set app.bypass_tenant_guard = 'on' before updating public.tenants
DO $$
DECLARE
    v_fn_def TEXT;
    v_new_lic_block TEXT := '    IF FOUND THEN' || E'\n' ||
        '        v_curr_expiry := COALESCE(v_existing_lic.valid_until, v_existing_lic.expires_at, NOW());' || E'\n' ||
        '        IF v_curr_expiry > NOW() AND (SELECT plan_code FROM public.fn_resolve_tier_profile(COALESCE(v_existing_lic.plan, v_existing_lic.tier, ''''))) = v_profile.plan_code THEN' || E'\n' ||
        '            v_new_expiry := v_curr_expiry + v_duration;' || E'\n' ||
        '        ELSE' || E'\n' ||
        '            v_new_expiry := NOW() + v_duration;' || E'\n' ||
        '        END IF;';
    v_new_tenant_upd_act TEXT := '    PERFORM pg_catalog.set_config(''app.bypass_tenant_guard'', ''on'', TRUE);' || E'\n' ||
        '    UPDATE public.tenants' || E'\n' ||
        '    SET plan = v_profile.plan_code,' || E'\n' ||
        '        status = ''ACTIVE'',' || E'\n' ||
        '        updated_at = NOW()' || E'\n' ||
        '    WHERE id = v_target_tenant_id;' || E'\n' ||
        '    PERFORM pg_catalog.set_config(''app.bypass_tenant_guard'', '''', TRUE);';
    v_new_tenant_upd_ful TEXT := '    PERFORM pg_catalog.set_config(''app.bypass_tenant_guard'', ''on'', TRUE);' || E'\n' ||
        '    UPDATE public.tenants' || E'\n' ||
        '    SET plan = v_profile.plan_code,' || E'\n' ||
        '        status = ''ACTIVE'',' || E'\n' ||
        '        updated_at = NOW()' || E'\n' ||
        '    WHERE id = v_order.tenant_id;' || E'\n' ||
        '    PERFORM pg_catalog.set_config(''app.bypass_tenant_guard'', '''', TRUE);';
BEGIN
    SELECT pg_get_functiondef('public.fn_activate_license_key(text, uuid)'::regprocedure) INTO v_fn_def;
    IF v_fn_def IS NOT NULL THEN
        IF position('fn_resolve_tier_profile(COALESCE(v_existing_lic.plan' in v_fn_def) = 0 THEN
            v_fn_def := regexp_replace(
                v_fn_def,
                'IF\s+FOUND\s+THEN\s+v_curr_expiry\s*:=\s*COALESCE\(v_existing_lic\.valid_until,\s*v_existing_lic\.expires_at,\s*NOW\(\)\);\s+IF\s+v_curr_expiry\s*>\s*NOW\(\)\s+THEN\s+v_new_expiry\s*:=\s*v_curr_expiry\s*\+\s*v_duration;\s+ELSE\s+v_new_expiry\s*:=\s*NOW\(\)\s*\+\s*v_duration;\s+END\s+IF;',
                v_new_lic_block,
                'i'
            );
        END IF;
        IF position('app.bypass_tenant_guard' in v_fn_def) = 0 THEN
            v_fn_def := regexp_replace(
                v_fn_def,
                'UPDATE\s+public\.tenants\s+SET\s+plan\s*=\s*v_profile\.plan_code,\s+status\s*=\s*''ACTIVE'',\s+updated_at\s*=\s*NOW\(\)\s+WHERE\s+id\s*=\s*v_target_tenant_id;',
                v_new_tenant_upd_act,
                'i'
            );
        END IF;
        IF position('fn_resolve_tier_profile(COALESCE(v_existing_lic.plan' in v_fn_def) = 0 OR position('app.bypass_tenant_guard' in v_fn_def) = 0 THEN
            RAISE EXCEPTION 'PATCH_FAILED: fn_activate_license_key pattern not found';
        END IF;
        EXECUTE v_fn_def;
    END IF;

    SELECT pg_get_functiondef('public.fn_fulfill_license_payment_order(text, text, text, jsonb)'::regprocedure) INTO v_fn_def;
    IF v_fn_def IS NOT NULL THEN
        IF position('fn_resolve_tier_profile(COALESCE(v_existing_lic.plan' in v_fn_def) = 0 THEN
            v_fn_def := regexp_replace(
                v_fn_def,
                'IF\s+FOUND\s+THEN\s+v_curr_expiry\s*:=\s*COALESCE\(v_existing_lic\.valid_until,\s*v_existing_lic\.expires_at,\s*NOW\(\)\);\s+IF\s+v_curr_expiry\s*>\s*NOW\(\)\s+THEN\s+v_new_expiry\s*:=\s*v_curr_expiry\s*\+\s*v_duration;\s+ELSE\s+v_new_expiry\s*:=\s*NOW\(\)\s*\+\s*v_duration;\s+END\s+IF;',
                v_new_lic_block,
                'i'
            );
        END IF;
        IF position('app.bypass_tenant_guard' in v_fn_def) = 0 THEN
            v_fn_def := regexp_replace(
                v_fn_def,
                'UPDATE\s+public\.tenants\s+SET\s+plan\s*=\s*v_profile\.plan_code,\s+status\s*=\s*''ACTIVE'',\s+updated_at\s*=\s*NOW\(\)\s+WHERE\s+id\s*=\s*v_order\.tenant_id;',
                v_new_tenant_upd_ful,
                'i'
            );
        END IF;
        IF position('fn_resolve_tier_profile(COALESCE(v_existing_lic.plan' in v_fn_def) = 0 OR position('app.bypass_tenant_guard' in v_fn_def) = 0 THEN
            RAISE EXCEPTION 'PATCH_FAILED: fn_fulfill_license_payment_order pattern not found';
        END IF;
        EXECUTE v_fn_def;
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.fn_handle_license_payment_refund(
    p_order_id TEXT,
    p_raw_notification JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_order RECORD;
    v_mid_key TEXT;
BEGIN
    SELECT * INTO v_order
    FROM public.license_payment_orders
    WHERE order_id = TRIM(COALESCE(p_order_id, ''))
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'ORDER_NOT_FOUND: Order pembayaran "%" tidak ditemukan.', p_order_id;
    END IF;

    v_mid_key := 'MID-' || UPPER(REPLACE(v_order.order_id, 'RLPOS-', ''));

    UPDATE public.license_payment_orders
    SET status = 'REFUNDED',
        raw_notification = COALESCE(p_raw_notification, raw_notification),
        updated_at = NOW()
    WHERE id = v_order.id;

    UPDATE public.tenant_licenses
    SET status = 'SUSPENDED',
        notes = 'Lisensi ditangguhkan otomatis karena refund/chargeback Midtrans Order ' || v_order.order_id,
        updated_at = NOW()
    WHERE tenant_id = v_order.tenant_id
      AND (license_key = v_mid_key OR status = 'ACTIVE');

    RETURN jsonb_build_object(
        'success', TRUE,
        'order_id', v_order.order_id,
        'tenant_id', v_order.tenant_id,
        'status', 'REFUNDED'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_handle_license_payment_refund(TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_handle_license_payment_refund(TEXT, JSONB) TO service_role;

COMMIT;
