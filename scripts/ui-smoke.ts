import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { ClientEvent, ProjectState, ServerEvent, Workstream } from '../packages/shared'

const binary = resolve(process.argv[2] ?? 'dist/cairn')
const workspace = mkdtempSync(join(tmpdir(), 'cairn-ui-'))
const root = join(workspace, 'project')
mkdirSync(root)
const portProbe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
const port = portProbe.port
portProbe.stop()
const url = `http://127.0.0.1:${port}`
const env = { ...process.env, CAIRN_ROOT: root, CAIRN_URL: url }
const invoke = (args: string[], stdin?: string) => {
  const p = Bun.spawnSync(args, { cwd: root, env, stdin: stdin ? Buffer.from(stdin) : 'ignore' })
  assert.equal(p.exitCode, 0, p.stderr.toString())
}
const request = async <T>(path: string, body?: unknown): Promise<T> => {
  const response = await fetch(url + path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`)
  return response.json() as Promise<T>
}

async function terminal() {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  const event = Promise.withResolvers<void>()
  let output = ''
  socket.onmessage = ({ data }) => {
    const msg = JSON.parse(String(data)) as ServerEvent
    if (msg.type === 'agent' && msg.event.type === 'TerminalOutput') {
      output = (output + msg.event.data).slice(-4096)
      if (output.includes('cairn-ready-37')) event.resolve()
    }
  }
  const send = (msg: ClientEvent) => socket.send(JSON.stringify(msg))
  try {
    const opened = Promise.withResolvers<void>()
    socket.onopen = () => opened.resolve()
    socket.onerror = () => opened.reject(new Error('WebSocket connection failed'))
    await opened.promise
    const work = await request<Workstream>('/api/spawn', { driver: 'pty', cmd: 'sh', backend: 'git-worktree' })
    send({ type: 'agent', id: work.id, command: { type: 'resize', cols: 100, rows: 30 } })
    send({ type: 'agent', id: work.id, command: { type: 'input', text: "printf 'cairn-ready-%d\\n' 37\r" } })
    const timeout = setTimeout(() => event.reject(new Error('No terminal output from PTY')), 5000)
    try {
      await event.promise
    } finally {
      clearTimeout(timeout)
      send({ type: 'agent', id: work.id, command: { type: 'stop' } })
      await request(`/api/workstreams/${work.id}/discard`, {})
    }
  } finally {
    socket.close()
  }
}

async function main() {
  invoke(['git', 'init', '-q', '-b', 'main'])
  invoke(['git', 'fast-import', '--quiet'], 'commit refs/heads/main\ncommitter Builder <build@example.test> 1700000000 +0000\ndata 9\nSeed test\n\ndone\n')
  invoke([binary, 'init'])
  const ui = Bun.spawn([binary, 'ui', '--port', String(port)], { cwd: root, env, stdout: 'pipe', stderr: 'inherit' })
  try {
    const ready = await ui.stdout.getReader().read()
    assert.ok(!ready.done, 'UI exited before startup')
    const html = await (await fetch(url)).text()
    const bundle = html.match(/src=["']?(\/assets\/[\w.-]+\.js)/)?.[1]
    assert.ok(bundle, 'No embedded application entry')
    assert.equal((await fetch(url + bundle)).ok, true)
    const state = await request<ProjectState>('/api/state')
    assert.ok(state.canvas.tiles.some(tile => tile.kind === 'page'))
    assert.equal((await fetch(url + '/api/state', { headers: { origin: 'https://example.invalid' } })).ok, false)
    const client = new Client({ name: 'cairn-http', version: '1.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', url)))
    try {
      assert.ok((await client.listTools()).tools.some(tool => tool.name === 'list_ready_tickets'))
      const result = await client.callTool({ name: 'cairn_eval', arguments: { script: 'return 17 * 19' } })
      assert.ok(!result.isError)
      assert.match(JSON.stringify(result.content), /323/)
    } finally {
      await client.close()
    }
    await terminal()
    console.log('Cairn UI smoke passed: embedded bundle, state, origin, HTTP MCP, sandbox, Git checkout, WebSocket PTY')
  } finally {
    ui.kill()
    await ui.exited
  }
}
try {
  await main()
} finally {
  rmSync(workspace, { recursive: true, force: true })
}
