<script lang="ts">
  import type { Asset, Page, PageView, Tile } from '../../../../packages/shared'
  import { state as projectState, api, openRef, refresh } from '../store'
  import {
    assetRef,
    assetSrc,
    emptyArtboard,
    fitArtSize,
    makeArtboardItem,
    parseArtboard,
    serializeArtboard,
    type ArtItem,
  } from './artboard'
  import { errorText } from './util'

  interface Props {
    tile: Tile
    focused?: boolean
    zoom?: number
  }

  let { tile, focused = false, zoom = 1 }: Props = $props()

  let items = $state<ArtItem[]>([])
  let selected = $state<string[]>([])
  let loadedSlug = $state('')
  let pageRev = $state(-1)
  let pageTitle = $state('')
  let loading = $state(false)
  let loadError = $state('')
  let schemaInvalid = $state(false)
  let error = $state('')
  let saveError = $state('')
  let saveState = $state<'idle' | 'saving' | 'saved' | 'error'>('idle')
  let uploading = $state(false)
  let creating = $state(false)
  let dragOver = $state(false)
  let comparing = $state(false)
  let stage = $state<HTMLDivElement | null>(null)
  let fileInput = $state<HTMLInputElement | null>(null)

  const counters = { load: 0 }
  const ui = { slug: '' }
  const failState = { key: '' }
  const loadingSlug = { value: '' }
  const interaction = { dragging: false, dragDepth: 0 }
  const pointer = {
    active: null as {
      id: string
      mode: 'move' | 'resize'
      startX: number
      startY: number
      ox: number
      oy: number
      ow: number
      oh: number
      scale: number
      moved: boolean
    } | null,
  }
  const saveQueue = { timer: null as number | null, summary: 'Update artboard', chain: Promise.resolve() }
  let ignoreClickUntil = 0

  const singleItem = $derived(selected.length === 1 ? (items.find((item) => item.id === selected[0]) ?? null) : null)
  const compareItems = $derived(
    selected.length === 2
      ? selected
          .map((id) => items.find((item) => item.id === id))
          .filter((item): item is ArtItem => item !== undefined)
      : [],
  )
  const pageExists = $derived(
    $projectState ? $projectState.pages.some((page) => page.slug === tile.target_ref) : true,
  )
  const stageSize = $derived.by(() => {
    let maxX = 720
    let maxY = 480
    for (const item of items) {
      maxX = Math.max(maxX, item.x + item.w + 80)
      maxY = Math.max(maxY, item.y + item.h + 80)
    }
    return { w: maxX, h: maxY }
  })

  function pageMetaRev(slug: string): string {
    const meta = $projectState?.pages.find((page) => page.slug === slug)
    return `${slug}|${meta?.rev ?? ''}`
  }

  async function loadArtboard(slug: string, key: string): Promise<void> {
    if (loadingSlug.value === slug) return
    loadingSlug.value = slug
    const seq = ++counters.load
    loading = true
    try {
      const result = await api<PageView>(`/api/page?slug=${encodeURIComponent(slug)}`)
      if (seq !== counters.load || tile.target_ref !== slug) return
      const parsed = parseArtboard(result.page.body)
      pageTitle = result.page.title
      pageRev = result.page.rev
      loadedSlug = slug
      schemaInvalid = parsed.error !== ''
      loadError = parsed.error
      failState.key = ''
      if (!parsed.error) {
        items = parsed.doc.items
        selected = selected.filter((id) => items.some((item) => item.id === id))
        if (selected.length !== 2) comparing = false
        saveState = 'idle'
        saveError = ''
        error = ''
      } else {
        items = []
        selected = []
        comparing = false
      }
    } catch (err) {
      if (seq !== counters.load || tile.target_ref !== slug) return
      failState.key = key
      if (loadedSlug === slug) error = errorText(err)
      else loadError = errorText(err)
    } finally {
      if (seq === counters.load) {
        loading = false
        loadingSlug.value = ''
      }
    }
  }

  $effect(() => {
    const slug = tile.target_ref
    const meta = $projectState?.pages.find((page) => page.slug === slug)
    const metaRev = meta?.rev
    if (ui.slug !== slug) {
      ui.slug = slug
      failState.key = ''
      loadingSlug.value = ''
      loadedSlug = ''
      pageRev = -1
      pageTitle = ''
      items = []
      selected = []
      comparing = false
      loadError = ''
      schemaInvalid = false
      error = ''
      saveError = ''
      saveState = 'idle'
    }
    if (!slug) {
      loading = false
      return
    }
    const key = `${slug}|${metaRev ?? ''}`
    if (loadedSlug !== slug) {
      if (failState.key === key) return
      void loadArtboard(slug, key)
      return
    }
    if (failState.key === key) return
    if (
      metaRev !== undefined &&
      metaRev > pageRev &&
      !interaction.dragging &&
      saveState !== 'saving' &&
      saveState !== 'error' &&
      !loading
    ) {
      void loadArtboard(slug, key)
    }
  })

  function retryLoad(): void {
    failState.key = ''
    const slug = tile.target_ref
    if (!slug) return
    void loadArtboard(slug, pageMetaRev(slug))
  }

  function reloadPage(): void {
    saveError = ''
    if (saveQueue.timer !== null) {
      clearTimeout(saveQueue.timer)
      saveQueue.timer = null
    }
    retryLoad()
  }

  async function createArtboard(): Promise<void> {
    const slug = tile.target_ref
    if (!slug || creating) return
    creating = true
    error = ''
    try {
      const created = await api<Page>('/api/page', 'POST', {
        slug,
        title: slug,
        kind: 'artboard',
        body: serializeArtboard(emptyArtboard()),
        summary: 'Create artboard',
        author: 'human',
      })
      ui.slug = slug
      pageTitle = created.title
      pageRev = created.rev
      loadedSlug = slug
      items = []
      selected = []
      comparing = false
      schemaInvalid = false
      loadError = ''
      failState.key = ''
      saveState = 'idle'
      saveError = ''
      await refresh()
    } catch (err) {
      error = errorText(err)
    } finally {
      creating = false
    }
  }

  function enqueuePersist(summary: string): void {
    const targetSlug = tile.target_ref
    saveState = 'saving'
    saveError = ''
    saveQueue.chain = saveQueue.chain.then(async () => {
      if (tile.target_ref !== targetSlug || !loadedSlug || pageRev < 0 || schemaInvalid) return
      const body = serializeArtboard({ version: 1, items })
      try {
        const saved = await api<Page>('/api/page', 'POST', {
          slug: targetSlug,
          title: pageTitle || targetSlug,
          kind: 'artboard',
          body,
          summary,
          expected_rev: pageRev,
          author: 'human',
        })
        if (tile.target_ref !== targetSlug) return
        pageRev = saved.rev
        pageTitle = saved.title
        saveState = 'saved'
        saveError = ''
        await refresh()
      } catch (err) {
        if (tile.target_ref !== targetSlug) return
        saveState = 'error'
        saveError = errorText(err)
      }
    })
  }

  function scheduleSave(delay = 350, summary?: string): void {
    if (schemaInvalid || !loadedSlug) return
    if (summary) saveQueue.summary = summary
    saveState = 'saving'
    saveError = ''
    if (saveQueue.timer !== null) clearTimeout(saveQueue.timer)
    saveQueue.timer = window.setTimeout(() => {
      saveQueue.timer = null
      enqueuePersist(saveQueue.summary)
    }, delay)
  }

  function saveNow(summary?: string): void {
    if (schemaInvalid || !loadedSlug) return
    if (summary) saveQueue.summary = summary
    if (saveQueue.timer !== null) {
      clearTimeout(saveQueue.timer)
      saveQueue.timer = null
    }
    enqueuePersist(saveQueue.summary)
  }

  function patchItem(id: string, patch: Partial<ArtItem>): void {
    const item = items.find((candidate) => candidate.id === id)
    if (!item) return
    Object.assign(item, patch)
    scheduleSave(400, 'Annotate art item')
  }

  function removeItem(id: string): void {
    items = items.filter((item) => item.id !== id)
    selected = selected.filter((selectedId) => selectedId !== id)
    if (selected.length !== 2) comparing = false
    saveNow('Remove art item')
  }

  function openItemAsset(item: ArtItem): void {
    const ref = assetRef(item)
    if (ref) openRef(ref)
  }

  function nextGridPosition(offset = 0): { x: number; y: number } {
    const n = items.length + offset
    return { x: 40 + (n % 4) * 260, y: 40 + Math.floor(n / 4) * 220 }
  }

  async function uploadFiles(files: File[], drop: { x: number; y: number } | null): Promise<void> {
    if (files.length === 0 || uploading) return
    uploading = true
    error = ''
    let added = 0
    let lastId: string | null = null
    let firstError = ''
    for (let index = 0; index < files.length; index++) {
      const file = files[index]
      if (!file) continue
      try {
        const form = new FormData()
        form.append('file', file, file.name)
        const asset = await api<Asset>('/api/assets', 'POST', form)
        const size = fitArtSize(asset.width, asset.height)
        const position = drop ? { x: drop.x + index * 24, y: drop.y + index * 24 } : nextGridPosition(index)
        const item = makeArtboardItem(asset, position.x, position.y, size)
        items.push(item)
        lastId = item.id
        added++
      } catch (err) {
        if (!firstError) firstError = errorText(err)
      }
    }
    uploading = false
    if (firstError) error = firstError
    if (added > 0 && lastId) {
      selected = [lastId]
      comparing = false
      saveNow(added === 1 ? 'Add artwork' : `Add ${added} artworks`)
    }
  }

  function dropPoint(event: DragEvent): { x: number; y: number } {
    const stageEl = stage
    const scale = Math.max(0.1, zoom || 1)
    if (!stageEl) return { x: 40, y: 40 }
    const rect = stageEl.getBoundingClientRect()
    return {
      x: Math.max(0, Math.round((event.clientX - rect.left) / scale - 80)),
      y: Math.max(0, Math.round((event.clientY - rect.top) / scale - 60)),
    }
  }

  function hasFiles(event: DragEvent): boolean {
    return Array.from(event.dataTransfer?.types ?? []).includes('Files')
  }

  function onDragEnter(event: DragEvent): void {
    if (!hasFiles(event)) return
    event.preventDefault()
    interaction.dragDepth++
    dragOver = true
  }

  function onDragOver(event: DragEvent): void {
    if (!hasFiles(event)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    dragOver = true
  }

  function onDragLeave(event: DragEvent): void {
    if (!dragOver) return
    interaction.dragDepth = Math.max(0, interaction.dragDepth - 1)
    if (interaction.dragDepth === 0) dragOver = false
  }

  function handleDrop(event: DragEvent): void {
    event.preventDefault()
    interaction.dragDepth = 0
    dragOver = false
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length === 0) return
    void uploadFiles(files, dropPoint(event))
  }

  function onFileChange(event: Event): void {
    const input = event.currentTarget instanceof HTMLInputElement ? event.currentTarget : null
    if (!input) return
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (files.length > 0) void uploadFiles(files, null)
  }

  function beginPointer(event: PointerEvent, item: ArtItem, mode: 'move' | 'resize'): void {
    if (event.button !== 0) return
    event.stopPropagation()
    const el = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    if (el) {
      try {
        el.setPointerCapture(event.pointerId)
      } catch {
        // pointer capture unavailable
      }
    }
    pointer.active = {
      id: item.id,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      ox: item.x,
      oy: item.y,
      ow: item.w,
      oh: item.h,
      scale: Math.max(0.1, zoom || 1),
      moved: false,
    }
    interaction.dragging = true
  }

  function movePointer(event: PointerEvent): void {
    const drag = pointer.active
    if (!drag) return
    const dx = (event.clientX - drag.startX) / drag.scale
    const dy = (event.clientY - drag.startY) / drag.scale
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true
    if (!drag.moved) return
    const item = items.find((candidate) => candidate.id === drag.id)
    if (!item) return
    if (drag.mode === 'move') {
      item.x = Math.max(0, Math.round(drag.ox + dx))
      item.y = Math.max(0, Math.round(drag.oy + dy))
    } else {
      item.w = Math.max(48, Math.round(drag.ow + dx))
      item.h = Math.max(48, Math.round(drag.oh + dy))
    }
  }

  function endPointer(event: PointerEvent): void {
    const drag = pointer.active
    if (!drag) return
    pointer.active = null
    interaction.dragging = false
    const el = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    if (el) {
      try {
        el.releasePointerCapture(event.pointerId)
      } catch {
        // capture already released
      }
    }
    if (drag.moved) {
      ignoreClickUntil = performance.now() + 150
      saveNow(drag.mode === 'move' ? 'Move art item' : 'Resize art item')
    }
  }

  function selectItem(event: MouseEvent, item: ArtItem): void {
    if (performance.now() < ignoreClickUntil) return
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      selected = selected.includes(item.id)
        ? selected.filter((id) => id !== item.id)
        : [...selected, item.id]
    } else {
      selected = [item.id]
    }
    if (selected.length !== 2) comparing = false
  }

  function onItemKeydown(event: KeyboardEvent, item: ArtItem): void {
    const step = event.shiftKey ? 1 : 10
    let moved = false
    if (event.key === 'ArrowLeft') {
      item.x = Math.max(0, item.x - step)
      moved = true
    } else if (event.key === 'ArrowRight') {
      item.x = item.x + step
      moved = true
    } else if (event.key === 'ArrowUp') {
      item.y = Math.max(0, item.y - step)
      moved = true
    } else if (event.key === 'ArrowDown') {
      item.y = item.y + step
      moved = true
    }
    if (moved) {
      event.preventDefault()
      scheduleSave(250, 'Move art item')
    }
  }

  function onHandleKeydown(event: KeyboardEvent, item: ArtItem): void {
    const step = event.shiftKey ? 1 : 10
    let resized = false
    if (event.key === 'ArrowRight') {
      item.w = item.w + step
      resized = true
    } else if (event.key === 'ArrowLeft') {
      item.w = Math.max(48, item.w - step)
      resized = true
    } else if (event.key === 'ArrowDown') {
      item.h = item.h + step
      resized = true
    } else if (event.key === 'ArrowUp') {
      item.h = Math.max(48, item.h - step)
      resized = true
    }
    if (resized) {
      event.preventDefault()
      scheduleSave(250, 'Resize art item')
    }
  }

  function onStageKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      selected = []
      comparing = false
    }
  }

  function attachStageDropzone(node: HTMLElement) {
    node.addEventListener('keydown', onStageKeydown)
    node.addEventListener('dragenter', onDragEnter)
    node.addEventListener('dragover', onDragOver)
    node.addEventListener('dragleave', onDragLeave)
    node.addEventListener('drop', handleDrop)
    return () => {
      node.removeEventListener('keydown', onStageKeydown)
      node.removeEventListener('dragenter', onDragEnter)
      node.removeEventListener('dragover', onDragOver)
      node.removeEventListener('dragleave', onDragLeave)
      node.removeEventListener('drop', handleDrop)
    }
  }
