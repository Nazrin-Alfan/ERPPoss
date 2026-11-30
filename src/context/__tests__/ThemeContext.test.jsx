import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { renderToString } from 'react-dom/server'
import {
  DARK_DEFAULT_ROUTES,
  MIGRATED_LIGHT_ROUTES,
  THEME_STORAGE_KEY,
  ThemeProvider,
  getSystemSurfaceMode,
  getThemeStorageKey,
  readStoredPreference,
  resolveSurfaceMode,
  themes,
  useAppTheme,
  writeStoredPreference
} from '../ThemeContext.jsx'

function installWindowMock({ pathname = '/', prefersDark = false, initialStorage = {} } = {}) {
  const store = new Map(Object.entries(initialStorage))
  const mockWindow = {
    location: { pathname },
    matchMedia: (query) => ({
      matches: query === '(prefers-color-scheme: dark)' ? prefersDark : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {}
    }),
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
      clear: () => store.clear()
    }
  }
  globalThis.window = mockWindow
  return { mockWindow, store }
}

describe('ThemeContext: OS Default & Per-Account Device Memory', () => {
  const originalWindow = globalThis.window

  beforeEach(() => {
    delete globalThis.window
  })

  afterEach(() => {
    if (originalWindow === undefined) {
      delete globalThis.window
    } else {
      globalThis.window = originalWindow
    }
  })

  it('retires route-forced dark mode so DARK_DEFAULT_ROUTES is empty', () => {
    expect(DARK_DEFAULT_ROUTES).toEqual([])
  })

  it('follows OS systemMode uniformly across /pos and all other routes in auto mode', () => {
    const allRoutes = [
      '/pos',
      '/founder',
      '/super-admin',
      '/database',
      '/unknown-route',
      ...MIGRATED_LIGHT_ROUTES
    ]

    for (const route of allRoutes) {
      expect(resolveSurfaceMode(route, 'auto', 'light')).toBe('light')
      expect(resolveSurfaceMode(route, 'auto', 'dark')).toBe('dark')
    }
  })

  it('respects explicit user light or dark preference override regardless of route or systemMode', () => {
    expect(resolveSurfaceMode('/pos', 'light', 'dark')).toBe('light')
    expect(resolveSurfaceMode('/finance', 'light', 'dark')).toBe('light')
    expect(resolveSurfaceMode('/dashboard', 'dark', 'light')).toBe('dark')
    expect(resolveSurfaceMode('/pos', 'dark', 'light')).toBe('dark')
  })

  it('reads OS prefers-color-scheme safely and defaults to light when unavailable', () => {
    expect(getSystemSurfaceMode()).toBe('light')

    installWindowMock({ prefersDark: true })
    expect(getSystemSurfaceMode()).toBe('dark')

    installWindowMock({ prefersDark: false })
    expect(getSystemSurfaceMode()).toBe('light')
  })

  it('isolates theme preferences per account in localStorage with auto fallback', () => {
    installWindowMock({ prefersDark: false })

    expect(getThemeStorageKey(null)).toBe(THEME_STORAGE_KEY)
    expect(getThemeStorageKey('user-a')).toBe(`${THEME_STORAGE_KEY}:user-a`)

    writeStoredPreference('user-a', 'dark')
    expect(globalThis.window.localStorage.getItem(`${THEME_STORAGE_KEY}:user-a`)).toBe('dark')
    expect(globalThis.window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(readStoredPreference('user-a')).toBe('dark')

    // User B with no saved preference falls back to auto (OS system theme), not User A's dark mode
    expect(readStoredPreference('user-b')).toBe('auto')

    writeStoredPreference('user-b', 'light')
    expect(readStoredPreference('user-b')).toBe('light')
    expect(readStoredPreference('user-a')).toBe('dark')
  })

  it('renders ThemeProvider on /pos respecting OS dark/light mode instead of forcing dark', () => {
    function Probe() {
      const ctx = useAppTheme()
      return React.createElement(
        'div',
        {
          'data-resolved': ctx.resolvedMode,
          'data-system': ctx.systemMode,
          'data-pref': ctx.themePreference,
          'data-has-account-setter': String(typeof ctx.setActiveUserId === 'function'),
          'data-has-toggle': String(typeof ctx.toggleSurfaceMode === 'function')
        },
        ctx.resolvedMode
      )
    }

    installWindowMock({ pathname: '/pos', prefersDark: false })
    const htmlLight = renderToString(React.createElement(ThemeProvider, null, React.createElement(Probe)))
    expect(htmlLight).toContain('data-resolved="light"')
    expect(htmlLight).toContain('data-system="light"')
    expect(htmlLight).toContain('data-pref="auto"')
    expect(htmlLight).toContain('data-has-account-setter="true"')
    expect(htmlLight).toContain('data-has-toggle="true"')

    installWindowMock({ pathname: '/pos', prefersDark: true })
    const htmlDark = renderToString(React.createElement(ThemeProvider, null, React.createElement(Probe)))
    expect(htmlDark).toContain('data-resolved="dark"')
    expect(htmlDark).toContain('data-system="dark"')
    expect(htmlDark).toContain('data-pref="auto"')
  })

  it('ships Fintech Cobalt Blue & Pure Carbon D1 presets free of legacy neon cyan or purple hex tokens', () => {
    const serialized = JSON.stringify(themes)
    expect(serialized).toContain('#2563EB')
    expect(serialized).toContain('#F4F6FA')
    expect(serialized).toContain('#09090B')
    expect(serialized).not.toMatch(/#00ffff|#c8f31d|#6366f1|#c084fc/i)
  })
})
