import { get, writable, type Writable } from 'svelte/store'
import { SvelteSet } from 'svelte/reactivity'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import {
  ProjectStateSchema,
  ServerEventSchema,
  type AgentCommand,
  type AgentEvent,
  type CanvasGroup,
  type ClientEvent,
  type ProjectState,
  type SearchHit,
  type ServerEvent,
  type Tile,
  type TileKind,
  type Viewport,
} from '../../../../packages/shared'
import {
  GRID_SIZE,
  findFreeSpot,
  normalizeViewport,
  viewportCenterWorld,
} from '../canvas/math'
import { defaultTileSize, tileRect } from '../canvas/model'
import { findTileForTarget, resolveRef } from '../canvas/refs'

export type ConnectionStatus = 'connecting' | 'online' | 'offline'

export interface Notice {
  id: number
  message: string
  kind: 'error' | 'info' | 'success'
}

export interface JobNotice {
  id: number
  workstreamId: string
  child?: string
  summary?: string
  status: 'Finished' | 'Failed' | 'Aborted'
}

export interface FocusRequest {
  id: string
  nonce: number
}

export const state: Writable<ProjectState | null> = writable(null)
export const connection: Writable<ConnectionStatus> = writable('connecting')
export const notice: Writable<Notice | null> = writable(null)
export const jobNotices = writable<JobNotice[]>([])
export const focusRequest: Writable<FocusRequest | null> = writable(null)

let noticeSeq = 0
let liveViewport: Viewport = { x: 0, y: 0, zoom: 1 }
let localEpoch = 0
let refreshTimer: ReturnType<typeof setTimeout> | null = null
let refreshPromise: Promise<void> | null = null
let refreshAgain = false
let tileWriteSeq = 0
const tileWriteVersion = new Map<string, number>()
let groupWriteSeq = 0
const groupWriteVersion = new Map<string, number>()
const groupWriteQueues = new Map<string, Promise<unknown>>()
let pendingGroupWrites = 0
let refreshAfterGroups = false
let socket: WebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let reconnectAttempts = 0
const outbox: ClientEvent[] = []
const agentBuffers = new Map<string, AgentEvent[]>()
const sessionStarts = new Map<string, Extract<AgentEvent, { type: 'SessionStart' }>>()
const agentStates = new Map<string, Extract<AgentEvent, { type: 'AgentState' }>>()
const agentListeners = new Map<string, Set<(event: AgentEvent) => void>>()
export const liveSessions = new SvelteSet<string>()
export const transcriptUpdate = writable<Extract<ServerEvent, { type: 'transcript' }>>()
export const handoffUpdate = writable<Extract<ServerEvent, { type: 'handoff' }>>()
const workingAgents = new Set<string>()
const finishedChildren = new Map<string, Set<string>>()
const AGENT_BUFFER_LIMIT = 1000
const OUTBOX_LIMIT = 200

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return 'Unexpected error'
}

export function notify(message: string, kind: Notice['kind'] = 'error'): void {
  notice.set({ id: ++noticeSeq, message, kind })
}

export function api<T>(path: string, method: string = 'GET', body?: unknown): Promise<T> {
  return apiInternal<T>(path, method, body)
}

async function apiInternal<T>(path: string, method: string, body: unknown): Promise<T> {
  const init: RequestInit = { method, headers: {} }
  if (body !== undefined) {
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      init.body = body
    } else {
      ;(init.headers as Record<string, string>)['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
  }
  const response = await fetch(path, init)
  const text = await response.text()
  if (!response.ok) {
    let message = text
    try {
      const parsed = JSON.parse(text) as { error?: unknown }
      if (parsed && typeof parsed.error === 'string') message = parsed.error
    } catch {
      // keep raw response body as the error message
    }
    throw new Error(message || `Request failed with status ${response.status}`)
  }
  if (!text) return undefined as T
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('json')) return JSON.parse(text) as T
  try {
    return JSON.parse(text) as T
  } catch {
    return text as unknown as T
  }
}

