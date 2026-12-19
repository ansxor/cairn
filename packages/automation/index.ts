import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { Hub } from '../core'
import {
  deleteHook, fireHook, listHooks, registerHook, resumeHooks, signalWorkflow, type HookRunResult,
} from '../plugins'
import { TimelineEventSchema, type TimelineEvent } from '../shared'

const actorPrefix = 'agent:plugin'

export async function hookCommand(hub: Hub, args: string[]): Promise<unknown> {
  const [action, id, arg, file] = args
  switch (action) {
    case 'list':
      return (await listHooks(hub)).map(({ id, event, enabled }) => ({ id, event, enabled }))
    case 'register': {
      if (!id || !arg || !file) break
      const script = await Bun.file(file).text()
      const hook = await registerHook(hub, { id, event: arg, script, actor: `${actorPrefix}:${id}` })
      hub.log('hook_registered', 'human', id, `Registered ${id} for ${arg}`)
      return { id: hook.id, event: hook.event }
    }
    case 'remove':
      if (!id) break
      return { removed: await deleteHook(hub, id) }
    case 'fire': {
      if (!id) break
      const result = await fireHook(hub, id)
      if (result.status === 'failed') throw new Error(`Hook ${id} failed: ${result.error?.kind}`)
      return { status: result.status, value: result.value }
    }
    case 'signal': {
      if (!id) break
      await signalWorkflow(hub, id, arg === undefined ? null : JSON.parse(arg))
      hub.log('hook_signal', 'human', id, `Delivered signal ${id}`)
      return { signal: id }
    }
  }
  throw new Error('hook list | register ID EVENT FILE | remove ID | fire ID | signal NAME [JSON]')
}

export interface HookDispatcher {
  notify(): Promise<void> | undefined
  close(): Promise<void>
}

export async function startHookDispatcher(hub: Hub, refresh: () => void): Promise<HookDispatcher> {
  const directory = join(hub.root, '.cairn', 'plugins', 'hooks')
  const events = hub.db.query<TimelineEvent, [number]>('SELECT * FROM timeline_events WHERE id > ? ORDER BY id LIMIT 100')
  const suspended = new Set<string>()
  const latest = hub.db.query<{ id: number }, []>('SELECT coalesce(max(id), 0) AS id FROM timeline_events')
  let cursor = latest.get()!.id
  let running: Promise<void> | undefined
  let stopped = false
  let dirty = false
  let changed = false

  function record(result: HookRunResult) {
    if (result.status === 'suspended') suspended.add(result.hook)
    else suspended.delete(result.hook)
    hub.log('hook_run', actorPrefix, result.hook, `Hook ${result.hook}: ${result.status}`)
    changed = true
  }

  async function dispatch(row: TimelineEvent) {
    if (row.kind === 'hook_signal') {
      for (const result of await resumeHooks(hub)) record(result)
      return
    }
    if (row.actor.startsWith(actorPrefix) || row.kind.startsWith('hook_')) return
    const event = Schema.decodeUnknownSync(TimelineEventSchema)(row)
    for (const hook of await listHooks(hub)) {
      if (event.ts < hook.created_at || !hook.enabled || suspended.has(hook.id)) continue
      if (hook.event !== event.kind && hook.event !== '*') continue
      record(await fireHook(hub, hook.id, event))
    }
  }

  async function drain() {
    while (dirty) {
      dirty = false
      const batch = events.all(cursor)
      for (const row of batch) {
        cursor = row.id
        await dispatch(row)
      }
      if (batch.length === 100) dirty = true
      if (changed) {
        changed = false
        refresh()
      }
    }
  }

  if (existsSync(directory)) {
    for (const result of await resumeHooks(hub)) record(result)
  }
  const dispatcher: HookDispatcher = {
    notify() {
      if (stopped) return
      if (!existsSync(directory)) {
        cursor = latest.get()!.id
        return
      }
      dirty = true
      if (!running) {
        running = Effect.runPromise(Effect.tryPromise(drain).pipe(Effect.catch(() => Effect.sync(() => {
          hub.log('hook_error', actorPrefix, 'hooks', 'Hook dispatch failed; check the local hook definitions')
        })))).finally(() => {
          running = undefined
          if (dirty) dispatcher.notify()
        })
      }
      return running
    },
    async close() {
      stopped = true
      await running
    },
  }
  return dispatcher
}
