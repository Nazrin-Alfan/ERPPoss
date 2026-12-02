-- ==============================================================================
-- BATCH 1: P0 SECURITY, MULTI-TENANT RLS, TRIGGER & GATEWAY HARDENING
-- ==============================================================================
-- Fixes:
-- 1. Lock WITH CHECK tenant_id ownership on tenant_invitations_update_owner
-- 2. Require email_confirmed_at IS NOT NULL + trusted co-owner claim context
--    in fn_claim_pending_co_owner_invitations & fn_protect_profile_role_and_tenant
-- 3. Restrict public.tenants UPDATE (Owner/Super Admin) & DELETE (Super Admin)
-- 4. Drop 6 undropped legacy permissive RLS policies from migrations 001 & 002
-- 5. Split bank_email_connections & bank_account_bindings FOR ALL into SELECT +
--    tenant-wide write/delete policies so branch Admin cannot DELETE
-- 6. Add tenant_id guards to fn_apply_barang_masuk_to_stock (INSERT OR DELETE)
--    and fn_sync_pengeluaran_to_inventory (avoiding double-decrement)
-- 7. Harden fn_api_query_tenant_data: license check, safe date parsing,
--    void/prive exclusion from OPEX, PENDING exclusion from top items, and
--    branch_id scoping on customers
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Lock tenant_invitations UPDATE policy WITH CHECK to caller's owned tenant
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "tenant_invitations_update_owner" ON public.tenant_invitations;
CREATE POLICY "tenant_invitations_update_owner"
  ON public.tenant_invitations
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = (SELECT auth.uid())
        AND p.is_active IS TRUE
        AND (
          p.role = 'Super Admin'
          OR (p.role = 'Owner' AND p.tenant_id = tenant_invitations.tenant_id)
        )
    )
    OR EXISTS (
      SELECT 1 FROM public.tenant_memberships tm
      WHERE tm.user_id = (SELECT auth.uid())
        AND tm.tenant_id = tenant_invitations.tenant_id
        AND tm.role = 'Owner'
    )
  )
  WITH CHECK (
    status IN ('pending', 'revoked')
    AND (
      EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = (SELECT auth.uid())
          AND p.is_active IS TRUE
          AND (
            p.role = 'Super Admin'
            OR (p.role = 'Owner' AND p.tenant_id = tenant_invitations.tenant_id)
          )
      )
      OR EXISTS (
        SELECT 1 FROM public.tenant_memberships tm
        WHERE tm.user_id = (SELECT auth.uid())
          AND tm.tenant_id = tenant_invitations.tenant_id
          AND tm.role = 'Owner'
      )
    )
  );

-- ------------------------------------------------------------------------------
-- 2. Harden fn_claim_pending_co_owner_invitations & fn_protect_profile_role_and_tenant
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_claim_pending_co_owner_invitations()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_user_email TEXT;
  v_email_confirmed_at TIMESTAMPTZ;
  v_user_meta JSONB;
  v_name TEXT;
  v_has_profile BOOLEAN := FALSE;
  v_inv RECORD;
  v_branch_id UUID;
  v_claimed_count INT := 0;
  v_primary_tenant_id UUID := NULL;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('claimed_count', 0, 'primary_tenant_id', NULL);
  END IF;

  SELECT email, email_confirmed_at, raw_user_meta_data
  INTO v_user_email, v_email_confirmed_at, v_user_meta
  FROM auth.users
  WHERE id = v_uid
  LIMIT 1;

  IF v_user_email IS NULL OR btrim(v_user_email) = '' OR v_email_confirmed_at IS NULL THEN
    RETURN jsonb_build_object('claimed_count', 0, 'primary_tenant_id', NULL);
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = v_uid
  ) INTO v_has_profile;

  v_name := COALESCE(
    NULLIF(btrim(v_user_meta->>'nama'), ''),
    NULLIF(btrim(v_user_meta->>'full_name'), ''),
    split_part(v_user_email, '@', 1)
  );

  FOR v_inv IN
    SELECT id, tenant_id, role
    FROM public.tenant_invitations
    WHERE lower(email) = lower(btrim(v_user_email))
      AND status = 'pending'
      AND expires_at > NOW()
    ORDER BY created_at ASC
    FOR UPDATE
  LOOP
    SELECT id INTO v_branch_id
    FROM public.branches
    WHERE tenant_id = v_inv.tenant_id
    ORDER BY is_main DESC, created_at ASC
    LIMIT 1;

    INSERT INTO public.tenant_memberships (user_id, tenant_id, branch_id, role, is_default)
    VALUES (v_uid, v_inv.tenant_id, v_branch_id, v_inv.role, NOT v_has_profile AND v_claimed_count = 0)
    ON CONFLICT (user_id, tenant_id) DO UPDATE SET
      role = CASE
        WHEN public.tenant_memberships.role = 'Super Admin' THEN 'Super Admin'
        ELSE EXCLUDED.role
      END;

    IF NOT v_has_profile THEN
      -- Mark transaction-local trusted co-owner claim so trg_protect_profile_role allows initial Owner profile creation
      PERFORM pg_catalog.set_config('relaypos.trusted_co_owner_claim', v_uid::text || ':' || v_inv.tenant_id::text, TRUE);
      INSERT INTO public.profiles (id, tenant_id, branch_id, nama, email, role, is_active)
      VALUES (v_uid, v_inv.tenant_id, v_branch_id, v_name, v_user_email, v_inv.role, TRUE)
      ON CONFLICT (id) DO NOTHING;
      v_has_profile := TRUE;
    END IF;

    UPDATE public.tenant_invitations
    SET status = 'accepted',
        accepted_by = v_uid,
        accepted_at = NOW()
    WHERE id = v_inv.id;

    IF v_primary_tenant_id IS NULL THEN
      v_primary_tenant_id := v_inv.tenant_id;
    END IF;
    v_claimed_count := v_claimed_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'claimed_count', v_claimed_count,
    'primary_tenant_id', v_primary_tenant_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_claim_pending_co_owner_invitations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_claim_pending_co_owner_invitations() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_protect_profile_role_and_tenant()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_caller_uid                UUID;
    v_caller_role               VARCHAR(50);
    v_caller_tenant             UUID;
    v_caller_branch             UUID;
    v_active_owner_count        INT;
    v_is_trusted_owner_switch   BOOLEAN := FALSE;
    v_is_trusted_co_owner_claim BOOLEAN := FALSE;