function decodeProjectState(input: unknown): ProjectState {
  const decoded = Schema.decodeUnknownOption(ProjectStateSchema)(input)
  if (Option.isNone(decoded)) throw new Error('Hub returned an invalid project state')
  return decoded.value
}

function decodeServerEvent(input: unknown): ServerEvent | null {
  const decoded = Schema.decodeUnknownOption(ServerEventSchema)(input)
  if (Option.isNone(decoded)) return null
  return decoded.value
}

function applyRemoteState(next: ProjectState): void {
  const normalized: ProjectState = {
    ...next,
    canvas: {
      ...next.canvas,
      viewport: normalizeViewport(next.canvas.viewport),
      tiles: Array.isArray(next.canvas.tiles) ? next.canvas.tiles : [],
      groups: Array.isArray(next.canvas.groups) ? next.canvas.groups : [],
    },
  }
  if (get(state) === null) liveViewport = normalized.canvas.viewport
  state.set(normalized)
}

function scheduleRefresh(delay: number = 60): void {
  if (refreshTimer) return
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    refresh().catch(() => {})
  }, delay)
}

export function refresh(): Promise<void> {
  if (refreshPromise) {
    refreshAgain = true
    return refreshPromise
  }
  if (pendingGroupWrites > 0) {
    refreshAfterGroups = true
    return Promise.resolve()
  }
  const run = (async () => {
    do {
      refreshAgain = false
      const startedEpoch = localEpoch
      const startedWithPendingGroups = pendingGroupWrites > 0
      const raw = await api<unknown>('/api/state')
      const next = decodeProjectState(raw)
      if (startedWithPendingGroups || pendingGroupWrites > 0) {
        if (pendingGroupWrites > 0) refreshAfterGroups = true
        else if (!refreshAgain) scheduleRefresh(80)
      } else if (localEpoch === startedEpoch) {
        applyRemoteState(next)
      } else if (!refreshAgain) {
        scheduleRefresh(80)
      }
    } while (refreshAgain)
  })().finally(() => {
    refreshPromise = null
    if (refreshAgain) {
      refreshAgain = false
      scheduleRefresh(0)
    }
  })
  refreshPromise = run
  return run
}

export function search(query: string): Promise<SearchHit[]> {
  return api<SearchHit[]>(`/api/search?q=${encodeURIComponent(query)}`)
}

export function setLiveViewport(vp: Viewport): void {
  liveViewport = normalizeViewport(vp)
}

export function getLiveViewport(): Viewport {
  return { ...liveViewport }
}

export function saveViewport(vp: Viewport): Promise<void> {
  const viewport = normalizeViewport(vp)
  liveViewport = viewport
  return api<void>('/api/viewport', 'PUT', viewport).then(() => undefined)
}

function mergeTileLocal(tile: Tile): void {
  localEpoch++
  state.update((current) => {
    if (!current) return current
    const tiles = current.canvas.tiles.slice()
    const index = tiles.findIndex((entry) => entry.id === tile.id)
    if (index >= 0) tiles[index] = tile
    else tiles.push(tile)
    return { ...current, canvas: { ...current.canvas, tiles } }
  })
}

function removeTileLocal(id: string): void {
  localEpoch++
  state.update((current) => {
    if (!current) return current
    const tiles = current.canvas.tiles.filter((tile) => tile.id !== id)
    if (tiles.length === current.canvas.tiles.length) return current
    return { ...current, canvas: { ...current.canvas, tiles } }
  })
}

export function getTile(id: string): Tile | undefined {
  const current = get(state)
  return current?.canvas.tiles.find((tile) => tile.id === id)
}

function mergeGroupLocal(group: CanvasGroup): void {
  localEpoch++
  state.update((current) => {
    if (!current) return current
    const groups = (current.canvas.groups ?? []).slice()
    const index = groups.findIndex((entry) => entry.id === group.id)
    if (index >= 0) groups[index] = group
    else groups.push(group)
    return { ...current, canvas: { ...current.canvas, groups } }
  })
}

