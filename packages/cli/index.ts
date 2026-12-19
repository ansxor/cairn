#!/usr/bin/env bun
import { resolve } from 'node:path'
import { BunRuntime } from '@effect/platform-bun'
import { Cause, Effect, Exit, Schema } from 'effect'
import { hookCommand } from '../automation'
import { HubService, hubLayer } from '../core'
import { syncHistory } from '../history'
import { runStdioServer, startMcpHttpServer } from '../mcp'
import { startServer, type ServerHandle, type ServerOptions } from '../server'
import {
  WorkstreamSchema,
  type AgentMessage,
  type Backend,
  type Driver,
  type PageInput,
  type Role,
  type TicketInput,
  type TicketPatch,
} from '../shared'
import { exportProject } from '../wiki'

export class CliError extends Schema.TaggedError<CliError>()('CairnCliError', {
  message: Schema.String,
  exitCode: Schema.Int,
}) {}

export type CliFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface CliBackgroundStart {
  root: string
  port: number
  host: string
}

export interface CliIO {
  stdout: (line: string) => void
  stderr: (line: string) => void
  fetch: CliFetch
  cwd: string
  env: Record<string, string | undefined>
  sleep: (ms: number) => Promise<void>
  startBackground: (request: CliBackgroundStart) => void
  startServer: (options: ServerOptions) => Promise<ServerHandle>
}

const DRIVERS: readonly Driver[] = ['omp-rpc', 'omp-rpc-ui', 'acp', 'pty']
const BACKENDS: readonly Backend[] = ['git-worktree', 'jj', 'ovnfs']
const ROLES: readonly Role[] = ['director', 'worker']
const PAGE_KINDS = ['markdown', 'artboard', 'html_widget', 'diagram'] as const
const MESSAGE_KINDS: readonly AgentMessage['kind'][] = ['msg', 'handoff', 'blocker', 'artifact']
const BOOLEAN_FLAGS = new Set(['json', 'help', 'http'])

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error !== null && typeof error === 'object' && 'message' in error) {
    const message = error.message
    if (typeof message === 'string') return message
  }
  return 'command failed'
}

function cliFail(message: string, exitCode = 1): Effect.Effect<never, CliError> {
  return Effect.fail(new CliError({ message, exitCode }))
}

function cliGuard<A>(fn: () => A, exitCode = 1): Effect.Effect<A, CliError> {
  try {
    return Effect.succeed(fn())
  } catch (error) {
    return Effect.fail(new CliError({ message: errorMessage(error), exitCode }))
  }
}

function cliGuardPromise<A>(fn: () => Promise<A>): Effect.Effect<A, CliError> {
  return Effect.tryPromise({
    try: fn,
    catch: (error) => new CliError({ message: errorMessage(error), exitCode: 1 }),
  })
}

function defaultStartBackground({ root, port, host }: CliBackgroundStart): void {
  const script = process.argv[1]
  const isSource = typeof script === 'string' && /(^|[\\/])packages[\\/]cli[\\/]index\.ts$/.test(script)
  const command = isSource
    ? [process.execPath, script, 'ui', '--root', root, '--port', String(port), '--host', host]
    : [process.execPath, 'ui', '--root', root, '--port', String(port), '--host', host]
  const setsid = Bun.which('setsid')
  const args = setsid ? ['setsid', ...command] : command
  const proc = Bun.spawn(args, {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
    env: { ...process.env, CAIRN_ROOT: root },
  })
  proc.unref()
}

