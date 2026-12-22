import type { Viewport } from '../../../../packages/shared'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export const MIN_ZOOM = 0.15
export const MAX_ZOOM = 3
export const GRID_SIZE = 20
export const MIN_TILE_W = 260
export const MIN_TILE_H = 160
export const TILE_HEADER_H = 30

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function snap(value: number, grid: number = GRID_SIZE): number {
  if (!Number.isFinite(grid) || grid <= 0) return value
  const snapped = Math.round(value / grid) * grid
  return snapped === 0 ? 0 : snapped
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1
  return clamp(zoom, MIN_ZOOM, MAX_ZOOM)
}

export function normalizeViewport(vp: Partial<Viewport> | null | undefined): Viewport {
  const x = typeof vp?.x === 'number' && Number.isFinite(vp.x) ? vp.x : 0
  const y = typeof vp?.y === 'number' && Number.isFinite(vp.y) ? vp.y : 0
  const zoom = typeof vp?.zoom === 'number' ? clampZoom(vp.zoom) : 1
  return { x, y, zoom }
}

export function screenToWorld(vp: Viewport, sx: number, sy: number): { x: number; y: number } {
  const zoom = vp.zoom || 1
  return { x: (sx - vp.x) / zoom, y: (sy - vp.y) / zoom }
}

export function worldToScreen(vp: Viewport, wx: number, wy: number): { x: number; y: number } {
  const zoom = vp.zoom || 1
  return { x: wx * zoom + vp.x, y: wy * zoom + vp.y }
}

export function zoomAt(
  vp: Viewport,
  sx: number,
  sy: number,
  factor: number,
  minZoom: number = MIN_ZOOM,
  maxZoom: number = MAX_ZOOM,
): Viewport {
  const current = clamp(Number.isFinite(vp.zoom) && vp.zoom > 0 ? vp.zoom : 1, minZoom, maxZoom)
  const rawNext = Number.isFinite(factor) && factor > 0 ? current * factor : current
  const next = clamp(rawNext, minZoom, maxZoom)
  if (next === current) return { ...vp, zoom: next }
  const ratio = next / current
  return {
    x: sx - (sx - vp.x) * ratio,
    y: sy - (sy - vp.y) * ratio,
    zoom: next,
  }
}

export function panBy(vp: Viewport, dx: number, dy: number): Viewport {
  return { x: vp.x + dx, y: vp.y + dy, zoom: vp.zoom }
}

export function viewportCenterWorld(
  vp: Viewport,
  viewW: number,
  viewH: number,
): { x: number; y: number } {
  return screenToWorld(vp, viewW / 2, viewH / 2)
}

export function moveRect(start: Rect, dx: number, dy: number, grid?: number | null): Rect {
  const x = start.x + dx
  const y = start.y + dy
  return {
    x: grid ? snap(x, grid) : x,
    y: grid ? snap(y, grid) : y,
    w: start.w,
    h: start.h,
  }
}

export interface ResizeOptions {
  minW?: number
  minH?: number
  grid?: number | null
}

export function resizeRect(
  start: Rect,
  edge: ResizeEdge,
  dx: number,
  dy: number,
  options: ResizeOptions = {},
): Rect {
  const minW = options.minW ?? MIN_TILE_W
  const minH = options.minH ?? MIN_TILE_H
  const grid = options.grid ?? null

  let x = start.x
  let y = start.y
  let right = start.x + start.w
  let bottom = start.y + start.h

  const west = edge.includes('w')
  const east = edge.includes('e')
  const north = edge.includes('n')
  const south = edge.includes('s')

  if (west) x = start.x + dx
  if (east) right = start.x + start.w + dx
  if (north) y = start.y + dy
  if (south) bottom = start.y + start.h + dy

  if (grid) {
    if (west) x = snap(x, grid)
    if (east) right = snap(right, grid)
    if (north) y = snap(y, grid)
    if (south) bottom = snap(bottom, grid)
  }

  if (right - x < minW) {
    if (west) x = right - minW
    else right = x + minW
  }
  if (bottom - y < minH) {
    if (north) y = bottom - minH
    else bottom = y + minH
  }

  return { x, y, w: right - x, h: bottom - y }
}

