-- ==============================================================================
-- BATCH 2: P0 POS CHECKOUT, LOYALTY, VOID, SHIFT CLOSING & EXCHANGE FIXES
-- ==============================================================================
-- Fixes:
-- 1. Ensure carwash operational columns exist on public.carwash
-- 2. fn_execute_checkout:
--    - Branch fallback for tenant-wide managers (Super Admin / Owner / Admin Pusat)
--    - Reject Batal re-checkout, idempotent Pending replay, safe Pending edit
--      (restores stock and deletes old barang_keluar/cafe/carwash before re-insert)
--    - WIB default date/time, separate diskon_cafe / diskon_carwash, cap diskon <= subtotal
--    - Named args to redeem_customer_reward + non-doubling loyalty discount
--    - Guard overpaid SPLIT digital allocation to prevent GL imbalance
--    - Populate waktu_dibayar when settled; update ON CONFLICT fields
--    - Deduct Carwash BOM recipes (resep.carwash_package_id)
--    - Preserve per-item cafe catatan and carwash operational columns
-- 3. fn_settle_pending_bill:
--    - Branch fallback for tenant-wide managers
--    - Reject overpaid SPLIT allocation (ABS(sum - total) > 0.01)
--    - Use Asia/Jakarta WIB date instead of UTC CURRENT_DATE
-- 4. fn_void_or_cancel_receipt:
--    - Delete voided barang_keluar rows after restoring stok_barang
--    - Reverse crm_loyalty_logs and customer_reward_claims for voided receipt
--    - Use Asia/Jakarta WIB date instead of UTC CURRENT_DATE
-- 5. fn_close_cashier_shift & fn_get_cashier_shift_preview:
--    - Use Asia/Jakarta WIB date, validate branch ownership, and use
--      COALESCE((waktu_dibayar AT TIME ZONE 'Asia/Jakarta')::date, tanggal) = v_tanggal
-- 6. fn_record_cashier_money_exchange:
--    - Validate branch ownership, WIB default date, credit Bank pocket with LEAST(v_cash_out, v_qris_in)
-- 7. pengeluaran_update_policy & pengeluaran_delete_policy:
--    - Use Asia/Jakarta WIB date for Kasir same-day edit/delete
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Ensure Carwash operational columns exist
-- ------------------------------------------------------------------------------
ALTER TABLE public.carwash
    ADD COLUMN IF NOT EXISTS kehadiran VARCHAR(50),
    ADD COLUMN IF NOT EXISTS kondisi_bodi TEXT,
    ADD COLUMN IF NOT EXISTS barang_berharga TEXT,
    ADD COLUMN IF NOT EXISTS status_pengerjaan VARCHAR(50),
    ADD COLUMN IF NOT EXISTS catatan_kendaraan TEXT,
    ADD COLUMN IF NOT EXISTS gaji_pencuci NUMERIC(18, 4) DEFAULT 0.0000;

