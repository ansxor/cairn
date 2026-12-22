<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { get } from 'svelte/store'
  import type { CanvasGroup, ProjectState, SearchHit, Tile, Viewport } from '../../packages/shared'
  import CommandPalette from './lib/canvas/CommandPalette.svelte'
  import CommitGraph from './lib/CommitGraph.svelte'
  import Artifacts from './lib/Artifacts.svelte'
  import JobNotification from './lib/JobNotification.svelte'
  import GroupFrame from './lib/canvas/GroupFrame.svelte'
  import Handoffs from './lib/canvas/Handoffs.svelte'
  import HelpDialog from './lib/canvas/HelpDialog.svelte'
  import Icon from './lib/canvas/Icon.svelte'
  import NewTileDialog from './lib/canvas/NewTileDialog.svelte'
  import Settings from './lib/Settings.svelte'
  import CanvasMenu from './lib/canvas/CanvasMenu.svelte'
  import TileFrame from './lib/canvas/TileFrame.svelte'
  import TicketBoardTile from './lib/tiles/TicketBoardTile.svelte'
  import TimelineTile from './lib/tiles/TimelineTile.svelte'
  import {
    GRID_SIZE,
    MIN_TILE_H,
    MIN_TILE_W,
    fitRect,
    fitRects,
    formatZoom,
    gridSpacing,
    moveRect,
    normalizeViewport,
    panBy,
    resizeRect,
    snap,
    viewportCenterWorld,
    zoomAt,
    type Rect,
    type ResizeEdge,
  } from './lib/canvas/math'
  import { computeTileLinks, orderedTiles, tileRect } from './lib/canvas/model'
  import { mediaDrop } from './lib/canvas/mediaDrop'
  import {
    EMPTY_GROUP_H,
    EMPTY_GROUP_W,
    GROUP_HEADER_H,
    GROUP_MIN_H,
    GROUP_MIN_W,
    groupFrameForTiles,
    groupMemberTiles,
    groupRect,
    nextGroupColor,
    nextGroupTitle,
  } from './lib/canvas/groups'
  import type { PaletteCommand } from './lib/canvas/palette'
  import Button from './lib/design/Button.svelte'
  import { measureTile, playFocusIn, playFocusOut } from './lib/design/focusZoom'
  import { themePreference, setThemePreference } from './lib/design/theme'
  import { searchHitTarget } from './lib/canvas/refs'
  import {
    bringToFront,
    connection,
    deleteGroup,
    deleteTile,
    errorMessage,
    focusRequest,
    getGroup,
    getTile,
    jobNotices,
    notice,
    notify,
    openRef,
    refresh,
    saveGroup,
    saveTile,
    saveViewport,
    setLiveViewport,
    state as projectState,
    type ConnectionStatus,
    type FocusRequest,
    type Notice,
  } from './lib/store'

  type Interaction =
    | {
        mode: 'pan'
        pointerId: number
        startX: number
        startY: number
        startVp: Viewport
        moved: boolean
        deselect: boolean
      }
    | {
        mode: 'move'
        pointerId: number
        tileId: string
        startX: number
        startY: number
        startRect: Rect
        startTile: Tile
        zoom: number
      }
    | {
        mode: 'resize'
        pointerId: number
        tileId: string
        edge: ResizeEdge
        startX: number
        startY: number
        startRect: Rect
        startTile: Tile
        zoom: number
      }
    | {
        mode: 'group-move'
        pointerId: number
        groupId: string
        startX: number
        startY: number
        startRect: Rect
        memberIds: string[]
        startTiles: Record<string, Rect>
        zoom: number
      }
    | {
        mode: 'group-resize'
        pointerId: number
        groupId: string
        edge: ResizeEdge
        startX: number
        startY: number
        startRect: Rect
        zoom: number
      }

  type ViewId = 'workspace' | 'issues' | 'commits' | 'artifacts' | 'activity'
  let artifactId = $state<string>()
  let handoffs = $state<Handoffs>()
  const VIEWS: { id: ViewId; label: string }[] = [
    { id: 'workspace', label: 'Workspace' },
    { id: 'issues', label: 'Issues' },
    { id: 'commits', label: 'Commits' },
    { id: 'artifacts', label: 'Artifacts' },
    { id: 'activity', label: 'Activity' },
  ]

  let project = $state<ProjectState | null>(null)
  let loading = $state(true)
  let loadError = $state<string | null>(null)
  let view = $state<ViewId>('workspace')
  let issuesMounted = $state(false)
  let viewport = $state<Viewport>({ x: 0, y: 0, zoom: 1 })
  let selectedId = $state<string | null>(null)
  let selectedIds = $state<string[]>([])
  let selectedGroupId = $state<string | null>(null)
  let focusedId = $state<string | null>(null)
  let paletteOpen = $state(false)
  let newTileOpen = $state(false)
  let pie = $state<{ x: number; y: number } | null>(null)
  let placement = $state<{ x: number; y: number } | null>(null)
  let paneKind = $state<Tile['kind'] | 'drawing'>('agent')
  let helpOpen = $state(false)
  let settingsOpen = $state(false)
  let conn = $state<ConnectionStatus>('connecting')
  let toast = $state<Notice | null>(null)
  let tilePreviews = $state<Record<string, Rect>>({})
  let groupPreview = $state<{ id: string; rect: Rect } | null>(null)
  let viewportEl = $state<HTMLDivElement | null>(null)
  let panning = $state(false)
  let interacting = $state(false)
  let spaceDown = $state(false)
  let altHeld = $state(false)
  let snapToGrid = $state(true)

  let viewportReady = false
  let desktopViewport: Viewport | null = null
  let interaction: Interaction | null = null
  let saveViewportTimer: ReturnType<typeof setTimeout> | null = null
  let saveViewportPending: Viewport | null = null

  const modKey =
    typeof navigator !== 'undefined' &&
    /Mac|iPhone|iPad|iPod/i.test(`${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`)
      ? '⌘'
      : 'Ctrl'

  const ordered = $derived(project ? orderedTiles(project.canvas.tiles) : [])
  const canvasGroups = $derived(project?.canvas.groups ?? [])
  const focusedTile = $derived(
    project && focusedId
      ? (project.canvas.tiles.find((tile) => tile.id === focusedId) ?? null)
      : null,
  )
  const isFocus = $derived(focusedTile !== null)
  const focusView = $derived(isFocus && view === 'workspace')
  const links = $derived(project ? computeTileLinks(project, tilePreviews) : [])
  const worldStyle = $derived(
    isFocus
      ? 'transform: none; will-change: auto;'
      : `transform: translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.zoom}); transform-origin: 0 0; will-change: transform;`,
  )
  const dotSize = $derived(gridSpacing(viewport.zoom))
  const dotX = $derived(((viewport.x % dotSize) + dotSize) % dotSize)
  const dotY = $derived(((viewport.y % dotSize) + dotSize) % dotSize)
  const canvasStyle = $derived(`--dot-size:${dotSize}px;--dot-x:${dotX}px;--dot-y:${dotY}px`)
  const connLabel = $derived(conn === 'connecting' ? 'Syncing' : 'Reconnecting')
  const connTitle = $derived(
    conn === 'online'
      ? 'Connected to the project hub'
      : conn === 'connecting'
        ? 'Connecting to the project hub…'
        : 'Connection lost — retrying automatically',
  )

  function viewportSize(): { w: number; h: number } {
    const el = viewportEl
    if (el && el.clientWidth > 0 && el.clientHeight > 0) {
      return { w: el.clientWidth, h: el.clientHeight }
    }
    if (typeof window !== 'undefined') {
      return {
        w: Math.max(1, window.innerWidth || 1280),
        h: Math.max(1, window.innerHeight || 800),
      }
    }
    return { w: 1280, h: 800 }
  }

  function applyViewport(next: Viewport, persist: boolean = true): void {
    viewport = normalizeViewport(next)
    setLiveViewport(viewport)
    if (persist && viewportReady) {
      desktopViewport = null
      scheduleViewportSave()
    }
  }

  function scheduleViewportSave(): void {
    saveViewportPending = { ...viewport }
    if (saveViewportTimer) clearTimeout(saveViewportTimer)
    saveViewportTimer = setTimeout(() => {
      saveViewportTimer = null
      const pending = saveViewportPending
      saveViewportPending = null
      if (!pending) return
      saveViewport(pending).catch(() => {})
    }, 420)
  }

  function flushViewportSave(): void {
    if (saveViewportTimer) {
      clearTimeout(saveViewportTimer)
      saveViewportTimer = null
    }
    const pending = saveViewportPending
    saveViewportPending = null
    if (!pending) return
    saveViewport(pending).catch(() => {})
  }

  function retryLoad(): void {
    loading = true
    loadError = null
    void refresh()
      .catch((err: unknown) => {
        loadError = errorMessage(err)
      })
      .finally(() => {
        loading = false
      })
  }

  function setView(next: ViewId): void {
    view = next
    artifactId = undefined
    if (next === 'issues') issuesMounted = true
    if (next !== 'workspace') {
      if (interaction) cancelInteraction()
      spaceDown = false
      altHeld = false
    }
  }

  function handleFocusRequest(request: FocusRequest): void {
    const tile = getTile(request.id)
    if (!tile) return
    setView('workspace')
    paletteOpen = false
    newTileOpen = false
    helpOpen = false
    setSingleSelection(tile.id)
    setFocus(tile.id)
  }

  /** Single entry point for focus-zoom changes so every path gets the zoom choreography. */
  function setFocus(next: string | null): void {
    const prev = focusedId
    if (prev === next) return
    const animated = next ?? prev
    const from = animated ? measureTile(animated) : null
    focusedId = next
    if (!animated) return
    void tick().then(() => (next ? playFocusIn(next, from) : playFocusOut(animated, from)))
  }

  function clearSelection(): void {
    selectedId = null
    selectedIds = []
    selectedGroupId = null
  }

  function setSingleSelection(id: string | null): void {
    selectedId = id
    selectedIds = id ? [id] : []
    selectedGroupId = null
  }

  function selectTile(tile: Tile): void {
    setSingleSelection(tile.id)
    bringToFront(tile.id)
  }

  function toggleTileSelection(tile: Tile): void {
    viewportEl?.focus({ preventScroll: true })
    selectedGroupId = null
    const current = selectedIds.length ? selectedIds : selectedId ? [selectedId] : []
    const next = current.includes(tile.id)
      ? current.filter((id) => id !== tile.id)
      : [...current, tile.id]
    selectedIds = next
    selectedId = next.length ? next[next.length - 1] : null
  }

  function selectGroup(group: CanvasGroup): void {
    selectedGroupId = group.id
    if (selectedIds.length || selectedId) {
      selectedIds = []
      selectedId = null
    }
  }

  function enterFocus(id: string): void {
    if (!project) return
    const tile = project.canvas.tiles.find((entry) => entry.id === id)
    if (!tile) return
    if (interaction) cancelInteraction()
    paletteOpen = false
    newTileOpen = false
    helpOpen = false
    setSingleSelection(id)
    setFocus(id)
  }

  function exitFocus(): void {
    setFocus(null)
  }

  function toggleMinimize(tile: Tile): void {
    const latest = getTile(tile.id) ?? tile
    const next: Tile = { ...latest, minimized: latest.minimized ? 0 : 1 }
    saveTile(next).catch((err: unknown) => {
      notify(`Could not update the tile: ${errorMessage(err)}`)
    })
  }

  function removeTile(tile: Tile): void {
    if (focusedId === tile.id) focusedId = null
    if (selectedIds.includes(tile.id)) {
      selectedIds = selectedIds.filter((id) => id !== tile.id)
      if (selectedId === tile.id) selectedId = selectedIds[selectedIds.length - 1] ?? null
    } else if (selectedId === tile.id) {
      selectedId = null
    }
    if (tilePreviews[tile.id]) {
      const next = { ...tilePreviews }
      delete next[tile.id]
      tilePreviews = next
      if (
        interaction &&
        (interaction.mode === 'move' || interaction.mode === 'resize') &&
        interaction.tileId === tile.id
      ) {
        interaction = null
        interacting = false
      }
    }
    deleteTile(tile.id).catch((err: unknown) => {
      notify(`Could not remove the tile: ${errorMessage(err)}`)
    })
  }

  function handleTileCreated(tile: Tile, options: { focus: boolean }): void {
    setView('workspace')
    newTileOpen = false
    if (placement) {
      const x = placement.x - tile.w / 2, y = placement.y - tile.h / 2
      tile = { ...tile, x: snapToGrid ? snap(x, GRID_SIZE) : x, y: snapToGrid ? snap(y, GRID_SIZE) : y }
      saveTile(tile).catch(err => notify(`Could not position pane: ${errorMessage(err)}`))
      placement = null
    }
    selectTile(tile)
    if (options.focus) enterFocus(tile.id)
    else {
      exitFocus()
      revealTile(tile)
    }
  }

  function revealTile(tile: Tile): void {
    const { w, h } = viewportSize()
    applyViewport(fitRect(tileRect(tile), w, h, w < 620 ? 16 : 72, 1))
  }

  function zoomBy(factor: number): void {
    const { w, h } = viewportSize()
    applyViewport(zoomAt(viewport, w / 2, h / 2, factor))
  }

  function resetZoom(): void {
    const { w, h } = viewportSize()
    applyViewport(zoomAt(viewport, w / 2, h / 2, 1 / viewport.zoom))
  }

  function fitAll(persist = true): void {
    if (!project) return
    const { w, h } = viewportSize()
    const rects = [...project.canvas.tiles.map(tileRect), ...canvasGroups.map(groupRect)]
    applyViewport(fitRects(rects, w, h - 54, w < 620 ? 16 : 36, 1), persist)
  }

  function adjustViewport(): void {
    if (!viewportReady || !project?.canvas.tiles.length || interaction) return
    if (window.innerWidth < 620) {
      desktopViewport ??= viewport
      fitAll(false)
    } else if (desktopViewport) {
      applyViewport(desktopViewport, false)
      desktopViewport = null
    }
  }

  function handleThemeChange(event: Event): void {
    const target = event.currentTarget
    if (!(target instanceof HTMLSelectElement)) return
    const value = target.value
    if (value === 'system' || value === 'light' || value === 'dark') setThemePreference(value)
  }

  function openPalette(): void {
    newTileOpen = false
    helpOpen = false
    paletteOpen = true
  }

  function chooseCanvasAction(action: Tile['kind'] | 'drawing' | 'fit' | 'group') {
    if (!pie || !viewportEl) return
    const bounds = viewportEl.getBoundingClientRect()
    const point = {
      x: (pie.x - bounds.left - viewport.x) / viewport.zoom,
      y: (pie.y - bounds.top - viewport.y) / viewport.zoom,
    }
    pie = null
    if (action === 'fit') return fitAll()
    if (action === 'group') return groupSelection(point)
    openNewTile()
    placement = point
    paneKind = action
  }

  function openNewTile(): void {
    placement = null
    paneKind = 'agent'
    setView('workspace')
    paletteOpen = false
    helpOpen = false
    newTileOpen = true
  }

  function openHelp(): void {
    paletteOpen = false
    newTileOpen = false
    helpOpen = true
  }

  function revealFromPalette(id: string): void {
    paletteOpen = false
    const tile = getTile(id)
    if (!tile) return
    setView('workspace')
    exitFocus()
    selectTile(tile)
    revealTile(tile)
  }

  function toggleFocusSelected(): void {
    if (focusedId) exitFocus()
    else if (selectedId) enterFocus(selectedId)
  }

  function nextGroupId(): string {
    const cryptoObj = globalThis.crypto as Crypto | undefined
    const random =
      cryptoObj && typeof cryptoObj.randomUUID === 'function'
        ? cryptoObj.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    return `group-${random}`
  }

  function emptyGroupRect(point?: { x: number; y: number }): Rect {
    const { w, h } = viewportSize()
    const center = point ?? viewportCenterWorld(viewport, w, h)
    const x = center.x - EMPTY_GROUP_W / 2
    const y = center.y - EMPTY_GROUP_H / 2
    return {
      x: snapToGrid ? snap(x, GRID_SIZE) : x,
      y: snapToGrid ? snap(y, GRID_SIZE) : y,
      w: EMPTY_GROUP_W,
      h: EMPTY_GROUP_H,
    }
  }

  function revealGroupHeader(rect: Rect): void {
    const { w, h } = viewportSize()
    const zoom = viewport.zoom
    const margin = 8
    const headerW = rect.w * zoom
    const headerH = Math.min(rect.h, GROUP_HEADER_H) * zoom
    if (headerW > w - margin * 2 || headerH > h - margin * 2) {
      applyViewport(fitRect(rect, w, h, 72, 1))
      return
    }
    const left = rect.x * zoom + viewport.x
    const top = rect.y * zoom + viewport.y
    const right = left + headerW
    const bottom = top + headerH
    let dx = 0
    let dy = 0
    if (left < margin) dx = margin - left
    else if (right > w - margin) dx = w - margin - right
    if (top < margin) dy = margin - top
    else if (bottom > h - margin) dy = h - margin - bottom
    if (dx === 0 && dy === 0) return
    applyViewport({ x: viewport.x + dx, y: viewport.y + dy, zoom })
  }

  function groupSelection(point?: { x: number; y: number }): void {
    if (!project || isFocus) return
    if (interaction) cancelInteraction()
    const ids = selectedIds.length ? selectedIds : selectedId ? [selectedId] : []
    const chosen = project.canvas.tiles.filter((tile) => ids.includes(tile.id))
    const rect = point ? emptyGroupRect(point) : groupFrameForTiles(chosen) ?? emptyGroupRect()
    const group: CanvasGroup = {
      id: nextGroupId(),
      canvas_id: project.canvas.id,
      title: nextGroupTitle(canvasGroups),
      color: nextGroupColor(canvasGroups),
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
    }
    selectedGroupId = group.id
    selectedIds = []
    selectedId = null
    revealGroupHeader(rect)
    saveGroup(group).catch((err: unknown) => {
      if (selectedGroupId === group.id) selectedGroupId = null
      notify(`Could not create group: ${errorMessage(err)}`)
    })
  }

  function updateGroup(
    group: CanvasGroup,
    patch: Partial<Pick<CanvasGroup, 'title' | 'color'>>,
  ): void {
    const latest = getGroup(group.id)
    if (!latest) return
    saveGroup({ ...latest, ...patch }).catch((err: unknown) => {
      notify(`Could not update group: ${errorMessage(err)}`)
    })
  }

  function removeGroup(group: CanvasGroup): void {
    if (
      interaction &&
      (interaction.mode === 'group-move' || interaction.mode === 'group-resize') &&
      interaction.groupId === group.id
    ) {
      cancelInteraction()
    }
    if (selectedGroupId === group.id) selectedGroupId = null
    if (groupPreview?.id === group.id) groupPreview = null
    deleteGroup(group.id).catch((err: unknown) => {
      notify(`Could not remove group frame: ${errorMessage(err)}`)
    })
  }

  const commands = $derived.by((): PaletteCommand[] => {
    const selected =
      selectedIds.length === 1 && selectedId
        ? (project?.canvas.tiles.find((t) => t.id === selectedId) ?? null)
        : null
    const selectedGroup = selectedGroupId
      ? (canvasGroups.find((group) => group.id === selectedGroupId) ?? null)
      : null
    const groupLabel = selectedIds.length
      ? `Group ${selectedIds.length} selected tile${selectedIds.length === 1 ? '' : 's'}`
      : 'New group frame'
    const list: PaletteCommand[] = [
      { id: 'new-tile', label: 'New tile…', icon: 'plus', keys: ['N'], run: openNewTile },
      { id: 'fit', label: 'Fit all tiles and groups in view', icon: 'fit', keys: ['F'], run: fitAll },
      { id: 'zoom-reset', label: 'Reset zoom to 100%', icon: 'search', keys: ['0'], run: resetZoom },
      { id: 'zoom-in', label: 'Zoom in', icon: 'plus', keys: ['+'], run: () => zoomBy(1.2) },
      { id: 'zoom-out', label: 'Zoom out', icon: 'minus', keys: ['−'], run: () => zoomBy(1 / 1.2) },
      {
        id: 'grid-snap',
        label: snapToGrid ? 'Disable grid snapping' : 'Enable grid snapping',
        icon: 'grid',
        run: () => {
          snapToGrid = !snapToGrid
        },
      },
      { id: 'help', label: 'Keyboard shortcuts', icon: 'keyboard', keys: ['?'], run: openHelp },
    ]
    if (!focusedId) {
      list.unshift({ id: 'group', label: groupLabel, icon: 'group', keys: [modKey, 'G'], run: groupSelection })
    }
    if (selectedGroup) {
      list.unshift({
        id: 'remove-group',
        label: 'Remove selected group frame',
        icon: 'close',
        run: () => removeGroup(selectedGroup),
      })
    }
    if (focusedId) {
      list.unshift({ id: 'focus', label: 'Return to canvas overview', icon: 'exit', keys: ['Esc'], run: exitFocus })
    } else if (selected) {
      list.unshift(
        { id: 'focus', label: 'Focus-zoom selected tile', icon: 'focus', keys: ['Enter'], run: toggleFocusSelected },
        {
          id: 'minimize',
          label: selected.minimized ? 'Restore selected tile' : 'Minimize selected tile',
          icon: selected.minimized ? 'expand' : 'collapse',
          run: () => toggleMinimize(selected),
        },
        { id: 'remove', label: 'Remove selected tile from canvas', icon: 'close', run: () => removeTile(selected) },
      )
    }
    return list.map((command) => ({
      ...command,
      run: () => {
        paletteOpen = false
        if (command.id !== 'help') setView('workspace')
        command.run()
      },
    }))
  })

  function pickHit(hit: SearchHit): void {
    paletteOpen = false
    if (hit.kind === 'artifact') {
      setView('artifacts')
      artifactId = hit.ref.slice('art://'.length)
      return
    }
    const target = searchHitTarget(hit)
    if (!target) return
    setView('workspace')
    openRef(target.open === 'tile' ? target.id : target.ref)
  }

  function capturePointer(pointerId: number): void {
    try {
      viewportEl?.setPointerCapture(pointerId)
    } catch {
      // pointer capture is best-effort; window listeners still track movement
    }
  }

  function releasePointer(pointerId: number): void {
    try {
      if (viewportEl?.hasPointerCapture(pointerId)) viewportEl.releasePointerCapture(pointerId)
    } catch {
      // ignore release failures
    }
  }

  function beginPan(event: PointerEvent, deselect: boolean): void {
    panning = true
    interacting = true
    interaction = {
      mode: 'pan',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startVp: { ...viewport },
      moved: false,
      deselect,
    }
    capturePointer(event.pointerId)
  }

  function handleViewportPointerDown(event: PointerEvent): void {
    if (isFocus || interaction) return
    if (event.button === 2 && event.target instanceof Element && !event.target.closest('.tile, .group-frame, button, input, textarea, select')) {
      event.preventDefault()
      pie = { x: event.clientX, y: event.clientY }
      return
    }
    if (event.button === 1 || (event.button === 0 && spaceDown)) {
      event.preventDefault()
      beginPan(event, false)
      return
    }
    if (event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('.tile, .group-frame, .empty-card, .relay, dialog')) return
    event.preventDefault()
    viewportEl?.focus({ preventScroll: true })
    beginPan(event, true)
  }

  function startTileDrag(event: PointerEvent, tile: Tile): void {
    if (isFocus || spaceDown || event.button !== 0) return
    viewportEl?.focus({ preventScroll: true })
    selectTile(tile)
    const latest = getTile(tile.id) ?? tile
    const startRect: Rect = { x: latest.x, y: latest.y, w: latest.w, h: latest.h }
    tilePreviews = { [latest.id]: startRect }
    interaction = {
      mode: 'move',
      pointerId: event.pointerId,
      tileId: latest.id,
      startX: event.clientX,
      startY: event.clientY,
      startRect,
      startTile: latest,
      zoom: viewport.zoom,
    }
    interacting = true
    if (event.currentTarget instanceof Element) event.currentTarget.setPointerCapture(event.pointerId)
  }

  function startTileResize(event: PointerEvent, tile: Tile, edge: ResizeEdge): void {
    if (isFocus || tile.minimized !== 0) return
    selectTile(tile)
    const latest = getTile(tile.id) ?? tile
    const startRect: Rect = { x: latest.x, y: latest.y, w: latest.w, h: latest.h }
    tilePreviews = { [latest.id]: startRect }
    interaction = {
      mode: 'resize',
      pointerId: event.pointerId,
      tileId: latest.id,
      edge,
      startX: event.clientX,
      startY: event.clientY,
      startRect,
      startTile: latest,
      zoom: viewport.zoom,
    }
    interacting = true
    capturePointer(event.pointerId)
  }

  function startGroupDrag(event: PointerEvent, group: CanvasGroup): void {
    if (isFocus || spaceDown || event.button !== 0) return
    viewportEl?.focus({ preventScroll: true })
    selectGroup(group)
    const latest = getGroup(group.id) ?? group
    const startRect = groupRect(latest)
    const members = project ? groupMemberTiles(latest, project.canvas.tiles) : []
    const startTiles: Record<string, Rect> = {}
    for (const tile of members) startTiles[tile.id] = tileRect(tile)
    groupPreview = { id: latest.id, rect: startRect }
    tilePreviews = startTiles
    interaction = {
      mode: 'group-move',
      pointerId: event.pointerId,
      groupId: latest.id,
      startX: event.clientX,
      startY: event.clientY,
      startRect,
      memberIds: members.map((tile) => tile.id),
      startTiles,
      zoom: viewport.zoom,
    }
    interacting = true
    capturePointer(event.pointerId)
  }

  function startGroupResize(event: PointerEvent, group: CanvasGroup, edge: ResizeEdge): void {
    if (isFocus || spaceDown || event.button !== 0) return
    selectGroup(group)
    const latest = getGroup(group.id) ?? group
    const startRect = groupRect(latest)
    groupPreview = { id: latest.id, rect: startRect }
    interaction = {
      mode: 'group-resize',
      pointerId: event.pointerId,
      groupId: latest.id,
      edge,
      startX: event.clientX,
      startY: event.clientY,
      startRect,
      zoom: viewport.zoom,
    }
    interacting = true
    capturePointer(event.pointerId)
  }

  function cancelInteraction(): void {
    const wasPan = interaction?.mode === 'pan'
    interaction = null
    tilePreviews = {}
    groupPreview = null
    panning = false
    interacting = false
    if (wasPan) flushViewportSave()
  }

  function handlePointerMove(event: PointerEvent): void {
    const current = interaction
    if (!current || event.pointerId !== current.pointerId) return
    const dxScreen = event.clientX - current.startX
    const dyScreen = event.clientY - current.startY
    if (current.mode === 'pan') {
      if (!current.moved && Math.abs(dxScreen) + Math.abs(dyScreen) <= 2) return
      current.moved = true
      applyViewport(panBy(current.startVp, dxScreen, dyScreen))
      return
    }
    const dx = dxScreen / current.zoom
    const dy = dyScreen / current.zoom
    const grid = snapToGrid ? GRID_SIZE : null
    if (current.mode === 'move') {
      tilePreviews = { [current.tileId]: moveRect(current.startRect, dx, dy, grid) }
    } else if (current.mode === 'resize') {
      tilePreviews = {
        [current.tileId]: resizeRect(current.startRect, current.edge, dx, dy, {
          minW: MIN_TILE_W,
          minH: MIN_TILE_H,
          grid,
        }),
      }
    } else if (current.mode === 'group-move') {
      const rect = moveRect(current.startRect, dx, dy, grid)
      const deltaX = rect.x - current.startRect.x
      const deltaY = rect.y - current.startRect.y
      groupPreview = { id: current.groupId, rect }
      const next: Record<string, Rect> = {}
      for (const id of current.memberIds) {
        const start = current.startTiles[id]
        if (start) next[id] = { ...start, x: start.x + deltaX, y: start.y + deltaY }
      }
      tilePreviews = next
    } else {
      const rect = resizeRect(current.startRect, current.edge, dx, dy, {
        minW: GROUP_MIN_W,
        minH: GROUP_MIN_H,
        grid,
      })
      groupPreview = { id: current.groupId, rect }
      tilePreviews = {}
    }
  }

  function handlePointerUp(event: PointerEvent): void {
    const current = interaction
    if (!current || event.pointerId !== current.pointerId) return
    interaction = null
    releasePointer(event.pointerId)
    interacting = false
    if (current.mode === 'pan') {
      panning = false
      if (!current.moved && current.deselect) clearSelection()
      flushViewportSave()
      return
    }
    if (current.mode === 'group-move' || current.mode === 'group-resize') {
      const finalRect =
        groupPreview && groupPreview.id === current.groupId ? groupPreview.rect : null
      groupPreview = null
      tilePreviews = {}
      if (!finalRect) return
      const base = getGroup(current.groupId)
      if (!base) return
      if (
        base.x === finalRect.x &&
        base.y === finalRect.y &&
        base.w === finalRect.w &&
        base.h === finalRect.h
      ) {
        return
      }
      const updated: CanvasGroup = {
        ...base,
        x: finalRect.x,
        y: finalRect.y,
        w: finalRect.w,
        h: finalRect.h,
      }
      const movingIds =
        current.mode === 'group-move' && current.memberIds.length > 0
          ? current.memberIds
          : undefined
      saveGroup(updated, movingIds).catch((err: unknown) => {
        notify(`Could not save group geometry: ${errorMessage(err)}`)
      })
      return
    }
    const finalRect = tilePreviews[current.tileId] ?? null
    tilePreviews = {}
    if (!finalRect) return
    const base = getTile(current.tileId)
    if (!base) return
    if (
      base.x === finalRect.x &&
      base.y === finalRect.y &&
      base.w === finalRect.w &&
      base.h === finalRect.h
    ) {
      return
    }
    const updated: Tile = {
      ...base,
      x: finalRect.x,
      y: finalRect.y,
      w: finalRect.w,
      h: finalRect.h,
    }
    saveTile(updated).catch((err: unknown) => {
      notify(`Could not save tile geometry: ${errorMessage(err)}`)
    })
  }

  function handlePointerCancel(event: PointerEvent): void {
    const current = interaction
    if (!current || event.pointerId !== current.pointerId) return
    interaction = null
    releasePointer(event.pointerId)
    interacting = false
    tilePreviews = {}
    groupPreview = null
    if (current.mode === 'pan') {
      panning = false
      flushViewportSave()
    }
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false
    if (target instanceof HTMLElement && target.isContentEditable) return true
    return Boolean(
      target.closest(
        'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]',
      ),
    )
  }

  function isInteractiveTarget(target: EventTarget | null): boolean {
    return (
      target instanceof Element &&
      Boolean(target.closest('button, a[href], summary, audio[controls], video[controls], [role="button"], [role="link"]'))
    )
  }

  const CANVAS_KEYS: Record<string, () => void> = {
    n: openNewTile,
    f: fitAll,
    '0': resetZoom,
    '=': () => zoomBy(1.2),
    '+': () => zoomBy(1.2),
    '-': () => zoomBy(1 / 1.2),
  }

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing) return
    if (event.target instanceof Element && event.target.closest('dialog')) return
    const key = event.key
    const mod = event.ctrlKey || event.metaKey
    if (key === 'Alt') altHeld = view === 'workspace'

    if (key === 'Escape') {
      if (interaction) {
        cancelInteraction()
        return
      }
      if (paletteOpen) {
        paletteOpen = false
        event.preventDefault()
        return
      }
      if (newTileOpen) {
        newTileOpen = false
        event.preventDefault()
        return
      }
      if (helpOpen) {
        helpOpen = false
        event.preventDefault()
        return
      }
      if (view !== 'workspace') return
      if (focusedId) {
        exitFocus()
        event.preventDefault()
        return
      }
      if (selectedIds.length || selectedId || selectedGroupId) {
        clearSelection()
        event.preventDefault()
      }
      return
    }

    if (mod && !event.altKey && key.toLowerCase() === 'k') {
      event.preventDefault()
      if (paletteOpen) paletteOpen = false
      else openPalette()
      return
    }

    if (paletteOpen || newTileOpen || helpOpen) return
    if (!project) return
    if (view !== 'workspace') return

    if (mod && event.shiftKey && !event.altKey && key.toLowerCase() === 'f') {
      event.preventDefault()
      toggleFocusSelected()
      return
    }

    if (isEditableTarget(event.target)) return

    if (mod && !event.altKey && !event.shiftKey && key.toLowerCase() === 'g') {
      event.preventDefault()
      if (!focusedId) groupSelection()
      return
    }

    if ((key === 'Delete' || key === 'Backspace') && selectedGroupId && !focusedId) {
      const group = canvasGroups.find((entry) => entry.id === selectedGroupId)
      if (group) {
        event.preventDefault()
        removeGroup(group)
      }
      return
    }


    if (isInteractiveTarget(event.target) && (key === 'Enter' || key === ' ')) return

    if (key === 'Enter' && !event.altKey && !mod && !event.shiftKey) {
      if (focusedId || !selectedId) return
      const tile = project.canvas.tiles.find((entry) => entry.id === selectedId)
      if (tile) {
        event.preventDefault()
        enterFocus(tile.id)
      }
      return
    }

    if (key === '?') {
      if (!focusedId) {
        event.preventDefault()
        openHelp()
      }
      return
    }

    if (key === ' ' && !event.repeat && !focusedId) {
      event.preventDefault()
      spaceDown = true
      return
    }

    if (focusedId || mod || event.altKey) return
    const action = CANVAS_KEYS[key.toLowerCase()]
    if (action) {
      event.preventDefault()
      action()
    }
  }

  function handleWindowKeyup(event: KeyboardEvent): void {
    if (event.key === ' ') spaceDown = false
    if (event.key === 'Alt') altHeld = false
  }

  function handleWindowBlur(): void {
    spaceDown = false
    altHeld = false
  }

  function interceptRefClick(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    const refEl = target?.closest<HTMLElement>('[data-ref]')
    if (!refEl) return
    const ref = refEl.dataset.ref
    if (!ref) return
    event.preventDefault()
    openRef(ref)
  }

  $effect(() => {
    const el = viewportEl
    if (!el) return
    const onWheel = (event: WheelEvent) => {
      if (isFocus || interaction) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.tile-content') && !event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1
      const delta = event.deltaY * unit
      if (!delta) return
      const factor = Math.exp(-delta * 0.0016)
      const rect = el.getBoundingClientRect()
      applyViewport(
        zoomAt(viewport, event.clientX - rect.left, event.clientY - rect.top, factor),
      )
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  $effect(() => {
    if (!project) return
    const ids = new Set(project.canvas.tiles.map((tile) => tile.id))
    const keptSelection = selectedIds.filter((id) => ids.has(id))
    if (keptSelection.length !== selectedIds.length) selectedIds = keptSelection
    if (selectedId && !ids.has(selectedId)) {
      selectedId = keptSelection[keptSelection.length - 1] ?? null
    } else if (!selectedId && keptSelection.length) {
      selectedId = keptSelection[keptSelection.length - 1] ?? null
    }
    if (focusedId && !ids.has(focusedId)) focusedId = null
    const previewIds = Object.keys(tilePreviews)
    const keptPreviewIds = previewIds.filter((id) => ids.has(id))
    if (keptPreviewIds.length !== previewIds.length) {
      const next: Record<string, Rect> = {}
      for (const id of keptPreviewIds) next[id] = tilePreviews[id]
      tilePreviews = next
    }
    const groupIds = new Set(canvasGroups.map((group) => group.id))
    if (selectedGroupId && !groupIds.has(selectedGroupId)) selectedGroupId = null
    if (groupPreview && !groupIds.has(groupPreview.id)) groupPreview = null
  })

  $effect(() => {
    if (!toast) return
    const id = toast.id
    const timer = setTimeout(() => {
      if (toast && toast.id === id) toast = null
    }, 6000)
    return () => clearTimeout(timer)
  })

  onMount(() => {
    const unsubs: (() => void)[] = []
    unsubs.push(
      projectState.subscribe((next) => {
        project = next
        if (next) {
          loading = false
          loadError = null
          if (!viewportReady) {
            viewportReady = true
            viewport = normalizeViewport(next.canvas.viewport)
            setLiveViewport(viewport)
            if (window.innerWidth < 620) void tick().then(adjustViewport)
          }
        }
      }),
      connection.subscribe((value) => {
        conn = value
      }),
      focusRequest.subscribe((request) => {
        if (request) handleFocusRequest(request)
      }),
      notice.subscribe((value) => {
        if (value) toast = value
      }),
    )
    window.addEventListener('click', interceptRefClick)
    void refresh().catch((err: unknown) => {
      loading = false
      if (get(projectState) === null) loadError = errorMessage(err)
    })
    return () => {
      for (const unsubscribe of unsubs) unsubscribe()
      window.removeEventListener('click', interceptRefClick)
      flushViewportSave()
    }
  })
</script>

<svelte:window
  onkeydown={handleWindowKeydown}
  onkeyup={handleWindowKeyup}
  onpointermove={handlePointerMove}
  onpointerup={handlePointerUp}
  onpointercancel={handlePointerCancel}
  onblur={handleWindowBlur}
  onresize={adjustViewport}
/>

{#if !project}
  {#if loadError}
    <main class="boot" role="alert">
      <span class="boot-mark danger"><Icon name="alert" size={20} /></span>
      <h1 class="boot-title">Cannot reach the project hub</h1>
      <p class="boot-copy">{loadError}</p>
      <Button onclick={retryLoad}>
        <Icon name="refresh" size={16} />Retry
      </Button>
    </main>
  {:else}
    <main class="boot" role="status" aria-live="polite">
      <span class="boot-mark"><Icon name="logo" size={22} /></span>
      <span class="boot-bar" aria-hidden="true"></span>
      <span class="sr-only">Opening workspace…</span>
    </main>
  {/if}
{:else}
  <div class={['app', interacting && 'dragging', focusView && 'focus-mode']}>
    <header class="topbar">
      {#if focusView}
        <div class="focus-tab">
          <Button class="focus-exit" variant="ghost" onclick={exitFocus} aria-label="Return to canvas overview (Escape)">
            <Icon name="back" size={17} />Overview<kbd>Esc</kbd>
          </Button>
        </div>
      {:else}
        <div class="brand">
          <span class="brand-mark"><Icon name="logo" size={24} /></span>
          <span class="brand-name">cairn</span>
          <span class="brand-sep" aria-hidden="true">/</span>
          <span class="brand-canvas" title={project.canvas.name}>{project.canvas.name}</span>
          <span class="conn conn-{conn}" role="status" aria-label={connTitle} title={connTitle}>
            <span class="conn-dot"></span>
            {#if conn !== 'online'}<span class="conn-text">{connLabel}</span>{/if}
          </span>
        </div>
        <nav class="view-tabs" aria-label="Project views">
          {#each VIEWS as item (item.id)}
            <button
              type="button"
              class={['view-tab', view === item.id && 'active']}
              aria-current={view === item.id ? 'page' : undefined}
              onclick={() => setView(item.id)}
            >
              <Icon name={item.id} size={17} />
              {item.label}
            </button>
          {/each}
        </nav>
      {/if}

      <button
        type="button"
        class="search-trigger"
        onclick={openPalette}
        aria-label="Open command palette"
        aria-haspopup="dialog"
        title={`Search and run commands (${modKey}+K)`}
      >
        <Icon name="search" size={17} />
        <span class="search-label">Search or run a command</span>
        <span class="search-keys"><kbd>{modKey}</kbd><kbd>K</kbd></span>
      </button>

      <div class="topbar-actions">
        <Button variant="ghost" size="icon" aria-label="Settings" title="Settings" onclick={() => settingsOpen = true}>
          <Icon name="settings" size={18} />
        </Button>
        <span class="theme-picker" title={`Theme: ${$themePreference}`}>
          <Icon name={$themePreference === 'light' ? 'sun' : $themePreference === 'dark' ? 'moon' : 'monitor'} size={17} />
          <Icon name="collapse" size={12} />
          <select
            class="theme-select"
            aria-label="Theme"
            title={`Theme: ${$themePreference}`}
            value={$themePreference}
            onchange={handleThemeChange}
          >
            <option value="system">System default</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </span>

        {#if view === 'workspace'}
          <Button variant="ghost" size="icon" class="icon-btn help-btn" onclick={openHelp} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
            <Icon name="keyboard" size={19} />
          </Button>
          {#if !focusView}
            <span class="divider"></span>
            <Button
              class="group-btn"
              onclick={() => groupSelection()}
              aria-label={selectedIds.length ? 'Group selected tiles' : 'New group frame'}
              title={selectedIds.length ? `Group selected tiles (${modKey}+G)` : `New group frame (${modKey}+G) · Shift-click tile titles to select`}
            >
              <Icon name="group" size={16} />
              <span class="group-btn-label">Group</span>
              {#if selectedIds.length > 1}
                <span class="selection-count">{selectedIds.length}</span>
              {/if}
            </Button>
            <Button class="new-btn" variant="primary" onclick={openNewTile} aria-label="New tile" aria-haspopup="dialog" title="New tile (N)">
              <Icon name="plus" size={17} />
              <span class="new-label">New tile</span>
            </Button>
          {/if}
        {/if}
      </div>
    </header>

    <div class="shell-body">
      <section
        class="view-panel"
        hidden={view !== 'workspace'}
        inert={view !== 'workspace'}
        aria-label="Workspace"
      >
        <div
          class={[
            'canvas-viewport',
            isFocus && 'focus-mode',
            panning && 'panning',
            spaceDown && !panning && !isFocus && 'space-pan',
          ]}
          role="application"
          aria-label="Spatial workspace canvas"
          tabindex="-1"
          bind:this={viewportEl}
          {@attach mediaDrop}
          onpointerdown={handleViewportPointerDown}
          oncontextmenu={event => {
            if (isFocus || !(event.target instanceof Element)) return
            if (event.altKey || interaction) { event.preventDefault(); return }
            if (event.target.closest('.tile, .group-frame, button, input, textarea, select')) return
            event.preventDefault()
            pie ??= { x: event.clientX, y: event.clientY }
          }}
          style={canvasStyle}
        >
      <div class="world" style={worldStyle}>
        {#each canvasGroups as group (group.id)}
          <GroupFrame
            {group}
            selected={selectedGroupId === group.id}
            preview={groupPreview && groupPreview.id === group.id ? groupPreview.rect : null}
            ondragstart={startGroupDrag}
            onresizestart={startGroupResize}
            onselect={selectGroup}
            onupdate={updateGroup}
            ondelete={removeGroup}
          />
        {/each}

        {#if links.length > 0}
          <svg class="links" aria-hidden="true" focusable="false">
            {#each links as link (link.key)}
              <path class="link {link.kind}" d={link.d} />
            {/each}
          </svg>
        {/if}

        <Handoffs bind:this={handoffs} {project} previews={tilePreviews} zoom={viewport.zoom} hidden={isFocus || view !== 'workspace'} />

        {#each ordered as tile (tile.id)}
          <TileFrame
            {tile}
            {project}
            zoom={viewport.zoom}
            focused={focusedId === tile.id}
            selected={selectedIds.includes(tile.id)}
            {altHeld}
            preview={tilePreviews[tile.id] ?? null}
            connectionTarget={handoffs?.target(tile)}
            onconnect={(source, event) => event ? handoffs?.start(event, source) : handoffs?.pick(source)}
            ondragstart={startTileDrag}
            onresizestart={startTileResize}
            onselect={selectTile}
            ontoggle={toggleTileSelection}
            onfocus={(target) => enterFocus(target.id)}
            onminimize={toggleMinimize}
            ondelete={removeTile}
          />
        {/each}
      </div>

      {#if ordered.length === 0 && canvasGroups.length === 0}
        <div class="empty-canvas">
          <div class="empty-card">
            <span class="empty-mark"><Icon name="workspace" size={26} /></span>
            <h2 class="empty-title">Start with a tile</h2>
            <p class="empty-copy">Run an agent, open a page, or track issues on your canvas.</p>
            <Button class="new-btn" variant="primary" onclick={openNewTile}>
              <Icon name="plus" size={17} />New tile
            </Button>
            <button type="button" class="empty-keys" onclick={openHelp}>
              <Icon name="keyboard" size={17} />Keyboard shortcuts
            </button>
          </div>
        </div>
      {/if}
        </div>
        {#if !isFocus}
          <div class="zoom-group" role="group" aria-label="Canvas zoom">
            <Button variant="ghost" size="icon" class="icon-btn" onclick={() => zoomBy(1 / 1.2)} aria-label="Zoom out" title="Zoom out (−)">
              <Icon name="minus" size={17} />
            </Button>
            <button type="button" class="zoom-readout" onclick={resetZoom} aria-label="Reset zoom to 100%" title="Reset zoom (0)">
              {formatZoom(viewport.zoom)}
            </button>
            <Button variant="ghost" size="icon" class="icon-btn" onclick={() => zoomBy(1.2)} aria-label="Zoom in" title="Zoom in (+)">
              <Icon name="plus" size={17} />
            </Button>
            <span class="divider"></span>
            <Button variant="ghost" size="icon" class="icon-btn" onclick={() => fitAll()} aria-label="Fit all tiles and groups" title="Fit all (F)">
              <Icon name="fit" size={17} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              class="icon-btn"
              onclick={() => (snapToGrid = !snapToGrid)}
              aria-label="Snap to grid"
              aria-pressed={snapToGrid}
              title={snapToGrid ? 'Disable grid snapping' : 'Enable grid snapping'}
            >
              <Icon name="snap" size={17} />
            </Button>
          </div>
        {/if}
      </section>

      {#if issuesMounted}
        <section
          class="view-panel"
          hidden={view !== 'issues'}
          inert={view !== 'issues'}
          aria-label="Issues"
        >
          <TicketBoardTile />
        </section>
      {/if}

      {#if view === 'commits'}
        <section class="view-panel" aria-label="Commit graph">
          <CommitGraph />
        </section>
      {/if}

      {#if view === 'artifacts'}
        <section class="view-panel" aria-label="Artifacts">
          {#key artifactId}
            <Artifacts initialId={artifactId} />
          {/key}
        </section>
      {/if}

      {#if view === 'activity'}
        <section class="view-panel" aria-label="Activity">
          <TimelineTile />
        </section>
      {/if}

    </div>

    {#if settingsOpen}
      <Settings onclose={() => settingsOpen = false} />
    {/if}
    {#if paletteOpen}
      <CommandPalette
        {project}
        {commands}
        onclose={() => (paletteOpen = false)}
        onpick={pickHit}
        onreveal={revealFromPalette}
      />
    {/if}

    {#if pie}
      <CanvasMenu {...pie} onchoose={chooseCanvasAction} onclose={() => pie = null} />
    {/if}
    {#if newTileOpen}
      <NewTileDialog {project} initialKind={paneKind} onclose={() => (newTileOpen = false)} oncreated={handleTileCreated} />
    {/if}

    {#if helpOpen}
      <HelpDialog onclose={() => (helpOpen = false)} />
    {/if}

    <div class="job-notices" role="log" aria-label="Notifications" aria-live="polite">
      {#each $jobNotices as job (job.id)}
        <JobNotification {job} {project} />
      {/each}
      {#if toast}
        {#key toast.id}
          <div class="toast" role="status" aria-live="polite">
            <span class="toast-icon {toast.kind}"><Icon name={toast.kind === 'error' ? 'alert' : toast.kind === 'success' ? 'check' : 'artifacts'} size={15} /></span>
            <span class="toast-msg" title={toast.message}>{toast.message}</span>
            <button type="button" class="toast-close" aria-label="Dismiss" onclick={() => toast = null}>
              <Icon name="close" size={12} />
            </button>
          </div>
        {/key}
      {/if}
    </div>
  </div>
{/if}

<style>
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .app {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    color: var(--text);
    overflow: hidden;
  }

  .app.dragging {
    user-select: none;
  }

  /* ── top bar ─────────────────────────────────────────── */

  .topbar {
    flex: none;
    position: relative;
    z-index: var(--z-chrome);
    display: flex;
    align-items: center;
    gap: 14px;
    min-height: 60px;
    padding: 10px 18px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.035);
    user-select: none;
  }

  .focus-mode .topbar {
    min-height: 46px;
    padding: 6px 12px;
  }

  .view-tabs {
    display: flex;
    gap: 2px;
    align-items: center;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .view-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    height: 35px;
    padding: 0 11px;
    border: 0;
    border-radius: var(--r-md);
    background: transparent;
    color: var(--muted);
    font-size: var(--fs-md);
    font-weight: 520;
    white-space: nowrap;
    transition:
      background var(--dur) var(--ease-out),
      color var(--dur) var(--ease-out);
  }

  .view-tab:hover {
    background: var(--hover);
    color: var(--text);
  }

  .view-tab.active {
    color: var(--text);
    background: var(--surface-2);
    font-weight: 600;
  }

  .view-tab.active :global(.icon) {
    color: var(--accent);
    stroke-width: 2;
  }

  .shell-body {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }

  .view-panel {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .view-panel[hidden] {
    display: flex;
    visibility: hidden;
    pointer-events: none;
  }

  .brand {
    display: flex;
    align-items: center;
    min-width: 0;
    gap: 8px;
    border-right: 1px solid var(--border);
    padding-right: 20px;
  }

  .brand-mark,
  .boot-mark {
    color: var(--accent);
  }

  .brand-mark :global(svg),
  .boot-mark:not(.danger) :global(svg) {
    fill: currentColor;
    stroke: none;
  }

  .brand-name {
    font-size: 19px;
    font-weight: 720;
    letter-spacing: -0.055em;
  }

  .brand-sep {
    margin: 0 2px;
    color: var(--border-strong);
    font-size: 18px;
    font-weight: 400;
  }

  .brand-canvas {
    min-width: 0;
    max-width: 11vw;
    color: var(--text-2);
    font-size: var(--fs-md);
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .conn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-xs);
    color: var(--warn);
  }

  .conn-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    box-shadow: 0 0 0 3px var(--warn-soft);
  }

  .conn-online .conn-dot {
    background: var(--ok);
    box-shadow: 0 0 0 3px var(--ok-soft);
  }

  .conn-connecting .conn-dot {
    animation: pulse 1.2s ease-in-out infinite;
  }

  .search-trigger {
    flex: 0 1 310px;
    min-width: 180px;
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
    height: 34px;
    padding: 0 7px 0 10px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--surface-sunken);
    color: var(--muted);
    font-size: var(--fs-md);
    text-align: left;
    transition:
      background var(--dur) var(--ease-out),
      border-color var(--dur) var(--ease-out),
      color var(--dur) var(--ease-out);
  }

  .search-trigger:hover {
    background: var(--surface-2);
    border-color: var(--border-strong);
    color: var(--text);
  }

  .search-label {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .search-keys {
    display: inline-flex;
    gap: 3px;
    flex: none;
  }

  .search-keys kbd {
    background: var(--surface-raised);
    border-bottom-color: var(--border);
  }

  .topbar-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .theme-picker {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 34px;
    padding: 0 7px;
    gap: 3px;
    border-radius: var(--r-md);
    color: var(--muted);
    flex: none;
  }

  .theme-picker:hover,
  .theme-picker:has(:focus-visible) {
    background: var(--hover);
    color: var(--text);
  }

  .theme-picker:has(:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .theme-select {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }

  .divider {
    flex: none;
    width: 1px;
    height: 18px;
    background: var(--border);
    margin: 0 5px;
  }

  .selection-count {
    display: grid;
    place-items: center;
    min-width: 18px;
    padding: 0 4px;
    height: 18px;
    border-radius: var(--r-xs);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-xs);
    font-weight: 650;
  }

  .zoom-group {
    position: absolute;
    bottom: max(16px, env(safe-area-inset-bottom));
    left: 50%;
    transform: translateX(-50%);
    z-index: var(--z-chrome);
    display: flex;
    align-items: center;
    gap: 1px;
    padding: 4px;
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    background: var(--surface-raised);
    box-shadow: 0 2px 4px rgb(0 0 0 / 0.05), 0 6px 18px -6px rgb(0 0 0 / 0.14);
  }

  .zoom-readout {
    min-width: 52px;
    height: 34px;
    padding: 0 4px;
    border: 0;
    border-radius: var(--r-md);
    background: transparent;
    color: var(--text-2);
    font-size: var(--fs-md);
    font-weight: 550;
    font-variant-numeric: tabular-nums;
  }

  .zoom-readout:hover {
    background: var(--hover);
    color: var(--text);
  }

  /* ── canvas ──────────────────────────────────────────── */

  .canvas-viewport {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
    background-color: var(--bg);
    cursor: default;
  }

  .canvas-viewport:not(.focus-mode) {
    touch-action: none;
    outline: none;
    background-image: radial-gradient(circle, var(--canvas-dot) 0.85px, transparent 1.15px);
    background-size: var(--dot-size) var(--dot-size);
    background-position: var(--dot-x) var(--dot-y);
  }

  .canvas-viewport:global([data-dropping]) {
    outline: 2px solid var(--accent);
    outline-offset: -3px;
  }

  .canvas-viewport.panning {
    cursor: grabbing;
  }

  .canvas-viewport.space-pan {
    cursor: grab;
  }

  .world {
    position: absolute;
    left: 0;
    top: 0;
    width: 0;
    height: 0;
    transform-origin: 0 0;
  }

  .canvas-viewport.focus-mode .world {
    width: 100%;
    height: 100%;
  }

  .links {
    position: absolute;
    left: 0;
    top: 0;
    width: 1px;
    height: 1px;
    overflow: visible;
    pointer-events: none;
    z-index: 0;
  }

  .link {
    fill: none;
    stroke: var(--canvas-link);
    stroke-width: 1.25;
    stroke-dasharray: 3 6;
    stroke-linecap: round;
    vector-effect: non-scaling-stroke;
  }

  .link.msg {
    stroke: color-mix(in oklab, var(--accent) 38%, transparent);
    stroke-dasharray: 1 6;
  }

  .canvas-viewport.focus-mode :global(.group-frame),
  .canvas-viewport.focus-mode :global(.tile:not(.focused)),
  .canvas-viewport.focus-mode .links {
    display: none;
  }

  /* ── empty / boot ────────────────────────────────────── */

  .empty-canvas {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 20px;
    pointer-events: none;
    z-index: 5;
  }

  .empty-card {
    pointer-events: auto;
    width: min(350px, 100%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 28px;
    border: 1px solid var(--border);
    border-radius: var(--r-xl);
    background: var(--surface);
    box-shadow: var(--shadow-tile);
    text-align: center;
  }

  .empty-mark,
  .boot-mark {
    width: 48px;
    height: 48px;
    display: grid;
    place-items: center;
    border-radius: var(--r-lg);
    background: var(--accent-soft);
    color: var(--accent);
    margin-bottom: 6px;
  }

  .empty-title {
    margin: 0;
    font-size: 19px;
    font-weight: 620;
    letter-spacing: -0.025em;
  }

  .empty-copy {
    margin: 0 0 10px;
    font-size: var(--fs-md);
    line-height: 1.5;
    color: var(--muted);
  }

  .empty-keys {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
    background: transparent;
    border: 0;
    padding: 5px;
    font-size: var(--fs-sm);
  }

  .empty-keys:hover {
    color: var(--text);
  }

  .boot {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 24px;
    background: var(--bg);
    color: var(--text);
    text-align: center;
  }

  .boot-mark.danger {
    color: var(--danger);
  }

  .boot-title {
    margin: 0;
    font-size: var(--fs-lg);
    font-weight: 600;
  }

  .boot-copy {
    margin: 0 0 8px;
    max-width: 420px;
    font-size: var(--fs-sm);
    line-height: 1.5;
    color: var(--muted);
  }

  .boot-bar {
    position: relative;
    width: 96px;
    height: 2px;
    border-radius: 2px;
    background: var(--border);
    overflow: hidden;
  }

  .boot-bar::after {
    content: '';
    position: absolute;
    inset: 0;
    width: 40%;
    border-radius: 2px;
    background: var(--accent);
    animation: slide 1.1s var(--ease-in-out) infinite;
  }

  /* ── toast ───────────────────────────────────────────── */

  .job-notices {
    position: fixed;
    top: max(12px, env(safe-area-inset-top));
    right: max(12px, env(safe-area-inset-right));
    z-index: var(--z-toast);
    width: min(344px, calc(100% - 24px));
    display: grid;
    gap: 8px;
    pointer-events: none;
  }

  .toast {
    min-width: 0;
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 50px;
    padding: 8px 10px 8px 16px;
    border-radius: 17px;
    border: 1px solid var(--border-strong);
    background: var(--surface-raised);
    color: var(--text);
    font-size: var(--fs-sm);
    box-shadow: var(--shadow-pop);
    animation: toast-in var(--dur-slow) var(--ease-out);
  }

  .toast-icon { display: inline-flex; color: var(--muted); }
  .toast-icon.error { color: var(--danger); }
  .toast-icon.success { color: var(--ok); }

  .toast-msg {
    min-width: 0;
    flex: 1;
    overflow-wrap: anywhere;
    max-height: 8em;
    overflow: auto;
  }

  .toast-close {
    flex: none;
    width: 24px;
    height: 24px;
    padding: 0;
    display: grid;
    place-items: center;
    border-radius: var(--r-sm);
    border: 0;
    background: transparent;
    color: var(--muted);
  }

  .toast-close:hover {
    background: var(--hover);
    color: var(--text);
  }

  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }

  @keyframes slide {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(250%);
    }
  }

  @keyframes toast-in {
    from {
      opacity: 0;
      transform: translateX(12px);
    }
  }

  /* ── responsive ──────────────────────────────────────── */

  @media (max-width: 1250px) {
    .topbar {
      gap: 8px;
      padding-inline: 12px;
    }

    .brand {
      padding-right: 14px;
    }

    .view-tab {
      gap: 5px;
      padding-inline: 8px;
    }

    .search-keys,
    .conn-text {
      display: none;
    }
  }

  @media (min-width: 961px) and (max-width: 1230px), (max-width: 680px) {
    .search-trigger {
      flex: 0 0 34px;
      min-width: 34px;
      justify-content: center;
      padding: 0;
      border-color: transparent;
      background: transparent;
    }

    .search-label {
      display: none;
    }
  }

  @media (max-width: 960px) {
    .topbar {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 30vw) auto;
      row-gap: 6px;
      padding: 8px 12px;
    }

    .view-tabs {
      grid-column: 1 / -1;
      grid-row: 2;
    }

    .brand {
      padding: 0;
      border: 0;
    }

    .brand-canvas {
      max-width: 18vw;
    }

    .search-trigger {
      width: 100%;
      min-width: 0;
    }
  }

  @media (max-width: 680px) {
    .topbar {
      grid-template-columns: minmax(0, 1fr) 34px auto;
      gap: 4px;
      padding-inline: 8px;
    }

    .topbar-actions {
      gap: 4px;
    }

    .topbar-actions :global(.help-btn),
    .topbar-actions .divider,
    .theme-picker :global(svg:last-of-type) {
      display: none;
    }

    .theme-picker {
      width: 34px;
      padding: 0;
    }

    .view-tab {
      flex: auto;
      padding-inline: 4px;
    }

    .zoom-group {
      --button-height: 38px;
    }
  }

  @media (max-width: 510px) {
    .brand {
      gap: 6px;
    }

    .brand-sep,
    .brand-canvas,
    .view-tab :global(.icon),
    .topbar-actions :global(.group-btn .icon) {
      display: none;
    }

    .topbar-actions :global(.btn) {
      padding-inline: 9px;
      gap: 4px;
    }

    .brand-name {
      font-size: 17px;
    }

    .view-tab {
      font-size: var(--fs-sm);
    }
  }

  @media (max-width: 359px) {
    .brand-name,
    .conn {
      display: none;
    }
  }
</style>
