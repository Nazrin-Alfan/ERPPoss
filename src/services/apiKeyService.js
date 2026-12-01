import { supabase } from '../supabaseClient'

export const API_KEY_SCOPES = [
  {
    key: 'read:insights',
    label: 'Ringkasan AI 360° (Briefing)',
    endpoint: '/v1/ai/briefing',
    description: 'KPI bisnis deterministik Zero-PII: omzet Cash/QRIS, OPEX, laba bersih, saldo kantong, stok kritis, & shift.'
  },
  {
    key: 'read:sales',
    label: 'Penjualan & Struk',
    endpoint: '/v1/sales',
    description: 'Data struk transaksi POS beserta rincian item Cafe & Carwash.'
  },
  {
    key: 'read:cashflow',
    label: 'Arus Kas & Saldo Kantong',
    endpoint: '/v1/cashflow',
    description: 'Mutasi kas masuk/keluar serta saldo terkini Cash, QRIS, & Bank.'
  },
  {
    key: 'read:inventory',
    label: 'Stok & Inventori Gudang',
    endpoint: '/v1/inventory',
    description: 'Daftar stok bahan baku, merchandise, dan ambang batas stok minimum.'
  },
  {
    key: 'read:shifts',
    label: 'Rekap Tutup Shift Kasir',
    endpoint: '/v1/shifts',
    description: 'Histori tutup kasir harian, modal awal, tunai, QRIS, dan selisih laci.'
  },
  {
    key: 'read:customers',
    label: 'Pelanggan & CRM',
    endpoint: '/v1/customers',
    description: 'Profil pelanggan, plat kendaraan, jumlah kunjungan, dan loyalty.'
  }
]

export const ALL_API_SCOPE_KEYS = API_KEY_SCOPES.map((s) => s.key)

export function getTenantApiBaseUrl() {
  const envUrl = String(import.meta.env?.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '')
  if (envUrl && envUrl.startsWith('http')) {
    return `${envUrl}/functions/v1/tenant-api`
  }
  return 'https://jutidxobdedygmjngmcq.supabase.co/functions/v1/tenant-api'
}

export const apiKeyService = {
  async listKeys({ tenantId }) {
    if (!tenantId) return []
    const { data, error } = await supabase
      .from('tenant_api_keys')
      .select('id, tenant_id, branch_id, name, key_prefix, scopes, is_active, expires_at, last_used_at, created_at, revoked_at')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })

    if (error) throw error
    return Array.isArray(data) ? data : []
  },

  async listBranches({ tenantId }) {
    if (!tenantId) return []
    const { data, error } = await supabase
      .from('branches')
      .select('id, nama, kode, is_active')
      .eq('tenant_id', tenantId)
      .eq('is_active', true)
      .order('nama', { ascending: true })

    if (error) return []
    return Array.isArray(data) ? data : []
  },

  async createKey({
    tenantId,
    name,
    scopes = ALL_API_SCOPE_KEYS,
    branchId = null,
    expiresInDays = null
  }) {
    if (!tenantId) throw new Error('Tenant aktif tidak ditemukan.')
    const { data, error } = await supabase.rpc('fn_create_tenant_api_key', {
      p_tenant_id: tenantId,
      p_name: name,
      p_scopes: scopes,
      p_branch_id: branchId || null,
      p_expires_in_days: expiresInDays ? Number(expiresInDays) : null
    })
    if (error) throw error
    return data
  },

  async revokeKey({ tenantId, keyId }) {
    if (!tenantId || !keyId) throw new Error('Parameter pencabutan API Key tidak lengkap.')
    const { data, error } = await supabase.rpc('fn_revoke_tenant_api_key', {
      p_tenant_id: tenantId,
      p_key_id: keyId
    })
    if (error) throw error
    return data
  }
}

export default apiKeyService
