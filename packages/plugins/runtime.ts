import { Effect } from 'effect'
import { Host, HostFailure, Runtime, type Json } from 'psychoscript'
import { z } from 'zod'
import type { Hub } from '../core'
import type {
  AgentMessage,
  PageInput,
  TicketInput,
  TicketPatch,
} from '../shared'
import { diff } from '../vcs'
import { attachAsset } from '../wiki'
import { PluginSandboxError } from './errors'
import { awaitSignal } from './signals'

export const DEFAULT_PLUGIN_LIMITS = {
  timeoutMs: 2_000,
  maxOutputBytes: 256 * 1024,
  maxValueDepth: 64,
} as const

export interface PluginRuntimeOptions {
  readonly limits?: {
    readonly timeoutMs?: number
    readonly maxOutputBytes?: number
    readonly maxValueDepth?: number
  }
  readonly onWait?: (signalName: string) => void
}

type HostCallable = Host.Fn | Host.DurableFn | HostFailure

interface Capability {
  readonly handler: (args: ReadonlyArray<unknown>) => unknown
  readonly mode?: 'sync' | 'async'
  readonly idempotent?: boolean | ((args: ReadonlyArray<unknown>) => boolean)
}

const PageKindSchema = z.enum(['markdown', 'artboard', 'html_widget', 'diagram'])
const TicketStatusSchema = z.enum(['open', 'claimed', 'review', 'done', 'dropped'])
const TicketCreateSchema = z.object({
  title: z.string().min(1),
  body: z.string().optional(),
  priority: z.number().int().min(0).max(3).optional(),
  labels: z.array(z.string()).optional(),
  acceptance: z.string().optional(),
  deps: z.array(z.number().int().positive()).optional(),
})
const TicketPatchSchema = z.object({
  title: z.string().min(1).optional(),
  body: z.string().optional(),
  status: TicketStatusSchema.optional(),
  priority: z.number().int().min(0).max(3).optional(),
  labels: z.array(z.string()).optional(),
  acceptance: z.string().optional(),
})
const PageInputSchema = z.object({
  slug: z.string().min(1),
  body: z.string(),
  title: z.string().optional(),
  kind: PageKindSchema.optional(),
  pinned: z.number().int().min(0).max(1).optional(),
  author: z.string().optional(),
  summary: z.string().optional(),
  expected_rev: z.number().int().min(0).optional(),
})
const MessageKindSchema = z.enum(['msg', 'handoff', 'blocker', 'artifact'])

function parseOrFail<T>(schema: z.ZodType<T>, value: unknown, field: string): T {
  const result = schema.safeParse(value)
  if (!result.success) throw Host.fail('InvalidArgs', `${field}: ${result.error.message}`)
  return result.data
}

function idArg(value: unknown, field = 'id'): number {
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^\d+$/.test(value.trim())
      ? Number(value.trim())
      : Number.NaN
  if (!Number.isSafeInteger(numeric) || numeric <= 0) {
    throw Host.fail('InvalidArgs', `${field} must be a positive integer`)
  }
  return numeric
}

function textArg(value: unknown, field: string): string {
  if (typeof value !== 'string') throw Host.fail('InvalidArgs', `${field} must be a string`)
  return value
}

function optionalTextArg(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  return textArg(value, field)
}

function bytesArg(value: unknown, field = 'bytes'): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  throw Host.fail('InvalidArgs', `${field} must be a Uint8Array`)
}

function toHostFailure(error: unknown): unknown {
  if (error instanceof HostFailure) return error
  return Host.fail('CairnError', error instanceof Error ? error.message : String(error))
}