</script>

<div class="artboard-tile {focused ? 'is-focused' : ''}" data-artboard={tile.target_ref}>
  <header class="tile-head">
    <div class="title-wrap">
      <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.2" />
        <circle cx="5.8" cy="6" r="1.2" fill="currentColor" />
        <path d="m3.5 11.5 3-3 2.2 2 1.8-1.6 2.2 2.6" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" />
      </svg>
      <span class="page-title" title={tile.target_ref}>{pageTitle || tile.target_ref || 'Artboard'}</span>
      {#if loadedSlug}<span class="badge">{items.length} {items.length === 1 ? 'item' : 'items'}</span>{/if}
    </div>
    <div class="head-actions">
      {#if uploading}<span class="status-text" role="status">Uploading…</span>{/if}
      {#if saveState === 'saving'}<span class="status-text" role="status">Saving…</span>{/if}
      {#if saveState === 'saved'}<span class="status-text saved" role="status">Saved</span>{/if}
      {#if loadedSlug && !schemaInvalid}
        <button
          type="button"
          class="btn"
          disabled={uploading}
          onclick={() => fileInput?.click()}
        >Add image</button>
        {#if selected.length === 2}
          <button
            type="button"
            class="btn"
            aria-pressed={comparing}
            onclick={() => {
              comparing = !comparing
            }}
          >{comparing ? 'Close compare' : 'Compare'}</button>
        {/if}
      {/if}
    </div>
  </header>

  {#if saveError}
    <div class="banner error" role="alert">
      <span>{saveError}</span>
      <button type="button" class="btn subtler" onclick={reloadPage}>Reload page</button>
    </div>
  {/if}
  {#if error}
    <div class="banner error" role="alert">
      <span>{error}</span>
      <button type="button" class="btn subtler" onclick={() => (error = '')}>Dismiss</button>
    </div>
  {/if}

  {#if loadedSlug && !schemaInvalid}
    <div
      class="stage-scroll"
      role="group"
      aria-label="Artboard canvas. Drop image files to upload. Arrow keys move selected artwork; shift adjusts fine steps."
      {@attach attachStageDropzone}
    >
      <div class="stage" bind:this={stage} style={`width: ${stageSize.w}px; height: ${stageSize.h}px`}>
        {#each items as item (item.id)}
          <div
            class="art-item {selected.includes(item.id) ? 'selected' : ''}"
            style={`left: ${item.x}px; top: ${item.y}px; width: ${item.w}px; height: ${item.h}px`}
          >
            <button
              type="button"
              class="art-open"
              aria-label={`${item.caption || 'Artwork'}${item.note ? ' — has note' : ''}`}
              aria-pressed={selected.includes(item.id)}
              onpointerdown={(event) => beginPointer(event, item, 'move')}
              onpointermove={movePointer}
              onpointerup={endPointer}
              onpointercancel={endPointer}
              onclick={(event) => selectItem(event, item)}
              ondblclick={() => openItemAsset(item)}
              onkeydown={(event) => onItemKeydown(event, item)}
            >
              {#if assetSrc(item)}
                <img src={assetSrc(item) ?? ''} alt={item.caption || item.note || 'Artwork'} draggable="false" />
              {:else}
                <span class="missing-art">No image source</span>
              {/if}
              {#if item.caption}
                <span class="art-caption">{item.caption}</span>
              {/if}
              {#if item.note}
                <span class="note-dot" title="Has annotation" aria-hidden="true">i</span>
              {/if}
            </button>
            <button
              type="button"
              class="resize-handle"
              aria-label={`Resize ${item.caption || 'artwork'}`}
              onpointerdown={(event) => beginPointer(event, item, 'resize')}
              onpointermove={movePointer}
              onpointerup={endPointer}
              onpointercancel={endPointer}
              onkeydown={(event) => onHandleKeydown(event, item)}
            ></button>
          </div>
        {/each}
        {#if items.length === 0}
          <div class="empty-hint">
            <p>Drop images here or use “Add image”.</p>
            <p class="muted">Drag to move, select two with Shift for side-by-side compare.</p>
          </div>
        {/if}
      </div>
      {#if dragOver}
        <div class="drop-overlay" aria-hidden="true"><span>Drop to add artwork</span></div>
      {/if}
      {#if comparing && compareItems.length === 2}
        <div class="compare-overlay" role="dialog" aria-label="Compare artwork">
          <div class="compare-head">
            <span class="compare-title">Compare</span>
            <button type="button" class="btn subtle" onclick={() => (comparing = false)}>Close</button>
          </div>
          <div class="compare-grid">
            {#each compareItems as compareItem, index (compareItem.id)}
              <figure class="compare-side">
                <figcaption>{compareItem.caption || (index === 0 ? 'Before' : 'After')}</figcaption>
                <div class="compare-img">
                  {#if assetSrc(compareItem)}
                    <img src={assetSrc(compareItem) ?? ''} alt={compareItem.caption || 'Artwork'} />
                  {:else}
                    <span class="missing-art">No image source</span>
                  {/if}
                </div>
                {#if compareItem.note}<p class="compare-note">{compareItem.note}</p>{/if}
              </figure>
            {/each}
          </div>
        </div>
      {/if}
    </div>

    <footer class="inspector">
      {#if singleItem}
        <div class="inspector-fields">
          <label class="mini-field">
            <span>Caption</span>
            <input
              type="text"
              value={singleItem.caption ?? ''}
              placeholder="Caption"
              oninput={(event) => patchItem(singleItem.id, { caption: event.currentTarget.value })}
            />
          </label>
          <label class="mini-field grow">
            <span>Annotation</span>
            <input
              type="text"
              value={singleItem.note ?? ''}
              placeholder="Note or annotation"
              oninput={(event) => patchItem(singleItem.id, { note: event.currentTarget.value })}
            />
          </label>
          {#if assetRef(singleItem)}
            <button
              type="button"
              class="ref-chip"
              data-ref={assetRef(singleItem)}
              title={assetRef(singleItem) ?? ''}
              onclick={() => {
                const ref = assetRef(singleItem)
                if (ref) openRef(ref)
              }}
            >{assetRef(singleItem)}</button>
          {/if}
          <button type="button" class="btn danger" onclick={() => removeItem(singleItem.id)}>Remove</button>
        </div>
      {:else if selected.length === 2}
        <span class="muted">2 items selected — use Compare to view them side by side.</span>
      {:else}
        <span class="muted">Select an image to annotate, drag to move, Shift-click two to compare.</span>
      {/if}
    </footer>

    <input
      bind:this={fileInput}
      class="sr-only"
      type="file"
      accept="image/*,.svg"
      multiple
      aria-label="Upload artwork images"
      onchange={onFileChange}
    />
  {:else if loading || (!$projectState && !loadError)}
    <div class="state-center">Loading artboard…</div>
  {:else if loadError}
    <div class="state-center error" role="alert">
      <p>{loadError}</p>
      <div class="state-actions">
        {#if !pageExists}
          <button type="button" class="btn primary" disabled={creating} onclick={createArtboard}>{creating ? 'Creating…' : 'Create artboard page'}</button>
        {/if}
        <button type="button" class="btn" onclick={retryLoad}>Retry</button>
      </div>
    </div>
  {:else if !tile.target_ref}
    <div class="state-center">No artboard page selected.</div>
  {:else}
    <div class="state-center">
      <p>This artboard page could not be displayed.</p>
      <button type="button" class="btn" onclick={retryLoad}>Retry</button>
    </div>
  {/if}
</div>

<style>
  .artboard-tile {
    position: relative;
    height: 100%;
    width: 100%;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--surface);
    color: var(--text);
  }

  .tile-head {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 10px;
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
  }

  .title-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }

  .icon {
    width: 14px;
    height: 14px;
    color: var(--text-2);
    flex: none;
  }

  .page-title {
    font-weight: 650;
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .badge {
    flex: none;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 1px 6px;
    background: var(--bg);
    white-space: nowrap;
  }

  .head-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    flex-wrap: wrap;
    justify-content: flex-end;
  }

  .status-text {
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
  }

  .status-text.saved {
    color: var(--ok);
  }

  .btn {
    font: inherit;
    font-size: 12px;
    padding: 4px 10px;
    border-radius: 5px;
    border: 1px solid var(--border);
    background: var(--surface-3);
    color: var(--text);
    cursor: pointer;
    line-height: 1.35;
    white-space: nowrap;
  }

  .btn:hover:not(:disabled) {
    border-color: var(--border-strong);
    background: var(--surface-3);
  }

  .btn:focus-visible,
  .ref-chip:focus-visible,
  .art-open:focus-visible,
  .resize-handle:focus-visible,
  input:focus-visible,
  .stage-scroll:focus-visible {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  .btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .btn.primary {
    background: var(--text);
    border-color: var(--text);
    color: var(--bg);
    font-weight: 650;
  }

  .btn.danger {
    color: var(--danger);
    border-color: color-mix(in oklab, var(--danger) 40%, transparent);
    background: color-mix(in oklab, var(--danger) 8%, transparent);
  }

  .btn.subtle,
  .btn.subtler {
    background: transparent;
  }

  .btn.subtler {
    padding: 2px 8px;
    border-color: color-mix(in oklab, var(--danger) 35%, transparent);
    color: var(--danger);
  }

  .banner {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
    font-size: 12px;
    border-bottom: 1px solid var(--border);
  }

  .banner.error {
    color: var(--danger);
    background: var(--danger-soft);
    border-color: color-mix(in oklab, var(--danger) 35%, transparent);
  }

  .stage-scroll {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: auto;
    background:
      radial-gradient(circle at 1px 1px, var(--border) 1px, transparent 0) 0 0 / 22px 22px,
      var(--bg);
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }

  .stage {
    position: relative;
    min-width: 100%;
    min-height: 100%;
  }

  .art-item {
    position: absolute;
    border-radius: 7px;
    border: 1px solid var(--border);
    background: var(--surface-2);
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
  }

  .art-item.selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent), 0 8px 22px rgba(0, 0, 0, 0.45);
  }

  .art-open {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    padding: 0;
    margin: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: inherit;
    cursor: grab;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    touch-action: none;
  }

  .art-open:active {
    cursor: grabbing;
  }

  .art-open img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    pointer-events: none;
    user-select: none;
    display: block;
    background: var(--surface-sunken);
  }

  .missing-art {
    color: var(--muted);
    font-size: 11px;
    padding: 6px;
    text-align: center;
  }

  .art-caption {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 3px 7px;
    font-size: 11px;
    color: var(--text);
    background: linear-gradient(transparent, var(--scrim));
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    pointer-events: none;
  }

  .note-dot {
    position: absolute;
    top: 5px;
    right: 5px;
    width: 17px;
    height: 17px;
    border-radius: 50%;
    background: var(--text-2);
    color: var(--on-accent);
    font-size: 10px;
    font-weight: 800;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .resize-handle {
    position: absolute;
    right: -1px;
    bottom: -1px;
    width: 16px;
    height: 16px;
    padding: 0;
    border: 0;
    border-radius: 4px 0 6px 0;
    background: linear-gradient(135deg, transparent 45%, var(--accent) 45%);
    cursor: nwse-resize;
    touch-action: none;
  }

  .empty-hint {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    color: var(--text);
    text-align: center;
    padding: 20px;
    pointer-events: none;
  }

  .empty-hint p {
    margin: 0;
  }

  .muted {
    color: var(--muted);
  }

  .drop-overlay {
    position: absolute;
    inset: 8px;
    border: 2px dashed var(--accent);
    border-radius: 10px;
    background: var(--surface-sunken);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--accent);
    font-weight: 650;
    pointer-events: none;
    z-index: 5;
  }

  .compare-overlay {
    position: absolute;
    inset: 0;
    background: var(--surface-sunken);
    z-index: 4;
    display: flex;
    flex-direction: column;
    padding: 10px;
    gap: 8px;
  }

  .compare-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .compare-title {
    font-weight: 650;
    font-size: 13px;
  }

  .compare-grid {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 10px;
  }

  .compare-side {
    margin: 0;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
    border: 1px solid var(--border);
    border-radius: 7px;
    background: var(--surface-2);
    padding: 8px;
  }

  .compare-side figcaption {
    font-size: 11.5px;
    color: var(--muted);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .compare-img {
    flex: 1;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--surface-sunken);
    border-radius: 5px;
    overflow: hidden;
  }

  .compare-img img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }

  .compare-note {
    margin: 0;
    font-size: 11.5px;
    color: var(--text);
    white-space: pre-wrap;
    max-height: 70px;
    overflow: auto;
  }

  .inspector {
    flex: none;
    border-top: 1px solid var(--border);
    background: var(--surface-2);
    padding: 7px 10px;
    min-height: 40px;
    display: flex;
    align-items: center;
    font-size: 11.5px;
  }

  .inspector-fields {
    display: flex;
    align-items: flex-end;
    gap: 7px;
    width: 100%;
    flex-wrap: wrap;
  }

  .mini-field {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 120px;
    flex: 1 1 140px;
  }

  .mini-field.grow {
    flex: 2 1 180px;
  }

  .mini-field span {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    font-weight: 650;
  }

  .mini-field input {
    font: inherit;
    font-size: 12px;
    padding: 4px 7px;
    border-radius: 5px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    min-width: 0;
  }

  .ref-chip {
    display: inline-flex;
    align-items: center;
    padding: 3px 7px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--surface-2);
    color: var(--text-2);
    font: inherit;
    font-size: 11px;
    cursor: pointer;
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ref-chip:hover {
    border-color: var(--border-strong);
    background: var(--hover);
  }

  .state-center {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 9px;
    padding: 20px;
    color: var(--muted);
    text-align: center;
  }

  .state-center.error {
    color: var(--danger);
  }

  .state-center p {
    margin: 0;
    max-width: 440px;
  }

  .state-actions {
    display: flex;
    gap: 7px;
    flex-wrap: wrap;
    justify-content: center;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
