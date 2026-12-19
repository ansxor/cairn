/// <reference types="bun" />
import { describe, expect, test } from 'bun:test'
import type { Viewport } from '../../../../packages/shared'
import {
  GRID_SIZE,
  MAX_ZOOM,
  MIN_TILE_H,
  MIN_TILE_W,
  MIN_ZOOM,
  clamp,
  clampZoom,
  findFreeSpot,
  fitRect,
  fitRects,
  formatZoom,
  gridSpacing,
  moveRect,
  normalizeViewport,
  panBy,
  rectsIntersect,
  resizeRect,
  screenToWorld,
  snap,
  viewportCenterWorld,
  worldToScreen,
  zoomAt,
  type Rect,
} from './math'

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

describe('viewport transforms', () => {
  test('screen and world coordinates round-trip through pan and zoom', () => {
    const vp: Viewport = { x: 130, y: -75, zoom: 1.75 }
    const world = screenToWorld(vp, 512, 288)
    const screen = worldToScreen(vp, world.x, world.y)
    expect(screen.x).toBeCloseTo(512, 9)
    expect(screen.y).toBeCloseTo(288, 9)
  })

  test('zoomAt keeps the world point under the cursor fixed', () => {
    const random = seeded(1775)
    for (let i = 0; i < 80; i++) {
      const vp: Viewport = {
        x: (random() - 0.5) * 4000,
        y: (random() - 0.5) * 4000,
        zoom: MIN_ZOOM + random() * (MAX_ZOOM - MIN_ZOOM),
      }
      const sx = random() * 1920
      const sy = random() * 1080
      const factor = 0.5 + random() * 1.8
      const before = screenToWorld(vp, sx, sy)
      const next = zoomAt(vp, sx, sy, factor)
      const after = screenToWorld(next, sx, sy)
      expect(after.x).toBeCloseTo(before.x, 6)
      expect(after.y).toBeCloseTo(before.y, 6)
      expect(next.zoom).toBeGreaterThanOrEqual(MIN_ZOOM)
      expect(next.zoom).toBeLessThanOrEqual(MAX_ZOOM)
    }
  })

  test('zoomAt clamps at min and max and preserves viewport when clamped', () => {
    const vp: Viewport = { x: 40, y: 60, zoom: MAX_ZOOM }
    expect(zoomAt(vp, 100, 100, 2)).toEqual(vp)
    const minVp: Viewport = { x: 40, y: 60, zoom: MIN_ZOOM }
    expect(zoomAt(minVp, 100, 100, 0.1)).toEqual(minVp)
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, 50, 50, 100).zoom).toBe(MAX_ZOOM)
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, 50, 50, 0.0001).zoom).toBe(MIN_ZOOM)
  })

  test('panBy translates screen-space deltas without changing zoom', () => {
    const vp: Viewport = { x: 10, y: -20, zoom: 0.8 }
    expect(panBy(vp, 30, 40)).toEqual({ x: 40, y: 20, zoom: 0.8 })
  })

  test('normalizeViewport clamps zoom and repairs invalid numbers', () => {
    expect(normalizeViewport({ x: NaN, y: Infinity, zoom: 99 })).toEqual({ x: 0, y: 0, zoom: MAX_ZOOM })
    expect(normalizeViewport({ x: 12, y: -4, zoom: 0 })).toEqual({ x: 12, y: -4, zoom: 1 })
    expect(normalizeViewport(null)).toEqual({ x: 0, y: 0, zoom: 1 })
    expect(clampZoom(-5)).toBe(1)
    expect(clampZoom(MIN_ZOOM / 4)).toBe(MIN_ZOOM)
  })

  test('viewportCenterWorld maps the viewport midpoint into world space', () => {
    const vp: Viewport = { x: -100, y: 50, zoom: 2 }
    expect(viewportCenterWorld(vp, 800, 600)).toEqual({ x: 250, y: 125 })
  })
})

