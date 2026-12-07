-- ==============================================================================
-- MIGRATION: 20261205000001_midtrans_license_payment_gateway.sql
-- PURPOSE  : Skema B2 Tier Profiles + Midtrans Snap License Payment Gateway (/ponytail)
--            1. fn_resolve_tier_profile: Single Source of Truth kuota & features Skema B2
--            2. Update fn_activate_license_key & fn_admin_generate_license_key untuk durasi 30/90/365 hari
--            3. Tabel public.license_payment_orders (RLS read-only Owner/Super Admin)
--            4. RPC fn_fulfill_license_payment_order (ACID FOR UPDATE, idempoten, service_role only)
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. RESOLVER PROFIL TIER SKEMA B2 (BACKWARD-COMPATIBLE DENGAN KEY LEGACY)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_resolve_tier_profile(p_tier TEXT)
RETURNS TABLE (
    plan_code TEXT,
    tier_code TEXT,
    max_branches INT,
    max_users INT,
    features JSONB
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
    v_clean TEXT := LOWER(TRIM(COALESCE(p_tier, 'pro')));
BEGIN
    IF v_clean IN ('starter', 'basic', 'basic_annual', 'starter_monthly', 'starter_quarterly', 'starter_annual') THEN
        RETURN QUERY SELECT
            'starter'::TEXT,
            'starter'::TEXT,
            1,
            3,
            '{"pos":true,"inventory":true,"hybrid_mode":false,"split_payment":false,"open_bill":false,"bom_hpp":false,"accounting_emkm":false,"crm":false,"multi_branch":false,"bank_email_sync":false,"ai_studio":false,"api_gateway":false,"custom_roles":false}'::jsonb;
        RETURN;
    END IF;

    IF v_clean IN ('enterprise', 'enterprise_monthly', 'enterprise_quarterly', 'enterprise_annual', 'enterprise_founder', 'ultimate') THEN
        RETURN QUERY SELECT
            'enterprise'::TEXT,
            'enterprise'::TEXT,
            3,
            50,
            '{"pos":true,"inventory":true,"hybrid_mode":true,"split_payment":true,"open_bill":true,"bom_hpp":true,"accounting_emkm":true,"crm":true,"multi_branch":true,"bank_email_sync":true,"ai_studio":true,"api_gateway":true,"custom_roles":true}'::jsonb;
        RETURN;
    END IF;

    IF v_clean IN ('trial', 'trial_14d', 'trial_30d', 'demo_trial') THEN
        RETURN QUERY SELECT
            'trial'::TEXT,
            'TRIAL_30D'::TEXT,
            1,
            15,
            '{"pos":true,"inventory":true,"hybrid_mode":true,"split_payment":true,"open_bill":true,"bom_hpp":true,"accounting_emkm":true,"crm":true,"multi_branch":false,"bank_email_sync":false,"ai_studio":false,"api_gateway":false,"custom_roles":false,"trial":true}'::jsonb;
        RETURN;
    END IF;

    -- Default: pro (Skema B2: 1 Cabang, 15 User, Hybrid + ERP)
    RETURN QUERY SELECT
        'pro'::TEXT,
        'pro'::TEXT,
        1,
        15,
        '{"pos":true,"inventory":true,"hybrid_mode":true,"split_payment":true,"open_bill":true,"bom_hpp":true,"accounting_emkm":true,"crm":true,"multi_branch":false,"bank_email_sync":false,"ai_studio":false,"api_gateway":false,"custom_roles":false}'::jsonb;
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. SINKRONISASI AKTIVASI & PENERBITAN SERIAL KEY DENGAN KUOTA SKEMA B2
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
    v_profile RECORD;
    v_curr_expiry TIMESTAMPTZ;
    v_new_expiry TIMESTAMPTZ;
    v_duration INTERVAL;
    v_is_test_tenant BOOLEAN := FALSE;
    v_caller_active BOOLEAN;
    v_eff_branches INT;
    v_eff_users INT;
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

    SELECT * INTO v_profile FROM public.fn_resolve_tier_profile(v_key_record.tier);
    v_eff_branches := GREATEST(1, COALESCE(v_key_record.max_branches, v_profile.max_branches));
    v_eff_users := GREATEST(1, COALESCE(v_key_record.max_users, v_profile.max_users));

    SELECT * INTO v_existing_lic
    FROM public.tenant_licenses
    WHERE tenant_id = v_target_tenant_id
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;

    v_duration := (COALESCE(v_key_record.duration_days, 365) || ' days')::INTERVAL;

    IF FOUND THEN
        v_curr_expiry := COALESCE(v_existing_lic.valid_until, v_existing_lic.expires_at, NOW());
        IF v_curr_expiry > NOW() THEN
            v_new_expiry := v_curr_expiry + v_duration;
        ELSE
            v_new_expiry := NOW() + v_duration;
        END IF;

        UPDATE public.tenant_licenses
        SET license_key = v_clean_key,
            tier = v_profile.tier_code,
            plan = v_profile.plan_code,
            max_branches = v_eff_branches,
            max_users = v_eff_users,
            features = v_profile.features,
            valid_until = v_new_expiry,
            expires_at = v_new_expiry,
            status = 'ACTIVE',
            updated_at = NOW()
        WHERE id = v_existing_lic.id;
    ELSE
        v_new_expiry := NOW() + v_duration;
        INSERT INTO public.tenant_licenses (
            tenant_id, license_key, tier, plan, max_branches, max_users, features,
            valid_until, expires_at, status, created_at, updated_at
        ) VALUES (
            v_target_tenant_id, v_clean_key, v_profile.tier_code, v_profile.plan_code,
            v_eff_branches, v_eff_users, v_profile.features,
            v_new_expiry, v_new_expiry, 'ACTIVE', NOW(), NOW()
        );
    END IF;

    UPDATE public.tenants
    SET plan = v_profile.plan_code,
        status = 'ACTIVE',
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
        'tier', v_profile.tier_code,
        'plan', v_profile.plan_code,
        'valid_until', v_new_expiry,
        'max_branches', v_eff_branches,
        'max_users', v_eff_users,
        'features', v_profile.features,
        'message', 'Aktivasi lisensi berhasil.'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_activate_license_key(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_activate_license_key(text, uuid) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. TABEL PUBLIC.LICENSE_PAYMENT_ORDERS (MIDTRANS SNAP TRANSACTIONS)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.license_payment_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id VARCHAR(64) NOT NULL UNIQUE,
    tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    tier_code VARCHAR(30) NOT NULL CHECK (tier_code IN ('starter', 'pro', 'enterprise')),
    billing_cycle VARCHAR(20) NOT NULL CHECK (billing_cycle IN ('MONTHLY', 'QUARTERLY', 'ANNUAL')),
    duration_days INT NOT NULL CHECK (duration_days > 0),
    amount BIGINT NOT NULL CHECK (amount > 0),
    currency VARCHAR(10) NOT NULL DEFAULT 'IDR',
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'PAID', 'EXPIRED', 'FAILED')),
    snap_token TEXT,
    snap_redirect_url TEXT,
    payment_type VARCHAR(50),
    midtrans_transaction_id VARCHAR(100),
    raw_notification JSONB,
    fulfilled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_license_payment_orders_tenant_created
    ON public.license_payment_orders (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_license_payment_orders_created_by
    ON public.license_payment_orders (created_by)
    WHERE created_by IS NOT NULL;

ALTER TABLE public.license_payment_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.license_payment_orders FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.license_payment_orders TO authenticated;
GRANT ALL ON TABLE public.license_payment_orders TO service_role;

DROP POLICY IF EXISTS license_payment_orders_read ON public.license_payment_orders;
CREATE POLICY license_payment_orders_read
    ON public.license_payment_orders
    FOR SELECT
    TO authenticated
    USING (
        (public.current_user_role())::text = 'Super Admin'::text
        OR (
            tenant_id = public.current_tenant_id()
            AND (public.current_user_role())::text = 'Owner'::text
        )
    );

-- ------------------------------------------------------------------------------
-- 4. RPC IDEMPOTEN FULFILLMENT PEMBAYARAN MIDTRANS (SERVICE_ROLE ONLY)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_fulfill_license_payment_order(
    p_order_id TEXT,
    p_midtrans_tx_id TEXT DEFAULT NULL,
    p_payment_type TEXT DEFAULT NULL,
    p_raw_notification JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order RECORD;
    v_profile RECORD;
    v_existing_lic RECORD;
    v_curr_expiry TIMESTAMPTZ;
    v_new_expiry TIMESTAMPTZ;
    v_duration INTERVAL;
    v_license_key VARCHAR(255);
BEGIN
    SELECT * INTO v_order
    FROM public.license_payment_orders
    WHERE order_id = TRIM(COALESCE(p_order_id, ''))
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'ORDER_NOT_FOUND: Order pembayaran "%" tidak ditemukan.', p_order_id;
    END IF;

    IF v_order.fulfilled_at IS NOT NULL THEN
        RETURN jsonb_build_object(
            'success', TRUE,
            'already_fulfilled', TRUE,
            'order_id', v_order.order_id,
            'tenant_id', v_order.tenant_id,
            'tier', v_order.tier_code,
            'status', 'PAID'
        );
    END IF;

    SELECT * INTO v_profile FROM public.fn_resolve_tier_profile(v_order.tier_code);
    v_duration := (v_order.duration_days || ' days')::INTERVAL;
    v_license_key := 'MID-' || UPPER(REPLACE(v_order.order_id, 'RLPOS-', ''));

    SELECT * INTO v_existing_lic
    FROM public.tenant_licenses
    WHERE tenant_id = v_order.tenant_id
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
        v_curr_expiry := COALESCE(v_existing_lic.valid_until, v_existing_lic.expires_at, NOW());
        IF v_curr_expiry > NOW() THEN
            v_new_expiry := v_curr_expiry + v_duration;
        ELSE
            v_new_expiry := NOW() + v_duration;
        END IF;

        UPDATE public.tenant_licenses
        SET license_key = v_license_key,
            tier = v_profile.tier_code,
            plan = v_profile.plan_code,
            max_branches = v_profile.max_branches,
            max_users = v_profile.max_users,
            features = v_profile.features,
            valid_until = v_new_expiry,
            expires_at = v_new_expiry,
            status = 'ACTIVE',
            notes = 'Diperpanjang otomatis via Midtrans (' || COALESCE(NULLIF(p_payment_type, ''), 'SNAP') || ') Order ' || v_order.order_id,
            updated_at = NOW()
        WHERE id = v_existing_lic.id;
    ELSE
        v_new_expiry := NOW() + v_duration;
        INSERT INTO public.tenant_licenses (
            tenant_id, license_key, tier, plan, max_branches, max_users, features,
            valid_until, expires_at, status, notes, created_at, updated_at
        ) VALUES (
            v_order.tenant_id, v_license_key, v_profile.tier_code, v_profile.plan_code,
            v_profile.max_branches, v_profile.max_users, v_profile.features,
            v_new_expiry, v_new_expiry, 'ACTIVE',
            'Diaktivasi otomatis via Midtrans (' || COALESCE(NULLIF(p_payment_type, ''), 'SNAP') || ') Order ' || v_order.order_id,
            NOW(), NOW()
        );
    END IF;

    UPDATE public.tenants
    SET plan = v_profile.plan_code,
        status = 'ACTIVE',
        updated_at = NOW()
    WHERE id = v_order.tenant_id;

    UPDATE public.license_payment_orders
    SET status = 'PAID',
        midtrans_transaction_id = COALESCE(NULLIF(p_midtrans_tx_id, ''), midtrans_transaction_id),
        payment_type = COALESCE(NULLIF(p_payment_type, ''), payment_type),
        raw_notification = COALESCE(p_raw_notification, raw_notification),
        fulfilled_at = NOW(),
        updated_at = NOW()
    WHERE id = v_order.id;

    RETURN jsonb_build_object(
        'success', TRUE,
        'already_fulfilled', FALSE,
        'order_id', v_order.order_id,
        'tenant_id', v_order.tenant_id,
        'tier', v_profile.tier_code,
        'plan', v_profile.plan_code,
        'valid_until', v_new_expiry,
        'max_branches', v_profile.max_branches,
        'max_users', v_profile.max_users,
        'status', 'PAID'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_fulfill_license_payment_order(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_fulfill_license_payment_order(text, text, text, jsonb) TO service_role;

COMMIT;
