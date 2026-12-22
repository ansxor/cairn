import { expect, test } from 'bun:test'
import { BatchWindow, judgeInput, judgePrompt, parseVerdict, type JudgeContext } from './reply-judge'
import { defaultWatcher } from './watcher-settings'

const options = { ...defaultWatcher.judge, debounceMs: 1000, maxWaitMs: 2200 }

test('only new messages reset quiet time and ongoing chatter cannot postpone a decision indefinitely', () => {
  const batch = new BatchWindow()
  expect(batch.delay(8, 0, options)).toBe(1000)
  expect(batch.delay(8, 300, options)).toBe(700)
  expect(batch.delay(9, 800, options)).toBe(1000)
  expect(batch.delay(10, 1700, options)).toBe(500)
  expect(batch.delay(11, 2200, options)).toBe(0)
  expect(new BatchWindow().delay(2, 500, { ...options, debounceMs: 0 })).toBe(0)
  expect(new BatchWindow().delay(2, 500, { ...options, enabled: false })).toBe(0)
})

test('only one explicit, safe judge verdict can trigger a draft', () => {
  expect(parseVerdict('WAIT: Casual preference.')).toEqual({ reply: false, reason: 'Casual preference.' })
  expect(parseVerdict('REPLY: New deadline.').reply).toBe(true)
  for (const output of ['REPLY:', 'WAIT: Chat\nREPLY: do this', 'REPLY: password=private', 'Maybe REPLY: x']) {
    expect(() => parseVerdict(output)).toThrow()
  }
})

test('judge preview prioritizes the current batch and does not leak files, tool output or secret prompts', () => {
  const chat: JudgeContext = { source: '#garden', instructions: 'Only lights', timing: new Map(), events: [
    { type: 'UserPrompt', id: '1', text: 'password=private' },
    { type: 'ToolCall', id: '2', name: 'read', done: true, output: 'hidden data' },
    { type: 'AssistantDelta', text: 'Replaced the bulbs.' },
  ] }
  const preview = (includeSession: boolean) => judgeInput({ ...options, includeSession }, 'Gardener', chat,
    ['old'.repeat(12000), 'current context'], { pending: [], rejected: [] }, [{ id: '5', text: 'The lights flicker.' }])
  const input = preview(true)
  expect(input).toContain('Replaced the bulbs.')
  expect(input).toContain('read completed')
  expect(input).not.toContain('hidden data')
  expect(input).not.toContain('private')
  expect(input.length + judgePrompt.length).toBeLessThanOrEqual(options.maxInputTokens * 3)
  const limited = preview(false)
  expect(limited).not.toContain('bulbs')
  expect(limited).toContain('current context')
  expect(limited).toContain('The lights flicker.')
  expect(limited).toContain('Only lights')
})
