import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hub } from '../core'
import {
  createRuntime,
  deleteHook,
  deserializeHookState,
  evaluate,
  fireHook,
  fireHooks,
  getHook,
  listHooks,
  registerHook,
  resumeHook,
  resumeHooks,
  serializeHookState,
  signalWorkflow,
} from './index'

async function withHub<T>(run: (hub: Hub, root: string) => Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'cairn-plugins-'))
  const hub = new Hub(root)
  try {
    return await run(hub, root)
  } finally {
    hub.close()
    rmSync(root, { recursive: true, force: true })
  }
}

describe('sandboxed evaluate capabilities', () => {
  test('exposes callable cairn namespaces bound to the acting identity', async () => {
    await withHub(async (hub) => {
      const created = await evaluate(
        hub,
        `return await cairn.tickets.create({ title: 'From plugin', body: 'body', labels: ['auto'] })`,
        'agent:tester',
      )
      const ticket = created as { id: number; title: string; labels: string[] }
      expect(ticket.title).toBe('From plugin')
      expect(ticket.labels).toEqual(['auto'])
      expect(hub.ticket(ticket.id)?.title).toBe('From plugin')

      await evaluate(
        hub,
        `return cairn.pages.write({ slug: 'plugin-notes', title: 'Notes', body: '# hello' })`,
        'agent:writer',
      )
      const page = hub.page('plugin-notes')!
      expect(page.title).toBe('Notes')
      expect(hub.revisions('plugin-notes')[0]!.author).toBe('agent:writer')

      await evaluate(hub, `return cairn.tickets.comment(${ticket.id}, 'noted')`, 'agent:commenter')
      expect(hub.comments(ticket.id)[0]!.author).toBe('agent:commenter')

      await evaluate(hub, `return cairn.tickets.claim(${ticket.id})`, 'agent:claimer')
      const claimed = hub.ticket(ticket.id)!
      expect(claimed.status).toBe('claimed')
      expect(claimed.claimed_by).toBe('agent:claimer')

      await evaluate(hub, `return cairn.messages.send('#board', 'hello board')`, 'agent:sender')
      const messages = hub.messages('#board')
      expect(messages.at(-1)!.from_ws).toBe('agent:sender')
      expect(messages.at(-1)!.body).toBe('hello board')

      await evaluate(hub, `return cairn.timeline.log('note', '#1', 'summary')`, 'agent:logger')
      expect(hub.timeline().some((event) => event.actor === 'agent:logger' && event.summary === 'summary')).toBe(true)

      const asset = (await evaluate(
        hub,
        `return await cairn.assets.attach('dot.txt', new TextEncoder().encode('hello'))`,
        'agent:assets',
      )) as { id: string; mime: string; created_by: string }
      expect(asset.mime).toBe('text/plain')
      expect(asset.created_by).toBe('agent:assets')
      expect(
        readFileSync(join(hub.root, '.cairn', 'assets', `${hub.asset(asset.id)!.sha256}.txt`), 'utf8'),
      ).toBe('hello')

      const names = (await evaluate(
        hub,
        `return {
          groups: Object.keys(cairn),
          ticketCalls: Object.keys(cairn.tickets),
          vcsCalls: Object.keys(cairn.vcs),
          workstreams: await cairn.vcs.list(),
          pages: cairn.pages.list().length,
        }`,
        'agent:tester',
      )) as { groups: string[]; ticketCalls: string[]; vcsCalls: string[]; workstreams: unknown[]; pages: number }
      expect(names.groups).toContain('tickets')
      expect(names.groups).toContain('pages')
      expect(names.groups).toContain('vcs')
      expect(names.groups).toContain('durable')
      expect(names.ticketCalls).toContain('list')
      expect(names.ticketCalls).toContain('create')
      expect(names.vcsCalls).toEqual(['list', 'get', 'diff'])
      expect(names.workstreams).toEqual([])
      expect(names.pages).toBeGreaterThanOrEqual(1)
    })
  })

  test('has no ambient fs, network, process, timers or dynamic code', async () => {
    await withHub(async (hub) => {
      const types = await evaluate(
        hub,
        `return [typeof fetch, typeof process, typeof Bun, typeof setTimeout, typeof globalThis, typeof fs]`,
      )
      expect(types).toEqual(['undefined', 'undefined', 'undefined', 'undefined', 'undefined', 'undefined'])
      await expect(evaluate(hub, `return fetch('https://example.invalid')`)).rejects.toThrow()
      await expect(evaluate(hub, `return require('fs')`)).rejects.toThrow()
      await expect(evaluate(hub, `return eval('1 + 1')`)).rejects.toThrow()
      await expect(evaluate(hub, `return Function('return 1')()`)).rejects.toThrow()
      await expect(evaluate(hub, `return Object.setPrototypeOf({}, null)`)).rejects.toThrow()
      await expect(evaluate(hub, `return cairn.vcs.create('x')`)).rejects.toThrow(/is not available/)
    })
  })

  test('enforces the active-time limit', async () => {
    await withHub(async (hub) => {
      const runtime = createRuntime(hub, 'agent:tester', { limits: { timeoutMs: 60 } })
      const result = await runtime.execute('while (true) {}')
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.kind).toBe('TimeoutExceeded')
    })
  })
})