function removeGroupLocal(id: string): void {
  localEpoch++
  state.update((current) => {
    if (!current) return current
    const groups = (current.canvas.groups ?? []).filter((group) => group.id !== id)
    if (groups.length === (current.canvas.groups ?? []).length) return current
    return { ...current, canvas: { ...current.canvas, groups } }
  })
}

export function getGroup(id: string): CanvasGroup | undefined {
  const current = get(state)
  return current?.canvas.groups?.find((group) => group.id === id)
}

function queueGroupWrite<T>(id: string, operation: () => Promise<T>): Promise<T> {
  pendingGroupWrites++
  const previous = groupWriteQueues.get(id) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(operation)
  const tail = next.then(
    () => undefined,
    () => undefined,
  )
  groupWriteQueues.set(id, tail)
  void tail.finally(() => {
    if (groupWriteQueues.get(id) === tail) groupWriteQueues.delete(id)
    pendingGroupWrites--
    if (pendingGroupWrites === 0 && refreshAfterGroups) {
      refreshAfterGroups = false
      scheduleRefresh(0)
    }
  })
  return next
}

export function saveGroup(group: CanvasGroup, tileIds?: string[]): Promise<CanvasGroup> {
  const current = get(state)
  const previousGroup = current?.canvas.groups?.find((entry) => entry.id === group.id)
  const movingIds = tileIds ? Array.from(new Set(tileIds)) : null
  const movingSet = movingIds ? new Set(movingIds) : null
  const previousTiles =
    current && movingSet
      ? current.canvas.tiles.filter((tile) => movingSet.has(tile.id))
      : []
  const write = ++groupWriteSeq
  groupWriteVersion.set(group.id, write)
  if (previousGroup && movingIds && movingSet) {
    const memberSet = movingSet
    const dx = group.x - previousGroup.x
    const dy = group.y - previousGroup.y
    localEpoch++
    state.update((currentState) => {
      if (!currentState) return currentState
      const groups = (currentState.canvas.groups ?? []).slice()
      const index = groups.findIndex((entry) => entry.id === group.id)
      if (index >= 0) groups[index] = group
      else groups.push(group)
      const tiles =
        (dx !== 0 || dy !== 0) && memberSet.size > 0
          ? currentState.canvas.tiles.map((tile) =>
              memberSet.has(tile.id) ? { ...tile, x: tile.x + dx, y: tile.y + dy } : tile,
            )
          : currentState.canvas.tiles
      return { ...currentState, canvas: { ...currentState.canvas, groups, tiles } }
    })
  } else {
    mergeGroupLocal(group)
  }
  return queueGroupWrite(group.id, () =>
    api<CanvasGroup>('/api/groups', 'PUT', movingIds ? { group, tileIds: movingIds } : { group }),
  )
    .then((saved) => {
      const final = saved && typeof saved.id === 'string' ? saved : group
      if (groupWriteVersion.get(group.id) === write) mergeGroupLocal(final)
      return final
    })
    .catch((error: unknown) => {
      if (groupWriteVersion.get(group.id) === write) {
        if (previousGroup) mergeGroupLocal(previousGroup)
        else removeGroupLocal(group.id)
        if (previousGroup && previousTiles.length) {
          localEpoch++
          state.update((currentState) => {
            if (!currentState) return currentState
            const restore = new Map(previousTiles.map((tile) => [tile.id, tile]))
            return {
              ...currentState,
              canvas: {
                ...currentState.canvas,
                tiles: currentState.canvas.tiles.map((tile) => restore.get(tile.id) ?? tile),
              },
            }
          })
        }
      }
      throw error
    })
    .finally(() => {
      if (groupWriteVersion.get(group.id) === write) groupWriteVersion.delete(group.id)
    })
}

export function deleteGroup(id: string): Promise<void> {
  const previous = getGroup(id)
  const write = ++groupWriteSeq
  groupWriteVersion.set(id, write)
  removeGroupLocal(id)
  return queueGroupWrite(id, () => api<void>(`/api/groups/${encodeURIComponent(id)}`, 'DELETE'))
    .then(() => undefined)
    .catch((error: unknown) => {
      if (groupWriteVersion.get(id) === write && previous) mergeGroupLocal(previous)
      throw error
    })
    .finally(() => {
      if (groupWriteVersion.get(id) === write) groupWriteVersion.delete(id)
    })
}