const defaultIO: CliIO = {
  stdout: (line) => {
    process.stdout.write(`${line}\n`)
  },
  stderr: (line) => {
    process.stderr.write(`${line}\n`)
  },
  fetch: (input, init) => fetch(input, init),
  cwd: process.cwd(),
  env: process.env,
  sleep: (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  startBackground: defaultStartBackground,
  startServer,
}

interface ParsedArgs {
  values: Map<string, string[]>
  bools: Set<string>
  positionals: string[]
}

function parseArgs(argv: string[]): ParsedArgs {
  const values = new Map<string, string[]>()
  const bools = new Set<string>()
  const positionals: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (arg === '-h') {
      bools.add('help')
      continue
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2)
      if (BOOLEAN_FLAGS.has(name)) {
        if (eq >= 0) {
          const value = arg.slice(eq + 1)
          if (value === 'true' || value === '1') bools.add(name)
        } else {
          bools.add(name)
        }
        continue
      }
      let value: string
      if (eq >= 0) {
        value = arg.slice(eq + 1)
      } else {
        if (i + 1 >= argv.length) throw new CliError({ message: `--${name} requires a value`, exitCode: 2 })
        value = argv[++i]
      }
      const existing = values.get(name)
      if (existing) existing.push(value)
      else values.set(name, [value])
      continue
    }
    positionals.push(arg)
  }
  return { values, bools, positionals }
}

function flag(flags: ParsedArgs, name: string): string | undefined {
  const values = flags.values.get(name)
  return values ? values[values.length - 1] : undefined
}

function flagList(flags: ParsedArgs, name: string): string[] {
  return flags.values.get(name) ?? []
}

function hasFlag(flags: ParsedArgs, name: string): boolean {
  return flags.values.has(name)
}

function optionalInt(value: string | undefined, name: string): Effect.Effect<number | undefined, CliError> {
  if (value === undefined) return Effect.succeed(undefined)
  const parsed = Number(value)
  if (!Number.isInteger(parsed)) return cliFail(`--${name} must be an integer`, 2)
  return Effect.succeed(parsed)
}

function requiredInt(value: string | undefined, name: string, code = 2): Effect.Effect<number, CliError> {
  if (value === undefined) return cliFail(`--${name} is required`, code)
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) return cliFail(`--${name} must be a positive integer`, code)
  return Effect.succeed(parsed)
}

function resolvePath(io: CliIO, value: string): string {
  return resolve(io.cwd, value)
}

function rootFrom(flags: ParsedArgs, io: CliIO): string {
  return resolvePath(io, flag(flags, 'root') ?? io.env.CAIRN_ROOT ?? io.cwd)
}

function printJson(io: CliIO, value: unknown): void {
  io.stdout(JSON.stringify(value, null, 2))
}

function withHub<A>(
  root: string,
  effect: Effect.Effect<A, CliError, HubService>,
): Effect.Effect<A, CliError> {
  return effect.pipe(Effect.provide(hubLayer(root)))
}

const HELP = `cairn — local project hub and spatial agent workstation

Usage: cairn [--root DIR] <command> [options]

Commands:
  init                                  Initialize .cairn/cairn.db for this project
  ui [--port 7750] [--host HOST]        Serve the web UI, REST and WebSocket API
  spawn --driver DRIVER [options]       Spawn an agent through the running UI (auto-starts ui)
      --ticket N --backend ovnfs|jj|git-worktree --cmd CMD --prompt TEXT
      --workstream ID --role worker|director --port N --json
  ticket list | ready | show ID | create TITLE | update ID | claim ID | comment ID BODY | deps ID add|remove DEP
  page list | show SLUG | write SLUG BODY [--file F] [--title T] [--kind K] [--summary S] | revisions SLUG
  board list [CHANNEL] | post CHANNEL BODY
  timeline [--limit N] [--json]
  export DIRECTORY
  mcp [--http --port 7751 --host HOST]  Run the MCP server over stdio (default) or streamable HTTP
  hook list | register ID EVENT FILE | remove ID | fire ID | signal NAME [JSON]
  help                                  Show this help
`

