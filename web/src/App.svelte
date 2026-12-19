<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { get } from 'svelte/store'
  import type { ProjectState, SearchHit, Tile, Viewport } from '../../packages/shared'
  import CommandPalette from './lib/canvas/CommandPalette.svelte'
  import HelpDialog from './lib/canvas/HelpDialog.svelte'
  import Icon from './lib/canvas/Icon.svelte'
  import NewTileDialog from './lib/canvas/NewTileDialog.svelte'
  import TileFrame from './lib/canvas/TileFrame.svelte'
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
    zoomAt,
    type Rect,
    type ResizeEdge,
  } from './lib/canvas/math'
  import { computeTileLinks, orderedTiles, tileRect } from './lib/canvas/model'
  import type { PaletteCommand } from './lib/canvas/palette'
  import { measureTile, playFocusIn, playFocusOut } from './lib/design/focusZoom'
  import { searchHitTarget } from './lib/canvas/refs'
  import {
    bringToFront,
    connection,
    deleteTile,
    errorMessage,
    focusRequest,
    getTile,
    notice,
    notify,
    openRef,
    refresh,
    saveTile,
    saveViewport,
    setLiveViewport,
    state as projectState,
    type ConnectionStatus,
    type FocusRequest,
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

  let project = $state<ProjectState | null>(null)
  let loading = $state(true)
  let loadError = $state<string | null>(null)
  let viewport = $state<Viewport>({ x: 0, y: 0, zoom: 1 })
  let selectedId = $state<string | null>(null)
  let focusedId = $state<string | null>(null)
  let paletteOpen = $state(false)
  let newTileOpen = $state(false)
  let helpOpen = $state(false)
  let conn = $state<ConnectionStatus>('connecting')
  let toast = $state<{ id: number; message: string } | null>(null)
  let preview = $state<{ id: string; rect: Rect } | null>(null)
  let viewportEl = $state<HTMLDivElement | null>(null)
  let panning = $state(false)
  let interacting = $state(false)
  let spaceDown = $state(false)
  let altHeld = $state(false)

  let viewportReady = false
  let interaction: Interaction | null = null
  let saveViewportTimer: ReturnType<typeof setTimeout> | null = null
  let saveViewportPending: Viewport | null = null

  const modKey =
    typeof navigator !== 'undefined' &&
    /Mac|iPhone|iPad|iPod/i.test(`${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`)
      ? '⌘'
      : 'Ctrl'

  const ordered = $derived(project ? orderedTiles(project.canvas.tiles) : [])
  const focusedTile = $derived(
    project && focusedId
      ? (project.canvas.tiles.find((tile) => tile.id === focusedId) ?? null)
      : null,
  )
  const isFocus = $derived(focusedTile !== null)
  const links = $derived(
    project
      ? computeTileLinks(project, preview ? { tileId: preview.id, rect: preview.rect } : null)
      : [],
  )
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
    if (persist && viewportReady) scheduleViewportSave()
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

  function handleFocusRequest(request: FocusRequest): void {
    const tile = getTile(request.id)
    if (!tile) return
    paletteOpen = false
    newTileOpen = false
    helpOpen = false
    selectedId = tile.id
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

  function selectTile(tile: Tile): void {
    if (selectedId !== tile.id) selectedId = tile.id
    bringToFront(tile.id)
  }

  function enterFocus(id: string): void {
    if (!project) return
    const tile = project.canvas.tiles.find((entry) => entry.id === id)
    if (!tile) return
    if (interaction) cancelInteraction()
    paletteOpen = false
    newTileOpen = false
    helpOpen = false
    selectedId = id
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
    if (selectedId === tile.id) selectedId = null
    if (preview?.id === tile.id) {
      preview = null
      interaction = null
      interacting = false
    }
    deleteTile(tile.id).catch((err: unknown) => {
      notify(`Could not remove the tile: ${errorMessage(err)}`)
    })
  }

  function handleTileCreated(tile: Tile, options: { focus: boolean }): void {
    newTileOpen = false
    selectTile(tile)
    if (options.focus) enterFocus(tile.id)
    else revealTile(tile)
  }

  function revealTile(tile: Tile): void {
    const { w, h } = viewportSize()
    applyViewport(fitRect(tileRect(tile), w, h, 72, 1))
  }

  function jumpToTile(index: number): void {
    if (!project) return
    const tile = orderedTiles(project.canvas.tiles)[index]
    if (!tile) return
    selectedId = tile.id
    bringToFront(tile.id)
    revealTile(tile)
    if (focusedId) setFocus(tile.id)
  }

  function zoomBy(factor: number): void {
    const { w, h } = viewportSize()
    applyViewport(zoomAt(viewport, w / 2, h / 2, factor))
  }

  function resetZoom(): void {
    const { w, h } = viewportSize()
    applyViewport(zoomAt(viewport, w / 2, h / 2, 1 / viewport.zoom))
  }

  function fitAll(): void {
    if (!project) return
    const { w, h } = viewportSize()
    applyViewport(fitRects(project.canvas.tiles.map(tileRect), w, h, 64, 1))
  }

  function openPalette(): void {
    newTileOpen = false
    helpOpen = false
    paletteOpen = true
  }

  function openNewTile(): void {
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
    exitFocus()
    selectTile(tile)
    revealTile(tile)
  }

  function toggleFocusSelected(): void {
    if (focusedId) exitFocus()
    else if (selectedId) enterFocus(selectedId)
  }

  const commands = $derived.by((): PaletteCommand[] => {
    const selected = selectedId ? (project?.canvas.tiles.find((t) => t.id === selectedId) ?? null) : null
    const list: PaletteCommand[] = [
      { id: 'new-tile', label: 'New tile…', icon: 'plus', keys: ['N'], run: openNewTile },
      { id: 'fit', label: 'Fit all tiles in view', icon: 'fit', keys: ['F'], run: fitAll },
      { id: 'zoom-reset', label: 'Reset zoom to 100%', icon: 'search', keys: ['0'], run: resetZoom },
      { id: 'zoom-in', label: 'Zoom in', icon: 'plus', keys: ['+'], run: () => zoomBy(1.2) },
      { id: 'zoom-out', label: 'Zoom out', icon: 'minus', keys: ['−'], run: () => zoomBy(1 / 1.2) },
      { id: 'help', label: 'Keyboard shortcuts', icon: 'keyboard', keys: ['?'], run: openHelp },
    ]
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
        command.run()
      },
    }))
  })

  function pickHit(hit: SearchHit): void {
    paletteOpen = false
    const target = searchHitTarget(hit)
    if (!target) return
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
    if (event.button === 1 || (event.button === 0 && spaceDown)) {
      event.preventDefault()
      beginPan(event, false)
      return
    }
    if (event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('.tile')) return
    event.preventDefault()
    beginPan(event, true)
  }

  function startTileDrag(event: PointerEvent, tile: Tile): void {
    if (isFocus || spaceDown || event.button !== 0) return
    selectTile(tile)
    const latest = getTile(tile.id) ?? tile
    const startRect: Rect = { x: latest.x, y: latest.y, w: latest.w, h: latest.h }
    preview = { id: latest.id, rect: startRect }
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
    capturePointer(event.pointerId)
  }

  function startTileResize(event: PointerEvent, tile: Tile, edge: ResizeEdge): void {
    if (isFocus || event.button !== 0 || tile.minimized !== 0) return
    selectTile(tile)
    const latest = getTile(tile.id) ?? tile
    const startRect: Rect = { x: latest.x, y: latest.y, w: latest.w, h: latest.h }
    preview = { id: latest.id, rect: startRect }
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

  function cancelInteraction(): void {
    const wasPan = interaction?.mode === 'pan'
    interaction = null
    preview = null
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
    if (current.mode === 'move') {
      preview = { id: current.tileId, rect: moveRect(current.startRect, dx, dy, GRID_SIZE) }
    } else {
      preview = {
        id: current.tileId,
        rect: resizeRect(current.startRect, current.edge, dx, dy, {
          minW: MIN_TILE_W,
          minH: MIN_TILE_H,
          grid: GRID_SIZE,
        }),
      }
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
      if (!current.moved && current.deselect) selectedId = null
      flushViewportSave()
      return
    }
    const finalRect = preview && preview.id === current.tileId ? preview.rect : null
    preview = null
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
    preview = null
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
      Boolean(target.closest('button, a[href], summary, [role="button"], [role="link"]'))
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
    const key = event.key
    const mod = event.ctrlKey || event.metaKey
    if (key === 'Alt') altHeld = true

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
      if (focusedId) {
        exitFocus()
        event.preventDefault()
        return
      }
      if (selectedId) {
        selectedId = null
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

    if (mod && event.shiftKey && !event.altKey && key.toLowerCase() === 'f') {
      event.preventDefault()
      toggleFocusSelected()
      return
    }

    if (isEditableTarget(event.target)) return

    if (event.altKey && !mod && !event.shiftKey && /^[1-9]$/.test(key)) {
      event.preventDefault()
      jumpToTile(Number(key) - 1)
      return
    }

    if (isInteractiveTarget(event.target)) return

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
    if (selectedId && !ids.has(selectedId)) selectedId = null
    if (focusedId && !ids.has(focusedId)) focusedId = null
    if (preview && !ids.has(preview.id)) preview = null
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
/>

{#if !project}
  {#if loadError}
    <main class="boot" role="alert">
      <span class="boot-mark danger"><Icon name="alert" size={20} /></span>
      <h1 class="boot-title">Cannot reach the project hub</h1>
      <p class="boot-copy">{loadError}</p>
      <button type="button" class="btn" onclick={retryLoad}>
        <Icon name="refresh" size={14} /><span>Retry</span>
      </button>
    </main>
  {:else}
    <main class="boot" role="status" aria-live="polite">
      <span class="boot-mark"><Icon name="logo" size={22} /></span>
      <span class="boot-bar" aria-hidden="true"></span>
      <span class="sr-only">Opening workspace…</span>
    </main>
  {/if}
{:else}
  <div class={['app', interacting && 'dragging', isFocus && 'focus-mode']}>
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark"><Icon name="logo" size={16} /></span>
        <span class="brand-name">cairn</span>
        <span class="brand-sep" aria-hidden="true">/</span>
        <span class="brand-canvas" title={project.canvas.name}>{project.canvas.name}</span>
      </div>

      <button type="button" class="search-trigger" onclick={openPalette} aria-label="Open command palette">
        <Icon name="search" size={14} />
        <span class="search-label">Jump to tile, search, run a command</span>
        <span class="search-keys"><kbd>{modKey}</kbd><kbd>K</kbd></span>
      </button>

      <div class="topbar-actions">
        {#if conn === 'online'}
          <span class="conn-dot online" role="status" title={connTitle} aria-label={connTitle}></span>
        {:else}
          <span class="conn conn-{conn}" role="status" aria-live="polite" title={connTitle}>
            <span class="conn-dot" aria-hidden="true"></span>
            <span class="conn-text">{connLabel}</span>
          </span>
        {/if}

        <div class="zoom-group" role="group" aria-label="Canvas zoom">
          <button type="button" class="icon-btn" onclick={() => zoomBy(1 / 1.2)} aria-label="Zoom out" title="Zoom out (−)">
            <Icon name="minus" size={14} />
          </button>
          <button type="button" class="zoom-readout" onclick={resetZoom} aria-label="Reset zoom to 100%" title="Reset zoom (0)">
            {formatZoom(viewport.zoom)}
          </button>
          <button type="button" class="icon-btn" onclick={() => zoomBy(1.2)} aria-label="Zoom in" title="Zoom in (+)">
            <Icon name="plus" size={14} />
          </button>
          <button type="button" class="icon-btn" onclick={fitAll} aria-label="Fit all tiles" title="Fit all tiles (F)">
            <Icon name="fit" size={13} />
          </button>
        </div>

        <button type="button" class="icon-btn help-btn" onclick={openHelp} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
          <Icon name="keyboard" size={15} />
        </button>

        <button type="button" class="btn new-btn" onclick={openNewTile} aria-label="New tile" title="New tile (N)">
          <Icon name="plus" size={14} />
          <span class="new-label">New tile</span>
        </button>
      </div>
    </header>

    <div
      class={[
        'canvas-viewport',
        isFocus && 'focus-mode',
        panning && 'panning',
        spaceDown && !panning && !isFocus && 'space-pan',
      ]}
      role="application"
      aria-label="Spatial workspace canvas"
      bind:this={viewportEl}
      onpointerdown={handleViewportPointerDown}
      style={canvasStyle}
    >
      <div class="world" style={worldStyle}>
        {#if links.length > 0}
          <svg class="links" aria-hidden="true" focusable="false">
            {#each links as link (link.key)}
              <path class="link {link.kind}" d={link.d} />
            {/each}
          </svg>
        {/if}

        {#each ordered as tile, index (tile.id)}
          <TileFrame
            {tile}
            {project}
            zoom={viewport.zoom}
            focused={focusedId === tile.id}
            selected={selectedId === tile.id}
            badge={altHeld && !isFocus && index < 9 ? index + 1 : null}
            preview={preview && preview.id === tile.id ? preview.rect : null}
            ondragstart={startTileDrag}
            onresizestart={startTileResize}
            onselect={selectTile}
            onfocus={(target) => enterFocus(target.id)}
            onminimize={toggleMinimize}
            ondelete={removeTile}
          />
        {/each}
      </div>

      {#if ordered.length === 0}
        <div class="empty-canvas">
          <div class="empty-card">
            <span class="empty-mark"><Icon name="logo" size={20} /></span>
            <h2 class="empty-title">Empty canvas</h2>
            <p class="empty-copy">Spawn an agent, open a page, or pin a ticket board.</p>
            <button type="button" class="btn new-btn" onclick={openNewTile}>
              <Icon name="plus" size={14} /><span>New tile</span><kbd>N</kbd>
            </button>
            <dl class="empty-keys">
              <div><dt><kbd>{modKey}</kbd><kbd>K</kbd></dt><dd>palette</dd></div>
              <div><dt><kbd>Wheel</kbd></dt><dd>zoom</dd></div>
              <div><dt><kbd>Space</kbd></dt><dd>+ drag to pan</dd></div>
              <div><dt><kbd>Enter</kbd></dt><dd>focus-zoom</dd></div>
              <div><dt><kbd>Alt</kbd><kbd>1–9</kbd></dt><dd>jump</dd></div>
              <div><dt><kbd>?</kbd></dt><dd>all keys</dd></div>
            </dl>
          </div>
        </div>
      {/if}
    </div>

    {#if isFocus}
      <div class="focus-tab">
        <button type="button" class="focus-exit" onclick={exitFocus} aria-label="Return to canvas overview (Escape)">
          <Icon name="exit" size={13} />
          <span>Overview</span>
          <kbd>Esc</kbd>
        </button>
      </div>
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

    {#if newTileOpen}
      <NewTileDialog {project} onclose={() => (newTileOpen = false)} oncreated={handleTileCreated} />
    {/if}

    {#if helpOpen}
      <HelpDialog onclose={() => (helpOpen = false)} />
    {/if}

    {#if toast}
      {#key toast.id}
        <div class="toast" role="status" aria-live="polite">
          <span class="toast-icon"><Icon name="alert" size={14} /></span>
          <span class="toast-msg" title={toast.message}>{toast.message}</span>
          <button type="button" class="toast-close" aria-label="Dismiss" onclick={() => (toast = null)}>
            <Icon name="close" size={12} />
          </button>
        </div>
      {/key}
    {/if}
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
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 440px) minmax(0, 1fr);
    align-items: center;
    gap: 12px;
    height: 44px;
    padding: 0 10px 0 14px;
    background: var(--bg);
    border-bottom: 1px solid var(--border-faint);
  }

  .app.focus-mode .topbar {
    display: none;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    font-size: var(--fs-md);
  }

  .brand-mark {
    display: inline-flex;
    color: var(--accent);
    flex: none;
  }

  .brand-name {
    font-weight: 650;
    letter-spacing: 0.01em;
  }

  .brand-sep {
    color: var(--faint);
  }

  .brand-canvas {
    min-width: 0;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .search-trigger {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 30px;
    padding: 0 6px 0 10px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--surface-sunken);
    color: var(--faint);
    font-size: var(--fs-sm);
    text-align: left;
    transition:
      border-color var(--dur) var(--ease-out),
      color var(--dur) var(--ease-out);
  }

  .search-trigger:hover {
    border-color: var(--border-strong);
    color: var(--muted);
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

  .topbar-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    justify-self: end;
  }

  .conn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 9px;
    border-radius: var(--r-pill);
    background: var(--warn-soft);
    color: var(--warn);
    font-size: var(--fs-xs);
    white-space: nowrap;
  }

  .conn-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    flex: none;
  }

  .conn-dot.online {
    margin: 0 6px;
    background: var(--ok);
    opacity: 0.7;
  }

  .conn-connecting .conn-dot {
    animation: pulse 1.2s ease-in-out infinite;
  }

  .zoom-group {
    display: inline-flex;
    align-items: center;
    height: 30px;
    padding: 2px;
    border-radius: var(--r-md);
    border: 1px solid var(--border-faint);
  }

  .zoom-readout {
    min-width: 46px;
    height: 24px;
    padding: 0 4px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--muted);
    font-family: var(--mono);
    font-size: var(--fs-xs);
    font-variant-numeric: tabular-nums;
  }

  .zoom-readout:hover {
    background: var(--hover);
    color: var(--text);
  }

  .icon-btn {
    width: 30px;
    height: 30px;
    padding: 0;
    display: grid;
    place-items: center;
    border-radius: var(--r-sm);
    border: 0;
    background: transparent;
    color: var(--muted);
    flex: none;
  }

  .zoom-group .icon-btn {
    width: 24px;
    height: 24px;
  }

  .icon-btn:hover {
    background: var(--hover);
    color: var(--text);
  }

  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 30px;
    padding: 0 11px;
    border-radius: var(--r-md);
    border: 1px solid var(--border-strong);
    background: var(--surface-2);
    color: var(--text);
    font-size: var(--fs-sm);
    font-weight: 550;
    white-space: nowrap;
    transition:
      background var(--dur-fast) var(--ease-out),
      border-color var(--dur-fast) var(--ease-out);
  }

  .btn:hover {
    background: var(--surface-3);
    border-color: var(--faint);
  }

  .btn kbd {
    margin-left: 2px;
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
    background-image: radial-gradient(circle, rgb(255 255 255 / 0.07) 0.9px, transparent 1.2px);
    background-size: var(--dot-size) var(--dot-size);
    background-position: var(--dot-x) var(--dot-y);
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
    stroke: rgb(255 255 255 / 0.16);
    stroke-width: 1.25;
    stroke-dasharray: 3 6;
    stroke-linecap: round;
    vector-effect: non-scaling-stroke;
  }

  .link.msg {
    stroke: color-mix(in oklab, var(--accent) 38%, transparent);
    stroke-dasharray: 1 6;
  }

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
    width: min(360px, 100%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    text-align: center;
  }

  .empty-mark,
  .boot-mark {
    width: 40px;
    height: 40px;
    display: grid;
    place-items: center;
    border-radius: var(--r-lg);
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--accent);
    margin-bottom: 6px;
  }

  .empty-title {
    margin: 0;
    font-size: var(--fs-lg);
    font-weight: 600;
  }

  .empty-copy {
    margin: 0 0 10px;
    font-size: var(--fs-sm);
    color: var(--muted);
  }

  .empty-keys {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px 18px;
    margin: 22px 0 0;
    width: 100%;
  }

  .empty-keys div {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-xs);
    color: var(--faint);
  }

  .empty-keys dt {
    display: inline-flex;
    gap: 3px;
    min-width: 64px;
    justify-content: flex-end;
  }

  .empty-keys dd {
    margin: 0;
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

  /* ── focus-zoom ──────────────────────────────────────── */

  .focus-tab {
    position: fixed;
    top: 0;
    left: 50%;
    z-index: var(--z-focus-chrome);
    width: 200px;
    height: 10px;
    transform: translateX(-50%);
    display: flex;
    justify-content: center;
  }

  .focus-exit {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 28px;
    margin-top: 8px;
    padding: 0 6px 0 10px;
    border-radius: var(--r-pill);
    border: 1px solid var(--border-strong);
    background: var(--surface-raised);
    color: var(--text-2);
    font-size: var(--fs-xs);
    box-shadow: var(--shadow-pop);
    opacity: 0;
    transform: translateY(-14px);
    pointer-events: none;
    transition:
      opacity var(--dur) var(--ease-out),
      transform var(--dur) var(--ease-out);
  }

  .focus-tab:hover .focus-exit,
  .focus-exit:hover,
  .focus-exit:focus-visible {
    opacity: 1;
    transform: none;
    pointer-events: auto;
  }

  /* ── toast ───────────────────────────────────────────── */

  .toast {
    position: fixed;
    left: 50%;
    bottom: 18px;
    transform: translateX(-50%);
    z-index: var(--z-toast);
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: min(520px, calc(100vw - 24px));
    height: 34px;
    padding: 0 4px 0 11px;
    border-radius: var(--r-md);
    border: 1px solid var(--border-strong);
    background: var(--surface-raised);
    color: var(--text);
    font-size: var(--fs-sm);
    box-shadow: var(--shadow-pop);
    animation: toast-in var(--dur-slow) var(--ease-out);
  }

  .toast-icon {
    display: inline-flex;
    color: var(--danger);
  }

  .toast-msg {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
      transform: translate(-50%, 6px);
    }
  }

  /* ── responsive ──────────────────────────────────────── */

  @media (max-width: 900px) {
    .topbar {
      grid-template-columns: auto minmax(0, 1fr) auto;
    }

    .brand-sep,
    .brand-canvas,
    .search-keys,
    .help-btn {
      display: none;
    }
  }

  @media (max-width: 620px) {
    .zoom-group,
    .new-label {
      display: none;
    }

    .new-btn {
      width: 30px;
      padding: 0;
    }
  }
</style>
