import type { GhosttyTheme } from '../ghostty/core'

export type ThemeMode = 'dark' | 'light'

interface ThemeTokens {
  bg: string
  surface: string
  surface2: string
  surface3: string
  border: string
  borderStrong: string
  text: string
  text2: string
  muted: string
  faint: string
  accent: string
  ok: string
  warn: string
  danger: string
  info: string
}

const tokenCache: Partial<Record<ThemeMode, ThemeTokens>> = {}

function currentThemeMode(): ThemeMode {
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light'
    ? 'light'
    : 'dark'
}

function readThemeTokens(mode: ThemeMode = currentThemeMode()) {
  const cached = tokenCache[mode]
  if (cached) return cached
  const style = getComputedStyle(document.documentElement)
  const read = (name: string): string => style.getPropertyValue(name).trim()
  const tokens = {
    bg: read('--bg'),
    surface: read('--surface'),
    surface2: read('--surface-2'),
    surface3: read('--surface-3'),
    border: read('--border'),
    borderStrong: read('--border-strong'),
    text: read('--text'),
    text2: read('--text-2'),
    muted: read('--muted'),
    faint: read('--faint'),
    accent: read('--accent'),
    ok: read('--ok'),
    warn: read('--warn'),
    danger: read('--danger'),
    info: read('--info'),
  }
  if (tokens.bg) tokenCache[mode] = tokens
  return tokens
}

function rgb(hex: string) {
  const n = Number.parseInt(hex.slice(1), 16)
  return { r: n >> 16, g: (n >> 8) & 255, b: n & 255 }
}

export function readTerminalTheme(mode: ThemeMode = currentThemeMode()): GhosttyTheme {
  const t = readThemeTokens(mode)
  const light = mode === 'light'
  return {
    background: rgb(t.bg),
    foreground: rgb(t.text),
    cursor: rgb(t.accent),
    selectionBackground: light ? '#f8d8e8' : '#4a1f36',
    palette: [
      light ? t.text : t.surface3, t.danger, t.ok, t.warn, t.info,
      light ? '#a83888' : '#d98ad0', light ? '#189090' : '#6fc7c9', light ? t.text : t.text2,
      t.faint,
      ...(light
        ? ['#d84858', '#38a870', '#c08818', '#5878d8', '#c058a8', '#3898a0', '#181820']
        : ['#f78e9b', '#86dfb2', '#efca86', '#a6c3f2', '#e9a9e2', '#97dcdd', '#f4f4f7']),
    ].map(rgb),
  }
}

export function readMermaidThemeConfig(mode: ThemeMode = currentThemeMode()) {
  const t = readThemeTokens(mode)
  return {
    theme: mode === 'light' ? ('default' as const) : ('dark' as const),
    themeVariables: {
      darkMode: mode !== 'light',
      background: t.surface,
      fontFamily: 'Inter Variable, Inter, system-ui, sans-serif',
      primaryColor: t.surface3,
      primaryTextColor: t.text,
      primaryBorderColor: t.borderStrong,
      lineColor: t.muted,
      secondaryColor: t.surface2,
      tertiaryColor: t.bg,
      textColor: t.text,
      mainBkg: t.surface2,
      nodeBorder: t.borderStrong,
      clusterBkg: t.surface,
      clusterBorder: t.border,
      edgeLabelBackground: t.bg,
    },
  }
}
