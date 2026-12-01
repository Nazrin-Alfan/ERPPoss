-- ==============================================================================
-- MIGRATION: 20261201000001_tenant_api_keys.sql
-- PURPOSE  : Self-service Tenant API Keys (Read-Only External Data API)
--            1. Table public.tenant_api_keys (SHA-256 hashed keys, prefix, scopes).
--            2. Strict RLS: SELECT restricted to Super Admin, Owner, and Admin Pusat
--               via fn_is_tenant_wide_manager(); direct writes revoked.
--            3. SECURITY DEFINER RPCs:
--               - fn_create_tenant_api_key()
--               - fn_revoke_tenant_api_key()
-- ==============================================================================

BEGIN;

-- 1. TABLE: public.tenant_api_keys
CREATE TABLE IF NOT EXISTS public.tenant_api_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
    branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL,
    name VARCHAR(100) NOT NULL,
    key_prefix VARCHAR(24) NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes TEXT[] NOT NULL DEFAULT ARRAY['read:sales', 'read:cashflow', 'read:inventory', 'read:shifts', 'read:customers']::TEXT[],
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    expires_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at TIMESTAMPTZ,
    revoked_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_tenant_active
    ON public.tenant_api_keys (tenant_id, is_active, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_branch_id
    ON public.tenant_api_keys (branch_id)
    WHERE branch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_created_by
    ON public.tenant_api_keys (created_by)
    WHERE created_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_revoked_by
    ON public.tenant_api_keys (revoked_by)
    WHERE revoked_by IS NOT NULL;

-- 2. ROW LEVEL SECURITY & PRIVILEGE LOCKDOWN
ALTER TABLE public.tenant_api_keys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_api_keys_select_policy ON public.tenant_api_keys;
CREATE POLICY tenant_api_keys_select_policy
    ON public.tenant_api_keys
    FOR SELECT
    TO authenticated
    USING (
        (SELECT public.fn_is_tenant_wide_manager())
        AND (
            ((SELECT public.current_user_role())::text = 'Super Admin'::text)
            OR (tenant_id = (SELECT public.current_tenant_id()))
            OR EXISTS (
                SELECT 1 FROM public.tenant_memberships tm
                WHERE tm.tenant_id = tenant_api_keys.tenant_id
                  AND tm.user_id = (SELECT auth.uid())
                  AND tm.role IN ('Owner', 'Admin Pusat')
            )
        )
    );

REVOKE ALL ON TABLE public.tenant_api_keys FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.tenant_api_keys FROM authenticated;
GRANT SELECT ON TABLE public.tenant_api_keys TO authenticated;
GRANT ALL ON TABLE public.tenant_api_keys TO service_role;

-- 3. RPC: public.fn_create_tenant_api_key
CREATE OR REPLACE FUNCTION public.fn_create_tenant_api_key(
    p_tenant_id UUID,
    p_name TEXT,
    p_scopes TEXT[] DEFAULT ARRAY['read:sales', 'read:cashflow', 'read:inventory', 'read:shifts', 'read:customers']::TEXT[],
    p_branch_id UUID DEFAULT NULL,
    p_expires_in_days INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_prof RECORD;
    v_role TEXT;
    v_has_access BOOLEAN := FALSE;
    v_clean_name TEXT;
    v_allowed_scopes CONSTANT TEXT[] := ARRAY['read:sales', 'read:cashflow', 'read:inventory', 'read:shifts', 'read:customers'];
    v_clean_scopes TEXT[];
    v_raw_key TEXT;
    v_prefix TEXT;
    v_hash TEXT;
    v_expires_at TIMESTAMPTZ := NULL;
    v_key_id UUID := gen_random_uuid();
    v_created_at TIMESTAMPTZ := NOW();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi pengguna diperlukan.' USING ERRCODE = '42501';
    END IF;

    SELECT id, tenant_id, role, is_active
    INTO v_prof
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR v_prof.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'USER_INACTIVE: Akun pengguna tidak aktif.' USING ERRCODE = '42501';
    END IF;

    v_role := LOWER(TRIM(COALESCE(v_prof.role, '')));
    IF v_role NOT IN ('super admin', 'owner', 'admin pusat') THEN
        RAISE EXCEPTION 'FORBIDDEN: Hanya Owner atau Admin Pusat yang dapat membuat API Key tenant.' USING ERRCODE = '42501';
    END IF;

    IF p_tenant_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD: tenant_id wajib disertakan.' USING ERRCODE = '22023';
    END IF;

    IF v_role = 'super admin' OR v_prof.tenant_id = p_tenant_id THEN
        v_has_access := TRUE;
    ELSE
        SELECT EXISTS (
            SELECT 1 FROM public.tenant_memberships tm
            WHERE tm.user_id = v_uid
              AND tm.tenant_id = p_tenant_id
              AND LOWER(TRIM(tm.role)) IN ('owner', 'admin pusat')
        ) INTO v_has_access;
    END IF;

    IF NOT v_has_access THEN
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Akses pembuatan API Key lintas tenant ditolak.' USING ERRCODE = '42501';
    END IF;

    v_clean_name := LEFT(TRIM(COALESCE(p_name, '')), 100);
    IF v_clean_name = '' THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD: Nama API Key wajib diisi.' USING ERRCODE = '22023';
    END IF;

    IF p_branch_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.branches b
            WHERE b.id = p_branch_id
              AND b.tenant_id = p_tenant_id
              AND b.is_active IS TRUE
        ) THEN
            RAISE EXCEPTION 'BRANCH_FORBIDDEN: Cabang tidak ditemukan atau tidak aktif pada tenant ini.' USING ERRCODE = '42501';
        END IF;
    END IF;

    SELECT COALESCE(ARRAY_AGG(DISTINCT s ORDER BY s), ARRAY[]::TEXT[])
    INTO v_clean_scopes
    FROM UNNEST(COALESCE(p_scopes, v_allowed_scopes)) AS s
    WHERE s = ANY(v_allowed_scopes);

    IF COALESCE(ARRAY_LENGTH(v_clean_scopes, 1), 0) = 0 THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD: Minimal 1 scope akses API yang valid harus dipilih.' USING ERRCODE = '22023';
    END IF;

    IF p_expires_in_days IS NOT NULL THEN
        IF p_expires_in_days < 1 OR p_expires_in_days > 3650 THEN
            RAISE EXCEPTION 'INVALID_PAYLOAD: Masa berlaku API Key harus antara 1 sampai 3650 hari.' USING ERRCODE = '22023';
        END IF;
        v_expires_at := v_created_at + make_interval(days => p_expires_in_days);
    END IF;

    -- Generate 40-char cryptographically random hex token prefixed with rpos_live_
    v_raw_key := 'rpos_live_' || substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 40);
    v_prefix := substr(v_raw_key, 1, 18);
    v_hash := encode(pg_catalog.sha256(pg_catalog.convert_to(v_raw_key, 'UTF8')), 'hex');

    INSERT INTO public.tenant_api_keys (
        id, tenant_id, branch_id, name, key_prefix, key_hash,
        scopes, is_active, expires_at, created_by, created_at
    ) VALUES (
        v_key_id, p_tenant_id, p_branch_id, v_clean_name, v_prefix, v_hash,
        v_clean_scopes, TRUE, v_expires_at, v_uid, v_created_at
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'api_key', v_raw_key,
        'record', jsonb_build_object(
            'id', v_key_id,
            'tenant_id', p_tenant_id,
            'branch_id', p_branch_id,
            'name', v_clean_name,
            'key_prefix', v_prefix,
            'scopes', to_jsonb(v_clean_scopes),
            'is_active', TRUE,
            'expires_at', v_expires_at,
            'last_used_at', NULL,
            'created_at', v_created_at
        )
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_create_tenant_api_key(UUID, TEXT, TEXT[], UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_create_tenant_api_key(UUID, TEXT, TEXT[], UUID, INTEGER) TO authenticated, service_role;

-- 4. RPC: public.fn_revoke_tenant_api_key
CREATE OR REPLACE FUNCTION public.fn_revoke_tenant_api_key(
    p_tenant_id UUID,
    p_key_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_prof RECORD;
    v_role TEXT;
    v_has_access BOOLEAN := FALSE;
    v_revoked_at TIMESTAMPTZ := NOW();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi pengguna diperlukan.' USING ERRCODE = '42501';
    END IF;

    SELECT id, tenant_id, role, is_active
    INTO v_prof
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR v_prof.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'USER_INACTIVE: Akun pengguna tidak aktif.' USING ERRCODE = '42501';
    END IF;

    v_role := LOWER(TRIM(COALESCE(v_prof.role, '')));
    IF v_role NOT IN ('super admin', 'owner', 'admin pusat') THEN
        RAISE EXCEPTION 'FORBIDDEN: Hanya Owner atau Admin Pusat yang dapat mencabut API Key tenant.' USING ERRCODE = '42501';
    END IF;

    IF p_tenant_id IS NULL OR p_key_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD: tenant_id dan key_id wajib disertakan.' USING ERRCODE = '22023';
    END IF;

    IF v_role = 'super admin' OR v_prof.tenant_id = p_tenant_id THEN
        v_has_access := TRUE;
    ELSE
        SELECT EXISTS (
            SELECT 1 FROM public.tenant_memberships tm
            WHERE tm.user_id = v_uid
              AND tm.tenant_id = p_tenant_id
              AND LOWER(TRIM(tm.role)) IN ('owner', 'admin pusat')
        ) INTO v_has_access;
    END IF;

    IF NOT v_has_access THEN
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Akses pencabutan API Key lintas tenant ditolak.' USING ERRCODE = '42501';
    END IF;

    UPDATE public.tenant_api_keys
    SET is_active = FALSE,
        revoked_at = v_revoked_at,
        revoked_by = v_uid
    WHERE id = p_key_id
      AND tenant_id = p_tenant_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: API Key tidak ditemukan pada tenant ini.' USING ERRCODE = 'P0002';
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'id', p_key_id,
        'is_active', FALSE,
        'revoked_at', v_revoked_at
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_revoke_tenant_api_key(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_revoke_tenant_api_key(UUID, UUID) TO authenticated, service_role;

COMMIT;
