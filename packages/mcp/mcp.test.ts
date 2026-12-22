import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { CallToolResult, JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Hub } from '../core'
import { startServer, type ServerDeps, type ServerHandle } from '../server'
import type { AgentDriver, AgentOptions, Workstream } from '../shared'
import { createMcpContext, createMcpServer, startMcpHttpServer, type McpContext } from './index'

class MemoryTransport implements Transport {
  peer: MemoryTransport | null = null
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void
  async start(): Promise<void> {}
  async send(message: JSONRPCMessage): Promise<void> {
    const target = this.peer
    queueMicrotask(() => target?.onmessage?.(message))
  }
  async close(): Promise<void> {
    this.onclose?.()
  }
}

function linkedTransports(): [MemoryTransport, MemoryTransport] {
  const left = new MemoryTransport()
  const right = new MemoryTransport()
  left.peer = right
  right.peer = left
  return [left, right]
}

interface Connection {
  client: Client
  server: McpServer
  close: () => Promise<void>
}

async function connectInMemory(ctx: McpContext): Promise<Connection> {
  const server = createMcpServer(ctx)
  const [clientTransport, serverTransport] = linkedTransports()
  const client = new Client({ name: 'cairn-test', version: '0.1.0' })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return {
    client,
    server,
    close: async () => {
      await client.close().catch(() => undefined)
      await server.close().catch(() => undefined)
      await ctx.close().catch(() => undefined)
    },
  }
}

async function connectHttp(url: URL): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const transport = new StreamableHTTPClientTransport(url)
  const client = new Client({ name: 'cairn-http-test', version: '0.1.0' })
  await client.connect(transport)
  return { client, transport }
}

function textOf(result: CallToolResult): string {
  const first = result.content[0]
  if (first && first.type === 'text') return first.text
  return ''
}

function parseJson(result: CallToolResult): unknown {
  return JSON.parse(textOf(result))
}

interface FakeAgent {
  options: AgentOptions
  emit: (event: unknown) => void
}

interface MutableServerState {
  agents: Map<string, FakeAgent>
  cleaned: string[]
}

const roots: string[] = []
const closes: Array<() => Promise<unknown>> = []

function tempRoot(prefix = 'cairn-mcp-test-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function fakeServerDeps(): { deps: Partial<ServerDeps>; state: MutableServerState } {
  const state: MutableServerState = { agents: new Map(), cleaned: [] }
  const deps: Partial<ServerDeps> = {
    startAgent: async (options): Promise<AgentDriver> => {
      state.agents.set(options.workstream.id, { options, emit: () => undefined })
      return { send: () => undefined, close: () => undefined }
    },
    createCheckout: async (root, id): Promise<Workstream> => ({
      id,
      name: id,
      backend: 'git-worktree',
      path: join(root, '.cairn', 'checkouts', id),
      branch: `cairn/${id}`,
      base_rev: 'base',
      ticket_id: null,
      harness_cmd: null,
      status: 'active',
      created_at: Date.now(),
    }),
    cleanCheckout: async (_root, ws) => {
      state.cleaned.push(ws.id)
    },
    diff: async () => ({ ahead: 0, behind: 0, files: [] }),
    runCheck: async () => ({ ok: true, output: 'ok' }),
    merge: async () => ({ ok: true, output: 'merged' }),
    syncHistory: async () => 0,
  }
  return { deps, state }
}

const servers: ServerHandle[] = []

async function startTestServer(): Promise<{
  root: string
  server: ServerHandle
  fake: { deps: Partial<ServerDeps>; state: MutableServerState }
}> {
  const root = tempRoot()
  const fake = fakeServerDeps()
  const server = await startServer({ root, port: 0, host: '127.0.0.1', deps: fake.deps, pollMs: 20 })
  servers.push(server)
  return { root, server, fake }
}

