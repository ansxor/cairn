import { expect, test } from 'bun:test'
import * as Schema from 'effect/Schema'
import { ClientEventSchema, PageInputSchema, TicketInputSchema, ViewportSchema } from './index'

test('PTY dimensions must fit the native window size without truncation', () => {
  const valid = Schema.is(ClientEventSchema)
  const frame = { type: 'agent', id: 'ws-editor', command: { type: 'resize', rows: 24, cols: 80 } }
  expect(valid(frame)).toBe(true)
  for (const cols of [0, -1, 1.2, Infinity, 65536]) {
    expect(valid({ ...frame, command: { ...frame.command, cols } })).toBe(false)
  }
  expect(valid({ ...frame, command: { type: 'approval', id: 'call', approve: 'false' } })).toBe(false)
})

test('nested page slugs cannot escape Markdown exports and zero is a valid expected initial revision', () => {
  const valid = Schema.is(PageInputSchema)
  expect(valid({ slug: 'design/音楽', body: '', expected_rev: 0 })).toBe(true)
  for (const slug of ['../secrets', 'notes/../../x', '/absolute', 'notes\\outside', 'notes/./escape']) {
    expect(valid({ slug, body: 'x' })).toBe(false)
  }
})

test('invalid domain inputs do not reach SQLite or break the spatial transform', () => {
  expect(Schema.is(TicketInputSchema)({ title: 'Read docs', deps: [-1] })).toBe(false)
  expect(Schema.is(TicketInputSchema)({ title: 'Read docs', priority: 4 })).toBe(false)
  expect(Schema.is(ViewportSchema)({ x: 0, y: 0, zoom: 0 })).toBe(false)
  expect(Schema.is(ViewportSchema)({ x: NaN, y: 0, zoom: 1 })).toBe(false)
})
