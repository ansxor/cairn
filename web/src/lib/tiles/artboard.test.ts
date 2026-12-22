import { describe, expect, test } from 'bun:test'
import { emptyArtboard, parseArtboard, serializeArtboard, type ArtboardDoc } from './artboard'

describe('artboard strokes', () => {
  test('parses existing artboards without strokes and keeps their content', () => {
    const body = JSON.stringify({
      version: 1,
      items: [
        {
          id: 'art-1',
          asset_id: 'asset-1',
          x: 12,
          y: 24,
          w: 200,
          h: 140,
          caption: 'Reference',
          note: 'Keep this annotation',
        },
      ],
    })
    const parsed = parseArtboard(body)
    expect(parsed.error).toBe('')
    expect(parsed.doc.items).toHaveLength(1)
    expect(parsed.doc.items[0]).toMatchObject({
      id: 'art-1',
      asset_id: 'asset-1',
      caption: 'Reference',
      note: 'Keep this annotation',
    })
    expect(parsed.doc.strokes).toEqual([])
    const reserialized = serializeArtboard(parsed.doc)
    expect(reserialized).not.toContain('"strokes"')
    expect(parseArtboard(reserialized).doc.items[0]).toMatchObject({
      caption: 'Reference',
      note: 'Keep this annotation',
    })
  })

  test('round-trips compact strokes alongside existing images and annotations', () => {
    const doc: ArtboardDoc = {
      version: 1,
      items: [
        {
          id: 'art-1',
          asset_id: 'asset-1',
          x: 10,
          y: 20,
          w: 220,
          h: 150,
          caption: 'Sketch reference',
          note: 'Do not lose this',
        },
      ],
      strokes: [
        { id: 'stroke-1', color: '#f97316', width: 4, points: [12.5, 18, 40.5, 44.5] },
        { id: 'stroke-2', color: '#2563eb', width: 2, points: [100, 100] },
      ],
    }
    const body = serializeArtboard(doc)
    const strokeLines = body.split('\n').filter((line) => line.includes('"strokes"'))
    expect(strokeLines).toHaveLength(1)
    const parsed = parseArtboard(body)
    expect(parsed.error).toBe('')
    expect(parsed.doc).toEqual(doc)
  })

  test('keeps strokes when normalizing legacy items and rejects malformed strokes', () => {
    const legacy = JSON.stringify({
      items: [
        { id: 'legacy-1', asset_id: 'asset-1', x: 0, y: 0, width: 120, height: 90, label: 'Legacy' },
      ],
      strokes: [{ id: 'stroke-1', color: '#111827', width: 3, points: [4, 5, 30, 40] }],
    })
    const parsed = parseArtboard(legacy)
    expect(parsed.error).toBe('')
    expect(parsed.doc.items[0]).toMatchObject({ id: 'legacy-1', w: 120, h: 90, caption: 'Legacy' })
    expect(parsed.doc.strokes).toHaveLength(1)

    const malformed = JSON.stringify({
      version: 1,
      items: [],
      strokes: [{ id: 'bad', color: '#111827', width: 3, points: 'not-a-flat-point-list' }],
    })
    const rejected = parseArtboard(malformed)
    expect(rejected.error).not.toBe('')
    expect(rejected.doc).toEqual(emptyArtboard())
  })
})
