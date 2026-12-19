import { Effect, FileSystem, Path } from 'effect'
import { fromBytes, toBytes, type Json, type Snapshot } from 'psychoscript'
import { z } from 'zod'
import type { Hub } from '../core'
import { HookNotFoundError, PluginIOError, PluginInputError, PluginSandboxError } from './errors'
import { runPluginEffect } from './platform'
import { createRuntime, normalizeBindingValue } from './runtime'

export interface PluginHook {
  readonly id: string
  readonly event: string
  readonly script: string
  readonly actor: string
  readonly enabled: boolean
  readonly created_at: number
  readonly updated_at: number
}

export interface PluginHookInput {
  readonly id: string
  readonly event: string
  readonly script: string
  readonly actor?: string
  readonly enabled?: boolean
}

export interface HookRunResult {
  readonly hook: string
  readonly event: string
  readonly status: 'completed' | 'suspended' | 'skipped' | 'failed'
  readonly value?: unknown
  readonly error?: { readonly kind: string; readonly message: string }
  readonly bytes?: Uint8Array
}

const HookIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
const HookInputSchema = z.object({
  id: HookIdSchema,
  event: z.string().min(1),
  script: z.string().min(1),
  actor: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
})
const HookFileSchema: z.ZodType<PluginHook> = z.object({
  id: HookIdSchema,
  event: z.string().min(1),
  script: z.string().min(1),
  actor: z.string().min(1),
  enabled: z.boolean(),
  created_at: z.number(),
  updated_at: z.number(),
})
interface PendingMeta {
  readonly hook_id: string
  readonly event: string
  readonly payload: unknown
  readonly actor: string
  readonly saved_at: number
}
const PendingSchema: z.ZodType<PendingMeta> = z.object({
  hook_id: z.string(),
  event: z.string(),
  payload: z.unknown(),
  actor: z.string(),
  saved_at: z.number(),
})

function hooksDirectory(path: Path.Path, hub: Hub): string {
  return path.join(hub.root, '.cairn', 'plugins', 'hooks')
}

function hookPaths(path: Path.Path, hub: Hub, id: string) {
  const directory = hooksDirectory(path, hub)
  return {
    directory,
    definition: path.join(directory, `${id}.json`),
    state: path.join(directory, `${id}.state`),
    pending: path.join(directory, `${id}.pending.json`),
  }
}

function mapIo<A, E>(operation: string, target: string, effect: Effect.Effect<A, E>) {
  return Effect.mapError(effect, (cause) => {
    const detail = cause instanceof Error ? cause.message : String(cause)
    return new PluginIOError({
      message: `${operation} failed for ${target}: ${detail}`,
      operation,
      path: target,
      cause,
    })
  })
}

function parseJsonText(raw: string, target: string): Effect.Effect<unknown, PluginIOError> {
  return Effect.sync((): { ok: true; value: unknown } | { ok: false; message: string } => {
    try {
      return { ok: true, value: JSON.parse(raw) }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }).pipe(
    Effect.flatMap((parsed) =>
      parsed.ok
        ? Effect.succeed(parsed.value)
        : Effect.fail(
            new PluginIOError({
              message: `Invalid JSON in ${target}: ${parsed.message}`,
              operation: 'parse',
              path: target,
            }),
          ),
    ),
  )
}

function writeAtomic(
  fs: FileSystem.FileSystem,
  target: string,
  data: string | Uint8Array,
): Effect.Effect<void, PluginIOError> {
  return Effect.gen(function* () {
    const temporary = `${target}.tmp-${crypto.randomUUID()}`
    if (typeof data === 'string') {
      yield* mapIo('write', temporary, fs.writeFileString(temporary, data))
    } else {
      yield* mapIo('write', temporary, fs.writeFile(temporary, data))
    }
    yield* mapIo('write', target, fs.rename(temporary, target))
  })
}

function loadHookEffect(hub: Hub, id: string): Effect.Effect<PluginHook | null, PluginIOError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files = hookPaths(path, hub, id)
    const exists = yield* mapIo('loadHook', files.definition, fs.exists(files.definition))
    if (!exists) return null
    const raw = yield* mapIo('loadHook', files.definition, fs.readFileString(files.definition))
    const value = yield* parseJsonText(raw, files.definition)
    const checked = HookFileSchema.safeParse(value)
    if (!checked.success) {
      return yield* Effect.fail(
        new PluginIOError({
          message: `Invalid hook definition ${files.definition}: ${checked.error.message}`,
          operation: 'loadHook',
          path: files.definition,
        }),
      )
    }
    return checked.data
  })
}

