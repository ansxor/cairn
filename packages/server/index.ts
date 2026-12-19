import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ServerWebSocket } from 'bun'
import { Effect, ManagedRuntime, Schema } from 'effect'
import { webAsset } from '../../scripts/web'
import { startAgent } from '../agents'
import { startHookDispatcher } from '../automation'
import { Hub, HubService, hubLayer } from '../core'
import { syncHistory } from '../history'
import { createMcpHttpHandler, type McpHttpHandler } from '../mcp'
import { evaluate } from '../plugins'
import {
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
  type AgentOptions,
  type Backend,
  type CheckResult,
  type Diff,
  type Driver,
  type Page,
  type PageInput,
  type PageView,
  type ProjectState,
  type Role,
  type SearchHit,
  type ServerEvent,
  type Spawn,
  type Ticket,
  type TicketComment,
  type TicketInput,
  type TicketPatch,
  type Tile,
  type Viewport,
  type Workstream,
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

interface AgentChannel {
  workstream: Workstream
  driver: AgentDriver | null
  events: AgentEvent[]
  bytes: number
  exited: boolean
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
  const clients = new Set<ServerWebSocket<undefined>>()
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

  let hooks: { notify: () => unknown; close: () => Promise<void> } | null = null
  const broadcastRefresh = (): void => broadcast({ type: 'refresh' })
  const refresh = (): void => {
    broadcastRefresh()
    if (hooks) {
      try {
        void hooks.notify()
      } catch {
        // Hook notification is best-effort and runs in the background.
      }
    }
  }

  const appendEvent = (channel: AgentChannel, event: AgentEvent): void => {
    channel.events.push(event)
    channel.bytes += safeStringify(event).length
    while (channel.events.length > 1 && (channel.events.length > MAX_EVENTS || channel.bytes > MAX_EVENT_BYTES)) {
      const removed = channel.events.shift()
      if (removed) channel.bytes -= safeStringify(removed).length
    }
    if (event.type === 'StatusChange' && event.status === 'exited') channel.exited = true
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

  const releaseClaimedTicket = (hub: Hub, ticketId: number, workstreamId: string): Effect.Effect<void> =>
    Effect.sync(() => {
      try {
        const ticket = hub.ticket(ticketId)
        if (!ticket || ticket.status !== 'claimed' || ticket.claimed_by !== workstreamId) return
        hub.updateTicket(ticketId, { status: 'open' }, 'system')
        hub.db
          .query('UPDATE tickets SET claimed_by = NULL, checkout_id = NULL WHERE id = ? AND claimed_by = ?')
          .run(ticketId, workstreamId)
      } catch {
        // Release is best-effort; the original spawn error is reported.
      }
    })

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
  const decodeSpawn = Schema.decodeUnknownSync(SpawnSchema)
  const decodeMessage = Schema.decodeUnknownSync(MessageSchema)
  const decodeViewport = Schema.decodeUnknownSync(ViewportSchema)
  const decodeClientEvent = Schema.decodeUnknownSync(ClientEventSchema)

  const spawnEffect = (input: Spawn, currentUrl: () => string): Effect.Effect<Workstream, ServerError, HubService> =>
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
        harness_cmd: input.cmd ?? workstream.harness_cmd,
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
        driver: null,
        events: [],
        bytes: 0,
        exited: false,
      }
      agents.set(workstream.id, channel)
      const emit = (event: AgentEvent): void => {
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

    if (path === '/api/health' && method === 'GET') {
      return jsonResponse({ ok: true, root })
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
          const message = yield* attempt(() => hub.sendMessage('human', input.to, input.body, 'msg'))
          refresh()
          return message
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
      const { asset, path: filePath } = result as { asset: { mime: string }; path: string }
      if (!existsSync(filePath)) return jsonResponse({ error: 'asset not found' }, 404)
      return new Response(Bun.file(filePath), {
        headers: {
          'Content-Type': asset.mime || 'application/octet-stream',
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
        },
      })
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
          yield* safeCleanup(ws)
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
        for (const [id, channel] of agents) {
          for (const event of channel.events) {
            try {
              ws.send(safeStringify({ type: 'agent', id, event } satisfies ServerEvent))
            } catch {
              break
            }
          }
        }
      },
      close(ws) {
        clients.delete(ws)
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
        if (!channel?.driver) return
        try {
          channel.driver.send(event.command)
        } catch {
          // Ignore send failures; never log prompt input.
        }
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
  } catch {
    hooks = null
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
