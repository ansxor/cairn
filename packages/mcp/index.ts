import { realpathSync } from 'node:fs'
import { basename, isAbsolute, resolve, sep } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { Effect, ManagedRuntime, Schema } from 'effect'
import { z } from 'zod'
import { HubService, hubLayer } from '../core'
import { syncHistory } from '../history'
import { evaluate } from '../plugins'
import { checkCommand } from '../server/config'
import { TILE_KINDS } from '../shared'
import type {
  AgentMessage,
  Asset,
  Backend,
  Page,
  Role,
  Tile,
  TimelineEvent,
  Ticket,
  Workstream,
} from '../shared'
import { createCheckout, cleanCheckout, diff, merge, runCheck } from '../vcs'
import { attachAsset, renderPage } from '../wiki'

export class McpError extends Schema.TaggedError<McpError>()('CairnMcpError', {
  message: Schema.String,
}) {}

export type McpFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface McpOptions {
  root?: string
  url?: string
  workstreamId?: string
  ticketId?: number | null
  role?: Role
  actor?: string
  env?: Record<string, string | undefined>
  fetch?: McpFetch
}

export interface McpContext {
  root: string
  url: string
  workstreamId: string
  sender: string
  ticketId: number | null
  role: Role
  actor: string
  runtime: ManagedRuntime.ManagedRuntime<HubService, never>
  fetch: McpFetch
  close: () => Promise<void>
}

export interface McpHttpHandler {
  fetch: (request: Request) => Promise<Response>
  close: () => Promise<void>
}

const DRIVERS = ['omp-rpc', 'omp-rpc-ui', 'acp', 'pty'] as const
const BACKENDS = ['git-worktree', 'jj', 'ovnfs'] as const

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error !== null && typeof error === 'object' && 'message' in error) {
    const message = error.message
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

function textResult(value: unknown, isError = false): CallToolResult {
  const text = typeof value === 'string' ? value : safeStringify(value)
  return isError ? { content: [{ type: 'text', text }], isError: true } : { content: [{ type: 'text', text }] }
}

function mcpFail(message: string): Effect.Effect<never, McpError> {
  return Effect.fail(new McpError({ message }))
}

function guard<A>(fn: () => A): Effect.Effect<A, McpError> {
  try {
    return Effect.succeed(fn())
  } catch (error) {
    return Effect.fail(new McpError({ message: errorMessage(error) }))
  }
}

function guardPromise<A>(fn: () => Promise<A>): Effect.Effect<A, McpError> {
  return Effect.tryPromise({
    try: fn,
    catch: (error) => new McpError({ message: errorMessage(error) }),
  })
}

function requireDirector(ctx: McpContext): Effect.Effect<void, McpError> {
  if (ctx.role !== 'director') return mcpFail('director role required for this tool')
  return Effect.succeed(undefined)
}

async function respond<A>(
  ctx: McpContext,
  program: Effect.Effect<A, McpError, HubService>,
  format?: (value: A) => string,
): Promise<CallToolResult> {
  try {
    const value = await ctx.runtime.runPromise(program)
    return textResult(format ? format(value) : value)
  } catch (error) {
    return textResult(errorMessage(error), true)
  }
}

export function createMcpContext(options: McpOptions = {}): McpContext {
  const env = options.env ?? process.env
  const root = resolve(options.root ?? env.CAIRN_ROOT ?? process.cwd())
  const url = (options.url ?? env.CAIRN_URL ?? 'http://127.0.0.1:7750').replace(/\/+$/, '')
  const workstreamId = options.workstreamId ?? env.CAIRN_WORKSTREAM_ID ?? ''
  const envRole = env.CAIRN_ROLE
  const role: Role = options.role ?? (envRole === 'worker' ? 'worker' : envRole === 'director' ? 'director' : 'director')
  const ticketId =
    options.ticketId !== undefined
      ? options.ticketId
      : env.CAIRN_TICKET_ID && Number.isInteger(Number(env.CAIRN_TICKET_ID))
        ? Number(env.CAIRN_TICKET_ID)
        : null
  const sender = workstreamId || (role === 'director' ? 'human' : 'agent')
  const actor = options.actor ?? (workstreamId ? `agent:${workstreamId}` : 'human')
  const runtime = ManagedRuntime.make(hubLayer(root))
  const fetchImpl: McpFetch = options.fetch ?? ((input, init) => fetch(input, init))
  return {
    root,
    url,
    workstreamId,
    sender,
    ticketId,
    role,
    actor,
    runtime,
    fetch: fetchImpl,
    close: () => runtime.dispose(),
  }
}

function nextWorkstreamIdFor(hub: { workstream(id: string): Workstream | null }, ticketId: number | null): string {
  const base = ticketId !== null ? `ws-${ticketId}` : `ws-${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`
  let candidate = base
  let suffix = 2
  while (hub.workstream(candidate)) candidate = `${base}-${suffix++}`
  return candidate
}

function createWorkstreamEffect(
  ctx: McpContext,
  ticketId?: number,
  backend?: Backend,
): Effect.Effect<Workstream, McpError, HubService> {
  return Effect.gen(function* () {
    const hub = yield* HubService
    let ticket: Ticket | null = null
    if (ticketId !== undefined) {
      const wanted = ticketId
      ticket = yield* guard(() => {
        const found = hub.ticket(wanted)
        if (!found) throw new Error(`ticket #${wanted} not found`)
        return found
      })
      if (ticket.status === 'done' || ticket.status === 'dropped') {
        return yield* mcpFail(`ticket #${ticket.id} is ${ticket.status}`)
      }
      if (ticket.status === 'claimed' && ticket.claimed_by !== null) {
        return yield* mcpFail(`ticket #${ticket.id} already claimed by ${ticket.claimed_by}`)
      }
      if (ticket.status === 'open') {
        const ready = yield* guard(() => hub.readyTickets())
        if (!ready.some((candidate) => candidate.id === ticket!.id)) {
          return yield* mcpFail(`ticket #${ticket.id} is not ready`)
        }
      }
    }
    const id = nextWorkstreamIdFor(hub, ticketId ?? null)
    let workstream = yield* guardPromise(() => createCheckout(ctx.root, id, backend))
    workstream = { ...workstream, ticket_id: ticketId ?? null }
    yield* guard(() => hub.saveWorkstream(workstream)).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* guardPromise(() => cleanCheckout(ctx.root, workstream)).pipe(Effect.catch(() => Effect.succeed(undefined)))
          return yield* Effect.fail(error)
        }),
      ),
    )
    if (ticket && ticket.status === 'open') {
      const openTicket = ticket
      yield* guard(() => hub.claimTicket(openTicket.id, workstream.id, workstream.id)).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const archived: Workstream = { ...workstream, status: 'archived' }
            yield* guard(() => hub.saveWorkstream(archived)).pipe(Effect.catch(() => Effect.succeed(undefined)))
            yield* guardPromise(() => cleanCheckout(ctx.root, workstream)).pipe(
              Effect.catch(() => Effect.succeed(undefined)),
            )
            return yield* Effect.fail(error)
          }),
        ),
      )
    }
    yield* guard(
      () =>
        hub.log('workstream', ctx.actor, `@${workstream.id}`, `created ${workstream.id}`, {
          workstream: workstream.id,
        }),
    )
    return workstream
  })
}

