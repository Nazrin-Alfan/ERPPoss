-- ==============================================================================
-- MIGRATION: 20261130000001_p0_security_rls_and_fk_indexes.sql
-- PURPOSE  : P0 Live Security & Performance Advisor Remediation:
--            1. Revoke anon/PUBLIC EXECUTE on SECURITY DEFINER RPC
--               fn_claim_pending_co_owner_invitations().
--            2. Consolidate overlapping permissive policies on public.tenants
--               and optimize RLS initplan calls with (SELECT ...) across
--               tenants, tenant_licenses, tenant_memberships, and beta_feedback.
--            3. Add covering indexes on all 13 unindexed foreign keys.
-- ==============================================================================

-- 1. Lock down SECURITY DEFINER RPC from anon/PUBLIC execution
REVOKE ALL ON FUNCTION public.fn_claim_pending_co_owner_invitations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_claim_pending_co_owner_invitations() TO authenticated, service_role;

-- 2. Consolidate multiple permissive SELECT policies + initplan on public.tenants
DROP POLICY IF EXISTS tenant_isolation_tenants ON public.tenants;
DROP POLICY IF EXISTS tenants_select_member_policy ON public.tenants;
DROP POLICY IF EXISTS tenants_insert_policy ON public.tenants;
DROP POLICY IF EXISTS tenants_update_policy ON public.tenants;
DROP POLICY IF EXISTS tenants_delete_policy ON public.tenants;

CREATE POLICY tenants_select_member_policy ON public.tenants
  FOR SELECT TO authenticated
  USING (
    ((SELECT public.current_user_role())::text = 'Super Admin'::text)
    OR (id = (SELECT public.current_tenant_id()))
    OR (EXISTS (
      SELECT 1 FROM public.tenant_memberships m
      WHERE m.tenant_id = tenants.id AND m.user_id = (SELECT auth.uid())
    ))
  );

CREATE POLICY tenants_insert_policy ON public.tenants
  FOR INSERT TO authenticated
  WITH CHECK (
    (id = (SELECT public.current_tenant_id()))
    OR ((SELECT public.current_user_role())::text = 'Super Admin'::text)
  );

CREATE POLICY tenants_update_policy ON public.tenants
  FOR UPDATE TO authenticated
  USING (
    (id = (SELECT public.current_tenant_id()))
    OR ((SELECT public.current_user_role())::text = 'Super Admin'::text)
  )
  WITH CHECK (
    (id = (SELECT public.current_tenant_id()))
    OR ((SELECT public.current_user_role())::text = 'Super Admin'::text)
  );

CREATE POLICY tenants_delete_policy ON public.tenants
  FOR DELETE TO authenticated
  USING (
    (id = (SELECT public.current_tenant_id()))
    OR ((SELECT public.current_user_role())::text = 'Super Admin'::text)
  );

-- 3. Fix auth_rls_initplan warnings on tenant_licenses, tenant_memberships, beta_feedback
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
          WHERE m.tenant_id = tenant_licenses.tenant_id AND m.user_id = (SELECT auth.uid())
        ))
      )
    )
  );

DROP POLICY IF EXISTS tenant_memberships_select_policy ON public.tenant_memberships;
CREATE POLICY tenant_memberships_select_policy ON public.tenant_memberships
  FOR SELECT TO authenticated
  USING (
    (user_id = (SELECT auth.uid()))
    OR ((SELECT public.current_user_role())::text = 'Super Admin'::text)
  );

DROP POLICY IF EXISTS beta_feedback_insert_policy ON public.beta_feedback;
CREATE POLICY beta_feedback_insert_policy ON public.beta_feedback
  FOR INSERT TO authenticated
  WITH CHECK (
    (user_id = (SELECT auth.uid()))
    AND (
      (tenant_id IS NULL)
      OR (tenant_id = (SELECT public.current_tenant_id()))
      OR (EXISTS (
        SELECT 1 FROM public.tenant_memberships m
        WHERE m.tenant_id = beta_feedback.tenant_id AND m.user_id = (SELECT auth.uid())
      ))
    )
  );

DROP POLICY IF EXISTS beta_feedback_select_policy ON public.beta_feedback;
CREATE POLICY beta_feedback_select_policy ON public.beta_feedback
  FOR SELECT TO authenticated
  USING (
    ((SELECT public.current_user_role())::text = 'Super Admin'::text)
    OR (user_id = (SELECT auth.uid()))
  );

-- 4. Covering indexes for all 13 unindexed foreign keys
CREATE INDEX IF NOT EXISTS idx_beta_feedback_tenant_id ON public.beta_feedback (tenant_id);
CREATE INDEX IF NOT EXISTS idx_carwash_anggota_1_id ON public.carwash (anggota_1_id);
CREATE INDEX IF NOT EXISTS idx_carwash_anggota_2_id ON public.carwash (anggota_2_id);
CREATE INDEX IF NOT EXISTS idx_cashier_shift_closings_branch_id ON public.cashier_shift_closings (branch_id);
CREATE INDEX IF NOT EXISTS idx_cashier_shift_closings_closed_by ON public.cashier_shift_closings (closed_by);
CREATE INDEX IF NOT EXISTS idx_karyawan_kantor_profile_id ON public.karyawan_kantor (profile_id);
CREATE INDEX IF NOT EXISTS idx_kasir_profile_id ON public.kasir (profile_id);
CREATE INDEX IF NOT EXISTS idx_resep_carwash_package_id ON public.resep (carwash_package_id);
CREATE INDEX IF NOT EXISTS idx_resep_menu_id ON public.resep (menu_id);
CREATE INDEX IF NOT EXISTS idx_resep_stok_barang_id ON public.resep (stok_barang_id);
CREATE INDEX IF NOT EXISTS idx_tenant_invitations_accepted_by ON public.tenant_invitations (accepted_by);
CREATE INDEX IF NOT EXISTS idx_tenant_invitations_invited_by ON public.tenant_invitations (invited_by);
CREATE INDEX IF NOT EXISTS idx_tenant_memberships_branch_id ON public.tenant_memberships (branch_id);
