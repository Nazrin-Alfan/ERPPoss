-- ==============================================================================
-- MIGRATION: 20261207000001_founder_update_tenant_license_rpc.sql
-- PURPOSE  : RPC resmi Solo Founder / Super Admin untuk mengubah paket tier
--            dan/atau memperpanjang masa aktif lisensi tenant secara ACID,
--            memakai Single Source of Truth public.fn_resolve_tier_profile.
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_founder_update_tenant_license(
    p_tenant_id UUID,
    p_plan TEXT,
    p_add_months INT DEFAULT 0,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_jwt_role TEXT := '';
    v_profile RECORD;
    v_existing RECORD;
    v_new_expiry TIMESTAMPTZ;
    v_license_key TEXT;
    v_note TEXT;
    v_months INT := COALESCE(p_add_months, 0);
BEGIN
    BEGIN
        v_jwt_role := COALESCE(
            NULLIF(pg_catalog.current_setting('request.jwt.claim.role', TRUE), ''),
            pg_catalog.current_setting('request.jwt.claims', TRUE)::jsonb->>'role',
            ''
        );
    EXCEPTION WHEN OTHERS THEN
        v_jwt_role := '';
    END;

    IF NOT (
        current_user IN ('postgres', 'supabase_admin', 'service_role')
        OR v_jwt_role = 'service_role'
        OR public.current_user_role() = 'Super Admin'
    ) THEN
        RAISE EXCEPTION 'FORBIDDEN: Hanya Super Admin yang berwenang mengubah paket/lisensi tenant.'
            USING ERRCODE = '42501';
    END IF;

    IF p_tenant_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD: tenant_id wajib diisi.'
            USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = p_tenant_id) THEN
        RAISE EXCEPTION 'TENANT_NOT_FOUND: Tenant tidak ditemukan.'
            USING ERRCODE = 'P0002';
    END IF;

    IF v_months < 0 OR v_months > 120 THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD: Tambahan durasi lisensi harus antara 0 hingga 120 bulan.'
            USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_profile
    FROM public.fn_resolve_tier_profile(p_plan);

    SELECT * INTO v_existing
    FROM public.tenant_licenses
    WHERE tenant_id = p_tenant_id
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;

    IF v_months > 0 THEN
        v_new_expiry := GREATEST(
            COALESCE(v_existing.valid_until, v_existing.expires_at, NOW()),
            NOW()
        ) + make_interval(months => v_months);
    ELSE
        v_new_expiry := COALESCE(
            v_existing.valid_until,
            v_existing.expires_at,
            NOW() + INTERVAL '30 days'
        );
    END IF;

    v_license_key := COALESCE(
        NULLIF(BTRIM(v_existing.license_key), ''),
        'FND-' || UPPER(v_profile.plan_code) || '-' || UPPER(substr(gen_random_uuid()::text, 1, 8))
    );

    v_note := COALESCE(
        NULLIF(BTRIM(p_notes), ''),
        'Manual override oleh Founder (' || v_profile.plan_code ||
        CASE WHEN v_months > 0 THEN ', +' || v_months || ' bln' ELSE '' END || ')'
    );

    IF FOUND THEN
        UPDATE public.tenant_licenses
        SET plan = v_profile.plan_code,
            tier = v_profile.tier_code,
            status = 'ACTIVE',
            max_branches = v_profile.max_branches,
            max_users = v_profile.max_users,
            features = v_profile.features,
            valid_until = v_new_expiry,
            expires_at = v_new_expiry,
            notes = v_note,
            updated_at = NOW()
        WHERE id = v_existing.id;
    ELSE
        INSERT INTO public.tenant_licenses (
            tenant_id,
            license_key,
            plan,
            tier,
            status,
            max_branches,
            max_users,
            features,
            valid_until,
            expires_at,
            notes
        ) VALUES (
            p_tenant_id,
            v_license_key,
            v_profile.plan_code,
            v_profile.tier_code,
            'ACTIVE',
            v_profile.max_branches,
            v_profile.max_users,
            v_profile.features,
            v_new_expiry,
            v_new_expiry,
            v_note
        );
    END IF;

    PERFORM pg_catalog.set_config('app.bypass_tenant_guard', 'on', TRUE);
    BEGIN
        UPDATE public.tenants
        SET plan = v_profile.plan_code,
            status = 'active',
            updated_at = NOW()
        WHERE id = p_tenant_id;
    EXCEPTION WHEN OTHERS THEN
        PERFORM pg_catalog.set_config('app.bypass_tenant_guard', '', TRUE);
        RAISE;
    END;
    PERFORM pg_catalog.set_config('app.bypass_tenant_guard', '', TRUE);

    RETURN jsonb_build_object(
        'success', TRUE,
        'tenant_id', p_tenant_id,
        'plan', v_profile.plan_code,
        'tier', v_profile.tier_code,
        'status', 'ACTIVE',
        'max_branches', v_profile.max_branches,
        'max_users', v_profile.max_users,
        'features', v_profile.features,
        'valid_until', v_new_expiry,
        'expires_at', v_new_expiry,
        'license_key', v_license_key,
        'notes', v_note
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_founder_update_tenant_license(UUID, TEXT, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_founder_update_tenant_license(UUID, TEXT, INT, TEXT) TO authenticated, service_role;

COMMIT;