BEGIN
    v_caller_uid    := auth.uid();
    v_caller_role   := public.current_user_role();
    v_caller_tenant := public.current_tenant_id();
    v_caller_branch := public.current_branch_id();

    IF TG_OP = 'DELETE' THEN
        IF v_caller_role NOT IN ('Super Admin', 'Owner') THEN
            RAISE EXCEPTION 'FORBIDDEN_PROFILE_MUTATION: Role "%" tidak diizinkan menghapus profil.', v_caller_role
                USING ERRCODE = '42501';
        END IF;

        IF v_caller_role = 'Owner' AND OLD.tenant_id <> v_caller_tenant THEN
            RAISE EXCEPTION 'FORBIDDEN_CROSS_TENANT_DELETE: Owner tidak dapat menghapus profil di luar tenant sendiri.'
                USING ERRCODE = '42501';
        END IF;

        IF OLD.role = 'Owner' AND v_caller_role = 'Owner' THEN
            RAISE EXCEPTION 'FORBIDDEN_MUTATE_CO_OWNER: Sesama Owner tidak dapat menghapus akun Owner satu sama lain.'
                USING ERRCODE = '42501';
        END IF;

        IF OLD.role = 'Owner' THEN
            PERFORM pg_advisory_xact_lock(hashtext('profile_owner_guard:' || OLD.tenant_id::text)::bigint);
            SELECT COUNT(*) INTO v_active_owner_count
            FROM public.profiles
            WHERE tenant_id = OLD.tenant_id
              AND role = 'Owner'
              AND is_active = TRUE
              AND id <> OLD.id;

            IF v_active_owner_count = 0 THEN
                RAISE EXCEPTION 'LAST_ACTIVE_OWNER_PROTECTED: Tidak dapat menghapus satu-satunya Owner aktif pada tenant ini.'
                    USING ERRCODE = '42501';
            END IF;
        END IF;

        RETURN OLD;
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW.is_active IS NULL THEN
            NEW.is_active := TRUE;
        END IF;

        IF NEW.role = 'Super Admin' AND v_caller_role <> 'Super Admin' THEN
            RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Hanya Super Admin yang berhak membuat profil Super Admin.'
                USING ERRCODE = '42501';
        END IF;

        v_is_trusted_co_owner_claim := COALESCE((
            NEW.role = 'Owner'
            AND v_caller_uid IS NOT NULL
            AND NEW.id = v_caller_uid
            AND COALESCE(pg_catalog.current_setting('relaypos.trusted_co_owner_claim', TRUE), '')
                = (v_caller_uid::text || ':' || NEW.tenant_id::text)
            AND EXISTS (
                SELECT 1
                FROM public.tenant_memberships tm
                WHERE tm.user_id = v_caller_uid
                  AND tm.tenant_id = NEW.tenant_id
                  AND tm.role = 'Owner'
            )
        ), FALSE);

        IF NEW.role = 'Owner' AND v_caller_role NOT IN ('Super Admin', 'Owner') AND v_is_trusted_co_owner_claim IS NOT TRUE THEN
            IF EXISTS (SELECT 1 FROM public.profiles WHERE tenant_id = NEW.tenant_id LIMIT 1) THEN
                RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Penambahan Owner hanya oleh Owner atau Super Admin yang ada.'
                    USING ERRCODE = '42501';
            END IF;
        END IF;

        IF NEW.role = 'Admin Pusat' AND v_caller_role NOT IN ('Super Admin', 'Owner') THEN
            RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Hanya Owner atau Super Admin yang berhak membuat profil Admin Pusat.'
                USING ERRCODE = '42501';
        END IF;

        IF v_caller_role = 'Admin Pusat' AND NEW.role IN ('Super Admin', 'Owner', 'Admin Pusat') THEN
            RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Admin Pusat hanya dapat membuat profil Admin Cabang atau staf operasional.'
                USING ERRCODE = '42501';
        END IF;

        IF v_caller_role = 'Admin' THEN
            IF NEW.role IN ('Super Admin', 'Owner', 'Admin Pusat', 'Admin') THEN
                RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Admin Cabang hanya dapat membuat profil staf operasional (Kasir, Staff Kantor, Karyawan Cuci).'
                    USING ERRCODE = '42501';
            END IF;
            IF v_caller_branch IS NOT NULL AND NEW.branch_id IS DISTINCT FROM v_caller_branch THEN
                RAISE EXCEPTION 'FORBIDDEN_BRANCH_MUTATION: Admin Cabang hanya dapat mendaftarkan staf pada cabangnya sendiri.'
                    USING ERRCODE = '42501';
            END IF;
        END IF;

        IF v_caller_role IN ('Kasir', 'Staff Kantor', 'Karyawan Cuci') THEN
            RAISE EXCEPTION 'FORBIDDEN_PROFILE_MUTATION: Role "%" dilarang membuat profil pengguna baru.', v_caller_role
                USING ERRCODE = '42501';
        END IF;

        IF v_caller_role IN ('Owner', 'Admin Pusat', 'Admin') AND NEW.tenant_id <> v_caller_tenant THEN
            RAISE EXCEPTION 'FORBIDDEN_CROSS_TENANT_INSERT: Tidak dapat membuat profil untuk tenant lain.'
                USING ERRCODE = '42501';
        END IF;

        IF NEW.branch_id IS NOT NULL THEN
            IF NOT EXISTS (
                SELECT 1 FROM public.branches
                WHERE id = NEW.branch_id AND tenant_id = NEW.tenant_id AND is_active = TRUE
            ) THEN
                RAISE EXCEPTION 'INVALID_BRANCH_ASSIGNMENT: branch_id tidak terdaftar atau tidak aktif pada tenant ini.'
                    USING ERRCODE = '23503';
            END IF;
        END IF;

        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF OLD.id IS DISTINCT FROM NEW.id THEN
            RAISE EXCEPTION 'FORBIDDEN_ID_MUTATION: ID profil bersifat mutlak immutable.'
                USING ERRCODE = '42501';
        END IF;

        IF NEW.is_active IS NULL THEN
            RAISE EXCEPTION 'INVALID_PROFILE_STATUS: is_active tidak boleh bernilai NULL.'
                USING ERRCODE = '23502';
        END IF;

        IF v_caller_role IN ('Kasir', 'Staff Kantor', 'Karyawan Cuci') THEN
            IF OLD.id <> v_caller_uid THEN
                RAISE EXCEPTION 'FORBIDDEN_PROFILE_MUTATION: Role "%" tidak dapat memutasi profil pengguna lain.', v_caller_role
                    USING ERRCODE = '42501';
            END IF;
            IF OLD.role IS DISTINCT FROM NEW.role OR
               OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR
               OLD.branch_id IS DISTINCT FROM NEW.branch_id OR
               OLD.is_active IS DISTINCT FROM NEW.is_active OR
               OLD.email IS DISTINCT FROM NEW.email THEN
                RAISE EXCEPTION 'FORBIDDEN_PROFILE_MUTATION: Role "%" hanya diizinkan memperbarui nama profil sendiri.', v_caller_role
                    USING ERRCODE = '42501';
            END IF;
            RETURN NEW;
        END IF;

        IF v_caller_role = 'Admin Pusat' THEN
            IF OLD.tenant_id <> v_caller_tenant THEN
                RAISE EXCEPTION 'FORBIDDEN_CROSS_TENANT_UPDATE: Admin Pusat tidak dapat memutasi profil di luar tenant sendiri.'
                    USING ERRCODE = '42501';
            END IF;
            IF OLD.role IN ('Owner', 'Super Admin') OR (OLD.role = 'Admin Pusat' AND OLD.id <> v_caller_uid) THEN
                RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Admin Pusat dilarang memutasi profil Owner, Super Admin, atau Admin Pusat lain.'
                    USING ERRCODE = '42501';
            END IF;
            IF NEW.role IN ('Owner', 'Super Admin') OR (NEW.role = 'Admin Pusat' AND OLD.role <> 'Admin Pusat') THEN
                RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Admin Pusat dilarang menaikkan role menjadi Owner, Super Admin, atau Admin Pusat.'
                    USING ERRCODE = '42501';
            END IF;
        END IF;

        IF v_caller_role = 'Admin' THEN
            IF OLD.tenant_id <> v_caller_tenant THEN
                RAISE EXCEPTION 'FORBIDDEN_CROSS_TENANT_UPDATE: Admin Cabang tidak dapat memutasi profil di luar tenant sendiri.'
                    USING ERRCODE = '42501';
            END IF;
            IF v_caller_branch IS NOT NULL AND OLD.branch_id IS DISTINCT FROM v_caller_branch THEN
                RAISE EXCEPTION 'FORBIDDEN_BRANCH_MUTATION: Admin Cabang tidak dapat memutasi profil cabang lain.'
                    USING ERRCODE = '42501';
            END IF;
            IF OLD.role IN ('Owner', 'Super Admin', 'Admin Pusat') OR (OLD.role = 'Admin' AND OLD.id <> v_caller_uid) THEN
                RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Admin Cabang dilarang memutasi profil Owner, Super Admin, Admin Pusat, atau Admin lain.'
                    USING ERRCODE = '42501';
            END IF;
            IF NEW.role IN ('Owner', 'Super Admin', 'Admin Pusat') OR (NEW.role = 'Admin' AND OLD.role <> 'Admin') THEN
                RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Admin Cabang dilarang menaikkan role menjadi manajemen.'
                    USING ERRCODE = '42501';
            END IF;
        END IF;

        IF v_caller_role = 'Owner' AND OLD.tenant_id <> v_caller_tenant THEN
            RAISE EXCEPTION 'FORBIDDEN_CROSS_TENANT_UPDATE: Owner tidak dapat memutasi profil di luar tenant sendiri.'
                USING ERRCODE = '42501';
        END IF;

        v_is_trusted_owner_switch := COALESCE((
            v_caller_role = 'Owner'
            AND v_caller_uid IS NOT NULL
            AND OLD.id = v_caller_uid
            AND NEW.id = v_caller_uid
            AND OLD.role = 'Owner'
            AND NEW.role = 'Owner'
            AND OLD.is_active IS TRUE
            AND NEW.is_active IS TRUE
            AND OLD.email IS NOT DISTINCT FROM NEW.email
            AND OLD.nama IS NOT DISTINCT FROM NEW.nama
            AND COALESCE(pg_catalog.current_setting('relaypos.trusted_tenant_switch', TRUE), '')
                = (v_caller_uid::text || ':' || NEW.tenant_id::text)
            AND EXISTS (
                SELECT 1
                FROM public.tenant_memberships tm
                WHERE tm.user_id = v_caller_uid
                  AND tm.tenant_id = NEW.tenant_id
            )
        ), FALSE);

        IF OLD.tenant_id IS DISTINCT FROM NEW.tenant_id THEN
            IF v_caller_role <> 'Super Admin' AND v_is_trusted_owner_switch IS NOT TRUE THEN
                RAISE EXCEPTION 'FORBIDDEN_TENANT_MUTATION: Pemindahan tenant_id hanya dapat dilakukan oleh Super Admin.'
                    USING ERRCODE = '42501';
            END IF;
        END IF;

        IF OLD.role IS DISTINCT FROM NEW.role THEN
            IF v_caller_role NOT IN ('Super Admin', 'Owner', 'Admin Pusat') THEN
                RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Role "%" dilarang mengubah role profil (Role saat ini: %).', v_caller_role, OLD.role
                    USING ERRCODE = '42501';
            END IF;

            IF NEW.role = 'Super Admin' AND v_caller_role <> 'Super Admin' THEN
                RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Hanya Super Admin yang berhak menetapkan role Super Admin.'
                    USING ERRCODE = '42501';
            END IF;

            IF NEW.role = 'Admin Pusat' AND v_caller_role NOT IN ('Super Admin', 'Owner') THEN
                RAISE EXCEPTION 'FORBIDDEN_ROLE_ESCALATION: Hanya Owner atau Super Admin yang berhak menetapkan role Admin Pusat.'
                    USING ERRCODE = '42501';
            END IF;

            IF OLD.role = 'Owner' AND v_caller_role = 'Owner' THEN
                RAISE EXCEPTION 'FORBIDDEN_MUTATE_CO_OWNER: Owner hanya dapat mengubah role akun staf selain Owner.'
                    USING ERRCODE = '42501';
            END IF;

            IF OLD.role = 'Owner' AND NEW.role <> 'Owner' THEN
                PERFORM pg_advisory_xact_lock(hashtext('profile_owner_guard:' || OLD.tenant_id::text)::bigint);
                SELECT COUNT(*) INTO v_active_owner_count
                FROM public.profiles
                WHERE tenant_id = OLD.tenant_id
                  AND role = 'Owner'
                  AND is_active = TRUE
                  AND id <> OLD.id;

                IF v_active_owner_count = 0 THEN
                    RAISE EXCEPTION 'LAST_ACTIVE_OWNER_PROTECTED: Tidak dapat mengubah role satu-satunya Owner aktif pada tenant ini.'
                        USING ERRCODE = '42501';
                END IF;
            END IF;
        END IF;

        IF OLD.branch_id IS DISTINCT FROM NEW.branch_id THEN
            IF v_caller_role NOT IN ('Super Admin', 'Owner', 'Admin Pusat') THEN
                RAISE EXCEPTION 'FORBIDDEN_BRANCH_MUTATION: Role "%" tidak diizinkan mengubah branch_id profil.', v_caller_role
                    USING ERRCODE = '42501';
            END IF;

            IF NEW.branch_id IS NOT NULL THEN
                IF NOT EXISTS (
                    SELECT 1 FROM public.branches
                    WHERE id = NEW.branch_id AND tenant_id = NEW.tenant_id AND is_active = TRUE
                ) THEN
                    RAISE EXCEPTION 'INVALID_BRANCH_ASSIGNMENT: branch_id tujuan tidak terdaftar atau tidak aktif pada tenant ini.'
                        USING ERRCODE = '23503';
                END IF;
            END IF;
        END IF;

        IF OLD.is_active IS DISTINCT FROM NEW.is_active THEN
            IF v_caller_role NOT IN ('Super Admin', 'Owner', 'Admin Pusat', 'Admin') THEN
                RAISE EXCEPTION 'FORBIDDEN_STATUS_MUTATION: Role "%" tidak diizinkan mengubah status aktif profil.', v_caller_role
                    USING ERRCODE = '42501';
            END IF;

            IF OLD.role = 'Owner' AND NEW.is_active IS NOT TRUE THEN
                IF v_caller_role = 'Owner' THEN
                    RAISE EXCEPTION 'FORBIDDEN_MUTATE_CO_OWNER: Sesama Owner tidak dapat menonaktifkan akun Owner satu sama lain.'
                        USING ERRCODE = '42501';
                END IF;

                PERFORM pg_advisory_xact_lock(hashtext('profile_owner_guard:' || OLD.tenant_id::text)::bigint);
                SELECT COUNT(*) INTO v_active_owner_count
                FROM public.profiles
                WHERE tenant_id = OLD.tenant_id
                  AND role = 'Owner'
                  AND is_active = TRUE
                  AND id <> OLD.id;

                IF v_active_owner_count = 0 THEN
                    RAISE EXCEPTION 'LAST_ACTIVE_OWNER_PROTECTED: Tidak dapat menonaktifkan satu-satunya Owner aktif pada tenant ini.'
                        USING ERRCODE = '42501';
                END IF;
            END IF;

            IF v_caller_role = 'Owner' AND OLD.tenant_id <> v_caller_tenant THEN
                RAISE EXCEPTION 'FORBIDDEN_CROSS_TENANT_UPDATE: Owner tidak dapat mengubah status profil di luar tenant sendiri.'
                    USING ERRCODE = '42501';
            END IF;
        END IF;

        RETURN NEW;
    END IF;

    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_protect_profile_role_and_tenant() FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 3. Restrict public.tenants UPDATE (Owner/Super Admin) & DELETE (Super Admin)
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS tenants_update_policy ON public.tenants;
CREATE POLICY tenants_update_policy ON public.tenants
  FOR UPDATE TO authenticated
  USING (
    ((SELECT public.current_user_role())::text = 'Super Admin'::text)
    OR (
      id = (SELECT public.current_tenant_id())
      AND (SELECT public.current_user_role())::text = 'Owner'::text
    )
  )
  WITH CHECK (
    ((SELECT public.current_user_role())::text = 'Super Admin'::text)
    OR (
      id = (SELECT public.current_tenant_id())
      AND (SELECT public.current_user_role())::text = 'Owner'::text
    )
  );

