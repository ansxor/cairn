import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeUnknownSync } from 'effect/Schema'
import { AgentCommandSchema, type AgentEvent } from '../shared'
import { startOmpRpcDriver } from './rpc'

test('a dismissed question cannot consume the answer to a pending form or approval', async () => {
  const path = mkdtempSync(join(tmpdir(), 'cairn-questions-'))
  const script = join(path, 'dialogs.mjs')
  const events: AgentEvent[] = []
  const opened = Promise.withResolvers<void>()
  const result = Promise.withResolvers<string>()
  const html = '<form><booldeck><card name=publish>Publish?</card></booldeck></form>'
  try {
    await Bun.write(script, `
      import { createInterface } from 'node:readline'
      const write = frame => console.log(JSON.stringify(frame))
      const ui = frame => write({ type: 'extension_ui_request', ...frame })
      const replies = []
      write({ type: 'ready' })
      for await (const line of createInterface({ input: process.stdin })) {
        const frame = JSON.parse(line)
        if (frame.type === 'set_ask_dialog' && frame.enabled) {
          ui({ id: 'old', method: 'input', title: 'Old' })
          ui({ method: 'cancel', targetId: 'old' })
          ui({ id: 'permit', method: 'confirm', title: 'Allow?' })
          ui({ id: 'new', method: 'form', html: ${JSON.stringify(html)} })
        }
        if (frame.type !== 'extension_ui_response') continue
        replies.push(frame)
        if (frame.id === 'permit') {
          write({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: JSON.stringify(replies) } })
          break
        }
      }
    `)
    const driver = await startOmpRpcDriver({
      root: path, url: 'http://127.0.0.1:7750', driver: 'omp-rpc-ui', role: 'worker', cmd: `${process.execPath} ${script}`,
      workstream: {
        id: 'ws', name: 'test', backend: 'git-worktree', path, branch: 'ws/test', base_rev: 'HEAD',
        ticket_id: null, harness_cmd: 'omp', status: 'active', created_at: 0,
      },
    }, event => {
      events.push(event)
      if (event.type === 'Question' && event.id === 'new') opened.resolve()
      if (event.type === 'AssistantDelta') result.resolve(event.text)
    }, 'omp-rpc-ui')
    try {
      await opened.promise
      expect(events).toContainEqual({ type: 'QuestionClosed', id: 'old' })
      expect(events).toContainEqual(expect.objectContaining({ type: 'Question', id: 'new', method: 'form', html }))
      driver.send({ type: 'answer', id: 'old', response: { value: 'late' } })
      driver.send({ type: 'answer', id: 'new', response: { value: 'wrong dialog' } })
      driver.send(decodeUnknownSync(AgentCommandSchema)({ type: 'answer', id: 'new', response: { data: { publish: false } } }))
      driver.send({ type: 'answer', id: 'new', response: { cancelled: true } })
      driver.send({ type: 'approval', id: 'permit', approve: false })
      expect(JSON.parse(await result.promise)).toEqual([
        { type: 'extension_ui_response', id: 'new', data: { publish: false } },
        { type: 'extension_ui_response', id: 'permit', confirmed: false },
      ])
      expect(events).toContainEqual({ type: 'QuestionClosed', id: 'new' })
    } finally {
      driver.close()
    }
  } finally {
    rmSync(path, { recursive: true, force: true })
  }
})
