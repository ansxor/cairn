import { describe, expect, test } from 'bun:test'
import { fuzzyScore, rankBy } from './palette'

describe('fuzzyScore', () => {
  test('rejects out-of-order characters and scattered mid-word hits', () => {
    expect(fuzzyScore('zf', 'fit zoom')).toBe(-1)
    expect(fuzzyScore('arc', 'Keyboard shortcuts')).toBe(-1)
  })

  test('prefers substring and word-start matches over scattered ones', () => {
    expect(fuzzyScore('fit', 'Fit all tiles')).toBeGreaterThan(fuzzyScore('fit', 'diff tile'))
    expect(fuzzyScore('nt', 'New tile')).toBeGreaterThan(fuzzyScore('nt', 'onetwo'))
  })
})

describe('rankBy', () => {
  const items = [
    { label: 'Reset zoom', sub: 'canvas' },
    { label: 'New tile', sub: 'create' },
    { label: 'Toggle focus-zoom', sub: 'canvas' },
  ]

  test('drops non-matches and keeps best first', () => {
    const ranked = rankBy('zoom', items, (item) => [item.label, item.sub])
    expect(ranked.map((item) => item.label)).toEqual(['Reset zoom', 'Toggle focus-zoom'])
  })

  test('matches secondary fields', () => {
    expect(rankBy('create', items, (item) => [item.label, item.sub])[0]?.label).toBe('New tile')
  })

  test('empty query keeps original order', () => {
    expect(rankBy('  ', items, (item) => [item.label])).toEqual(items)
  })
})
