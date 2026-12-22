import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ServerWebSocket } from 'bun'
import { Effect, ManagedRuntime, Schema } from 'effect'
import { webAsset } from '../../scripts/web'
import { startAgent } from '../agents'
import { Transcript } from './transcripts'
import { DiscussionWatches } from './discussion-watch'
import { qcsMarkupAsset } from './qcs-markup'
import { WatcherPreferences } from './watcher-settings'
import { startHookDispatcher, type HookDispatcher } from '../automation'
import { Hub, HubService, hubLayer } from '../core'
import { readCommitGraph, syncHistory } from '../history'
import { createMcpHttpHandler, widgetInput, type McpHttpHandler } from '../mcp'
import { evaluate } from '../plugins'
import {
  CanvasGroupInputSchema,
  ClientEventSchema,
  MessageSchema,
  PageInputSchema,
  SpawnSchema,
  TileSchema,
  TicketInputSchema,
  TicketPatchSchema,
  ViewportSchema,
  type AgentDriver,
  type AgentEvent,
  type AgentCommand,
  type AgentOptions,
  type Asset,
  type Backend,
  type CanvasGroup,
  type CheckResult,
  type Diff,
  type Driver,
  type Page,
  type PageInput,
  type PageView, type Role, type ServerEvent,
  type Spawn,
  type Ticket,
  type TicketComment,
  type TicketInput,
  type TicketPatch,
  type Tile,
  type Viewport,
  type Workstream
} from '../shared'
import { createCheckout, cleanCheckout, diff, runCheck, merge } from '../vcs'
import { assetPath, attachAsset, renderPage } from '../wiki'
import { checkCommand, loadConfig } from './config'

export { HubService, hubLayer, loadConfig }
export { ConfigError, checkCommand } from './config'
export type { CairnConfig } from './config'

export class ServerError extends Schema.TaggedError<ServerError>()('CairnServerError', {
  status: Schema.Int,
  message: Schema.String,
}) {}

const defaultDeps = {
  startAgent,
  createCheckout,
  cleanCheckout,
  diff,
  runCheck,
  merge,
  attachAsset,
  renderPage,
  assetPath,
  evaluate,
  readCommitGraph,
  syncHistory,
}

export type ServerDeps = typeof defaultDeps

export interface ServerOptions {
  root?: string
  port?: number
  host?: string
  deps?: Partial<ServerDeps>
  pollMs?: number
  mcp?: boolean
}

export interface ServerHandle {
  url: string
  host: string
  port: number
  root: string
  hub: Hub
  server: Bun.Server<undefined>
  broadcast: (event: ServerEvent) => void
  stop: () => Promise<void>
}

const MAX_EVENTS = 500
const MAX_EVENT_BYTES = 256 * 1024

interface SavedSession {
  driver: Exclude<Driver, 'pty'>
  role: Role
  session_id: string | null
  transcript_id: string
}

interface AgentChannel {
  workstream: Workstream
  kind: Driver
  transcript?: Transcript
  driver: AgentDriver | null
  events: AgentEvent[]
  bytes: number
  exited: boolean
  latestState: Extract<AgentEvent, { type: 'AgentState' }> | null
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error !== null && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return 'request failed'
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value ?? null)
  } catch {
    return String(value)
  }
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(safeStringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

function normalizeHostname(value: string): string {
  return value.toLowerCase().replace(/^\[|\]$/g, '')
}

function hostnameOf(value: string | null): string | null {
  if (!value) return null
  try {
    return normalizeHostname(new URL(`http://${value}`).hostname)
  } catch {
    return null
  }
}

function originHostname(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return normalizeHostname(url.hostname)
  } catch {
    return null
  }
}