DROP POLICY IF EXISTS tenants_delete_policy ON public.tenants;
CREATE POLICY tenants_delete_policy ON public.tenants
  FOR DELETE TO authenticated
  USING (
    ((SELECT public.current_user_role())::text = 'Super Admin'::text)
  );

-- ------------------------------------------------------------------------------
-- 4. Drop 6 undropped legacy permissive RLS policies from migrations 001 & 002
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS rls_stok_select ON public.stok_barang;
DROP POLICY IF EXISTS rls_stok_mutation ON public.stok_barang;
DROP POLICY IF EXISTS rls_journal_select ON public.journal_entries;
DROP POLICY IF EXISTS rls_coa_select ON public.chart_of_accounts;
DROP POLICY IF EXISTS rls_intelligence_select ON public.intelligence_daily_snapshots;
DROP POLICY IF EXISTS rls_intelligence_insert ON public.intelligence_daily_snapshots;

-- ------------------------------------------------------------------------------
-- 5. Split bank_email_connections & bank_account_bindings FOR ALL policies
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS bank_email_connections_tenant_policy ON public.bank_email_connections;
DROP POLICY IF EXISTS bank_email_connections_select_policy ON public.bank_email_connections;
DROP POLICY IF EXISTS bank_email_connections_insert_policy ON public.bank_email_connections;
DROP POLICY IF EXISTS bank_email_connections_update_policy ON public.bank_email_connections;
DROP POLICY IF EXISTS bank_email_connections_delete_policy ON public.bank_email_connections;