afterEach(async () => {
  for (const close of closes.splice(0)) {
    await close().catch(() => undefined)
  }
  for (const server of servers.splice(0)) {
    await server.stop().catch(() => undefined)
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

const DIRECTOR_ONLY = ['create_workstream', 'spawn_agent', 'merge_workstream', 'canvas_place_tile']

describe('cairn MCP server', () => {
  test('director exposes all blueprint tools; worker tool list omits director tools', async () => {
    const root = tempRoot()
    const directorCtx = createMcpContext({
      root,
      url: 'http://127.0.0.1:1',
      role: 'director',
      workstreamId: 'ws-director',
      env: {},
    })
    const director = await connectInMemory(directorCtx)
    closes.push(director.close)
    const directorTools = (await director.client.listTools()).tools.map((tool) => tool.name)
    for (const name of [
      'render_widget',
      'list_ready_tickets',
      'claim_ticket',
      'comment_ticket',
      'mark_review',
      'list_workstreams',
      'create_workstream',
      'spawn_agent',
      'workstream_diff',
      'run_check',
      'merge_workstream',
      'canvas_place_tile',
      'read_page',
      'write_page',
      'attach_asset',
      'list_agents',
      'send_message',
      'post_board',
      'read_inbox',
      'cairn_eval',
      'timeline_recent',
    ]) {
      expect(directorTools).toContain(name)
    }

    const workerCtx = createMcpContext({
      root,
      url: 'http://127.0.0.1:1',
      role: 'worker',
      workstreamId: 'ws-worker',
      env: {},
    })
    const worker = await connectInMemory(workerCtx)
    closes.push(worker.close)
    const workerTools = (await worker.client.listTools()).tools.map((tool) => tool.name)
    expect(workerTools).toContain('render_widget')
    expect(workerTools).toContain('list_ready_tickets')
    expect(workerTools).toContain('attach_asset')
    expect(workerTools).toContain('workstream_diff')
    for (const name of DIRECTOR_ONLY) {
      expect(workerTools).not.toContain(name)
    }
  })

  test('render_widget only acknowledges delivery into a live conversation and replays the widget', async () => {
    const { server, root } = await startTestServer()
    const response = await fetch(`${server.url}/api/spawn`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ driver: 'omp-rpc-ui' }),
    })
    const workstream = await response.json() as Workstream
    const options = { root, role: 'worker' as const, url: server.url, env: {} }
    const worker = await connectInMemory(createMcpContext({ ...options, workstreamId: workstream.id }))
    const detached = await connectInMemory(createMcpContext(options))
    closes.push(worker.close, detached.close)
    const render = (title: string, html: string) =>
      worker.client.callTool({ name: 'render_widget', arguments: { title, html } })
    const widget = { title: 'Breakdown', html: '<details><summary>Totals</summary>42</details>' }
    expect((await detached.client.callTool({ name: 'render_widget', arguments: widget })).isError).toBe(true)
    const result = await render(widget.title, widget.html)
    expect(result.content).toEqual([{ type: 'text', text: 'widget_ready' }])
    const socket = new WebSocket(server.url.replace('http:', 'ws:') + '/ws')
    try {
      const received = Promise.withResolvers<unknown>()
      socket.onerror = () => received.reject(new Error('Widget replay connection failed'))
      socket.onmessage = ({ data }) => {
        const frame = JSON.parse(data)
        if (frame.event?.type === 'Widget') received.resolve(frame)
      }
      expect(await received.promise).toMatchObject({ id: workstream.id, replay: true, event: { type: 'Widget', ...widget } })
    } finally { socket.close() }
    expect((await render(' ', '<p>Totals')).isError).toBe(true)
    expect((await render('Totals', '\n\t')).isError).toBe(true)
    expect((await render('Totals', 'x'.repeat(65_537))).isError).toBe(true)
  })

  test('worker ticket, wiki, asset, messaging, eval, and timeline tools work', async () => {
    const root = tempRoot()
    const checkout = join(root, 'checkout')
    mkdirSync(checkout, { recursive: true })
    writeFileSync(join(checkout, 'art.txt'), 'worker art')
    const outsideDir = mkdtempSync(join(tmpdir(), 'cairn-mcp-outside-'))
    roots.push(outsideDir)
    const outsideFile = join(outsideDir, 'secret.txt')
    writeFileSync(outsideFile, 'outside')
    symlinkSync(outsideFile, join(checkout, 'link.txt'))

    const seed = new Hub(root)
    seed.saveWorkstream({
      id: 'ws-worker',
      name: 'ws-worker',
      backend: 'git-worktree',
      path: checkout,
      branch: 'cairn/worker',
      base_rev: 'base',
      ticket_id: null,
      harness_cmd: null,
      status: 'active',
      created_at: Date.now(),
    })
    const readyTicket = seed.createTicket({ title: 'Ready ticket' }, 'human')
    const blockedTicket = seed.createTicket({ title: 'Blocked ticket' }, 'human')
    seed.addDependency(blockedTicket.id, readyTicket.id)
    seed.sendMessage('ws-other', 'ws-worker', 'incoming message', 'msg')

    const ctx = createMcpContext({
      root,
      url: 'http://127.0.0.1:1',
      role: 'worker',
      workstreamId: 'ws-worker',
      env: {},
    })
    const connection = await connectInMemory(ctx)
    closes.push(connection.close)
    const call = (name: string, args: Record<string, unknown>) =>
      connection.client.callTool({ name, arguments: args }) as Promise<CallToolResult>

    const ready = await call('list_ready_tickets', {})
    expect(ready.isError).not.toBe(true)
    const readyList = parseJson(ready) as Array<{ id: number }>
    expect(readyList.map((item) => item.id)).toEqual([readyTicket.id])

    const claimed = await call('claim_ticket', { id: readyTicket.id })
    expect(claimed.isError).not.toBe(true)
    const claimedTicket = parseJson(claimed) as { status: string; claimed_by: string }
    expect(claimedTicket.status).toBe('claimed')
    expect(claimedTicket.claimed_by).toBe('ws-worker')

    const comment = await call('comment_ticket', { id: readyTicket.id, body: 'noted' })
    expect(comment.isError).not.toBe(true)
    const review = await call('mark_review', { id: readyTicket.id, summary: 'ready for review' })
    expect(review.isError).not.toBe(true)
    expect((parseJson(review) as { status: string }).status).toBe('review')
    expect(seed.comments(readyTicket.id).map((item) => item.body)).toEqual(['noted', 'ready for review'])

    const write = await call('write_page', {
      slug: 'worker-notes',
      body: 'hello from worker',
      summary: 'initial',
    })
    expect(write.isError).not.toBe(true)
    const read = await call('read_page', { slug: 'worker-notes' })
    expect(read.isError).not.toBe(true)
    const pageView = parseJson(read) as { page: { body: string }; html: string }
    expect(pageView.page.body).toBe('hello from worker')
    expect(pageView.html).toContain('hello from worker')

    const attached = await call('attach_asset', { path: 'art.txt', caption: 'inside asset' })
    expect(attached.isError).not.toBe(true)
    const ref = textOf(attached)
    expect(ref.startsWith('art://')).toBe(true)
    const assetId = ref.slice('art://'.length)
    expect(seed.asset(assetId)?.created_by).toBe('agent:ws-worker')

    const outside = await call('attach_asset', { path: outsideFile })
    expect(outside.isError).toBe(true)
    expect(textOf(outside)).toContain('outside')
    const escaped = await call('attach_asset', { path: join(checkout, 'link.txt') })
    expect(escaped.isError).toBe(true)
    expect(textOf(escaped)).toContain('outside')

    const sent = await call('send_message', { to_workstream: 'ws-other', body: 'hello other' })
    expect(sent.isError).not.toBe(true)
    expect(seed.messages('ws-other').some((message) => message.body === 'hello other')).toBe(true)

    const board = await call('post_board', { channel: 'general', body: 'board news' })
    expect(board.isError).not.toBe(true)
    expect((parseJson(board) as { to_target: string }).to_target).toBe('#general')
    expect(seed.messages('#general')).toHaveLength(1)

    const inbox = await call('read_inbox', {})
    expect(inbox.isError).not.toBe(true)
    const inboxMessages = parseJson(inbox) as Array<{ body: string; read_at: number | null }>
    expect(inboxMessages.some((message) => message.body === 'incoming message')).toBe(true)
    expect(seed.messages('ws-worker').find((message) => message.body === 'incoming message')?.read_at).not.toBeNull()

    const evalResult = await call('cairn_eval', { script: 'return cairn.tickets.list().length' })
    expect(evalResult.isError).not.toBe(true)
    expect(Number(textOf(evalResult))).toBeGreaterThanOrEqual(2)

    const timeline = await call('timeline_recent', { limit: 5 })
    expect(timeline.isError).not.toBe(true)
    expect((parseJson(timeline) as unknown[]).length).toBeGreaterThan(0)

    const listed = await call('list_agents', {})
    expect(listed.isError).not.toBe(true)
    expect((parseJson(listed) as Array<{ id: string }>).some((ws) => ws.id === 'ws-worker')).toBe(true)

    seed.close()
  })

  test('director spawn_agent reaches the running UI process and canvas_place_tile persists', async () => {
    const { root, server, fake } = await startTestServer()
    mkdirSync(join(root, 'director'), { recursive: true })
    mkdirSync(join(root, 'target'), { recursive: true })
    server.hub.saveWorkstream({
      id: 'ws-director',
      name: 'ws-director',
      backend: 'git-worktree',
      path: join(root, 'director'),
      branch: 'cairn/director',
      base_rev: 'base',
      ticket_id: null,
      harness_cmd: null,
      status: 'active',
      created_at: Date.now(),
    })
    server.hub.saveWorkstream({
      id: 'ws-target',
      name: 'ws-target',
      backend: 'git-worktree',
      path: join(root, 'target'),
      branch: 'cairn/target',
      base_rev: 'base',
      ticket_id: null,
      harness_cmd: null,
      status: 'active',
      created_at: Date.now(),
    })
    const ctx = createMcpContext({
      root,
      url: server.url,
      role: 'director',
      workstreamId: 'ws-director',
      env: {},
    })
    const connection = await connectInMemory(ctx)
    closes.push(connection.close)
    const call = (name: string, args: Record<string, unknown>) =>
      connection.client.callTool({ name, arguments: args }) as Promise<CallToolResult>

    const spawned = await call('spawn_agent', {
      workstream_id: 'ws-target',
      driver: 'omp-rpc',
      prompt: 'DIRECTOR SECRET PROMPT',
    })
    expect(spawned.isError).not.toBe(true)
    const spawnedWs = parseJson(spawned) as Workstream
    expect(spawnedWs.id).toBe('ws-target')
    const agent = fake.state.agents.get('ws-target')
    expect(agent).toBeDefined()
    expect(agent!.options.prompt).toBe('DIRECTOR SECRET PROMPT')
    expect(agent!.options.url).toBe(server.url)
    expect(agent!.options.role).toBe('worker')
    expect(server.hub.canvas('default').tiles.some((tile) => tile.target_ref === 'ws-target')).toBe(true)
    expect(JSON.stringify(server.hub.timeline(20))).not.toContain('DIRECTOR SECRET PROMPT')

    const missing = await call('spawn_agent', {
      workstream_id: 'ws-missing',
      driver: 'omp-rpc',
    })
    expect(missing.isError).toBe(true)

    const placed = await call('canvas_place_tile', {
      kind: 'page',
      target_ref: 'home',
      x: 10,
      y: 20,
      w: 300,
      h: 200,
    })
    expect(placed.isError).not.toBe(true)
    const tile = parseJson(placed) as { id: string; target_ref: string; canvas_id: string }
    expect(tile.target_ref).toBe('home')
    expect(tile.canvas_id).toBe('default')
    expect(server.hub.canvas('default').tiles.some((item) => item.id === tile.id)).toBe(true)

    const refusedCheck = await call('run_check', { workstream_id: 'ws-target' })
    expect(refusedCheck.isError).toBe(true)
    expect(textOf(refusedCheck)).toContain('check')
    const refusedMerge = await call('merge_workstream', { id: 'ws-target' })
    expect(refusedMerge.isError).toBe(true)
    expect(textOf(refusedMerge)).toContain('check')

    writeFileSync(join(root, '.cairn', 'config.json'), JSON.stringify({ check: ['true'] }))
    const check = await call('run_check', { workstream_id: 'ws-target' })
    expect(check.isError).not.toBe(true)
    expect((parseJson(check) as { ok: boolean }).ok).toBe(true)
  })

  test('streamable HTTP MCP serves director tools, worker view, and cannot elevate worker base servers', async () => {
    const { server } = await startTestServer()
    const directorHttp = await connectHttp(new URL(`${server.url}/mcp`))
    closes.push(() => directorHttp.transport.close())
    const directorTools = (await directorHttp.client.listTools()).tools.map((tool) => tool.name)
    expect(directorTools).toContain('merge_workstream')

    const workerHttp = await connectHttp(new URL(`${server.url}/mcp?role=worker`))
    closes.push(() => workerHttp.transport.close())
    const workerTools = (await workerHttp.client.listTools()).tools.map((tool) => tool.name)
    for (const name of DIRECTOR_ONLY) {
      expect(workerTools).not.toContain(name)
    }

    const root = tempRoot()
    const scoped = await startMcpHttpServer({
      root,
      url: 'http://127.0.0.1:7750',
      role: 'worker',
      workstreamId: 'ws-locked',
      env: {},
      port: 0,
      host: '127.0.0.1',
    })
    closes.push(() => scoped.stop())
    const elevated = await connectHttp(new URL(`${scoped.url}?role=director`))
    closes.push(() => elevated.transport.close())
    const elevatedTools = (await elevated.client.listTools()).tools.map((tool) => tool.name)
    for (const name of DIRECTOR_ONLY) {
      expect(elevatedTools).not.toContain(name)
    }
  })
})
