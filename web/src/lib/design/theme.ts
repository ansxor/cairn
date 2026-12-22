import { get, writable } from 'svelte/store'
import type { ThemeMode } from './palette'

export type ThemePreference = 'system' | 'light' | 'dark'

export const THEME_STORAGE_KEY = 'cairn-theme'

const THEME_COLORS: Record<ThemeMode, string> = {
  dark: '#0a0a0c',
  light: '#f8f8f8',
}

const media = matchMedia('(prefers-color-scheme: light)')

function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY)
    if (stored === 'light' || stored === 'dark') return stored
  } catch {
    // Blocked storage falls back to the system default.
  }
  return 'system'
}

function resolveTheme(preference: ThemePreference): ThemeMode {
  if (preference === 'light' || preference === 'dark') return preference
  return media.matches ? 'light' : 'dark'
}

function syncDocument(mode: ThemeMode): void {
  const root = document.documentElement
  if (mode === 'light') root.dataset.theme = 'light'
  else delete root.dataset.theme
  const colorScheme = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
  if (colorScheme) colorScheme.content = mode
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (themeColor) themeColor.content = THEME_COLORS[mode]
}

const preferenceStore = writable<ThemePreference>(readPreference())
const themeStore = writable<ThemeMode>(resolveTheme(get(preferenceStore)))
syncDocument(get(themeStore))

media.addEventListener('change', () => {
  if (get(preferenceStore) !== 'system') return
  const mode = resolveTheme('system')
  syncDocument(mode)
  themeStore.set(mode)
})

export const theme = {
  subscribe: themeStore.subscribe,
}

export const themePreference = {
  subscribe: preferenceStore.subscribe,
}

export function setThemePreference(choice: ThemePreference): void {
  try {
    if (choice === 'system') localStorage.removeItem(THEME_STORAGE_KEY)
    else localStorage.setItem(THEME_STORAGE_KEY, choice)
  } catch {
    // Storage can be unavailable; the in-memory choice still applies.
  }
  const mode = resolveTheme(choice)
  syncDocument(mode)
  preferenceStore.set(choice)
  themeStore.set(mode)
}
