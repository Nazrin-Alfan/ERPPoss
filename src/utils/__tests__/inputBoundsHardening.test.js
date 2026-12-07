import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

function collectJsxFiles(dir) {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue
      results.push(...collectJsxFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.jsx')) {
      results.push(full)
    }
  }
  return results
}

describe('Input length & media upload bounds hardening', () => {
  it('SQL migration 20261207000002 enforces octet_length bounds on foto_url, beta_feedback, cashflow, and struk', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'supabase/migrations/20261207000002_input_length_and_media_bounds.sql'
    )
    const sql = fs.readFileSync(sqlPath, 'utf8')

    expect(sql).toContain('octet_length(%I) <= %s')
    expect(sql).toContain("('daftar_harga_menu', 'foto_url', 524288)")
    expect(sql).toContain("('stok_barang', 'foto_url', 524288)")
    expect(sql).toContain("('beta_feedback', 'message', 4000)")
    expect(sql).toContain("('cashflow', 'keterangan_transaksi', 2000)")
    expect(sql).toContain("('struk', 'keterangan', 2000)")
  })

  it('ImageUploadPaste validates strict MIME type, handles img.onerror, and caps Base64 output below 500 KB', () => {
    const filePath = path.resolve(process.cwd(), 'src/components/common/ImageUploadPaste.jsx')
    const src = fs.readFileSync(filePath, 'utf8')

    expect(src).toContain('img.onerror')
    expect(src).toContain('reader.onerror')
    expect(src).toContain('compressedBase64.length > 480000')
    expect(src).toContain('compressedBase64.length > 500000')
  })

  it('Every <textarea> in src/pages and src/components includes an explicit maxLength attribute', () => {
    const dirs = [
      path.resolve(process.cwd(), 'src/pages'),
      path.resolve(process.cwd(), 'src/components')
    ]
    const jsxFiles = dirs.flatMap((d) => collectJsxFiles(d))
    const missing = []

    for (const file of jsxFiles) {
      const content = fs.readFileSync(file, 'utf8')
      let idx = 0
      while ((idx = content.indexOf('<textarea', idx)) !== -1) {
        let braceDepth = 0
        let inQuote = null
        let end = idx + '<textarea'.length
        while (end < content.length) {
          const ch = content[end]
          if (inQuote) {
            if (ch === inQuote && content[end - 1] !== '\\') inQuote = null
          } else if (ch === '"' || ch === "'" || ch === '`') {
            inQuote = ch
          } else if (ch === '{') {
            braceDepth++
          } else if (ch === '}') {
            braceDepth = Math.max(0, braceDepth - 1)
          } else if (ch === '>' && braceDepth === 0) {
            break
          }
          end++
        }
        const tagSlice = content.slice(idx, end + 1)
        if (!/\bmaxLength\b/.test(tagSlice)) {
          missing.push(path.relative(process.cwd(), file))
        }
        idx = end + 1
      }
    }

    expect(missing).toEqual([])
  })
})
