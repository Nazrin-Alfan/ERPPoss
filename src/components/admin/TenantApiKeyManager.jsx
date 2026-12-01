import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  Check,
  CheckCircle,
  Copy,
  Key,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  X
} from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import {
  ALL_API_SCOPE_KEYS,
  API_KEY_SCOPES,
  apiKeyService,
  getTenantApiBaseUrl
} from '../../services/apiKeyService'
import { ConfirmDialog } from '../ui/ConfirmDialog'

export default function TenantApiKeyManager({ tenantId: propTenantId = null, initialKeys = null }) {
  const { activeTenant, profile } = useAuth()
  const effectiveTenantId = propTenantId || activeTenant?.id || profile?.tenant_id || null
  const baseApiUrl = useMemo(() => getTenantApiBaseUrl(), [])

  const [keys, setKeys] = useState(Array.isArray(initialKeys) ? initialKeys : [])
  const [branches, setBranches] = useState([])
  const [loading, setLoading] = useState(!Array.isArray(initialKeys))
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')

  // Form state for new API Key
  const [keyName, setKeyName] = useState('')
  const [selectedScopes, setSelectedScopes] = useState(ALL_API_SCOPE_KEYS)
  const [selectedBranchId, setSelectedBranchId] = useState('')
  const [expiresInDays, setExpiresInDays] = useState('')

  // One-time revealed secret & copy status
  const [revealedKey, setRevealedKey] = useState(null)
  const [copiedId, setCopiedId] = useState('')
  const [agentGuideTab, setAgentGuideTab] = useState('claude')
  const [revokeTarget, setRevokeTarget] = useState(null)
  const [revoking, setRevoking] = useState(false)

  const loadData = useCallback(async () => {
    if (!effectiveTenantId) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const [keyRows, branchRows] = await Promise.all([
        apiKeyService.listKeys({ tenantId: effectiveTenantId }),
        apiKeyService.listBranches({ tenantId: effectiveTenantId })
      ])
      setKeys(keyRows)
      setBranches(branchRows)
    } catch (err) {
      setError(err?.message || 'Gagal memuat daftar API Key tenant.')
    } finally {
      setLoading(false)
    }
  }, [effectiveTenantId])

  useEffect(() => {
    if (!Array.isArray(initialKeys)) {
      loadData()
    }
  }, [loadData, initialKeys])

  const branchNameMap = useMemo(() => {
    const map = new Map()
    ;(branches || []).forEach((b) => map.set(b.id, b.nama || b.kode || b.id))
    return map
  }, [branches])

  const handleToggleScope = (scopeKey) => {
    setSelectedScopes((prev) =>
      prev.includes(scopeKey)
        ? prev.filter((item) => item !== scopeKey)
        : [...prev, scopeKey]
    )
  }

  const handleCopyText = async (text, tag) => {
    if (!text || !navigator?.clipboard) return
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(tag)
      setTimeout(() => setCopiedId(''), 2000)
    } catch {
      // Clipboard fallback ignored cleanly
    }
  }

  const handleCreateKey = async (e) => {
    e.preventDefault()
    setError('')
    setFeedback('')

    if (!keyName.trim()) {
      setError('Nama API Key wajib diisi (misalnya: Integrasi Akuntansi).')
      return
    }
    if (selectedScopes.length === 0) {
      setError('Pilih minimal 1 izin endpoint API.')
      return
    }

    setSubmitting(true)
    try {
      const res = await apiKeyService.createKey({
        tenantId: effectiveTenantId,
        name: keyName.trim(),
        scopes: selectedScopes,
        branchId: selectedBranchId || null,
        expiresInDays: expiresInDays ? Number(expiresInDays) : null
      })

      if (!res?.api_key) {
        throw new Error('Server tidak mengembalikan API Key baru.')
      }

      setRevealedKey({
        apiKey: res.api_key,
        name: res.record?.name || keyName.trim(),
        scopes: res.record?.scopes || selectedScopes
      })
      setKeyName('')
      setSelectedBranchId('')
      setExpiresInDays('')
      setFeedback('API Key baru berhasil dibuat. Segera salin key karena hanya ditampilkan 1 kali.')
      await loadData()
    } catch (err) {
      setError(err?.message || 'Gagal membuat API Key baru.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return
    setRevoking(true)
    setError('')
    setFeedback('')
    try {
      await apiKeyService.revokeKey({
        tenantId: effectiveTenantId,
        keyId: revokeTarget.id
      })
      setRevokeTarget(null)
      setFeedback(`API Key "${revokeTarget.name}" telah dicabut dan tidak bisa digunakan lagi.`)
      await loadData()
    } catch (err) {
      setError(err?.message || 'Gagal mencabut API Key.')
    } finally {
      setRevoking(false)
    }
  }

  const formatTimestamp = (iso) => {
    if (!iso) return 'Belum pernah'
    try {
      return new Date(iso).toLocaleString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      })
    } catch {
      return iso
    }
  }

  const openApiUrl = `${baseApiUrl}/v1/openapi.json`
  const mcpUrl = `${baseApiUrl}/mcp`

  const agentSnippet = useMemo(() => {
    const displayKey = revealedKey?.apiKey || 'rpos_live_TEMPEL_API_KEY_ANDA'
    if (agentGuideTab === 'chatgpt') {
      return `1. Buka ChatGPT > Create GPT > Actions > Import from URL\n2. Masukkan URL:\n   ${openApiUrl}\n3. Authentication: API Key > Custom Header Name: x-api-key\n4. Tempel Key:\n   ${displayKey}`
    }
    if (agentGuideTab === 'gemini') {
      return `// Gemini CLI (~/.gemini/settings.json) — bukan Gemini Web konsumen\n{\n  "mcpServers": {\n    "relaypos": {\n      "httpUrl": "${mcpUrl}",\n      "headers": {\n        "x-api-key": "${displayKey}"\n      }\n    }\n  }\n}`
    }
    if (agentGuideTab === 'curl') {
      return `curl -s "${baseApiUrl}/v1/ai/briefing?days=30" \\\n  -H "x-api-key: ${displayKey}"`
    }
    return `// Claude / Antigravity Remote MCP Config\n{\n  "mcpServers": {\n    "relaypos": {\n      "type": "streamable-http",\n      "url": "${mcpUrl}",\n      "headers": {\n        "x-api-key": "${displayKey}"\n      }\n    }\n  }\n}`
  }, [agentGuideTab, baseApiUrl, mcpUrl, openApiUrl, revealedKey])

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="bg-surface border border-border shadow-sm p-5 rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Key size={20} className="text-primary" />
            <h3 className="text-lg font-black text-foreground uppercase tracking-wide">
              API Key &amp; Integrasi Data Tenant
            </h3>
          </div>
          <p className="text-xs text-muted mt-1">
            Khusus Owner &amp; Admin Pusat. Gunakan API Key read-only untuk menarik data Penjualan, Cashflow, Stok, Shift, dan CRM toko ini ke sistem eksternal.
          </p>
        </div>

        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-subsurface hover:bg-surface-hover border border-border text-xs font-bold text-foreground flex items-center gap-2 transition-all active:scale-[0.98] cursor-pointer shrink-0"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          <span>Muat Ulang</span>
        </button>
      </div>

      {/* Feedback & Error Banner */}
      {error && (
        <div className="p-3.5 rounded-xl bg-destructive-bg border border-destructive/30 text-destructive text-xs font-medium flex items-center gap-2">
          <AlertCircle size={16} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div className="p-3.5 rounded-xl bg-success-bg border border-success/30 text-success text-xs font-medium flex items-center gap-2">
          <CheckCircle size={16} className="shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {/* One-time Newly Generated Key Reveal */}
      {revealedKey && (
        <div className="bg-warning-bg border border-warning/40 rounded-2xl p-5 space-y-3 shadow-sm animate-slide-up">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2 text-warning font-bold text-sm">
              <ShieldCheck size={18} />
              <span>Salin API Key Baru Anda ({revealedKey.name})</span>
            </div>
            <button
              type="button"
              onClick={() => setRevealedKey(null)}
              aria-label="Tutup panel API key baru"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-muted hover:text-foreground hover:bg-surface/60 cursor-pointer"
            >
              <X size={15} />
            </button>
          </div>
          <p className="text-xs text-foreground">
            Demi keamanan, kunci ini <strong>hanya ditampilkan 1 kali</strong> dan tidak disimpan dalam bentuk teks asli di server.
          </p>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <code className="flex-1 px-3.5 py-2.5 rounded-xl bg-surface border border-border font-mono text-xs text-foreground break-all select-all">
              {revealedKey.apiKey}
            </code>
            <button
              type="button"
              onClick={() => handleCopyText(revealedKey.apiKey, 'raw-key')}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover text-primary-foreground text-xs font-bold flex items-center justify-center gap-1.5 transition-all active:scale-[0.98] cursor-pointer shrink-0"
            >
              {copiedId === 'raw-key' ? <Check size={14} /> : <Copy size={14} />}
              <span>{copiedId === 'raw-key' ? 'Tersalin!' : 'Salin API Key'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Main 2-column grid: Create Form & Endpoint Docs */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Form Create API Key */}
        <form
          onSubmit={handleCreateKey}
          className="lg:col-span-2 bg-surface border border-border shadow-sm rounded-2xl p-5 space-y-4"
        >
          <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
            <Plus size={16} className="text-primary" />
            <span>Buat API Key Baru</span>
          </h4>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-1">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-muted mb-1">
                Nama Integrasi <span className="text-destructive">*</span>
              </label>
              <input
                type="text"
                maxLength={100}
                placeholder="Mis. Power BI / Akuntansi"
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 bg-subsurface border border-border rounded-xl text-xs text-foreground placeholder:text-muted-dark focus:outline-none focus:border-ring"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-muted mb-1">
                Batasi Cabang (Opsional)
              </label>
              <select
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 bg-subsurface border border-border rounded-xl text-xs text-foreground focus:outline-none focus:border-ring"
              >
                <option value="">Semua Cabang Tenant</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nama || b.kode}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-muted mb-1">
                Masa Berlaku
              </label>
              <select
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 bg-subsurface border border-border rounded-xl text-xs text-foreground focus:outline-none focus:border-ring"
              >
                <option value="">Tanpa Batas Waktu</option>
                <option value="30">30 Hari</option>
                <option value="90">90 Hari</option>
                <option value="365">1 Tahun (365 Hari)</option>
              </select>
            </div>
          </div>

          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-muted mb-2">
              Hak Akses Data (Read-Only Scopes)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {API_KEY_SCOPES.map((scope) => {
                const checked = selectedScopes.includes(scope.key)
                return (
                  <label
                    key={scope.key}
                    className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                      checked
                        ? 'bg-primary-soft/50 border-primary/40 text-foreground'
                        : 'bg-subsurface border-border text-muted hover:border-border-hover'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleToggleScope(scope.key)}
                      className="mt-0.5 accent-primary"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-foreground flex items-center gap-1.5 flex-wrap">
                        <span>{scope.label}</span>
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-surface border border-border text-muted">
                          {scope.endpoint}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted mt-0.5">{scope.description}</p>
                    </div>
                  </label>
                )
              })}
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={submitting || !effectiveTenantId}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-primary hover:bg-primary-hover text-primary-foreground text-xs font-bold flex items-center gap-2 transition-all active:scale-[0.98] disabled:opacity-50 cursor-pointer"
            >
              <Key size={14} />
              <span>{submitting ? 'Membuat API Key...' : 'Generate API Key'}</span>
            </button>
          </div>
        </form>

        {/* Endpoint & AI Agent Quick-Connect Card */}
        <div className="bg-surface border border-border shadow-sm rounded-2xl p-5 space-y-3 flex flex-col justify-between">
          <div className="space-y-3">
            <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
              <Terminal size={16} className="text-primary" />
              <span>Hubungkan AI Agent (Zero-PII)</span>
            </h4>

            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted mb-1">Remote MCP URL (Claude / Antigravity / Gemini CLI)</div>
              <div className="flex items-center gap-1.5">
                <code className="flex-1 px-2.5 py-2 rounded-lg bg-subsurface border border-border font-mono text-[11px] text-foreground break-all">
                  {mcpUrl}
                </code>
                <button
                  type="button"
                  onClick={() => handleCopyText(mcpUrl, 'mcp-url')}
                  aria-label="Salin Remote MCP URL"
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg bg-subsurface hover:bg-surface-hover border border-border text-foreground cursor-pointer"
                >
                  {copiedId === 'mcp-url' ? <Check size={14} className="text-success" /> : <Copy size={14} />}
                </button>
              </div>
            </div>

            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted mb-1">OpenAPI 3.1 URL (ChatGPT Custom GPT / AI Studio)</div>
              <div className="flex items-center gap-1.5">
                <code className="flex-1 px-2.5 py-2 rounded-lg bg-subsurface border border-border font-mono text-[11px] text-foreground break-all">
                  {openApiUrl}
                </code>
                <button
                  type="button"
                  onClick={() => handleCopyText(openApiUrl, 'openapi-url')}
                  aria-label="Salin OpenAPI URL"
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg bg-subsurface hover:bg-surface-hover border border-border text-foreground cursor-pointer"
                >
                  {copiedId === 'openapi-url' ? <Check size={14} className="text-success" /> : <Copy size={14} />}
                </button>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-muted">Panduan Konfigurasi</span>
                <button
                  type="button"
                  onClick={() => handleCopyText(agentSnippet, 'agent-snippet')}
                  className="text-[11px] font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer"
                >
                  {copiedId === 'agent-snippet' ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedId === 'agent-snippet' ? 'Tersalin' : 'Salin'}</span>
                </button>
              </div>
              <div className="grid grid-cols-4 gap-1 bg-subsurface p-1 rounded-xl border border-border mb-2">
                {[
                  { id: 'claude', label: 'Claude/AGY' },
                  { id: 'chatgpt', label: 'ChatGPT' },
                  { id: 'gemini', label: 'Gemini CLI' },
                  { id: 'curl', label: 'cURL' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setAgentGuideTab(tab.id)}
                    className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-colors cursor-pointer ${
                      agentGuideTab === tab.id
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted hover:text-foreground'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <pre className="p-2.5 rounded-xl bg-subsurface border border-border font-mono text-[10px] text-foreground overflow-x-auto whitespace-pre-wrap break-all">
                {agentSnippet}
              </pre>
            </div>
          </div>

          <p className="text-[11px] text-muted border-t border-border pt-2.5">
            Read-only &amp; Zero-PII default (tanpa nomor HP/nama asli pelanggan). Gemini memakai <strong className="text-foreground">Gemini CLI / AI Studio</strong>, bukan Gemini Web konsumen.
          </p>
        </div>
      </div>

      {/* Existing Keys List */}
      <div className="bg-surface border border-border shadow-sm rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-bold text-foreground">
            Daftar API Key Terdaftar ({keys.length})
          </h4>
        </div>

        {loading ? (
          <div className="space-y-2.5">
            {[1, 2].map((i) => (
              <div key={i} className="h-16 rounded-xl bg-subsurface animate-pulse border border-border/60" />
            ))}
          </div>
        ) : keys.length === 0 ? (
          <div className="p-6 text-center rounded-xl bg-subsurface border border-dashed border-border space-y-1.5">
            <Key size={24} className="mx-auto text-muted" />
            <div className="text-xs font-bold text-foreground">Belum ada API Key untuk tenant ini</div>
            <p className="text-[11px] text-muted">
              Buat API Key pertama di formulir atas untuk mulai menarik data outlet melalui REST API.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {keys.map((item) => {
              const isExpired = Boolean(item.expires_at && new Date(item.expires_at).getTime() <= Date.now())
              const active = Boolean(item.is_active && !isExpired)
              return (
                <div
                  key={item.id}
                  className="p-4 rounded-xl bg-subsurface border border-border flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-foreground">{item.name}</span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                          active
                            ? 'bg-success-bg border-success/30 text-success'
                            : 'bg-destructive-bg border-destructive/30 text-destructive'
                        }`}
                      >
                        {item.is_active === false ? 'Dicabut' : isExpired ? 'Kadaluarsa' : 'Aktif'}
                      </span>
                      <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-surface border border-border text-muted">
                        {item.key_prefix}••••••••
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      {(item.scopes || []).map((sc) => (
                        <span
                          key={sc}
                          className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-primary-soft/60 text-primary-soft-foreground border border-primary/20"
                        >
                          {sc}
                        </span>
                      ))}
                    </div>

                    <div className="text-[11px] text-muted flex flex-wrap gap-x-4 gap-y-0.5">
                      <span>
                        Cabang: <strong className="text-foreground">{item.branch_id ? (branchNameMap.get(item.branch_id) || item.branch_id) : 'Semua Cabang'}</strong>
                      </span>
                      <span>Terakhir dipakai: <strong className="text-foreground">{formatTimestamp(item.last_used_at)}</strong></span>
                      <span>Kadaluarsa: <strong className="text-foreground">{item.expires_at ? formatTimestamp(item.expires_at) : 'Selamanya'}</strong></span>
                    </div>
                  </div>

                  {item.is_active !== false && (
                    <button
                      type="button"
                      onClick={() => setRevokeTarget(item)}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl bg-destructive-bg hover:bg-destructive/20 border border-destructive/30 text-destructive text-xs font-bold flex items-center gap-1.5 transition-all active:scale-[0.98] cursor-pointer shrink-0 self-start md:self-center"
                    >
                      <Trash2 size={13} />
                      <span>Cabut Key</span>
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Cabut API Key Tenant?"
        description={`API Key "${revokeTarget?.name || ''}" (${revokeTarget?.key_prefix || ''}...) akan segera dinonaktifkan. Sistem eksternal yang memakainya tidak akan bisa menarik data lagi.`}
        confirmText={revoking ? 'Mencabut...' : 'Ya, Cabut Key'}
        cancelText="Batal"
        variant="destructive"
        onConfirm={handleConfirmRevoke}
        onCancel={() => !revoking && setRevokeTarget(null)}
      />
    </div>
  )
}
