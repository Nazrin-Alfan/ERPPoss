-- ==============================================================================
-- MIGRATION: 20261201000002_ai_agent_gateway_lean.sql
-- PURPOSE  : Lean AI Agent Gateway (Zero-PII + DB-Enforced Tenant Isolation)
--            1. Add 'read:insights' to tenant_api_keys default & allowlist.
--            2. Create SECURITY DEFINER RPC fn_api_query_tenant_data() locked to
--               service_role, enforcing key validation, tenant status check,
--               throttled last_used_at (5 min), Zero-PII projection, and
--               SQL-level low_stock filtering + deterministic AI briefing.
-- ==============================================================================

BEGIN;

-- 1. Include read:insights in default scopes on public.tenant_api_keys
ALTER TABLE public.tenant_api_keys
    ALTER COLUMN scopes SET DEFAULT ARRAY[
        'read:insights',
        'read:sales',
        'read:cashflow',
        'read:inventory',
        'read:shifts',
        'read:customers'
    ]::TEXT[];

-- 2. Update fn_create_tenant_api_key to allow & default 'read:insights'
CREATE OR REPLACE FUNCTION public.fn_create_tenant_api_key(
    p_tenant_id UUID,
    p_name TEXT,
    p_scopes TEXT[] DEFAULT ARRAY['read:insights', 'read:sales', 'read:cashflow', 'read:inventory', 'read:shifts', 'read:customers']::TEXT[],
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
    v_allowed_scopes CONSTANT TEXT[] := ARRAY['read:insights', 'read:sales', 'read:cashflow', 'read:inventory', 'read:shifts', 'read:customers'];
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

-- 3. DB-Enforced Read-Only AI & Tenant Data RPC (service_role only)
CREATE OR REPLACE FUNCTION public.fn_api_query_tenant_data(
    p_key_hash TEXT,
    p_resource TEXT,
    p_params JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_key RECORD;
    v_tenant RECORD;
    v_resource TEXT := LOWER(TRIM(COALESCE(p_resource, 'health')));
    v_params JSONB := COALESCE(p_params, '{}'::jsonb);
    v_req_scope TEXT;
    v_tenant_id UUID;
    v_branch_id UUID := NULL;
    v_branch_raw TEXT;
    v_page INT := 1;
    v_limit INT := 100;
    v_offset INT := 0;
    v_from_date DATE := NULL;
    v_to_date DATE := NULL;
    v_from_raw TEXT;
    v_to_raw TEXT;
    v_search TEXT;
    v_status TEXT;
    v_pos TEXT;
    v_low_stock BOOLEAN := FALSE;
    v_days INT := 30;
    v_total BIGINT := 0;
    v_rows JSONB := '[]'::jsonb;
    v_pockets JSONB := '[]'::jsonb;
    v_rev RECORD;
    v_opex NUMERIC(18, 2) := 0;
    v_top_exp JSONB := '[]'::jsonb;
    v_top_cafe JSONB := '[]'::jsonb;
    v_top_cw JSONB := '[]'::jsonb;
    v_low_items JSONB := '[]'::jsonb;
    v_low_count BIGINT := 0;
    v_shifts JSONB := '[]'::jsonb;
BEGIN
    -- A. Validate API key hash
    IF p_key_hash IS NULL OR LENGTH(TRIM(p_key_hash)) <> 64 THEN
        RETURN jsonb_build_object('ok', FALSE, 'status', 401, 'error', 'UNAUTHORIZED: API key tidak valid.');
    END IF;

    SELECT id, tenant_id, branch_id, name, key_prefix, scopes, is_active, expires_at, last_used_at
    INTO v_key
    FROM public.tenant_api_keys
    WHERE key_hash = p_key_hash
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', FALSE, 'status', 401, 'error', 'UNAUTHORIZED: API key tidak dikenal.');
    END IF;

    IF v_key.is_active IS NOT TRUE THEN
        RETURN jsonb_build_object('ok', FALSE, 'status', 403, 'error', 'FORBIDDEN: API key ini telah dicabut.');
    END IF;

    IF v_key.expires_at IS NOT NULL AND v_key.expires_at <= NOW() THEN
        RETURN jsonb_build_object('ok', FALSE, 'status', 403, 'error', 'FORBIDDEN: API key sudah kadaluarsa.');
    END IF;

    -- B. Verify tenant status using real column public.tenants.status
    SELECT id, nama, slug, business_type, status
    INTO v_tenant
    FROM public.tenants
    WHERE id = v_key.tenant_id
    LIMIT 1;

    IF NOT FOUND OR LOWER(COALESCE(v_tenant.status, 'active')) IN ('suspended', 'inactive', 'disabled') THEN
        RETURN jsonb_build_object('ok', FALSE, 'status', 403, 'error', 'FORBIDDEN: Status tenant tidak aktif atau ditangguhkan.');
    END IF;

    -- C. Throttled last_used_at update (at most once per 5 minutes to avoid row lock under parallel agent tool calls)
    IF v_key.last_used_at IS NULL OR v_key.last_used_at < (NOW() - INTERVAL '5 minutes') THEN
        UPDATE public.tenant_api_keys
        SET last_used_at = NOW()
        WHERE id = v_key.id;
    END IF;

    -- D. Lock tenant_id & resolve branch_id strictly on server
    v_tenant_id := v_key.tenant_id;

    IF v_key.branch_id IS NOT NULL THEN
        v_branch_id := v_key.branch_id;
    ELSE
        v_branch_raw := NULLIF(TRIM(COALESCE(v_params->>'branch_id', '')), '');
        IF v_branch_raw IS NOT NULL THEN
            IF v_branch_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
                RETURN jsonb_build_object('ok', FALSE, 'status', 400, 'error', 'INVALID_PARAM: branch_id harus berupa UUID valid.');
            END IF;
            v_branch_id := v_branch_raw::UUID;
        END IF;
    END IF;

    -- E. Route & scope enforcement
    IF v_resource = '' OR v_resource = 'health' THEN
        RETURN jsonb_build_object(
            'ok', TRUE,
            'status', 200,
            'payload', jsonb_build_object(
                'success', TRUE,
                'tenant', jsonb_build_object(
                    'id', v_tenant.id,
                    'nama', v_tenant.nama,
                    'slug', v_tenant.slug,
                    'business_type', v_tenant.business_type
                ),
                'api_key', jsonb_build_object(
                    'name', v_key.name,
                    'key_prefix', v_key.key_prefix,
                    'branch_id', v_key.branch_id,
                    'scopes', to_jsonb(v_key.scopes),
                    'expires_at', v_key.expires_at
                ),
                'endpoints', jsonb_build_array('/v1/ai/briefing', '/v1/sales', '/v1/cashflow', '/v1/inventory', '/v1/shifts', '/v1/customers')
            )
        );
    END IF;

    v_req_scope := CASE v_resource
        WHEN 'briefing' THEN 'read:insights'
        WHEN 'sales' THEN 'read:sales'
        WHEN 'cashflow' THEN 'read:cashflow'
        WHEN 'inventory' THEN 'read:inventory'
        WHEN 'shifts' THEN 'read:shifts'
        WHEN 'customers' THEN 'read:customers'
        ELSE NULL
    END;

    IF v_req_scope IS NULL THEN
        RETURN jsonb_build_object('ok', FALSE, 'status', 404, 'error', 'NOT_FOUND: Resource tidak dikenali.');
    END IF;

    IF NOT (v_req_scope = ANY(COALESCE(v_key.scopes, ARRAY[]::TEXT[]))) THEN
        RETURN jsonb_build_object('ok', FALSE, 'status', 403, 'error', 'FORBIDDEN: API key ini tidak memiliki scope ' || v_req_scope || '.');
    END IF;

    -- Parse common pagination & date params
    BEGIN
        v_page := GREATEST(1, COALESCE((v_params->>'page')::INT, 1));
    EXCEPTION WHEN OTHERS THEN
        v_page := 1;
    END;
    BEGIN
        v_limit := LEAST(500, GREATEST(1, COALESCE((v_params->>'limit')::INT, 100)));
    EXCEPTION WHEN OTHERS THEN
        v_limit := 100;
    END;
    v_offset := (v_page - 1) * v_limit;

    v_from_raw := NULLIF(TRIM(COALESCE(v_params->>'from', '')), '');
    IF v_from_raw IS NOT NULL AND v_from_raw ~ '^\d{4}-\d{2}-\d{2}$' THEN
        v_from_date := v_from_raw::DATE;
    END IF;
    v_to_raw := NULLIF(TRIM(COALESCE(v_params->>'to', '')), '');
    IF v_to_raw IS NOT NULL AND v_to_raw ~ '^\d{4}-\d{2}-\d{2}$' THEN
        v_to_date := v_to_raw::DATE;
    END IF;

    -- =========================================================================
    -- 1. AI BRIEFING (Zero-PII Deterministic Executive Summary)
    -- =========================================================================
    IF v_resource = 'briefing' THEN
        BEGIN
            v_days := LEAST(365, GREATEST(1, COALESCE((v_params->>'days')::INT, 30)));
        EXCEPTION WHEN OTHERS THEN
            v_days := 30;
        END;

        v_to_date := COALESCE(v_to_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE);
        v_from_date := COALESCE(v_from_date, (v_to_date - (v_days - 1)));

        SELECT
            COALESCE(SUM(CASE WHEN UPPER(COALESCE(status_bayar, '')) NOT IN ('BATAL', 'CANCELLED', 'PENDING') THEN COALESCE(total_tagihan, 0) ELSE 0 END), 0) AS total_revenue,
            COALESCE(SUM(CASE
                WHEN UPPER(COALESCE(status_bayar, '')) NOT IN ('BATAL', 'CANCELLED', 'PENDING') THEN
                    CASE
                        WHEN UPPER(COALESCE(metode_bayar, '')) = 'SPLIT' THEN COALESCE(nominal_cash, 0)
                        WHEN UPPER(COALESCE(metode_bayar, '')) IN ('CASH', 'TUNAI') THEN COALESCE(NULLIF(nominal_cash, 0), total_tagihan, 0)
                        ELSE 0
                    END
                ELSE 0
            END), 0) AS cash_sales,
            COALESCE(SUM(CASE
                WHEN UPPER(COALESCE(status_bayar, '')) NOT IN ('BATAL', 'CANCELLED', 'PENDING') THEN
                    CASE
                        WHEN UPPER(COALESCE(metode_bayar, '')) = 'SPLIT' THEN COALESCE(nominal_qris, 0) + COALESCE(nominal_transfer, 0)
                        WHEN UPPER(COALESCE(metode_bayar, '')) NOT IN ('CASH', 'TUNAI') THEN COALESCE(NULLIF(nominal_qris, 0), NULLIF(nominal_transfer, 0), total_tagihan, 0)
                        ELSE 0
                    END
                ELSE 0
            END), 0) AS digital_qris_sales,
            COUNT(*) FILTER (WHERE UPPER(COALESCE(status_bayar, '')) NOT IN ('BATAL', 'CANCELLED', 'PENDING')) AS paid_tx_count,
            COUNT(*) FILTER (WHERE UPPER(COALESCE(status_bayar, '')) = 'PENDING') AS pending_tx_count,
            COALESCE(SUM(CASE WHEN UPPER(COALESCE(status_bayar, '')) = 'PENDING' THEN COALESCE(total_tagihan, 0) ELSE 0 END), 0) AS pending_amount
        INTO v_rev
        FROM public.struk
        WHERE tenant_id = v_tenant_id
          AND (v_branch_id IS NULL OR branch_id = v_branch_id)
          AND tanggal BETWEEN v_from_date AND v_to_date;

        SELECT COALESCE(SUM(COALESCE(pengeluaran, 0)), 0)
        INTO v_opex
        FROM public.cashflow
        WHERE tenant_id = v_tenant_id
          AND (v_branch_id IS NULL OR branch_id = v_branch_id)
          AND tanggal BETWEEN v_from_date AND v_to_date
          AND COALESCE(pengeluaran, 0) > 0
          AND LOWER(COALESCE(jenis, '')) NOT LIKE '%pindah%'
          AND LOWER(COALESCE(jenis, '')) NOT LIKE '%casbon%'
          AND LOWER(COALESCE(kategori, '')) <> 'tukar uang';

        SELECT COALESCE(JSONB_AGG(t), '[]'::jsonb)
        INTO v_top_exp
        FROM (
            SELECT COALESCE(NULLIF(kategori, ''), 'Lainnya') AS kategori, ROUND(SUM(COALESCE(pengeluaran, 0)), 2) AS total
            FROM public.cashflow
            WHERE tenant_id = v_tenant_id
              AND (v_branch_id IS NULL OR branch_id = v_branch_id)
              AND tanggal BETWEEN v_from_date AND v_to_date
              AND COALESCE(pengeluaran, 0) > 0
              AND LOWER(COALESCE(jenis, '')) NOT LIKE '%pindah%'
              AND LOWER(COALESCE(jenis, '')) NOT LIKE '%casbon%'
              AND LOWER(COALESCE(kategori, '')) <> 'tukar uang'
            GROUP BY 1
            ORDER BY total DESC
            LIMIT 5
        ) t;

        SELECT COALESCE(JSONB_AGG(p), '[]'::jsonb)
        INTO v_pockets
        FROM (
            SELECT pos, label, tipe, current_balance
            FROM public.v_pocket_balances
            WHERE tenant_id = v_tenant_id
              AND (v_branch_id IS NULL OR branch_id = v_branch_id)
              AND is_active IS TRUE
            ORDER BY pos
        ) p;

        SELECT COALESCE(JSONB_AGG(c), '[]'::jsonb)
        INTO v_top_cafe
        FROM (
            SELECT nama_menu, SUM(COALESCE(qty, 0)) AS qty_sold, ROUND(SUM(COALESCE(subtotal, 0)), 2) AS revenue
            FROM public.cafe
            WHERE tenant_id = v_tenant_id
              AND (v_branch_id IS NULL OR branch_id = v_branch_id)
              AND tanggal BETWEEN v_from_date AND v_to_date
              AND UPPER(COALESCE(status, '')) NOT IN ('BATAL', 'CANCELLED')
            GROUP BY nama_menu
            ORDER BY revenue DESC
            LIMIT 5
        ) c;

        SELECT COALESCE(JSONB_AGG(cw), '[]'::jsonb)
        INTO v_top_cw
        FROM (
            SELECT paket, COUNT(*) AS units, ROUND(SUM(COALESCE(harga, 0)), 2) AS revenue
            FROM public.carwash
            WHERE tenant_id = v_tenant_id
              AND (v_branch_id IS NULL OR branch_id = v_branch_id)
              AND tanggal BETWEEN v_from_date AND v_to_date
              AND UPPER(COALESCE(status, '')) NOT IN ('BATAL', 'CANCELLED')
            GROUP BY paket
            ORDER BY revenue DESC
            LIMIT 5
        ) cw;

        SELECT COUNT(*)
        INTO v_low_count
        FROM public.stok_barang
        WHERE tenant_id = v_tenant_id
          AND (v_branch_id IS NULL OR branch_id = v_branch_id)
          AND COALESCE(is_active, TRUE) IS TRUE
          AND COALESCE(stok, 0) <= COALESCE(min_stok, 0);

        SELECT COALESCE(JSONB_AGG(st), '[]'::jsonb)
        INTO v_low_items
        FROM (
            SELECT id_barang, nama_produk, satuan, stok, min_stok
            FROM public.stok_barang
            WHERE tenant_id = v_tenant_id
              AND (v_branch_id IS NULL OR branch_id = v_branch_id)
              AND COALESCE(is_active, TRUE) IS TRUE
              AND COALESCE(stok, 0) <= COALESCE(min_stok, 0)
            ORDER BY (COALESCE(stok, 0) - COALESCE(min_stok, 0)) ASC, nama_produk ASC
            LIMIT 15
        ) st;

        SELECT COALESCE(JSONB_AGG(sh), '[]'::jsonb)
        INTO v_shifts
        FROM (
            SELECT tanggal, kasir, penjualan_tunai, penjualan_digital, pengeluaran_kasir, ekspektasi_kas, kas_fisik, selisih
            FROM public.cashier_shift_closings
            WHERE tenant_id = v_tenant_id
              AND (v_branch_id IS NULL OR branch_id = v_branch_id)
              AND tanggal BETWEEN v_from_date AND v_to_date
            ORDER BY tanggal DESC, closed_at DESC
            LIMIT 7
        ) sh;

        RETURN jsonb_build_object(
            'ok', TRUE,
            'status', 200,
            'payload', jsonb_build_object(
                'success', TRUE,
                'resource', 'briefing',
                'zero_pii', TRUE,
                'tenant', jsonb_build_object('id', v_tenant.id, 'nama', v_tenant.nama, 'business_type', v_tenant.business_type),
                'branch_id', v_branch_id,
                'period', jsonb_build_object('from', v_from_date, 'to', v_to_date, 'days', (v_to_date - v_from_date) + 1),
                'summary', jsonb_build_object(
                    'total_revenue', COALESCE(v_rev.total_revenue, 0),
                    'cash_sales', COALESCE(v_rev.cash_sales, 0),
                    'digital_qris_sales', COALESCE(v_rev.digital_qris_sales, 0),
                    'paid_tx_count', COALESCE(v_rev.paid_tx_count, 0),
                    'pending_tx_count', COALESCE(v_rev.pending_tx_count, 0),
                    'pending_amount', COALESCE(v_rev.pending_amount, 0),
                    'total_opex', v_opex,
                    'net_profit', COALESCE(v_rev.total_revenue, 0) - v_opex,
                    'profit_margin_pct', CASE WHEN COALESCE(v_rev.total_revenue, 0) > 0 THEN ROUND(((COALESCE(v_rev.total_revenue, 0) - v_opex) / v_rev.total_revenue) * 100, 2) ELSE 0 END
                ),
                'pockets', v_pockets,
                'top_expense_categories', v_top_exp,
                'top_cafe_items', v_top_cafe,
                'top_carwash_packages', v_top_cw,
                'low_stock', jsonb_build_object('count', v_low_count, 'items', v_low_items),
                'recent_shifts', v_shifts
            )
        );
    END IF;

    -- =========================================================================
    -- 2. SALES (Paginated & Zero-PII)
    -- =========================================================================
    IF v_resource = 'sales' THEN
        v_status := NULLIF(TRIM(COALESCE(v_params->>'status', '')), '');

        SELECT COUNT(*)
        INTO v_total
        FROM public.struk s
        WHERE s.tenant_id = v_tenant_id
          AND (v_branch_id IS NULL OR s.branch_id = v_branch_id)
          AND (v_from_date IS NULL OR s.tanggal >= v_from_date)
          AND (v_to_date IS NULL OR s.tanggal <= v_to_date)
          AND (v_status IS NULL OR s.status_bayar = v_status);

        SELECT COALESCE(JSONB_AGG(row_obj), '[]'::jsonb)
        INTO v_rows
        FROM (
            SELECT
                s.id_struk,
                s.tenant_id,
                s.branch_id,
                s.tanggal,
                s.jam,
                s.kasir,
                s.metode_bayar,
                s.status_bayar,
                COALESCE(s.subtotal, s.total_tagihan) AS subtotal,
                COALESCE(s.diskon, 0) AS diskon,
                COALESCE(s.pajak, 0) AS pajak,
                COALESCE(s.biaya_inap, 0) AS biaya_inap,
                s.total_tagihan,
                s.nominal_cash,
                s.nominal_qris,
                s.nominal_transfer,
                s.waktu_dibayar,
                s.created_at,
                COALESCE((
                    SELECT JSONB_AGG(JSONB_BUILD_OBJECT(
                        'nama_menu', c.nama_menu,
                        'qty', c.qty,
                        'harga_satuan', c.harga_satuan,
                        'subtotal', c.subtotal
                    ))
                    FROM public.cafe c
                    WHERE c.tenant_id = s.tenant_id AND c.id_struk = s.id_struk
                ), '[]'::jsonb) AS cafe,
                COALESCE((
                    SELECT JSONB_AGG(JSONB_BUILD_OBJECT(
                        'paket', cw.paket,
                        'masked_plat', CASE WHEN LENGTH(COALESCE(cw.plat, '')) >= 4 THEN LEFT(cw.plat, 2) || '***' || RIGHT(cw.plat, 2) ELSE '***' END,
                        'model', cw.model,
                        'ukuran', cw.ukuran,
                        'variant', cw.variant,
                        'harga', cw.harga,
                        'status', cw.status
                    ))
                    FROM public.carwash cw
                    WHERE cw.tenant_id = s.tenant_id AND cw.id_struk = s.id_struk
                ), '[]'::jsonb) AS carwash
            FROM public.struk s
            WHERE s.tenant_id = v_tenant_id
              AND (v_branch_id IS NULL OR s.branch_id = v_branch_id)
              AND (v_from_date IS NULL OR s.tanggal >= v_from_date)
              AND (v_to_date IS NULL OR s.tanggal <= v_to_date)
              AND (v_status IS NULL OR s.status_bayar = v_status)
            ORDER BY s.tanggal DESC, s.jam DESC
            LIMIT v_limit OFFSET v_offset
        ) row_obj;

        RETURN jsonb_build_object(
            'ok', TRUE,
            'status', 200,
            'payload', jsonb_build_object(
                'success', TRUE,
                'resource', 'sales',
                'zero_pii', TRUE,
                'tenant_id', v_tenant_id,
                'branch_id', v_branch_id,
                'pagination', jsonb_build_object('page', v_page, 'limit', v_limit, 'total', v_total),
                'data', v_rows
            )
        );
    END IF;

    -- =========================================================================
    -- 3. CASHFLOW & POCKETS
    -- =========================================================================
    IF v_resource = 'cashflow' THEN
        v_pos := NULLIF(TRIM(COALESCE(v_params->>'pos', '')), '');

        SELECT COUNT(*)
        INTO v_total
        FROM public.cashflow cf
        WHERE cf.tenant_id = v_tenant_id
          AND (v_branch_id IS NULL OR cf.branch_id = v_branch_id)
          AND (v_from_date IS NULL OR cf.tanggal >= v_from_date)
          AND (v_to_date IS NULL OR cf.tanggal <= v_to_date)
          AND (v_pos IS NULL OR cf.pos = v_pos);

        SELECT COALESCE(JSONB_AGG(row_obj), '[]'::jsonb)
        INTO v_rows
        FROM (
            SELECT id, tenant_id, branch_id, id_cashflow, id_sumber, tanggal, keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran, pos, pocket_id, created_at
            FROM public.cashflow cf
            WHERE cf.tenant_id = v_tenant_id
              AND (v_branch_id IS NULL OR cf.branch_id = v_branch_id)
              AND (v_from_date IS NULL OR cf.tanggal >= v_from_date)
              AND (v_to_date IS NULL OR cf.tanggal <= v_to_date)
              AND (v_pos IS NULL OR cf.pos = v_pos)
            ORDER BY cf.tanggal DESC, cf.created_at DESC
            LIMIT v_limit OFFSET v_offset
        ) row_obj;

        SELECT COALESCE(JSONB_AGG(p), '[]'::jsonb)
        INTO v_pockets
        FROM (
            SELECT id, tenant_id, branch_id, pos, label, tipe, opening_balance, total_in, total_out, current_balance, tx_count, balance_source
            FROM public.v_pocket_balances
            WHERE tenant_id = v_tenant_id
              AND (v_branch_id IS NULL OR branch_id = v_branch_id)
            ORDER BY pos
        ) p;

        RETURN jsonb_build_object(
            'ok', TRUE,
            'status', 200,
            'payload', jsonb_build_object(
                'success', TRUE,
                'resource', 'cashflow',
                'tenant_id', v_tenant_id,
                'branch_id', v_branch_id,
                'pagination', jsonb_build_object('page', v_page, 'limit', v_limit, 'total', v_total),
                'pockets', v_pockets,
                'data', v_rows
            )
        );
    END IF;

    -- =========================================================================
    -- 4. INVENTORY (Real columns id_barang/id_bahan_baku + SQL low_stock filter)
    -- =========================================================================
    IF v_resource = 'inventory' THEN
        v_search := NULLIF(TRIM(COALESCE(v_params->>'search', '')), '');
        v_low_stock := LOWER(COALESCE(v_params->>'low_stock', 'false')) IN ('true', '1', 'yes');

        SELECT COUNT(*)
        INTO v_total
        FROM public.stok_barang sb
        WHERE sb.tenant_id = v_tenant_id
          AND (v_branch_id IS NULL OR sb.branch_id = v_branch_id)
          AND (v_search IS NULL OR sb.nama_produk ILIKE '%' || v_search || '%')
          AND (NOT v_low_stock OR COALESCE(sb.stok, 0) <= COALESCE(sb.min_stok, 0));

        SELECT COALESCE(JSONB_AGG(row_obj), '[]'::jsonb)
        INTO v_rows
        FROM (
            SELECT id, tenant_id, branch_id, id_barang, id_bahan_baku, nama_produk, gudang, kategori, satuan, stok, min_stok, harga_satuan, is_active, updated_at
            FROM public.stok_barang sb
            WHERE sb.tenant_id = v_tenant_id
              AND (v_branch_id IS NULL OR sb.branch_id = v_branch_id)
              AND (v_search IS NULL OR sb.nama_produk ILIKE '%' || v_search || '%')
              AND (NOT v_low_stock OR COALESCE(sb.stok, 0) <= COALESCE(sb.min_stok, 0))
            ORDER BY sb.nama_produk ASC
            LIMIT v_limit OFFSET v_offset
        ) row_obj;

        RETURN jsonb_build_object(
            'ok', TRUE,
            'status', 200,
            'payload', jsonb_build_object(
                'success', TRUE,
                'resource', 'inventory',
                'tenant_id', v_tenant_id,
                'branch_id', v_branch_id,
                'pagination', jsonb_build_object('page', v_page, 'limit', v_limit, 'total', v_total),
                'data', v_rows
            )
        );
    END IF;

    -- =========================================================================
    -- 5. SHIFTS (cashier_shift_closings)
    -- =========================================================================
    IF v_resource = 'shifts' THEN
        SELECT COUNT(*)
        INTO v_total
        FROM public.cashier_shift_closings cs
        WHERE cs.tenant_id = v_tenant_id
          AND (v_branch_id IS NULL OR cs.branch_id = v_branch_id)
          AND (v_from_date IS NULL OR cs.tanggal >= v_from_date)
          AND (v_to_date IS NULL OR cs.tanggal <= v_to_date);

        SELECT COALESCE(JSONB_AGG(row_obj), '[]'::jsonb)
        INTO v_rows
        FROM (
            SELECT id, tenant_id, branch_id, tanggal, kasir, modal_awal, penjualan_tunai, penjualan_digital, pengeluaran_kasir, tukar_uang_keluar, ekspektasi_kas, kas_fisik, selisih, catatan, closed_at, created_at
            FROM public.cashier_shift_closings cs
            WHERE cs.tenant_id = v_tenant_id
              AND (v_branch_id IS NULL OR cs.branch_id = v_branch_id)
              AND (v_from_date IS NULL OR cs.tanggal >= v_from_date)
              AND (v_to_date IS NULL OR cs.tanggal <= v_to_date)
            ORDER BY cs.tanggal DESC, cs.closed_at DESC
            LIMIT v_limit OFFSET v_offset
        ) row_obj;

        RETURN jsonb_build_object(
            'ok', TRUE,
            'status', 200,
            'payload', jsonb_build_object(
                'success', TRUE,
                'resource', 'shifts',
                'tenant_id', v_tenant_id,
                'branch_id', v_branch_id,
                'pagination', jsonb_build_object('page', v_page, 'limit', v_limit, 'total', v_total),
                'data', v_rows
            )
        );
    END IF;

    -- =========================================================================
    -- 6. CUSTOMERS (Zero-PII Segmented Loyalty Summary)
    -- =========================================================================
    IF v_resource = 'customers' THEN
        v_search := NULLIF(TRIM(COALESCE(v_params->>'search', '')), '');

        SELECT COUNT(*)
        INTO v_total
        FROM public.crm_customers c
        WHERE c.tenant_id = v_tenant_id
          AND (v_search IS NULL OR c.model_kendaraan ILIKE '%' || v_search || '%');

        SELECT COALESCE(JSONB_AGG(row_obj), '[]'::jsonb)
        INTO v_rows
        FROM (
            SELECT
                'CUST-' || SUBSTR(ENCODE(pg_catalog.sha256(pg_catalog.convert_to(c.tenant_id::text || ':' || UPPER(c.plat), 'UTF8')), 'hex'), 1, 10) AS customer_ref,
                CASE WHEN LENGTH(COALESCE(c.plat, '')) >= 4 THEN LEFT(c.plat, 2) || '***' || RIGHT(c.plat, 2) ELSE '***' END AS masked_plat,
                c.model_kendaraan,
                COALESCE(agg.visit_count, 0) AS visit_count,
                COALESCE(agg.total_spend, 0) AS total_spend,
                agg.last_visit_date,
                CASE
                    WHEN COALESCE(agg.visit_count, 0) >= 5 THEN 'VIP'
                    WHEN agg.last_visit_date IS NOT NULL AND agg.last_visit_date < ((NOW() AT TIME ZONE 'Asia/Jakarta')::DATE - 45) THEN 'CHURN_RISK'
                    WHEN COALESCE(agg.visit_count, 0) >= 2 THEN 'REGULER'
                    ELSE 'BARU'
                END AS segment
            FROM public.crm_customers c
            LEFT JOIN LATERAL (
                SELECT
                    COUNT(*)::BIGINT AS visit_count,
                    ROUND(SUM(COALESCE(cw.harga, 0)), 2) AS total_spend,
                    MAX(cw.tanggal) AS last_visit_date
                FROM public.carwash cw
                WHERE cw.tenant_id = c.tenant_id
                  AND UPPER(REPLACE(cw.plat, ' ', '')) = UPPER(REPLACE(c.plat, ' ', ''))
                  AND UPPER(COALESCE(cw.status, '')) NOT IN ('BATAL', 'CANCELLED')
            ) agg ON TRUE
            WHERE c.tenant_id = v_tenant_id
              AND (v_search IS NULL OR c.model_kendaraan ILIKE '%' || v_search || '%')
            ORDER BY COALESCE(agg.visit_count, 0) DESC, c.updated_at DESC
            LIMIT v_limit OFFSET v_offset
        ) row_obj;

        RETURN jsonb_build_object(
            'ok', TRUE,
            'status', 200,
            'payload', jsonb_build_object(
                'success', TRUE,
                'resource', 'customers',
                'zero_pii', TRUE,
                'tenant_id', v_tenant_id,
                'branch_id', v_branch_id,
                'pagination', jsonb_build_object('page', v_page, 'limit', v_limit, 'total', v_total),
                'data', v_rows
            )
        );
    END IF;

    RETURN jsonb_build_object('ok', FALSE, 'status', 404, 'error', 'NOT_FOUND');
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_api_query_tenant_data(TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_api_query_tenant_data(TEXT, TEXT, JSONB) TO service_role;

COMMIT;