CREATE POLICY bank_email_connections_select_policy
  ON public.bank_email_connections
  FOR SELECT
  TO authenticated
  USING (
    (SELECT public.current_user_role()) = 'Super Admin'
    OR (
      tenant_id = (SELECT public.current_tenant_id())
      AND (SELECT public.fn_is_management_role())
    )
  );

CREATE POLICY bank_email_connections_insert_policy
  ON public.bank_email_connections
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (SELECT public.current_user_role()) = 'Super Admin'
    OR (
      tenant_id = (SELECT public.current_tenant_id())
      AND (SELECT public.fn_is_tenant_wide_manager())
    )
  );

CREATE POLICY bank_email_connections_update_policy
  ON public.bank_email_connections
  FOR UPDATE
  TO authenticated
  USING (
    (SELECT public.current_user_role()) = 'Super Admin'
    OR (
      tenant_id = (SELECT public.current_tenant_id())
      AND (SELECT public.fn_is_tenant_wide_manager())
    )
  )
  WITH CHECK (
    (SELECT public.current_user_role()) = 'Super Admin'
    OR (
      tenant_id = (SELECT public.current_tenant_id())
      AND (SELECT public.fn_is_tenant_wide_manager())
    )
  );

CREATE POLICY bank_email_connections_delete_policy
  ON public.bank_email_connections
  FOR DELETE
  TO authenticated
  USING (
    (SELECT public.current_user_role()) = 'Super Admin'
    OR (
      tenant_id = (SELECT public.current_tenant_id())
      AND (SELECT public.fn_is_tenant_wide_manager())
    )
  );

