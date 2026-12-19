import type { IconName } from './icons'

export interface PaletteCommand {
  id: string
  label: string
  icon: IconName
  keys?: string[]
  run: () => void
}

/**
 * Subsequence fuzzy score: every query char must appear in order. Word-start and
 * contiguous matches score higher; earlier first matches score higher. -1 = no match.
 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 0
  const t = text.toLowerCase()
  const exact = t.indexOf(q)
  if (exact >= 0) return 1000 - exact + (exact === 0 || isBoundary(t, exact) ? 200 : 0)
  let score = 0
  let ti = 0
  let prev = -2
  let chars = 0
  for (const ch of q) {
    if (ch === ' ') continue
    chars++
    const found = t.indexOf(ch, ti)
    if (found < 0) return -1
    score += found === prev + 1 ? 12 : 1
    if (isBoundary(t, found)) score += 8
    prev = found
    ti = found + 1
  }
  // Scattered mid-word hits ("arc" in "keyboARd shortCuts") are noise, not matches.
  if (score < chars * 6) return -1
  return score - Math.min(t.length, 80) * 0.05
}

function isBoundary(text: string, index: number): boolean {
  if (index === 0) return true
  return /[\s\-_/.:#@·[]/.test(text[index - 1] ?? '')
}

/** Rank items by the best fuzzy score over their searchable fields, dropping misses. */
export function rankBy<T>(query: string, items: readonly T[], fields: (item: T) => string[]): T[] {
  const q = query.trim()
  if (!q) return [...items]
  const scored: { item: T; score: number; order: number }[] = []
  items.forEach((item, order) => {
    let best = -1
    for (const field of fields(item)) best = Math.max(best, fuzzyScore(q, field))
    if (best >= 0) scored.push({ item, score: best, order })
  })
  scored.sort((a, b) => b.score - a.score || a.order - b.order)
  return scored.map((entry) => entry.item)
}
