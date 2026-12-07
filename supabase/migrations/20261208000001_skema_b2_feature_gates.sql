-- ==============================================================================
-- MIGRATION: 20261208000001_skema_b2_feature_gates.sql
-- PURPOSE  : Enforce Skema B2 feature gates at the database trust boundary (/ponytail)
--   1. Backfill empty features JSONB on active tenant_licenses via fn_resolve_tier_profile
--   2. Add fail-closed public.fn_assert_tenant_feature(p_tenant_id, p_feature)
--   3. Gate bank_email_sync, multi_branch, hybrid_mode, split_payment & open_bill
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Backfill missing Skema B2 feature keys on existing tenant_licenses
-- ------------------------------------------------------------------------------
UPDATE public.tenant_licenses tl
SET features = (
        SELECT p.features
        FROM public.fn_resolve_tier_profile(
            COALESCE(NULLIF(BTRIM(tl.plan), ''), NULLIF(BTRIM(tl.tier), ''), 'pro')
        ) p
    ) || COALESCE(tl.features, '{}'::jsonb),
    updated_at = NOW()
WHERE tl.features IS NULL
   OR NOT (tl.features ? 'pos')
   OR NOT (tl.features ? 'open_bill');

-- ------------------------------------------------------------------------------
-- 2. Reusable Fail-Closed Feature Gate Helper
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_assert_tenant_feature(
    p_tenant_id UUID,
    p_feature TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_role TEXT := '';
    v_lic RECORD;
    v_expiry TIMESTAMPTZ;
    v_features JSONB;
    v_allowed BOOLEAN := FALSE;
BEGIN
    IF p_tenant_id IS NULL THEN
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Tenant ID wajib diisi.' USING ERRCODE = '42501';
    END IF;

    IF COALESCE(pg_catalog.current_setting('app.bypass_tenant_guard', TRUE), '') = 'on' THEN
        RETURN;
    END IF;

    BEGIN
        v_role := COALESCE(public.current_user_role(), '');
    EXCEPTION WHEN OTHERS THEN
        v_role := '';
    END;

    IF v_role = 'Super Admin' THEN
        RETURN;
    END IF;

    SELECT tl.plan, tl.tier, tl.status, tl.features, tl.expires_at, tl.valid_until
    INTO v_lic
    FROM public.tenant_licenses tl
    WHERE tl.tenant_id = p_tenant_id
    ORDER BY COALESCE(tl.expires_at, tl.valid_until) DESC NULLS LAST, tl.created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'FEATURE_LOCKED: Lisensi aktif tidak ditemukan untuk fitur %.', p_feature
            USING ERRCODE = '42501';
    END IF;

    IF UPPER(COALESCE(v_lic.status, '')) IN ('REVOKED', 'SUSPENDED', 'EXPIRED', 'INACTIVE') THEN
        RAISE EXCEPTION 'FEATURE_LOCKED: Status lisensi tidak aktif untuk fitur %.', p_feature
            USING ERRCODE = '42501';
    END IF;

    v_expiry := COALESCE(v_lic.expires_at, v_lic.valid_until);
    IF v_expiry IS NOT NULL AND v_expiry + INTERVAL '7 days' < NOW() THEN
        RAISE EXCEPTION 'FEATURE_LOCKED: Masa aktif lisensi telah habis untuk fitur %.', p_feature
            USING ERRCODE = '42501';
    END IF;

    v_features := v_lic.features;
    IF v_features IS NULL OR NOT (v_features ? p_feature) THEN
        SELECT p.features || COALESCE(v_features, '{}'::jsonb) INTO v_features
        FROM public.fn_resolve_tier_profile(COALESCE(NULLIF(BTRIM(v_lic.plan), ''), NULLIF(BTRIM(v_lic.tier), ''), 'pro')) p;
    END IF;

    v_allowed := COALESCE((v_features ->> p_feature)::boolean, FALSE);
    IF v_allowed IS NOT TRUE THEN
        RAISE EXCEPTION 'FEATURE_LOCKED: Fitur % memerlukan upgrade paket langganan.', p_feature
            USING ERRCODE = '42501';
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_assert_tenant_feature(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_assert_tenant_feature(UUID, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. Trigger Guards (bank_email_sync, multi_branch, hybrid_mode, split/open_bill)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_trg_gate_skema_b2_feature()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF TG_TABLE_NAME = 'bank_email_connections' OR TG_TABLE_NAME = 'bank_transaction_drafts' THEN
        PERFORM public.fn_assert_tenant_feature(NEW.tenant_id, 'bank_email_sync');
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'tenant_invitations' THEN
        PERFORM public.fn_assert_tenant_feature(NEW.tenant_id, 'multi_branch');
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'tenants' THEN
        IF UPPER(COALESCE(NEW.business_type, '')) = 'HYBRID'
           AND UPPER(COALESCE(OLD.business_type, '')) IS DISTINCT FROM 'HYBRID' THEN
            PERFORM public.fn_assert_tenant_feature(NEW.id, 'hybrid_mode');
        END IF;
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'struk' THEN
        IF UPPER(COALESCE(NEW.metode_bayar, '')) = 'SPLIT'
           AND (TG_OP = 'INSERT' OR UPPER(COALESCE(OLD.metode_bayar, '')) IS DISTINCT FROM 'SPLIT') THEN
            PERFORM public.fn_assert_tenant_feature(NEW.tenant_id, 'split_payment');
        END IF;
        IF TG_OP = 'INSERT' AND UPPER(COALESCE(NEW.status_bayar, '')) = 'PENDING' THEN
            PERFORM public.fn_assert_tenant_feature(NEW.tenant_id, 'open_bill');
        END IF;
        RETURN NEW;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_trg_gate_skema_b2_feature() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_gate_bank_email_connections_feature ON public.bank_email_connections;
CREATE TRIGGER trg_gate_bank_email_connections_feature
BEFORE INSERT ON public.bank_email_connections
FOR EACH ROW EXECUTE FUNCTION public.fn_trg_gate_skema_b2_feature();

DROP TRIGGER IF EXISTS trg_gate_bank_drafts_feature ON public.bank_transaction_drafts;
CREATE TRIGGER trg_gate_bank_drafts_feature
BEFORE INSERT OR UPDATE ON public.bank_transaction_drafts
FOR EACH ROW EXECUTE FUNCTION public.fn_trg_gate_skema_b2_feature();

DROP TRIGGER IF EXISTS trg_gate_tenant_invitations_feature ON public.tenant_invitations;
CREATE TRIGGER trg_gate_tenant_invitations_feature
BEFORE INSERT ON public.tenant_invitations
FOR EACH ROW EXECUTE FUNCTION public.fn_trg_gate_skema_b2_feature();

DROP TRIGGER IF EXISTS trg_gate_tenants_hybrid_feature ON public.tenants;
CREATE TRIGGER trg_gate_tenants_hybrid_feature
BEFORE UPDATE OF business_type ON public.tenants
FOR EACH ROW EXECUTE FUNCTION public.fn_trg_gate_skema_b2_feature();

DROP TRIGGER IF EXISTS trg_gate_struk_pos_features ON public.struk;
CREATE TRIGGER trg_gate_struk_pos_features
BEFORE INSERT OR UPDATE OF metode_bayar ON public.struk
FOR EACH ROW EXECUTE FUNCTION public.fn_trg_gate_skema_b2_feature();

-- ------------------------------------------------------------------------------
-- 4. Gate multi_branch on fn_get_owner_consolidated_summary (Enterprise)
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

    IF v_role <> 'Super Admin' AND NOT EXISTS (
        SELECT 1
        FROM public.tenant_licenses tl
        JOIN public.tenants t ON t.id = tl.tenant_id
        WHERE COALESCE(UPPER(t.status), 'ACTIVE') <> 'ARCHIVED'
          AND (
              t.id = (SELECT p.tenant_id FROM public.profiles p WHERE p.id = v_uid)
              OR EXISTS (SELECT 1 FROM public.tenant_memberships m WHERE m.tenant_id = t.id AND m.user_id = v_uid)
          )
          AND UPPER(COALESCE(tl.status, '')) NOT IN ('REVOKED', 'SUSPENDED', 'EXPIRED', 'INACTIVE')
          AND (COALESCE(tl.expires_at, tl.valid_until) IS NULL OR COALESCE(tl.expires_at, tl.valid_until) + INTERVAL '7 days' >= NOW())
          AND COALESCE(
              (CASE
                  WHEN tl.features IS NULL OR NOT (tl.features ? 'multi_branch') THEN (SELECT p.features || COALESCE(tl.features, '{}'::jsonb) FROM public.fn_resolve_tier_profile(COALESCE(tl.plan, tl.tier, 'pro')) p)
                  ELSE tl.features
              END ->> 'multi_branch')::boolean,
              FALSE
          ) IS TRUE
    ) THEN
        RAISE EXCEPTION 'FEATURE_LOCKED: Konsolidasi Multi-Cabang memerlukan paket Enterprise.' USING ERRCODE = '42501';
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

COMMIT;
