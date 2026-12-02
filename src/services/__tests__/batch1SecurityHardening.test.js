import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('Batch 1: P0 Security, RLS, Triggers & Edge Function Hardening', () => {
  it('removes legacy google-sheets-sync edge function completely', () => {
    const legacyDir = path.join(ROOT, 'supabase/functions/google-sheets-sync')
    expect(fs.existsSync(legacyDir)).toBe(false)
  })

  it('requires x-erpposs-webhook-secret unconditionally in bank-email-sync and avoids default sender_verified=true', () => {
    const fnSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/bank-email-sync/index.ts'), 'utf8')
    expect(fnSrc).not.toMatch(/if\s*\(\s*webhookSecret\s*\)\s*\{/)
    expect(fnSrc).not.toMatch(/sender_verified\s*=\s*true/)
    expect(fnSrc).toContain('if (!webhookSecret)')
    expect(fnSrc).toContain('timingSafeEqualStr')
    expect(fnSrc).toContain('p_sender_verified: sender_verified === true')
    expect(fnSrc).toContain('status: 401')
  })

  it('authenticates MCP initialize, ping, and tools/list against DB key check without double-calling tools/call', async () => {
    const { createTenantApiHandler } = await import('../../../supabase/functions/tenant-api/gateway.ts')
    const validKey = 'rpos_live_1234567890abcdef1234567890abcdef12345678'
    const revokedKey = 'rpos_live_revoked000000000000000000000000000000000'

    const invokeQuery = vi.fn(async ({ resource, params }) => {
      if (params?._reject) return { ok: false, status: 403, error: 'REVOKED' }
      return { ok: true, status: 200, payload: { resource } }
    })

    const rejectedHandler = createTenantApiHandler({
      invokeQuery: vi.fn(async () => ({ ok: false, status: 403, error: 'FORBIDDEN: API key ini telah dicabut.' }))
    })

    for (const method of ['initialize', 'ping', 'tools/list', 'notifications/initialized']) {
      const res = await rejectedHandler(
        new Request('https://example.supabase.co/functions/v1/tenant-api/mcp', {
          method: 'POST',
          headers: { 'x-api-key': revokedKey, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} })
        })
      )
      expect(res.status).toBe(403)
    }

    const validHandler = createTenantApiHandler({ invokeQuery })
    const initRes = await validHandler(
      new Request('https://example.supabase.co/functions/v1/tenant-api/mcp', {
        method: 'POST',
        headers: { 'x-api-key': validKey, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
      })
    )
    expect(initRes.status).toBe(200)
    expect(invokeQuery).toHaveBeenCalledTimes(1)

    invokeQuery.mockClear()
    const callRes = await validHandler(
      new Request('https://example.supabase.co/functions/v1/tenant-api/mcp', {
        method: 'POST',
        headers: { 'x-api-key': validKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_sales', arguments: { limit: 10 } }
        })
      })
    )
    expect(callRes.status).toBe(200)
    expect(invokeQuery).toHaveBeenCalledTimes(1)
  })

  it('hardens RLS policies, co-owner onboarding, stock triggers, and tenant-api RPC in 20261202000001 migration', () => {
    const sqlPath = path.join(ROOT, 'supabase/migrations/20261202000001_p0_security_rls_and_trigger_hardening.sql')
    expect(fs.existsSync(sqlPath)).toBe(true)
    const sql = fs.readFileSync(sqlPath, 'utf8')

    // 1. tenant_invitations_update_owner WITH CHECK tenant ownership
    expect(sql).toMatch(/CREATE POLICY "tenant_invitations_update_owner"[\s\S]*WITH CHECK\s*\(\s*status IN \('pending', 'revoked'\)\s*AND\s*\(/i)

    // 2. Co-owner claim email verification + trusted claim guard in fn_protect_profile_role_and_tenant
    expect(sql).toContain('v_email_confirmed_at IS NULL')
    expect(sql).toContain("set_config('relaypos.trusted_co_owner_claim'")
    expect(sql).toContain('v_is_trusted_co_owner_claim')

    // 3. public.tenants UPDATE/DELETE role checks
    expect(sql).toMatch(/CREATE POLICY tenants_update_policy[\s\S]*current_user_role\(\)\)::text = 'Owner'/i)
    expect(sql).toMatch(/CREATE POLICY tenants_delete_policy[\s\S]*current_user_role\(\)\)::text = 'Super Admin'[\s\S]*\);/i)

    // 4. All 6 legacy permissive policies dropped
    for (const pol of [
      'rls_stok_select ON public.stok_barang',
      'rls_stok_mutation ON public.stok_barang',
      'rls_journal_select ON public.journal_entries',
      'rls_coa_select ON public.chart_of_accounts',
      'rls_intelligence_select ON public.intelligence_daily_snapshots',
      'rls_intelligence_insert ON public.intelligence_daily_snapshots'
    ]) {
      expect(sql).toContain(`DROP POLICY IF EXISTS ${pol};`)
    }

    // 5. Split FOR DELETE policies on bank tables restricted to fn_is_tenant_wide_manager()
    expect(sql).toMatch(/CREATE POLICY bank_email_connections_delete_policy[\s\S]*FOR DELETE[\s\S]*fn_is_tenant_wide_manager\(\)/i)
    expect(sql).toMatch(/CREATE POLICY bank_account_bindings_delete_policy[\s\S]*FOR DELETE[\s\S]*fn_is_tenant_wide_manager\(\)/i)

    // 6. Stock triggers enforce tenant_id and avoid double-decrement in fn_sync_pengeluaran_to_inventory
    expect(sql).toContain('AFTER INSERT OR DELETE ON public.barang_masuk')
    expect(sql).toMatch(/WHERE id = v_target_id\s+AND tenant_id = v_tenant_id;/i)
    const syncFnMatch = sql.match(/CREATE OR REPLACE FUNCTION public\.fn_sync_pengeluaran_to_inventory\(\)[\s\S]*?\$function\$|CREATE OR REPLACE FUNCTION public\.fn_sync_pengeluaran_to_inventory\(\)[\s\S]*?\$\$;/)
    expect(syncFnMatch).not.toBeNull()
    const syncFnBody = syncFnMatch[0]
    expect(syncFnBody).not.toContain('COALESCE(stok, 0) - COALESCE(OLD.qty, 0)')
    expect(syncFnBody).toContain('AND tenant_id = NEW.tenant_id')
    expect(syncFnBody).toContain('WHERE tenant_id = OLD.tenant_id')

    // 7. fn_api_query_tenant_data hardening
    expect(sql).toContain('fn_assert_active_tenant_license(v_key.tenant_id)')
    expect(sql).toContain('INVALID_PARAM: Tanggal from/to tidak valid.')
    expect(sql).toContain("NOT LIKE '%prive%'")
    expect(sql).toContain("NOT LIKE '%pembatalan%'")
    expect(sql).toContain("NOT IN ('BATAL', 'CANCELLED', 'PENDING')")
    expect(sql).toContain('cw.branch_id = v_branch_id')
  })
})
