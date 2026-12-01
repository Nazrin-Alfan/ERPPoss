import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import {
  MAX_ANALYTICS_PAGES,
  formatLocalIsoDate,
  applyTenantFilter,
  computeDashboardFetchWindow,
  computeRollingWindowDays,
  mergeUniqueRowsByKey
} from '../tenantQueryHelpers'

describe('tenantQueryHelpers', () => {
  it('formats local ISO dates as YYYY-MM-DD without UTC drift', () => {
    const d = new Date(2026, 10, 5, 23, 45, 0)
    expect(formatLocalIsoDate(d)).toBe('2026-11-05')
  })

  describe('computeDashboardFetchWindow', () => {
    it('bounds today mode to rolling 7-day window ending today without separate recap fetch', () => {
      const now = new Date(2026, 10, 30, 14, 0, 0) // 2026-11-30
      expect(computeDashboardFetchWindow({ timeRange: 'today', now })).toEqual({
        start: '2026-11-24',
        end: '2026-11-30',
        today: '2026-11-30',
        needsTodayRecap: false
      })
    })

    it('extends month mode start across month boundary when day < 7 so rolling 7-day trend works', () => {
      const earlyMonth = new Date(2026, 10, 2, 10, 0, 0) // 2026-11-02
      expect(computeDashboardFetchWindow({ timeRange: 'month', now: earlyMonth })).toEqual({
        start: '2026-10-27',
        end: '2026-11-30',
        today: '2026-11-02',
        needsTodayRecap: false
      })
    })

    it('bounds mid-month mode to month start through month end', () => {
      const midMonth = new Date(2026, 10, 18, 10, 0, 0) // 2026-11-18
      expect(computeDashboardFetchWindow({ timeRange: 'month', now: midMonth })).toEqual({
        start: '2026-11-01',
        end: '2026-11-30',
        today: '2026-11-18',
        needsTodayRecap: false
      })
    })

    it('flags needsTodayRecap when custom historical window excludes today and normalizes reversed dates', () => {
      const now = new Date(2026, 10, 30, 10, 0, 0)
      expect(
        computeDashboardFetchWindow({
          timeRange: 'custom',
          startDate: '2026-10-15',
          endDate: '2026-10-01',
          now
        })
      ).toEqual({
        start: '2026-10-01',
        end: '2026-10-15',
        today: '2026-11-30',
        needsTodayRecap: true
      })

      expect(
        computeDashboardFetchWindow({
          timeRange: 'custom',
          startDate: '2026-11-20',
          endDate: '2026-11-30',
          now
        }).needsTodayRecap
      ).toBe(false)
    })

    it('returns null date bounds only when timeRange is all', () => {
      const now = new Date(2026, 10, 30, 10, 0, 0)
      expect(computeDashboardFetchWindow({ timeRange: 'all', now })).toEqual({
        start: null,
        end: null,
        today: '2026-11-30',
        needsTodayRecap: false
      })
    })
  })

  describe('computeRollingWindowDays', () => {
    it('computes inclusive start/end for 30, 90, 365 days and null for ALL', () => {
      const now = new Date(2026, 10, 30, 10, 0, 0)
      expect(computeRollingWindowDays(30, now)).toEqual({
        start: '2026-11-01',
        end: '2026-11-30'
      })
      expect(computeRollingWindowDays(90, now)).toEqual({
        start: '2026-09-02',
        end: '2026-11-30'
      })
      expect(computeRollingWindowDays(365, now)).toEqual({
        start: '2025-12-01',
        end: '2026-11-30'
      })
      expect(computeRollingWindowDays('ALL', now)).toEqual({
        start: null,
        end: null
      })
    })
  })

  describe('applyTenantFilter', () => {
    it('chains .eq("tenant_id", tenantId) when tenantId is provided and query supports .eq', () => {
      const eq = vi.fn().mockReturnThis()
      const query = { eq }
      const result = applyTenantFilter(query, 'tenant-123')
      expect(eq).toHaveBeenCalledTimes(1)
      expect(eq).toHaveBeenCalledWith('tenant_id', 'tenant-123')
      expect(result).toBe(query)
    })

    it('is a safe no-op when tenantId is missing or query lacks .eq', () => {
      const eq = vi.fn()
      const query = { eq }
      expect(applyTenantFilter(query, null)).toBe(query)
      expect(applyTenantFilter(query, '')).toBe(query)
      expect(eq).not.toHaveBeenCalled()

      const plainObj = { select: vi.fn() }
      expect(applyTenantFilter(plainObj, 'tenant-123')).toBe(plainObj)
    })
  })

  describe('mergeUniqueRowsByKey', () => {
    it('deduplicates overlapping primary and extra rows by keyFn', () => {
      const merged = mergeUniqueRowsByKey(
        [{ id_struk: 'S1', total: 100 }, { id_struk: 'S2', total: 200 }],
        [{ id_struk: 'S2', total: 999 }, { id_struk: 'S3', total: 300 }],
        (r) => r.id_struk
      )
      expect(merged).toEqual([
        { id_struk: 'S1', total: 100 },
        { id_struk: 'S2', total: 200 },
        { id_struk: 'S3', total: 300 }
      ])
    })
  })

  describe('P1 Scalability & Defense-in-Depth Static Contracts', () => {
    it('Dashboard.jsx uses computeDashboardFetchWindow and bounded queries without hardcoded null scans', () => {
      const src = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/Dashboard.jsx'), 'utf8')
      expect(src).toContain('computeDashboardFetchWindow')
      expect(src).toContain('MAX_ANALYTICS_PAGES')
      expect(src).not.toContain("fetchAllRows('struk', '*', null, null, null")
      expect(src).not.toContain('fetchCafeRows(null, null, targetTenantId)')
      expect(MAX_ANALYTICS_PAGES).toBe(20)
    })

    it('AIStudio.jsx defaults to 90-day bounded history window and uses MAX_ANALYTICS_PAGES', () => {
      const src = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/AIStudio.jsx'), 'utf8')
      expect(src).toContain('computeRollingWindowDays')
      expect(src).toContain('useState(90)')
      expect(src).toContain('MAX_ANALYTICS_PAGES')
      expect(src).not.toContain('while (true)')
    })

    it('HybridPOSPage.jsx wraps every non-insert supabase.from(...) query with applyTenantFilter', () => {
      const src = fs.readFileSync(
        path.resolve(process.cwd(), 'src/pages/pos/HybridPOSPage.jsx'),
        'utf8'
      )
      const lines = src.split('\n')
      const unguardedLines = []

      lines.forEach((line, idx) => {
        if (!/supabase\s*\.\s*from\(/.test(line) && !/^\s*\.from\(/.test(line)) return
        // Look at surrounding window (-15 to +8 lines) for either applyTenantFilter or .insert(payload) with tenant_id
        const snippet = lines.slice(Math.max(0, idx - 15), Math.min(lines.length, idx + 9)).join('\n')
        const isInsertWithTenant = snippet.includes('.insert(') && snippet.includes('tenant_id:')
        const hasApplyTenantFilter = snippet.includes('applyTenantFilter(')
        if (!hasApplyTenantFilter && !isInsertWithTenant) {
          unguardedLines.push(`${idx + 1}: ${line.trim()}`)
        }
      })

      expect(unguardedLines).toEqual([])
    })
  })
})