describe('durable hooks and byte serialization', () => {
  test('suspends on durable wait, survives restart from bytes, and resumes after a signal', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cairn-hooks-'))
    let hub = new Hub(root)
    try {
      const hook = await registerHook(hub, {
        id: 'on-review',
        event: 'ticket_change',
        script: `
          const approval = await cairn.durable.waitFor("review-approval");
          const page = cairn.pages.write({
            slug: "summary",
            title: "Summary",
            body: "Approved: " + approval.note,
            summary: "auto",
          });
          return { slug: page.slug, rev: page.rev };
        `,
      })
      expect(hook.event).toBe('ticket_change')
      expect((await listHooks(hub)).map((item) => item.id)).toEqual(['on-review'])
      expect((await getHook(hub, 'on-review'))?.script).toContain('waitFor')

      const fired = await fireHooks(hub, 'ticket_change', { ticket: 1 })
      expect(fired).toHaveLength(1)
      expect(fired[0]!.status).toBe('suspended')
      expect(fired[0]!.bytes).toBeInstanceOf(Uint8Array)
      expect(fired[0]!.bytes!.length).toBeGreaterThan(0)
      expect(hub.page('summary')).toBeNull()

      const statePath = join(root, '.cairn', 'plugins', 'hooks', 'on-review.state')
      expect(existsSync(statePath)).toBe(true)
      expect(existsSync(join(root, '.cairn', 'plugins', 'hooks', 'on-review.pending.json'))).toBe(true)
      expect(Buffer.from(readFileSync(statePath)).equals(Buffer.from(fired[0]!.bytes!))).toBe(true)

      const snapshot = deserializeHookState(fired[0]!.bytes!)
      const reencoded = serializeHookState(snapshot)
      expect(Buffer.from(reencoded).equals(Buffer.from(fired[0]!.bytes!))).toBe(true)

      hub.close()
      hub = new Hub(root)

      const stillWaiting = await resumeHook(hub, 'on-review')
      expect(stillWaiting?.status).toBe('suspended')
      expect(hub.page('summary')).toBeNull()

      const signalDir = join(root, '.cairn', 'plugins', 'signals')
      mkdirSync(signalDir, { recursive: true })
      writeFileSync(
        join(signalDir, 'sig-review-approval.json'),
        JSON.stringify({ value: { note: 'ship it' }, at: Date.now() }),
      )
      const resumed = await resumeHooks(hub)
      expect(resumed).toHaveLength(1)
      expect(resumed[0]!.status).toBe('completed')
      expect(resumed[0]!.value).toEqual({ slug: 'summary', rev: 1 })
      const summary = hub.page('summary')!
      expect(summary.body).toBe('Approved: ship it')
      expect(hub.revisions('summary')[0]!.author).toBe('agent:plugin')
      expect(existsSync(statePath)).toBe(false)
      expect(await resumeHook(hub, 'on-review')).toBeNull()
    } finally {
      hub.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('signalWorkflow records signals that durable waitFor resolves immediately', async () => {
    await withHub(async (hub, root) => {
      await signalWorkflow(hub, 'preapproved', { ok: true })
      expect(existsSync(join(root, '.cairn', 'plugins', 'signals', 'sig-preapproved.json'))).toBe(true)
      await registerHook(hub, {
        id: 'preapproved',
        event: 'manual',
        script: `return await cairn.durable.waitFor('preapproved')`,
      })
      const result = await fireHook(hub, 'preapproved')
      expect(result.status).toBe('completed')
      expect(result.value).toEqual({ ok: true })
    })
  })

  test('fires immediate, wildcard, disabled and failing hooks; cleans up state', async () => {
    await withHub(async (hub, root) => {
      await registerHook(hub, {
        id: 'audit',
        event: 'ticket_change',
        actor: 'agent:auditor',
        script: `return { seen: event.type, ticket: event.payload.ticket }`,
      })
      await registerHook(hub, {
        id: 'wild',
        event: '*',
        script: `return event.type`,
      })
      await registerHook(hub, {
        id: 'off',
        event: 'ticket_change',
        enabled: false,
        script: `return 'never'`,
      })
      await registerHook(hub, {
        id: 'broken',
        event: 'ticket_change',
        script: `throw new Error('boom')`,
      })

      const audit = await fireHook(hub, 'audit', { ticket: 7 })
      expect(audit.status).toBe('completed')
      expect(audit.value).toEqual({ seen: 'ticket_change', ticket: 7 })

      const wildcard = await fireHooks(hub, 'page_edit', null)
      expect(wildcard.map((result) => result.hook)).toEqual(['wild'])
      expect(wildcard[0]!.value).toBe('page_edit')

      const skipped = await fireHook(hub, 'off')
      expect(skipped.status).toBe('skipped')

      const broken = await fireHook(hub, 'broken')
      expect(broken.status).toBe('failed')
      expect(broken.error?.message).toContain('boom')
      expect(existsSync(join(root, '.cairn', 'plugins', 'hooks', 'broken.state'))).toBe(false)

      expect(await deleteHook(hub, 'off')).toBe(true)
      expect(await getHook(hub, 'off')).toBeNull()
      expect(await deleteHook(hub, 'off')).toBe(false)
    })
  })
})
