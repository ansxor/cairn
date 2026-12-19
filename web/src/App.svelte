<script lang="ts">
  import { onMount } from 'svelte'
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
  const connLabel = $derived(
    conn === 'online' ? 'Live' : conn === 'connecting' ? 'Syncing' : 'Reconnecting',
  )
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
    if (focusedId !== tile.id) focusedId = tile.id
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
    focusedId = id
  }

  function exitFocus(): void {
    focusedId = null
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
    if (focusedId) focusedId = tile.id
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

  function handleWindowKeydown(event: KeyboardEvent): void {
    const key = event.key
    const mod = event.ctrlKey || event.metaKey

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
      if (focusedId) exitFocus()
      else if (selectedId) enterFocus(selectedId)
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
    }
  }

  function handleWindowKeyup(event: KeyboardEvent): void {
    if (event.key === ' ') spaceDown = false
  }

  function handleWindowBlur(): void {
    spaceDown = false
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
      <div class="boot-mark danger"><Icon name="alert" size={26} /></div>
      <h1 class="boot-title">Cannot reach the project hub</h1>
      <p class="boot-copy">{loadError}</p>
      <button
        type="button"
        class="add-btn"
        onclick={() => {
          retryLoad()
        }}
      >
        <Icon name="refresh" size={15} /><span>Retry connection</span>
      </button>
    </main>
  {:else}
    <main class="boot" role="status" aria-live="polite">
      <div class="boot-mark"><Icon name="logo" size={30} /></div>
      <h1 class="boot-title">cairn</h1>
      <div class="spinner" aria-hidden="true"></div>
      <p class="boot-copy">Opening your spatial workspace…</p>
    </main>
  {/if}
{:else}
  <div class={['app', interacting ? 'dragging' : '', isFocus ? 'focus-mode' : '']}>
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark"><Icon name="logo" size={19} /></span>
        <span class="brand-name">cairn</span>
        <span class="brand-sep" aria-hidden="true">/</span>
        <span class="brand-canvas" title={project.canvas.name}>{project.canvas.name}</span>
      </div>

      <button
        type="button"
        class="search-trigger"
        onclick={openPalette}
        aria-label="Search workspace"
      >
        <Icon name="search" size={15} />
        <span class="search-label">Search pages, tickets, tiles…</span>
        <kbd class="search-kbd">{modKey} K</kbd>
      </button>

      <div class="topbar-actions">
        <span
          class="conn conn-{conn}"
          role="status"
          aria-live="polite"
          title={connTitle}
        >
          <span class="conn-dot" aria-hidden="true"></span>
          <span class="conn-text">{connLabel}</span>
        </span>

        <div class="zoom-group" role="group" aria-label="Canvas zoom">
          <button
            type="button"
            class="icon-btn"
            onclick={() => zoomBy(1 / 1.2)}
            aria-label="Zoom out"
            title="Zoom out"
          >
            <Icon name="minus" size={15} />
          </button>
          <button
            type="button"
            class="zoom-readout"
            onclick={resetZoom}
            aria-label="Reset zoom to 100%"
            title="Reset zoom"
          >
            {formatZoom(viewport.zoom)}
          </button>
          <button
            type="button"
            class="icon-btn"
            onclick={() => zoomBy(1.2)}
            aria-label="Zoom in"
            title="Zoom in"
          >
            <Icon name="plus" size={15} />
          </button>
          <button
            type="button"
            class="icon-btn"
            onclick={fitAll}
            aria-label="Fit all tiles"
            title="Fit all tiles"
          >
            <Icon name="fit" size={14} />
          </button>
        </div>

        <button
          type="button"
          class="icon-btn help-btn"
          onclick={openHelp}
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts (?)"
        >
          <Icon name="help" size={16} />
        </button>

        <button
          type="button"
          class="add-btn"
          onclick={openNewTile}
          aria-label="New tile"
        >
          <Icon name="plus" size={15} />
          <span class="add-label">New tile</span>
        </button>
      </div>
    </header>

    <div
      class={[
        'canvas-viewport',
        isFocus ? 'focus-mode' : '',
        panning ? 'panning' : '',
        spaceDown && !panning && !isFocus ? 'space-pan' : '',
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

        {#each ordered as tile (tile.id)}
          <TileFrame
            {tile}
            {project}
            zoom={viewport.zoom}
            focused={focusedId === tile.id}
            selected={selectedId === tile.id}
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
            <div class="empty-mark"><Icon name="logo" size={26} /></div>
            <h2 class="empty-title">An empty canvas, ready for your project</h2>
            <p class="empty-copy">
              Spawn an agent, open a page, or drop a ticket board onto the workspace.
            </p>
            <button type="button" class="add-btn" onclick={openNewTile}>
              <Icon name="plus" size={15} /><span>New tile</span>
            </button>
          </div>
        </div>
      {/if}

      <div class="canvas-hint" aria-hidden="true">
        <span><kbd>Wheel</kbd> zoom</span>
        <span><kbd>Space</kbd> + drag pan</span>
        <span><kbd>Enter</kbd> focus</span>
        <span><kbd>Esc</kbd> overview</span>
      </div>
    </div>

    {#if isFocus}
      <button
        type="button"
        class="focus-exit"
        onclick={exitFocus}
        aria-label="Exit focus mode (Escape)"
      >
        <Icon name="exit" size={15} />
        <span>Exit focus</span>
        <kbd>Esc</kbd>
      </button>
    {/if}

    {#if paletteOpen}
      <CommandPalette {project} onclose={() => (paletteOpen = false)} onpick={pickHit} />
    {/if}

    {#if newTileOpen}
      <NewTileDialog
        {project}
        onclose={() => (newTileOpen = false)}
        oncreated={handleTileCreated}
      />
    {/if}

    {#if helpOpen}
      <HelpDialog onclose={() => (helpOpen = false)} />
    {/if}

    {#if toast}
      <div class="toast" role="status" aria-live="polite">
        <Icon name="alert" size={15} />
        <span class="toast-msg">{toast.message}</span>
        <button
          type="button"
          class="toast-close"
          aria-label="Dismiss notification"
          onclick={() => (toast = null)}
        >
          <Icon name="close" size={13} />
        </button>
      </div>
    {/if}
  </div>
{/if}

<style>
  :global(:root) {
    color-scheme: dark;
    --bg: #101018;
    --surface: #181820;
    --surface-raised: #1b1b26;
    --text: #e8e8f0;
    --accent: #78e0c0;
    --muted: #9898a8;
    --border: #303040;
    --danger: #f07a8a;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }

  :global(html),
  :global(body) {
    height: 100%;
  }

  :global(body) {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family:
      system-ui,
      -apple-system,
      'Segoe UI',
      Roboto,
      'Helvetica Neue',
      sans-serif;
    -webkit-font-smoothing: antialiased;
    overflow: hidden;
    overscroll-behavior: none;
  }

  :global(*),
  :global(*::before),
  :global(*::after) {
    box-sizing: border-box;
  }

  :global(button),
  :global(input),
  :global(select),
  :global(textarea) {
    font: inherit;
    color: inherit;
  }

  :global(button) {
    cursor: pointer;
  }

  :global(kbd) {
    font-family: var(--mono);
    font-size: 10.5px;
    line-height: 1;
    padding: 3px 5px;
    border-radius: 5px;
    border: 1px solid var(--border);
    background: rgba(16, 16, 24, 0.72);
    color: var(--muted);
    white-space: nowrap;
  }

  :global(:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  :global(::selection) {
    background: rgba(120, 224, 192, 0.28);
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

  .topbar {
    flex: none;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    min-height: 54px;
    padding: 8px 14px;
    background: rgba(24, 24, 32, 0.92);
    backdrop-filter: blur(14px);
    border-bottom: 1px solid var(--border);
    position: relative;
    z-index: 50;
  }

  .app.focus-mode .topbar {
    display: none;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }

  .brand-mark {
    display: inline-flex;
    color: var(--accent);
    flex: none;
  }

  .brand-name {
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.02em;
  }

  .brand-sep {
    color: #4b4b60;
    font-size: 13px;
  }

  .brand-canvas {
    font-size: 12px;
    color: var(--muted);
    font-family: var(--mono);
    max-width: 140px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .search-trigger {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    max-width: 460px;
    justify-self: center;
    padding: 7px 10px;
    border-radius: 9px;
    border: 1px solid var(--border);
    background: rgba(16, 16, 24, 0.68);
    color: var(--muted);
    font-size: 12.5px;
    text-align: left;
  }

  .search-trigger:hover {
    border-color: rgba(120, 224, 192, 0.42);
    color: var(--text);
  }

  .search-label {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .search-kbd {
    flex: none;
  }

  .topbar-actions {
    display: flex;
    align-items: center;
    gap: 7px;
    justify-self: end;
  }

  .conn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: rgba(16, 16, 24, 0.5);
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
  }

  .conn-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--muted);
    flex: none;
  }

  .conn-online .conn-dot {
    background: var(--accent);
    box-shadow: 0 0 8px rgba(120, 224, 192, 0.8);
  }

  .conn-offline .conn-dot {
    background: #f0b060;
  }

  .conn-connecting .conn-dot {
    background: #f0b060;
    animation: conn-pulse 1.2s ease-in-out infinite;
  }

  @keyframes conn-pulse {
    50% {
      opacity: 0.35;
    }
  }

  .zoom-group {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    border-radius: 9px;
    border: 1px solid var(--border);
    background: rgba(16, 16, 24, 0.55);
  }

  .zoom-readout {
    min-width: 48px;
    height: 28px;
    padding: 0 6px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: #c8c8d8;
    font-family: var(--mono);
    font-size: 11.5px;
    text-align: center;
  }

  .zoom-readout:hover {
    background: rgba(48, 48, 64, 0.5);
    color: var(--text);
  }

  .icon-btn {
    width: 30px;
    height: 30px;
    padding: 0;
    display: grid;
    place-items: center;
    border-radius: 7px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted);
    flex: none;
  }

  .zoom-group .icon-btn {
    width: 27px;
    height: 27px;
  }

  .icon-btn:hover {
    background: rgba(48, 48, 64, 0.55);
    color: var(--text);
  }

  .add-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 7px 12px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: var(--accent);
    color: #0c1714;
    font-size: 12.5px;
    font-weight: 650;
    white-space: nowrap;
  }

  .add-btn:hover {
    filter: brightness(1.07);
  }

  .canvas-viewport {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
    background-color: var(--bg);
    cursor: default;
  }

  .canvas-viewport:not(.focus-mode) {
    background-image: radial-gradient(circle, rgba(120, 224, 192, 0.1) 1px, transparent 1.2px);
    background-size: var(--dot-size, 24px) var(--dot-size, 24px);
    background-position: var(--dot-x, 0px) var(--dot-y, 0px);
  }

  .canvas-viewport.focus-mode {
    background-image: none;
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

  .app.dragging .tile {
    transition: none;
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
    stroke: rgba(120, 224, 192, 0.34);
    stroke-width: 1.5;
    stroke-dasharray: 4 6;
    stroke-linecap: round;
    vector-effect: non-scaling-stroke;
  }

  .link.msg {
    stroke: rgba(152, 152, 168, 0.28);
    stroke-dasharray: 2 7;
  }

  .canvas-viewport.focus-mode .tile:not(.focused) {
    display: none;
  }

  .canvas-viewport.focus-mode .links {
    display: none;
  }

  .canvas-hint {
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: rgba(24, 24, 32, 0.82);
    color: var(--muted);
    font-size: 11px;
    white-space: nowrap;
    pointer-events: none;
    z-index: 20;
    backdrop-filter: blur(8px);
  }

  .canvas-hint kbd {
    margin-right: 3px;
  }

  .app.focus-mode .canvas-hint {
    display: none;
  }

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
    max-width: 400px;
    text-align: center;
    padding: 26px 24px;
    border-radius: 16px;
    border: 1px solid var(--border);
    background: rgba(24, 24, 32, 0.9);
    box-shadow: 0 24px 60px -28px rgba(0, 0, 0, 0.8);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
  }

  .empty-mark {
    width: 48px;
    height: 48px;
    display: grid;
    place-items: center;
    border-radius: 14px;
    background: rgba(120, 224, 192, 0.1);
    border: 1px solid rgba(120, 224, 192, 0.28);
    color: var(--accent);
    margin-bottom: 4px;
  }

  .empty-title {
    margin: 0;
    font-size: 15px;
    font-weight: 650;
  }

  .empty-copy {
    margin: 0 0 8px;
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--muted);
  }

  .focus-exit {
    position: fixed;
    top: 12px;
    right: 12px;
    z-index: 1200;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 7px 10px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: rgba(24, 24, 32, 0.78);
    color: var(--text);
    font-size: 12px;
    backdrop-filter: blur(10px);
    opacity: 0.58;
    transition:
      opacity 0.15s ease,
      background 0.15s ease;
  }

  .focus-exit:hover,
  .focus-exit:focus-visible {
    opacity: 1;
    background: rgba(30, 30, 42, 0.95);
  }

  .toast {
    position: fixed;
    left: 50%;
    bottom: 52px;
    transform: translateX(-50%);
    z-index: 1700;
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: min(540px, calc(100vw - 24px));
    padding: 9px 10px 9px 12px;
    border-radius: 10px;
    border: 1px solid rgba(240, 122, 138, 0.45);
    background: #231b24;
    color: var(--text);
    font-size: 12.5px;
    box-shadow: 0 14px 34px rgba(0, 0, 0, 0.5);
  }

  .toast > :global(svg) {
    color: #f09aa6;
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
    border-radius: 6px;
    border: 0;
    background: transparent;
    color: var(--muted);
  }

  .toast-close:hover {
    background: rgba(48, 48, 64, 0.55);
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

  .boot-mark {
    width: 60px;
    height: 60px;
    display: grid;
    place-items: center;
    border-radius: 18px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--accent);
    box-shadow: 0 20px 50px -22px rgba(120, 224, 192, 0.35);
  }

  .boot-mark.danger {
    color: #f09aa6;
    border-color: rgba(240, 122, 138, 0.4);
    box-shadow: none;
  }

  .boot-title {
    margin: 4px 0 0;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: 0.02em;
  }

  .boot-copy {
    margin: 0;
    max-width: 420px;
    font-size: 13px;
    line-height: 1.5;
    color: var(--muted);
  }

  .spinner {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: 2px solid rgba(120, 224, 192, 0.2);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (max-width: 960px) {
    .brand-canvas,
    .brand-sep,
    .search-kbd,
    .conn-text {
      display: none;
    }

    .search-trigger {
      max-width: 360px;
    }
  }

  @media (max-width: 760px) {
    .topbar {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      padding: 8px 10px;
    }

    .brand {
      flex: 1 1 auto;
    }

    .topbar-actions {
      flex: none;
    }

    .search-trigger {
      order: 3;
      flex: 1 1 100%;
      max-width: none;
      justify-self: auto;
    }

    .help-btn {
      display: none;
    }

    .canvas-hint {
      display: none;
    }
  }

  @media (max-width: 480px) {
    .conn {
      display: none;
    }

    .add-label {
      display: none;
    }

    .add-btn {
      padding: 7px 9px;
    }

    .zoom-readout {
      min-width: 42px;
    }

    .focus-exit {
      top: 8px;
      right: 8px;
      padding: 6px 9px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .conn-connecting .conn-dot,
    .spinner {
      animation: none;
    }
  }
</style>
