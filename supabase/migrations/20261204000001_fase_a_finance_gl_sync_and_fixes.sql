-- ==============================================================================
-- FASE A: FINANCE GL SYNC, CASHIER EXPENSE SYNC, FINANCE SUMMARY & MANUAL RPCS
-- ==============================================================================
-- Fixes:
-- P0-1: Sync public.pengeluaran (INSERT/UPDATE/DELETE) atomically to cashflow
--       ('SALDO CASH') and journal_entries (reversal-safe for POSTED entries),
--       plus align fn_close_cashier_shift & fn_get_cashier_shift_preview filter
--       for legacy pos = 'Kasir' and pos = 'SALDO CASH'.
-- P0-2: Post balanced double-entry GL journal in fn_record_cashier_money_exchange
--       and recreate public.finance_summary (security_invoker) excluding
--       non-operating transfers, prive, and void reversals.
-- P0-3: Add atomic fn_record_manual_cashflow & fn_mutate_manual_cashflow RPCs
--       for Finance.jsx and OwnerWithdrawalModal.jsx.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Seed COA 4202 (Pendapatan Lain-lain) for existing tenants
-- ------------------------------------------------------------------------------
INSERT INTO public.chart_of_accounts (tenant_id, kode_akun, nama_akun, tipe, kategori, saldo_normal, saldo_awal, is_active)
SELECT t.id, '4202', 'Pendapatan Lain-lain', 'PENDAPATAN', 'Pendapatan Lainnya', 'KREDIT', 0.0000, TRUE
FROM public.tenants t
ON CONFLICT (tenant_id, kode_akun) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 2. Internal Shared GL Helpers (Atomic Journal Post + Safe Contra-Reversal)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._fn_resolve_coa_id(
    p_tenant_id UUID,
    p_codes TEXT[]
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_code TEXT;
    v_acc_id UUID;
BEGIN
    FOREACH v_code IN ARRAY p_codes LOOP
        SELECT id INTO v_acc_id
        FROM public.chart_of_accounts
        WHERE tenant_id = p_tenant_id
          AND kode_akun = v_code
          AND COALESCE(is_active, TRUE) IS TRUE
        LIMIT 1;
        IF v_acc_id IS NOT NULL THEN
            RETURN v_acc_id;
        END IF;
    END LOOP;

    -- Auto-ensure 4202 if requested and missing on newly provisioned tenants
    IF '4202' = ANY(p_codes) THEN
        INSERT INTO public.chart_of_accounts (tenant_id, kode_akun, nama_akun, tipe, kategori, saldo_normal, saldo_awal, is_active)
        VALUES (p_tenant_id, '4202', 'Pendapatan Lain-lain', 'PENDAPATAN', 'Pendapatan Lainnya', 'KREDIT', 0.0000, TRUE)
        ON CONFLICT (tenant_id, kode_akun) DO NOTHING;

        SELECT id INTO v_acc_id
        FROM public.chart_of_accounts
        WHERE tenant_id = p_tenant_id AND kode_akun = '4202'
        LIMIT 1;
    END IF;

    RETURN v_acc_id;
END;
$$;

REVOKE ALL ON FUNCTION public._fn_resolve_coa_id(UUID, TEXT[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._fn_post_balanced_journal(
    p_tenant_id UUID,
    p_branch_id UUID,
    p_entry_no TEXT,
    p_date DATE,
    p_memo TEXT,
    p_lines JSONB,
    p_created_by UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_journal_id UUID;
    v_total_debit NUMERIC(18, 4) := 0;
    v_total_credit NUMERIC(18, 4) := 0;
    v_line JSONB;
    v_acc_id UUID;
    v_dr NUMERIC(18, 4);
    v_cr NUMERIC(18, 4);
BEGIN
    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
        RETURN NULL;
    END IF;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
        v_acc_id := NULLIF(v_line->>'account_id', '')::uuid;
        v_dr := ROUND(COALESCE((v_line->>'debit')::numeric, 0), 4);
        v_cr := ROUND(COALESCE((v_line->>'credit')::numeric, 0), 4);
        IF v_acc_id IS NULL THEN
            RETURN NULL;
        END IF;
        v_total_debit := v_total_debit + v_dr;
        v_total_credit := v_total_credit + v_cr;
    END LOOP;

    IF v_total_debit <= 0 OR ABS(v_total_debit - v_total_credit) > 0.001 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_VIOLATION: Jurnal % tidak seimbang (Dr %, Cr %).', p_entry_no, v_total_debit, v_total_credit;
    END IF;

    v_journal_id := gen_random_uuid();
    INSERT INTO public.journal_entries (
        id, tenant_id, branch_id, entry_no, date, memo, total_amount, status, created_by, created_at
    ) VALUES (
        v_journal_id, p_tenant_id, p_branch_id, p_entry_no, COALESCE(p_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::date),
        COALESCE(NULLIF(BTRIM(p_memo), ''), 'Auto-journal ERP'), v_total_debit, 'DRAFT', p_created_by, NOW()
    );

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
        INSERT INTO public.journal_entry_lines (
            id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
        ) VALUES (
            gen_random_uuid(), p_tenant_id, v_journal_id, (v_line->>'account_id')::uuid,
            ROUND(COALESCE((v_line->>'debit')::numeric, 0), 4),
            ROUND(COALESCE((v_line->>'credit')::numeric, 0), 4),
            COALESCE(NULLIF(BTRIM(v_line->>'memo'), ''), p_memo),
            NOW()
        );
    END LOOP;

    UPDATE public.journal_entries
    SET status = 'POSTED'
    WHERE id = v_journal_id AND tenant_id = p_tenant_id;

    RETURN v_journal_id;
END;
$$;

REVOKE ALL ON FUNCTION public._fn_post_balanced_journal(UUID, UUID, TEXT, DATE, TEXT, JSONB, UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._fn_reverse_unreversed_journals(
    p_tenant_id UUID,
    p_branch_id UUID,
    p_entry_pattern TEXT,
    p_date DATE,
    p_reason TEXT,
    p_created_by UUID DEFAULT NULL
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_orig RECORD;
    v_rev_id UUID;
    v_line RECORD;
    v_count INT := 0;
BEGIN
    FOR v_orig IN
        SELECT je.id, je.branch_id, je.entry_no, je.total_amount
        FROM public.journal_entries je
        WHERE je.tenant_id = p_tenant_id
          AND je.status = 'POSTED'
          AND je.entry_no LIKE p_entry_pattern
          AND NOT EXISTS (
              SELECT 1 FROM public.journal_entries r
              WHERE r.tenant_id = p_tenant_id
                AND r.entry_no = 'JE-REV-' || je.entry_no
          )
    LOOP
        v_rev_id := gen_random_uuid();
        INSERT INTO public.journal_entries (
            id, tenant_id, branch_id, entry_no, date, memo, total_amount, status, created_by, created_at
        ) VALUES (
            v_rev_id, p_tenant_id, COALESCE(v_orig.branch_id, p_branch_id),
            'JE-REV-' || v_orig.entry_no,
            COALESCE(p_date, (NOW() AT TIME ZONE 'Asia/Jakarta')::date),
            'Reversal ' || v_orig.entry_no || ': ' || COALESCE(NULLIF(BTRIM(p_reason), ''), 'Koreksi / Hapus'),
            v_orig.total_amount, 'DRAFT', p_created_by, NOW()
        );

        FOR v_line IN
            SELECT account_id, debit, credit, memo
            FROM public.journal_entry_lines
            WHERE tenant_id = p_tenant_id AND journal_entry_id = v_orig.id
        LOOP
            INSERT INTO public.journal_entry_lines (
                id, tenant_id, journal_entry_id, account_id, debit, credit, memo, created_at
            ) VALUES (
                gen_random_uuid(), p_tenant_id, v_rev_id, v_line.account_id,
                v_line.credit, v_line.debit, 'REV: ' || COALESCE(v_line.memo, v_orig.entry_no), NOW()
            );
        END LOOP;

        UPDATE public.journal_entries
        SET status = 'POSTED'
        WHERE id = v_rev_id AND tenant_id = p_tenant_id;

        v_count := v_count + 1;
    END LOOP;

    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public._fn_reverse_unreversed_journals(UUID, UUID, TEXT, DATE, TEXT, UUID) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 3. P0-1: Atomic Sync Trigger public.pengeluaran -> cashflow ('SALDO CASH') + GL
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
            -- Resolve target pocket (default SALDO CASH for cashier drawer expenses)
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

        -- Post balanced GL journal entry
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

            UPDATE public.cashflow
            SET tanggal = NEW.tanggal,
                keterangan_transaksi = 'Pengeluaran ' || COALESCE(NEW.jenis, 'Kasir') || ' (' || COALESCE(NEW.kategori, '-') || '): ' || COALESCE(NEW.nama_pengeluaran, ''),
                jenis = COALESCE(NEW.jenis, jenis),
                kategori = COALESCE(NEW.kategori, kategori),
                pengeluaran = COALESCE(NEW.nominal, 0),
                apakah_stok = COALESCE(NEW.apakah_stok, FALSE),
                id_bahan_baku = NEW.id_bahan_baku,
                qty = COALESCE(NEW.qty, 0)
            WHERE tenant_id = OLD.tenant_id
              AND (id = OLD.id_cashflow OR id_sumber IN (v_exp_ref, OLD.id::text));

            IF COALESCE(NEW.nominal, 0) > 0 AND LOWER(COALESCE(NEW.jenis, '')) NOT LIKE '%pindah%' THEN
                SELECT id, pos, account_id INTO v_cash_pocket
                FROM public.pos_balances
                WHERE tenant_id = NEW.tenant_id
                  AND (pos = 'SALDO CASH' OR UPPER(COALESCE(tipe, '')) = 'CASH')
                  AND (branch_id = NEW.branch_id OR branch_id IS NULL)
                ORDER BY (pos = 'SALDO CASH') DESC, (branch_id = NEW.branch_id) DESC NULLS LAST
                LIMIT 1;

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

DROP TRIGGER IF EXISTS trg_sync_pengeluaran_to_cashflow_and_gl ON public.pengeluaran;
CREATE TRIGGER trg_sync_pengeluaran_to_cashflow_and_gl
BEFORE INSERT ON public.pengeluaran
FOR EACH ROW
EXECUTE FUNCTION public.fn_sync_pengeluaran_to_cashflow_and_gl();

DROP TRIGGER IF EXISTS trg_sync_pengeluaran_to_cashflow_and_gl_ud ON public.pengeluaran;
CREATE TRIGGER trg_sync_pengeluaran_to_cashflow_and_gl_ud
AFTER UPDATE OR DELETE ON public.pengeluaran
FOR EACH ROW
EXECUTE FUNCTION public.fn_sync_pengeluaran_to_cashflow_and_gl();

REVOKE ALL ON FUNCTION public.fn_sync_pengeluaran_to_cashflow_and_gl() FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 4. P0-1 Shift Closing & Preview Parity: Include pos = 'Kasir' and 'SALDO CASH'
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

    PERFORM public.fn_assert_active_tenant_license(p_tenant_id);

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

-- ------------------------------------------------------------------------------
-- 5. P0-2: fn_record_cashier_money_exchange + Double-Entry GL & finance_summary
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
    v_coa_kas UUID;
    v_coa_bank UUID;
    v_coa_other_inc UUID;
    v_coa_exp UUID;
    v_lines JSONB := '[]'::jsonb;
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

    -- Post balanced double-entry GL journal (Dr 1102 Bank, Cr 1101 Kas, plus fee/shortfall)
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

DROP VIEW IF EXISTS public.finance_summary;
CREATE OR REPLACE VIEW public.finance_summary
WITH (security_invoker = true) AS
SELECT
    tenant_id,
    COALESCE(SUM(
        CASE
            WHEN LOWER(COALESCE(jenis, '')) NOT LIKE '%pindah%'
             AND LOWER(COALESCE(jenis, '')) NOT LIKE '%transfer%'
             AND LOWER(COALESCE(jenis, '')) NOT LIKE '%mutasi internal%'
             AND LOWER(COALESCE(kategori, '')) <> 'tukar uang'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%prive%'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%penarikan owner%'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%void%'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%pembatalan%'
             AND UPPER(COALESCE(id_sumber, '')) NOT LIKE 'CF-VOID-%'
            THEN COALESCE(pemasukan, 0)
            ELSE 0
        END
    ), 0)::NUMERIC(18, 4) AS total_pemasukan,
    COALESCE(SUM(
        CASE
            WHEN LOWER(COALESCE(jenis, '')) NOT LIKE '%pindah%'
             AND LOWER(COALESCE(jenis, '')) NOT LIKE '%transfer%'
             AND LOWER(COALESCE(jenis, '')) NOT LIKE '%mutasi internal%'
             AND LOWER(COALESCE(kategori, '')) <> 'tukar uang'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%prive%'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%penarikan owner%'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%void%'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%pembatalan%'
             AND UPPER(COALESCE(id_sumber, '')) NOT LIKE 'CF-VOID-%'
            THEN COALESCE(pengeluaran, 0)
            ELSE 0
        END
    ), 0)::NUMERIC(18, 4) AS total_pengeluaran,
    COALESCE(SUM(
        CASE
            WHEN LOWER(COALESCE(jenis, '')) NOT LIKE '%pindah%'
             AND LOWER(COALESCE(jenis, '')) NOT LIKE '%transfer%'
             AND LOWER(COALESCE(jenis, '')) NOT LIKE '%mutasi internal%'
             AND LOWER(COALESCE(kategori, '')) <> 'tukar uang'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%prive%'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%penarikan owner%'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%void%'
             AND LOWER(COALESCE(kategori, '')) NOT LIKE '%pembatalan%'
             AND UPPER(COALESCE(id_sumber, '')) NOT LIKE 'CF-VOID-%'
            THEN COALESCE(pemasukan, 0) - COALESCE(pengeluaran, 0)
            ELSE 0
        END
    ), 0)::NUMERIC(18, 4) AS laba_bersih
FROM public.cashflow
GROUP BY tenant_id;

REVOKE ALL ON public.finance_summary FROM PUBLIC, anon;
GRANT SELECT ON public.finance_summary TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6. P0-3: Atomic RPCs for Finance.jsx & OwnerWithdrawalModal.jsx
-- ------------------------------------------------------------------------------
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
    v_prof RECORD;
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
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi pengguna diperlukan.' USING ERRCODE = '42501';
    END IF;

    SELECT tenant_id, branch_id, role, is_active
    INTO v_prof
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR v_prof.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'USER_INACTIVE: Akun staf tidak aktif.' USING ERRCODE = '42501';
    END IF;

    IF p_tenant_id IS NULL OR (
        v_prof.role <> 'Super Admin'
        AND v_prof.tenant_id IS DISTINCT FROM p_tenant_id
        AND NOT EXISTS (
            SELECT 1 FROM public.tenant_memberships tm
            WHERE tm.user_id = v_uid AND tm.tenant_id = p_tenant_id
        )
    ) THEN
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Akses buku kas lintas tenant ditolak.' USING ERRCODE = '42501';
    END IF;

    IF v_mode = 'PRIVE' AND v_prof.role NOT IN ('Super Admin', 'Owner') THEN
        RAISE EXCEPTION 'FORBIDDEN: Hanya Owner atau Super Admin yang dapat menarik prive.' USING ERRCODE = '42501';
    ELSIF v_prof.role NOT IN ('Super Admin', 'Owner', 'Admin Pusat', 'Admin') THEN
        RAISE EXCEPTION 'FORBIDDEN: Peran ini tidak berwenang mencatat mutasi buku kas.' USING ERRCODE = '42501';
    END IF;

    PERFORM public.fn_assert_active_tenant_license(p_tenant_id);

    IF v_nominal <= 0 THEN
        RAISE EXCEPTION 'INVALID_AMOUNT: Nominal transaksi harus lebih besar dari 0.';
    END IF;

    v_branch := COALESCE(p_branch_id, v_prof.branch_id);
    IF v_branch IS NULL THEN
        SELECT id INTO v_branch
        FROM public.branches
        WHERE tenant_id = p_tenant_id AND is_active IS TRUE
        ORDER BY is_main DESC NULLS LAST, created_at ASC
        LIMIT 1;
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

    -- EXPENSE / INCOME / PRIVE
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
    v_prof RECORD;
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
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Sesi pengguna diperlukan.' USING ERRCODE = '42501';
    END IF;

    SELECT tenant_id, branch_id, role, is_active
    INTO v_prof
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR v_prof.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'USER_INACTIVE: Akun staf tidak aktif.' USING ERRCODE = '42501';
    END IF;

    IF p_tenant_id IS NULL OR (
        v_prof.role <> 'Super Admin'
        AND v_prof.tenant_id IS DISTINCT FROM p_tenant_id
        AND NOT EXISTS (
            SELECT 1 FROM public.tenant_memberships tm
            WHERE tm.user_id = v_uid AND tm.tenant_id = p_tenant_id
        )
    ) THEN
        RAISE EXCEPTION 'TENANT_FORBIDDEN: Akses mutasi cashflow lintas tenant ditolak.' USING ERRCODE = '42501';
    END IF;

    IF v_prof.role NOT IN ('Super Admin', 'Owner', 'Admin Pusat') THEN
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

    IF COALESCE(v_cf.id_sumber, '') ~ '^(CF-POS-|CF-SETTLE-|CF-VOID-|EXCH-|BANK-IMP-)'
       OR COALESCE(v_cf.id_cashflow, '') ~ '^(CF-POS-|CF-SETTLE-|CF-VOID-|EXCH-|CF-BNK-)' THEN
        RAISE EXCEPTION 'SYSTEM_CASHFLOW_PROTECTED: Transaksi otomatis POS/Bank harus dibatalkan lewat menu Void/Modul asalnya.';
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

    -- UPDATE
    v_new_tanggal := COALESCE(NULLIF(BTRIM(p_payload->>'tanggal'), '')::date, v_cf.tanggal);
    v_new_ket := COALESCE(NULLIF(BTRIM(p_payload->>'keterangan_transaksi'), ''), v_cf.keterangan_transaksi);
    v_new_jenis := COALESCE(NULLIF(BTRIM(p_payload->>'jenis'), ''), v_cf.jenis);
    v_new_kategori := COALESCE(NULLIF(BTRIM(p_payload->>'kategori'), ''), v_cf.kategori);
    v_new_pos := COALESCE(NULLIF(BTRIM(p_payload->>'pos'), ''), v_cf.pos);
    v_new_inc := ROUND(COALESCE((p_payload->>'pemasukan')::numeric, v_cf.pemasukan, 0), 4);
    v_new_exp := ROUND(COALESCE((p_payload->>'pengeluaran')::numeric, v_cf.pengeluaran, 0), 4);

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
-- 7. Idempotent Backfill for Legacy pengeluaran Rows Without Cashflow Link
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_exp RECORD;
    v_exp_ref TEXT;
    v_pocket RECORD;
    v_cf_uuid UUID;
    v_coa_kas UUID;
    v_coa_debit UUID;
    v_debit_codes TEXT[];
    v_memo TEXT;
    v_entry_no TEXT;
BEGIN
    FOR v_exp IN
        SELECT p.*
        FROM public.pengeluaran p
        WHERE p.id_cashflow IS NULL
          AND COALESCE(p.nominal, 0) > 0
          AND LOWER(COALESCE(p.jenis, '')) NOT LIKE '%pindah%'
          AND LOWER(COALESCE(p.kategori, '')) NOT LIKE '%tukar%'
          AND NOT EXISTS (
              SELECT 1 FROM public.cashflow c
              WHERE c.tenant_id = p.tenant_id
                AND c.id_sumber IN (COALESCE(p.id_pengeluaran, p.id::text), p.id::text)
          )
    LOOP
        v_exp_ref := COALESCE(NULLIF(BTRIM(v_exp.id_pengeluaran), ''), v_exp.id::text);

        SELECT id, pos, account_id INTO v_pocket
        FROM public.pos_balances
        WHERE tenant_id = v_exp.tenant_id
          AND (pos = 'SALDO CASH' OR UPPER(COALESCE(tipe, '')) = 'CASH')
          AND (branch_id = v_exp.branch_id OR branch_id IS NULL)
        ORDER BY (pos = 'SALDO CASH') DESC, (branch_id = v_exp.branch_id) DESC NULLS LAST
        LIMIT 1;

        IF NOT FOUND THEN
            INSERT INTO public.pos_balances (tenant_id, branch_id, pos, label, tipe, balance, color, is_active)
            VALUES (v_exp.tenant_id, v_exp.branch_id, 'SALDO CASH', 'Kas Tunai Laci Kasir', 'CASH', 0.0000, 'emerald', TRUE)
            RETURNING id, pos, account_id INTO v_pocket;
        END IF;

        v_cf_uuid := gen_random_uuid();
        INSERT INTO public.cashflow (
            id, tenant_id, branch_id, pocket_id, id_cashflow, id_sumber, tanggal,
            keterangan_transaksi, jenis, kategori, pemasukan, pengeluaran,
            pos, saldo_kas, apakah_stok, id_bahan_baku, qty, created_at
        ) VALUES (
            v_cf_uuid, v_exp.tenant_id, v_exp.branch_id, v_pocket.id,
            'CF-EXP-' || substr(v_exp.id::text, 1, 8), v_exp_ref, v_exp.tanggal,
            'Pengeluaran ' || COALESCE(v_exp.jenis, 'Kasir') || ' (' || COALESCE(v_exp.kategori, '-') || '): ' || COALESCE(v_exp.nama_pengeluaran, ''),
            COALESCE(v_exp.jenis, 'Pengeluaran Cafe'), COALESCE(v_exp.kategori, 'Operasional'),
            0.0000, v_exp.nominal, COALESCE(v_pocket.pos, 'SALDO CASH'), 0.0000,
            COALESCE(v_exp.apakah_stok, FALSE), v_exp.id_bahan_baku, COALESCE(v_exp.qty, 0), COALESCE(v_exp.created_at, NOW())
        );

        UPDATE public.pengeluaran
        SET id_cashflow = v_cf_uuid
        WHERE id = v_exp.id AND tenant_id = v_exp.tenant_id;

        v_coa_kas := COALESCE(v_pocket.account_id, public._fn_resolve_coa_id(v_exp.tenant_id, ARRAY['1101', '1001']));
        IF v_exp.apakah_stok IS TRUE THEN
            v_debit_codes := ARRAY['1103', '5101', '6102'];
        ELSIF LOWER(COALESCE(v_exp.kategori, '') || ' ' || COALESCE(v_exp.jenis, '')) ~ '(gaji|komisi|casbon|kasbon|upah)' THEN
            v_debit_codes := ARRAY['6101', '6102'];
        ELSE
            v_debit_codes := ARRAY['6102', '6101'];
        END IF;
        v_coa_debit := public._fn_resolve_coa_id(v_exp.tenant_id, v_debit_codes);

        IF v_coa_kas IS NOT NULL AND v_coa_debit IS NOT NULL THEN
            v_memo := 'Backfill Pengeluaran POS (' || COALESCE(v_exp.kategori, '-') || '): ' || COALESCE(v_exp.nama_pengeluaran, '');
            v_entry_no := 'JE-EXP-' || substr(v_exp.id::text, 1, 12) || '-BF';
            IF NOT EXISTS (
                SELECT 1 FROM public.journal_entries je
                WHERE je.tenant_id = v_exp.tenant_id AND je.entry_no LIKE 'JE-EXP-' || substr(v_exp.id::text, 1, 12) || '%'
            ) THEN
                PERFORM public._fn_post_balanced_journal(
                    v_exp.tenant_id, v_exp.branch_id, v_entry_no, v_exp.tanggal, v_memo,
                    jsonb_build_array(
                        jsonb_build_object('account_id', v_coa_debit, 'debit', v_exp.nominal, 'credit', 0, 'memo', v_memo),
                        jsonb_build_object('account_id', v_coa_kas, 'debit', 0, 'credit', v_exp.nominal, 'memo', 'Kas Keluar POS')
                    ),
                    NULL
                );
            END IF;
        END IF;
    END LOOP;
END $$;

COMMIT;
