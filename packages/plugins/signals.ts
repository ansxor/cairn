import { Effect, FileSystem, Path } from 'effect'
import { z } from 'zod'
import type { Hub } from '../core'
import type { Json } from 'psychoscript'
import { PluginIOError, PluginInputError } from './errors'
import { runPluginEffect } from './platform'

const SignalFile = z.object({
  value: z.unknown(),
  at: z.number(),
})

interface StoredSignal {
  readonly value: Json
  readonly at: number
}

interface SignalWaiter {
  resolve: (value: Json) => void
  cleanup: () => void
}

const waiters = new Map<string, Set<SignalWaiter>>()
const resolvedSignals = new Map<string, StoredSignal>()

function signalKey(hub: Hub, name: string): string {
  return `${hub.root}\u0000${name}`
}

function normalizeJson(value: unknown): Json {
  if (value === undefined) return null
  try {
    return JSON.parse(JSON.stringify(value)) as Json
  } catch {
    return null
  }
}

function signalFileName(name: string): string {
  return `sig-${encodeURIComponent(name)}.json`
}

function signalPath(path: Path.Path, hub: Hub, name: string): string {
  return path.join(hub.root, '.cairn', 'plugins', 'signals', signalFileName(name))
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

function readSignalEffect(hub: Hub, name: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const target = signalPath(path, hub, name)
    const exists = yield* mapIo('readSignal', target, fs.exists(target))
    if (!exists) return undefined
    const raw = yield* mapIo('readSignal', target, fs.readFileString(target))
    const parsedJson = yield* Effect.sync((): { ok: true; value: unknown } | { ok: false; message: string } => {
      try {
        return { ok: true, value: JSON.parse(raw) }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    })
    if (!parsedJson.ok) {
      return yield* Effect.fail(
        new PluginIOError({
          message: `readSignal failed for ${target}: ${parsedJson.message}`,
          operation: 'readSignal',
          path: target,
        }),
      )
    }
    const checked = SignalFile.safeParse(parsedJson.value)
    if (!checked.success) {
      return yield* Effect.fail(
        new PluginIOError({
          message: `readSignal failed for ${target}: ${checked.error.message}`,
          operation: 'readSignal',
          path: target,
        }),
      )
    }
    return { value: normalizeJson(checked.data.value), at: checked.data.at } satisfies StoredSignal
  })
}

function writeSignalEffect(hub: Hub, name: string, value: Json): Effect.Effect<StoredSignal, PluginIOError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(hub.root, '.cairn', 'plugins', 'signals')
    const target = signalPath(path, hub, name)
    yield* mapIo('writeSignal', directory, fs.makeDirectory(directory, { recursive: true }))
    const stored: StoredSignal = { value, at: Date.now() }
    const temporary = `${target}.tmp-${crypto.randomUUID()}`
    yield* mapIo('writeSignal', temporary, fs.writeFileString(temporary, JSON.stringify(stored) + '\n'))
    yield* mapIo('writeSignal', target, fs.rename(temporary, target))
    return stored
  })
}

/**
 * Resolves a durable `await cairn.durable.waitFor(name)` call. If the signal
 * is already recorded, its value is returned immediately; otherwise the
 * returned promise stays pending (and is safely suspendable) until
 * `signalWorkflow` delivers it.
 */
export function awaitSignal(
  hub: Hub,
  name: string,
  abort: AbortSignal,
  onWait?: (name: string) => void,
): Promise<Json> {
  const key = signalKey(hub, name)
  const cached = resolvedSignals.get(key)
  if (cached !== undefined) return Promise.resolve(cached.value)

  return runPluginEffect(readSignalEffect(hub, name))
    .then((stored) => {
      if (stored !== undefined) {
        resolvedSignals.set(key, stored)
        return stored.value
      }
      onWait?.(name)
      const deferred = Promise.withResolvers<Json>()
      let group = waiters.get(key)
      if (group === undefined) {
        group = new Set<SignalWaiter>()
        waiters.set(key, group)
      }
      const groupRef = group
      const waiter: SignalWaiter = {
        resolve: deferred.resolve,
        cleanup: () => {
          abort.removeEventListener('abort', abortListener)
          groupRef.delete(waiter)
          if (groupRef.size === 0 && waiters.get(key) === groupRef) waiters.delete(key)
        },
      }
      const abortListener = () => waiter.cleanup()
      if (abort.aborted) return deferred.promise
      groupRef.add(waiter)
      abort.addEventListener('abort', abortListener, { once: true })
      return deferred.promise
    })
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`waitFor(${name}) failed: ${message}`)
    })
}

/**
 * Persists a workflow signal and wakes every durable call waiting for it,
 * including calls resumed in another process from saved snapshot bytes.
 */
export async function signalWorkflow(hub: Hub, name: string, value: unknown = null): Promise<void> {
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new PluginInputError({ message: 'signal name must be a non-empty string', field: 'name' })
  }
  const normalized = normalizeJson(value)
  const stored = await runPluginEffect(writeSignalEffect(hub, name, normalized))
  const key = signalKey(hub, name)
  resolvedSignals.set(key, stored)
  const group = waiters.get(key)
  if (group !== undefined) {
    waiters.delete(key)
    for (const waiter of [...group]) {
      waiter.cleanup()
      waiter.resolve(stored.value)
    }
  }
}

/** Removes a recorded signal so later waiters block again. */
export async function clearSignal(hub: Hub, name: string): Promise<void> {
  const key = signalKey(hub, name)
  resolvedSignals.delete(key)
  const program = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const target = signalPath(path, hub, name)
    const exists = yield* mapIo('clearSignal', target, fs.exists(target))
    if (exists) yield* mapIo('clearSignal', target, fs.remove(target))
  })
  await runPluginEffect(program)
}
