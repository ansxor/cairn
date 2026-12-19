import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { ClientEvent, Diff, ProjectState, ServerEvent, Workstream } from '../packages/shared'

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

async function omp() {
  invoke([binary, 'ticket', 'create', 'Agent review'])
  const launch = Bun.spawnSync([binary, 'spawn', '--driver', 'omp-rpc', '--ticket', '1', '--backend', 'git-worktree', '--json'], { cwd: root, env })
  assert.equal(launch.exitCode, 0, launch.stderr.toString())
  const ws: Workstream = JSON.parse(launch.stdout.toString())
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  const ready = Promise.withResolvers<void>()
  const timeout = setTimeout(() => ready.reject(new Error('No OMP ready frame')), 15000)
  socket.onmessage = ({ data }) => {
    const frame = JSON.parse(String(data)) as ServerEvent
    if (frame.type !== 'agent' || frame.id !== ws.id || frame.event.type !== 'StatusChange') return
    if (frame.event.status === 'idle') ready.resolve()
    if (frame.event.status === 'exited') ready.reject(new Error('OMP exited before ready'))
  }
  try {
    await ready.promise
    const state = await request<ProjectState>('/api/state')
    assert.equal(state.tickets[0].claimed_by, ws.id)
    assert.ok(state.canvas.tiles.some(tile => tile.kind === 'agent' && tile.target_ref === ws.id))
    await Bun.write(join(ws.path, 'review.txt'), 'Review result')
    const diff = await request<Diff>(`/api/workstreams/${ws.id}/diff`)
    assert.ok(diff.files.some(file => file.path === 'review.txt'))
    assert.equal(diff.files.length, 1, 'RPC setup should not leave unrelated files in the checkout')
    invoke(['git', '-C', ws.path, 'add', 'review.txt'])
    invoke(['git', '-C', ws.path, '-c', 'user.email=smoke@example.test', '-c', 'user.name=Smoke', 'commit', '--no-gpg-sign', '-qm', 'Review result'])
    await Bun.write(join(root, '.cairn/config.json'), JSON.stringify({ check: ['false'] }))
    const rejected = await request<{ ok: boolean }>(`/api/workstreams/${ws.id}/merge`, {})
    assert.equal(rejected.ok, false)
    assert.equal(await Bun.file(join(root, 'review.txt')).exists(), false)
    await Bun.write(join(root, '.cairn/config.json'), JSON.stringify({ check: ['git', 'diff', '--check', 'HEAD'] }))
    const accepted = await request<{ ok: boolean }>(`/api/workstreams/${ws.id}/merge`, {})
    assert.equal(accepted.ok, true)
    assert.equal(await Bun.file(join(root, 'review.txt')).text(), 'Review result')
    console.log('OMP RPC smoke passed: CLI spawn, ready frame, claim, agent tile, diff, rejected and accepted merges')
  } finally {
    clearTimeout(timeout)
    socket.close()
    await request(`/api/workstreams/${ws.id}/discard`, {})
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
    if (process.env.CAIRN_SMOKE_OMP === '1') await omp()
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