function listHooksEffect(hub: Hub): Effect.Effect<PluginHook[], PluginIOError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = hooksDirectory(path, hub)
    const exists = yield* mapIo('listHooks', directory, fs.exists(directory))
    if (!exists) return []
    const names = yield* mapIo('listHooks', directory, fs.readDirectory(directory))
    const hooks: PluginHook[] = []
    for (const name of [...names].sort()) {
      if (!name.endsWith('.json') || name.endsWith('.pending.json')) continue
      const id = name.slice(0, -'.json'.length)
      if (!HookIdSchema.safeParse(id).success) continue
      const hook = yield* loadHookEffect(hub, id).pipe(Effect.orElseSucceed(() => null))
      if (hook !== null) hooks.push(hook)
    }
    return hooks
  })
}

function readStateBytesEffect(
  hub: Hub,
  id: string,
): Effect.Effect<Uint8Array | null, PluginIOError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const target = hookPaths(path, hub, id).state
    const exists = yield* mapIo('readHookState', target, fs.exists(target))
    if (!exists) return null
    return yield* mapIo('readHookState', target, fs.readFile(target))
  })
}

function readPendingEffect(
  hub: Hub,
  id: string,
): Effect.Effect<PendingMeta | null, PluginIOError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const target = hookPaths(path, hub, id).pending
    const exists = yield* mapIo('readHookPending', target, fs.exists(target))
    if (!exists) return null
    const raw = yield* mapIo('readHookPending', target, fs.readFileString(target))
    const value = yield* parseJsonText(raw, target)
    const checked = PendingSchema.safeParse(value)
    if (!checked.success) {
      return yield* Effect.fail(
        new PluginIOError({
          message: `Invalid hook pending state ${target}: ${checked.error.message}`,
          operation: 'readHookPending',
          path: target,
        }),
      )
    }
    return checked.data
  })
}

function persistStateEffect(
  hub: Hub,
  id: string,
  bytes: Uint8Array,
  pending: PendingMeta,
): Effect.Effect<void, PluginIOError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files = hookPaths(path, hub, id)
    yield* mapIo('persistHookState', files.directory, fs.makeDirectory(files.directory, { recursive: true }))
    yield* writeAtomic(fs, files.state, bytes)
    yield* writeAtomic(fs, files.pending, JSON.stringify(pending) + '\n')
  })
}

function clearStateEffect(
  hub: Hub,
  id: string,
): Effect.Effect<void, PluginIOError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files = hookPaths(path, hub, id)
    yield* mapIo('clearHookState', files.state, fs.remove(files.state, { force: true }))
    yield* mapIo('clearHookPending', files.pending, fs.remove(files.pending, { force: true }))
  })
}

export function serializeHookState(state: Snapshot): Uint8Array {
  return toBytes(state)
}

export function deserializeHookState(bytes: Uint8Array): Snapshot {
  // Psychoscript's own codec reads the snapshot envelope; runtime.resume validates the build.
  const snapshot: Snapshot = fromBytes(bytes) as Snapshot
  return snapshot
}

interface ProgramRunOutcome {
  readonly kind: 'completed' | 'suspended' | 'failed'
  readonly value?: unknown
  readonly bytes?: Uint8Array
  readonly error?: { readonly kind: string; readonly message: string }
}

