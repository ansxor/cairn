import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  AgentCommand,
  AgentDriver,
  AgentEvent,
  AgentOptions,
  CheckResult,
  PageView,
  ProjectState,
  ServerEvent,
  Workstream,
} from '../shared'
import { Hub } from '../core'
import { startServer, type ServerDeps, type ServerHandle } from './index'

interface FakeAgent {
  options: AgentOptions
  emit: (event: AgentEvent) => void
  commands: AgentCommand[]
  closed: boolean
}

interface FakeDeps {
  deps: Partial<ServerDeps>
  agents: Map<string, FakeAgent>
  cleaned: string[]
  calls: { createCheckout: number; runCheck: number; merge: number; syncHistory: number }
  lastCheck: string[]
  setFailStart: (value: boolean) => void
  setMergeResult: (value: CheckResult | null) => void
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'cairn-server-test-'))
}

function makeFakeDeps(): FakeDeps {
  const agents = new Map<string, FakeAgent>()
  const cleaned: string[] = []
  const calls = { createCheckout: 0, runCheck: 0, merge: 0, syncHistory: 0 }
  let failStart = false
  let mergeResult: CheckResult | null = null
  const state = { lastCheck: [] as string[] }
  const deps: Partial<ServerDeps> = {
    startAgent: async (options, emit): Promise<AgentDriver> => {
      if (failStart) throw new Error('agent failed to start')
      const record: FakeAgent = { options, emit, commands: [], closed: false }
      agents.set(options.workstream.id, record)
      return {
        send(command) {
          record.commands.push(command)
        },
        close() {
          record.closed = true
        },
      }
    },
    createCheckout: async (root, id, backend) => {
      calls.createCheckout++
      return {
        id,
        name: id,
        backend: backend ?? 'git-worktree',
        path: join(root, '.cairn', 'checkouts', id),
        branch: `cairn/${id}`,
        base_rev: 'base',
        ticket_id: null,
        harness_cmd: null,
        status: 'active',
        created_at: Date.now(),
      } satisfies Workstream
    },
    cleanCheckout: async (_root, ws) => {
      cleaned.push(ws.id)
    },
    diff: async () => ({ ahead: 1, behind: 0, files: [] }),
    runCheck: async (_ws, check) => {
      calls.runCheck++
      state.lastCheck = [...check]
      return { ok: true, output: check.join(' ') }
    },
    merge: async (_root, _ws, check, action) => {
      calls.merge++
      state.lastCheck = [...check]
      if (mergeResult) return mergeResult
      return { ok: true, output: `${action ?? 'merge'}:${check.join(' ')}` }
    },
    syncHistory: async () => {
      calls.syncHistory++
      return 0
    },
  }
  return {
    deps,
    agents,
    cleaned,
    calls,
    get lastCheck() {
      return state.lastCheck
    },
    setFailStart: (value) => {
      failStart = value
    },
    setMergeResult: (value) => {
      mergeResult = value
    },
  }
}

const roots: string[] = []
const handles: ServerHandle[] = []

async function boot(deps: Partial<ServerDeps> = {}): Promise<{ root: string; server: ServerHandle }> {
  const root = tempRoot()
  roots.push(root)
  const server = await startServer({ root, port: 0, deps, mcp: false, pollMs: 20 })
  handles.push(server)
  return { root, server }
}