DROP POLICY IF EXISTS bank_account_bindings_tenant_policy ON public.bank_account_bindings;
DROP POLICY IF EXISTS bank_account_bindings_select_policy ON public.bank_account_bindings;
DROP POLICY IF EXISTS bank_account_bindings_insert_policy ON public.bank_account_bindings;
DROP POLICY IF EXISTS bank_account_bindings_update_policy ON public.bank_account_bindings;
DROP POLICY IF EXISTS bank_account_bindings_delete_policy ON public.bank_account_bindings;

CREATE POLICY bank_account_bindings_select_policy
  ON public.bank_account_bindings
  FOR SELECT
  TO authenticated
  USING (
    (SELECT public.current_user_role()) = 'Super Admin'
    OR (
      tenant_id = (SELECT public.current_tenant_id())
      AND (
        (SELECT public.fn_is_tenant_wide_manager())
        OR (
          (SELECT public.current_user_role()) = 'Admin'
          AND EXISTS (
            SELECT 1 FROM public.pos_balances pb
            WHERE pb.tenant_id = bank_account_bindings.tenant_id
              AND pb.id = bank_account_bindings.pocket_id
              AND pb.branch_id = (SELECT public.current_branch_id())
          )
        )
      )
    )
  );

CREATE POLICY bank_account_bindings_insert_policy
  ON public.bank_account_bindings
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (SELECT public.current_user_role()) = 'Super Admin'
    OR (
      tenant_id = (SELECT public.current_tenant_id())
      AND (SELECT public.fn_is_tenant_wide_manager())
    )
  );

CREATE POLICY bank_account_bindings_update_policy
  ON public.bank_account_bindings
  FOR UPDATE
  TO authenticated
  USING (
    (SELECT public.current_user_role()) = 'Super Admin'
    OR (
      tenant_id = (SELECT public.current_tenant_id())
      AND (SELECT public.fn_is_tenant_wide_manager())
    )
  )
  WITH CHECK (
    (SELECT public.current_user_role()) = 'Super Admin'
    OR (
      tenant_id = (SELECT public.current_tenant_id())
      AND (SELECT public.fn_is_tenant_wide_manager())
    )
  );