function nextTileId(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined
  const random =
    cryptoObj && typeof cryptoObj.randomUUID === 'function'
      ? cryptoObj.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `tile-${random}`
}

function viewScreenSize(): { w: number; h: number } {
  if (typeof window !== 'undefined') {
    return {
      w: window.innerWidth > 0 ? window.innerWidth : 1280,
      h: window.innerHeight > 0 ? window.innerHeight : 800,
    }
  }
  return { w: 1280, h: 800 }
}

export function buildLocalTile(
  current: ProjectState,
  kind: TileKind,
  targetRef: string,
  overrides: Partial<Pick<Tile, 'w' | 'h' | 'minimized'>> = {},
  center?: { x: number; y: number },
): Tile {
  const baseSize = defaultTileSize(kind)
  const w = Math.max(120, overrides.w ?? baseSize.w)
  const h = Math.max(80, overrides.h ?? baseSize.h)
  if (!center) {
    const screen = viewScreenSize()
    center = viewportCenterWorld(liveViewport, screen.w, screen.h)
  }
  const existing = current.canvas.tiles.map(tileRect)
  const spot = findFreeSpot(existing, { w, h }, center, { gap: 24, grid: GRID_SIZE })
  const topZ = current.canvas.tiles.reduce((max, tile) => Math.max(max, tile.z_index), 0)
  return {
    id: nextTileId(),
    canvas_id: current.canvas.id,
    kind,
    target_ref: targetRef,
    x: spot.x,
    y: spot.y,
    w,
    h,
    z_index: topZ + 1,
    minimized: overrides.minimized ? 1 : 0,
  }
}

export function saveTile(tile: Tile): Promise<Tile> {
  const previous = getTile(tile.id)
  const write = ++tileWriteSeq
  tileWriteVersion.set(tile.id, write)
  mergeTileLocal(tile)
  return api<Tile>('/api/tiles', 'PUT', tile)
    .then((saved) => {
      const final = saved && typeof saved.id === 'string' ? saved : tile
      if (tileWriteVersion.get(tile.id) === write) mergeTileLocal(final)
      return final
    })
    .catch((error: unknown) => {
      if (tileWriteVersion.get(tile.id) === write) {
        if (previous) mergeTileLocal(previous)
        else removeTileLocal(tile.id)
      }
      throw error
    })
}

export function createTile(
  kind: TileKind,
  targetRef: string,
  overrides: Partial<Pick<Tile, 'w' | 'h' | 'minimized'>> = {},
): Promise<Tile> {
  const current = get(state)
  if (!current) return Promise.reject(new Error('Workspace is not loaded yet'))
  const tile = buildLocalTile(current, kind, targetRef, overrides)
  return saveTile(tile)
}

export function deleteTile(id: string): Promise<void> {
  const previous = getTile(id)
  const write = ++tileWriteSeq
  tileWriteVersion.set(id, write)
  removeTileLocal(id)
  return api<void>(`/api/tiles/${encodeURIComponent(id)}`, 'DELETE')
    .then(() => {
      if (tileWriteVersion.get(id) === write) tileWriteVersion.delete(id)
    })
    .catch((error: unknown) => {
      if (previous && tileWriteVersion.get(id) === write) mergeTileLocal(previous)
      throw error
    })
}

export function bringToFront(id: string): Tile | undefined {
  const current = get(state)
  if (!current) return undefined
  const tile = current.canvas.tiles.find((entry) => entry.id === id)
  if (!tile) return undefined
  let highestOther = -Infinity
  for (const entry of current.canvas.tiles) {
    if (entry.id !== id && entry.z_index > highestOther) highestOther = entry.z_index
  }
  if (tile.z_index > highestOther) return tile
  const next = { ...tile, z_index: highestOther + 1 }
  saveTile(next).catch((error: unknown) => {
    notify(`Could not update tile order: ${errorMessage(error)}`)
  })
  return next
}

