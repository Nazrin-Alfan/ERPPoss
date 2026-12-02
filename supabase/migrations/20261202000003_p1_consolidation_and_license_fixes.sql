-- ==============================================================================
-- BATCH 3: P1 CONSOLIDATION EXPENSES & LICENSE ROLE DRIFT FIXES
-- ==============================================================================
-- Fixes:
-- 1. fn_get_owner_consolidated_summary: include non-duplicated operating
--    expenses from public.cashflow (Finance, Payroll, Bank) and exclude
--    transfers/prive/void reversals.
-- 2. fn_activate_license_key & fn_admin_generate_license_key: allow canonical
--    'super admin' (with space) and deterministically lock latest license row.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Patch fn_get_owner_consolidated_summary
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_get_owner_consolidated_summary(
    p_start_date DATE DEFAULT NULL,
    p_end_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT;
    v_rows JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi login diperlukan.' USING ERRCODE = '42501';
    END IF;

    v_role := public.current_user_role();
    IF v_role NOT IN ('Super Admin', 'Owner') THEN
        RAISE EXCEPTION 'FORBIDDEN: Hanya Owner atau Super Admin yang dapat melihat ringkasan konsolidasi.' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(jsonb_agg(item), '[]'::jsonb)
    INTO v_rows
    FROM (
        SELECT
            t.id AS tenant_id,
            t.nama AS tenant_name,
            t.business_type,
            t.plan,
            t.status,
            COALESCE((
                SELECT SUM(COALESCE(s.total_tagihan, 0))
                FROM public.struk s
                WHERE s.tenant_id = t.id
                  AND UPPER(COALESCE(s.status_bayar, '')) IN ('SELESAI', 'LUNAS', 'PAID')
                  AND (p_start_date IS NULL OR s.tanggal >= p_start_date)
                  AND (p_end_date IS NULL OR s.tanggal <= p_end_date)
            ), 0) AS revenue,
            COALESCE((
                SELECT COUNT(*)
                FROM public.struk s
                WHERE s.tenant_id = t.id
                  AND UPPER(COALESCE(s.status_bayar, '')) IN ('SELESAI', 'LUNAS', 'PAID')
                  AND (p_start_date IS NULL OR s.tanggal >= p_start_date)
                  AND (p_end_date IS NULL OR s.tanggal <= p_end_date)
            ), 0) AS transactions_count,
            (
                COALESCE((
                    SELECT SUM(COALESCE(e.nominal, 0))
                    FROM public.pengeluaran e
                    WHERE e.tenant_id = t.id
                      AND LOWER(COALESCE(e.jenis, '')) NOT LIKE '%pindah%'
                      AND LOWER(COALESCE(e.kategori, '')) <> 'tukar uang'
                      AND (p_start_date IS NULL OR e.tanggal >= p_start_date)
                      AND (p_end_date IS NULL OR e.tanggal <= p_end_date)
                ), 0)
                + COALESCE((
                    SELECT SUM(COALESCE(cf.pengeluaran, 0))
                    FROM public.cashflow cf
                    WHERE cf.tenant_id = t.id
                      AND COALESCE(cf.pengeluaran, 0) > 0
                      AND (p_start_date IS NULL OR cf.tanggal >= p_start_date)
                      AND (p_end_date IS NULL OR cf.tanggal <= p_end_date)
                      AND LOWER(COALESCE(cf.jenis, '')) NOT LIKE '%pindah%'
                      AND LOWER(COALESCE(cf.jenis, '')) NOT LIKE '%transfer%'
                      AND LOWER(COALESCE(cf.jenis, '')) NOT LIKE '%mutasi internal%'
                      AND LOWER(COALESCE(cf.kategori, '')) <> 'tukar uang'
                      AND LOWER(COALESCE(cf.kategori, '')) NOT LIKE '%prive%'
                      AND LOWER(COALESCE(cf.kategori, '')) NOT LIKE '%void%'
                      AND LOWER(COALESCE(cf.kategori, '')) NOT LIKE '%pembatalan%'
                      AND (
                          cf.id_sumber IS NULL
                          OR NOT EXISTS (
                              SELECT 1 FROM public.pengeluaran e2
                              WHERE e2.tenant_id = t.id
                                AND (e2.id_pengeluaran = cf.id_sumber OR e2.id::text = cf.id_sumber)
                          )
                      )
                ), 0)
            ) AS expenses,
            (
                COALESCE((
                    SELECT SUM(COALESCE(pb.balance, 0))
                    FROM public.pos_balances pb
                    WHERE pb.tenant_id = t.id AND pb.is_active IS TRUE
                ), 0)
                + COALESCE((
                    SELECT SUM(COALESCE(cf.pemasukan, 0) - COALESCE(cf.pengeluaran, 0))
                    FROM public.cashflow cf
                    JOIN public.pos_balances pb ON pb.tenant_id = cf.tenant_id AND pb.id = cf.pocket_id
                    WHERE cf.tenant_id = t.id AND pb.is_active IS TRUE
                ), 0)
            ) AS cash_balance
        FROM public.tenants t
        WHERE COALESCE(UPPER(t.status), 'ACTIVE') <> 'ARCHIVED'
          AND (
              v_role = 'Super Admin'
              OR t.id = (SELECT p.tenant_id FROM public.profiles p WHERE p.id = v_uid)
              OR EXISTS (
                  SELECT 1 FROM public.tenant_memberships m
                  WHERE m.tenant_id = t.id AND m.user_id = v_uid
              )
          )
        ORDER BY t.created_at ASC
    ) AS item;

    RETURN jsonb_build_object(
        'success', TRUE,
        'outlets', v_rows
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_get_owner_consolidated_summary(DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_get_owner_consolidated_summary(DATE, DATE) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 2. Patch fn_activate_license_key & fn_admin_generate_license_key
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_activate_license_key(
    p_license_key TEXT,
    p_tenant_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_key VARCHAR(64);
    v_caller_id UUID;
    v_caller_role VARCHAR(50);
    v_caller_tenant_id UUID;
    v_target_tenant_id UUID;
    v_jwt_claims JSONB;
    v_jwt_role TEXT;
    v_key_record RECORD;
    v_existing_lic RECORD;
    v_curr_expiry TIMESTAMPTZ;
    v_new_expiry TIMESTAMPTZ;
    v_duration INTERVAL;
    v_is_test_tenant BOOLEAN := FALSE;
    v_caller_active BOOLEAN;
BEGIN
    v_clean_key := UPPER(TRIM(COALESCE(p_license_key, '')));
    IF v_clean_key = '' OR LENGTH(v_clean_key) < 8 THEN
        RAISE EXCEPTION 'INVALID_LICENSE_KEY: Format kunci lisensi tidak valid (minimal 8 karakter).';
    END IF;

    IF v_clean_key = ANY(ARRAY[
        'RELAY-STR-2026-ALPHA1', 'RELAY-STR-2026-BETA2',
        'RELAY-PRO-2026-GOLD7', 'RELAY-PRO-2026-PLAT8',
        'RELAY-ENT-2026-CORP9', 'RELAY-ENT-2026-VIP00',
        'RELAY-ENT-2026-ALPHA1', 'RELAY-ENT-2026-VIP99',
        'RELAY-PRO-2026-SCALE8', 'RELAY-PRO-2026-GROWTH',
        'RELAY-STR-2026-INIT7', 'RELAY-STR-2026-DEV01'
    ]) THEN
        RAISE EXCEPTION 'REVOKED_LICENSE_KEY: Kunci serial ini telah dicabut secara permanen demi keamanan publik.';
    END IF;

    v_caller_id := auth.uid();
    v_jwt_claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
    v_jwt_role := COALESCE(
        v_jwt_claims->>'role',
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        'anon'
    );

    IF v_jwt_role = 'service_role' AND v_caller_id IS NULL THEN
        IF p_tenant_id IS NULL THEN
            RAISE EXCEPTION 'TENANT_REQUIRED: Tenant ID wajib disertakan untuk pemanggilan service role.';
        END IF;
        v_target_tenant_id := p_tenant_id;
        v_caller_role := 'service_role';
    ELSE
        IF v_caller_id IS NULL THEN
            RAISE EXCEPTION 'UNAUTHORIZED: Pengguna tidak terotentikasi. Sesi login diperlukan.';
        END IF;

        SELECT tenant_id, LOWER(TRIM(COALESCE(role, ''))), COALESCE(is_active, FALSE)
        INTO v_caller_tenant_id, v_caller_role, v_caller_active
        FROM public.profiles
        WHERE id = v_caller_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'PROFILE_NOT_FOUND: Profil pengguna tidak ditemukan dalam database.';
        END IF;

        IF v_caller_active IS NOT TRUE THEN
            RAISE EXCEPTION 'USER_INACTIVE: Akun pengguna dinonaktifkan. Hubungi Administrator.';
        END IF;

        IF v_caller_role NOT IN ('owner', 'super admin', 'super_admin', 'superadmin') THEN
            RAISE EXCEPTION 'FORBIDDEN_LICENSE_ACTIVATION: Hanya Owner atau Super Admin yang dapat mengaktifkan lisensi.';
        END IF;

        IF v_caller_role NOT IN ('super admin', 'super_admin', 'superadmin') THEN
            IF p_tenant_id IS NOT NULL AND p_tenant_id IS DISTINCT FROM v_caller_tenant_id THEN
                RAISE EXCEPTION 'TENANT_FORBIDDEN: Anda tidak memiliki wewenang mengaktifkan lisensi untuk tenant lain.';
            END IF;
            v_target_tenant_id := v_caller_tenant_id;
        ELSE
            v_target_tenant_id := COALESCE(p_tenant_id, v_caller_tenant_id);
        END IF;
    END IF;

    IF v_target_tenant_id IS NULL THEN
        RAISE EXCEPTION 'TENANT_REQUIRED: Tenant target lisensi tidak valid.';
    END IF;

    SELECT COALESCE(is_test_tenant, FALSE) INTO v_is_test_tenant
    FROM public.tenants
    WHERE id = v_target_tenant_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'TENANT_NOT_FOUND: Tenant tidak ditemukan.';
    END IF;

    SELECT * INTO v_key_record
    FROM public.license_keys
    WHERE key_code = v_clean_key
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_LICENSE_KEY: Kunci lisensi "%" tidak terdaftar dalam katalog resmi.', v_clean_key;
    END IF;

    IF COALESCE(v_key_record.is_revoked, FALSE) = TRUE THEN
        RAISE EXCEPTION 'REVOKED_LICENSE_KEY: Kunci lisensi "%" telah dicabut dan tidak dapat digunakan lagi.', v_clean_key;
    END IF;

    IF v_key_record.is_used = TRUE THEN
        RAISE EXCEPTION 'LICENSE_KEY_ALREADY_USED: Kunci lisensi "%" sudah pernah diaktifkan sebelumnya.', v_clean_key;
    END IF;

    IF COALESCE(v_key_record.is_test, FALSE) = TRUE AND v_is_test_tenant IS NOT TRUE THEN
        RAISE EXCEPTION 'TEST_KEY_RESTRICTED: Kunci lisensi uji coba hanya dapat digunakan pada tenant bertipe testing/QA.';
    END IF;

    SELECT * INTO v_existing_lic
    FROM public.tenant_licenses
    WHERE tenant_id = v_target_tenant_id
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;

    v_duration := (v_key_record.duration_days || ' days')::INTERVAL;

    IF FOUND THEN
        v_curr_expiry := COALESCE(v_existing_lic.valid_until, v_existing_lic.expires_at, NOW());
        IF v_curr_expiry > NOW() THEN
            v_new_expiry := v_curr_expiry + v_duration;
        ELSE
            v_new_expiry := NOW() + v_duration;
        END IF;

        UPDATE public.tenant_licenses
        SET license_key = v_clean_key,
            tier = v_key_record.tier,
            plan = v_key_record.tier,
            max_branches = GREATEST(COALESCE(v_existing_lic.max_branches, 1), v_key_record.max_branches),
            max_users = GREATEST(COALESCE(v_existing_lic.max_users, 2), v_key_record.max_users),
            valid_until = v_new_expiry,
            expires_at = v_new_expiry,
            status = 'ACTIVE',
            updated_at = NOW()
        WHERE id = v_existing_lic.id;
    ELSE
        v_new_expiry := NOW() + v_duration;
        INSERT INTO public.tenant_licenses (
            tenant_id, license_key, tier, plan, max_branches, max_users, valid_until, expires_at, status, created_at, updated_at
        ) VALUES (
            v_target_tenant_id, v_clean_key, v_key_record.tier, v_key_record.tier, v_key_record.max_branches, v_key_record.max_users,
            v_new_expiry, v_new_expiry, 'ACTIVE', NOW(), NOW()
        );
    END IF;

    UPDATE public.tenants
    SET plan = v_key_record.tier,
        updated_at = NOW()
    WHERE id = v_target_tenant_id;

    UPDATE public.license_keys
    SET is_used = TRUE,
        used_by_tenant_id = v_target_tenant_id,
        used_at = NOW()
    WHERE key_code = v_clean_key;

    RETURN jsonb_build_object(
        'success', TRUE,
        'status', 'SUCCESS',
        'tier', v_key_record.tier,
        'valid_until', v_new_expiry,
        'max_branches', v_key_record.max_branches,
        'max_users', v_key_record.max_users,
        'message', 'Aktivasi lisensi berhasil.'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_activate_license_key(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_activate_license_key(text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_admin_generate_license_key(
    p_tier VARCHAR,
    p_max_branches INT,
    p_max_users INT,
    p_duration_days INT,
    p_notes TEXT DEFAULT NULL,
    p_is_test BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_tier VARCHAR(50);
    v_generated_key VARCHAR(64);
    v_rand_part VARCHAR(16);
    v_caller_id UUID;
    v_caller_role VARCHAR(50);
    v_jwt_claims JSONB;
    v_jwt_role TEXT;
BEGIN
    v_caller_id := auth.uid();
    v_jwt_claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
    v_jwt_role := COALESCE(
        v_jwt_claims->>'role',
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE WHEN current_user = 'postgres' THEN 'service_role' ELSE 'anon' END
    );

    IF v_jwt_role <> 'service_role' THEN
        IF v_caller_id IS NULL THEN
            RAISE EXCEPTION 'UNAUTHORIZED: Pengguna tidak terotentikasi.';
        END IF;

        SELECT LOWER(TRIM(COALESCE(role, ''))) INTO v_caller_role
        FROM public.profiles
        WHERE id = v_caller_id;

        IF v_caller_role NOT IN ('super admin', 'super_admin', 'superadmin') THEN
            RAISE EXCEPTION 'UNAUTHORIZED_GENERATOR: Hanya Platform Super Administrator atau service role yang dapat menerbitkan serial lisensi.';
        END IF;
    END IF;

    v_clean_tier := LOWER(TRIM(COALESCE(p_tier, 'starter')));
    IF v_clean_tier NOT IN ('starter', 'pro', 'enterprise') THEN
        RAISE EXCEPTION 'INVALID_TIER: Tier harus berupa starter, pro, atau enterprise.';
    END IF;

    v_rand_part := UPPER(SUBSTRING(REPLACE(gen_random_uuid()::text, '-', ''), 1, 8));
    v_generated_key := 'RELAY-' || UPPER(SUBSTRING(v_clean_tier, 1, 3)) || '-' || v_rand_part;

    INSERT INTO public.license_keys (
        key_code, tier, max_branches, max_users, duration_days,
        is_used, is_test, notes, created_at
    ) VALUES (
        v_generated_key, v_clean_tier, p_max_branches, p_max_users, p_duration_days,
        FALSE, COALESCE(p_is_test, FALSE), p_notes, NOW()
    );

    RETURN jsonb_build_object(
        'status', 'SUCCESS',
        'license_key', v_generated_key,
        'tier', v_clean_tier,
        'max_branches', p_max_branches,
        'max_users', p_max_users,
        'duration_days', p_duration_days,
        'is_test', COALESCE(p_is_test, FALSE),
        'message', 'Kunci serial dinamis berhasil diterbitkan.'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_admin_generate_license_key(varchar, int, int, int, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_admin_generate_license_key(varchar, int, int, int, text, boolean) TO service_role;

COMMIT;
