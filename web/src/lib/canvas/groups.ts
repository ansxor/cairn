import type { CanvasGroup, Tile } from '../../../../packages/shared'
import type { Rect } from './math'
import { tileRect } from './model'

export const GROUP_HEADER_H = 30
export const GROUP_PAD = 16
export const GROUP_MIN_W = 200
export const GROUP_MIN_H = 120
export const EMPTY_GROUP_W = 420
export const EMPTY_GROUP_H = 260

export const GROUP_COLORS = ['accent', 'info', 'ok', 'warn'] as const
export type GroupColor = (typeof GROUP_COLORS)[number]
export const GROUP_COLOR_OPTIONS: { value: GroupColor; label: string }[] = [
  { value: 'accent', label: 'Pink' },
  { value: 'info', label: 'Blue' },
  { value: 'ok', label: 'Green' },
  { value: 'warn', label: 'Amber' },
]

export function groupRect(group: CanvasGroup): Rect {
  return { x: group.x, y: group.y, w: group.w, h: group.h }
}

export function groupMemberTiles(group: CanvasGroup, tiles: Tile[]): Tile[] {
  const frame = groupRect(group)
  return tiles.filter((tile) => {
    const rect = tileRect(tile)
    return (
      rect.x >= frame.x &&
      rect.y >= frame.y &&
      rect.x + rect.w <= frame.x + frame.w &&
      rect.y + rect.h <= frame.y + frame.h
    )
  })
}

export function groupFrameForTiles(tiles: Tile[]): Rect | null {
  if (!tiles.length) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const tile of tiles) {
    const rect = tileRect(tile)
    minX = Math.min(minX, rect.x)
    minY = Math.min(minY, rect.y)
    maxX = Math.max(maxX, rect.x + rect.w)
    maxY = Math.max(maxY, rect.y + rect.h)
  }
  return {
    x: minX - GROUP_PAD,
    y: minY - GROUP_HEADER_H - GROUP_PAD,
    w: maxX - minX + GROUP_PAD * 2,
    h: maxY - minY + GROUP_HEADER_H + GROUP_PAD * 2,
  }
}

export function nextGroupColor(groups: readonly CanvasGroup[]): GroupColor {
  let best: GroupColor = GROUP_COLORS[0]
  let bestCount = Infinity
  for (const color of GROUP_COLORS) {
    const count = groups.reduce((total, group) => total + (group.color === color ? 1 : 0), 0)
    if (count < bestCount) {
      best = color
      bestCount = count
    }
  }
  return best
}

export function nextGroupTitle(groups: readonly CanvasGroup[]): string {
  let n = 1
  while (groups.some((group) => group.title === `Group ${n}`)) n++
  return `Group ${n}`
}