export function requestFocusTile(id: string): void {
  focusRequest.update((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }))
}

export function openRef(raw: string): void {
  const current = get(state)
  if (!current) return
  const ref = String(raw ?? '').trim()
  if (!ref) return

  const direct = current.canvas.tiles.find((tile) => tile.id === ref)
  if (direct) {
    bringToFront(direct.id)
    requestFocusTile(direct.id)
    return
  }

  const target = resolveRef(ref)
  if (!target) return

  let tile = findTileForTarget(current.canvas.tiles, target)
  if (!tile && target.kind === 'agent') {
    tile = current.canvas.tiles.find(
      (entry) => entry.kind === 'terminal' && entry.target_ref === target.targetRef,
    )
  }

  if (tile) {
    bringToFront(tile.id)
    requestFocusTile(tile.id)
    return
  }

  const created = buildLocalTile(current, target.kind, target.targetRef)
  saveTile(created).catch((error: unknown) => {
    notify(`Could not save the linked tile: ${errorMessage(error)}`)
  })
  requestFocusTile(created.id)
}

function trackJob(id: string, event: AgentEvent, replay = false): void {
  let status: JobNotice['status']
  let summary: string | undefined
  if (event.type === 'StatusChange') {
    if (event.status === 'working') {
      workingAgents.add(id)
      return
    }
    if (event.status === 'exited') finishedChildren.delete(id)
    if (!workingAgents.delete(id) || replay || (event.status !== 'idle' && event.status !== 'exited')) return
    if (get(state)?.canvas.tiles.some(tile => tile.kind === 'terminal' && tile.target_ref === id)) return
    if (event.detail === 'aborted' || event.detail === 'cancelled' || event.detail === 'discarded') status = 'Aborted'
    else status = event.status === 'exited' && event.detail ? 'Failed' : 'Finished'
    summary = agentBuffers.get(id)?.findLast(e => e.type === 'UserPrompt')?.text
  } else if (event.type === 'Subagent') {
    let finished = finishedChildren.get(id)
    if (event.status === 'pending' || event.status === 'running') {
      finished?.delete(event.id)
      return
    }
    if (finished?.has(event.id)) return
    if (!finished) {
      finished = new Set()
      finishedChildren.set(id, finished)
    }
    finished.add(event.id)
    if (replay) return
    status = event.status === 'completed' ? 'Finished' : event.status === 'failed' ? 'Failed' : 'Aborted'
    summary = event.task
    if (!summary) {
      const prior = agentBuffers.get(id)?.findLast(e => e.type === 'Subagent' && e.id === event.id && e.task)
      if (prior?.type === 'Subagent') summary = prior.task
    }
  } else {
    if (event.type === 'TerminalOutput') workingAgents.delete(id)
    return
  }

  const job: JobNotice = {
    id: ++noticeSeq,
    workstreamId: id,
    child: event.type === 'Subagent' ? event.id : undefined,
    summary: summary?.slice(0, 120).split('\n', 1)[0]?.trim(),
    status,
  }
  jobNotices.update(current => [job, ...current.slice(0, 3)])
}

function bufferAgentEvent(id: string, event: AgentEvent): void {
  if (event.type === 'StatusChange') {
    if (event.status === 'exited') liveSessions.delete(id)
    else liveSessions.add(id)
  }
  if (event.type === 'UserPrompt' && agentBuffers.get(id)?.some(e => e.type === 'UserPrompt' && e.id === event.id)) return
  if (event.type === 'SessionStart') {
    sessionStarts.set(id, event)
    agentBuffers.delete(id)
    agentStates.delete(id)
    finishedChildren.delete(id)
    workingAgents.delete(id)
    liveSessions.delete(id)
  } else if (event.type === 'AgentState') {
    agentStates.set(id, event)
  } else if (event.type !== 'ModelChoices' && event.type !== 'CommandChoices' && event.type !== 'AgentActionResult') {
    let events = agentBuffers.get(id)
    if (!events) {
      events = []
      agentBuffers.set(id, events)
    }
    events.push(event)
    if (events.length > AGENT_BUFFER_LIMIT) {
      events.splice(0, events.length - AGENT_BUFFER_LIMIT)
    }
  }
  const listeners = agentListeners.get(id)
  if (!listeners) return
  for (const listener of Array.from(listeners)) {
    try {
      listener(event)
    } catch (error) {
      console.error('Agent event listener failed', error)
    }
  }
}

