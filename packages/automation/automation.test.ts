import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hub } from '../core'
import { hookCommand, startHookDispatcher } from './index'

test('a ticket hook suspends across UI restarts and updates the wiki once after a signal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-workflow-'))
  let hub = new Hub(root)
  let refreshes = 0
  const refresh = () => { refreshes++ }
  let dispatcher = await startHookDispatcher(hub, refresh)
  try {
    const file = join(root, 'review.js')
    await Bun.write(file, `const decision = await cairn.durable.waitFor('review-gate')
      return await cairn.pages.write({ slug: 'decision', body: decision + ' ' + event.payload.ref_id })`)
    await hookCommand(hub, ['register', 'review', 'ticket_change', file])
    const ticket = hub.createTicket({ title: 'Review this' })
    await dispatcher.notify()
    expect(hub.timeline().some(row => row.kind === 'hook_run' && row.summary.includes('suspended'))).toBe(true)
    expect(hub.page('decision')).toBeNull()
    await dispatcher.close()
    hub.close()
    hub = new Hub(root)
    dispatcher = await startHookDispatcher(hub, refresh)
    await hookCommand(hub, ['signal', 'review-gate', '"Approved"'])
    await dispatcher.notify()
    await dispatcher.notify()
    expect(hub.page('decision')).toMatchObject({ body: `Approved #${ticket.id}`, rev: 1 })
    expect(refreshes).toBeGreaterThan(0)
  } finally {
    await dispatcher.close()
    hub.close()
    rmSync(root, { recursive: true, force: true })
  }
})
