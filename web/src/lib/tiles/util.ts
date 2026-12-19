export function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error) return error
  if (error && typeof error === 'object' && 'message' in error) {
    const message = error.message
    if (typeof message === 'string' && message) return message
  }
  try {
    const json = JSON.stringify(error)
    if (json && json !== '{}') return json
  } catch {
    // fall through to String()
  }
  return String(error)
}

export function formatTime(ts: number): string {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

export function formatDateTime(ts: number): string {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatDateLabel(ts: number): string {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return 'Unknown date'
  return date.toLocaleDateString(undefined, {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

export function formatCost(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return '$0.00'
  return cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(2)}`
}

export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0'
  if (tokens < 1000) return String(Math.round(tokens))
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}k`
  return `${(tokens / 1_000_000).toFixed(2)}m`
}

export function prettyMaybe(value: string | undefined): string {
  if (value === undefined) return ''
  const trimmed = value.trim()
  if (!trimmed) return value
  if (!(trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('"'))) return value
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object') return JSON.stringify(parsed, null, 2)
    return value
  } catch {
    return value
  }
}

export function prettyJson(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || trimmed === '{}' || trimmed === 'null' || trimmed === '[]') return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed === null) return null
    return JSON.stringify(parsed, null, 2)
  } catch {
    return value
  }
}

export function clampPriority(priority: number): number {
  if (!Number.isFinite(priority)) return 2
  return Math.min(3, Math.max(0, Math.round(priority)))
}

export function parseLabels(input: string): string[] {
  return Array.from(
    new Set(
      input
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0),
    ),
  )
}