function newId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`
}

function nextWorkstreamId(hub: Hub, ticketId: number | null): string {
  const base = ticketId !== null ? `ws-${ticketId}` : newId('ws')
  let candidate = base
  let suffix = 2
  while (hub.workstream(candidate)) {
    candidate = `${base}-${suffix++}`
  }
  return candidate
}

function nextTileSlot(tiles: Tile[]): { x: number; y: number; w: number; h: number; z_index: number } {
  const index = tiles.length
  const maxZ = tiles.reduce((max, tile) => Math.max(max, tile.z_index), 0)
  return {
    x: 80 + (index % 4) * 460,
    y: 80 + Math.floor(index / 4) * 340,
    w: 420,
    h: 300,
    z_index: maxZ + 1,
  }
}

function readDataVersion(hub: Hub): number {
  try {
    const row = hub.db.query('PRAGMA data_version').get() as Record<string, unknown> | null
    if (!row) return 0
    if ('data_version' in row) return Number(row.data_version)
    const values = Object.values(row)
    return Number(values[0] ?? 0)
  } catch {
    return 0
  }
}

export async function startServer(options: ServerOptions = {}): Promise<ServerHandle> {
  const root = resolve(options.root ?? process.cwd())
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 7750
  const deps: ServerDeps = { ...defaultDeps, ...(options.deps ?? {}) }
  const runtime = ManagedRuntime.make(hubLayer(root))
  const hub = await runtime.runPromise(HubService)

  try {
    await deps.syncHistory(hub)
  } catch {
    // History import is best-effort and must not block startup.
  }

  const agents = new Map<string, AgentChannel>()
  const savedSession = hub.db.query<SavedSession, [string]>(
    'SELECT driver, role, session_id, transcript_id FROM agent_sessions WHERE workstream_id = ?',
  )
  const clients = new Set<ServerWebSocket<undefined>>()
  const choiceQueries = new Map<string, { ws: ServerWebSocket<undefined>; workstreamId: string; requestId: string; at: number }>()
  const allowedHosts = new Set(['localhost', '127.0.0.1', '::1'])
  const boundHost = normalizeHostname(host)
  if (boundHost !== '0.0.0.0' && boundHost !== '::' && boundHost !== '') allowedHosts.add(boundHost)

  let mcpHandler: McpHttpHandler | null = null
  let url = `http://${host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host}:${port}`

  const broadcast = (event: ServerEvent): void => {
    const payload = safeStringify(event)
    for (const client of clients) {
      try {
        client.send(payload)
      } catch {
        clients.delete(client)
      }
    }
  }

  let hooks: HookDispatcher | null = null
  const watcherPreferences = new WatcherPreferences(root)
  const watches = new DiscussionWatches(hub, (source, agent) => broadcast({ type: 'handoff', source, agent }), (id, input) => {
    const channel = agents.get(id)
    return !!channel && sendCommand(channel, input)
  }, watcherPreferences.model, id => agents.get(id)?.events ?? [])
  const broadcastRefresh = (): void => {
    watches.refresh()
    broadcast({ type: 'refresh' })
  }
  const refresh = (): void => {
    broadcastRefresh()
    void hooks?.notify()
  }

  const appendEvent = (channel: AgentChannel, event: AgentEvent): void => {
    channel.transcript?.record(event)
    if (event.type === 'AgentState') {
      channel.latestState = event
    } else if (event.type !== 'AgentActionResult') {
      channel.events.push(event)
      channel.bytes += safeStringify(event).length
      while (channel.events.length > 1 && (channel.events.length > MAX_EVENTS || channel.bytes > MAX_EVENT_BYTES)) {
        const removed = channel.events.shift()
        if (removed) channel.bytes -= safeStringify(removed).length
      }
    }
    if (event.type === 'StatusChange' && event.status === 'exited') channel.exited = true
  }

  function sendCommand(channel: AgentChannel, command: AgentCommand) {
    if (!channel.driver || channel.exited) return false
    const id = channel.workstream.id
    const record = (event: AgentEvent) => {
      appendEvent(channel, event)
      broadcast({ type: 'agent', id, event })
    }
    if (command.type === 'input' && command.turn) {
      const { id, caption, attachments } = command.turn
      record({ type: 'UserPrompt', id, text: caption ?? command.text, attachments })
    }
    try {
      channel.driver.send(command)
      return true
    } catch {
      if (command.type === 'input' && command.turn) {
        record({ type: 'PromptRejected', id: command.turn.id, error: 'Could not send to the agent.' })
      }
      return false
    }
  }

  const fail = (status: number, message: string): Effect.Effect<never, ServerError> =>
    Effect.fail(new ServerError({ status, message }))

  const attempt = <A>(fn: () => A, defaultStatus = 400): Effect.Effect<A, ServerError> => {
    try {
      return Effect.succeed(fn())
    } catch (error) {
      const message = errorMessage(error)
      const status = /revision|conflict/i.test(message)
        ? 409
        : /not found/i.test(message)
          ? 404
          : defaultStatus
      return Effect.fail(new ServerError({ status, message }))
    }
  }

  const attemptPromise = <A>(fn: () => Promise<A>, defaultStatus = 500): Effect.Effect<A, ServerError> =>
    Effect.tryPromise({
      try: fn,
      catch: (error) => {
        const message = errorMessage(error)
        return new ServerError({
          status: /not found/i.test(message) ? 404 : defaultStatus,
          message,
        })
      },
    })

  const safeCleanup = (workstream: Workstream): Effect.Effect<void> =>
    attemptPromise(() => deps.cleanCheckout(root, workstream), 500).pipe(Effect.catch(() => Effect.void))

  const releaseClaimedTicket = (hub: Hub, ticketId: number, workstreamId: string) =>
    attempt(() => hub.releaseTicket(ticketId, workstreamId), 500)

  const parseJson = (request: Request): Effect.Effect<unknown, ServerError> =>
    Effect.tryPromise({
      try: () => request.json() as Promise<unknown>,
      catch: () => new ServerError({ status: 400, message: 'invalid JSON body' }),
    })

  const decodeBody = <A>(
    raw: unknown,
    decoder: (value: unknown) => A,
  ): Effect.Effect<A, ServerError> => {
    try {
      return Effect.succeed(decoder(raw))
    } catch {
      return Effect.fail(new ServerError({ status: 400, message: 'invalid request body' }))
    }
  }

  const bodyEffect = <A>(
    request: Request,
    decode: (raw: unknown) => A,
  ): Effect.Effect<A, ServerError> =>
    Effect.gen(function* () {
      const raw = yield* parseJson(request)
      return yield* decodeBody(raw, decode)
    })

  const runEffect = async <A>(effect: Effect.Effect<A, ServerError, HubService>): Promise<Response> => {
    try {
      const value = await runtime.runPromise(effect)
      return jsonResponse(value)
    } catch (error) {
      if (error instanceof ServerError) return jsonResponse({ error: error.message }, error.status)
      const message = errorMessage(error)
      const status = /not found/i.test(message) ? 404 : /revision|conflict/i.test(message) ? 409 : 400
      return jsonResponse({ error: message }, status)
    }
  }

  const decodePageInput = Schema.decodeUnknownSync(PageInputSchema)
  const decodeTicketInput = Schema.decodeUnknownSync(TicketInputSchema)
  const decodeTicketPatch = Schema.decodeUnknownSync(TicketPatchSchema)
  const decodeTile = Schema.decodeUnknownSync(TileSchema)
  const decodeGroup = Schema.decodeUnknownSync(CanvasGroupInputSchema)
  const decodeSpawn = Schema.decodeUnknownSync(SpawnSchema)
  const decodeMessage = Schema.decodeUnknownSync(MessageSchema)
  const decodeArtifact = Schema.decodeUnknownSync(Schema.Struct({ name: Schema.NonEmptyString, parent_id: Schema.NullOr(Schema.NonEmptyString) }))
  const decodeViewport = Schema.decodeUnknownSync(ViewportSchema)
  const decodeClientEvent = Schema.decodeUnknownSync(ClientEventSchema)

  const spawnEffect = (input: Spawn, currentUrl: () => string, resume?: SavedSession): Effect.Effect<Workstream, ServerError, HubService> =>
    Effect.gen(function* () {
      const hub = yield* HubService

      let existing: Workstream | null = null
      if (input.workstream_id) {
        const requestedId = input.workstream_id
        existing = yield* attempt(() => {
          const found = hub.workstream(requestedId)
          if (!found) throw new Error(`workstream ${requestedId} not found`)
          return found
        })
        if (existing.status === 'archived') {
          return yield* fail(409, `workstream ${existing.id} is archived`)
        }
        const running = agents.get(existing.id)
        if (running && !running.exited) {
          return yield* fail(409, `agent already running for ${existing.id}`)
        }
      }

      const ticketId = input.ticket_id ?? existing?.ticket_id ?? null
      let ticket: Ticket | null = null
      if (ticketId !== null) {
        const wantedTicket = ticketId
        ticket = yield* attempt(() => {
          const found = hub.ticket(wantedTicket)
          if (!found) throw new Error(`ticket #${wantedTicket} not found`)
          return found
        })
        if (ticket.status === 'done' || ticket.status === 'dropped') {
          return yield* fail(409, `ticket #${ticket.id} is ${ticket.status}`)
        }
        const expectedWorker = existing?.id ?? undefined
        if (ticket.status === 'claimed' && ticket.claimed_by !== null && ticket.claimed_by !== expectedWorker) {
          return yield* fail(409, `ticket #${ticket.id} already claimed by ${ticket.claimed_by}`)
        }
        if (ticket.status === 'open') {
          const ready = yield* attempt(() => hub.readyTickets())
          if (!ready.some((candidate) => candidate.id === ticket!.id)) {
            return yield* fail(409, `ticket #${ticket.id} is not ready`)
          }
        }
      }

      const config = yield* attempt(() => loadConfig(root), 409)
      const wsId = existing?.id ?? nextWorkstreamId(hub, ticketId)
      let created = false
      let workstream: Workstream
      if (existing) {
        workstream = existing
      } else {
        workstream = yield* attemptPromise(() => deps.createCheckout(root, wsId, input.backend), 500)
        created = true
      }
      workstream = {
        ...workstream,
        ticket_id: ticketId,
        harness_cmd: input.cmd ?? null,
      }
      yield* attempt(() => hub.saveWorkstream(workstream), 500).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            if (created) yield* safeCleanup(workstream)
            return yield* Effect.fail(error)
          }),
        ),
      )

      let claimedTicketId: number | null = null
      if (ticket && ticket.status === 'open') {
        const readyTicket = ticket
        yield* attempt(() => hub.claimTicket(readyTicket.id, workstream.id, workstream.id), 409).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              if (created) {
                const archived: Workstream = { ...workstream, status: 'archived' }
                yield* attempt(() => hub.saveWorkstream(archived), 500).pipe(Effect.catch(() => Effect.void))
                yield* safeCleanup(workstream)
              }
              return yield* Effect.fail(error)
            }),
          ),
        )
        claimedTicketId = readyTicket.id
      }

      const channel: AgentChannel = {
        workstream,
        kind: input.driver,
        driver: null,
        events: [],
        bytes: 0,
        exited: false,
        latestState: null,
      }
      if (input.driver !== 'pty') {
        channel.transcript = yield* attempt(() => new Transcript(hub, workstream,
          (id, sha256) => broadcast({ type: 'transcript', id, sha256 }), resume?.transcript_id))
      }
      agents.set(workstream.id, channel)
      let sessionId = resume?.session_id ?? null
      const initialEvents: AgentEvent[] = []
      const emit = (event: AgentEvent): void => {
        if (agents.get(workstream.id) !== channel || stopped) return
        if (!channel.driver) {
          if (!channel.exited) initialEvents.push(event)
          return
        }
        if (event.type === 'StatusChange' && event.status === 'exited' && sessionId) event = { ...event, resumable: true }
        if (event.type === 'ModelChoices' || event.type === 'CommandChoices') {
          const pending = choiceQueries.get(event.requestId)
          if (pending && pending.workstreamId === workstream.id) {
            choiceQueries.delete(event.requestId)
            try {
              pending.ws.send(
                safeStringify({
                  type: 'agent',
                  id: workstream.id,
                  event: { ...event, requestId: pending.requestId },
                } satisfies ServerEvent),
              )
            } catch {
              // Requester closed while the query was in flight.
            }
          }
          return
        }
        appendEvent(channel, event)
        broadcast({ type: 'agent', id: workstream.id, event })
      }

      const agentOptions: AgentOptions = {
        root,
        url: currentUrl(),
        workstream,
        driver: input.driver as Driver,
        cmd: input.cmd,
        prompt: input.prompt,
        role: (input.role ?? 'worker') as Role,
        mcpServers: config.mcpServers,
        onMessageEnd: () => { void channel.transcript?.flush() },
        resumeSession: resume?.session_id ?? undefined,
        onSession(id) {
          if (stopped || agents.get(workstream.id) !== channel || sessionId === id) return
          sessionId = id
          if (channel.driver) hub.db.run('UPDATE agent_sessions SET session_id = ? WHERE workstream_id = ?', [id, workstream.id])
        },
        resolveAsset(id) {
          const asset = hub.asset(id)
          return asset ? { path: deps.assetPath(hub, asset), mime: asset.mime } : null
        },
      }

      let driver: AgentDriver
      try {
        driver = yield* attemptPromise(() => deps.startAgent(agentOptions, emit), 500).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              agents.delete(workstream.id)
              if (claimedTicketId !== null) {
                yield* releaseClaimedTicket(hub, claimedTicketId, workstream.id)
              }
              if (created) {
                const archived: Workstream = { ...workstream, status: 'archived' }
                yield* attempt(() => hub.saveWorkstream(archived), 500).pipe(Effect.catch(() => Effect.void))
                yield* safeCleanup(workstream)
              }
              return yield* Effect.fail(error)
            }),
          ),
        )
      } catch (error) {
        if (error instanceof ServerError) return yield* Effect.fail(error)
        return yield* fail(500, errorMessage(error))
      }
      channel.driver = driver
      if (channel.transcript) {
        hub.db.run(`INSERT OR REPLACE INTO agent_sessions(workstream_id, driver, role, session_id, transcript_id)
          VALUES(?, ?, ?, ?, ?)`, [workstream.id, input.driver, agentOptions.role, sessionId, channel.transcript.id])
        if (!resume) broadcast({ type: 'agent', id: workstream.id, event: { type: 'SessionStart', driver: input.driver } })
        if (input.prompt) emit({ type: 'UserPrompt', id: crypto.randomUUID(), text: input.prompt })
      } else {
        hub.db.run('DELETE FROM agent_sessions WHERE workstream_id = ?', [workstream.id])
      }
      for (const event of initialEvents) emit(event)
      initialEvents.length = 0

      const canvas = yield* attempt(() => hub.canvas('default'))
      const existingTile = canvas.tiles.find(
        (tile) => (tile.kind === 'agent' || tile.kind === 'terminal') && tile.target_ref === workstream.id,
      )
      if (!existingTile) {
        const slot = nextTileSlot(canvas.tiles)
        const tile: Tile = {
          id: newId('tile'),
          canvas_id: canvas.id,
          kind: input.driver === 'pty' ? 'terminal' : 'agent',
          target_ref: workstream.id,
          x: slot.x,
          y: slot.y,
          w: slot.w,
          h: slot.h,
          z_index: slot.z_index,
          minimized: 0,
        }
        yield* attempt(() => hub.saveTile(tile), 500)
      }

      yield* attempt(
        () =>
          hub.log('workstream', 'human', `@${workstream.id}`, `spawned ${workstream.id} (${input.driver})`, {
            workstream: workstream.id,
            driver: input.driver,
          }),
        500,
      )
      refresh()
      return workstream
    })

  const handleApi = async (request: Request, urlObj: URL): Promise<Response> => {
    const method = request.method.toUpperCase()
    const path = urlObj.pathname
    const segments = path.split('/').filter(Boolean)

    if (method === 'GET' && path.startsWith('/api/qcs-markup/')) {
      return qcsMarkupAsset(path.slice('/api/qcs-markup/'.length))
    }

    if (method === 'POST' && path.startsWith('/api/widgets/')) {
      if (!request.headers.get('content-type')?.startsWith('application/json')) return jsonResponse({ error: 'Expected JSON' }, 415)
      const id = path.slice('/api/widgets/'.length)
      const widget = widgetInput.safeParse(await request.json().catch(() => null))
      if (!widget.success) return jsonResponse({ error: 'Invalid widget' }, 400)
      const channel = agents.get(id)
      if (!channel?.driver || channel.exited || !channel.transcript) return jsonResponse({ error: 'Agent is not active' }, 409)
      const event: AgentEvent = { type: 'Widget', id: crypto.randomUUID(), ...widget.data }
      appendEvent(channel, event)
      broadcast({ type: 'agent', id, event })
      return jsonResponse({ id: event.id })
    }

    if (path === '/api/health' && method === 'GET') {
      return jsonResponse({ ok: true, root })
    }

    if (path === '/api/graph' && method === 'GET') {
      const rawSkip = urlObj.searchParams.get('skip')
      const skip = rawSkip === null ? 0 : Number(rawSkip)
      if (!Number.isSafeInteger(skip) || skip < 0) {
        return jsonResponse({ error: 'skip must be a non-negative integer' }, 400)
      }
      return runEffect(Effect.gen(function* () {
        return yield* attemptPromise(() => deps.readCommitGraph(root, { skip }), 500)
      }))
    }

    if (path === '/api/state' && method === 'GET') {
      return runEffect(Effect.gen(function* () {
        const hub = yield* HubService
        return yield* attempt(() => hub.state())
      }))
    }

    if (path === '/api/search' && method === 'GET') {
      const q = urlObj.searchParams.get('q') ?? ''
      return runEffect(Effect.gen(function* () {
        const hub = yield* HubService
        return yield* attempt(() => hub.search(q))
      }))
    }

    if (path === '/api/backlinks' && method === 'GET') {
      const ref = urlObj.searchParams.get('ref')
      if (!ref) return jsonResponse({ error: 'ref is required' }, 400)
      return runEffect(Effect.gen(function* () {
        const hub = yield* HubService
        return yield* attempt(() => hub.backlinks(ref))
      }))
    }

    if (path === '/api/page') {
      if (method === 'GET') {
        const slug = urlObj.searchParams.get('slug')
        if (!slug) return jsonResponse({ error: 'slug is required' }, 400)
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const page = yield* attempt(() => hub.page(slug))
          if (!page) return yield* fail(404, `page ${slug} not found`)
          const html = yield* attemptPromise(() => deps.renderPage(hub, page), 500)
          const backlinks = yield* attempt(() => hub.backlinks(`[[${page.slug}]]`))
          const view: PageView = { page, html, backlinks }
          return view
        }))
      }
      if (method === 'POST') {
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const input = yield* bodyEffect(request, decodePageInput)
          const page: Page = yield* attempt(
            () => hub.writePage({ ...input, author: input.author ?? 'human' } as PageInput),
          )
          refresh()
          return page
        }))
      }
    }

    if (path === '/api/tickets' && method === 'POST') {
      return runEffect(Effect.gen(function* () {
        const hub = yield* HubService
        const input = yield* bodyEffect(request, decodeTicketInput)
        const ticket: Ticket = yield* attempt(() => hub.createTicket(input as TicketInput, 'human'))
        refresh()
        return ticket
      }))
    }

    if (segments[0] === 'api' && segments[1] === 'tickets' && segments[2]) {
      const ticketId = Number(segments[2])
      if (!Number.isInteger(ticketId) || ticketId <= 0) return jsonResponse({ error: 'invalid ticket id' }, 400)
      const rest = segments.slice(3)

      if (rest.length === 0 && method === 'GET') {
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const ticket = yield* attempt(() => hub.ticket(ticketId))
          if (!ticket) return yield* fail(404, `ticket #${ticketId} not found`)
          return ticket
        }))
      }

      if (rest.length === 0 && method === 'PATCH') {
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const patch = yield* bodyEffect(request, decodeTicketPatch) as Effect.Effect<TicketPatch, ServerError>
          const ticket = yield* attempt(() => hub.updateTicket(ticketId, patch, 'human'))
          if (!ticket) return yield* fail(404, `ticket #${ticketId} not found`)
          refresh()
          return ticket
        }))
      }

      if (rest.length === 1 && rest[0] === 'claim' && method === 'POST') {
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const raw = yield* parseJson(request)
          if (raw === null || typeof raw !== 'object' || typeof (raw as { worker?: unknown }).worker !== 'string' || !(raw as { worker: string }).worker) {
            return yield* fail(400, 'worker is required')
          }
          const checkout = typeof (raw as { checkout?: unknown }).checkout === 'string' ? (raw as { checkout: string }).checkout : undefined
          const ticket = yield* attempt(() => hub.claimTicket(ticketId, (raw as { worker: string }).worker, checkout), 409)
          refresh()
          return ticket
        }))
      }

      if (rest.length === 1 && rest[0] === 'deps' && method === 'POST') {
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const raw = yield* parseJson(request)
          const dependsOn = raw !== null && typeof raw === 'object' ? (raw as { depends_on?: unknown }).depends_on : undefined
          if (typeof dependsOn !== 'number' || !Number.isInteger(dependsOn) || dependsOn <= 0) {
            return yield* fail(400, 'depends_on must be a positive integer')
          }
          yield* attempt(() => hub.addDependency(ticketId, dependsOn))
          const ticket = yield* attempt(() => hub.ticket(ticketId))
          refresh()
          return ticket
        }))
      }

      if (rest.length === 2 && rest[0] === 'deps' && method === 'DELETE') {
        const dep = Number(rest[1])
        if (!Number.isInteger(dep) || dep <= 0) return jsonResponse({ error: 'invalid dependency id' }, 400)
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          yield* attempt(() => hub.removeDependency(ticketId, dep))
          const ticket = yield* attempt(() => hub.ticket(ticketId))
          refresh()
          return ticket
        }))
      }

      if (rest.length === 1 && rest[0] === 'comments') {
        if (method === 'GET') {
          return runEffect(Effect.gen(function* () {
            const hub = yield* HubService
            const ticket = yield* attempt(() => hub.ticket(ticketId))
            if (!ticket) return yield* fail(404, `ticket #${ticketId} not found`)
            return yield* attempt(() => hub.comments(ticketId))
          }))
        }
        if (method === 'POST') {
          return runEffect(Effect.gen(function* () {
            const hub = yield* HubService
            const raw = yield* parseJson(request)
            if (raw === null || typeof raw !== 'object' || typeof (raw as { body?: unknown }).body !== 'string') {
              return yield* fail(400, 'body is required')
            }
            const body = (raw as { body: string }).body
            const author = typeof (raw as { author?: unknown }).author === 'string' ? (raw as { author: string }).author : 'human'
            const comment: TicketComment = yield* attempt(() => hub.commentTicket(ticketId, body, author))
            refresh()
            return comment
          }))
        }
      }
    }

    if (path === '/api/messages') {
      if (method === 'GET') {
        const target = urlObj.searchParams.get('target') ?? undefined
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          return yield* attempt(() => hub.messages(target))
        }))
      }
      if (method === 'POST') {
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const input = yield* bodyEffect(request, decodeMessage)
          const author = input.name ? `human:${input.name.trim()}` : 'human'
          const message = yield* attempt(() => hub.sendMessage(author, input.to, input.body, 'msg'))
          refresh()
          return message
        }))
      }
    }

    if (path === '/api/artifacts' && method === 'GET') {
      return runEffect(attempt(() => hub.artifacts()))
    }

    if (segments[0] === 'api' && segments[1] === 'artifacts') {
      const id = segments[2]
      if (segments.length === 3 && method === 'DELETE') {
        return runEffect(attempt(() => {
          hub.removeFolder(id)
          refresh()
          return { ok: true }
        }))
      }
      if ((segments.length === 2 && method === 'POST') || (segments.length === 3 && method === 'PATCH')) {
        return runEffect(Effect.gen(function* () {
          const { name, parent_id } = yield* bodyEffect(request, decodeArtifact)
          const entry = yield* attempt(() => id ? hub.moveArtifact(id, name, parent_id) : hub.createFolder(name, parent_id))
          refresh()
          return entry
        }))
      }
    }

    if (path === '/api/assets' && method === 'POST') {
      return runEffect(Effect.gen(function* () {
        const hub = yield* HubService
        const form = yield* attemptPromise(() => request.formData(), 400)
        const rawFile = form.get('file')
        if (!rawFile || typeof rawFile === 'string') {
          return yield* fail(400, 'file is required')
        }
        const file = rawFile as File
        const bytes = new Uint8Array(yield* attemptPromise(() => file.arrayBuffer(), 400))
        const actor = typeof form.get('actor') === 'string' ? (form.get('actor') as string) : 'human'
        const filename = file.name || 'asset'
        const asset = yield* attemptPromise(() => deps.attachAsset(hub, filename, bytes, actor), 500)
        refresh()
        return asset
      }))
    }

    if (segments[0] === 'api' && segments[1] === 'assets' && segments[2] && method === 'GET') {
      const assetId = decodeURIComponent(segments.slice(2).join('/'))
      const result = await runtime.runPromise(
        Effect.gen(function* () {
          const hub = yield* HubService
          const asset = yield* attempt(() => hub.asset(assetId))
          if (!asset) return yield* fail(404, 'asset not found')
          return { asset, path: deps.assetPath(hub, asset) }
        }),
      ).catch((error: unknown) => error)
      if (result instanceof ServerError) return jsonResponse({ error: result.message }, result.status)
      if (result instanceof Error) return jsonResponse({ error: errorMessage(result) }, 404)
      const { asset, path: filePath } = result as { asset: Asset; path: string }
      if (!existsSync(filePath)) return jsonResponse({ error: 'asset not found' }, 404)
      const file = Bun.file(filePath)
      if (urlObj.searchParams.has('metadata')) return jsonResponse({ ...asset, size: file.size })
      const headers = new Headers({
        'Content-Type': asset.mime || 'application/octet-stream',
        'Content-Security-Policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
        'Cache-Control': asset.transcript ? 'private, no-store' : 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Accept-Ranges': 'bytes',
      })
      const range = request.headers.get('range')?.match(/^bytes=(\d*)-(\d*)$/i)
      if (range && (range[1] || range[2])) {
        const size = file.size
        const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
        const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1
        if (end < start) {
          headers.set('Content-Range', `bytes */${size}`)
          return new Response(null, { status: 416, headers })
        }
        headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
        return new Response(file.slice(start, end + 1), { status: 206, headers })
      }
      return new Response(file, { headers })
    }

    if (path === '/api/tiles' && method === 'PUT') {
      return runEffect(Effect.gen(function* () {
        const hub = yield* HubService
        const tile = yield* bodyEffect(request, decodeTile)
        const saved = yield* attempt(() => hub.saveTile(tile as Tile))
        return saved
      }))
    }

    if (segments[0] === 'api' && segments[1] === 'tiles' && segments[2] && method === 'DELETE') {
      const tileId = decodeURIComponent(segments[2])
      return runEffect(Effect.gen(function* () {
        const hub = yield* HubService
        yield* attempt(() => hub.deleteTile(tileId))
        return { ok: true }
      }))
    }

    if (path === '/api/groups' && method === 'PUT') {
      return runEffect(Effect.gen(function* () {
        const hub = yield* HubService
        const input = yield* bodyEffect(request, decodeGroup)
        const saved = yield* attempt(() => hub.saveGroup(input.group as CanvasGroup, input.tileIds))
        refresh()
        return saved
      }))
    }

    if (segments[0] === 'api' && segments[1] === 'groups' && segments[2] && method === 'DELETE') {
      const groupId = decodeURIComponent(segments[2])
      return runEffect(Effect.gen(function* () {
        const hub = yield* HubService
        yield* attempt(() => hub.deleteGroup(groupId))
        refresh()
        return { ok: true }
      }))
    }

    if (path === '/api/viewport' && method === 'PUT') {
      return runEffect(Effect.gen(function* () {
        const hub = yield* HubService
        const raw = yield* parseJson(request)
        const viewport = yield* decodeBody(raw, decodeViewport)
        const canvasId =
          raw !== null && typeof raw === 'object'
            ? typeof (raw as { id?: unknown }).id === 'string'
              ? (raw as { id: string }).id
              : typeof (raw as { canvas_id?: unknown }).canvas_id === 'string'
                ? (raw as { canvas_id: string }).canvas_id
                : 'default'
            : 'default'
        yield* attempt(() => hub.saveViewport(canvasId, viewport as Viewport))
        return viewport
      }))
    }

    if (path === '/api/spawn' && method === 'POST') {
      return runEffect(Effect.gen(function* () {
        const input = yield* bodyEffect(request, decodeSpawn)
        return yield* spawnEffect(input as Spawn, () => url)
      }))
    }

    if (segments[0] === 'api' && segments[1] === 'workstreams' && segments[2]) {
      const workstreamId = decodeURIComponent(segments[2])
      const action = segments[3]

      if (!action && method === 'GET') {
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const ws = yield* attempt(() => hub.workstream(workstreamId))
          if (!ws) return yield* fail(404, `workstream ${workstreamId} not found`)
          return ws
        }))
      }

      if (action === 'resume' && method === 'POST') {
        return runEffect(Effect.gen(function* () {
          const saved = savedSession.get(workstreamId)
          const ws = hub.workstream(workstreamId)
          if (!ws || !saved) return yield* fail(409, 'No saved agent session for this checkout.')
          const hasHistory = !!hub.asset(saved.transcript_id)
          if (hasHistory && !saved.session_id) return yield* fail(409, 'This agent saved a transcript but does not support resuming.')
          if (!existsSync(ws.path)) return yield* fail(409, 'The original checkout is missing.')
          return yield* spawnEffect({
            driver: saved.driver, role: saved.role, workstream_id: ws.id, cmd: ws.harness_cmd ?? undefined,
          }, () => url, hasHistory ? saved : undefined)
        }))
      }

      if (action === 'diff' && method === 'GET') {
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const ws = yield* attempt(() => hub.workstream(workstreamId))
          if (!ws) return yield* fail(404, `workstream ${workstreamId} not found`)
          const result: Diff = yield* attemptPromise(() => deps.diff(ws), 500)
          return result
        }))
      }

      if (action === 'check' && method === 'POST') {
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const ws = yield* attempt(() => hub.workstream(workstreamId))
          if (!ws) return yield* fail(404, `workstream ${workstreamId} not found`)
          const check = yield* attempt(() => checkCommand(root), 409)
          const result: CheckResult = yield* attemptPromise(() => deps.runCheck(ws, check), 500)
          yield* attempt(
            () =>
              hub.log('check', 'human', `@${ws.id}`, result.ok ? 'check passed' : 'check failed', {
                workstream: ws.id,
                ok: result.ok,
              }),
            500,
          )
          refresh()
          return result
        }))
      }

      if ((action === 'merge' || action === 'rebase' || action === 'cherry-pick') && method === 'POST') {
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const ws = yield* attempt(() => hub.workstream(workstreamId))
          if (!ws) return yield* fail(404, `workstream ${workstreamId} not found`)
          const check = yield* attempt(() => checkCommand(root), 409)
          const result: CheckResult = yield* attemptPromise(
            () => deps.merge(root, ws, check, action),
            500,
          )
          if (result.ok) {
            const merged: Workstream = { ...ws, status: 'merged' }
            yield* attempt(() => hub.saveWorkstream(merged), 500)
            yield* attemptPromise(() => deps.syncHistory(hub), 500)
            yield* attempt(
              () =>
                hub.log('workstream', 'human', `@${ws.id}`, `${action} succeeded`, {
                  workstream: ws.id,
                  action,
                }),
              500,
            )
          }
          refresh()
          return result
        }))
      }

      if (action === 'discard' && method === 'POST') {
        return runEffect(Effect.gen(function* () {
          const hub = yield* HubService
          const ws = yield* attempt(() => hub.workstream(workstreamId))
          if (!ws) return yield* fail(404, `workstream ${workstreamId} not found`)
          const channel = agents.get(ws.id)
          if (channel) {
            channel.exited = true
            if (channel.driver) {
              try {
                channel.driver.close()
              } catch {
                // ignore driver close errors
              }
              channel.driver = null
            }
            const exited: AgentEvent = { type: 'StatusChange', status: 'exited', detail: 'discarded' }
            appendEvent(channel, exited)
            broadcast({ type: 'agent', id: ws.id, event: exited })
          }
          yield* attemptPromise(() => deps.cleanCheckout(root, ws))
          if (ws.ticket_id !== null) yield* releaseClaimedTicket(hub, ws.ticket_id, ws.id)
          const archived: Workstream = { ...ws, status: 'archived' }
          yield* attempt(() => hub.saveWorkstream(archived), 500)
          yield* attempt(() => hub.log('workstream', 'human', `@${ws.id}`, 'discarded', { workstream: ws.id }), 500)
          const result: CheckResult = { ok: true, output: 'discarded' }
          refresh()
          return result
        }))
      }
    }

    return jsonResponse({ error: 'not found' }, 404)
  }

  const handleRequest = async (
    request: Request,
    srv: { upgrade(req: Request): boolean },
  ): Promise<Response | undefined> => {
    const requestUrl = new URL(request.url)
    const hostHeader = request.headers.get('host')
    const hostName = hostnameOf(hostHeader)
    const urlHost = normalizeHostname(requestUrl.hostname)
    if ((hostName !== null && !allowedHosts.has(hostName)) || !allowedHosts.has(urlHost)) {
      return jsonResponse({ error: 'forbidden host' }, 403)
    }
    const origin = request.headers.get('origin')
    if (origin) {
      const originHost = originHostname(origin)
      if (!originHost || !allowedHosts.has(originHost)) {
        return jsonResponse({ error: 'forbidden origin' }, 403)
      }
    }

    if (requestUrl.pathname === '/ws') {
      if (srv.upgrade(request)) return undefined
      return jsonResponse({ error: 'websocket upgrade required' }, 400)
    }

    if (requestUrl.pathname === '/mcp' || requestUrl.pathname.startsWith('/mcp/')) {
      if (!mcpHandler) return jsonResponse({ error: 'mcp not available' }, 503)
      return mcpHandler.fetch(request)
    }

    if (requestUrl.pathname === '/api/settings/watcher') {
      return watcherPreferences.handle(request, model => watches.configure(model))
    }

    if (requestUrl.pathname === '/api/handoff' && request.method === 'POST') {
      return watches.handle(request)
    }

    if (requestUrl.pathname.startsWith('/api/')) {
      return handleApi(request, requestUrl)
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      const asset = webAsset(requestUrl.pathname)
      if (asset) return asset
    }
    return new Response('Not Found', { status: 404 })
  }

  const server = Bun.serve({
    hostname: host,
    port,
    fetch: (request, srv) => handleRequest(request, srv),
    websocket: {
      maxPayloadLength: 4 * 1024 * 1024,
      open(ws) {
        clients.add(ws)
        function start(id: string, driver?: Driver, transcript?: string, bytes?: number) {
          ws.send(safeStringify({
            type: 'agent', id, replay: true, event: { type: 'SessionStart', driver, transcript, bytes },
          } satisfies ServerEvent))
        }
        for (const tile of hub.canvas('default').tiles) {
          if (tile.kind !== 'agent' || !tile.target_ref || agents.has(tile.target_ref)) continue
          const saved = savedSession.get(tile.target_ref)
          const asset = saved && hub.asset(saved.transcript_id)
          const bytes = asset ? Bun.file(assetPath(hub, asset)).size : 0
          start(tile.target_ref, saved?.driver, asset?.id, bytes)
          ws.send(safeStringify({
            type: 'agent', id: tile.target_ref, replay: true,
            event: { type: 'StatusChange', status: 'exited', resumable: !!saved && (!asset || !!saved.session_id) },
          } satisfies ServerEvent))
        }
        for (const [id, channel] of agents) {
          const transcript = channel.transcript
          if (transcript) start(id, channel.kind, transcript.historyBytes ? transcript.id : undefined, transcript.historyBytes)
          for (const event of channel.events) {
            try {
              ws.send(safeStringify({ type: 'agent', id, event, replay: true } satisfies ServerEvent))
            } catch {
              break
            }
          }
          if (channel.latestState) {
            try {
              ws.send(safeStringify({ type: 'agent', id, event: channel.latestState, replay: true } satisfies ServerEvent))
            } catch {
              // Client closed during replay.
            }
          }
        }
      },
      close(ws) {
        clients.delete(ws)
        for (const [key, pending] of choiceQueries) {
          if (pending.ws === ws) choiceQueries.delete(key)
        }
      },
      message(ws, message) {
        let parsed: unknown
        try {
          parsed = JSON.parse(typeof message === 'string' ? message : message.toString())
        } catch {
          return
        }
        let event
        try {
          event = decodeClientEvent(parsed)
        } catch {
          return
        }
        const channel = agents.get(event.id)
        if (!channel?.driver || channel.exited) {
          if (event.command.type === 'input' && event.command.turn) {
            ws.send(safeStringify({
              type: 'agent', id: event.id,
              event: { type: 'PromptRejected', id: event.command.turn.id, error: 'Session ended. Start a new agent.' },
            } satisfies ServerEvent))
          }
          return
        }
        if (event.command.type === 'queryModels' || event.command.type === 'queryCommands') {
          const now = Date.now()
          for (const [key, pending] of choiceQueries) {
            if (now - pending.at > 60_000) choiceQueries.delete(key)
          }
          if (choiceQueries.size >= 200) {
            const oldest = choiceQueries.keys().next().value
            if (oldest) choiceQueries.delete(oldest)
          }
          const token = crypto.randomUUID()
          choiceQueries.set(token, {
            ws,
            workstreamId: event.id,
            requestId: event.command.requestId,
            at: now,
          })
          try {
            channel.driver.send({ ...event.command, requestId: token })
          } catch {
            choiceQueries.delete(token)
          }
          return
        }
        sendCommand(channel, event.command)
      },
    },
  })

  const actualHost = host === '0.0.0.0' || host === '::' || host === '[::]' ? '127.0.0.1' : host
  const actualPort = server.port ?? port
  url = `http://${actualHost.includes(':') && !actualHost.startsWith('[') ? `[${actualHost}]` : actualHost}:${actualPort}`

  if (options.mcp !== false) {
    mcpHandler = createMcpHttpHandler({ root, url, role: 'director' })
  }

  try {
    hooks = await startHookDispatcher(hub, broadcastRefresh)
  } catch (error) {
    await server.stop(true)
    await mcpHandler?.close()
    await runtime.dispose()
    throw error
  }

  let lastDataVersion = readDataVersion(hub)
  const pollMs = options.pollMs ?? 300
  const pollTimer = setInterval(() => {
    const current = readDataVersion(hub)
    if (current !== lastDataVersion) {
      lastDataVersion = current
      refresh()
    }
  }, pollMs)

  let stopped = false
  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    clearInterval(pollTimer)
    await watches.close()
    if (mcpHandler) {
      try {
        await mcpHandler.close()
      } catch {
        // ignore mcp close errors
      }
      mcpHandler = null
    }
    for (const channel of agents.values()) {
      if (channel.driver) {
        try {
          channel.driver.close()
        } catch {
          // ignore driver close errors
        }
        channel.driver = null
      }
      channel.exited = true
    }
    await Promise.all(Array.from(agents.values(), channel => channel.transcript?.flush()))
    if (hooks) {
      try {
        await hooks.close()
      } catch {
        // ignore hook close errors
      }
      hooks = null
    }
    try {
      await server.stop(true)
    } catch {
      // ignore server stop errors
    }
    try {
      await runtime.dispose()
    } catch {
      // ignore runtime dispose errors
    }
  }

  return { url, host: actualHost, port: actualPort, root, hub, server, broadcast, stop }
}

export interface SpawnRequest {
  ticket_id?: number
  backend?: Backend
  workstream_id?: string
  driver: Driver
  cmd?: string
  role?: Role
  prompt?: string
}