async function executeHookProgram(
  hub: Hub,
  actor: string,
  source: { readonly script: string; readonly bindings: Readonly<Record<string, Json>> } | { readonly bytes: Uint8Array },
): Promise<ProgramRunOutcome> {
  const wait = Promise.withResolvers<void>()
  const runtime = createRuntime(hub, actor, { onWait: () => wait.resolve() })
  const program = 'bytes' in source
    ? runtime.resume(deserializeHookState(source.bytes))
    : runtime.program(source.script, { bindings: source.bindings })

  let settled = false
  let outcome: unknown
  let failure: unknown
  const tracked = program.run().then(
    (value) => {
      settled = true
      outcome = value
    },
    (error: unknown) => {
      settled = true
      failure = error
    },
  )

  await Promise.race([tracked, wait.promise])
  if (!settled) {
    const tick = Promise.withResolvers<void>()
    setTimeout(() => tick.resolve(), 0)
    await tick.promise
    if (!settled) {
      try {
        outcome = await program.suspend()
        settled = true
      } catch {
        // A non-suspendable host call was still active; let it finish normally.
      }
    }
  }
  if (!settled) await tracked
  if (failure !== undefined) {
    throw new PluginSandboxError({
      message: `hook execution failed: ${failure instanceof Error ? failure.message : String(failure)}`,
      kind: 'SandboxFailure',
      cause: failure,
    })
  }
  if (typeof outcome !== 'object' || outcome === null || !('ok' in outcome)) {
    throw new PluginSandboxError({ message: 'hook produced no outcome', kind: 'SandboxFailure' })
  }
  if ('state' in outcome) {
    // A Suspended outcome always carries a Snapshot; serializeHookState/toBytes encodes it.
    const state: Snapshot = outcome.state as Snapshot
    const bytes = serializeHookState(state)
    return { kind: 'suspended', bytes }
  }
  if (outcome.ok === false) {
    let kind = 'ExecutionFailure'
    let message = 'hook execution failed'
    if ('error' in outcome && typeof outcome.error === 'object' && outcome.error !== null) {
      const error = outcome.error
      if ('kind' in error && typeof error.kind === 'string') kind = error.kind
      if ('message' in error && typeof error.message === 'string') message = error.message
    }
    return { kind: 'failed', error: { kind, message } }
  }
  return { kind: 'completed', value: 'value' in outcome ? outcome.value : null }
}

function runHookInstance(
  hub: Hub,
  hook: PluginHook,
  event: string,
  payload: unknown,
  actor: string,
  resumeBytes?: Uint8Array,
): Effect.Effect<HookRunResult, PluginSandboxError | PluginIOError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const normalizedPayload = normalizeBindingValue(payload)
    const source = resumeBytes !== undefined
      ? { bytes: resumeBytes }
      : {
          script: hook.script,
          bindings: {
            event: { type: event, payload: normalizedPayload },
            eventType: event,
            payload: normalizedPayload,
            hook: { id: hook.id, event: hook.event },
          } satisfies Record<string, Json>,
        }
    const outcome = yield* Effect.tryPromise({
      try: () => executeHookProgram(hub, actor, source),
      catch: (cause) =>
        cause instanceof PluginSandboxError
          ? cause
          : new PluginSandboxError({
              message: `hook execution failed: ${cause instanceof Error ? cause.message : String(cause)}`,
              kind: 'SandboxFailure',
              cause,
            }),
    })
    if (outcome.kind === 'suspended' && outcome.bytes !== undefined) {
      yield* persistStateEffect(hub, hook.id, outcome.bytes, {
        hook_id: hook.id,
        event,
        payload: normalizedPayload,
        actor,
        saved_at: Date.now(),
      })
      return {
        hook: hook.id,
        event,
        status: 'suspended',
        bytes: outcome.bytes,
      } satisfies HookRunResult
    }
    yield* clearStateEffect(hub, hook.id)
    if (outcome.kind === 'failed') {
      return {
        hook: hook.id,
        event,
        status: 'failed',
        error: outcome.error,
      } satisfies HookRunResult
    }
    return {
      hook: hook.id,
      event,
      status: 'completed',
      value: outcome.value,
    } satisfies HookRunResult
  })
}

function resumeHookEffect(
  hub: Hub,
  hook: PluginHook,
): Effect.Effect<HookRunResult | null, PluginSandboxError | PluginIOError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const bytes = yield* readStateBytesEffect(hub, hook.id)
    if (bytes === null) return null
    const pending = yield* readPendingEffect(hub, hook.id)
    const event = pending?.event ?? hook.event
    const payload = pending?.payload ?? null
    const actor = pending?.actor ?? hook.actor
    try {
      deserializeHookState(bytes)
    } catch (cause) {
      return yield* Effect.fail(
        new PluginIOError({
          message: `Failed to decode hook snapshot for ${hook.id}: ${cause instanceof Error ? cause.message : String(cause)}`,
          operation: 'resumeHook',
          path: hookPaths(yield* Path.Path, hub, hook.id).state,
          cause,
        }),
      )
    }
    return yield* runHookInstance(hub, hook, event, payload, actor, bytes)
  })
}