CREATE POLICY bank_account_bindings_delete_policy
  ON public.bank_account_bindings
  FOR DELETE
  TO authenticated
  USING (
    (SELECT public.current_user_role()) = 'Super Admin'
    OR (
      tenant_id = (SELECT public.current_tenant_id())
      AND (SELECT public.fn_is_tenant_wide_manager())
    )
  );

-- ------------------------------------------------------------------------------
-- 6. Harden SECURITY DEFINER inventory triggers with tenant_id isolation
--    and single-source-of-truth AFTER DELETE reversal on barang_masuk
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_apply_barang_masuk_to_stock()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_target_id UUID;
    v_tenant_id UUID;
    v_id_barang TEXT;
    v_qty NUMERIC;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_target_id := NEW.id_bahan_baku;
        v_tenant_id := NEW.tenant_id;
        v_id_barang := NEW.id_barang;
        v_qty := COALESCE(NEW.jumlah_masuk, 0);
    ELSIF TG_OP = 'DELETE' THEN
        v_target_id := OLD.id_bahan_baku;
        v_tenant_id := OLD.tenant_id;
        v_id_barang := OLD.id_barang;
        v_qty := COALESCE(OLD.jumlah_masuk, 0);
    ELSE
        RETURN NULL;
    END IF;

    IF v_target_id IS NULL AND v_id_barang IS NOT NULL THEN
        SELECT id INTO v_target_id
        FROM public.stok_barang
        WHERE tenant_id = v_tenant_id
          AND (id_barang = v_id_barang OR id_bahan_baku = v_id_barang)
        LIMIT 1;
    END IF;

    IF v_target_id IS NOT NULL AND v_tenant_id IS NOT NULL THEN
        IF TG_OP = 'INSERT' THEN
            UPDATE public.stok_barang
            SET stok = COALESCE(stok, 0) + v_qty,
                stok_akhir = COALESCE(stok_akhir, stok, 0) + v_qty,
                updated_at = NOW()
            WHERE id = v_target_id
              AND tenant_id = v_tenant_id;
        ELSIF TG_OP = 'DELETE' THEN
            UPDATE public.stok_barang
            SET stok = GREATEST(0, COALESCE(stok, 0) - v_qty),
                stok_akhir = GREATEST(0, COALESCE(stok_akhir, stok, 0) - v_qty),
                updated_at = NOW()
            WHERE id = v_target_id
              AND tenant_id = v_tenant_id;
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_apply_barang_masuk_to_stock ON public.barang_masuk;
CREATE TRIGGER trg_apply_barang_masuk_to_stock
AFTER INSERT OR DELETE ON public.barang_masuk
FOR EACH ROW
EXECUTE FUNCTION public.fn_apply_barang_masuk_to_stock();