describe('tile geometry interactions', () => {
  const start: Rect = { x: 100, y: 80, w: 400, h: 300 }

  test('moveRect translates by world deltas and snaps to grid', () => {
    expect(moveRect(start, 25, -19)).toEqual({ x: 125, y: 61, w: 400, h: 300 })
    expect(moveRect(start, 25, -19, GRID_SIZE)).toEqual({ x: 120, y: 60, w: 400, h: 300 })
  })

  test('resizeRect moves the correct edges from each direction', () => {
    expect(resizeRect(start, 'e', 40, 999)).toEqual({ x: 100, y: 80, w: 440, h: 300 })
    expect(resizeRect(start, 's', 999, 25)).toEqual({ x: 100, y: 80, w: 400, h: 325 })
    expect(resizeRect(start, 'w', -30, 999)).toEqual({ x: 70, y: 80, w: 430, h: 300 })
    expect(resizeRect(start, 'n', 999, -20)).toEqual({ x: 100, y: 60, w: 400, h: 320 })
    expect(resizeRect(start, 'se', 15, 25)).toEqual({ x: 100, y: 80, w: 415, h: 325 })
    expect(resizeRect(start, 'nw', -15, -25)).toEqual({ x: 85, y: 55, w: 415, h: 325 })
    expect(resizeRect(start, 'ne', 10, -10)).toEqual({ x: 100, y: 70, w: 410, h: 310 })
    expect(resizeRect(start, 'sw', -10, 10)).toEqual({ x: 90, y: 80, w: 410, h: 310 })
  })

  test('resizeRect clamps at minimum size without flipping', () => {
    const westClamped = resizeRect(start, 'w', 10000, 0)
    expect(westClamped).toEqual({ x: 100 + 400 - MIN_TILE_W, y: 80, w: MIN_TILE_W, h: 300 })
    const northClamped = resizeRect(start, 'n', 0, 10000)
    expect(northClamped).toEqual({ x: 100, y: 80 + 300 - MIN_TILE_H, w: 400, h: MIN_TILE_H })
    const eastClamped = resizeRect(start, 'e', -10000, 0)
    expect(eastClamped).toEqual({ x: 100, y: 80, w: MIN_TILE_W, h: 300 })
    const southClamped = resizeRect(start, 's', 0, -10000)
    expect(southClamped).toEqual({ x: 100, y: 80, w: 400, h: MIN_TILE_H })
    const corner = resizeRect(start, 'nw', 10000, 10000)
    expect(corner.x + corner.w).toBe(500)
    expect(corner.y + corner.h).toBe(380)
    expect(corner.w).toBe(MIN_TILE_W)
    expect(corner.h).toBe(MIN_TILE_H)
  })

  test('resizeRect snaps moving edges to the grid and keeps min size', () => {
    expect(resizeRect(start, 'e', 18, 0, { grid: 20 })).toEqual({ x: 100, y: 80, w: 420, h: 300 })
    expect(resizeRect(start, 'nw', -27, -13, { grid: 20 })).toEqual({
      x: 80,
      y: 60,
      w: 420,
      h: 320,
    })
    const tiny = resizeRect(start, 'se', -180, -240, { grid: 20, minW: 260, minH: 160 })
    expect(tiny.w).toBe(260)
    expect(tiny.h).toBe(160)
  })

  test('resizeRect works across zoomed drag conversions', () => {
    const random = seeded(9001)
    for (let i = 0; i < 40; i++) {
      const edge = (['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const)[i % 8]
      const zoom = 0.2 + random() * 2.5
      const dxScreen = (random() - 0.5) * 500
      const dyScreen = (random() - 0.5) * 500
      const result = resizeRect(start, edge, dxScreen / zoom, dyScreen / zoom)
      expect(result.w).toBeGreaterThanOrEqual(MIN_TILE_W)
      expect(result.h).toBeGreaterThanOrEqual(MIN_TILE_H)
      if (edge.includes('e')) expect(result.x).toBe(start.x)
      if (edge.includes('n')) expect(result.y + result.h).toBe(start.y + start.h)
    }
  })
})

describe('fit and placement helpers', () => {
  test('fitRect centers the tile and fits inside padded viewport', () => {
    const rect: Rect = { x: 1000, y: 500, w: 400, h: 300 }
    const vp = fitRect(rect, 1440, 900, 60, 1)
    const topLeft = worldToScreen(vp, rect.x, rect.y)
    const bottomRight = worldToScreen(vp, rect.x + rect.w, rect.y + rect.h)
    expect(topLeft.x).toBeCloseTo((1440 - 400 * vp.zoom) / 2, 6)
    expect(topLeft.y).toBeCloseTo((900 - 300 * vp.zoom) / 2, 6)
    expect(topLeft.x).toBeGreaterThanOrEqual(60 - 1e-6)
    expect(bottomRight.x).toBeLessThanOrEqual(1440 - 60 + 1e-6)
    expect(vp.zoom).toBe(1)
  })

  test('fitRect clamps to min zoom and respects maxZoom', () => {
    const huge: Rect = { x: 0, y: 0, w: 1e7, h: 1e7 }
    expect(fitRect(huge, 1000, 800, 20).zoom).toBe(MIN_ZOOM)
    const small: Rect = { x: 0, y: 0, w: 10, h: 10 }
    expect(fitRect(small, 1000, 800, 20, 2).zoom).toBe(2)
  })

  test('fitRects uses bounds of every tile and handles an empty canvas', () => {
    const rects: Rect[] = [
      { x: 0, y: 0, w: 200, h: 100 },
      { x: 400, y: 300, w: 200, h: 100 },
    ]
    const vp = fitRects(rects, 1200, 800, 40, 1)
    const center = worldToScreen(vp, 300, 200)
    expect(center.x).toBeCloseTo(600, 6)
    expect(center.y).toBeCloseTo(400, 6)
    expect(vp.zoom).toBe(1)
    expect(fitRects([], 800, 600)).toEqual({ x: 0, y: 0, zoom: 1 })
  })

  test('rectsIntersect respects gaps', () => {
    const a: Rect = { x: 0, y: 0, w: 100, h: 100 }
    expect(rectsIntersect(a, { x: 50, y: 50, w: 100, h: 100 })).toBe(true)
    expect(rectsIntersect(a, { x: 100, y: 0, w: 100, h: 100 })).toBe(false)
    expect(rectsIntersect(a, { x: 110, y: 0, w: 100, h: 100 }, 20)).toBe(true)
    expect(rectsIntersect(a, { x: 121, y: 0, w: 100, h: 100 }, 20)).toBe(false)
  })

  test('findFreeSpot centers empty-canvas tiles and avoids overlapping occupied spots', () => {
    const size = { w: 400, h: 300 }
    const centered = findFreeSpot([], size, { x: 1000, y: 500 })
    expect(centered).toEqual({ x: snap(800), y: snap(350) })

    const existing: Rect[] = [{ x: 340, y: 310, w: 500, h: 400 }]
    const spot = findFreeSpot(existing, size, { x: 540, y: 510 }, { gap: 24, grid: GRID_SIZE })
    const placed: Rect = { x: spot.x, y: spot.y, w: size.w, h: size.h }
    expect(rectsIntersect(placed, existing[0], 23)).toBe(false)
    expect(Math.abs(spot.x) % GRID_SIZE).toBe(0)
    expect(Math.abs(spot.y) % GRID_SIZE).toBe(0)
  })

  test('findFreeSpot is deterministic and discovers non-overlapping slots for a dense cluster', () => {
    const existing: Rect[] = []
    for (let row = -1; row <= 1; row++) {
      for (let col = -1; col <= 1; col++) {
        existing.push({ x: col * 440, y: row * 340, w: 420, h: 320 })
      }
    }
    const first = findFreeSpot(existing, { w: 400, h: 300 }, { x: 0, y: 0 }, { gap: 20 })
    const second = findFreeSpot(existing, { w: 400, h: 300 }, { x: 0, y: 0 }, { gap: 20 })
    expect(first).toEqual(second)
    const rect: Rect = { x: first.x, y: first.y, w: 400, h: 300 }
    expect(existing.some((occupied) => rectsIntersect(rect, occupied, 19))).toBe(false)
  })
})

describe('display helpers', () => {
  test('gridSpacing stays legible across the zoom range', () => {
    for (let zoom = MIN_ZOOM; zoom <= MAX_ZOOM; zoom += 0.05) {
      const spacing = gridSpacing(zoom)
      expect(spacing).toBeGreaterThanOrEqual(18)
      expect(spacing).toBeLessThanOrEqual(48)
    }
    expect(gridSpacing(0)).toBe(24)
  })

  test('formatZoom and clamp', () => {
    expect(formatZoom(1)).toBe('100%')
    expect(formatZoom(0.555)).toBe('56%')
    expect(formatZoom(999)).toBe('300%')
    expect(clamp(5, 0, 3)).toBe(3)
    expect(clamp(-5, 0, 3)).toBe(0)
  })
})