export async function registerHook(hub: Hub, input: PluginHookInput): Promise<PluginHook> {
  const checked = HookInputSchema.safeParse(input)
  if (!checked.success) {
    throw new PluginInputError({ message: checked.error.message, field: 'hook' })
  }
  const program = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files = hookPaths(path, hub, checked.data.id)
    const existing = yield* loadHookEffect(hub, checked.data.id)
    const now = Date.now()
    const hook: PluginHook = {
      id: checked.data.id,
      event: checked.data.event,
      script: checked.data.script,
      actor: checked.data.actor ?? existing?.actor ?? 'agent:plugin',
      enabled: checked.data.enabled ?? existing?.enabled ?? true,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    }
    yield* mapIo('registerHook', files.directory, fs.makeDirectory(files.directory, { recursive: true }))
    yield* writeAtomic(fs, files.definition, JSON.stringify(hook, null, 2) + '\n')
    return hook
  })
  return runPluginEffect(program)
}

export async function getHook(hub: Hub, id: string): Promise<PluginHook | null> {
  const valid = HookIdSchema.safeParse(id)
  if (!valid.success) throw new PluginInputError({ message: 'invalid hook id', field: 'id' })
  return runPluginEffect(loadHookEffect(hub, id))
}

export async function listHooks(hub: Hub): Promise<PluginHook[]> {
  return runPluginEffect(listHooksEffect(hub))
}

export async function deleteHook(hub: Hub, id: string): Promise<boolean> {
  const valid = HookIdSchema.safeParse(id)
  if (!valid.success) throw new PluginInputError({ message: 'invalid hook id', field: 'id' })
  const program = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files = hookPaths(path, hub, id)
    const exists = yield* mapIo('deleteHook', files.definition, fs.exists(files.definition))
    yield* mapIo('deleteHook', files.definition, fs.remove(files.definition, { force: true }))
    yield* mapIo('deleteHook', files.state, fs.remove(files.state, { force: true }))
    yield* mapIo('deleteHook', files.pending, fs.remove(files.pending, { force: true }))
    return exists
  })
  return runPluginEffect(program)
}

export async function fireHook(
  hub: Hub,
  id: string,
  payload: unknown = null,
  actor = 'agent:plugin',
): Promise<HookRunResult> {
  const valid = HookIdSchema.safeParse(id)
  if (!valid.success) throw new PluginInputError({ message: 'invalid hook id', field: 'id' })
  const program = Effect.gen(function* () {
    const hook = yield* loadHookEffect(hub, id)
    if (hook === null) {
      return yield* Effect.fail(new HookNotFoundError({ message: `No hook ${id}`, hookId: id }))
    }
    if (!hook.enabled) {
      return { hook: hook.id, event: hook.event, status: 'skipped' } satisfies HookRunResult
    }
    return yield* runHookInstance(hub, hook, hook.event, payload, hook.actor || actor)
  })
  return runPluginEffect(program)
}

export async function fireHooks(
  hub: Hub,
  event: string,
  payload: unknown = null,
  actor = 'agent:plugin',
): Promise<HookRunResult[]> {
  const program = Effect.gen(function* () {
    const hooks = yield* listHooksEffect(hub)
    const matching = hooks.filter((hook) => hook.enabled && (hook.event === event || hook.event === '*'))
    const results: HookRunResult[] = []
    for (const hook of matching) {
      results.push(yield* runHookInstance(hub, hook, event, payload, hook.actor || actor))
    }
    return results
  })
  return runPluginEffect(program)
}

export async function resumeHook(hub: Hub, id: string): Promise<HookRunResult | null> {
  const valid = HookIdSchema.safeParse(id)
  if (!valid.success) throw new PluginInputError({ message: 'invalid hook id', field: 'id' })
  const program = Effect.gen(function* () {
    const hook = yield* loadHookEffect(hub, id)
    if (hook === null) {
      return yield* Effect.fail(new HookNotFoundError({ message: `No hook ${id}`, hookId: id }))
    }
    return yield* resumeHookEffect(hub, hook)
  })
  return runPluginEffect(program)
}

export async function resumeHooks(hub: Hub): Promise<HookRunResult[]> {
  const program = Effect.gen(function* () {
    const hooks = yield* listHooksEffect(hub)
    const results: HookRunResult[] = []
    for (const hook of hooks) {
      const resumed = yield* resumeHookEffect(hub, hook)
      if (resumed !== null) results.push(resumed)
    }
    return results
  })
  return runPluginEffect(program)
}