afterEach(async () => {
  for (const handle of handles.splice(0)) {
    await handle.stop().catch(() => undefined)
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

async function api<T = Record<string, unknown>>(
  base: string,
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, data: await response.json() as T }
}

interface SocketHarness {
  ws: WebSocket
  events: ServerEvent[]
  opened: Promise<void>
  waitFor: (predicate: (events: ServerEvent[]) => boolean, timeout?: number) => Promise<ServerEvent[]>
}

function openSocket(base: string): SocketHarness {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws`)
  const events: ServerEvent[] = []
  ws.onmessage = (message) => {
    events.push(JSON.parse(String(message.data)) as ServerEvent)
  }
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('websocket failed'))
  })
  const waitFor = async (
    predicate: (seen: ServerEvent[]) => boolean,
    timeout = 2000,
  ): Promise<ServerEvent[]> => {
    const deadline = Date.now() + timeout
    while (!predicate(events)) {
      if (Date.now() > deadline) throw new Error('timed out waiting for websocket event')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    return events
  }
  return { ws, events, opened, waitFor }
}

describe('cairn server', () => {
  test('REST CRUD, assets, tiles, viewport, and origin validation', async () => {
    const fake = makeFakeDeps()
    const { server } = await boot(fake.deps)

    const state = await api<ProjectState>(server.url, '/api/state')
    expect(state.status).toBe(200)
    expect(state.data.canvas.id).toBe('default')
    expect(state.data.pages.some(page => page.slug === 'home')).toBe(true)
    expect(state.data.tickets).toEqual([])

    const evilOrigin = await fetch(`${server.url}/api/state`, {
      headers: { Origin: 'http://evil.example' },
    })
    expect(evilOrigin.status).toBe(403)
    expect(await evilOrigin.json()).toEqual({ error: 'forbidden origin' })
    const localOrigin = await fetch(`${server.url}/api/state`, {
      headers: { Origin: 'http://localhost:5173' },
    })
    expect(localOrigin.status).toBe(200)

    const page = await api(server.url, '/api/page', 'POST', {
      slug: 'design',
      body: 'See [[home]] and #1',
      title: 'Design',
    })
    expect(page.status).toBe(200)
    expect(page.data.slug).toBe('design')
    expect(page.data.rev).toBe(1)
    const view = await api<PageView>(server.url, '/api/page?slug=design')
    expect(view.status).toBe(200)
    expect(view.data.page.body).toBe('See [[home]] and #1')
    expect(typeof view.data.html).toBe('string')
    expect(Array.isArray(view.data.backlinks)).toBe(true)
    const missingPage = await api(server.url, '/api/page?slug=missing')
    expect(missingPage.status).toBe(404)
    expect(typeof missingPage.data.error).toBe('string')

    const ticket = await api(server.url, '/api/tickets', 'POST', {
      title: 'Ship server',
      labels: ['ui'],
      priority: 2,
    })
    expect(ticket.status).toBe(200)
    expect(ticket.data.status).toBe('open')
    const ticketId = ticket.data.id
    const patched = await api(server.url, `/api/tickets/${ticketId}`, 'PATCH', {
      priority: 1,
      body: 'details',
    })
    expect(patched.status).toBe(200)
    expect(patched.data.priority).toBe(1)
    expect(patched.data.body).toBe('details')
    const claimed = await api(server.url, `/api/tickets/${ticketId}/claim`, 'POST', {
      worker: 'ws-a',
      checkout: 'ws-a',
    })
    expect(claimed.status).toBe(200)
    expect(claimed.data.status).toBe('claimed')
    expect(claimed.data.claimed_by).toBe('ws-a')
    expect(claimed.data.checkout_id).toBe('ws-a')
    const comment = await api(server.url, `/api/tickets/${ticketId}/comments`, 'POST', {
      body: 'worked',
    })
    expect(comment.status).toBe(200)
    expect(comment.data.author).toBe('human')
    const comments = await api(server.url, `/api/tickets/${ticketId}/comments`)
    expect(comments.data).toHaveLength(1)

    const second = await api(server.url, '/api/tickets', 'POST', { title: 'Second' })
    const secondId = second.data.id
    const withDep = await api(server.url, `/api/tickets/${secondId}/deps`, 'POST', {
      depends_on: ticketId,
    })
    expect(withDep.status).toBe(200)
    expect(withDep.data.deps).toEqual([ticketId])
    const withoutDep = await api(server.url, `/api/tickets/${secondId}/deps/${ticketId}`, 'DELETE')
    expect(withoutDep.status).toBe(200)
    expect(withoutDep.data.deps).toEqual([])

    const message = await api(server.url, '/api/messages', 'POST', {
      to: '#board',
      body: 'hello board',
    })
    expect(message.status).toBe(200)
    expect(message.data.from_ws).toBe('human')
    const inbox = await api(server.url, `/api/messages?target=${encodeURIComponent('#board')}`)
    expect(inbox.data).toHaveLength(1)

    const form = new FormData()
    form.set('file', new File([new TextEncoder().encode('hello art')], 'art.txt', { type: 'text/plain' }))
    form.set('actor', 'human')
    const upload = await fetch(`${server.url}/api/assets`, { method: 'POST', body: form })
    expect(upload.status).toBe(200)
    const asset = (await upload.json()) as { id: string; mime: string; filename: string }
    expect(asset.filename).toBe('art.txt')
    expect(asset.mime).toBe('text/plain')
    const download = await fetch(`${server.url}/api/assets/${asset.id}`)
    expect(download.headers.get('Content-Security-Policy')).toContain('sandbox')
    expect(download.status).toBe(200)
    expect(await download.text()).toBe('hello art')
    for (const [range, expected, bytes] of [
      ['bytes=2-4', 'bytes 2-4/9', 'llo'],
      ['bytes=6-', 'bytes 6-8/9', 'art'],
      ['bytes=-2', 'bytes 7-8/9', 'rt'],
      ['bytes=9-', 'bytes */9', ''],
    ]) {
      const partial = await fetch(`${server.url}/api/assets/${asset.id}`, { headers: { Range: range } })
      expect(partial.status).toBe(bytes ? 206 : 416)
      expect(partial.headers.get('Content-Range')).toBe(expected)
      expect(await partial.text()).toBe(bytes)
    }

    const tile = {
      id: 'tile-test',
      canvas_id: 'default',
      kind: 'page' as const,
      target_ref: 'design',
      x: 1,
      y: 2,
      w: 300,
      h: 200,
      z_index: 5,
      minimized: 0,
    }
    const savedTile = await api(server.url, '/api/tiles', 'PUT', tile)
    expect(savedTile.status).toBe(200)
    expect(savedTile.data.id).toBe('tile-test')
    const savedViewport = await api(server.url, '/api/viewport', 'PUT', { x: 10, y: 20, zoom: 1.5 })
    expect(savedViewport.status).toBe(200)
    const after = await api<ProjectState>(server.url, '/api/state')
    expect(after.data.canvas.tiles.some(item => item.id === 'tile-test')).toBe(true)
    expect(after.data.canvas.viewport).toEqual({ x: 10, y: 20, zoom: 1.5 })

    const group = {
      id: 'group-test',
      canvas_id: 'default',
      title: 'Test group',
      color: 'accent',
      x: 0,
      y: 0,
      w: 500,
      h: 400,
    }
    const savedGroup = await api(server.url, '/api/groups', 'PUT', { group })
    expect(savedGroup.status).toBe(200)
    expect(savedGroup.data).toEqual(group)
    const movedGroup = { ...group, title: 'Moved group', color: 'info' as const, x: 10, y: 20, w: 520, h: 420 }
    const movedGroupResponse = await api(server.url, '/api/groups', 'PUT', {
      group: movedGroup,
      tileIds: ['tile-test', 'tile-test', 'missing'],
    })
    expect(movedGroupResponse.status).toBe(200)
    expect(movedGroupResponse.data).toEqual(movedGroup)
    const withGroup = await api<ProjectState>(server.url, '/api/state')
    expect(withGroup.data.canvas.groups).toEqual([movedGroup])
    expect(withGroup.data.canvas.tiles.find(item => item.id === 'tile-test')).toEqual({
      ...tile,
      x: tile.x + 10,
      y: tile.y + 20,
    })
    expect(withGroup.data.canvas.tiles.find(item => item.id === 'tile-home')).toMatchObject({ x: 40, y: 40 })
    const invalidGroup = await api(server.url, '/api/groups', 'PUT', { group: { ...group, w: 0 } })
    expect(invalidGroup.status).toBe(400)
    expect(typeof invalidGroup.data.error).toBe('string')
    const deletedGroup = await api(server.url, '/api/groups/group-test', 'DELETE')
    expect(deletedGroup.status).toBe(200)
    expect(deletedGroup.data).toEqual({ ok: true })
    const afterGroupDelete = await api<ProjectState>(server.url, '/api/state')
    expect(afterGroupDelete.data.canvas.groups).toEqual([])
    expect(afterGroupDelete.data.canvas.tiles.find(item => item.id === 'tile-test')).toEqual({
      ...tile,
      x: tile.x + 10,
      y: tile.y + 20,
    })

    const invalid = await api(server.url, '/api/tickets', 'POST', { title: '' })
    expect(invalid.status).toBe(400)
    expect(typeof invalid.data.error).toBe('string')
  })

  test('group mutations broadcast refresh while delete leaves tiles in place', async () => {
    const fake = makeFakeDeps()
    const { server } = await boot(fake.deps)
    const socket = openSocket(server.url)
    await socket.opened
    const refreshCount = () => socket.events.filter((event) => event.type === 'refresh').length
    const group = {
      id: 'group-refresh',
      canvas_id: 'default',
      title: 'Refresh group',
      color: 'ok',
      x: 0,
      y: 0,
      w: 500,
      h: 400,
    }
    const beforeSave = refreshCount()
    const saved = await api(server.url, '/api/groups', 'PUT', { group })
    expect(saved.status).toBe(200)
    await socket.waitFor(() => refreshCount() > beforeSave)
    const afterSave = refreshCount()

    const home = server.hub.canvas().tiles.find((tile) => tile.id === 'tile-home')!
    const moved = await api(server.url, '/api/groups', 'PUT', {
      group: { ...group, x: 5, y: 7 },
      tileIds: [home.id, home.id],
    })
    expect(moved.status).toBe(200)
    await socket.waitFor(() => refreshCount() > afterSave)
    const afterMove = refreshCount()
    expect(server.hub.canvas().tiles.find((tile) => tile.id === home.id)).toMatchObject({
      x: home.x + 5,
      y: home.y + 7,
    })

    const deleted = await api(server.url, '/api/groups/group-refresh', 'DELETE')
    expect(deleted.status).toBe(200)
    await socket.waitFor(() => refreshCount() > afterMove)
    expect(server.hub.canvas().groups).toEqual([])
    expect(server.hub.canvas().tiles.find((tile) => tile.id === home.id)).toMatchObject({
      x: home.x + 5,
      y: home.y + 7,
    })
    socket.ws.close()
  })

  test('a transcript grows in place before idle, through renames and without a connected viewer', async () => {
    const fake = makeFakeDeps()
    const { server } = await boot(fake.deps)
    const socket = openSocket(server.url)
    await socket.opened
    const { data: ws } = await api<Workstream>(server.url, '/api/spawn', 'POST', { driver: 'omp-rpc', prompt: 'First question' })
    const agent = fake.agents.get(ws.id)!
    await socket.waitFor(events => events.some(event => event.type === 'transcript'))
    const original = server.hub.artifacts().find(e => e.asset?.transcript)!
    const read = () => fetch(`${server.url}/api/assets/${original.id}`)
    const response = await read()
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(await response.text()).toContain('First question')
    server.hub.moveArtifact(original.id, 'Conversation.md', null)
    agent.emit({ type: 'AssistantDelta', text: 'Some ' })
    agent.emit({ type: 'AssistantDelta', text: 'progress' })
    agent.options.onMessageEnd!()
    await socket.waitFor(events => events.some(event => event.type === 'transcript' && event.sha256 !== original.asset!.sha256))
    expect(await (await read()).text()).toContain('Some progress')
    socket.ws.close()
    agent.emit({ type: 'AssistantDelta', text: 'Unattended reply' })
    await server.stop()
    const hub = new Hub(server.hub.root)
    try {
      const files = hub.artifacts().filter(e => e.asset?.transcript)
      expect(files.map(e => [e.id, e.name, e.parent_id])).toEqual([[original.id, 'Conversation.md', null]])
      expect(hub.search('Unattended').some(hit => hit.ref === `art://${original.id}`)).toBe(true)
    } finally { hub.close() }
  })

  test('restart restores the exact checkout session and continues its renamed archive without resending a prompt', async () => {
    const fake = makeFakeDeps()
    const { root, server } = await boot(fake.deps)
    const { data: ws } = await api<Workstream>(server.url, '/api/spawn', 'POST', {
      driver: 'omp-rpc-ui', role: 'director', cmd: 'omp --profile dev', prompt: 'Remember this',
    })
    mkdirSync(ws.path, { recursive: true })
    const first = fake.agents.get(ws.id)!
    first.options.onSession!('thread-a')
    first.emit({ type: 'AssistantDelta', text: 'First reply' })
    first.options.onSession!('thread-b')
    await server.stop()

    const next = await startServer({ root, port: 0, deps: fake.deps, mcp: false })
    handles.push(next)
    const asset = next.hub.artifacts().find(e => e.asset?.transcript)!
    next.hub.moveArtifact(asset.id, 'Notes', null)
    const client = openSocket(next.url)
    await client.waitFor(events => events.some(e => e.type === 'agent' && e.event.type === 'StatusChange' && e.event.resumable))
    expect(client.events).toContainEqual(expect.objectContaining({
      type: 'agent', id: ws.id, event: expect.objectContaining({ type: 'SessionStart', transcript: asset.id }),
    }))
    expect(fake.agents.get(ws.id)).toBe(first)
    const resume = () => api(next.url, `/api/workstreams/${ws.id}/resume`, 'POST')
    expect((await resume()).status).toBe(200)
    expect((await resume()).status).toBe(409)
    const loaded = fake.agents.get(ws.id)!
    expect(loaded.options).toMatchObject({ driver: 'omp-rpc-ui', role: 'director', cmd: 'omp --profile dev', resumeSession: 'thread-b' })
    expect(loaded.options.prompt).toBeUndefined()
    expect(loaded.commands).toEqual([])
    loaded.emit({ type: 'AssistantDelta', text: 'Next reply' })
    loaded.options.onMessageEnd!()
    await client.waitFor(events => events.some(e => e.type === 'transcript' && e.id === asset.id))
    const saved = await (await fetch(`${next.url}/api/assets/${asset.id}`)).text()
    expect(saved.trim().split('\n').slice(1).map(line => JSON.parse(line).text)).toEqual(['Remember this', 'First reply', 'Next reply'])
    expect(next.hub.artifacts().filter(entry => entry.asset?.transcript).map(entry => entry.name)).toEqual(['Notes'])
    client.ws.close()
  })

  test('spawn streams agent events, replays history, forwards commands, and refreshes externally', async () => {
    const fake = makeFakeDeps()
    const { root, server } = await boot(fake.deps)
    const socket = openSocket(server.url)
    await socket.opened

    const ticket = server.hub.createTicket({ title: 'Agent task' }, 'human')
    const spawned = await api(server.url, '/api/spawn', 'POST', {
      driver: 'omp-rpc',
      ticket_id: ticket.id,
      prompt: 'TOP SECRET PROMPT',
    })
    expect(spawned.status).toBe(200)
    const ws = spawned.data as Workstream
    expect(ws.ticket_id).toBe(ticket.id)
    expect(server.hub.ticket(ticket.id)!.claimed_by).toBe(ws.id)

    const agent = fake.agents.get(ws.id)
    expect(agent).toBeDefined()
    expect(agent!.options.prompt).toBe('TOP SECRET PROMPT')
    expect(agent!.options.url).toBe(server.url)
    expect(agent!.options.role).toBe('worker')
    expect(JSON.stringify(server.hub.timeline(10))).not.toContain('TOP SECRET PROMPT')

    const state = server.hub.state()
    expect(state.workstreams.some((item) => item.id === ws.id)).toBe(true)
    expect(
      state.canvas.tiles.some((tile) => tile.kind === 'agent' && tile.target_ref === ws.id),
    ).toBe(true)

    await socket.waitFor((events) => events.some((event) => event.type === 'refresh'))

    agent!.emit({ type: 'AssistantDelta', text: 'hello' })
    agent!.emit({ type: 'StatusChange', status: 'working' })
    agent!.emit({ type: 'TerminalOutput', data: '$ hi' })
    await socket.waitFor((events) =>
      events.some(
        (event) =>
          event.type === 'agent' &&
          event.id === ws.id &&
          event.event.type === 'AssistantDelta' &&
          event.event.text === 'hello',
      ),
    )

    socket.ws.send(
      JSON.stringify({
        type: 'agent',
        id: ws.id,
        command: { type: 'input', text: 'do it' },
      }),
    )
    const commandDeadline = Date.now() + 2000
    while (agent!.commands.length === 0 && Date.now() < commandDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(agent!.commands[0]).toEqual({ type: 'input', text: 'do it' })

    const secondSocket = openSocket(server.url)
    await secondSocket.opened
    await secondSocket.waitFor((events) => {
      const agentEvents = events.filter(
        (event): event is Extract<ServerEvent, { type: 'agent' }> =>
          event.type === 'agent' && event.id === ws.id,
      )
      return (
        agentEvents.some((event) => event.event.type === 'AssistantDelta') &&
        agentEvents.some((event) => event.event.type === 'TerminalOutput') &&
        agentEvents.some((event) => event.event.type === 'StatusChange')
      )
    })

    const refreshCountBefore = socket.events.filter((event) => event.type === 'refresh').length
    const tile = server.hub
      .canvas('default')
      .tiles.find((item) => item.kind === 'agent' && item.target_ref === ws.id)!
    await api(server.url, '/api/tiles', 'PUT', { ...tile, x: 999 })
    await api(server.url, '/api/viewport', 'PUT', { x: 50, y: 60, zoom: 2 })
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(socket.events.filter((event) => event.type === 'refresh').length).toBe(refreshCountBefore)

    const external = new Hub(root)
    external.writePage({ slug: 'external', body: 'from another process', author: 'cli' })
    external.close()
    await socket.waitFor(
      (events) => events.filter((event) => event.type === 'refresh').length > refreshCountBefore,
    )

    secondSocket.ws.close()
    socket.ws.close()
  })

  test('failed spawns roll back new checkouts/tickets, preserve existing workstreams, and fail closed on config', async () => {
    const fake = makeFakeDeps()
    fake.setFailStart(true)
    const { root, server } = await boot(fake.deps)

    const ticket = server.hub.createTicket({ title: 'Rollback ticket' }, 'human')
    const failed = await api(server.url, '/api/spawn', 'POST', {
      driver: 'omp-rpc',
      ticket_id: ticket.id,
      prompt: 'SECRET PROMPT',
    })
    expect(failed.status).toBe(500)
    expect(failed.data.error).not.toContain('SECRET PROMPT')

    const afterTicket = server.hub.ticket(ticket.id)!
    expect(afterTicket.status).toBe('open')
    expect(afterTicket.claimed_by).toBeNull()
    expect(afterTicket.checkout_id).toBeNull()
    expect(fake.cleaned).toHaveLength(1)
    const createdWorkstream = server.hub.workstreams().find((ws) => ws.ticket_id === ticket.id)
    expect(createdWorkstream?.status).toBe('archived')

    const existing = server.hub.saveWorkstream({
      id: 'ws-existing',
      name: 'ws-existing',
      backend: 'git-worktree',
      path: join(root, 'existing'),
      branch: 'cairn/existing',
      base_rev: 'base',
      ticket_id: null,
      harness_cmd: null,
      status: 'active',
      created_at: Date.now(),
    })
    const failedExisting = await api(server.url, '/api/spawn', 'POST', {
      driver: 'omp-rpc',
      workstream_id: existing.id,
    })
    expect(failedExisting.status).toBe(500)
    expect(server.hub.workstream(existing.id)!.status).toBe('active')
    expect(fake.cleaned).toHaveLength(1)

    const configPath = join(root, '.cairn', 'config.json')
    writeFileSync(configPath, JSON.stringify({ check: 'not-an-array' }))
    const beforeCreate = fake.calls.createCheckout
    const malformed = await api(server.url, '/api/spawn', 'POST', {
      driver: 'omp-rpc',
      ticket_id: ticket.id,
    })
    expect(malformed.status).toBe(409)
    expect(malformed.data.error).toContain('config')
    expect(fake.calls.createCheckout).toBe(beforeCreate)

    rmSync(configPath)
    const beforeCheck = fake.calls.runCheck
    const refusedCheck = await api(server.url, `/api/workstreams/${existing.id}/check`, 'POST')
    expect(refusedCheck.status).toBe(409)
    expect(refusedCheck.data.error).toContain('check')
    expect(fake.calls.runCheck).toBe(beforeCheck)

    mkdirSync(join(root, '.git'))
    fake.setFailStart(false)
    const restarted = await api(server.url, '/api/spawn', 'POST', {
      driver: 'omp-rpc',
      workstream_id: existing.id,
    })
    expect(restarted.status).toBe(200)
    const checked = await api(server.url, `/api/workstreams/${existing.id}/check`, 'POST')
    expect(checked.status).toBe(200)
    expect(fake.lastCheck).toEqual(['git', 'diff', '--check', 'HEAD'])
    expect(checked.data.ok).toBe(true)

    const diff = await api(server.url, `/api/workstreams/${existing.id}/diff`)
    expect(diff.status).toBe(200)
    expect(diff.data.ahead).toBe(1)

    writeFileSync(
      configPath,
      JSON.stringify({ check: ['bun', 'test'], mcpServers: { beads: { command: 'bd' } } }),
    )
    const merge = await api(server.url, `/api/workstreams/${existing.id}/merge`, 'POST')
    expect(merge.status).toBe(200)
    expect(merge.data.ok).toBe(true)
    expect(fake.lastCheck).toEqual(['bun', 'test'])
    expect(server.hub.workstream(existing.id)!.status).toBe('merged')
    expect(fake.calls.syncHistory).toBeGreaterThanOrEqual(2)

    const spawnWithConfig = await api(server.url, '/api/spawn', 'POST', {
      driver: 'pty',
      cmd: 'fish',
    })
    expect(spawnWithConfig.status).toBe(200)
    const configuredAgent = fake.agents.get((spawnWithConfig.data as Workstream).id)
    expect(configuredAgent!.options.mcpServers).toEqual({ beads: { command: 'bd' } })

    writeFileSync(configPath, JSON.stringify({ check: [], mcpServers: [] }))
    const beforeBadServers = fake.calls.createCheckout
    const badServers = await api(server.url, '/api/spawn', 'POST', { driver: 'omp-rpc' })
    expect(badServers.status).toBe(409)
    expect(fake.calls.createCheckout).toBe(beforeBadServers)

    fake.setMergeResult({ ok: false, output: 'check failed' })
    writeFileSync(configPath, JSON.stringify({ check: ['bun', 'test'] }))
    const blocked = await api(server.url, `/api/workstreams/${existing.id}/merge`, 'POST')
    expect(blocked.status).toBe(200)
    expect(blocked.data.ok).toBe(false)
    expect(server.hub.workstream(existing.id)!.status).toBe('merged')
  })

  test('model picker replies stay with the requester and are not replayed to other viewers', async () => {
    const fake = makeFakeDeps()
    const { server } = await boot(fake.deps)
    const first = openSocket(server.url)
    const second = openSocket(server.url)
    const observer = openSocket(server.url)
    await Promise.all([first.opened, second.opened, observer.opened])

    const spawned = await api(server.url, '/api/spawn', 'POST', { driver: 'omp-rpc' })
    expect(spawned.status).toBe(200)
    const ws = spawned.data as Workstream
    const agent = fake.agents.get(ws.id)!

    first.ws.send(
      JSON.stringify({
        type: 'agent',
        id: ws.id,
        command: { type: 'queryModels', requestId: 'q-shared', query: '@slow', limit: 30 },
      }),
    )
    second.ws.send(
      JSON.stringify({
        type: 'agent',
        id: ws.id,
        command: { type: 'queryModels', requestId: 'q-shared', query: '@fast', limit: 30 },
      }),
    )
    const deadline = Date.now() + 2000
    while (agent.commands.length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(agent.commands).toHaveLength(2)
    const slowCommand = agent.commands.find(
      (command) => command.type === 'queryModels' && command.query === '@slow',
    )
    const fastCommand = agent.commands.find(
      (command) => command.type === 'queryModels' && command.query === '@fast',
    )
    if (
      !slowCommand ||
      !fastCommand ||
      slowCommand.type !== 'queryModels' ||
      fastCommand.type !== 'queryModels'
    ) {
      throw new Error('missing model query commands')
    }
    expect(slowCommand).toMatchObject({ query: '@slow', limit: 30 })
    expect(fastCommand).toMatchObject({ query: '@fast', limit: 30 })
    expect(slowCommand.requestId).not.toBe('q-shared')
    expect(fastCommand.requestId).not.toBe('q-shared')
    expect(slowCommand.requestId).not.toBe(fastCommand.requestId)

    agent.emit({
      type: 'ModelChoices',
      requestId: slowCommand.requestId,
      rows: [{ provider: 'p', id: 'slow', name: 'Slow' }],
      total: 1,
    })
    agent.emit({ type: 'StatusChange', status: 'idle', detail: 'after-first' })
    await first.waitFor((events) =>
      events.some(
        (event) =>
          event.type === 'agent' &&
          event.event.type === 'ModelChoices' &&
          event.event.requestId === 'q-shared',
      ),
    )
    await second.waitFor((events) =>
      events.some(
        (event) =>
          event.type === 'agent' &&
          event.event.type === 'StatusChange' &&
          event.event.detail === 'after-first',
      ),
    )
    await observer.waitFor((events) =>
      events.some(
        (event) =>
          event.type === 'agent' &&
          event.event.type === 'StatusChange' &&
          event.event.detail === 'after-first',
      ),
    )
    const firstChoices = first.events.filter(
      (event) => event.type === 'agent' && event.event.type === 'ModelChoices',
    )
    expect(firstChoices).toHaveLength(1)
    expect(firstChoices[0]).toMatchObject({
      type: 'agent',
      id: ws.id,
      event: { type: 'ModelChoices', requestId: 'q-shared', rows: [{ id: 'slow' }] },
    })
    expect(
      second.events.filter(
        (event) => event.type === 'agent' && event.event.type === 'ModelChoices',
      ),
    ).toEqual([])
    expect(
      observer.events.filter(
        (event) => event.type === 'agent' && event.event.type === 'ModelChoices',
      ),
    ).toEqual([])

    agent.emit({
      type: 'ModelChoices',
      requestId: fastCommand.requestId,
      rows: [{ provider: 'p', id: 'fast', name: 'Fast' }],
      total: 1,
    })
    agent.emit({ type: 'StatusChange', status: 'idle', detail: 'after-second' })
    await second.waitFor((events) =>
      events.some(
        (event) =>
          event.type === 'agent' &&
          event.event.type === 'ModelChoices' &&
          event.event.requestId === 'q-shared',
      ),
    )
    await first.waitFor((events) =>
      events.some(
        (event) =>
          event.type === 'agent' &&
          event.event.type === 'StatusChange' &&
          event.event.detail === 'after-second',
      ),
    )
    await observer.waitFor((events) =>
      events.some(
        (event) =>
          event.type === 'agent' &&
          event.event.type === 'StatusChange' &&
          event.event.detail === 'after-second',
      ),
    )
    const secondChoices = second.events.filter(
      (event) => event.type === 'agent' && event.event.type === 'ModelChoices',
    )
    expect(secondChoices).toHaveLength(1)
    expect(secondChoices[0]).toMatchObject({
      type: 'agent',
      id: ws.id,
      event: { type: 'ModelChoices', requestId: 'q-shared', rows: [{ id: 'fast' }] },
    })
    expect(
      first.events.filter(
        (event) => event.type === 'agent' && event.event.type === 'ModelChoices',
      ),
    ).toHaveLength(1)
    expect(
      observer.events.filter(
        (event) => event.type === 'agent' && event.event.type === 'ModelChoices',
      ),
    ).toEqual([])

    const late = openSocket(server.url)
    await late.opened
    await late.waitFor((events) =>
      events.some(
        (event) =>
          event.type === 'agent' &&
          event.event.type === 'StatusChange' &&
          event.event.detail === 'after-second',
      ),
    )
    expect(
      late.events.some(
        (event) => event.type === 'agent' && event.event.type === 'ModelChoices',
      ),
    ).toBe(false)

    late.ws.close()
    observer.ws.close()
    second.ws.close()
    first.ws.close()
  })

  test('latest agent state survives the capped replay stream while action results skip replay', async () => {
    const fake = makeFakeDeps()
    const { server } = await boot(fake.deps)
    const spawned = await api(server.url, '/api/spawn', 'POST', { driver: 'omp-rpc' })
    expect(spawned.status).toBe(200)
    const ws = spawned.data as Workstream
    const agent = fake.agents.get(ws.id)!

    agent.emit({
      type: 'AgentState',
      model: { provider: 'p', id: 'old', name: 'Old' },
      thinkingLevel: 'high',
      configuredThinkingLevel: 'high',
      thinkingLevels: ['off', 'high'],
      contextUsage: { tokens: 1, contextWindow: 100, percent: 1 },
    })
    agent.emit({
      type: 'AgentState',
      model: { provider: 'p', id: 'new', name: 'New' },
      thinkingLevel: 'low',
      configuredThinkingLevel: 'low',
      thinkingLevels: ['off', 'low'],
      contextUsage: { tokens: 2, contextWindow: 100, percent: 2 },
    })
    agent.emit({ type: 'AgentActionResult', requestId: 'action-1', ok: true })
    for (let index = 0; index < 520; index++) {
      agent.emit({ type: 'AssistantDelta', text: 'x' })
    }
    agent.emit({ type: 'AgentActionResult', requestId: 'action-2', ok: true })

    const late = openSocket(server.url)
    await late.opened
    await late.waitFor((events) =>
      events.some(
        (event) =>
          event.type === 'agent' &&
          event.event.type === 'AgentState' &&
          event.event.model?.id === 'new',
      ),
    )
    const states = late.events.filter(
      (event) => event.type === 'agent' && event.event.type === 'AgentState',
    )
    expect(states).toHaveLength(1)
    expect(states[0]).toMatchObject({
      type: 'agent',
      id: ws.id,
      event: { model: { id: 'new' }, thinkingLevel: 'low' },
    })
    expect(
      late.events.some(
        (event) => event.type === 'agent' && event.event.type === 'AgentActionResult',
      ),
    ).toBe(false)
    late.ws.close()
  })

  test('discard closes the agent, cleans the checkout, and archives the workstream', async () => {
    const fake = makeFakeDeps()
    const { server } = await boot(fake.deps)
    const ticket = server.hub.createTicket({ title: 'Retry after discard' })
    const spawned = await api(server.url, '/api/spawn', 'POST', { driver: 'pty', cmd: 'sh', ticket_id: ticket.id })
    expect(spawned.status).toBe(200)
    const ws = spawned.data as Workstream
    const agent = fake.agents.get(ws.id)!
    const discarded = await api(server.url, `/api/workstreams/${ws.id}/discard`, 'POST')
    expect(discarded.status).toBe(200)
    expect(discarded.data).toEqual({ ok: true, output: 'discarded' })
    expect(agent.closed).toBe(true)
    expect(fake.cleaned).toContain(ws.id)
    expect(server.hub.workstream(ws.id)!.status).toBe('archived')
    const state = server.hub.state()
    expect(state.workstreams.find((item) => item.id === ws.id)!.status).toBe('archived')
    expect(server.hub.readyTickets()).toEqual([expect.objectContaining({ id: ticket.id, claimed_by: null })])
  })
})
