/// <reference types="bun" />
import { describe, expect, test } from 'bun:test'
import type { ProjectState, Tile, TileKind } from '../../../../packages/shared'
import { MIN_TILE_H, MIN_TILE_W, TILE_HEADER_H } from './math'
import {
  TILE_KINDS,
  computeTileLinks,
  defaultTileSize,
  orderedTiles,
  tileMeta,
  tileRect,
} from './model'

function tile(partial: Partial<Tile> & Pick<Tile, 'id' | 'kind' | 'target_ref'>): Tile {
  return {
    canvas_id: 'default',
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    z_index: 0,
    minimized: 0,
    ...partial,
  }
}

function emptyState(tiles: Tile[] = []): ProjectState {
  return {
    canvas: {
      id: 'default',
      name: 'default',
      viewport: { x: 0, y: 0, zoom: 1 },
      tiles,
    },
    pages: [
      {
        id: 1,
        slug: 'home',
        title: 'Home',
        kind: 'markdown',
        body: '',
        rev: 1,
        pinned: 1,
        updated_at: 1,
      },
    ],
    tickets: [
      {
        id: 14,
        title: 'Polish canvas',
        body: '',
        status: 'open',
        priority: 1,
        labels: [],
        claimed_by: null,
        checkout_id: null,
        acceptance: '',
        created_at: 1,
        updated_at: 1,
        deps: [],
      },
    ],
    workstreams: [
      {
        id: 'ws-parser',
        name: 'Parser',
        backend: 'ovnfs',
        path: '/tmp/ws-parser',
        branch: 'ws-parser',
        base_rev: 'main',
        ticket_id: 14,
        harness_cmd: null,
        status: 'active',
        created_at: 1,
      },
    ],
    messages: [
      {
        id: 1,
        ts: 1,
        from_ws: 'ws-parser',
        to_target: '#general',
        kind: 'msg',
        body: 'hello',
        read_at: null,
      },
    ],
    timeline: [
      {
        id: 1,
        ts: 1,
        kind: 'commit',
        actor: 'human',
        ref_id: 'commit:abc',
        summary: 'Initial commit',
        payload_json: '{}',
      },
    ],
  }
}

describe('tile kind metadata', () => {
  test('lists every tile kind once and default sizes satisfy minimums', () => {
    const kinds = TILE_KINDS.map((info) => info.kind)
    expect(new Set(kinds).size).toBe(kinds.length)
    expect(kinds.sort()).toEqual(
      (
        [
          'agent',
          'terminal',
          'page',
          'ticket',
          'ticket_board',
          'diff',
          'timeline',
          'artboard',
          'board',
        ] as TileKind[]
      ).sort(),
    )
    for (const kind of kinds) {
      const size = defaultTileSize(kind)
      expect(size.w).toBeGreaterThanOrEqual(MIN_TILE_W)
      expect(size.h).toBeGreaterThanOrEqual(MIN_TILE_H)
    }
    expect(TILE_KINDS.every((info) => info.label.length > 0 && info.description.length > 0)).toBe(
      true,
    )
  })

  test('tileRect uses the collapsed header height for minimized tiles', () => {
    const normal = tile({ id: 'a', kind: 'page', target_ref: 'home', x: 10, y: 20, w: 400, h: 300 })
    const minimized = { ...normal, minimized: 1 }
    expect(tileRect(normal)).toEqual({ x: 10, y: 20, w: 400, h: 300 })
    expect(tileRect(minimized)).toEqual({ x: 10, y: 20, w: 400, h: TILE_HEADER_H })
  })

  test('tileMeta resolves page, ticket, workstream, board, and summary labels', () => {
    const state = emptyState()
    expect(tileMeta(tile({ id: 'p', kind: 'page', target_ref: 'home' }), state)).toEqual({
      label: 'Home',
      sub: 'page · home',
    })
    expect(tileMeta(tile({ id: 't', kind: 'ticket', target_ref: '14' }), state).label).toBe(
      '#14 Polish canvas',
    )
    expect(tileMeta(tile({ id: 't2', kind: 'ticket', target_ref: '#14' }), state).label).toBe(
      '#14 Polish canvas',
    )
    expect(tileMeta(tile({ id: 'a', kind: 'agent', target_ref: 'ws-parser' }), state).label).toBe(
      'Parser',
    )
    expect(tileMeta(tile({ id: 'd', kind: 'diff', target_ref: 'ws-parser' }), state).label).toBe(
      'Diff · Parser',
    )
    expect(tileMeta(tile({ id: 'b', kind: 'board', target_ref: '#general' }), state).label).toBe(
      'Board · #general',
    )
    expect(tileMeta(tile({ id: 'tb', kind: 'ticket_board', target_ref: '' }), state).sub).toBe(
      '1 ticket',
    )
    expect(tileMeta(tile({ id: 'tl', kind: 'timeline', target_ref: 'all' }), state).sub).toBe(
      '1 event',
    )
  })
})

describe('tile ordering and links', () => {
  test('orderedTiles sorts spatially by row then column', () => {
    const tiles = [
      tile({ id: 'c', kind: 'page', target_ref: 'c', x: 500, y: 100 }),
      tile({ id: 'a', kind: 'page', target_ref: 'a', x: 50, y: 100 }),
      tile({ id: 'b', kind: 'page', target_ref: 'b', x: 0, y: 10 }),
    ]
    expect(orderedTiles(tiles).map((entry) => entry.id)).toEqual(['b', 'a', 'c'])
  })

  test('computeTileLinks connects agent/diff tiles to tickets and messages to boards', () => {
    const tiles = [
      tile({ id: 'agent', kind: 'agent', target_ref: 'ws-parser' }),
      tile({ id: 'diff', kind: 'diff', target_ref: 'ws-parser' }),
      tile({ id: 'ticket', kind: 'ticket', target_ref: '14' }),
      tile({ id: 'board', kind: 'board', target_ref: '#general' }),
    ]
    const links = computeTileLinks(emptyState(tiles))
    expect(links.map((link) => link.kind)).toEqual(['dep', 'dep', 'msg'])
    expect(new Set(links.map((link) => link.key)).size).toBe(links.length)
    for (const link of links) expect(link.d.startsWith('M ')).toBe(true)
  })

  test('computeTileLinks ignores unrelated tiles and uses the drag preview rect', () => {
    const tiles = [tile({ id: 'agent', kind: 'agent', target_ref: 'other' })]
    expect(computeTileLinks(emptyState(tiles))).toEqual([])

    const linkedTiles = [
      tile({ id: 'agent', kind: 'agent', target_ref: 'ws-parser', x: 0, y: 0, w: 400, h: 300 }),
      tile({ id: 'ticket', kind: 'ticket', target_ref: '14', x: 800, y: 0, w: 400, h: 300 }),
    ]
    const still = computeTileLinks(emptyState(linkedTiles))
    expect(still.length).toBe(1)
    const moved = computeTileLinks(emptyState(linkedTiles), {
      tileId: 'agent',
      rect: { x: 0, y: 200, w: 400, h: 300 },
    })
    expect(moved[0].d).not.toBe(still[0].d)
    expect(moved[0].d).toContain('M 200 350 ')
  })
})