REVOKE ALL ON FUNCTION public.fn_apply_barang_masuk_to_stock() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_sync_pengeluaran_to_inventory()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_target_stock RECORD;
    v_item_name TEXT;
    v_unit_price NUMERIC;
    v_qty_delta NUMERIC;
    v_exp_id_str TEXT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.apakah_stok IS TRUE AND NEW.id_bahan_baku IS NOT NULL AND COALESCE(NEW.qty, 0) > 0 THEN
            SELECT id, nama_produk, nama_barang, satuan, COALESCE(harga_beli, harga_satuan, 0) as cost
            INTO v_target_stock
            FROM public.stok_barang
            WHERE id = NEW.id_bahan_baku
              AND tenant_id = NEW.tenant_id
            LIMIT 1;

            IF FOUND THEN
                v_item_name := COALESCE(v_target_stock.nama_produk, v_target_stock.nama_barang, NEW.nama_pengeluaran);
                v_unit_price := ROUND(NEW.nominal / NEW.qty, 4);
                v_exp_id_str := COALESCE(NEW.id_pengeluaran, NEW.id::text);

                -- trg_apply_barang_masuk_to_stock (AFTER INSERT) increments stok_barang atomically
                INSERT INTO public.barang_masuk (
                    id,
                    tenant_id,
                    branch_id,
                    id_pengeluaran,
                    id_bahan_baku,
                    tanggal,
                    nama_produk,
                    nama_barang,
                    jumlah_masuk,
                    harga_satuan,
                    harga_beli,
                    total_harga,
                    total_biaya,
                    created_at
                ) VALUES (
                    gen_random_uuid(),
                    NEW.tenant_id,
                    NEW.branch_id,
                    v_exp_id_str,
                    NEW.id_bahan_baku,
                    NEW.tanggal,
                    v_item_name,
                    v_item_name,
                    NEW.qty,
                    v_unit_price,
                    v_unit_price,
                    NEW.nominal,
                    NEW.nominal,
                    NOW()
                );
            END IF;
        END IF;
        RETURN NEW;

    ELSIF TG_OP = 'UPDATE' THEN
        v_exp_id_str := COALESCE(OLD.id_pengeluaran, OLD.id::text);

        -- 1. Stock -> non-stock: deleting barang_masuk triggers AFTER DELETE stock reversal once
        IF OLD.apakah_stok IS TRUE AND (NEW.apakah_stok IS NOT TRUE OR NEW.id_bahan_baku IS NULL) THEN
            DELETE FROM public.barang_masuk
            WHERE tenant_id = OLD.tenant_id
              AND (id_pengeluaran = v_exp_id_str OR id_pengeluaran = OLD.id::text);

        -- 2. Non-stock -> stock
        ELSIF (OLD.apakah_stok IS NOT TRUE OR OLD.id_bahan_baku IS NULL)
          AND NEW.apakah_stok IS TRUE AND NEW.id_bahan_baku IS NOT NULL AND COALESCE(NEW.qty, 0) > 0 THEN
            SELECT id, nama_produk, nama_barang, satuan INTO v_target_stock
            FROM public.stok_barang
            WHERE id = NEW.id_bahan_baku
              AND tenant_id = NEW.tenant_id
            LIMIT 1;

            IF FOUND THEN
                v_item_name := COALESCE(v_target_stock.nama_produk, v_target_stock.nama_barang, NEW.nama_pengeluaran);
                v_unit_price := ROUND(NEW.nominal / NULLIF(NEW.qty, 0), 4);
                v_exp_id_str := COALESCE(NEW.id_pengeluaran, NEW.id::text);

                INSERT INTO public.barang_masuk (
                    id, tenant_id, branch_id, id_pengeluaran, id_bahan_baku,
                    tanggal, nama_produk, nama_barang, jumlah_masuk, harga_satuan,
                    harga_beli, total_harga, total_biaya, created_at
                ) VALUES (
                    gen_random_uuid(), NEW.tenant_id, NEW.branch_id, v_exp_id_str, NEW.id_bahan_baku,
                    NEW.tanggal, v_item_name, v_item_name, NEW.qty, v_unit_price,
                    v_unit_price, NEW.nominal, NEW.nominal, NOW()
                );
            END IF;

        -- 3. Same stock item: sync qty delta and/or nominal price update
        ELSIF OLD.apakah_stok IS TRUE AND NEW.apakah_stok IS TRUE AND OLD.id_bahan_baku = NEW.id_bahan_baku THEN
            v_qty_delta := COALESCE(NEW.qty, 0) - COALESCE(OLD.qty, 0);
            IF v_qty_delta <> 0 OR NEW.nominal IS DISTINCT FROM OLD.nominal THEN
                UPDATE public.barang_masuk
                SET jumlah_masuk = NEW.qty,
                    harga_satuan = ROUND(NEW.nominal / NULLIF(NEW.qty, 0), 4),
                    harga_beli = ROUND(NEW.nominal / NULLIF(NEW.qty, 0), 4),
                    total_harga = NEW.nominal,
                    total_biaya = NEW.nominal
                WHERE tenant_id = NEW.tenant_id
                  AND (id_pengeluaran = v_exp_id_str OR id_pengeluaran = OLD.id::text);

                IF v_qty_delta <> 0 THEN
                    UPDATE public.stok_barang
                    SET stok = GREATEST(0, COALESCE(stok, 0) + v_qty_delta),
                        stok_akhir = GREATEST(0, COALESCE(stok_akhir, stok, 0) + v_qty_delta),
                        updated_at = NOW()
                    WHERE id = NEW.id_bahan_baku
                      AND tenant_id = NEW.tenant_id;
                END IF;
            END IF;

        -- 4. Switched stock item: delete old barang_masuk (reverses old stock via AFTER DELETE trigger), then insert new
        ELSIF OLD.apakah_stok IS TRUE AND NEW.apakah_stok IS TRUE AND OLD.id_bahan_baku <> NEW.id_bahan_baku THEN
            DELETE FROM public.barang_masuk
            WHERE tenant_id = OLD.tenant_id
              AND (id_pengeluaran = v_exp_id_str OR id_pengeluaran = OLD.id::text);

            IF COALESCE(NEW.qty, 0) > 0 THEN
                SELECT id, nama_produk, nama_barang, satuan INTO v_target_stock
                FROM public.stok_barang
                WHERE id = NEW.id_bahan_baku
                  AND tenant_id = NEW.tenant_id
                LIMIT 1;

                IF FOUND THEN
                    v_item_name := COALESCE(v_target_stock.nama_produk, v_target_stock.nama_barang, NEW.nama_pengeluaran);
                    v_unit_price := ROUND(NEW.nominal / NULLIF(NEW.qty, 0), 4);
                    v_exp_id_str := COALESCE(NEW.id_pengeluaran, NEW.id::text);

                    INSERT INTO public.barang_masuk (
                        id, tenant_id, branch_id, id_pengeluaran, id_bahan_baku,
                        tanggal, nama_produk, nama_barang, jumlah_masuk, harga_satuan,
                        harga_beli, total_harga, total_biaya, created_at
                    ) VALUES (
                        gen_random_uuid(), NEW.tenant_id, NEW.branch_id, v_exp_id_str, NEW.id_bahan_baku,
                        NEW.tanggal, v_item_name, v_item_name, NEW.qty, v_unit_price,
                        v_unit_price, NEW.nominal, NEW.nominal, NOW()
                    );
                END IF;
            END IF;
        END IF;

        RETURN NEW;

    ELSIF TG_OP = 'DELETE' THEN
        IF OLD.apakah_stok IS TRUE AND OLD.id_bahan_baku IS NOT NULL AND COALESCE(OLD.qty, 0) > 0 THEN
            v_exp_id_str := COALESCE(OLD.id_pengeluaran, OLD.id::text);

            -- Deleting barang_masuk triggers trg_apply_barang_masuk_to_stock (AFTER DELETE) once
            DELETE FROM public.barang_masuk
            WHERE tenant_id = OLD.tenant_id
              AND (id_pengeluaran = v_exp_id_str OR id_pengeluaran = OLD.id::text);
        END IF;
        RETURN OLD;
    END IF;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_sync_pengeluaran_to_inventory() FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 7. Harden fn_api_query_tenant_data (license check, safe dates, void/prive/pending, branch customers)