function capabilityTable(hub: Hub, actor: string): Record<string, Record<string, Capability>> {
  return {
    tickets: {
      list: { handler: () => hub.tickets() },
      ready: { handler: () => hub.readyTickets() },
      get: { handler: ([id]) => hub.ticket(idArg(id)) },
      create: {
        handler: ([input]) => {
          const ticket: TicketInput = parseOrFail(TicketCreateSchema, input, 'ticket')
          return hub.createTicket(ticket, actor)
        },
      },
      update: {
        handler: ([id, patch]) => {
          const changes: TicketPatch = parseOrFail(TicketPatchSchema, patch, 'patch')
          return hub.updateTicket(idArg(id), changes, actor)
        },
      },
      claim: {
        handler: ([id, checkout]) =>
          hub.claimTicket(idArg(id), actor, optionalTextArg(checkout, 'checkout')),
      },
      comment: {
        handler: ([id, body]) => hub.commentTicket(idArg(id), textArg(body, 'body'), actor),
      },
      comments: { handler: ([id]) => hub.comments(idArg(id)) },
      addDep: {
        handler: ([id, dependency]) => {
          hub.addDependency(idArg(id), idArg(dependency, 'depends_on'))
          return null
        },
      },
      removeDep: {
        handler: ([id, dependency]) => {
          hub.removeDependency(idArg(id), idArg(dependency, 'depends_on'))
          return null
        },
      },
    },
    pages: {
      list: { handler: () => hub.pages() },
      get: { handler: ([slug]) => hub.page(textArg(slug, 'slug')) },
      write: {
        handler: ([input]) => {
          const parsed = parseOrFail(PageInputSchema, input, 'page')
          const pageInput: PageInput = { ...parsed, author: actor }
          return hub.writePage(pageInput)
        },
      },
      revisions: { handler: ([slug]) => hub.revisions(textArg(slug, 'slug')) },
    },
    timeline: {
      list: {
        handler: ([limit]) => {
          if (limit === undefined || limit === null) return hub.timeline()
          const numeric = typeof limit === 'number' ? limit : Number(limit)
          if (!Number.isSafeInteger(numeric) || numeric <= 0) {
            throw Host.fail('InvalidArgs', 'limit must be a positive integer')
          }
          return hub.timeline(numeric)
        },
      },
      recent: {
        handler: ([limit]) => {
          if (limit === undefined || limit === null) return hub.timeline()
          const numeric = typeof limit === 'number' ? limit : Number(limit)
          if (!Number.isSafeInteger(numeric) || numeric <= 0) {
            throw Host.fail('InvalidArgs', 'limit must be a positive integer')
          }
          return hub.timeline(numeric)
        },
      },
      log: {
        handler: ([kind, ref, summary, payload]) =>
          hub.log(
            textArg(kind, 'kind'),
            actor,
            textArg(ref, 'ref'),
            textArg(summary, 'summary'),
            payload,
          ),
      },
    },
    assets: {
      list: { handler: () => hub.assets() },
      get: { handler: ([id]) => hub.asset(textArg(id, 'asset id')) },
      attach: {
        mode: 'async',
        idempotent: true,
        handler: async ([filename, bytes]) =>
          attachAsset(
            hub,
            textArg(filename, 'filename'),
            bytesArg(bytes),
            actor,
          ),
      },
    },
    vcs: {
      list: { handler: () => hub.workstreams() },
      get: { handler: ([id]) => hub.workstream(textArg(id, 'workstream id')) },
      diff: {
        mode: 'async',
        idempotent: true,
        handler: async ([id]) => {
          const workstream = hub.workstream(textArg(id, 'workstream id'))
          if (workstream === null) throw Host.fail('NotFound', `No workstream ${String(id)}`)
          return diff(workstream)
        },
      },
    },
    messages: {
      list: { handler: ([target]) => hub.messages(optionalTextArg(target, 'target')) },
      send: {
        handler: ([to, body, kind]) => {
          const parsedKind: AgentMessage['kind'] | undefined =
            kind === undefined || kind === null
              ? undefined
              : parseOrFail(MessageKindSchema, kind, 'kind')
          return hub.sendMessage(actor, textArg(to, 'to'), textArg(body, 'body'), parsedKind)
        },
      },
      ack: {
        handler: ([id]) => {
          hub.ack(idArg(id), actor)
          return null
        },
      },
    },
    project: {
      state: { handler: () => hub.state() },
      search: { handler: ([query]) => hub.search(textArg(query, 'query')) },
      backlinks: { handler: ([ref]) => hub.backlinks(textArg(ref, 'ref')) },
      canvas: { handler: ([id]) => hub.canvas(optionalTextArg(id, 'canvas id')) },
    },
  }
}

