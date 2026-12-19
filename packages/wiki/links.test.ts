import { describe, expect, test } from 'bun:test'
import * as fc from 'fast-check'
import { parseLinks, scanLinks } from './links'

const CANONICAL_REF_RE =
  /^(?:#\d+|\[\[[^[\]\n]+\]\]|@[A-Za-z0-9](?:[A-Za-z0-9_-]|\.[A-Za-z0-9_-])*|art:\/\/[A-Za-z0-9][A-Za-z0-9_-]*|commit:[0-9a-f]{4,64})$/

const slugArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9_/-]{0,12}$/)
const workstreamArb = fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9-]{0,10}$/)
const artArb = fc.stringMatching(/^[a-f0-9]{6,16}$/)
const commitArb = fc.stringMatching(/^[0-9a-f]{4,16}$/)
const refArb = fc.oneof(
  fc.integer({ min: 1, max: 100_000 }).map((n) => `#${n}`),
  slugArb.map((slug) => `[[${slug}]]`),
  workstreamArb.map((ws) => `@${ws}`),
  artArb.map((id) => `art://${id}`),
  commitArb.map((sha) => `commit:${sha.toLowerCase()}`),
)

describe('cross-link parser', () => {
  test('parses every canonical link kind', () => {
    const text =
      'See #14, [[design/audio]], @ws-parser, art://01Jabc_9 and commit:A1B2C3D4.'
    expect(parseLinks(text).map((link) => link.ref)).toEqual([
      '#14',
      '[[design/audio]]',
      '@ws-parser',
      'art://01Jabc_9',
      'commit:a1b2c3d4',
    ])
    expect(parseLinks(text).map((link) => link.kind)).toEqual([
      'ticket',
      'page',
      'workstream',
      'art',
      'commit',
    ])
  })

  test('normalizes and deduplicates references', () => {
    const links = parseLinks('[[slug|alias]] #0012 [[slug#section]] #12 commit:ABCD @ws @ws')
    expect(links.map((link) => link.ref)).toEqual(['[[slug]]', '#12', 'commit:abcd', '@ws'])
  })

  test('ignores emails, URL paths and scoped package names', () => {
    const text = 'mail a@b.com or https://example.com/@someone and @types/bun plus @real-ws'
    expect(parseLinks(text).map((link) => link.ref)).toEqual(['@real-ws'])
  })

  test('ignores links inside inline and fenced code', () => {
    const text = [
      'outside #1 and `#2 [[hidden]]`',
      '',
      '```md',
      '@inside and art://hidden',
      '```',
      '',
      '[[visible]]',
    ].join('\n')
    expect(parseLinks(text).map((link) => link.ref)).toEqual(['#1', '[[visible]]'])
  })

  test('inline code followed by blank lines does not loop and still parses later links', () => {
    const text = 'before\n\n`inline`\n\n\n#12 and [[after]]'
    expect(parseLinks(text).map((link) => link.ref)).toEqual(['#12', '[[after]]'])
  })

  test('ignores escaped links', () => {
    expect(parseLinks('\\#12 #13 \\[[nope]] [[yes]]').map((link) => link.ref)).toEqual(['#13', '[[yes]]'])
  })

  test('property: generated canonical links round-trip in order', () => {
    fc.assert(
      fc.property(fc.array(refArb, { minLength: 1, maxLength: 8 }), (refs) => {
        const text = refs.join(' ')
        const expected = [...new Set(refs)]
        expect(parseLinks(text).map((link) => link.ref)).toEqual(expected)
        const all = scanLinks(text)
        expect(all.map((link) => link.ref)).toEqual(refs)
        for (const link of all) {
          expect(text.slice(link.start, link.end)).toBe(link.raw)
        }
      }),
      { numRuns: 200 },
    )
  })

  test('property: arbitrary text yields canonical non-overlapping links', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (text) => {
        const all = scanLinks(text)
        const unique = parseLinks(text)
        const seen = new Set<string>()
        let previousEnd = 0
        for (const link of all) {
          expect(link.start).toBeGreaterThanOrEqual(previousEnd)
          expect(link.end).toBeGreaterThan(link.start)
          expect(link.end).toBeLessThanOrEqual(text.length)
          expect(text.slice(link.start, link.end)).toBe(link.raw)
          expect(link.ref).toMatch(CANONICAL_REF_RE)
          previousEnd = link.end
          seen.add(link.ref)
        }
        expect(unique.map((link) => link.ref)).toEqual([...seen])
        expect(new Set(unique.map((link) => link.ref)).size).toBe(unique.length)
      }),
      { numRuns: 300 },
    )
  })
})
