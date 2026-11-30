import React, { createContext, useContext, useState, useEffect, useCallback } from 'react'

export const THEME_STORAGE_KEY = 'relaypos_theme_mode_v5'

/**
 * Route-forced dark mode was retired so all routes stay visually consistent.
 */
export const DARK_DEFAULT_ROUTES = []

/**
 * Allowlist of routes migrated to Fintech Cobalt Blue Light Mode.
 */
export const MIGRATED_LIGHT_ROUTES = [
  '/ui-kit',
  '/',
  '/welcome',
  '/panduan',
  '/manual',
  '/login',
  '/forgot-password',
  '/reset-password',
  '/dashboard',
  '/queue',
  '/finance',
  '/reports',
  '/gudang',
  '/inventory',
  '/karyawan',
  '/crm',
  '/admin',
  '/konsolidasi'
]

export const themes = {
  1: {
    id: 1,
    mode: 'light',
    name: 'RelayPOS Fintech Cobalt (Light)',
    brandName: 'RelayPOS',
    logo: '/relaypos-logo-b3-light.svg',
    subText: 'Estafet Operations & Multi-Outlet ERP',
    colors: {
      primary: '#2563EB',
      secondary: '#1D4ED8',
      bg: '#F4F6FA',
      bgLight: '#FFFFFF',
      textAccent: '#2563EB'
    }
  },
  2: {
    id: 2,
    mode: 'dark',
    name: 'RelayPOS Pure Carbon Obsidian (D1)',
    brandName: 'RelayPOS',
    logo: '/relaypos-logo-b3-dark.svg',
    subText: 'Pure Carbon POS & Console',
    colors: {
      primary: '#2563EB',
      secondary: '#3B82F6',
      bg: '#09090B',
      bgLight: '#121215',
      textAccent: '#60A5FA'
    }
  }
}

export function getThemeStorageKey(userId) {
  return userId ? `${THEME_STORAGE_KEY}:${userId}` : THEME_STORAGE_KEY
}

export function getSystemSurfaceMode() {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'light'
}

export function readStoredPreference(userId) {
  if (typeof window === 'undefined' || !window.localStorage) {
    return 'auto'
  }
  try {
    const saved = window.localStorage.getItem(getThemeStorageKey(userId))
    if (saved === 'light' || saved === 'dark' || saved === 'auto') {
      return saved
    }
  } catch {
    // Ignore storage access errors
  }
  return 'auto'
}

export function writeStoredPreference(userId, nextPref) {
  const valid = nextPref === 'light' || nextPref === 'dark' || nextPref === 'auto' ? nextPref : 'auto'
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, valid)
      if (userId) {
        window.localStorage.setItem(getThemeStorageKey(userId), valid)
      }
    } catch {
      // Ignore storage write errors
    }
  }
  return valid
}

export function resolveSurfaceMode(pathname = '/', preference = 'auto', systemMode = getSystemSurfaceMode()) {
  if (preference === 'light' || preference === 'dark') {
    return preference
  }

  return systemMode === 'dark' ? 'dark' : 'light'
}

const ThemeContext = createContext({
  themePreference: 'auto',
  resolvedMode: 'light',
  isDark: false,
  systemMode: 'light',
  activeUserId: null,
  activeThemeId: 1,
  currentTheme: themes[1],
  setThemePreference: () => {},
  setSurfaceMode: () => {},
  toggleSurfaceMode: () => {},
  setRoutePath: () => {},
  setActiveUserId: () => {},
  changeTheme: () => {}
})

export const ThemeProvider = ({ children }) => {
  const [activeUserId, setActiveUserIdState] = useState(null)
  const [systemMode, setSystemMode] = useState(() => getSystemSurfaceMode())
  const [themePreference, setThemePreferenceState] = useState(() => readStoredPreference(null))

  const [routePath, setRoutePathState] = useState(() => {
    if (typeof window !== 'undefined' && window.location) {
      return window.location.pathname || '/'
    }
    return '/'
  })

  const setRoutePath = useCallback((nextPath) => {
    setRoutePathState(nextPath || '/')
  }, [])

  const setActiveUserId = useCallback((nextUserId) => {
    const normalized = nextUserId ? String(nextUserId) : null
    setActiveUserIdState(normalized)
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    if (!mediaQuery) return

    const updateSystemMode = (matches) => {
      setSystemMode(matches ? 'dark' : 'light')
    }

    updateSystemMode(Boolean(mediaQuery.matches))

    const handleChange = (event) => {
      updateSystemMode(Boolean(event.matches))
    }

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange)
      return () => mediaQuery.removeEventListener('change', handleChange)
    }
    if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(handleChange)
      return () => mediaQuery.removeListener(handleChange)
    }
  }, [])

  useEffect(() => {
    setThemePreferenceState(readStoredPreference(activeUserId))
  }, [activeUserId])

  const resolvedMode = resolveSurfaceMode(routePath, themePreference, systemMode)
  const isDark = resolvedMode === 'dark'
  const activeThemeId = isDark ? 2 : 1
  const currentTheme = themes[activeThemeId] || themes[1]

  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    root.setAttribute('data-theme', resolvedMode)
    root.classList.toggle('dark', isDark)
    root.classList.toggle('light', !isDark)
    root.style.colorScheme = resolvedMode

    // Transitional CSS variable bridge for any legacy style consumer
    root.style.setProperty('--brand-primary', currentTheme.colors.primary)
    root.style.setProperty('--brand-secondary', currentTheme.colors.secondary)
    root.style.setProperty('--brand-bg', currentTheme.colors.bg)
    root.style.setProperty('--brand-bg-light', currentTheme.colors.bgLight)
    root.style.setProperty('--brand-text-accent', currentTheme.colors.textAccent)

    const themeColorMeta = document.querySelector('meta[name="theme-color"]')
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', currentTheme.colors.bg)
    }
  }, [resolvedMode, isDark, currentTheme])

  const setThemePreference = useCallback((nextPref) => {
    const valid = writeStoredPreference(activeUserId, nextPref)
    setThemePreferenceState(valid)
  }, [activeUserId])

  const setSurfaceMode = useCallback((mode) => {
    if (mode === 'light' || mode === 'dark' || mode === 'auto') {
      setThemePreference(mode)
    }
  }, [setThemePreference])

  const toggleSurfaceMode = useCallback(() => {
    const next = resolvedMode === 'dark' ? 'light' : 'dark'
    setThemePreference(next)
  }, [resolvedMode, setThemePreference])

  const changeTheme = useCallback((id) => {
    if (id === 1 || id === 'light') {
      setThemePreference('light')
    } else if (id === 2 || id === 'dark') {
      setThemePreference('dark')
    }
  }, [setThemePreference])

  return (
    <ThemeContext.Provider
      value={{
        themePreference,
        setThemePreference,
        resolvedMode,
        isDark,
        systemMode,
        activeUserId,
        setSurfaceMode,
        toggleSurfaceMode,
        setRoutePath,
        setActiveUserId,
        activeThemeId,
        currentTheme,
        changeTheme
      }}
    >
      {children}
    </ThemeContext.Provider>
  )
}

export const useAppTheme = () => useContext(ThemeContext)
export const useTheme = useAppTheme