-- ------------------------------------------------------------------------------
-- 2. Patch fn_execute_checkout
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_execute_checkout(
    p_tenant_id uuid,
    p_branch_id uuid,
    p_struk_payload jsonb,
    p_cafe_items jsonb,
    p_carwash_payload jsonb DEFAULT NULL::jsonb
)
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
    v_effective_branch_id UUID;
    v_uang_diterima NUMERIC(15, 2) := 0.00;
    v_tender_total NUMERIC(15, 2) := 0.00;
    v_non_cash NUMERIC(15, 2) := 0.00;
    v_nominal_cash NUMERIC(15, 2) := 0.00;
    v_nominal_qris NUMERIC(15, 2) := 0.00;
    v_nominal_transfer NUMERIC(15, 2) := 0.00;
    v_is_cash BOOLEAN;
    v_id_struk TEXT;
    v_tanggal DATE;
    v_jam TIME;
    v_status_bayar TEXT;
    v_nominal_bayar NUMERIC(15, 2) := 0.00;
    v_kembalian NUMERIC(15, 2) := 0.00;
    v_metode_bayar TEXT;
    v_kasir TEXT;
    v_customer TEXT;
    v_catatan TEXT;
    v_diskon NUMERIC(15, 2) := 0.00;
    v_diskon_cafe NUMERIC(15, 2) := 0.00;
    v_diskon_carwash NUMERIC(15, 2) := 0.00;
    v_pajak NUMERIC(15, 2) := 0.00;
    v_subtotal_kotor NUMERIC(15, 2) := 0.00;
    v_total_cafe NUMERIC(15, 2) := 0.00;
    v_total_carwash NUMERIC(15, 2) := 0.00;
    v_total_tagihan NUMERIC(15, 2) := 0.00;
    v_total_cogs NUMERIC(15, 2) := 0.00;
    v_redeem_loyalty BOOLEAN := FALSE;
    v_cw_plat TEXT := '';
    v_redeem_res JSONB := NULL;

    v_existing_struk RECORD;
    v_bk_old RECORD;
    v_item JSONB;
    v_nama_menu TEXT;
    v_qty_menu NUMERIC(15, 4);
    v_harga_menu NUMERIC(15, 2);
    v_menu_id UUID;
    v_resolved_menu_id UUID;
    v_stok_barang_id UUID;
    v_raw_uuid TEXT;
    v_menu_record RECORD;

    v_resep_record RECORD;
    v_stock_record RECORD;
    v_needed NUMERIC(15, 4);
    v_item_cogs NUMERIC(15, 2);

    v_cw_record RECORD;
    v_cw_package_id UUID := NULL;
    v_cw_paket TEXT;
    v_cw_ukuran TEXT;
    v_cw_variant TEXT;
    v_cw_harga NUMERIC(15, 2);
    v_base_cw_price NUMERIC(15, 2);
    v_catalog_cw_price NUMERIC(15, 2);
    v_anggota_1_name TEXT;
    v_anggota_2_name TEXT;
    v_anggota_1_id UUID;
    v_anggota_2_id UUID;

    v_current_hash TEXT;
    v_advisory_key BIGINT;

    v_journal_id UUID;
    v_coa_kas UUID;
    v_coa_bank UUID;
    v_coa_inv UUID;
    v_coa_rev_cw UUID;
    v_coa_rev_cafe UUID;
    v_coa_cogs UUID;
    v_coa_tax UUID;
    v_net_cw NUMERIC(15, 2) := 0.00;
    v_net_cafe NUMERIC(15, 2) := 0.00;
    v_pos TEXT;
    v_waktu_dibayar TIMESTAMPTZ := NULL;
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
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Akses transaksi lintas tenant ditolak.' USING ERRCODE = '42501';
    END IF;
    IF v_caller_role NOT IN ('super admin', 'owner', 'admin pusat', 'admin', 'kasir') OR v_caller_role IS NULL THEN
        RAISE EXCEPTION 'FORBIDDEN: Peran pengguna tidak diizinkan melakukan checkout.' USING ERRCODE = '42501';
    END IF;

    PERFORM public.fn_assert_active_tenant_license(p_tenant_id);

    v_effective_branch_id := COALESCE(p_branch_id, v_caller_branch);
    IF v_effective_branch_id IS NULL AND v_caller_role IN ('super admin', 'owner', 'admin pusat') THEN
        SELECT id INTO v_effective_branch_id
        FROM public.branches
        WHERE tenant_id = p_tenant_id AND is_active IS TRUE
        ORDER BY is_main DESC NULLS LAST, created_at ASC
        LIMIT 1;
    END IF;

    IF v_effective_branch_id IS NULL OR
       (v_caller_role IN ('kasir', 'admin') AND v_caller_branch IS NOT NULL AND v_effective_branch_id IS DISTINCT FROM v_caller_branch) THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Cabang transaksi tidak diizinkan.' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.branches
                   WHERE id = v_effective_branch_id AND tenant_id = p_tenant_id AND is_active IS TRUE) THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Cabang aktif dalam tenant diperlukan.' USING ERRCODE = '42501';
    END IF;
    IF p_struk_payload IS NULL OR jsonb_typeof(p_struk_payload) <> 'object' THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD: Header transaksi wajib berupa object.';
    END IF;

    v_id_struk := TRIM(COALESCE(p_struk_payload->>'id_struk', p_struk_payload->>'nomor_struk', p_struk_payload->>'no_struk', ''));
    IF v_id_struk = '' THEN
        v_id_struk := 'STRUK-' || to_char(NOW() AT TIME ZONE 'Asia/Jakarta', 'YYYYMMDD-HH24MISS') || '-' || upper(substr(md5(random()::text), 1, 4));
    END IF;

    v_advisory_key := ('x' || substr(md5(p_tenant_id::text || ':' || v_id_struk), 1, 15))::bit(64)::bigint;
    PERFORM pg_advisory_xact_lock(v_advisory_key);

    v_current_hash := md5(
        COALESCE(p_struk_payload::text, '') || '|' ||
        COALESCE(p_cafe_items::text, '') || '|' ||
        COALESCE(p_carwash_payload::text, '')
    );

    SELECT id, tenant_id, branch_id, id_struk, status_bayar, payload_hash, total_tagihan, nominal_bayar, uang_diterima, kembalian, total_cogs
    INTO v_existing_struk
    FROM public.struk
    WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;

    IF FOUND THEN
        IF v_existing_struk.branch_id IS DISTINCT FROM v_effective_branch_id THEN
            RAISE EXCEPTION 'BRANCH_FORBIDDEN: Transaksi berasal dari cabang berbeda.' USING ERRCODE = '42501';
        END IF;

        IF UPPER(TRIM(COALESCE(v_existing_struk.status_bayar, ''))) = 'BATAL' THEN
            RAISE EXCEPTION 'BILL_CANCELLED: Struk "%" sudah dibatalkan dan tidak dapat diproses ulang.', v_id_struk USING ERRCODE = '42501';
        END IF;

        IF v_existing_struk.status_bayar IN ('Selesai', 'Paid', 'Lunas') THEN
            IF v_existing_struk.payload_hash IS NOT NULL AND v_existing_struk.payload_hash <> v_current_hash THEN
                RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Struk "%" telah diselesaikan dengan payload transaksi yang berbeda.', v_id_struk;
            END IF;

            RETURN jsonb_build_object(
                'success', TRUE,
                'status', 'ALREADY_COMPLETED',
                'id_struk', v_id_struk,
                'total_tagihan', v_existing_struk.total_tagihan,
                'nominal_bayar', v_existing_struk.nominal_bayar,
                'uang_diterima', v_existing_struk.uang_diterima,
                'kembalian', v_existing_struk.kembalian,
                'total_cogs', COALESCE(v_existing_struk.total_cogs, 0.00),
                'was_replayed', TRUE,
                'message', 'Transaksi sudah berstatus selesai, mutasi tidak diulang.'
            );
        END IF;

        IF UPPER(TRIM(COALESCE(v_existing_struk.status_bayar, ''))) = 'PENDING' THEN
            IF v_existing_struk.payload_hash IS NOT NULL AND v_existing_struk.payload_hash = v_current_hash THEN
                RETURN jsonb_build_object(
                    'success', TRUE,
                    'status', 'ALREADY_PENDING',
                    'id_struk', v_id_struk,
                    'total_tagihan', v_existing_struk.total_tagihan,
                    'nominal_bayar', v_existing_struk.nominal_bayar,
                    'uang_diterima', v_existing_struk.uang_diterima,
                    'kembalian', v_existing_struk.kembalian,
                    'total_cogs', COALESCE(v_existing_struk.total_cogs, 0.00),
                    'was_replayed', TRUE,
                    'message', 'Order Pending sudah tercatat dengan payload yang sama.'
                );
            END IF;

            -- Editing Pending receipt: restore previous stock deduction & remove prior child rows cleanly before re-inserting
            FOR v_bk_old IN
                SELECT id_bahan_baku, jumlah_keluar
                FROM public.barang_keluar
                WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk
            LOOP
                IF v_bk_old.id_bahan_baku IS NOT NULL AND COALESCE(v_bk_old.jumlah_keluar, 0) > 0 THEN
                    UPDATE public.stok_barang
                    SET stok = COALESCE(stok, 0) + v_bk_old.jumlah_keluar,
                        stok_akhir = COALESCE(stok_akhir, stok, 0) + v_bk_old.jumlah_keluar,
                        updated_at = NOW()
                    WHERE id = v_bk_old.id_bahan_baku AND tenant_id = p_tenant_id;
                END IF;
            END LOOP;

            DELETE FROM public.barang_keluar WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;
            DELETE FROM public.cafe WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;
            DELETE FROM public.carwash WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;
        END IF;
    END IF;

    v_tanggal := COALESCE(NULLIF(p_struk_payload->>'tanggal', '')::date, (NOW() AT TIME ZONE 'Asia/Jakarta')::date);
    v_jam := COALESCE(NULLIF(p_struk_payload->>'jam', '')::time, (NOW() AT TIME ZONE 'Asia/Jakarta')::time);
    v_status_bayar := COALESCE(NULLIF(p_struk_payload->>'status_bayar', ''), 'Selesai');
    v_diskon_cafe := COALESCE(NULLIF(p_struk_payload->>'diskon_cafe', '')::numeric, 0.00);
    v_diskon_carwash := COALESCE(NULLIF(p_struk_payload->>'diskon_carwash', '')::numeric, 0.00);
    v_diskon := COALESCE(NULLIF(p_struk_payload->>'diskon', '')::numeric, v_diskon_cafe + v_diskon_carwash);
    v_pajak := COALESCE(NULLIF(p_struk_payload->>'pajak', '')::numeric, 0.00);
    v_nominal_bayar := COALESCE(NULLIF(p_struk_payload->>'nominal_bayar', '')::numeric, 0.00);
    v_metode_bayar := UPPER(TRIM(COALESCE(NULLIF(p_struk_payload->>'metode_bayar', ''), 'CASH')));
    v_kasir := COALESCE(NULLIF(p_struk_payload->>'kasir', ''), 'Kasir');
    v_customer := COALESCE(NULLIF(p_struk_payload->>'nama_pelanggan', ''), 'Pelanggan Umum');
    v_catatan := COALESCE(p_struk_payload->>'catatan', '');
    v_redeem_loyalty := COALESCE((p_struk_payload->>'redeem_loyalty')::boolean, FALSE);

    IF v_diskon < 0.00 OR v_diskon_cafe < 0.00 OR v_diskon_carwash < 0.00 THEN
        RAISE EXCEPTION 'INVALID_DISCOUNT: Diskon tidak boleh negatif.';
    END IF;

    IF p_cafe_items IS NOT NULL AND jsonb_array_length(p_cafe_items) > 0 THEN
        FOR v_item IN SELECT * FROM jsonb_array_elements(p_cafe_items)
        LOOP
            v_nama_menu := TRIM(COALESCE(v_item->>'nama_menu', ''));
            v_qty_menu := COALESCE(NULLIF(v_item->>'qty', '')::numeric, 1.00);
            v_harga_menu := COALESCE(
                NULLIF(v_item->>'harga_satuan', '')::numeric,
                NULLIF(v_item->>'harga', '')::numeric,
                0.00
            );

            v_raw_uuid := TRIM(COALESCE(v_item->>'menu_id', v_item->>'id_menu', ''));
            v_menu_id := CASE WHEN v_raw_uuid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                              THEN v_raw_uuid::uuid ELSE NULL END;

            IF v_nama_menu = '' OR v_qty_menu <= 0 THEN
                RAISE EXCEPTION 'INVALID_ITEM: Nama menu dan kuantitas wajib valid.';
            END IF;

            IF v_menu_id IS NOT NULL THEN
                SELECT harga INTO v_menu_record
                FROM public.daftar_harga_menu
                WHERE tenant_id = p_tenant_id AND id = v_menu_id
                LIMIT 1;
            END IF;

            IF v_menu_id IS NULL OR NOT FOUND THEN
                SELECT harga INTO v_menu_record
                FROM public.daftar_harga_menu
                WHERE tenant_id = p_tenant_id
                  AND (LOWER(TRIM(COALESCE(nama_menu, ''))) = LOWER(TRIM(v_nama_menu))
                       OR LOWER(TRIM(COALESCE(daftar_menu, ''))) = LOWER(TRIM(v_nama_menu)))
                ORDER BY updated_at DESC NULLS LAST
                LIMIT 1;
            END IF;

            IF FOUND THEN
                IF v_harga_menu <> v_menu_record.harga THEN
                    RAISE EXCEPTION 'PRICE_TAMPERING_DETECTED: Harga menu "%" tidak sesuai katalog (Katalog: %, Dikirim: %).',
                        v_nama_menu, v_menu_record.harga, v_harga_menu;
                END IF;
            ELSE
                IF v_harga_menu < 0.00 THEN
                    RAISE EXCEPTION 'INVALID_PRICE: Harga menu tidak boleh negatif.';
                END IF;
            END IF;

            v_total_cafe := v_total_cafe + (v_harga_menu * v_qty_menu);
        END LOOP;
    END IF;

    IF p_carwash_payload IS NOT NULL AND p_carwash_payload <> '{}'::jsonb THEN
        v_raw_uuid := TRIM(COALESCE(p_carwash_payload->>'carwash_package_id', ''));
        v_cw_package_id := CASE WHEN v_raw_uuid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                THEN v_raw_uuid::uuid ELSE NULL END;
        v_cw_paket := TRIM(COALESCE(p_carwash_payload->>'paket', ''));
        v_cw_plat := TRIM(COALESCE(p_carwash_payload->>'plat', p_carwash_payload->>'plat_nomor', ''));
        v_cw_ukuran := COALESCE(NULLIF(TRIM(p_carwash_payload->>'ukuran'), ''), 'Medium');
        v_cw_variant := COALESCE(NULLIF(TRIM(p_carwash_payload->>'variant'), ''), 'Regular');
        v_cw_harga := COALESCE(
            NULLIF(p_carwash_payload->>'harga', '')::numeric,
            NULLIF(p_carwash_payload->>'tarif', '')::numeric,
            0.00
        );

        IF v_cw_paket <> '' THEN
            SELECT id, price, tarif, tarif_matrix INTO v_cw_record
            FROM public.carwash_packages
            WHERE tenant_id = p_tenant_id
              AND (LOWER(TRIM(COALESCE(nama_paket, ''))) = LOWER(TRIM(v_cw_paket))
                   OR LOWER(TRIM(COALESCE(name, ''))) = LOWER(TRIM(v_cw_paket)))
            LIMIT 1;

            IF FOUND THEN
                v_cw_package_id := COALESCE(v_cw_package_id, v_cw_record.id);
                IF LOWER(v_cw_ukuran) <> 'custom' THEN
                    v_base_cw_price := COALESCE(v_cw_record.tarif, v_cw_record.price);
                    IF v_cw_record.tarif_matrix IS NOT NULL AND jsonb_typeof(v_cw_record.tarif_matrix) = 'object' THEN
                        v_catalog_cw_price := COALESCE(
                            NULLIF(v_cw_record.tarif_matrix->v_cw_ukuran->>v_cw_variant, '')::numeric,
                            NULLIF(v_cw_record.tarif_matrix->v_cw_ukuran->>'Regular', '')::numeric,
                            NULLIF(v_cw_record.tarif_matrix->'Large'->>v_cw_variant, '')::numeric,
                            NULLIF(v_cw_record.tarif_matrix->'Large'->>'Regular', '')::numeric,
                            v_base_cw_price
                        );
                    ELSE
                        v_catalog_cw_price := v_base_cw_price;
                    END IF;

                    IF v_catalog_cw_price IS NOT NULL AND v_catalog_cw_price > 0.00
                       AND v_cw_harga <> v_catalog_cw_price
                       AND v_cw_harga <> COALESCE(v_base_cw_price, -1.00) THEN
                        RAISE EXCEPTION 'PRICE_TAMPERING_DETECTED: Harga paket carwash "%" tidak sesuai katalog (Katalog: %, Dikirim: %).',
                            v_cw_paket, v_catalog_cw_price, v_cw_harga;
                    END IF;
                END IF;
            END IF;
        END IF;

        IF v_cw_harga < 0.00 THEN
            RAISE EXCEPTION 'INVALID_PRICE: Tarif carwash tidak boleh negatif.';
        END IF;

        v_total_carwash := v_cw_harga;
    END IF;

    IF v_redeem_loyalty THEN
        IF v_cw_plat = '' OR v_total_carwash <= 0 THEN
            RAISE EXCEPTION 'LOYALTY_REWARD_UNAVAILABLE: Klaim hadiah loyalty memerlukan transaksi layanan cuci kendaraan.';
        END IF;

        v_redeem_res := public.redeem_customer_reward(
            p_tenant_id => p_tenant_id,
            p_plat => v_cw_plat,
            p_reward_title => NULL,
            p_notes => 'Klaim hadiah loyalty saat checkout POS (' || v_id_struk || ')',
            p_nama_pelanggan => v_customer,
            p_reward_type => 'FREE_WASH',
            p_id_struk => v_id_struk,
            p_request_key => v_id_struk
        );

        -- Idempotent carwash free-wash discount (never doubles even if frontend already included it in struk_payload.diskon)
        v_diskon_carwash := v_total_carwash;
        v_diskon := v_diskon_cafe + v_diskon_carwash;
    ELSIF v_diskon_cafe = 0.00 AND v_diskon_carwash = 0.00 AND v_diskon > 0.00 THEN
        v_diskon_cafe := v_diskon;
    END IF;

    v_subtotal_kotor := v_total_cafe + v_total_carwash;
    v_diskon := LEAST(v_diskon, v_subtotal_kotor);
    v_total_tagihan := GREATEST(0.00, v_subtotal_kotor - v_diskon + v_pajak);

    v_is_cash := v_metode_bayar IN ('CASH', 'TUNAI', 'SPLIT');
    v_nominal_qris := CASE WHEN v_metode_bayar IN ('SPLIT', 'QRIS') THEN
        COALESCE(NULLIF(p_struk_payload->>'nominal_qris', '')::numeric, 0.00) ELSE 0.00 END;
    v_nominal_transfer := CASE WHEN v_metode_bayar IN ('SPLIT', 'TRANSFER') THEN
        COALESCE(NULLIF(p_struk_payload->>'nominal_transfer', '')::numeric, 0.00) ELSE 0.00 END;

    IF v_metode_bayar = 'QRIS' AND v_nominal_qris = 0.00 THEN
        v_nominal_qris := v_total_tagihan;
    ELSIF v_metode_bayar = 'TRANSFER' AND v_nominal_transfer = 0.00 THEN
        v_nominal_transfer := v_total_tagihan;
    END IF;

    v_non_cash := CASE WHEN v_metode_bayar = 'SPLIT' THEN (v_nominal_qris + v_nominal_transfer) ELSE 0.00 END;
    v_uang_diterima := COALESCE(
        NULLIF(p_struk_payload->>'uang_diterima', '')::numeric,
        CASE WHEN v_metode_bayar = 'SPLIT' THEN COALESCE(NULLIF(p_struk_payload->>'nominal_cash', '')::numeric, v_nominal_bayar - v_non_cash) ELSE v_nominal_bayar END
    );

    IF v_uang_diterima = 'NaN'::numeric OR v_non_cash = 'NaN'::numeric OR
       v_uang_diterima < 0 OR v_non_cash < 0 THEN
        RAISE EXCEPTION 'INVALID_PAYMENT: Nominal pembayaran wajib valid dan tidak negatif.';
    END IF;

    v_tender_total := v_uang_diterima + v_non_cash;

    IF v_status_bayar IN ('Selesai', 'Paid', 'Lunas') THEN
        IF v_tender_total < v_total_tagihan THEN
            RAISE EXCEPTION 'PAYMENT_UNDERPAID: Pembayaran kurang dari tagihan.';
        END IF;
        IF v_metode_bayar = 'SPLIT' AND v_non_cash > v_total_tagihan THEN
            RAISE EXCEPTION 'INVALID_PAYMENT: Nominal pembayaran digital split melebihi total tagihan.';
        END IF;
        IF NOT v_is_cash AND v_tender_total <> v_total_tagihan THEN
            RAISE EXCEPTION 'INVALID_PAYMENT: Pembayaran non-tunai harus sesuai tagihan.';
        END IF;
        v_nominal_bayar := v_total_tagihan;
        v_kembalian := CASE WHEN v_is_cash THEN v_tender_total - v_total_tagihan ELSE 0.00 END;

        IF v_metode_bayar = 'SPLIT' THEN
            v_nominal_cash := GREATEST(0.00, v_total_tagihan - v_non_cash);
        ELSIF v_is_cash THEN
            v_nominal_cash := v_total_tagihan;
        ELSE
            v_nominal_cash := 0.00;
        END IF;
    ELSE
        v_nominal_bayar := LEAST(v_tender_total, v_total_tagihan);
        v_kembalian := 0.00;
        v_nominal_cash := 0.00;
    END IF;

    v_waktu_dibayar := CASE WHEN UPPER(TRIM(v_status_bayar)) IN ('SELESAI', 'PAID', 'LUNAS') THEN NOW() ELSE NULL END;

    INSERT INTO public.struk (
        id, tenant_id, branch_id, id_struk, tanggal, jam, kasir,
        nama_pelanggan, catatan, status_bayar, status_pembayaran,
        subtotal, diskon, diskon_cafe, diskon_carwash,
        pajak, nominal_bayar, bayar, uang_diterima, kembalian,
        nominal_cash, nominal_qris, nominal_transfer,
        metode_bayar, metode_pembayaran, total_tagihan, total, payload_hash,
        waktu_dibayar, created_at, waktu_dibuat, updated_at
    ) VALUES (
        gen_random_uuid(), p_tenant_id, v_effective_branch_id, v_id_struk, v_tanggal, v_jam, v_kasir,
        v_customer, v_catatan, v_status_bayar, v_status_bayar,
        v_subtotal_kotor, v_diskon, v_diskon_cafe, v_diskon_carwash,
        v_pajak, v_nominal_bayar, v_nominal_bayar, v_uang_diterima, v_kembalian,
        v_nominal_cash, v_nominal_qris, v_nominal_transfer,
        v_metode_bayar, v_metode_bayar, v_total_tagihan, v_total_tagihan, v_current_hash,
        v_waktu_dibayar, NOW(), NOW(), NOW()
    )
    ON CONFLICT (tenant_id, id_struk) DO UPDATE SET
        kasir = EXCLUDED.kasir,
        nama_pelanggan = EXCLUDED.nama_pelanggan,
        catatan = EXCLUDED.catatan,
        status_bayar = EXCLUDED.status_bayar,
        status_pembayaran = EXCLUDED.status_pembayaran,
        subtotal = EXCLUDED.subtotal,
        diskon = EXCLUDED.diskon,
        diskon_cafe = EXCLUDED.diskon_cafe,
        diskon_carwash = EXCLUDED.diskon_carwash,
        metode_bayar = EXCLUDED.metode_bayar,
        metode_pembayaran = EXCLUDED.metode_pembayaran,
        nominal_bayar = EXCLUDED.nominal_bayar,
        bayar = EXCLUDED.bayar,
        uang_diterima = EXCLUDED.uang_diterima,
        kembalian = EXCLUDED.kembalian,
        nominal_cash = EXCLUDED.nominal_cash,
        nominal_qris = EXCLUDED.nominal_qris,
        nominal_transfer = EXCLUDED.nominal_transfer,
        pajak = EXCLUDED.pajak,
        total_tagihan = EXCLUDED.total_tagihan,
        total = EXCLUDED.total,
        payload_hash = EXCLUDED.payload_hash,
        waktu_dibayar = COALESCE(EXCLUDED.waktu_dibayar, public.struk.waktu_dibayar),
        updated_at = NOW();

    IF p_cafe_items IS NOT NULL AND jsonb_array_length(p_cafe_items) > 0 THEN
        FOR v_item IN SELECT * FROM jsonb_array_elements(p_cafe_items)
        LOOP
            v_nama_menu := TRIM(COALESCE(v_item->>'nama_menu', ''));
            v_qty_menu := COALESCE(NULLIF(v_item->>'qty', '')::numeric, 1.00);

            v_raw_uuid := TRIM(COALESCE(v_item->>'menu_id', v_item->>'id_menu', ''));
            v_menu_id := CASE WHEN v_raw_uuid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                              THEN v_raw_uuid::uuid ELSE NULL END;

            v_raw_uuid := TRIM(COALESCE(v_item->>'stok_barang_id', ''));
            v_stok_barang_id := CASE WHEN v_raw_uuid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                     THEN v_raw_uuid::uuid ELSE NULL END;

            v_resolved_menu_id := v_menu_id;
            IF v_resolved_menu_id IS NULL AND v_stok_barang_id IS NULL THEN
                SELECT id INTO v_resolved_menu_id
                FROM public.daftar_harga_menu
                WHERE tenant_id = p_tenant_id
                  AND (LOWER(TRIM(COALESCE(nama_menu, ''))) = LOWER(TRIM(v_nama_menu))
                       OR LOWER(TRIM(COALESCE(daftar_menu, ''))) = LOWER(TRIM(v_nama_menu)))
                ORDER BY updated_at DESC NULLS LAST, id ASC
                LIMIT 1;
            END IF;

            FOR v_resep_record IN
                SELECT stok_barang_id, nama_bahan, COALESCE(jumlah_dibutuhkan, jumlah) AS jumlah_per_porsi, satuan
                FROM public.resep
                WHERE tenant_id = p_tenant_id
                  AND (
                      (v_resolved_menu_id IS NOT NULL AND menu_id = v_resolved_menu_id)
                      OR (menu_id IS NULL AND carwash_package_id IS NULL AND LOWER(TRIM(nama_menu)) = LOWER(TRIM(v_nama_menu)))
                  )
            LOOP
                v_needed := v_resep_record.jumlah_per_porsi * v_qty_menu;

                IF v_resep_record.stok_barang_id IS NOT NULL THEN
                    SELECT id, stok, stok_akhir, COALESCE(harga_beli, harga_satuan, 0.00) AS unit_cost
                    INTO v_stock_record
                    FROM public.stok_barang
                    WHERE tenant_id = p_tenant_id
                      AND (
                          id = v_resep_record.stok_barang_id
                          OR (
                              branch_id = v_effective_branch_id
                              AND id_bahan_baku IS NOT NULL
                              AND id_bahan_baku = (
                                  SELECT s_ref.id_bahan_baku
                                  FROM public.stok_barang s_ref
                                  WHERE s_ref.id = v_resep_record.stok_barang_id
                                    AND s_ref.tenant_id = p_tenant_id
                                  LIMIT 1
                              )
                          )
                      )
                    ORDER BY (branch_id = v_effective_branch_id) DESC NULLS LAST,
                             (id = v_resep_record.stok_barang_id) DESC
                    LIMIT 1
                    FOR UPDATE;
                ELSE
                    SELECT id, stok, stok_akhir, COALESCE(harga_beli, harga_satuan, 0.00) AS unit_cost
                    INTO v_stock_record
                    FROM public.stok_barang
                    WHERE tenant_id = p_tenant_id
                      AND (branch_id = v_effective_branch_id OR branch_id IS NULL)
                      AND (LOWER(TRIM(COALESCE(nama_produk, ''))) = LOWER(TRIM(v_resep_record.nama_bahan))
                           OR LOWER(TRIM(COALESCE(nama_barang, ''))) = LOWER(TRIM(v_resep_record.nama_bahan)))
                    ORDER BY (branch_id = v_effective_branch_id) DESC NULLS LAST, id
                    LIMIT 1
                    FOR UPDATE;
                END IF;

                IF FOUND THEN
                    IF v_stock_record.stok < v_needed THEN
                        RAISE EXCEPTION 'INSUFFICIENT_STOCK: Stok bahan "%" tidak mencukupi (Tersedia: %, Dibutuhkan: %).',
                            v_resep_record.nama_bahan, v_stock_record.stok, v_needed;
                    END IF;

                    UPDATE public.stok_barang
                    SET stok = stok - v_needed,
                        stok_akhir = COALESCE(stok_akhir, stok) - v_needed,
                        updated_at = NOW()
                    WHERE id = v_stock_record.id AND tenant_id = p_tenant_id;

                    v_item_cogs := ROUND(v_needed * v_stock_record.unit_cost, 2);

                    INSERT INTO public.barang_keluar (
                        id, tenant_id, branch_id, id_barang, id_bahan_baku, id_struk,
                        nama_barang, nama_produk, nama_bahan_baku,
                        jumlah_keluar, biaya_satuan, total_biaya,
                        tanggal, keterangan, alasan, created_at
                    ) VALUES (
                        gen_random_uuid(), p_tenant_id, v_effective_branch_id, v_stock_record.id::text, v_stock_record.id, v_id_struk,
                        v_resep_record.nama_bahan, v_resep_record.nama_bahan, v_resep_record.nama_bahan,
                        v_needed, v_stock_record.unit_cost, v_item_cogs,
                        v_tanggal, 'BOM Pemakaian POS Struk: ' || v_id_struk, 'POS_SALE', NOW()
                    );

                    v_total_cogs := v_total_cogs + v_item_cogs;
                END IF;
            END LOOP;

            IF NOT EXISTS (
                SELECT 1 FROM public.resep
                WHERE tenant_id = p_tenant_id
                  AND (
                      (v_resolved_menu_id IS NOT NULL AND menu_id = v_resolved_menu_id)
                      OR (menu_id IS NULL AND carwash_package_id IS NULL AND LOWER(TRIM(nama_menu)) = LOWER(TRIM(v_nama_menu)))
                  )
            ) THEN
                IF v_stok_barang_id IS NOT NULL THEN
                    SELECT id, stok, stok_akhir, COALESCE(harga_beli, harga_satuan, 0.00) AS unit_cost
                    INTO v_stock_record
                    FROM public.stok_barang
                    WHERE tenant_id = p_tenant_id
                      AND id = v_stok_barang_id
                    LIMIT 1
                    FOR UPDATE;
                ELSE
                    SELECT id, stok, stok_akhir, COALESCE(harga_beli, harga_satuan, 0.00) AS unit_cost
                    INTO v_stock_record
                    FROM public.stok_barang
                    WHERE tenant_id = p_tenant_id
                      AND (branch_id = v_effective_branch_id OR branch_id IS NULL)
                      AND (LOWER(TRIM(COALESCE(nama_produk, ''))) = LOWER(TRIM(v_nama_menu))
                           OR LOWER(TRIM(COALESCE(nama_barang, ''))) = LOWER(TRIM(v_nama_menu)))
                    ORDER BY (branch_id = v_effective_branch_id) DESC NULLS LAST, id
                    LIMIT 1
                    FOR UPDATE;
                END IF;

                IF FOUND THEN
                    IF v_stock_record.stok < v_qty_menu THEN
                        RAISE EXCEPTION 'INSUFFICIENT_STOCK: Stok produk "%" tidak mencukupi (Tersedia: %, Dibutuhkan: %).',
                            v_nama_menu, v_stock_record.stok, v_qty_menu;
                    END IF;

                    UPDATE public.stok_barang
                    SET stok = stok - v_qty_menu,
                        stok_akhir = COALESCE(stok_akhir, stok) - v_qty_menu,
                        updated_at = NOW()
                    WHERE id = v_stock_record.id AND tenant_id = p_tenant_id;

                    v_item_cogs := ROUND(v_qty_menu * v_stock_record.unit_cost, 2);

                    INSERT INTO public.barang_keluar (
                        id, tenant_id, branch_id, id_barang, id_bahan_baku, id_struk,
                        nama_barang, nama_produk, nama_bahan_baku,
                        jumlah_keluar, biaya_satuan, total_biaya,
                        tanggal, keterangan, alasan, created_at
                    ) VALUES (
                        gen_random_uuid(), p_tenant_id, v_effective_branch_id, v_stock_record.id::text, v_stock_record.id, v_id_struk,
                        v_nama_menu, v_nama_menu, v_nama_menu,
                        v_qty_menu, v_stock_record.unit_cost, v_item_cogs,
                        v_tanggal, 'Penjualan Langsung POS Struk: ' || v_id_struk, 'POS_SALE', NOW()
                    );

                    v_total_cogs := v_total_cogs + v_item_cogs;
                END IF;
            END IF;
        END LOOP;
    END IF;

    -- Deduct Carwash BOM chemical recipes if package has resep.carwash_package_id
    IF p_carwash_payload IS NOT NULL AND p_carwash_payload <> '{}'::jsonb AND v_cw_package_id IS NOT NULL THEN
        FOR v_resep_record IN
            SELECT stok_barang_id, nama_bahan, COALESCE(jumlah_dibutuhkan, jumlah) AS jumlah_per_porsi, satuan
            FROM public.resep
            WHERE tenant_id = p_tenant_id
              AND carwash_package_id = v_cw_package_id
        LOOP
            v_needed := COALESCE(v_resep_record.jumlah_per_porsi, 0);
            IF v_needed > 0 THEN
                IF v_resep_record.stok_barang_id IS NOT NULL THEN
                    SELECT id, stok, stok_akhir, COALESCE(harga_beli, harga_satuan, 0.00) AS unit_cost
                    INTO v_stock_record
                    FROM public.stok_barang
                    WHERE tenant_id = p_tenant_id
                      AND (
                          id = v_resep_record.stok_barang_id
                          OR (
                              branch_id = v_effective_branch_id
                              AND id_bahan_baku IS NOT NULL
                              AND id_bahan_baku = (
                                  SELECT s_ref.id_bahan_baku
                                  FROM public.stok_barang s_ref
                                  WHERE s_ref.id = v_resep_record.stok_barang_id
                                    AND s_ref.tenant_id = p_tenant_id
                                  LIMIT 1
                              )
                          )
                      )
                    ORDER BY (branch_id = v_effective_branch_id) DESC NULLS LAST,
                             (id = v_resep_record.stok_barang_id) DESC
                    LIMIT 1
                    FOR UPDATE;
                ELSE
                    SELECT id, stok, stok_akhir, COALESCE(harga_beli, harga_satuan, 0.00) AS unit_cost
                    INTO v_stock_record
                    FROM public.stok_barang
                    WHERE tenant_id = p_tenant_id
                      AND (branch_id = v_effective_branch_id OR branch_id IS NULL)
                      AND (LOWER(TRIM(COALESCE(nama_produk, ''))) = LOWER(TRIM(v_resep_record.nama_bahan))
                           OR LOWER(TRIM(COALESCE(nama_barang, ''))) = LOWER(TRIM(v_resep_record.nama_bahan)))
                    ORDER BY (branch_id = v_effective_branch_id) DESC NULLS LAST, id
                    LIMIT 1
                    FOR UPDATE;
                END IF;

                IF FOUND THEN
                    IF v_stock_record.stok < v_needed THEN
                        RAISE EXCEPTION 'INSUFFICIENT_STOCK: Stok bahan carwash "%" tidak mencukupi (Tersedia: %, Dibutuhkan: %).',
                            v_resep_record.nama_bahan, v_stock_record.stok, v_needed;
                    END IF;

                    UPDATE public.stok_barang
                    SET stok = stok - v_needed,
                        stok_akhir = COALESCE(stok_akhir, stok) - v_needed,
                        updated_at = NOW()
                    WHERE id = v_stock_record.id AND tenant_id = p_tenant_id;

                    v_item_cogs := ROUND(v_needed * v_stock_record.unit_cost, 2);

                    INSERT INTO public.barang_keluar (
                        id, tenant_id, branch_id, id_barang, id_bahan_baku, id_struk,
                        nama_barang, nama_produk, nama_bahan_baku,
                        jumlah_keluar, biaya_satuan, total_biaya,
                        tanggal, keterangan, alasan, created_at
                    ) VALUES (
                        gen_random_uuid(), p_tenant_id, v_effective_branch_id, v_stock_record.id::text, v_stock_record.id, v_id_struk,
                        v_resep_record.nama_bahan, v_resep_record.nama_bahan, v_resep_record.nama_bahan,
                        v_needed, v_stock_record.unit_cost, v_item_cogs,
                        v_tanggal, 'BOM Pemakaian Carwash Struk: ' || v_id_struk, 'POS_SALE', NOW()
                    );

                    v_total_cogs := v_total_cogs + v_item_cogs;
                END IF;
            END IF;
        END LOOP;
    END IF;

    UPDATE public.struk
    SET total_cogs = v_total_cogs,
        cogs_status = CASE WHEN v_total_cogs > 0 THEN 'SNAPSHOT_RECORDED' ELSE 'ZERO_OR_SERVICE' END
    WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;

    IF p_cafe_items IS NOT NULL AND jsonb_array_length(p_cafe_items) > 0 THEN
        FOR v_item IN SELECT * FROM jsonb_array_elements(p_cafe_items)
        LOOP
            v_nama_menu := TRIM(COALESCE(v_item->>'nama_menu', ''));
            v_qty_menu := COALESCE(NULLIF(v_item->>'qty', '')::numeric, 1.00);
            v_harga_menu := COALESCE(
                NULLIF(v_item->>'harga_satuan', '')::numeric,
                NULLIF(v_item->>'harga', '')::numeric,
                0.00
            );

            INSERT INTO public.cafe (
                id, tenant_id, branch_id, id_struk, tanggal, jam,
                nama_menu, qty, harga_satuan, subtotal, status, catatan, created_at
            ) VALUES (
                gen_random_uuid(), p_tenant_id, v_effective_branch_id, v_id_struk, v_tanggal, v_jam,
                v_nama_menu, v_qty_menu, v_harga_menu, (v_harga_menu * v_qty_menu), v_status_bayar,
                COALESCE(NULLIF(v_item->>'catatan', ''), v_catatan), NOW()
            );
        END LOOP;
    END IF;

    IF p_carwash_payload IS NOT NULL AND p_carwash_payload <> '{}'::jsonb THEN
        v_anggota_1_name := p_carwash_payload->>'anggota_1';
        v_anggota_2_name := p_carwash_payload->>'anggota_2';

        v_raw_uuid := TRIM(COALESCE(p_carwash_payload->>'anggota_1_id', ''));
        v_anggota_1_id := CASE WHEN v_raw_uuid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                               THEN v_raw_uuid::uuid ELSE NULL END;

        v_raw_uuid := TRIM(COALESCE(p_carwash_payload->>'anggota_2_id', ''));
        v_anggota_2_id := CASE WHEN v_raw_uuid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                               THEN v_raw_uuid::uuid ELSE NULL END;

        IF v_anggota_1_id IS NULL AND NULLIF(TRIM(COALESCE(v_anggota_1_name, '')), '') IS NOT NULL THEN
            SELECT id INTO v_anggota_1_id
            FROM public.karyawan_cuci
            WHERE tenant_id = p_tenant_id AND UPPER(TRIM(nama)) = UPPER(TRIM(v_anggota_1_name))
            ORDER BY created_at ASC, id ASC
            LIMIT 1;
        END IF;

        IF v_anggota_2_id IS NULL AND NULLIF(TRIM(COALESCE(v_anggota_2_name, '')), '') IS NOT NULL THEN
            SELECT id INTO v_anggota_2_id
            FROM public.karyawan_cuci
            WHERE tenant_id = p_tenant_id AND UPPER(TRIM(nama)) = UPPER(TRIM(v_anggota_2_name))
            ORDER BY created_at ASC, id ASC
            LIMIT 1;
        END IF;

        INSERT INTO public.carwash (
            id, tenant_id, branch_id, id_struk, tanggal, jam, plat, model, variant, ukuran,
            paket, harga, anggota_1, anggota_2, anggota_1_id, anggota_2_id, shift, status,
            status_pengerjaan, kehadiran, kondisi_bodi, barang_berharga,
            gaji_anggota, gaji_pencuci, no_telepon, keterangan, catatan_kendaraan, created_at
        ) VALUES (
            gen_random_uuid(), p_tenant_id, v_effective_branch_id, v_id_struk, v_tanggal, v_jam,
            COALESCE(p_carwash_payload->>'plat', '-'),
            COALESCE(p_carwash_payload->>'model', 'Mobil'),
            COALESCE(p_carwash_payload->>'variant', 'Regular'),
            COALESCE(p_carwash_payload->>'ukuran', 'Medium'),
            COALESCE(p_carwash_payload->>'paket', 'Cuci Biasa'),
            v_total_carwash,
            v_anggota_1_name,
            v_anggota_2_name,
            v_anggota_1_id,
            v_anggota_2_id,
            COALESCE(p_carwash_payload->>'shift', 'Pagi'),
            v_status_bayar,
            COALESCE(NULLIF(TRIM(p_carwash_payload->>'status_pengerjaan'), ''),
                     CASE WHEN UPPER(TRIM(v_status_bayar)) IN ('SELESAI', 'PAID', 'LUNAS') THEN 'Siap Diambil' ELSE 'Sedang Dicuci' END),
            COALESCE(NULLIF(TRIM(p_carwash_payload->>'kehadiran'), ''), 'TUNGGU'),
            COALESCE(NULLIF(TRIM(p_carwash_payload->>'kondisi_bodi'), ''), 'Normal'),
            COALESCE(NULLIF(TRIM(p_carwash_payload->>'barang_berharga'), ''), 'Aman'),
            COALESCE((p_carwash_payload->>'gaji_anggota')::numeric, 0.00),
            COALESCE(NULLIF(p_carwash_payload->>'gaji_pencuci', '')::numeric, COALESCE((p_carwash_payload->>'gaji_anggota')::numeric, 0.00)),
            p_carwash_payload->>'no_telepon',
            p_carwash_payload->>'catatan_kendaraan',
            p_carwash_payload->>'catatan_kendaraan',
            NOW()
        );
    END IF;

    IF UPPER(TRIM(v_status_bayar)) IN ('SELESAI', 'PAID', 'LUNAS') AND v_total_tagihan > 0.00 THEN
        IF v_metode_bayar = 'SPLIT' THEN
            IF v_nominal_cash > 0.00 THEN
                INSERT INTO public.cashflow (
                    id, tenant_id, branch_id, id_sumber, tanggal,
                    keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
                    pos, apakah_stok, created_at
                ) VALUES (
                    gen_random_uuid(), p_tenant_id, v_effective_branch_id, 'CF-POS-CASH-' || v_id_struk, v_tanggal,
                    'Penjualan Kasir POS (Tunai Split): ' || v_id_struk || ' (' || v_customer || ')',
                    'Pemasukan', 'Pendapatan Kasir', v_nominal_cash, 0.00,
                    'SALDO CASH', FALSE, NOW()
                );
            END IF;

            IF (v_nominal_qris + v_nominal_transfer) > 0.00 THEN
                INSERT INTO public.cashflow (
                    id, tenant_id, branch_id, id_sumber, tanggal,
                    keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
                    pos, apakah_stok, created_at
                ) VALUES (
                    gen_random_uuid(), p_tenant_id, v_effective_branch_id, 'CF-POS-DIGITAL-' || v_id_struk, v_tanggal,
                    'Penjualan Kasir POS (Digital Split): ' || v_id_struk || ' (' || v_customer || ')',
                    'Pemasukan', 'Pendapatan Kasir', (v_nominal_qris + v_nominal_transfer), 0.00,
                    'SALDO REKENING (N)', FALSE, NOW()
                );
            END IF;
        ELSE
            v_pos := CASE
                WHEN v_metode_bayar IN ('CASH', 'TUNAI') THEN 'SALDO CASH'
                ELSE 'SALDO REKENING (N)'
            END;

            INSERT INTO public.cashflow (
                id, tenant_id, branch_id, id_sumber, tanggal,
                keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
                pos, apakah_stok, created_at
            ) VALUES (
                gen_random_uuid(), p_tenant_id, v_effective_branch_id, 'CF-POS-' || v_id_struk, v_tanggal,
                'Penjualan Kasir POS: ' || v_id_struk || ' (' || v_customer || ')',
                'Pemasukan', 'Pendapatan Kasir', v_total_tagihan, 0.00,
                v_pos, FALSE, NOW()
            );
        END IF;
    END IF;

    IF UPPER(TRIM(v_status_bayar)) IN ('SELESAI', 'PAID', 'LUNAS') AND v_total_tagihan > 0.00 THEN
        SELECT id INTO v_coa_kas FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '1101' LIMIT 1;
        SELECT id INTO v_coa_bank FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '1102' LIMIT 1;
        SELECT id INTO v_coa_inv FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '1103' LIMIT 1;
        SELECT id INTO v_coa_rev_cw FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '4101' LIMIT 1;
        SELECT id INTO v_coa_rev_cafe FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '4102' LIMIT 1;
        SELECT id INTO v_coa_cogs FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '5101' LIMIT 1;
        SELECT id INTO v_coa_tax FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun IN ('2102', '2103', '2101') LIMIT 1;

        IF (v_nominal_cash > 0.00 OR (v_is_cash AND v_metode_bayar <> 'SPLIT')) AND v_coa_kas IS NULL THEN
            RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun kas (1101) belum dikonfigurasi pada bagan akun (COA).' USING ERRCODE = '28000';
        END IF;
        IF ((v_nominal_qris + v_nominal_transfer) > 0.00 OR (NOT v_is_cash AND v_metode_bayar <> 'SPLIT')) AND v_coa_bank IS NULL THEN
            RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun bank (1102) belum dikonfigurasi pada bagan akun (COA) untuk pembayaran digital.' USING ERRCODE = '28000';
        END IF;

        IF (v_coa_rev_cw IS NOT NULL OR v_coa_rev_cafe IS NOT NULL) THEN
            v_journal_id := gen_random_uuid();

            INSERT INTO public.journal_entries (
                id, tenant_id, branch_id, entry_no, date, memo, total_amount, status, created_at
            ) VALUES (
                v_journal_id, p_tenant_id, v_effective_branch_id, 'JE-POS-' || v_id_struk, v_tanggal,
                'Auto-journal Penjualan POS: ' || v_id_struk, v_total_tagihan, 'DRAFT', NOW()
            );

            IF v_metode_bayar = 'SPLIT' THEN
                IF v_nominal_cash > 0.00 THEN
                    INSERT INTO public.journal_entry_lines (
                        id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
                    ) VALUES (
                        gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_kas,
                        v_nominal_cash, 0.00, 'Penerimaan Tunai Split POS ' || v_id_struk, NOW()
                    );
                END IF;
                IF (v_nominal_qris + v_nominal_transfer) > 0.00 THEN
                    INSERT INTO public.journal_entry_lines (
                        id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
                    ) VALUES (
                        gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_bank,
                        (v_nominal_qris + v_nominal_transfer), 0.00, 'Penerimaan Digital Split POS ' || v_id_struk, NOW()
                    );
                END IF;
            ELSIF v_is_cash THEN
                INSERT INTO public.journal_entry_lines (
                    id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
                ) VALUES (
                    gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_kas,
                    v_total_tagihan, 0.00, 'Penerimaan Tunai POS ' || v_id_struk, NOW()
                );
            ELSE
                INSERT INTO public.journal_entry_lines (
                    id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
                ) VALUES (
                    gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_bank,
                    v_total_tagihan, 0.00, 'Penerimaan Digital POS ' || v_id_struk, NOW()
                );
            END IF;

            v_net_cw := CASE WHEN v_subtotal_kotor > 0 THEN ROUND((v_total_tagihan - v_pajak) * (v_total_carwash / v_subtotal_kotor), 2) ELSE 0.00 END;
            v_net_cafe := GREATEST(0.00, (v_total_tagihan - v_pajak) - v_net_cw);

            IF v_net_cw > 0.00 AND v_coa_rev_cw IS NOT NULL THEN
                INSERT INTO public.journal_entry_lines (
                    id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
                ) VALUES (
                    gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_rev_cw,
                    0.00, v_net_cw, 'Pendapatan Layanan Carwash ' || v_id_struk, NOW()
                );
            END IF;

            IF v_net_cafe > 0.00 AND v_coa_rev_cafe IS NOT NULL THEN
                INSERT INTO public.journal_entry_lines (
                    id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
                ) VALUES (
                    gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_rev_cafe,
                    0.00, v_net_cafe, 'Pendapatan Cafe ' || v_id_struk, NOW()
                );
            END IF;

            IF v_pajak > 0.00 THEN
                INSERT INTO public.journal_entry_lines (
                    id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
                ) VALUES (
                    gen_random_uuid(), p_tenant_id, v_journal_id, COALESCE(v_coa_tax, v_coa_rev_cafe, v_coa_rev_cw),
                    0.00, v_pajak, 'Pajak Penjualan POS ' || v_id_struk, NOW()
                );
            END IF;

            IF v_total_cogs > 0.00 AND v_coa_cogs IS NOT NULL AND v_coa_inv IS NOT NULL THEN
                INSERT INTO public.journal_entry_lines (
                    id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
                ) VALUES
                    (gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_cogs, v_total_cogs, 0.00, 'HPP Bahan Baku POS ' || v_id_struk, NOW()),
                    (gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_inv, 0.00, v_total_cogs, 'Pengurangan Persediaan POS ' || v_id_struk, NOW());
            END IF;

            UPDATE public.journal_entries
            SET status = 'POSTED'
            WHERE id = v_journal_id AND tenant_id = p_tenant_id;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'status', 'COMPLETED',
        'id_struk', v_id_struk,
        'subtotal', v_subtotal_kotor,
        'diskon', v_diskon,
        'pajak', v_pajak,
        'total_tagihan', v_total_tagihan,
        'nominal_bayar', v_nominal_bayar,
        'uang_diterima', v_uang_diterima,
        'kembalian', v_kembalian,
        'total_cogs', v_total_cogs,
        'loyalty_redemption', v_redeem_res,
        'was_replayed', FALSE
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_execute_checkout(uuid, uuid, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_execute_checkout(uuid, uuid, jsonb, jsonb, jsonb) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. Patch fn_settle_pending_bill
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_settle_pending_bill(
    p_tenant_id uuid,
    p_branch_id uuid,
    p_settle_payload jsonb
)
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
    v_effective_branch_id UUID;

    v_id_struk TEXT;
    v_metode_bayar TEXT;
    v_uang_diterima NUMERIC(15, 2) := 0.00;
    v_nominal_bayar NUMERIC(15, 2) := 0.00;
    v_nominal_cash NUMERIC(15, 2) := 0.00;
    v_nominal_qris NUMERIC(15, 2) := 0.00;
    v_nominal_transfer NUMERIC(15, 2) := 0.00;
    v_kembalian NUMERIC(15, 2) := 0.00;

    v_surcharge_enabled BOOLEAN := FALSE;
    v_surcharge_nominal NUMERIC(15, 2) := 0.00;
    v_surcharge_keterangan TEXT := NULL;
    v_base_total NUMERIC(15, 2) := 0.00;
    v_final_total NUMERIC(15, 2) := 0.00;

    v_struk RECORD;
    v_advisory_key BIGINT;
    v_idempotency_key TEXT;
    v_canonical_settle_payload JSONB;
    v_current_settle_fingerprint TEXT;

    v_total_carwash NUMERIC(15, 2) := 0.00;
    v_total_cafe NUMERIC(15, 2) := 0.00;
    v_item_subtotal NUMERIC(15, 2) := 0.00;
    v_discount NUMERIC(15, 2) := 0.00;
    v_net_cw NUMERIC(15, 2) := 0.00;
    v_net_cafe NUMERIC(15, 2) := 0.00;
    v_total_cogs NUMERIC(15, 2) := NULL;
    v_cogs_status TEXT := 'SNAPSHOT_RECORDED';
    v_cogs_incomplete BOOLEAN := FALSE;

    v_journal_id UUID;
    v_coa_kas UUID;
    v_coa_bank UUID;
    v_coa_inv UUID;
    v_coa_rev_cw UUID;
    v_coa_rev_cafe UUID;
    v_coa_rev_inap UUID;
    v_coa_cogs UUID;
    v_coa_disc UUID;
    v_coa_tax UUID;
    v_tax NUMERIC(15, 2) := 0.00;
    v_pos TEXT;
    v_is_cash BOOLEAN;
    v_wib_date DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::date;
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
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Akses transaksi lintas tenant ditolak.' USING ERRCODE = '42501';
    END IF;

    IF v_caller_role NOT IN ('super admin', 'owner', 'admin pusat', 'admin', 'kasir') OR v_caller_role IS NULL THEN
        RAISE EXCEPTION 'FORBIDDEN: Peran pengguna tidak diizinkan melakukan pelunasan.' USING ERRCODE = '42501';
    END IF;

    IF p_settle_payload IS NULL OR jsonb_typeof(p_settle_payload) <> 'object' THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD: Payload pelunasan wajib berupa object.';
    END IF;

    v_id_struk := TRIM(COALESCE(p_settle_payload->>'id_struk', ''));
    IF v_id_struk = '' THEN
        RAISE EXCEPTION 'INVALID_PAYLOAD: Nomor struk wajib disertakan.';
    END IF;

    v_idempotency_key := TRIM(COALESCE(p_settle_payload->>'idempotency_key', p_settle_payload->>'idempotencyKey', ''));
    IF v_idempotency_key = '' THEN
        v_idempotency_key := v_id_struk || ':settle';
    END IF;

    v_advisory_key := ('x' || substr(md5(p_tenant_id::text || ':' || v_id_struk || ':settle'), 1, 15))::bit(64)::bigint;
    PERFORM pg_advisory_xact_lock(v_advisory_key);

    SELECT * INTO v_struk
    FROM public.struk
    WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'BILL_NOT_FOUND: Tagihan "%" tidak ditemukan dalam tenant aktif.', v_id_struk USING ERRCODE = 'P0002';
    END IF;

    v_effective_branch_id := COALESCE(p_branch_id, v_caller_branch);
    IF v_effective_branch_id IS NULL AND v_caller_role IN ('super admin', 'owner', 'admin pusat') THEN
        v_effective_branch_id := v_struk.branch_id;
        IF v_effective_branch_id IS NULL THEN
            SELECT id INTO v_effective_branch_id
            FROM public.branches
            WHERE tenant_id = p_tenant_id AND is_active IS TRUE
            ORDER BY is_main DESC NULLS LAST, created_at ASC
            LIMIT 1;
        END IF;
    END IF;

    IF v_effective_branch_id IS NULL OR
       (v_caller_role IN ('kasir', 'admin') AND v_caller_branch IS NOT NULL AND v_effective_branch_id IS DISTINCT FROM v_caller_branch) THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Cabang transaksi tidak diizinkan.' USING ERRCODE = '42501';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.branches
                   WHERE id = v_effective_branch_id AND tenant_id = p_tenant_id AND is_active IS TRUE) THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Cabang aktif dalam tenant diperlukan.' USING ERRCODE = '42501';
    END IF;

    IF v_struk.branch_id IS DISTINCT FROM v_effective_branch_id THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Tagihan berasal dari cabang berbeda.' USING ERRCODE = '42501';
    END IF;

    v_metode_bayar := UPPER(TRIM(COALESCE(p_settle_payload->>'metode_bayar', 'CASH')));
    v_is_cash := v_metode_bayar IN ('CASH', 'TUNAI', 'SPLIT');

    v_surcharge_enabled := COALESCE((p_settle_payload->'surcharge'->>'enabled')::boolean, FALSE);
    IF v_surcharge_enabled THEN
        v_surcharge_nominal := COALESCE(NULLIF(p_settle_payload->'surcharge'->>'nominal', '')::numeric, 0.00);
        v_surcharge_keterangan := TRIM(COALESCE(p_settle_payload->'surcharge'->>'keterangan', ''));

        IF v_surcharge_nominal < 0.00 THEN
            RAISE EXCEPTION 'INVALID_SURCHARGE: Biaya inap tidak boleh negatif.' USING ERRCODE = '22023';
        END IF;

        IF v_surcharge_nominal > 0.00 THEN
            IF v_surcharge_keterangan = '' THEN
                RAISE EXCEPTION 'INVALID_SURCHARGE: Keterangan biaya inap wajib disertakan saat nominal lebih dari 0.' USING ERRCODE = '22023';
            END IF;

            IF v_surcharge_nominal > 5000000.00 THEN
                RAISE EXCEPTION 'INVALID_SURCHARGE: Biaya inap melebihi batas operasional maksimum (Rp 5.000.000).' USING ERRCODE = '22023';
            END IF;

            IF v_caller_role = 'kasir' AND v_surcharge_nominal > 500000.00 THEN
                RAISE EXCEPTION 'SURCHARGE_UNAUTHORIZED: Biaya inap di atas Rp 500.000 memerlukan persetujuan Owner atau Administrator.' USING ERRCODE = '42501';
            END IF;
        END IF;
    ELSE
        v_surcharge_nominal := 0.00;
        v_surcharge_keterangan := NULL;
    END IF;

    v_base_total := CASE
        WHEN v_struk.status_bayar IN ('Selesai', 'Paid', 'Lunas') THEN
            (v_struk.total_tagihan - COALESCE(v_struk.biaya_inap, 0.00))
        ELSE
            v_struk.total_tagihan
    END;

    v_final_total := v_base_total + v_surcharge_nominal;

    v_nominal_cash := COALESCE(NULLIF(p_settle_payload->>'nominal_cash', '')::numeric, NULLIF(p_settle_payload->>'split_cash', '')::numeric, 0.00);
    v_nominal_qris := COALESCE(NULLIF(p_settle_payload->>'nominal_qris', '')::numeric, NULLIF(p_settle_payload->>'split_qris', '')::numeric, 0.00);
    v_nominal_transfer := COALESCE(NULLIF(p_settle_payload->>'nominal_transfer', '')::numeric, 0.00);
    v_uang_diterima := COALESCE(NULLIF(p_settle_payload->>'uang_diterima', '')::numeric, 0.00);

    IF v_uang_diterima < 0.00 OR v_nominal_cash < 0.00 OR v_nominal_qris < 0.00 OR v_nominal_transfer < 0.00 THEN
        RAISE EXCEPTION 'INVALID_PAYMENT: Nilai tender pembayaran tidak boleh negatif.';
    END IF;

    IF v_metode_bayar = 'SPLIT' THEN
        IF (v_nominal_cash + v_nominal_qris + v_nominal_transfer) < v_final_total THEN
            RAISE EXCEPTION 'PAYMENT_UNDERPAID: Jumlah alokasi tunai dan digital kurang dari total tagihan.';
        END IF;
        IF ABS((v_nominal_cash + v_nominal_qris + v_nominal_transfer) - v_final_total) > 0.01 THEN
            RAISE EXCEPTION 'INVALID_PAYMENT: Jumlah alokasi tunai dan digital split harus sesuai total tagihan.';
        END IF;
        IF v_uang_diterima < v_nominal_cash THEN
            RAISE EXCEPTION 'PAYMENT_UNDERPAID: Uang tunai yang diserahkan kurang dari alokasi tunai.';
        END IF;
        v_kembalian := v_uang_diterima - v_nominal_cash;
        v_nominal_bayar := v_final_total;
    ELSIF v_is_cash THEN
        IF v_uang_diterima < v_final_total THEN
            RAISE EXCEPTION 'PAYMENT_UNDERPAID: Uang yang diterima (%) kurang dari total tagihan (%).',
                v_uang_diterima, v_final_total;
        END IF;
        v_nominal_cash := v_final_total;
        v_nominal_bayar := v_final_total;
        v_kembalian := v_uang_diterima - v_final_total;
    ELSE
        v_nominal_bayar := v_final_total;
        IF v_metode_bayar = 'QRIS' THEN
            v_nominal_qris := v_final_total;
        ELSE
            v_nominal_transfer := v_final_total;
        END IF;
        v_uang_diterima := v_final_total;
        v_kembalian := 0.00;
    END IF;

    v_canonical_settle_payload := jsonb_build_object(
        'tenant_id', p_tenant_id,
        'id_struk', v_id_struk,
        'branch_id', v_effective_branch_id,
        'metode_bayar', v_metode_bayar,
        'final_total', ROUND(v_final_total, 2),
        'uang_diterima', ROUND(v_uang_diterima, 2),
        'nominal_cash', ROUND(v_nominal_cash, 2),
        'nominal_qris', ROUND(v_nominal_qris, 2),
        'nominal_transfer', ROUND(v_nominal_transfer, 2),
        'surcharge_nominal', ROUND(v_surcharge_nominal, 2),
        'surcharge_keterangan', COALESCE(v_surcharge_keterangan, ''),
        'idempotency_key', v_idempotency_key
    );
    v_current_settle_fingerprint := md5(v_canonical_settle_payload::text);

    IF v_struk.status_bayar IN ('Selesai', 'Paid', 'Lunas') THEN
        IF v_struk.settle_hash IS NOT NULL AND v_struk.settle_hash = v_current_settle_fingerprint THEN
            RETURN jsonb_build_object(
                'success', TRUE,
                'status', 'ALREADY_COMPLETED',
                'id_struk', v_id_struk,
                'total_tagihan', v_struk.total_tagihan,
                'nominal_bayar', v_struk.nominal_bayar,
                'uang_diterima', v_struk.uang_diterima,
                'kembalian', v_struk.kembalian,
                'biaya_inap', v_struk.biaya_inap,
                'idempotency_key', v_struk.idempotency_key,
                'settle_hash', v_struk.settle_hash,
                'cogs_status', COALESCE(v_struk.total_cogs::text, 'UNKNOWN'),
                'was_replayed', TRUE,
                'message', 'Tagihan sudah diselesaikan sebelumnya, mutasi tidak diulang.'
            );
        ELSE
            RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Tagihan "%" telah dilunasi dengan payload transaksi yang berbeda.', v_id_struk USING ERRCODE = '40900';
        END IF;
    END IF;

    IF v_struk.status_bayar = 'Batal' THEN
        RAISE EXCEPTION 'BILL_CANCELLED: Tagihan "%" telah dibatalkan dan tidak dapat dilunasi.', v_id_struk USING ERRCODE = '42501';
    END IF;

    IF v_struk.status_bayar <> 'Pending' THEN
        RAISE EXCEPTION 'INVALID_BILL_STATUS: Tagihan "%" dalam status "%", tidak dapat dilunasi.', v_id_struk, v_struk.status_bayar;
    END IF;

    IF v_struk.total_cogs IS NULL THEN
        SELECT
            COALESCE(SUM(
                COALESCE(bk.total_biaya, bk.jumlah_keluar * bk.biaya_satuan)
            ), 0.00),
            COALESCE(BOOL_OR(bk.total_biaya IS NULL AND bk.biaya_satuan IS NULL), FALSE)
        INTO v_total_cogs, v_cogs_incomplete
        FROM public.barang_keluar bk
        WHERE bk.tenant_id = p_tenant_id
          AND (
              bk.id_struk = v_id_struk
              OR (
                  v_id_struk IS NOT NULL AND v_id_struk <> '' AND (
                      bk.keterangan ~* ('(^|[^a-zA-Z0-9_-])Struk:\s*' || regexp_replace(v_id_struk, '([^a-zA-Z0-9])', '\\\1', 'g') || '($|[^a-zA-Z0-9_-])')
                      OR
                      bk.alasan ~* ('(^|[^a-zA-Z0-9_-])Struk:\s*' || regexp_replace(v_id_struk, '([^a-zA-Z0-9])', '\\\1', 'g') || '($|[^a-zA-Z0-9_-])')
                  )
              )
          );

        IF v_cogs_incomplete IS TRUE OR v_total_cogs IS NULL OR v_total_cogs <= 0.00 THEN
            v_cogs_status := 'HISTORICAL_UNKNOWN';
            v_total_cogs := NULL;
        ELSE
            v_cogs_status := 'HISTORICAL_RESOLVED';
        END IF;
    ELSIF v_struk.total_cogs = 0.00 THEN
        v_cogs_status := 'ZERO_COST';
        v_total_cogs := 0.00;
    ELSE
        v_cogs_status := 'SNAPSHOT_RECORDED';
        v_total_cogs := v_struk.total_cogs;
    END IF;

    SELECT id INTO v_coa_kas FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '1101' LIMIT 1;
    SELECT id INTO v_coa_bank FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '1102' LIMIT 1;
    SELECT id INTO v_coa_inv FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '1103' LIMIT 1;
    SELECT id INTO v_coa_rev_cw FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '4101' LIMIT 1;
    SELECT id INTO v_coa_rev_cafe FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '4102' LIMIT 1;
    SELECT id INTO v_coa_rev_inap FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '4103' LIMIT 1;
    SELECT id INTO v_coa_cogs FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun = '5101' LIMIT 1;
    SELECT id INTO v_coa_disc FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun IN ('4104', '4201') LIMIT 1;
    SELECT id INTO v_coa_tax FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND kode_akun IN ('2102', '2103') LIMIT 1;

    IF v_coa_tax IS NULL THEN
        SELECT id INTO v_coa_tax FROM public.chart_of_accounts
        WHERE tenant_id = p_tenant_id AND kode_akun = '2101' LIMIT 1;
    END IF;

    SELECT COALESCE(SUM(harga), 0.00) INTO v_total_carwash
    FROM public.carwash WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;

    SELECT COALESCE(SUM(subtotal), 0.00) INTO v_total_cafe
    FROM public.cafe WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;

    IF (v_nominal_cash > 0.00 OR v_is_cash) AND v_coa_kas IS NULL THEN
        RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun kas (1101) belum dikonfigurasi pada bagan akun (COA).' USING ERRCODE = '28000';
    END IF;
    IF ((v_nominal_qris + v_nominal_transfer) > 0.00 OR (NOT v_is_cash AND v_metode_bayar <> 'SPLIT')) AND v_coa_bank IS NULL THEN
        RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun bank (1102) belum dikonfigurasi pada bagan akun (COA) untuk pembayaran digital.' USING ERRCODE = '28000';
    END IF;

    IF v_total_carwash > 0.00 AND v_coa_rev_cw IS NULL THEN
        RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun pendapatan carwash (4101) belum dikonfigurasi pada bagan akun (COA).' USING ERRCODE = '28000';
    END IF;
    IF v_total_cafe > 0.00 AND v_coa_rev_cafe IS NULL THEN
        RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun pendapatan cafe (4102) belum dikonfigurasi pada bagan akun (COA).' USING ERRCODE = '28000';
    END IF;
    IF v_surcharge_nominal > 0.00 AND COALESCE(v_coa_rev_inap, v_coa_rev_cw) IS NULL THEN
        RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun pendapatan biaya inap (4103/4101) belum dikonfigurasi pada bagan akun (COA).' USING ERRCODE = '28000';
    END IF;

    IF v_total_cogs IS NOT NULL AND v_total_cogs > 0.00 AND v_cogs_status IN ('SNAPSHOT_RECORDED', 'HISTORICAL_RESOLVED') THEN
        IF v_coa_cogs IS NULL OR v_coa_inv IS NULL THEN
            RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun HPP (5101) atau Persediaan (1103) belum dikonfigurasi pada bagan akun (COA).' USING ERRCODE = '28000';
        END IF;
    END IF;

    v_item_subtotal := v_total_carwash + v_total_cafe;

    v_discount := COALESCE(
        v_struk.diskon,
        (COALESCE(v_struk.diskon_cafe, 0.00) + COALESCE(v_struk.diskon_carwash, 0.00)),
        0.00
    );
    IF v_discount < 0.00 THEN v_discount := 0.00; END IF;

    v_tax := COALESCE(v_struk.pajak, 0.00);
    IF v_tax < 0.00 THEN v_tax := 0.00; END IF;

    IF v_discount = 0.00 AND v_tax = 0.00 THEN
        IF v_item_subtotal > v_base_total THEN
            v_discount := v_item_subtotal - v_base_total;
        ELSIF v_base_total > v_item_subtotal THEN
            v_tax := v_base_total - v_item_subtotal;
        END IF;
    ELSIF v_discount > 0.00 AND v_tax = 0.00 AND v_base_total > (v_item_subtotal - v_discount) THEN
        v_tax := v_base_total - (v_item_subtotal - v_discount);
    ELSIF v_tax > 0.00 AND v_discount = 0.00 AND (v_item_subtotal + v_tax) > v_base_total THEN
        v_discount := (v_item_subtotal + v_tax) - v_base_total;
    END IF;

    IF v_base_total > (v_item_subtotal - v_discount + v_tax) THEN
        v_tax := v_tax + (v_base_total - (v_item_subtotal - v_discount + v_tax));
    ELSIF (v_item_subtotal - v_discount + v_tax) > v_base_total THEN
        v_discount := v_discount + ((v_item_subtotal - v_discount + v_tax) - v_base_total);
    END IF;

    IF (p_settle_payload ? 'diskon' AND NULLIF(p_settle_payload->>'diskon', '')::numeric IS DISTINCT FROM v_discount) THEN
        RAISE EXCEPTION 'PRICE_MODIFICATION_FORBIDDEN: Nilai diskon pada pelunasan tidak boleh diubah dari nilai struk tersimpan (tersimpan: %, dikirim: %).' , v_discount, p_settle_payload->>'diskon' USING ERRCODE = '42501';
    END IF;

    IF (p_settle_payload ? 'pajak' AND NULLIF(p_settle_payload->>'pajak', '')::numeric IS DISTINCT FROM v_tax) THEN
        RAISE EXCEPTION 'PRICE_MODIFICATION_FORBIDDEN: Nilai pajak pada pelunasan tidak boleh diubah dari nilai struk tersimpan (tersimpan: %, dikirim: %).' , v_tax, p_settle_payload->>'pajak' USING ERRCODE = '42501';
    END IF;

    IF v_tax > 0.00 AND v_coa_tax IS NULL THEN
        RAISE EXCEPTION 'ACCOUNT_MAPPING_MISSING: Akun kewajiban/utang pajak (2102/2101) belum dikonfigurasi pada bagan akun (COA) untuk komponen tambahan tagihan.' USING ERRCODE = '28000';
    END IF;

    UPDATE public.struk
    SET status_bayar = 'Selesai',
        status_pembayaran = 'Selesai',
        metode_bayar = v_metode_bayar,
        metode_pembayaran = v_metode_bayar,
        total_tagihan = v_final_total,
        total = v_final_total,
        total_biaya = v_final_total,
        nominal_bayar = v_nominal_bayar,
        bayar = v_nominal_bayar,
        nominal_cash = v_nominal_cash,
        nominal_qris = v_nominal_qris,
        nominal_transfer = v_nominal_transfer,
        uang_diterima = v_uang_diterima,
        kembalian = v_kembalian,
        biaya_inap = v_surcharge_nominal,
        catatan_inap = CASE WHEN v_surcharge_nominal > 0 THEN v_surcharge_keterangan ELSE NULL END,
        idempotency_key = v_idempotency_key,
        settle_hash = v_current_settle_fingerprint,
        total_cogs = v_total_cogs,
        cogs_status = v_cogs_status,
        waktu_dibayar = NOW(),
        updated_at = NOW()
    WHERE id = v_struk.id AND tenant_id = p_tenant_id;

    UPDATE public.carwash
    SET status = 'Selesai'
    WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;

    UPDATE public.cafe
    SET status = 'Selesai'
    WHERE tenant_id = p_tenant_id AND id_struk = v_id_struk;

    IF v_metode_bayar = 'SPLIT' THEN
        IF v_nominal_cash > 0.00 THEN
            INSERT INTO public.cashflow (
                id, tenant_id, branch_id, id_sumber, tanggal,
                keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
                pos, apakah_stok, created_at
            ) VALUES (
                gen_random_uuid(), p_tenant_id, v_effective_branch_id, 'CF-SETTLE-CASH-' || v_id_struk, v_wib_date,
                'Pelunasan POS (Tunai Split) Struk: ' || v_id_struk || ' (' || COALESCE(v_struk.nama_pelanggan, 'Umum') || ')',
                'Pemasukan', 'Pendapatan Kasir', v_nominal_cash, 0.00,
                'SALDO CASH', FALSE, NOW()
            );
        END IF;

        IF (v_nominal_qris + v_nominal_transfer) > 0.00 THEN
            INSERT INTO public.cashflow (
                id, tenant_id, branch_id, id_sumber, tanggal,
                keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
                pos, apakah_stok, created_at
            ) VALUES (
                gen_random_uuid(), p_tenant_id, v_effective_branch_id, 'CF-SETTLE-DIGITAL-' || v_id_struk, v_wib_date,
                'Pelunasan POS (Digital Split) Struk: ' || v_id_struk || ' (' || COALESCE(v_struk.nama_pelanggan, 'Umum') || ')',
                'Pemasukan', 'Pendapatan Kasir', (v_nominal_qris + v_nominal_transfer), 0.00,
                'SALDO REKENING (N)', FALSE, NOW()
            );
        END IF;
    ELSE
        v_pos := CASE
            WHEN v_metode_bayar IN ('CASH', 'TUNAI') THEN 'SALDO CASH'
            ELSE 'SALDO REKENING (N)'
        END;

        INSERT INTO public.cashflow (
            id, tenant_id, branch_id, id_sumber, tanggal,
            keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
            pos, apakah_stok, created_at
        ) VALUES (
            gen_random_uuid(), p_tenant_id, v_effective_branch_id, 'CF-SETTLE-' || v_id_struk, v_wib_date,
            'Pelunasan POS Struk: ' || v_id_struk || ' (' || COALESCE(v_struk.nama_pelanggan, 'Umum') || ')',
            'Pemasukan', 'Pendapatan Kasir', v_final_total, 0.00,
            v_pos, FALSE, NOW()
        );
    END IF;

    v_journal_id := gen_random_uuid();

    INSERT INTO public.journal_entries (
        id, tenant_id, branch_id, entry_no, date, memo, total_amount, status, created_at
    ) VALUES (
        v_journal_id, p_tenant_id, v_effective_branch_id, 'JE-SETTLE-' || v_id_struk, v_wib_date,
        'Auto-journal Pelunasan POS: ' || v_id_struk || CASE WHEN v_cogs_status = 'HISTORICAL_UNKNOWN' THEN ' (HPP historis tidak diketahui)' ELSE '' END,
        v_final_total, 'DRAFT', NOW()
    );

    IF v_metode_bayar = 'SPLIT' THEN
        IF v_nominal_cash > 0.00 THEN
            INSERT INTO public.journal_entry_lines (
                id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
            ) VALUES (
                gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_kas,
                v_nominal_cash, 0.00, 'Penerimaan Tunai Split POS ' || v_id_struk, NOW()
            );
        END IF;
        IF (v_nominal_qris + v_nominal_transfer) > 0.00 THEN
            INSERT INTO public.journal_entry_lines (
                id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
            ) VALUES (
                gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_bank,
                (v_nominal_qris + v_nominal_transfer), 0.00, 'Penerimaan Digital Split POS ' || v_id_struk, NOW()
            );
        END IF;
    ELSIF v_is_cash THEN
        INSERT INTO public.journal_entry_lines (
            id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
        ) VALUES (
            gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_kas,
            v_final_total, 0.00, 'Penerimaan Tunai POS ' || v_id_struk, NOW()
        );
    ELSE
        INSERT INTO public.journal_entry_lines (
            id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
        ) VALUES (
            gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_bank,
            v_final_total, 0.00, 'Penerimaan Digital POS ' || v_id_struk, NOW()
        );
    END IF;

    IF v_discount > 0.00 AND v_coa_disc IS NOT NULL THEN
        INSERT INTO public.journal_entry_lines (
            id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
        ) VALUES (
            gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_disc,
            v_discount, 0.00, 'Potongan Penjualan POS ' || v_id_struk, NOW()
        );
    END IF;

    IF v_discount > 0.00 AND v_coa_disc IS NULL THEN
        IF v_item_subtotal > 0.00 THEN
            v_net_cw := ROUND(v_total_carwash - (v_discount * (v_total_carwash / v_item_subtotal)), 2);
            v_net_cafe := (v_item_subtotal - v_discount) - v_net_cw;
        ELSE
            v_net_cw := 0.00;
            v_net_cafe := 0.00;
        END IF;
    ELSE
        v_net_cw := v_total_carwash;
        v_net_cafe := v_total_cafe;
    END IF;

    IF v_net_cw > 0.00 AND v_coa_rev_cw IS NOT NULL THEN
        INSERT INTO public.journal_entry_lines (
            id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
        ) VALUES (
            gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_rev_cw,
            0.00, v_net_cw, 'Pendapatan Layanan Carwash ' || v_id_struk, NOW()
        );
    END IF;

    IF v_surcharge_nominal > 0.00 THEN
        INSERT INTO public.journal_entry_lines (
            id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
        ) VALUES (
            gen_random_uuid(), p_tenant_id, v_journal_id,
            COALESCE(v_coa_rev_inap, v_coa_rev_cw),
            0.00, v_surcharge_nominal, 'Pendapatan Jasa Inap Kendaraan ' || v_id_struk, NOW()
        );
    END IF;

    IF v_net_cafe > 0.00 AND v_coa_rev_cafe IS NOT NULL THEN
        INSERT INTO public.journal_entry_lines (
            id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
        ) VALUES (
            gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_rev_cafe,
            0.00, v_net_cafe, 'Pendapatan Cafe ' || v_id_struk, NOW()
        );
    END IF;

    IF v_tax > 0.00 AND v_coa_tax IS NOT NULL THEN
        INSERT INTO public.journal_entry_lines (
            id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
        ) VALUES (
            gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_tax,
            0.00, v_tax, 'Pajak & Kewajiban Komponen Tambahan POS ' || v_id_struk, NOW()
        );
    END IF;

    IF v_total_cogs IS NOT NULL AND v_total_cogs > 0.00 AND v_cogs_status IN ('SNAPSHOT_RECORDED', 'HISTORICAL_RESOLVED')
       AND v_coa_cogs IS NOT NULL AND v_coa_inv IS NOT NULL THEN
        INSERT INTO public.journal_entry_lines (
            id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
        ) VALUES
            (gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_cogs, v_total_cogs, 0.00, 'HPP Bahan Baku POS ' || v_id_struk, NOW()),
            (gen_random_uuid(), p_tenant_id, v_journal_id, v_coa_inv, 0.00, v_total_cogs, 'Pengurangan Persediaan POS ' || v_id_struk, NOW());
    END IF;

    UPDATE public.journal_entries
    SET status = 'POSTED'
    WHERE id = v_journal_id AND tenant_id = p_tenant_id;

    RETURN jsonb_build_object(
        'success', TRUE,
        'status', 'COMPLETED',
        'id_struk', v_id_struk,
        'total_tagihan', v_final_total,
        'nominal_bayar', v_nominal_bayar,
        'uang_diterima', v_uang_diterima,
        'kembalian', v_kembalian,
        'biaya_inap', v_surcharge_nominal,
        'total_cogs', v_total_cogs,
        'cogs_status', v_cogs_status,
        'idempotency_key', v_idempotency_key,
        'settle_hash', v_current_settle_fingerprint,
        'was_replayed', FALSE
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_settle_pending_bill(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_settle_pending_bill(uuid, uuid, jsonb) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 4. Patch fn_void_or_cancel_receipt
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_void_or_cancel_receipt(
    p_tenant_id uuid,
    p_id_struk text,
    p_reason text DEFAULT 'Dibatalkan oleh Kasir/Owner'::text
)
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
    v_wib_date DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::date;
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

    IF v_was_paid AND v_caller_role = 'kasir' THEN
        IF NOT public.fn_tenant_role_allows(p_tenant_id, 'Kasir', 'CAN_VOID_PAID_TRANSACTION', FALSE) THEN
            RAISE EXCEPTION 'VOID_FORBIDDEN: Pembatalan (VOID) struk yang sudah lunas memerlukan izin Admin atau Owner.' USING ERRCODE = '42501';
        END IF;
    END IF;

    -- 1. Restore inventory from barang_keluar and delete voided barang_keluar rows so stock ledger aligns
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

    DELETE FROM public.barang_keluar
    WHERE tenant_id = p_tenant_id
      AND (
          id_struk = v_clean_id
          OR keterangan LIKE '%Struk: ' || v_clean_id || '%'
      );

    -- Reverse loyalty redemption logs / claims tied to voided receipt
    IF to_regclass('public.crm_loyalty_logs') IS NOT NULL THEN
        DELETE FROM public.crm_loyalty_logs
        WHERE tenant_id = p_tenant_id
          AND (id_struk = v_clean_id OR request_key = v_clean_id);
    END IF;

    IF to_regclass('public.customer_reward_claims') IS NOT NULL THEN
        UPDATE public.customer_reward_claims
        SET status = 'VOIDED'
        WHERE tenant_id = p_tenant_id
          AND id_struk = v_clean_id;
    END IF;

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
                'CF-VOID-' || v_cf.id_sumber, v_wib_date,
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
                'JE-VOID-' || v_orig_je.entry_no, v_wib_date,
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

REVOKE ALL ON FUNCTION public.fn_void_or_cancel_receipt(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_void_or_cancel_receipt(uuid, text, text) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 5. Patch fn_close_cashier_shift & fn_get_cashier_shift_preview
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
    v_prof              RECORD;
    v_branch            UUID;
    v_kasir             TEXT := COALESCE(NULLIF(btrim(p_kasir), ''), 'KASIR');
    v_tanggal           DATE := COALESCE(p_tanggal, (NOW() AT TIME ZONE 'Asia/Jakarta')::date);
    v_cash_sales        NUMERIC(15, 2) := 0;
    v_digital_sales     NUMERIC(15, 2) := 0;
    v_expenses          NUMERIC(15, 2) := 0;
    v_exchange_cash_out NUMERIC(15, 2) := 0;
    v_expected          NUMERIC(15, 2) := 0;
    v_physical          NUMERIC(15, 2) := COALESCE(p_kas_fisik, 0);
    v_discrepancy       NUMERIC(15, 2) := 0;
    v_closing_id        UUID := gen_random_uuid();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi pengguna diperlukan.' USING ERRCODE = '42501';
    END IF;

    SELECT tenant_id, branch_id, role, is_active
    INTO v_prof
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR v_prof.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'USER_INACTIVE: Akun tidak aktif.' USING ERRCODE = '42501';
    END IF;

    IF v_prof.role NOT IN ('Super Admin', 'Owner', 'Admin Pusat', 'Admin', 'Kasir') THEN
        RAISE EXCEPTION 'FORBIDDEN: Peran ini tidak berwenang menutup shift kasir.' USING ERRCODE = '42501';
    END IF;

    IF p_tenant_id IS NULL OR (
        v_prof.role <> 'Super Admin'
        AND v_prof.tenant_id IS DISTINCT FROM p_tenant_id
        AND NOT EXISTS (
            SELECT 1 FROM public.tenant_memberships tm
            WHERE tm.user_id = v_uid AND tm.tenant_id = p_tenant_id
        )
    ) THEN
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Akses tutup kasir lintas tenant ditolak.' USING ERRCODE = '42501';
    END IF;

    v_branch := COALESCE(p_branch_id, v_prof.branch_id);

    IF v_prof.role IN ('Kasir', 'Admin') AND v_prof.branch_id IS NOT NULL AND v_branch IS DISTINCT FROM v_prof.branch_id THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Kasir hanya dapat menutup shift pada cabangnya sendiri.' USING ERRCODE = '42501';
    END IF;

    IF v_branch IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.branches
        WHERE id = v_branch AND tenant_id = p_tenant_id AND is_active IS TRUE
    ) THEN
        RAISE EXCEPTION 'BRANCH_FORBIDDEN: Cabang tidak terdaftar atau tidak aktif dalam tenant ini.' USING ERRCODE = '42501';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('shift_close:' || p_tenant_id::text || ':' || v_tanggal::text || ':' || UPPER(v_kasir))::bigint);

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
      AND (pos IS NULL OR UPPER(pos) LIKE '%CASH%');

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
    v_prof              RECORD;
    v_branch            UUID;
    v_tanggal           DATE := COALESCE(p_tanggal, (NOW() AT TIME ZONE 'Asia/Jakarta')::date);
    v_cash_sales        NUMERIC(15, 2) := 0.00;
    v_digital_sales     NUMERIC(15, 2) := 0.00;
    v_expenses          NUMERIC(15, 2) := 0.00;
    v_exchange_cash_out NUMERIC(15, 2) := 0.00;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi pengguna diperlukan.' USING ERRCODE = '42501';
    END IF;

    SELECT tenant_id, branch_id, role, is_active
    INTO v_prof
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR v_prof.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'USER_INACTIVE: Akun tidak aktif.' USING ERRCODE = '42501';
    END IF;

    IF v_prof.role NOT IN ('Super Admin', 'Owner', 'Admin Pusat', 'Admin', 'Kasir') THEN
        RAISE EXCEPTION 'FORBIDDEN: Peran ini tidak berwenang melihat rekap shift kasir.' USING ERRCODE = '42501';
    END IF;

    IF p_tenant_id IS NULL OR (
        v_prof.role <> 'Super Admin'
        AND v_prof.tenant_id IS DISTINCT FROM p_tenant_id
        AND NOT EXISTS (
            SELECT 1 FROM public.tenant_memberships tm
            WHERE tm.user_id = v_uid AND tm.tenant_id = p_tenant_id
        )
    ) THEN
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Akses rekap kasir lintas tenant ditolak.' USING ERRCODE = '42501';
    END IF;

    v_branch := COALESCE(p_branch_id, v_prof.branch_id);

    IF v_prof.role IN ('Kasir', 'Admin') AND v_prof.branch_id IS NOT NULL AND v_branch IS DISTINCT FROM v_prof.branch_id THEN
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
      AND (pos IS NULL OR UPPER(pos) LIKE '%CASH%');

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

-- ------------------------------------------------------------------------------
-- 6. Patch fn_record_cashier_money_exchange
-- ------------------------------------------------------------------------------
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
    v_caller_tenant UUID;
    v_caller_branch UUID;
    v_caller_role TEXT;
    v_caller_active BOOLEAN;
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
BEGIN
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi pengguna diperlukan.' USING ERRCODE = '42501';
    END IF;

    SELECT tenant_id, branch_id, LOWER(TRIM(role)), is_active
    INTO v_caller_tenant, v_caller_branch, v_caller_role, v_caller_active
    FROM public.profiles
    WHERE id = v_caller_id;

    IF NOT FOUND OR v_caller_active IS NOT TRUE THEN
        RAISE EXCEPTION 'USER_INACTIVE: Akun staf tidak aktif.' USING ERRCODE = '42501';
    END IF;

    IF p_tenant_id IS NULL OR (
        v_caller_role <> 'super admin'
        AND v_caller_tenant IS DISTINCT FROM p_tenant_id
        AND NOT EXISTS (
            SELECT 1 FROM public.tenant_memberships m
            WHERE m.user_id = v_caller_id AND m.tenant_id = p_tenant_id
        )
    ) THEN
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Akses mutasi kas lintas tenant ditolak.' USING ERRCODE = '42501';
    END IF;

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

    SELECT id, pos, balance INTO v_cash_row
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
        RETURNING id, pos, balance INTO v_cash_row;
    END IF;

    SELECT id, pos, balance INTO v_bank_row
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
        RETURNING id, pos, balance INTO v_bank_row;
    END IF;

    v_bank_pos := v_bank_row.pos;

    -- Credit Bank pocket strictly by LEAST(v_cash_out, v_qris_in) so qris_in < cash_out never fabricates bank balance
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

-- ------------------------------------------------------------------------------
-- 7. Patch pengeluaran UPDATE/DELETE RLS policies to use WIB Asia/Jakarta date
-- ------------------------------------------------------------------------------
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
        OR ((SELECT public.current_user_role()) = 'Kasir' AND branch_id = (SELECT public.current_branch_id()) AND tanggal = (NOW() AT TIME ZONE 'Asia/Jakarta')::date AND id_cashflow IS NULL)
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
        OR ((SELECT public.current_user_role()) = 'Kasir' AND branch_id = (SELECT public.current_branch_id()) AND tanggal = (NOW() AT TIME ZONE 'Asia/Jakarta')::date AND id_cashflow IS NULL)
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
        OR ((SELECT public.current_user_role()) = 'Kasir' AND branch_id = (SELECT public.current_branch_id()) AND tanggal = (NOW() AT TIME ZONE 'Asia/Jakarta')::date AND id_cashflow IS NULL)
    )
);

COMMIT;