export const widgetInput = z.object({
  title: z.string().trim().min(1).max(120).describe('Short accessible title shown above the widget'),
  html: z.string().max(65_536).trim().min(1).describe('Self-contained HTML fragment'),
})

export function createMcpServer(ctx: McpContext): McpServer {
  const server = new McpServer({ name: 'cairn', version: '0.1.0' })

  server.registerTool(
    'render_widget',
    {
      description:
        'Show a self-contained HTML widget inline in the Cairn agent conversation. Use for visual explanations, charts or interactive comparisons. ' +
        'Send a responsive fragment, not Markdown. Use inline CSS or <style>, SVG, details/summary, checkbox or radio labels with :checked, range and select controls. ' +
        'Theme variables: --text, --muted, --surface, --border, --accent. No scripts, links, forms, external resources or network. Interaction stays local; you cannot read responses.',
      inputSchema: widgetInput.shape,
    },
    async widget => {
      if (!ctx.workstreamId) return textResult('No agent conversation attached. Call this from a Cairn agent pane.', true)
      try {
        const response = await ctx.fetch(`${ctx.url}/api/widgets/${encodeURIComponent(ctx.workstreamId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(widget),
          signal: AbortSignal.timeout(5000),
          redirect: 'error',
        })
        if (!response.ok) return textResult(`Widget not delivered (HTTP ${response.status}). Check that the Cairn agent is still connected.`, true)
        return textResult('widget_ready')
      } catch {
        return textResult('Cannot reach the Cairn agent pane. Widget delivery was not confirmed.', true)
      }
    },
  )

  server.registerTool(
    'list_ready_tickets',
    {
      description: 'List unblocked tickets whose dependencies are all done and that are ready to claim.',
      inputSchema: {},
    },
    async () =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          return yield* guard(() => hub.readyTickets())
        }),
      ),
  )

  server.registerTool(
    'claim_ticket',
    {
      description: 'Claim a ready ticket for the current workstream.',
      inputSchema: { id: z.number().int().positive() },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          const ticket: Ticket = yield* guard(() =>
            hub.claimTicket(args.id, ctx.sender, ctx.workstreamId || undefined),
          )
          return ticket
        }),
      ),
  )

  server.registerTool(
    'comment_ticket',
    {
      description: 'Add a comment to a ticket.',
      inputSchema: { id: z.number().int().positive(), body: z.string().min(1) },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          return yield* guard(() => hub.commentTicket(args.id, args.body, ctx.actor))
        }),
      ),
  )

  server.registerTool(
    'mark_review',
    {
      description: 'Move a ticket to review status, optionally recording a summary comment.',
      inputSchema: { id: z.number().int().positive(), summary: z.string().optional() },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          const updated: Ticket | null = yield* guard(() => hub.updateTicket(args.id, { status: 'review' }, ctx.actor))
          if (!updated) return yield* mcpFail(`ticket #${args.id} not found`)
          if (args.summary) {
            yield* guard(() => hub.commentTicket(args.id, args.summary!, ctx.actor))
          }
          return (yield* guard(() => hub.ticket(args.id))) ?? updated
        }),
      ),
  )

  server.registerTool(
    'list_workstreams',
    {
      description: 'List all parallel workstreams and checkouts in this project.',
      inputSchema: {},
    },
    async () =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          return yield* guard(() => hub.workstreams())
        }),
      ),
  )

  server.registerTool(
    'list_agents',
    {
      description: 'List active agent workstreams and their current state.',
      inputSchema: {},
    },
    async () =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          return yield* guard(() => hub.workstreams())
        }),
      ),
  )

  if (ctx.role === 'director') {
    server.registerTool(
      'create_workstream',
      {
        description: 'Director tool: create an isolated checkout workstream, optionally bound to a ticket.',
      inputSchema: {
        ticket_id: z.number().int().positive().optional(),
        backend: z.enum(BACKENDS).optional(),
      },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          yield* requireDirector(ctx)
          return yield* createWorkstreamEffect(ctx, args.ticket_id, args.backend)
        }),
      ),
  )

    server.registerTool(
      'spawn_agent',
    {
      description: 'Director tool: spawn an agent inside an existing workstream through the running cairn UI process.',
      inputSchema: {
        workstream_id: z.string().min(1),
        driver: z.enum(DRIVERS),
        prompt: z.string().optional(),
        cmd: z.string().optional(),
      },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          yield* requireDirector(ctx)
          const result = yield* guardPromise(async () => {
            const response = await ctx.fetch(`${ctx.url}/api/spawn`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                workstream_id: args.workstream_id,
                driver: args.driver,
                prompt: args.prompt,
                cmd: args.cmd,
              }),
            })
            const text = await response.text()
            let parsed: unknown
            try {
              parsed = text ? JSON.parse(text) : null
            } catch {
              parsed = null
            }
            if (!response.ok) {
              const message =
                parsed !== null && typeof parsed === 'object' && 'error' in parsed && typeof parsed.error === 'string'
                  ? parsed.error
                  : `cairn ui returned ${response.status}`
              throw new Error(message)
            }
            return parsed
          })
          return result
        }),
      ),
  )

  }

  server.registerTool(
    'workstream_diff',
    {
      description: 'Show the structured git diff and ahead/behind status for a workstream.',
      inputSchema: { id: z.string().min(1) },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          const ws = yield* guard(() => {
            const found = hub.workstream(args.id)
            if (!found) throw new Error(`workstream ${args.id} not found`)
            return found
          })
          return yield* guardPromise(() => diff(ws))
        }),
      ),
  )

  server.registerTool(
    'run_check',
    {
      description: 'Run the configured project check command inside a workstream.',
      inputSchema: { workstream_id: z.string().min(1) },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          const ws = yield* guard(() => {
            const found = hub.workstream(args.workstream_id)
            if (!found) throw new Error(`workstream ${args.workstream_id} not found`)
            return found
          })
          const check = yield* guard(() => checkCommand(ctx.root))
          const result = yield* guardPromise(() => runCheck(ws, check))
          yield* guard(
            () =>
              hub.log('check', ctx.actor, `@${ws.id}`, result.ok ? 'check passed' : 'check failed', {
                workstream: ws.id,
                ok: result.ok,
              }),
          )
          return result
        }),
      ),
  )

  if (ctx.role === 'director') {
    server.registerTool(
      'merge_workstream',
      {
        description: 'Director tool: run checks and merge a workstream into the project base.',
      inputSchema: { id: z.string().min(1) },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          yield* requireDirector(ctx)
          const hub = yield* HubService
          const ws = yield* guard(() => {
            const found = hub.workstream(args.id)
            if (!found) throw new Error(`workstream ${args.id} not found`)
            return found
          })
          const check = yield* guard(() => checkCommand(ctx.root))
          const result = yield* guardPromise(() => merge(ctx.root, ws, check, 'merge'))
          if (result.ok) {
            const merged: Workstream = { ...ws, status: 'merged' }
            yield* guard(() => hub.saveWorkstream(merged))
            yield* guardPromise(() => syncHistory(hub))
            yield* guard(
              () =>
                hub.log('workstream', ctx.actor, `@${ws.id}`, 'merge succeeded', {
                  workstream: ws.id,
                  action: 'merge',
                }),
            )
          }
          return result
        }),
      ),
  )

    server.registerTool(
      'canvas_place_tile',
    {
      description: 'Director tool: place a tile on a canvas.',
      inputSchema: {
        canvas_id: z.string().min(1).optional(),
        kind: z.enum(TILE_KINDS),
        target_ref: z.string(),
        x: z.number().finite().optional(),
        y: z.number().finite().optional(),
        w: z.number().finite().positive().optional(),
        h: z.number().finite().positive().optional(),
        z_index: z.number().int().optional(),
        minimized: z.number().int().min(0).max(1).optional(),
      },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          yield* requireDirector(ctx)
          const hub = yield* HubService
          const canvasId = args.canvas_id ?? 'default'
          const canvasResult = yield* Effect.match(guard(() => hub.canvas(canvasId)), {
            onSuccess: (value) => value,
            onFailure: () => null,
          })
          const tiles = canvasResult?.tiles ?? []
          const maxZ = tiles.reduce((max, tile) => Math.max(max, tile.z_index), 0)
          const tile: Tile = {
            id: `tile-${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`,
            canvas_id: canvasId,
            kind: args.kind,
            target_ref: args.target_ref,
            x: args.x ?? 80,
            y: args.y ?? 80,
            w: args.w ?? 420,
            h: args.h ?? 300,
            z_index: args.z_index ?? maxZ + 1,
            minimized: args.minimized ?? 0,
          }
          return yield* guard(() => hub.saveTile(tile))
        }),
      ),
  )

  }

  server.registerTool(
    'read_page',
    {
      description: 'Read a wiki page and its rendered HTML.',
      inputSchema: { slug: z.string().min(1) },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          const page = yield* guard(() => {
            const found = hub.page(args.slug)
            if (!found) throw new Error(`page ${args.slug} not found`)
            return found
          })
          const html = yield* guardPromise(() => renderPage(hub, page))
          const backlinks = yield* guard(() => hub.backlinks(`[[${page.slug}]]`))
          return { page, html, backlinks }
        }),
      ),
  )

  server.registerTool(
    'write_page',
    {
      description: 'Create or update a wiki page with automatic versioning.',
      inputSchema: {
        slug: z.string().min(1),
        body: z.string(),
        summary: z.string().optional(),
        title: z.string().optional(),
        kind: z.enum(['markdown', 'artboard', 'html_widget', 'diagram']).optional(),
      },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          const page: Page = yield* guard(() =>
            hub.writePage({
              slug: args.slug,
              body: args.body,
              title: args.title,
              kind: args.kind,
              summary: args.summary ?? '',
              author: ctx.actor,
            }),
          )
          return page
        }),
      ),
  )

  server.registerTool(
    'attach_asset',
    {
      description: 'Attach a file as a content-addressed asset and return its art:// reference.',
      inputSchema: {
        path: z.string().min(1),
        caption: z.string().optional(),
      },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          const ws = ctx.workstreamId ? yield* guard(() => hub.workstream(ctx.workstreamId)) : null
          const base = ws?.path ?? ctx.root
          const absolute = yield* guard(() => {
            const requested = isAbsolute(args.path) ? args.path : resolve(base, args.path)
            const real = realpathSync(requested)
            if (ctx.role === 'worker') {
              const realBase = realpathSync(base)
              if (real !== realBase && !real.startsWith(`${realBase}${sep}`)) {
                throw new Error('worker attach_asset path is outside its workstream checkout')
              }
            }
            return real
          })
          const bytes = yield* guardPromise(async () => new Uint8Array(await Bun.file(absolute).arrayBuffer()))
          const asset: Asset = yield* guardPromise(() =>
            attachAsset(hub, basename(absolute), bytes, ctx.actor),
          )
          if (args.caption) {
            yield* guard(() =>
              hub.log('artifact', ctx.actor, `art://${asset.id}`, args.caption ?? basename(absolute), {
                asset: asset.id,
              }),
            )
          }
          return asset
        }),
        (asset) => `art://${asset.id}`,
      ),
  )

  server.registerTool(
    'send_message',
    {
      description: 'Send a direct message to another workstream.',
      inputSchema: { to_workstream: z.string().min(1), body: z.string().min(1) },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          const message: AgentMessage = yield* guard(() =>
            hub.sendMessage(ctx.sender, args.to_workstream, args.body, 'msg'),
          )
          return message
        }),
      ),
  )

  server.registerTool(
    'post_board',
    {
      description: 'Post a message on a shared board channel.',
      inputSchema: { channel: z.string().min(1), body: z.string().min(1) },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          const channel = args.channel.startsWith('#') ? args.channel : `#${args.channel}`
          const message: AgentMessage = yield* guard(() => hub.sendMessage(ctx.sender, channel, args.body, 'msg'))
          return message
        }),
      ),
  )

  server.registerTool(
    'read_inbox',
    {
      description: 'Read messages addressed to this workstream and acknowledge them.',
      inputSchema: {},
    },
    async () =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          const messages: AgentMessage[] = yield* guard(() => hub.messages(ctx.sender))
          for (const message of messages) {
            if (message.to_target === ctx.sender && message.read_at === null) {
              yield* guard(() => hub.ack(message.id, ctx.sender))
            }
          }
          return messages
        }),
      ),
  )

  server.registerTool(
    'cairn_eval',
    {
      description: 'Run a confined Psychoscript batch script over project pages, tickets, timeline, and VCS.',
      inputSchema: { script: z.string().min(1) },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          return yield* guardPromise(() => evaluate(hub, args.script, ctx.actor))
        }),
      ),
  )

  server.registerTool(
    'timeline_recent',
    {
      description: 'Read the most recent project timeline events.',
      inputSchema: { limit: z.number().int().min(1).max(200).optional() },
    },
    async (args) =>
      respond(
        ctx,
        Effect.gen(function* () {
          const hub = yield* HubService
          const limit = args.limit ?? 20
          const events: TimelineEvent[] = yield* guard(() => hub.timeline(limit))
          return events
        }),
      ),
  )

  return server
}

