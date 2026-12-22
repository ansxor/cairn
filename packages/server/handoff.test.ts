import { expect, test } from 'bun:test'
import { parseDecision } from './handoff'

const group = { notes: [1, 3], draft: 'Consider a higher contrast editor background.', reason: 'Two people reported low contrast.' }

test('a model may omit chatter but cannot cite unseen or duplicate notes', () => {
  expect(parseDecision(JSON.stringify({ groups: [group] }), 3)).toEqual([group])
  expect(parseDecision('{"groups":[]}', 3)).toEqual([])
  for (const notes of [[1, 4], [0], [-1], [], [2, 2], [1.5]]) {
    expect(() => parseDecision(JSON.stringify({ groups: [{ ...group, notes }] }), 3)).toThrow()
  }
  expect(() => parseDecision(JSON.stringify({ groups: [group, { ...group, notes: [3] }] }), 3)).toThrow()
  expect(() => parseDecision('I cannot process these notes.', 3)).toThrow()
})