export function onAgent(id: string, listener: (event: AgentEvent) => void): () => void {
  const start = sessionStarts.get(id)
  if (start) listener(start)
  const buffered = agentBuffers.get(id)
  if (buffered) {
    for (const event of buffered.slice()) {
      try {
        listener(event)
      } catch (error) {
        console.error('Agent event listener failed', error)
      }
    }
  }
  const state = agentStates.get(id)
  if (state) {
    try {
      listener(state)
    } catch (error) {
      console.error('Agent event listener failed', error)
    }
  }
  let listeners = agentListeners.get(id)
  if (!listeners) {
    listeners = new Set()
    agentListeners.set(id, listeners)
  }
  listeners.add(listener)
  return () => {
    const current = agentListeners.get(id)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) agentListeners.delete(id)
  }
}

export function sendAgent(id: string, command: AgentCommand): void {
  if (command.type === 'input' && command.turn) {
    const turn = command.turn
    bufferAgentEvent(id, { type: 'UserPrompt', id: turn.id, text: turn.caption ?? command.text, attachments: turn.attachments })
  }
  const event: ClientEvent = { type: 'agent', id, command }
  if (socket && socket.readyState === WebSocket.OPEN) {
    try {
      socket.send(JSON.stringify(event))
      return
    } catch {
      // fall through to the outbox; reconnect will flush it
    }
  }
  outbox.push(event)
  if (outbox.length > OUTBOX_LIMIT) outbox.shift()
}

function handleSocketMessage(data: unknown): void {
  if (typeof data !== 'string') return
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    return
  }
  const event = decodeServerEvent(parsed)
  if (!event) return
  if (event.type === 'refresh') {
    scheduleRefresh(60)
    return
  }
  if (event.type === 'handoff') {
    handoffUpdate.set(event)
    return
  }
  if (event.type === 'transcript') {
    transcriptUpdate.set(event)
    return
  }
  if (event.type === 'agent') {
    trackJob(event.id, event.event, event.replay)
    bufferAgentEvent(event.id, event.event)
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer) return
  const delay = Math.min(8000, 400 * 2 ** Math.min(reconnectAttempts, 5))
  reconnectAttempts++
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connectSocket()
  }, delay)
}

function connectSocket(): void {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return
  if (
    socket &&
    (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
  ) {
    return
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  let next: WebSocket
  try {
    next = new WebSocket(`${protocol}//${window.location.host}/ws`)
  } catch {
    connection.set('offline')
    scheduleReconnect()
    return
  }
  socket = next
  next.onopen = () => {
    if (socket !== next) return
    reconnectAttempts = 0
    connection.set('online')
    refresh().catch(() => {})
    while (socket === next && socket.readyState === WebSocket.OPEN && outbox.length) {
      const queued = outbox.shift()
      if (!queued) break
      try {
        socket.send(JSON.stringify(queued))
      } catch {
        outbox.unshift(queued)
        break
      }
    }
  }
  next.onmessage = (message) => {
    if (socket !== next) return
    handleSocketMessage(message.data)
  }
  next.onclose = () => {
    if (socket !== next) return
    socket = null
    liveSessions.clear()
    connection.set('offline')
    scheduleReconnect()
  }
  next.onerror = () => {
    if (socket !== next) return
    try {
      next.close()
    } catch {
      // onclose handles reconnect scheduling
    }
  }
}

if (typeof window !== 'undefined') {
  connection.set('connecting')
  connectSocket()
  window.addEventListener('online', () => {
    if (socket) return
    reconnectAttempts = 0
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    connectSocket()
  })
  window.addEventListener('offline', () => {
    connection.set('offline')
  })
}