export function createMcpHttpHandler(baseOptions: McpOptions = {}): McpHttpHandler {
  interface SessionRecord {
    id: string
    transport: WebStandardStreamableHTTPServerTransport
    server: McpServer
    ctx: McpContext
    cleanup: () => Promise<void>
  }
  const sessions = new Map<string, SessionRecord>()

  const cleanupSession = async (session: SessionRecord): Promise<void> => {
    sessions.delete(session.id)
    try {
      await session.transport.close()
    } catch {
      // ignore transport close errors
    }
    try {
      await session.server.close()
    } catch {
      // ignore server close errors
    }
    try {
      await session.ctx.close()
    } catch {
      // ignore context close errors
    }
  }

  const handleFetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    if (url.pathname !== '/mcp') {
      return new Response(JSON.stringify({ error: 'not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const requestedSession = request.headers.get('mcp-session-id')
    if (requestedSession) {
      const session = sessions.get(requestedSession)
      if (!session) {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Session not found' } }),
          { status: 404, headers: { 'Content-Type': 'application/json' } },
        )
      }
      const response = await session.transport.handleRequest(request)
      if (request.method.toUpperCase() === 'DELETE') await cleanupSession(session)
      return response
    }

    const baseRole: Role =
      baseOptions.role ??
      ((baseOptions.env ?? process.env).CAIRN_ROLE === 'worker' ? 'worker' : 'director')
    const roleOverride = url.searchParams.get('role')
    const workstreamOverride = url.searchParams.get('workstream')
    const ticketOverride = url.searchParams.get('ticket')
    const options: McpOptions =
      baseRole === 'worker'
        ? { ...baseOptions, role: 'worker' }
        : {
            ...baseOptions,
            role: roleOverride === 'worker' ? 'worker' : roleOverride === 'director' ? 'director' : baseRole,
            workstreamId: workstreamOverride ?? baseOptions.workstreamId,
            ticketId:
              ticketOverride !== null && Number.isInteger(Number(ticketOverride))
                ? Number(ticketOverride)
                : baseOptions.ticketId,
          }
    const ctx = createMcpContext(options)
    const server = createMcpServer(ctx)
    let sessionId: string | null = null
    let record: SessionRecord | null = null
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (id) => {
        sessionId = id
        record = {
          id,
          transport,
          server,
          ctx,
          cleanup: async () => {
            const current = record
            if (!current) return
            record = null
            await cleanupSession(current)
          },
        }
        sessions.set(id, record)
      },
    })
    await server.connect(transport)
    const previousOnClose = transport.onclose
    transport.onclose = () => {
      previousOnClose?.()
      if (sessionId) sessions.delete(sessionId)
    }
    const response = await transport.handleRequest(request)
    if (!sessionId) {
      try {
        await transport.close()
      } catch {
        // ignore
      }
      try {
        await server.close()
      } catch {
        // ignore
      }
      await ctx.close()
      return response
    }
    if (record) {
      const activeRecord: SessionRecord = record
      if (request.method.toUpperCase() === 'DELETE') await activeRecord.cleanup()
    }
    return response
  }

  return {
    fetch: handleFetch,
    close: async () => {
      const current = [...sessions.values()]
      sessions.clear()
      await Promise.all(
        current.map(async (session) => {
          try {
            await session.transport.close()
          } catch {
            // ignore
          }
          try {
            await session.server.close()
          } catch {
            // ignore
          }
          try {
            await session.ctx.close()
          } catch {
            // ignore
          }
        }),
      )
    },
  }
}

