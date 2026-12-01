export const MAX_ANALYTICS_PAGES = 20

/**
 * Formats a Date into local YYYY-MM-DD without UTC timezone shift.
 * @param {Date} date
 * @returns {string}
 */
export const formatLocalIsoDate = (date = new Date()) => {
  const safe = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date()
  const y = safe.getFullYear()
  const m = String(safe.getMonth() + 1).padStart(2, '0')
  const d = String(safe.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Applies explicit defense-in-depth tenant_id scoping on a Supabase query builder.
 * Safe no-op when tenantId is absent or the mock query lacks `.eq`.
 * @template T
 * @param {T} query
 * @param {string|null|undefined} tenantId
 * @returns {T}
 */
export const applyTenantFilter = (query, tenantId) => {
  if (tenantId && query && typeof query.eq === 'function') {
    return query.eq('tenant_id', tenantId)
  }
  return query
}

/**
 * Computes bounded [start, end] YYYY-MM-DD date window for Dashboard queries.
 * Ensures the 7-day rolling trend chart and Today Live Recap remain accurate
 * without performing unbounded multi-year full-table scans.
 */
export const computeDashboardFetchWindow = ({ timeRange, startDate, endDate, now = new Date() } = {}) => {
  const safeNow = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()
  const today = formatLocalIsoDate(safeNow)
  const sevenDaysAgoDate = new Date(safeNow.getFullYear(), safeNow.getMonth(), safeNow.getDate() - 6)
  const sevenDaysAgo = formatLocalIsoDate(sevenDaysAgoDate)

  if (timeRange === 'today') {
    return {
      start: sevenDaysAgo,
      end: today,
      today,
      needsTodayRecap: false
    }
  }

  if (timeRange === 'month') {
    const year = safeNow.getFullYear()
    const month = safeNow.getMonth()
    const monthStart = `${year}-${String(month + 1).padStart(2, '0')}-01`
    const monthEnd = formatLocalIsoDate(new Date(year, month + 1, 0))
    return {
      start: monthStart < sevenDaysAgo ? monthStart : sevenDaysAgo,
      end: monthEnd > today ? monthEnd : today,
      today,
      needsTodayRecap: false
    }
  }

  if (timeRange === 'custom' && startDate && endDate) {
    const rawStart = String(startDate).slice(0, 10)
    const rawEnd = String(endDate).slice(0, 10)
    const start = rawStart <= rawEnd ? rawStart : rawEnd
    const end = rawStart <= rawEnd ? rawEnd : rawStart
    const needsTodayRecap = today < start || today > end
    return {
      start,
      end,
      today,
      needsTodayRecap
    }
  }

  return {
    start: null,
    end: null,
    today,
    needsTodayRecap: false
  }
}

/**
 * Computes an inclusive rolling N-day window [start, end] for AI Studio queries.
 */
export const computeRollingWindowDays = (days, now = new Date()) => {
  if (!days || days === 'ALL' || Number(days) <= 0 || Number.isNaN(Number(days))) {
    return { start: null, end: null }
  }
  const safeNow = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()
  const count = Math.max(1, Math.floor(Number(days)))
  const startDate = new Date(safeNow.getFullYear(), safeNow.getMonth(), safeNow.getDate() - (count - 1))
  return {
    start: formatLocalIsoDate(startDate),
    end: formatLocalIsoDate(safeNow)
  }
}

/**
 * Merges two row arrays preserving order and deduplicating by keyFn.
 */
export const mergeUniqueRowsByKey = (primaryRows = [], extraRows = [], keyFn) => {
  const seen = new Set()
  const merged = []
  const appendList = (list, prefix) => {
    ;(list || []).forEach((row, idx) => {
      const rawKey = typeof keyFn === 'function' ? keyFn(row) : null
      const key = rawKey ? String(rawKey) : `${prefix}-${idx}`
      if (!seen.has(key)) {
        seen.add(key)
        merged.push(row)
      }
    })
  }
  appendList(primaryRows, 'primary')
  appendList(extraRows, 'extra')
  return merged
}
