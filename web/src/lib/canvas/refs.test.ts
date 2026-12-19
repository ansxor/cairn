/// <reference types="bun" />
import { describe, expect, test } from 'bun:test'
import type { SearchHit, Tile } from '../../../../packages/shared'
import { findTileForTarget, pageSlug, resolveRef, searchHitTarget, ticketNumber } from './refs'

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

describe('resolveRef', () => {
  test('maps canonical cross-link refs to tile kinds and normalized targets', () => {
    expect(resolveRef('#14')).toEqual({ kind: 'ticket', targetRef: '14' })
    expect(resolveRef(' #14 ')).toEqual({ kind: 'ticket', targetRef: '14' })
    expect(resolveRef('ticket:14')).toEqual({ kind: 'ticket', targetRef: '14' })
    expect(resolveRef('14')).toEqual({ kind: 'ticket', targetRef: '14' })
    expect(resolveRef('[[architecture]]')).toEqual({ kind: 'page', targetRef: 'architecture' })
    expect(resolveRef('[[ design/audio ]]')).toEqual({ kind: 'page', targetRef: 'design/audio' })
    expect(resolveRef('page:design/audio')).toEqual({ kind: 'page', targetRef: 'design/audio' })
    expect(resolveRef('home')).toEqual({ kind: 'page', targetRef: 'home' })
    expect(resolveRef('@ws-parser')).toEqual({ kind: 'agent', targetRef: 'ws-parser' })
    expect(resolveRef('ws:ws.parser')).toEqual({ kind: 'agent', targetRef: 'ws.parser' })
    expect(resolveRef('workstream:ws-parser')).toEqual({ kind: 'agent', targetRef: 'ws-parser' })
    expect(resolveRef('art://01JABC')).toEqual({ kind: 'artboard', targetRef: 'art://01JABC' })
    expect(resolveRef('commit:a1b2c3d')).toEqual({ kind: 'timeline', targetRef: 'commit:a1b2c3d' })
    expect(resolveRef('#general')).toEqual({ kind: 'board', targetRef: '#general' })
  })

  test('rejects empty or incomplete refs', () => {
    expect(resolveRef('')).toBeNull()
    expect(resolveRef('   ')).toBeNull()
    expect(resolveRef('[[]]')).toBeNull()
    expect(resolveRef('art://')).toBeNull()
    expect(resolveRef('commit:')).toBeNull()
  })

  test('normalizes page and ticket fragments', () => {
    expect(pageSlug('[[design/audio]]')).toBe('design/audio')
    expect(pageSlug('page:home')).toBe('home')
    expect(ticketNumber('#42')).toBe('42')
    expect(ticketNumber('ticket:42')).toBe('42')
  })
})

describe('findTileForTarget', () => {
  const tiles: Tile[] = [
    tile({ id: 'ticket-1', kind: 'ticket', target_ref: '14' }),
    tile({ id: 'page-1', kind: 'page', target_ref: 'architecture' }),
    tile({ id: 'art-1', kind: 'artboard', target_ref: 'art/sprites' }),
    tile({ id: 'agent-1', kind: 'agent', target_ref: 'ws-parser' }),
    tile({ id: 'board-1', kind: 'board', target_ref: '#general' }),
    tile({ id: 'timeline-1', kind: 'timeline', target_ref: 'all' }),
    tile({ id: 'diff-1', kind: 'diff', target_ref: 'ws-parser' }),
  ]

  test('matches canonical refs tolerantly', () => {
    expect(findTileForTarget(tiles, { kind: 'ticket', targetRef: '14' })?.id).toBe('ticket-1')
    expect(findTileForTarget(tiles, { kind: 'page', targetRef: 'architecture' })?.id).toBe('page-1')
    expect(findTileForTarget(tiles, { kind: 'agent', targetRef: 'ws-parser' })?.id).toBe('agent-1')
    expect(findTileForTarget(tiles, { kind: 'board', targetRef: '#general' })?.id).toBe('board-1')
    expect(findTileForTarget(tiles, { kind: 'diff', targetRef: 'ws-parser' })?.id).toBe('diff-1')
  })

  test('falls back to an existing timeline tile for commit refs', () => {
    expect(
      findTileForTarget(tiles, { kind: 'timeline', targetRef: 'commit:abcdef' })?.id,
    ).toBe('timeline-1')
  })

  test('returns undefined when no matching tile exists', () => {
    expect(findTileForTarget(tiles, { kind: 'ticket', targetRef: '99' })).toBeUndefined()
    expect(findTileForTarget(tiles, { kind: 'page', targetRef: 'missing' })).toBeUndefined()
  })
})

describe('searchHitTarget', () => {
  test('converts search hit refs into openRef-compatible refs', () => {
    const cases: SearchHit[] = [
      { kind: 'page', ref: 'design/audio', title: 'Audio', snippet: '' },
      { kind: 'ticket', ref: '#7', title: 'Bug', snippet: '' },
      { kind: 'ticket', ref: 'ticket:8', title: 'Bug', snippet: '' },
      { kind: 'commit', ref: 'commit:abc123', title: 'Commit', snippet: '' },
      { kind: 'commit', ref: 'abc123', title: 'Commit', snippet: '' },
      { kind: 'tile', ref: 'tile-abc', title: 'Tile', snippet: '' },
    ]
    expect(searchHitTarget(cases[0])).toEqual({ open: 'ref', ref: '[[design/audio]]' })
    expect(searchHitTarget(cases[1])).toEqual({ open: 'ref', ref: '#7' })
    expect(searchHitTarget(cases[2])).toEqual({ open: 'ref', ref: '#8' })
    expect(searchHitTarget(cases[3])).toEqual({ open: 'ref', ref: 'commit:abc123' })
    expect(searchHitTarget(cases[4])).toEqual({ open: 'ref', ref: 'commit:abc123' })
    expect(searchHitTarget(cases[5])).toEqual({ open: 'tile', id: 'tile-abc' })
  })

  test('returns null for unusable hits', () => {
    expect(searchHitTarget({ kind: 'tile', ref: '', title: '', snippet: '' })).toBeNull()
    expect(searchHitTarget({ kind: 'ticket', ref: 'nope', title: '', snippet: '' })).toBeNull()
    expect(searchHitTarget({ kind: 'page', ref: '[[ ]]', title: '', snippet: '' })).toBeNull()
  })
})
