import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createLocalClient } from '../localDbEngine'
import { ROLES, hasPermission } from '../../constants/roles'

const ROOT = process.cwd()

describe('Tenant API Key Management & Lean AI Agent Gateway (TDD)', () => {
  let db

  beforeEach(() => {
    db = createLocalClient()
    db.erp.resetDatabase()
  })

  it('TC_API_01: restricts CAN_MANAGE_API_KEYS strictly to Super Admin, Owner, and Admin Pusat (even with roleOverrides)', () => {
    const maliciousOverrides = {
      Admin: { CAN_MANAGE_API_KEYS: true },
      Kasir: { CAN_MANAGE_API_KEYS: true },
      'Staff Kantor': { CAN_MANAGE_API_KEYS: true },
      'Karyawan Cuci': { CAN_MANAGE_API_KEYS: true }
    }

    expect(hasPermission(ROLES.SUPER_ADMIN, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(true)
    expect(hasPermission(ROLES.OWNER, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(true)
    expect(hasPermission(ROLES.ADMIN_PUSAT, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(true)

    expect(hasPermission(ROLES.ADMIN, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(false)
    expect(hasPermission(ROLES.KASIR, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(false)
    expect(hasPermission(ROLES.STAFF_KANTOR, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(false)
    expect(hasPermission(ROLES.KARYAWAN_CUCI, 'CAN_MANAGE_API_KEYS', maliciousOverrides)).toBe(false)
  })

  it('TC_API_02: Owner can create (with read:insights) & revoke tenant API key, stores SHA-256 hash, and rejects cross-tenant & non-privileged roles', async () => {
    const { data: ownerLogin } = await db.auth.signInWithPassword({
      email: 'owner@relaypos.com',
      password: 'password123'
    })
    const ownerTenantId = ownerLogin.user.tenant_id

    const createRes = await db.rpc('fn_create_tenant_api_key', {
      p_tenant_id: ownerTenantId,
      p_name: 'AI Agent Claude & ChatGPT',
      p_scopes: ['read:insights', 'read:sales', 'read:cashflow', 'read:inventory', 'read:shifts', 'read:customers'],
      p_branch_id: null,
      p_expires_in_days: 90
    })

    expect(createRes.error).toBeNull()
    expect(createRes.data?.success).toBe(true)
    const rawKey = createRes.data?.api_key
    expect(typeof rawKey).toBe('string')
    expect(rawKey.startsWith('rpos_live_')).toBe(true)
    expect(rawKey.length).toBeGreaterThanOrEqual(32)

    const record = createRes.data?.record
    expect(record?.tenant_id).toBe(ownerTenantId)
    expect(record?.name).toBe('AI Agent Claude & ChatGPT')
    expect(record?.is_active).toBe(true)
    expect(record?.scopes).toContain('read:insights')
    expect(record?.scopes).toHaveLength(6)

    // Verify stored row uses SHA-256 hash and NEVER stores plaintext rawKey
    const expectedHash = crypto.createHash('sha256').update(rawKey).digest('hex')
    const { data: storedRows } = await db.from('tenant_api_keys').select('*')
    const stored = (storedRows || []).find((r) => r.id === record.id)
    expect(stored).toBeDefined()
    expect(stored.key_hash).toBe(expectedHash)
    expect(stored.key_hash).not.toBe(rawKey)
    expect(stored.key_prefix).toBe(rawKey.slice(0, 18))

    // Cross-tenant create must fail with TENANT_FORBIDDEN
    const crossTenantRes = await db.rpc('fn_create_tenant_api_key', {
      p_tenant_id: '00000000-0000-4000-8000-000000009999',
      p_name: 'Cross Tenant Attack',
      p_scopes: ['read:insights']
    })
    expect(crossTenantRes.error).toBeTruthy()
    expect(String(crossTenantRes.error.message)).toMatch(/TENANT_FORBIDDEN/i)

    // Admin (Cabang) & Kasir must be rejected with FORBIDDEN
    await db.auth.signInWithPassword({ email: 'admin@relaypos.com', password: 'password123' })
    const adminRes = await db.rpc('fn_create_tenant_api_key', {
      p_tenant_id: ownerTenantId,
      p_name: 'Admin Cabang Attempt',
      p_scopes: ['read:sales']
    })
    expect(adminRes.error).toBeTruthy()
    expect(String(adminRes.error.message)).toMatch(/FORBIDDEN/i)

    await db.auth.signInWithPassword({ email: 'kasir@relaypos.com', password: 'password123' })
    const kasirRevokeRes = await db.rpc('fn_revoke_tenant_api_key', {
      p_tenant_id: ownerTenantId,
      p_key_id: record.id
    })
    expect(kasirRevokeRes.error).toBeTruthy()
    expect(String(kasirRevokeRes.error.message)).toMatch(/FORBIDDEN/i)

    // Owner revokes key cleanly
    await db.auth.signInWithPassword({ email: 'owner@relaypos.com', password: 'password123' })
    const revokeRes = await db.rpc('fn_revoke_tenant_api_key', {
      p_tenant_id: ownerTenantId,
      p_key_id: record.id
    })
    expect(revokeRes.error).toBeNull()
    expect(revokeRes.data?.success).toBe(true)
    expect(revokeRes.data?.is_active).toBe(false)

    const { data: afterRows } = await db.from('tenant_api_keys').select('*')
    const updatedRow = (afterRows || []).find((r) => r.id === record.id)
    expect(updatedRow?.is_active).toBe(false)
    expect(updatedRow?.revoked_at).toBeTruthy()
  })

  it('TC_API_03: SQL migrations enforce DB-level isolation, real schema columns, Zero-PII, and throttled last_used_at', () => {
    const mig1 = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261201000001_tenant_api_keys.sql'), 'utf8')
    expect(mig1).toContain('CREATE TABLE IF NOT EXISTS public.tenant_api_keys')
    expect(mig1).toContain('fn_is_tenant_wide_manager()')
    expect(mig1).toMatch(/REVOKE\s+INSERT,\s*UPDATE,\s*DELETE\s+ON\s+TABLE\s+public\.tenant_api_keys\s+FROM\s+authenticated/i)

    const mig2Path = path.join(ROOT, 'supabase/migrations/20261201000002_ai_agent_gateway_lean.sql')
    expect(fs.existsSync(mig2Path)).toBe(true)
    const mig2 = fs.readFileSync(mig2Path, 'utf8')

    expect(mig2).toContain('fn_api_query_tenant_data')
    expect(mig2).toContain('read:insights')
    expect(mig2).toContain('id_barang')
    expect(mig2).toContain("INTERVAL '5 minutes'")
    expect(mig2).toMatch(/REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.fn_api_query_tenant_data[\s\S]*FROM\s+PUBLIC,\s*anon,\s*authenticated/i)
    expect(mig2).toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.fn_api_query_tenant_data[\s\S]*TO\s+service_role/i)

    // Regression guards for ponytail-review bugs #1, #2, #3
    expect(mig2).not.toContain('subscription_status')
    expect(mig2).not.toMatch(/\bsku\b/i)
    expect(mig2).not.toContain('no_telepon')
    expect(mig2).not.toContain('no_whatsapp')
  })

  it('TC_API_04: Gateway runtime handles public OpenAPI 3.1, auth/UUID validation, REST endpoints, and MCP JSON-RPC tools', async () => {
    const { createTenantApiHandler } = await import('../../../supabase/functions/tenant-api/gateway.ts')
    const invokeQuery = vi.fn(async ({ keyHash, resource, params }) => ({
      ok: true,
      status: 200,
      payload: {
        success: true,
        resource,
        echo_hash_len: keyHash.length,
        params
      }
    }))

    const handler = createTenantApiHandler({ invokeQuery })
    const validKey = 'rpos_live_1234567890abcdef1234567890abcdef12345678'
    const expectedHash = crypto.createHash('sha256').update(validKey).digest('hex')

    // 1. Public GET /v1/openapi.json MUST work WITHOUT x-api-key (ChatGPT Custom GPT import)
    const openApiRes = await handler(new Request('https://example.supabase.co/functions/v1/tenant-api/v1/openapi.json'))
    expect(openApiRes.status).toBe(200)
    const openApiBody = await openApiRes.json()
    expect(openApiBody.openapi).toBe('3.1.0')
    expect(openApiBody.paths['/v1/ai/briefing']).toBeDefined()
    expect(openApiBody.paths['/v1/sales']).toBeDefined()
    expect(openApiBody.paths['/v1/cashflow']).toBeDefined()
    expect(openApiBody.paths['/v1/inventory']).toBeDefined()
    expect(openApiBody.paths['/v1/shifts']).toBeDefined()
    expect(openApiBody.paths['/v1/customers']).toBeDefined()
    expect(invokeQuery).not.toHaveBeenCalled()

    // 2. Protected REST endpoint without API key returns 401
    const unauthRes = await handler(new Request('https://example.supabase.co/functions/v1/tenant-api/v1/sales'))
    expect(unauthRes.status).toBe(401)

    // 3. Invalid branch_id UUID rejected with 400 BEFORE hitting DB
    const badBranchRes = await handler(
      new Request('https://example.supabase.co/functions/v1/tenant-api/v1/sales?branch_id=not-a-uuid', {
        headers: { 'x-api-key': validKey }
      })
    )
    expect(badBranchRes.status).toBe(400)
    expect(invokeQuery).not.toHaveBeenCalled()

    // 4. Valid GET /v1/ai/briefing calls invokeQuery with SHA-256 hash and resource 'briefing'
    const briefRes = await handler(
      new Request('https://example.supabase.co/functions/v1/tenant-api/v1/ai/briefing?days=30', {
        headers: { 'x-api-key': validKey }
      })
    )
    expect(briefRes.status).toBe(200)
    expect(invokeQuery).toHaveBeenCalledWith({
      keyHash: expectedHash,
      resource: 'briefing',
      params: expect.objectContaining({ days: 30 })
    })

    // 5. MCP initialize & tools/list
    const initRes = await handler(
      new Request('https://example.supabase.co/functions/v1/tenant-api/mcp', {
        method: 'POST',
        headers: { 'x-api-key': validKey, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
      })
    )
    expect(initRes.status).toBe(200)
    const initJson = await initRes.json()
    expect(initJson.result?.serverInfo?.name).toBe('relaypos-tenant-api')
    expect(initJson.result?.capabilities?.tools).toBeDefined()

    const listRes = await handler(
      new Request('https://example.supabase.co/functions/v1/tenant-api/mcp', {
        method: 'POST',
        headers: { Authorization: `Bearer ${validKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
      })
    )
    expect(listRes.status).toBe(200)
    const listJson = await listRes.json()
    const toolNames = (listJson.result?.tools || []).map((t) => t.name)
    expect(toolNames).toEqual([
      'get_business_briefing',
      'get_sales',
      'get_cashflow',
      'get_inventory',
      'get_shift_closings',
      'get_customer_segments'
    ])
    expect(listJson.result.tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true)

    // 6. MCP tools/call invokes invokeQuery cleanly & propagates error flag
    const callRes = await handler(
      new Request('https://example.supabase.co/functions/v1/tenant-api/mcp', {
        method: 'POST',
        headers: { 'x-api-key': validKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'get_inventory', arguments: { low_stock: true, limit: 25 } }
        })
      })
    )
    expect(callRes.status).toBe(200)
    const callJson = await callRes.json()
    expect(callJson.result?.isError).toBeFalsy()
    expect(invokeQuery).toHaveBeenLastCalledWith({
      keyHash: expectedHash,
      resource: 'inventory',
      params: expect.objectContaining({ low_stock: true, limit: 25 })
    })

    invokeQuery.mockResolvedValueOnce({ ok: false, status: 403, error: 'FORBIDDEN: Missing scope' })
    const errCallRes = await handler(
      new Request('https://example.supabase.co/functions/v1/tenant-api/mcp', {
        method: 'POST',
        headers: { 'x-api-key': validKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'get_sales', arguments: {} }
        })
      })
    )
    const errCallJson = await errCallRes.json()
    expect(errCallJson.result?.isError).toBe(true)
  })
})