export function fitRect(
  rect: Rect,
  viewW: number,
  viewH: number,
  padding: number = 64,
  maxZoom: number = MAX_ZOOM,
): Viewport {
  const safeW = Math.max(1, viewW)
  const safeH = Math.max(1, viewH)
  const padX = Math.min(padding, safeW / 4)
  const padY = Math.min(padding, safeH / 4)
  const usableW = Math.max(1, safeW - padX * 2)
  const usableH = Math.max(1, safeH - padY * 2)
  const zoom = clamp(
    Math.min(usableW / Math.max(1, rect.w), usableH / Math.max(1, rect.h)),
    MIN_ZOOM,
    maxZoom,
  )
  return {
    x: safeW / 2 - (rect.x + rect.w / 2) * zoom,
    y: safeH / 2 - (rect.y + rect.h / 2) * zoom,
    zoom,
  }
}

export function boundsOfRects(rects: Rect[]): Rect | null {
  if (!rects.length) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const r of rects) {
    minX = Math.min(minX, r.x)
    minY = Math.min(minY, r.y)
    maxX = Math.max(maxX, r.x + r.w)
    maxY = Math.max(maxY, r.y + r.h)
  }
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) }
}

export function fitRects(
  rects: Rect[],
  viewW: number,
  viewH: number,
  padding: number = 64,
  maxZoom: number = 1,
): Viewport {
  const bounds = boundsOfRects(rects)
  if (!bounds) return { x: 0, y: 0, zoom: 1 }
  return fitRect(bounds, viewW, viewH, padding, maxZoom)
}

export function rectsIntersect(a: Rect, b: Rect, gap: number = 0): boolean {
  return (
    a.x < b.x + b.w + gap &&
    a.x + a.w + gap > b.x &&
    a.y < b.y + b.h + gap &&
    a.y + a.h + gap > b.y
  )
}

export interface FreeSpotOptions {
  gap?: number
  grid?: number
  step?: number
  maxRing?: number
}

export function findFreeSpot(
  existing: Rect[],
  size: { w: number; h: number },
  center: { x: number; y: number },
  options: FreeSpotOptions = {},
): { x: number; y: number } {
  const gap = options.gap ?? 24
  const grid = options.grid ?? GRID_SIZE
  const step = options.step ?? 80
  const maxRing = options.maxRing ?? 30
  const w = Math.max(1, size.w)
  const h = Math.max(1, size.h)

  const baseX = snap(center.x - w / 2, grid)
  const baseY = snap(center.y - h / 2, grid)

  const fits = (x: number, y: number): boolean => {
    const candidate: Rect = { x, y, w, h }
    for (const rect of existing) {
      if (rectsIntersect(candidate, rect, gap)) return false
    }
    return true
  }

  if (fits(baseX, baseY)) return { x: baseX, y: baseY }

  for (let ring = 1; ring <= maxRing; ring++) {
    for (let i = -ring; i <= ring; i++) {
      const candidates: [number, number][] = [
        [i, -ring],
        [ring, i],
        [-i, ring],
        [-ring, -i],
      ]
      for (const [ox, oy] of candidates) {
        const x = snap(baseX + ox * step, grid)
        const y = snap(baseY + oy * step, grid)
        if (fits(x, y)) return { x, y }
      }
    }
  }

  return { x: baseX, y: baseY }
}

export function gridSpacing(zoom: number): number {
  const base = 24
  let size = base * (Number.isFinite(zoom) && zoom > 0 ? zoom : 1)
  if (!Number.isFinite(size) || size <= 0) return base
  while (size < 18) size *= 2
  while (size > 48) size /= 2
  return size
}

export function formatZoom(zoom: number): string {
  return `${Math.round(clampZoom(zoom) * 100)}%`
}