function buildDurableNamespace(hub: Hub, options: PluginRuntimeOptions) {
  const waitFor = Host.durableFn({
    start: (args): { name: string } => ({ name: textArg(args[0], 'signal name') }),
    wait: (data, call) => {
      const name = typeof data === 'object' && data !== null && 'name' in data
        ? textArg(data.name, 'signal name')
        : ''
      if (name.length === 0) throw Host.fail('InvalidArgs', 'signal name must be a non-empty string')
      return awaitSignal(hub, name, call.signal, options.onWait)
    },
    cancel: () => undefined,
  })
  return waitFor
}

function createNamespace(hub: Hub, actor: string, options: PluginRuntimeOptions) {
  const table = capabilityTable(hub, actor)
  const waitFor = buildDurableNamespace(hub, options)
  const groups = [...Object.keys(table), 'durable']

  const keys = (path: ReadonlyArray<string>): ReadonlyArray<string> => {
    if (path.length === 0) return groups
    if (path.length === 1) {
      if (path[0] === 'durable') return ['waitFor']
      const group = table[path[0]!]
      return group === undefined ? [] : Object.keys(group)
    }
    return []
  }

  const wrap = (capability: Capability): HostCallable => {
    const call = (args: ReadonlyArray<unknown>): unknown => {
      try {
        const result = capability.handler(args)
        if (result instanceof Promise) {
          return result.catch((error: unknown) => {
            throw toHostFailure(error)
          })
        }
        return result
      } catch (error) {
        throw toHostFailure(error)
      }
    }
    if (capability.mode === 'async') {
      return Host.fn(call, {
        type: 'async',
        idempotent: capability.idempotent ?? false,
      })
    }
    return Host.fn(call)
  }

  const resolve = (path: ReadonlyArray<string>): HostCallable => {
    if (path.length === 2) {
      if (path[0] === 'durable' && path[1] === 'waitFor') return waitFor
      const group = table[path[0]!]
      const capability = group?.[path[1]!]
      if (capability !== undefined) return wrap(capability)
    }
    const suggestions = path.length > 0
      ? keys(path.slice(0, -1)).map((key) => `cairn.${[...path.slice(0, -1), key].join('.')}`)
      : []
    return Host.missing(`cairn.${path.join('.')} is not available`, suggestions)
  }

  return Host.namespace({ keys, resolve })
}

export function createRuntime(
  hub: Hub,
  actor = 'agent:plugin',
  options: PluginRuntimeOptions = {},
): Runtime {
  const limits = options.limits === undefined
    ? DEFAULT_PLUGIN_LIMITS
    : {
        timeoutMs: options.limits.timeoutMs ?? DEFAULT_PLUGIN_LIMITS.timeoutMs,
        maxOutputBytes: options.limits.maxOutputBytes ?? DEFAULT_PLUGIN_LIMITS.maxOutputBytes,
        maxValueDepth: options.limits.maxValueDepth ?? DEFAULT_PLUGIN_LIMITS.maxValueDepth,
      }
  return Runtime.make({
    globals: () => ({
      cairn: createNamespace(hub, actor, options),
    }),
    limits,
    translate: { functions: 'drop', promises: 'await' },
  })
}

/**
 * Runs a Psychoscript program in the confined interpreter with only the
 * `cairn` capability namespace exposed. No ambient fs, network, process,
 * timers or dynamic code exist in the sandbox.
 */
export async function evaluate(hub: Hub, script: string, actor = 'agent:plugin'): Promise<unknown> {
  const effect = Effect.gen(function* () {
    const runtime = createRuntime(hub, actor)
    const result = yield* Effect.tryPromise({
      try: () => runtime.execute(script),
      catch: (cause) =>
        new PluginSandboxError({
          message: `sandbox execution failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          kind: 'SandboxFailure',
          cause,
        }),
    })
    if (!result.ok) {
      return yield* Effect.fail(
        new PluginSandboxError({
          message: result.error.message,
          kind: result.error.kind,
          location: result.error.location,
        }),
      )
    }
    return result.value as unknown
  })
  return Effect.runPromise(effect)
}

export function normalizeBindingValue(value: unknown): Json {
  if (value === undefined) return null
  try {
    return JSON.parse(JSON.stringify(value)) as Json
  } catch {
    return null
  }
}