-- ------------------------------------------------------------------------------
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

    -- B. Verify tenant status & active license
    SELECT id, nama, slug, business_type, status
    INTO v_tenant
    FROM public.tenants
    WHERE id = v_key.tenant_id
    LIMIT 1;

    IF NOT FOUND OR LOWER(COALESCE(v_tenant.status, 'active')) IN ('suspended', 'inactive', 'disabled') THEN
        RETURN jsonb_build_object('ok', FALSE, 'status', 403, 'error', 'FORBIDDEN: Status tenant tidak aktif atau ditangguhkan.');
    END IF;

    BEGIN
        PERFORM public.fn_assert_active_tenant_license(v_key.tenant_id);
    EXCEPTION WHEN OTHERS THEN
        RETURN jsonb_build_object('ok', FALSE, 'status', 403, 'error', 'FORBIDDEN: Lisensi tenant tidak aktif atau sudah kadaluarsa.');
    END;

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

    -- Parse common pagination & date params safely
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
    IF v_from_raw IS NOT NULL THEN
        IF v_from_raw !~ '^\d{4}-\d{2}-\d{2}$' THEN
            RETURN jsonb_build_object('ok', FALSE, 'status', 400, 'error', 'INVALID_PARAM: Tanggal from harus berformat YYYY-MM-DD.');
        END IF;
        BEGIN
            v_from_date := v_from_raw::DATE;
        EXCEPTION WHEN OTHERS THEN
            RETURN jsonb_build_object('ok', FALSE, 'status', 400, 'error', 'INVALID_PARAM: Tanggal from/to tidak valid.');
        END;
    END IF;

    v_to_raw := NULLIF(TRIM(COALESCE(v_params->>'to', '')), '');
    IF v_to_raw IS NOT NULL THEN
        IF v_to_raw !~ '^\d{4}-\d{2}-\d{2}$' THEN
            RETURN jsonb_build_object('ok', FALSE, 'status', 400, 'error', 'INVALID_PARAM: Tanggal to harus berformat YYYY-MM-DD.');
        END IF;
        BEGIN
            v_to_date := v_to_raw::DATE;
        EXCEPTION WHEN OTHERS THEN
            RETURN jsonb_build_object('ok', FALSE, 'status', 400, 'error', 'INVALID_PARAM: Tanggal from/to tidak valid.');
        END;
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
          AND LOWER(COALESCE(jenis, '')) NOT LIKE '%transfer%'
          AND LOWER(COALESCE(jenis, '')) NOT LIKE '%mutasi internal%'
          AND LOWER(COALESCE(jenis, '')) NOT LIKE '%casbon%'
          AND LOWER(COALESCE(kategori, '')) <> 'tukar uang'
          AND LOWER(COALESCE(kategori, '')) NOT LIKE '%prive%'
          AND LOWER(COALESCE(kategori, '')) NOT LIKE '%void%'
          AND LOWER(COALESCE(kategori, '')) NOT LIKE '%pembatalan%';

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
              AND LOWER(COALESCE(jenis, '')) NOT LIKE '%transfer%'
              AND LOWER(COALESCE(jenis, '')) NOT LIKE '%mutasi internal%'
              AND LOWER(COALESCE(jenis, '')) NOT LIKE '%casbon%'
              AND LOWER(COALESCE(kategori, '')) <> 'tukar uang'
              AND LOWER(COALESCE(kategori, '')) NOT LIKE '%prive%'
              AND LOWER(COALESCE(kategori, '')) NOT LIKE '%void%'
              AND LOWER(COALESCE(kategori, '')) NOT LIKE '%pembatalan%'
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
              AND UPPER(COALESCE(status, '')) NOT IN ('BATAL', 'CANCELLED', 'PENDING')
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
              AND UPPER(COALESCE(status, '')) NOT IN ('BATAL', 'CANCELLED', 'PENDING')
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
    -- 6. CUSTOMERS (Zero-PII Segmented Loyalty Summary, branch-scoped)
    -- =========================================================================
    IF v_resource = 'customers' THEN
        v_search := NULLIF(TRIM(COALESCE(v_params->>'search', '')), '');

        SELECT COUNT(*)
        INTO v_total
        FROM public.crm_customers c
        WHERE c.tenant_id = v_tenant_id
          AND (v_search IS NULL OR c.model_kendaraan ILIKE '%' || v_search || '%')
          AND (
              v_branch_id IS NULL
              OR EXISTS (
                  SELECT 1 FROM public.carwash cw_b
                  WHERE cw_b.tenant_id = c.tenant_id
                    AND cw_b.branch_id = v_branch_id
                    AND UPPER(REPLACE(cw_b.plat, ' ', '')) = UPPER(REPLACE(c.plat, ' ', ''))
                    AND UPPER(COALESCE(cw_b.status, '')) NOT IN ('BATAL', 'CANCELLED', 'PENDING')
              )
          );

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
                  AND (v_branch_id IS NULL OR cw.branch_id = v_branch_id)
                  AND UPPER(REPLACE(cw.plat, ' ', '')) = UPPER(REPLACE(c.plat, ' ', ''))
                  AND UPPER(COALESCE(cw.status, '')) NOT IN ('BATAL', 'CANCELLED', 'PENDING')
            ) agg ON TRUE
            WHERE c.tenant_id = v_tenant_id
              AND (v_search IS NULL OR c.model_kendaraan ILIKE '%' || v_search || '%')
              AND (
                  v_branch_id IS NULL
                  OR EXISTS (
                      SELECT 1 FROM public.carwash cw_b
                      WHERE cw_b.tenant_id = c.tenant_id
                        AND cw_b.branch_id = v_branch_id
                        AND UPPER(REPLACE(cw_b.plat, ' ', '')) = UPPER(REPLACE(c.plat, ' ', ''))
                        AND UPPER(COALESCE(cw_b.status, '')) NOT IN ('BATAL', 'CANCELLED', 'PENDING')
                  )
              )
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