export interface McpHttpServerHandle {
  url: string
  stop: () => Promise<void>
}

export async function startMcpHttpServer(
  options: McpOptions & { port?: number; host?: string } = {},
): Promise<McpHttpServerHandle> {
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 7751
  const handler = createMcpHttpHandler(options)
  const allowed = new Set(['localhost', '127.0.0.1', '::1'])
  const server = Bun.serve({
    hostname: host,
    port,
    fetch: (request) => {
      const hostHeader = request.headers.get('host')
      if (hostHeader) {
        try {
          const name = new URL(`http://${hostHeader}`).hostname.toLowerCase().replace(/^\[|\]$/g, '')
          if (!allowed.has(name)) {
            return new Response(JSON.stringify({ error: 'forbidden host' }), {
              status: 403,
              headers: { 'Content-Type': 'application/json' },
            })
          }
        } catch {
          return new Response(JSON.stringify({ error: 'forbidden host' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          })
        }
      }
      const origin = request.headers.get('origin')
      if (origin) {
        try {
          const parsed = new URL(origin)
          const name = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
          if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !allowed.has(name)) {
            return new Response(JSON.stringify({ error: 'forbidden origin' }), {
              status: 403,
              headers: { 'Content-Type': 'application/json' },
            })
          }
        } catch {
          return new Response(JSON.stringify({ error: 'forbidden origin' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          })
        }
      }
      return handler.fetch(request)
    },
  })
  const actualHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
  const actualPort = server.port ?? port
  const url = `http://${actualHost}:${actualPort}/mcp`
  let stopped = false
  return {
    url,
    stop: async () => {
      if (stopped) return
      stopped = true
      await handler.close()
      await server.stop(true)
    },
  }
}

export async function runStdioServer(options: McpOptions = {}): Promise<void> {
  const ctx = createMcpContext(options)
  const server = createMcpServer(ctx)
  const transport = new StdioServerTransport()
  await server.connect(transport)
  const { promise, resolve: resolveClose } = Promise.withResolvers<void>()
  let finished = false
  const finish = (): void => {
    if (finished) return
    finished = true
    void (async () => {
      try {
        await server.close()
      } catch {
        // ignore
      }
      try {
        await ctx.close()
      } catch {
        // ignore
      }
      resolveClose()
    })()
  }
  const previousClose = transport.onclose
  transport.onclose = () => {
    previousClose?.()
    finish()
  }
  process.stdin.once('end', finish)
  await promise
}
