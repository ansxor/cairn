import { expect, test } from 'bun:test'
import * as Schema from 'effect/Schema'
import {
  AgentEventSchema,
  CanvasGroupInputSchema,
  CanvasGroupSchema,
  ClientEventSchema,
  PageInputSchema,
  TicketInputSchema,
  ViewportSchema,
} from './index'

test('PTY dimensions must fit the native window size without truncation', () => {
  const valid = Schema.is(ClientEventSchema)
  const frame = { type: 'agent', id: 'ws-editor', command: { type: 'resize', rows: 24, cols: 80 } }
  expect(valid(frame)).toBe(true)
  for (const cols of [0, -1, 1.2, Infinity, 65536]) {
    expect(valid({ ...frame, command: { ...frame.command, cols } })).toBe(false)
  }
  expect(valid({ ...frame, command: { type: 'approval', id: 'call', approve: 'false' } })).toBe(false)
})

test('agent control frames enforce picker limits and correlated action ids', () => {
  const validCommand = Schema.is(ClientEventSchema)
  const base = { type: 'agent', id: 'ws-auth' }
  expect(validCommand({ ...base, command: { type: 'queryCommands', requestId: 'commands' } })).toBe(true)
  expect(validCommand({ ...base, command: { type: 'queryCommands', requestId: '' } })).toBe(false)
  expect(validCommand({ ...base, command: { type: 'queryModels', requestId: 'q1', query: '@slow', limit: 30 } })).toBe(true)
  expect(validCommand({ ...base, command: { type: 'queryModels', requestId: 'q1', limit: 51 } })).toBe(false)
  expect(validCommand({ ...base, command: { type: 'queryModels', requestId: 'q1', limit: 0 } })).toBe(false)
  expect(validCommand({ ...base, command: { type: 'setModel', requestId: 'a1', provider: 'p', modelId: 'm' } })).toBe(true)
  expect(validCommand({ ...base, command: { type: 'setThinkingLevel', requestId: 'a2', level: 'auto' } })).toBe(true)
  expect(validCommand({ ...base, command: { type: 'setThinkingLevel', requestId: '', level: 'auto' } })).toBe(false)

  const validEvent = Schema.is(AgentEventSchema)
  const commands = { type: 'CommandChoices', requestId: 'commands' }
  expect(validEvent({ ...commands, rows: [{ name: 'memory', description: '', subcommands: [{ name: 'mm list' }] }] })).toBe(true)
  expect(validEvent({ ...commands, rows: [{ name: 'memory', description: '', subcommands: [{ name: '' }] }] })).toBe(false)
  expect(validEvent({ type: 'AgentState', model: { provider: 'p', id: 'm', name: 'M' }, thinkingLevels: ['off', 'auto', 'high'], contextUsage: { tokens: 10, contextWindow: 100, percent: 10 } })).toBe(true)
  expect(validEvent({ type: 'ModelChoices', requestId: 'q1', rows: [{ provider: 'p', id: 'm', name: 'M', role: 'slow', thinkingLevel: 'high', current: true }], total: 1 })).toBe(true)
  expect(validEvent({ type: 'ModelChoices', requestId: 'q1', rows: [{ provider: 'p', id: '', name: 'M' }] })).toBe(false)
  expect(validEvent({ type: 'AgentActionResult', requestId: 'a1', ok: false, error: 'nope' })).toBe(true)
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

test('canvas groups require finite positive sizes and supported colors', () => {
  const group = {
    id: 'group-a',
    canvas_id: 'default',
    title: 'Group',
    color: 'accent',
    x: 0,
    y: 0,
    w: 100,
    h: 80,
  }
  const valid = Schema.is(CanvasGroupSchema)
  expect(valid(group)).toBe(true)
  for (const color of ['info', 'ok', 'warn']) expect(valid({ ...group, color })).toBe(true)
  for (const field of ['id', 'canvas_id'] as const) expect(valid({ ...group, [field]: '' })).toBe(false)
  for (const [field, value] of [
    ['color', 'danger'],
    ['x', NaN],
    ['y', Infinity],
    ['w', 0],
    ['h', -1],
  ] as const) {
    expect(valid({ ...group, [field]: value })).toBe(false)
  }
  const validInput = Schema.is(CanvasGroupInputSchema)
  expect(validInput({ group })).toBe(true)
  expect(validInput({ group, tileIds: ['tile-a', 'tile-a'] })).toBe(true)
  expect(validInput({ group, tileIds: [1] })).toBe(false)
})
