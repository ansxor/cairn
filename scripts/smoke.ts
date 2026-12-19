import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Hub } from '../packages/core'

const binary = resolve(process.argv[2] ?? 'dist/cairn')
const root = mkdtempSync(join(tmpdir(), 'cairn-smoke-'))
function cli(...args: string[]) {
  const result = Bun.spawnSync([binary, ...args], { cwd: root })
  assert.equal(result.exitCode, 0, result.stderr.toString())
}

async function connect(id: string) {
  const client = new Client({ name: 'cairn-smoke', version: '1.0' })
  await client.connect(new StdioClientTransport({
    command: binary,
    args: ['mcp'],
    cwd: root,
    env: { CAIRN_ROOT: root, CAIRN_WORKSTREAM_ID: id, CAIRN_ROLE: 'worker' },
  }))
  return client
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args })
  assert.ok(!result.isError, `${name} failed: ${JSON.stringify(result.content)}`)
  return JSON.stringify(result.content)
}

try {
  cli('init')
  cli('ticket', 'create', 'Run the integration check', '--body', 'See [[plan]]')
  cli('ticket', 'create', 'Blocked release', '--deps', '1')
  cli('page', 'write', 'plan', 'Follow [[home]] and #1')
  const hub = new Hub(root)
  try {
    const ready = hub.ticket(1)
    assert.ok(ready)
    assert.ok(hub.backlinks(`#${ready.id}`).some(link => link.ref === '[[plan]]'))
    assert.ok(hub.backlinks('[[plan]]').some(link => link.ref === `#${ready.id}`))
    const sender = await connect('sender')
    try {
      const tools = (await sender.listTools()).tools.map(tool => tool.name)
      assert.ok(!tools.includes('merge_workstream'))
      const tickets = await call(sender, 'list_ready_tickets')
      assert.match(tickets, /Run the integration check/)
      assert.doesNotMatch(tickets, /Blocked release/)
      await call(sender, 'send_message', { to_workstream: 'reader', body: 'Check the release notes' })
      const reader = await connect('reader')
      try {
        assert.match(await call(reader, 'read_inbox'), /Check the release notes/)
      } finally {
        await reader.close()
      }
      await Bun.write(join(root, 'proof.txt'), 'Release notes')
      assert.match(await call(sender, 'attach_asset', { path: 'proof.txt', caption: 'Proof' }), /art:\/\//)
      assert.equal(hub.assets().length, 1)
      assert.ok(hub.timeline().some(event => event.ref_id === '[[plan]]'))
      cli('board', 'post', 'general', 'Ready to review #1')
      assert.equal(hub.messages('#general').at(-1)?.body, 'Ready to review #1')
      cli('export', 'snapshot')
      const snapshot = await Bun.file(join(root, 'snapshot/index.json')).json()
      assert.ok(snapshot.pages.some((page: { slug: string }) => page.slug === 'plan'))
      assert.equal(snapshot.assets[0].id, hub.assets()[0].id)
    } finally {
      await sender.close()
    }
  } finally {
    hub.close()
  }
  console.log('Cairn smoke passed: init, backlinks, DAG, scoped MCP, messages, asset, timeline, board and export')
} finally {
  rmSync(root, { recursive: true, force: true })
}