function ticketCommand(flags: ParsedArgs, io: CliIO, root: string): Effect.Effect<void, CliError> {
  const parts = flags.positionals.slice(1)
  const sub = parts[0] ?? 'list'
  const rest = parts.slice(1)
  return withHub(
    root,
    Effect.gen(function* () {
      const hub = yield* HubService
      if (sub === 'list') {
        const status = flag(flags, 'status')
        const tickets = yield* cliGuard(() => hub.tickets())
        const filtered = status ? tickets.filter((ticket) => ticket.status === status) : tickets
        if (flags.bools.has('json')) {
          printJson(io, filtered)
          return
        }
        for (const ticket of filtered) io.stdout(`#${ticket.id} [${ticket.status}] ${ticket.title}`)
        return
      }
      if (sub === 'ready') {
        const tickets = yield* cliGuard(() => hub.readyTickets())
        if (flags.bools.has('json')) {
          printJson(io, tickets)
          return
        }
        for (const ticket of tickets) io.stdout(`#${ticket.id} ${ticket.title}`)
        return
      }
      if (sub === 'create') {
        const title = flag(flags, 'title') ?? rest.join(' ')
        if (!title.trim()) return yield* cliFail('ticket create requires a title')
        const input: TicketInput = { title }
        if (hasFlag(flags, 'body')) input.body = flag(flags, 'body') ?? ''
        if (hasFlag(flags, 'acceptance')) input.acceptance = flag(flags, 'acceptance') ?? ''
        const priority = yield* optionalInt(flag(flags, 'priority'), 'priority')
        if (priority !== undefined) input.priority = priority
        const labels = flagList(flags, 'label')
          .flatMap((item) => item.split(','))
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
        if (labels.length > 0) input.labels = labels
        const depsRaw = flag(flags, 'deps')
        if (depsRaw !== undefined) {
          const deps = depsRaw
            .split(',')
            .map((item) => item.trim())
            .filter((item) => item.length > 0)
            .map((item) => Number(item))
          if (deps.some((dep) => !Number.isInteger(dep) || dep <= 0)) {
            return yield* cliFail('--deps must be a comma-separated list of ticket ids', 2)
          }
          input.deps = deps
        }
        const ticket = yield* cliGuard(() => hub.createTicket(input, 'human'))
        if (flags.bools.has('json')) {
          printJson(io, ticket)
          return
        }
        io.stdout(`#${ticket.id} ${ticket.title}`)
        return
      }
      if (sub === 'show') {
        const id = yield* requiredInt(rest[0], 'id', 1)
        const ticket = yield* cliGuard(() => hub.ticket(id))
        if (!ticket) return yield* cliFail(`ticket #${id} not found`)
        const comments = yield* cliGuard(() => hub.comments(id))
        if (flags.bools.has('json')) {
          printJson(io, { ticket, comments })
          return
        }
        io.stdout(`#${ticket.id} [${ticket.status}] ${ticket.title}`)
        io.stdout(`priority: ${ticket.priority} labels: ${ticket.labels.join(', ')}`)
        io.stdout(`claimed_by: ${ticket.claimed_by ?? '-'} checkout: ${ticket.checkout_id ?? '-'}`)
        io.stdout(`deps: ${ticket.deps.map((dep) => `#${dep}`).join(' ')}`)
        if (ticket.body) io.stdout(ticket.body)
        if (ticket.acceptance) io.stdout(`acceptance: ${ticket.acceptance}`)
        for (const comment of comments) {
          io.stdout(`- ${comment.author}: ${comment.body}`)
        }
        return
      }
      if (sub === 'update') {
        const id = yield* requiredInt(rest[0], 'id', 1)
        const patch: TicketPatch = {}
        if (hasFlag(flags, 'title')) patch.title = flag(flags, 'title') ?? ''
        if (hasFlag(flags, 'body')) patch.body = flag(flags, 'body') ?? ''
        if (hasFlag(flags, 'acceptance')) patch.acceptance = flag(flags, 'acceptance') ?? ''
        const priority = yield* optionalInt(flag(flags, 'priority'), 'priority')
        if (priority !== undefined) patch.priority = priority
        if (hasFlag(flags, 'labels')) {
          patch.labels = (flag(flags, 'labels') ?? '')
            .split(',')
            .map((item) => item.trim())
            .filter((item) => item.length > 0)
        }
        const status = flag(flags, 'status')
        if (status !== undefined) {
          if (!['open', 'claimed', 'review', 'done', 'dropped'].includes(status)) {
            return yield* cliFail(`unknown ticket status: ${status}`, 2)
          }
          patch.status = status as TicketPatch['status']
        }
        if (Object.keys(patch).length === 0) return yield* cliFail('ticket update requires a field to change')
        const ticket = yield* cliGuard(() => hub.updateTicket(id, patch, 'human'))
        if (flags.bools.has('json')) {
          printJson(io, ticket)
          return
        }
        io.stdout(`#${ticket.id} [${ticket.status}] ${ticket.title}`)
        return
      }
      if (sub === 'claim') {
        const id = yield* requiredInt(rest[0], 'id', 1)
        const worker = flag(flags, 'worker') ?? 'human'
        const checkout = flag(flags, 'checkout')
        const ticket = yield* cliGuard(() => hub.claimTicket(id, worker, checkout))
        if (flags.bools.has('json')) {
          printJson(io, ticket)
          return
        }
        io.stdout(`claimed #${ticket.id} by ${ticket.claimed_by ?? worker}`)
        return
      }
      if (sub === 'comment') {
        const id = yield* requiredInt(rest[0], 'id', 1)
        const body = flag(flags, 'body') ?? rest.slice(1).join(' ')
        if (!body.trim()) return yield* cliFail('ticket comment requires a body')
        const author = flag(flags, 'author') ?? 'human'
        const comment = yield* cliGuard(() => hub.commentTicket(id, body, author))
        if (flags.bools.has('json')) {
          printJson(io, comment)
          return
        }
        io.stdout(`commented on #${comment.ticket_id} (${comment.id})`)
        return
      }
      if (sub === 'deps') {
        const id = yield* requiredInt(rest[0], 'id', 1)
        const action = rest[1]
        const dep = yield* requiredInt(rest[2], 'dep', 2)
        if (action === 'add') {
          yield* cliGuard(() => hub.addDependency(id, dep))
        } else if (action === 'remove') {
          yield* cliGuard(() => hub.removeDependency(id, dep))
        } else {
          return yield* cliFail('ticket deps requires add|remove DEP')
        }
        const ticket = yield* cliGuard(() => hub.ticket(id))
        if (flags.bools.has('json')) {
          printJson(io, ticket)
          return
        }
        io.stdout(`#${id} deps: ${(ticket?.deps ?? []).map((item) => `#${item}`).join(' ')}`)
        return
      }
      return yield* cliFail(`unknown ticket subcommand: ${sub}`)
    }),
  )
}

function pageCommand(flags: ParsedArgs, io: CliIO, root: string): Effect.Effect<void, CliError> {
  const parts = flags.positionals.slice(1)
  const sub = parts[0] ?? 'list'
  const rest = parts.slice(1)
  return withHub(
    root,
    Effect.gen(function* () {
      const hub = yield* HubService
      if (sub === 'list') {
        const pages = yield* cliGuard(() => hub.pages())
        if (flags.bools.has('json')) {
          printJson(io, pages)
          return
        }
        for (const page of pages) io.stdout(`${page.slug} (${page.kind}, rev ${page.rev}) ${page.title}`)
        return
      }
      if (sub === 'show' || sub === 'read' || sub === 'get') {
        const slug = rest[0]
        if (!slug) return yield* cliFail('page show requires a slug')
        const page = yield* cliGuard(() => hub.page(slug))
        if (!page) return yield* cliFail(`page ${slug} not found`)
        if (flags.bools.has('json')) {
          printJson(io, page)
          return
        }
        io.stdout(`# ${page.title} [[${page.slug}]] rev ${page.rev}`)
        io.stdout(page.body)
        return
      }
      if (sub === 'write' || sub === 'set') {
        const slug = rest[0]
        if (!slug) return yield* cliFail('page write requires a slug')
        let body: string
        if (hasFlag(flags, 'file')) {
          const file = flag(flags, 'file') ?? ''
          if (file === '-') {
            body = yield* cliGuardPromise(() => Bun.stdin.text())
          } else {
            body = yield* cliGuardPromise(() => Bun.file(resolvePath(io, file)).text())
          }
        } else if (hasFlag(flags, 'body')) {
          body = flag(flags, 'body') ?? ''
        } else {
          body = rest.slice(1).join(' ')
          if (body.length === 0) return yield* cliFail('page write requires a body (positional, --body, or --file)')
        }
        const input: PageInput = {
          slug,
          body,
          author: flag(flags, 'author') ?? 'human',
          summary: flag(flags, 'summary') ?? '',
        }
        const title = flag(flags, 'title')
        if (title !== undefined) input.title = title
        const kind = flag(flags, 'kind')
        if (kind !== undefined) {
          if (!(PAGE_KINDS as readonly string[]).includes(kind)) {
            return yield* cliFail(`unknown page kind: ${kind}`, 2)
          }
          input.kind = kind as PageInput['kind']
        }
        const pinned = yield* optionalInt(flag(flags, 'pinned'), 'pinned')
        if (pinned !== undefined) input.pinned = pinned
        const expectedRev = yield* optionalInt(flag(flags, 'expected-rev'), 'expected-rev')
        if (expectedRev !== undefined) input.expected_rev = expectedRev
        const page = yield* cliGuard(() => hub.writePage(input))
        if (flags.bools.has('json')) {
          printJson(io, page)
          return
        }
        io.stdout(`wrote [[${page.slug}]] rev ${page.rev}`)
        return
      }
      if (sub === 'revisions') {
        const slug = rest[0]
        if (!slug) return yield* cliFail('page revisions requires a slug')
        const revisions = yield* cliGuard(() => hub.revisions(slug))
        if (flags.bools.has('json')) {
          printJson(io, revisions)
          return
        }
        for (const revision of revisions) {
          io.stdout(`rev ${revision.rev} ${revision.author} ${revision.summary}`)
        }
        return
      }
      return yield* cliFail(`unknown page subcommand: ${sub}`)
    }),
  )
}

function boardCommand(flags: ParsedArgs, io: CliIO, root: string): Effect.Effect<void, CliError> {
  const parts = flags.positionals.slice(1)
  const sub = parts[0] ?? 'list'
  const rest = parts.slice(1)
  return withHub(
    root,
    Effect.gen(function* () {
      const hub = yield* HubService
      const post = (channelInput: string, body: string): Effect.Effect<void, CliError> =>
        Effect.gen(function* () {
          if (!body.trim()) return yield* cliFail('board post requires a body')
          const channel = channelInput.startsWith('#') ? channelInput : `#${channelInput}`
          const from = flag(flags, 'from') ?? 'human'
          const kindRaw = flag(flags, 'kind') ?? 'msg'
          if (!MESSAGE_KINDS.includes(kindRaw as AgentMessage['kind'])) {
            return yield* cliFail(`unknown message kind: ${kindRaw}`, 2)
          }
          const message = yield* cliGuard(() =>
            hub.sendMessage(from, channel, body, kindRaw as AgentMessage['kind']),
          )
          if (flags.bools.has('json')) {
            printJson(io, message)
            return
          }
          io.stdout(`${message.from_ws} -> ${message.to_target}: ${message.body}`)
        })

      if (sub === 'post') {
        const channel = rest[0]
        if (!channel) return yield* cliFail('board post requires a channel')
        const body = flag(flags, 'body') ?? rest.slice(1).join(' ')
        return yield* post(channel, body)
      }
      if (sub === 'read' || sub === 'list') {
        const channelInput = rest[0] ?? flag(flags, 'channel')
        const channel = channelInput && !channelInput.startsWith('#') ? `#${channelInput}` : channelInput
        const messages = yield* cliGuard(() => hub.messages(channel))
        if (flags.bools.has('json')) {
          printJson(io, messages)
          return
        }
        for (const message of messages) {
          io.stdout(`#${message.id} ${message.from_ws} -> ${message.to_target}: ${message.body}`)
        }
        return
      }
      if (sub.startsWith('#')) {
        if (rest.length > 0 || hasFlag(flags, 'body')) {
          const body = flag(flags, 'body') ?? rest.join(' ')
          return yield* post(sub, body)
        }
        const messages = yield* cliGuard(() => hub.messages(sub))
        if (flags.bools.has('json')) {
          printJson(io, messages)
          return
        }
        for (const message of messages) {
          io.stdout(`#${message.id} ${message.from_ws} -> ${message.to_target}: ${message.body}`)
        }
        return
      }
      const channelInput = flag(flags, 'channel')
      const channel = channelInput && !channelInput.startsWith('#') ? `#${channelInput}` : channelInput
      const messages = yield* cliGuard(() => hub.messages(channel))
      if (flags.bools.has('json')) {
        printJson(io, messages)
        return
      }
      for (const message of messages) {
        io.stdout(`#${message.id} ${message.from_ws} -> ${message.to_target}: ${message.body}`)
      }
    }),
  )
}

function timelineCommand(flags: ParsedArgs, io: CliIO, root: string): Effect.Effect<void, CliError> {
  return withHub(
    root,
    Effect.gen(function* () {
      const hub = yield* HubService
      const limit = yield* optionalInt(flag(flags, 'limit'), 'limit')
      yield* cliGuardPromise(() => syncHistory(hub))
      const events = yield* cliGuard(() => hub.timeline(limit ?? 50))
      if (flags.bools.has('json')) {
        printJson(io, events)
        return
      }
      for (const event of events) {
        io.stdout(`${new Date(event.ts).toISOString()} ${event.kind} ${event.actor} ${event.ref_id} ${event.summary}`)
      }
    }),
  )
}

async function checkHealth(io: CliIO, url: string, root: string): Promise<boolean> {
  let data: unknown
  try {
    const response = await io.fetch(`${url}/api/health`, { signal: AbortSignal.timeout(800) })
    if (!response.ok) return false
    data = await response.json()
  } catch {
    return false
  }
  if (!data || typeof data !== 'object' || !('ok' in data) || data.ok !== true) return false
  if (!('root' in data) || data.root !== root) {
    throw new Error(`A different project is running at ${url}; select a different port with --port`)
  }
  return true
}

function spawnCommand(flags: ParsedArgs, io: CliIO, root: string): Effect.Effect<void, CliError> {
  return Effect.gen(function* () {
    const driverRaw = flag(flags, 'driver')
    if (!driverRaw) {
      return yield* cliFail('spawn requires --driver <omp-rpc|omp-rpc-ui|acp|pty>', 2)
    }
    if (!(DRIVERS as readonly string[]).includes(driverRaw)) {
      return yield* cliFail(`unknown driver: ${driverRaw}`, 2)
    }
    const driver = driverRaw as Driver
    const port = (yield* optionalInt(flag(flags, 'port') ?? io.env.CAIRN_PORT, 'port')) ?? 7750
    const envUrl = io.env.CAIRN_URL
    const url = (envUrl ?? `http://127.0.0.1:${port}`).replace(/\/+$/, '')

    const body: Record<string, unknown> = { driver }
    const ticketId = yield* optionalInt(flag(flags, 'ticket'), 'ticket')
    if (ticketId !== undefined) body.ticket_id = ticketId
    const loopPort = flag(flags, 'port') ?? io.env.CAIRN_PORT
    const parsedPort = (() => {
      if (loopPort !== undefined) return Number(loopPort)
      try {
        return Number(new URL(url).port) || 7750
      } catch {
        return 7750
      }
    })()
    const cmd = flag(flags, 'cmd')
    if (cmd !== undefined) body.cmd = cmd
    const prompt =
      flag(flags, 'prompt') ??
      (flags.positionals.length > 1 ? flags.positionals.slice(1).join(' ') : undefined)
    if (prompt !== undefined) body.prompt = prompt
    const backend = flag(flags, 'backend')
    if (backend !== undefined) {
      if (!(BACKENDS as readonly string[]).includes(backend)) {
        return yield* cliFail(`unknown backend: ${backend}`, 2)
      }
      body.backend = backend
    }
    const workstream = flag(flags, 'workstream')
    if (workstream !== undefined) body.workstream_id = workstream
    const role = flag(flags, 'role')
    if (role !== undefined) {
      if (!(ROLES as readonly string[]).includes(role)) return yield* cliFail(`unknown role: ${role}`, 2)
      body.role = role
    }

    let healthy = yield* cliGuardPromise(() => checkHealth(io, url, root))
    if (!healthy) {
      let startPort = parsedPort
      let startHost = '127.0.0.1'
      try {
        const parsed = new URL(url)
        if (parsed.port) startPort = Number(parsed.port)
        if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]') {
          startHost = parsed.hostname.replace(/^\[|\]$/g, '')
        }
      } catch {
        // default localhost
      }
      io.startBackground({ root, port: startPort, host: startHost })
      for (let attempt = 0; attempt < 60; attempt++) {
        if (attempt > 0) yield* Effect.promise(() => io.sleep(100))
        healthy = yield* cliGuardPromise(() => checkHealth(io, url, root))
        if (healthy) break
      }
      if (!healthy) return yield* cliFail(`failed to start cairn ui at ${url}`)
    }

    const response = yield* cliGuardPromise(async () => {
      const res = await io.fetch(`${url}/api/spawn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const text = await res.text()
      let parsed: unknown
      try {
        parsed = text ? JSON.parse(text) : null
      } catch {
        parsed = null
      }
      if (!res.ok) {
        const message =
          parsed !== null && typeof parsed === 'object' && 'error' in parsed && typeof parsed.error === 'string'
            ? parsed.error
            : `cairn ui returned ${res.status}`
        throw new Error(message)
      }
      return parsed
    })
    const workstreamResult = yield* cliGuard(() => Schema.decodeUnknownSync(WorkstreamSchema)(response))
    if (flags.bools.has('json')) {
      printJson(io, workstreamResult)
      return
    }
    const ticketText = workstreamResult.ticket_id !== null ? ` for ticket #${workstreamResult.ticket_id}` : ''
    io.stdout(`spawned ${workstreamResult.id}${ticketText} (${workstreamResult.backend}) at ${workstreamResult.path}`)
  })
}

function uiCommand(flags: ParsedArgs, io: CliIO, root: string): Effect.Effect<void, CliError> {
  return Effect.gen(function* () {
    const port = (yield* optionalInt(flag(flags, 'port') ?? io.env.CAIRN_PORT, 'port')) ?? 7750
    const host = flag(flags, 'host') ?? '127.0.0.1'
    const handle: ServerHandle = yield* Effect.acquireRelease(
      cliGuardPromise(() => io.startServer({ root, port, host })),
      (server) =>
        Effect.promise(async () => {
          try {
            await server.stop()
          } catch {
            // ignore shutdown errors
          }
        }),
    )
    io.stdout(`cairn ui ${handle.url}`)
    yield* Effect.never
  }).pipe(Effect.scoped)
}

function mcpCommand(flags: ParsedArgs, io: CliIO, root: string): Effect.Effect<void, CliError> {
  return Effect.gen(function* () {
    const uiUrl = (flag(flags, 'url') ?? io.env.CAIRN_URL ?? 'http://127.0.0.1:7750').replace(/\/+$/, '')
    const roleRaw = flag(flags, 'role') ?? io.env.CAIRN_ROLE ?? 'director'
    const role: Role = roleRaw === 'worker' ? 'worker' : 'director'
    const workstreamId = flag(flags, 'workstream') ?? io.env.CAIRN_WORKSTREAM_ID
    if (flags.bools.has('http')) {
      const port = (yield* optionalInt(flag(flags, 'port'), 'port')) ?? 7751
      const host = flag(flags, 'host') ?? '127.0.0.1'
      const handle = yield* Effect.acquireRelease(
        cliGuardPromise(() => startMcpHttpServer({ root, url: uiUrl, role, workstreamId, port, host })),
        (server) =>
          Effect.promise(async () => {
            try {
              await server.stop()
            } catch {
              // ignore shutdown errors
            }
          }),
      )
      io.stdout(`cairn mcp ${handle.url}`)
      yield* Effect.never
      return
    }
    yield* cliGuardPromise(() => runStdioServer({ root, url: uiUrl, role, workstreamId }))
  }).pipe(Effect.scoped)
}

function hookCliCommand(flags: ParsedArgs, io: CliIO, root: string): Effect.Effect<void, CliError> {
  const args = flags.positionals.slice(1)
  return withHub(
    root,
    Effect.gen(function* () {
      const hub = yield* HubService
      const result = yield* cliGuardPromise(() => hookCommand(hub, args))
      printJson(io, result ?? null)
    }),
  )
}

function makeCliProgram(argv: string[], io: CliIO): Effect.Effect<void, CliError> {
  return Effect.gen(function* () {
    const flags = yield* cliGuard(() => parseArgs(argv), 2)
    const command = flags.positionals[0]
    const root = rootFrom(flags, io)
    if (!command || command === 'help' || flags.bools.has('help')) {
      io.stdout(HELP.trimEnd())
      return
    }
    if (command === 'version' || command === '--version') {
      io.stdout('cairn 0.1.0')
      return
    }
    if (command === 'init') {
      yield* withHub(
        root,
        Effect.gen(function* () {
          const hub = yield* HubService
          yield* cliGuard(() => hub.state())
          io.stdout(`initialized cairn project at ${hub.root}`)
        }),
      )
      return
    }
    if (command === 'ui') {
      yield* uiCommand(flags, io, root)
      return
    }
    if (command === 'spawn') {
      yield* spawnCommand(flags, io, root)
      return
    }
    if (command === 'ticket') {
      yield* ticketCommand(flags, io, root)
      return
    }
    if (command === 'page') {
      yield* pageCommand(flags, io, root)
      return
    }
    if (command === 'board') {
      yield* boardCommand(flags, io, root)
      return
    }
    if (command === 'timeline') {
      yield* timelineCommand(flags, io, root)
      return
    }
    if (command === 'export') {
      const directory = flags.positionals[1] ?? flag(flags, 'dir')
      if (!directory) return yield* cliFail('export requires a directory')
      const target = resolvePath(io, directory)
      yield* withHub(
        root,
        Effect.gen(function* () {
          const hub = yield* HubService
          yield* cliGuardPromise(() => exportProject(hub, target))
          io.stdout(`exported to ${target}`)
        }),
      )
      return
    }
    if (command === 'hook') {
      yield* hookCliCommand(flags, io, root)
      return
    }
    if (command === 'mcp') {
      yield* mcpCommand(flags, io, root)
      return
    }
    return yield* cliFail(`unknown command: ${command}\n\n${HELP.trimEnd()}`, 2)
  })
}

export async function runCli(argv: string[], overrides: Partial<CliIO> = {}): Promise<number> {
  const io: CliIO = { ...defaultIO, ...overrides }
  const exit = await Effect.runPromiseExit(makeCliProgram(argv, io))
  if (Exit.isSuccess(exit)) return 0
  const failure = Cause.squash(exit.cause)
  if (failure instanceof CliError) {
    io.stderr(failure.message)
    return failure.exitCode
  }
  io.stderr(errorMessage(failure))
  return 1
}

if (import.meta.main) {
  const program = makeCliProgram(process.argv.slice(2), defaultIO).pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        const failure = Cause.squash(cause)
        const error =
          failure instanceof CliError
            ? failure
            : new CliError({ message: errorMessage(failure), exitCode: 1 })
        defaultIO.stderr(error.message)
        process.exitCode = error.exitCode
      }),
    ),
  )
  BunRuntime.runMain(program, { disableErrorReporting: true })
}
