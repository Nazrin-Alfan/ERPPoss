import { describe, it, expect } from 'vitest'
import React from 'react'
import { renderToString } from 'react-dom/server'
import TenantApiKeyManager from '../TenantApiKeyManager.jsx'

describe('TenantApiKeyManager SSR Render Component Test', () => {
  it('TC_01: Renders API key manager, 6 scopes (incl. AI briefing), MCP/OpenAPI quick-connect, and key list', () => {
    const html = renderToString(
      React.createElement(TenantApiKeyManager, {
        tenantId: 'tenant_test_1',
        initialKeys: [
          {
            id: 'key_1',
            tenant_id: 'tenant_test_1',
            branch_id: null,
            name: 'Integrasi Dashboard BI',
            key_prefix: 'rpos_live_abcd1234',
            scopes: ['read:insights', 'read:sales', 'read:cashflow', 'read:inventory', 'read:shifts', 'read:customers'],
            is_active: true,
            expires_at: null,
            last_used_at: null,
            created_at: new Date().toISOString()
          }
        ]
      })
    )

    expect(html).toContain('API Key')
    expect(html).toContain('/v1/ai/briefing')
    expect(html).toContain('/v1/sales')
    expect(html).toContain('/v1/cashflow')
    expect(html).toContain('/v1/inventory')
    expect(html).toContain('/v1/shifts')
    expect(html).toContain('/v1/customers')
    expect(html).toContain('/mcp')
    expect(html).toContain('/v1/openapi.json')
    expect(html).toContain('Integrasi Dashboard BI')
    expect(html).toContain('rpos_live_abcd1234')
    expect(html).toContain('Generate API Key')
  })
})
