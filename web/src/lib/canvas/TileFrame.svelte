<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { ProjectState, Tile } from '../../../../packages/shared'
  import { logSources } from '../../../../packages/shared/log'
  import Button from '../design/Button.svelte'
  import TileContent from '../tiles/TileContent.svelte'
  import Icon from './Icon.svelte'
  import { TILE_HEADER_H, type Rect, type ResizeEdge } from './math'
  import { tileMeta } from './model'

  interface Props {
    tile: Tile
    project: ProjectState
    zoom: number
    focused: boolean
    selected: boolean
    altHeld: boolean
    preview?: Rect | null
    connectionTarget?: 'Source' | 'Connect' | 'Disconnect' | 'Offline'
    onconnect: (tile: Tile, event?: PointerEvent) => void
    ondragstart: (event: PointerEvent, tile: Tile) => void
    onresizestart: (event: PointerEvent, tile: Tile, edge: ResizeEdge) => void
    onselect: (tile: Tile) => void
    ontoggle: (tile: Tile) => void
    onfocus: (tile: Tile) => void
    onminimize: (tile: Tile) => void
    ondelete: (tile: Tile) => void
  }

  let {
    tile,
    project,
    zoom,
    focused,
    selected,
    altHeld,
    preview = null,
    connectionTarget,
    onconnect,
    ondragstart,
    onresizestart,
    onselect,
    ontoggle,
    onfocus,
    onminimize,
    ondelete,
  }: Props = $props()

  /** Below this zoom tile text is unreadable; overlay a counter-scaled label instead. */
  const FAR_ZOOM = 0.45

  let agentHeader = $state<Snippet>()
  const meta = $derived(tileMeta(tile, project))
  const rect = $derived(preview ?? { x: tile.x, y: tile.y, w: tile.w, h: tile.h })
  const collapsed = $derived(tile.minimized !== 0 && !focused)
  const far = $derived(!focused && !collapsed && zoom < FAR_ZOOM)
  const chromeScale = $derived(focused || collapsed ? 1 : Math.min(1 / zoom, far ? 6 : 1.65))
  const frameStyle = $derived(
    `left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;` +
      `height:${collapsed ? TILE_HEADER_H : rect.h}px;z-index:${tile.z_index + 1};` +
      `--chrome-scale:${Math.max(1, chromeScale)};--title-height:${TILE_HEADER_H}px;`,
  )
  const edges: ResizeEdge[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

  function altGesture(event: PointerEvent) {
    if (focused || !event.altKey || (event.button !== 0 && event.button !== 2)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.button === 0) return ondragstart(event, tile)
    if (collapsed) return
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const north = event.clientY < box.top + box.height / 2
    const west = event.clientX < box.left + box.width / 2
    onresizestart(event, tile, north ? (west ? 'nw' : 'ne') : (west ? 'sw' : 'se'))
  }

  function handleTitlePointerDown(event: PointerEvent): void {
    if (focused || event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('button')) return
    if (event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      ontoggle(tile)
      return
    }
    event.preventDefault()
    ondragstart(event, tile)
  }

  function handleTitleDoubleClick(event: MouseEvent): void {
    if (focused) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('button')) return
    event.preventDefault()
    onfocus(tile)
  }

  function handleResizePointerDown(event: PointerEvent, edge: ResizeEdge): void {
    if (focused || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    onresizestart(event, tile, edge)
  }
</script>

<section
  class={[
    'tile',
    meta.mediaIcon && 'media',
    selected && 'selected',
    !focused && altHeld && 'alt-drag',
    focused && 'focused',
    collapsed && 'minimized',
    preview !== null && 'dragging',
    far && 'far',
  ]}
  style={frameStyle}
  data-tile-frame={tile.id}
  data-kind={tile.kind}
  aria-label={`${meta.label} tile`}
  onpointerdowncapture={altGesture}
  oncontextmenucapture={event => {
    if (!focused && event.altKey) { event.preventDefault(); event.stopPropagation() }
  }}
  onpointerdown={(event) => {
    if (!event.defaultPrevented) onselect(tile)
  }}
  onfocusin={() => { if (!connectionTarget) onselect(tile) }}
>
  <header
    class="titlebar"
    role="presentation"
    title="Drag to move · Shift-click to multi-select · double-click or Enter to focus"
    onpointerdown={handleTitlePointerDown}
    ondblclick={handleTitleDoubleClick}
  >
    <span class="kind-icon"><Icon name={meta.mediaIcon ?? tile.kind} size={14} /></span>
    {#if tile.kind === 'agent' && agentHeader}
      {@render agentHeader()}
    {:else}
      <span class="tile-title" title={meta.label}>{meta.label}</span>
      {#if meta.sub}
        <span class="tile-sub" title={meta.sub}>{meta.sub}</span>
      {/if}
    {/if}
    <span class="tile-actions">
      {#if !focused && (logSources[tile.kind] || tile.kind === 'page' || tile.kind === 'ticket' || tile.kind === 'artboard')}
        <Button size="compact" variant="ghost" class="tile-btn connect-btn"
          title="Click, then select an agent window · or drag to connect" aria-label="Connect to agent" aria-pressed={connectionTarget === 'Source'}
          onpointerdown={event => onconnect(tile, event)} onclick={event => { if (!event.detail) onconnect(tile) }}>
          <Icon name="link" size={14} />
        </Button>
      {/if}
      <Button
        size="compact"
        variant="ghost"
        class="tile-btn"
        aria-label={collapsed ? 'Restore tile' : 'Minimize tile'}
        title={collapsed ? 'Restore' : 'Minimize'}
        onclick={() => onminimize(tile)}
      >
        <Icon name={collapsed ? 'restore' : 'minus'} size={16} />
      </Button>
      <Button
        size="compact"
        variant="ghost"
        class="tile-btn"
        aria-label="Focus tile"
        title="Focus (Enter)"
        onclick={() => onfocus(tile)}
      >
        <Icon name="focus" size={15} />
      </Button>
      <Button
        size="compact"
        variant="destructive"
        class="tile-btn close"
        aria-label="Remove tile from canvas"
        title="Remove from canvas"
        onclick={() => ondelete(tile)}
      >
        <Icon name="close" size={16} />
      </Button>
    </span>
  </header>

  <div class={['tile-body', collapsed && 'collapsed']} inert={far}>
    <TileContent {tile} {focused} bind:agentHeader zoom={focused ? 1 : zoom} />
  </div>

  {#if far}
    <button
      type="button"
      class="far-label"
      aria-label={`Focus ${meta.label}`}
      title={`${meta.label} · Click to focus · Shift-click to select`}
      onpointerdown={(event) => {
        event.stopPropagation()
        event.preventDefault()
      }}
      onclick={(event) => event.shiftKey ? ontoggle(tile) : onfocus(tile)}
    >
      <span class="far-inner">
        <Icon name={meta.mediaIcon ?? tile.kind} size={19} />
        <span class="far-title">{meta.label}</span>
      </span>
    </button>
  {/if}

  {#if !collapsed && !focused}
    {#each edges as edge}
      <button
        type="button"
        class="resize-handle {edge}"
        tabindex="-1"
        aria-label={`Resize tile ${edge}`}
        onpointerdown={(event) => handleResizePointerDown(event, edge)}
      ></button>
    {/each}
  {/if}
  {#if connectionTarget && connectionTarget !== 'Source'}
    <button type="button" class="connection-target" disabled={connectionTarget === 'Offline'}
      aria-label={`${connectionTarget} · ${meta.label}`} title={connectionTarget === 'Offline' ? 'Start this agent first' : 'Click this window · Esc to cancel'}
      onpointerdown={event => { event.preventDefault(); event.stopPropagation() }} onclick={() => onconnect(tile)}>
      <span><Icon name="link" size={14} />{connectionTarget}</span>
    </button>
  {/if}
</section>

<style>
  .tile {
    position: absolute;
    display: flex;
    flex-direction: column;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    box-shadow: var(--shadow-tile);
    overflow: hidden;
    color: var(--text);
    outline: none;
    contain: layout paint style;
    transition:
      border-color var(--dur) var(--ease-out),
      box-shadow var(--dur) var(--ease-out);
  }

  .tile:hover {
    border-color: var(--border-strong);
  }

  .tile.selected {
    border-color: var(--accent-line);
    box-shadow:
      0 0 0 1px var(--accent-line),
      var(--shadow-lift);
  }

  .connection-target {
    position: absolute;
    inset: 0;
    z-index: 100;
    display: grid;
    place-items: center;
    background: color-mix(in oklab, var(--accent) 4%, transparent);
    color: var(--accent);
    border: 2px dashed currentColor;
    border-radius: inherit;
    padding: 0;
    cursor: crosshair;
    transition: background var(--dur-fast);
  }
  .connection-target span {
    zoom: var(--chrome-scale);
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: 99px;
    font-size: 12px;
    font-weight: 550;
    background: var(--surface-raised);
    box-shadow: 0 0 0 1px var(--accent-line), var(--shadow-tile);
  }
  .connection-target:is(:hover, :focus-visible):enabled { background: var(--accent-soft); border-style: solid; }
  .connection-target:is(:hover, :focus-visible):enabled span { background: var(--accent); color: var(--on-accent); }
  .connection-target:disabled { color: var(--muted); border-color: var(--border); background: transparent; cursor: not-allowed; }

  .tile.dragging {
    transition: none;
    box-shadow:
      0 0 0 1px var(--accent-line),
      var(--shadow-drag);
  }

  .titlebar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 7px;
    height: var(--title-height);
    padding: 0 4px 0 9px;
    border-bottom: 1px solid var(--border);
    background: color-mix(in oklab, var(--surface) 70%, var(--surface-2));
    cursor: grab;
    user-select: none;
    touch-action: none;
    zoom: var(--chrome-scale);
    container-type: inline-size;
  }

  .tile.minimized .titlebar {
    height: 100%;
    border: 0;
  }

  .titlebar:active {
    cursor: grabbing;
  }

  .kind-icon {
    flex: none;
    display: grid;
    place-items: center;
    color: var(--muted);
  }

  .tile.selected .kind-icon { color: var(--accent); }
  .tile-actions :global(.btn) { --button-height: 24px; }
  .tile-actions :global(.connect-btn) { cursor: crosshair; touch-action: none; }
  .tile-actions :global(svg) { width: 14px; height: 14px; }

  .tile.alt-drag { cursor: move; }
  .tile.alt-drag > * { pointer-events: none; }

  .tile-title,
  .tile-sub {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tile-title {
    font-size: var(--fs-sm);
    font-weight: 580;
    letter-spacing: -0.01em;
    color: var(--text);
  }

  .tile-sub {
    flex: 1 1 0;
    font-size: var(--fs-xs);
    color: var(--muted);
  }

  .tile-actions {
    display: flex;
    align-items: center;
    gap: 1px;
    flex: none;
    margin-left: auto;
  }

  .media .tile-sub {
    flex: none;
    font-variant-numeric: tabular-nums;
  }

  @container (max-width: 340px) {
    .tile:not(.media) .tile-sub {
      display: none;
    }
  }

  @container (max-width: 230px) {
    .tile-actions :global(.btn) {
      --button-height: 23px;
    }

    .kind-icon,
    .media .tile-sub {
      display: none;
    }
  }

  .tile-body {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    background: var(--surface);
  }

  .tile-body.collapsed,
  .tile.far .titlebar {
    display: none;
  }

  .tile.far {
    border-radius: calc(var(--r-lg) * var(--chrome-scale));
    border-width: calc(1px * var(--chrome-scale));
  }

  .tile.far .tile-body {
    opacity: 0.12;
  }

  .far-label {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    background: transparent;
    overflow: hidden;
    zoom: var(--chrome-scale);
  }

  .far-inner {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    min-width: 0;
    max-width: 100%;
    padding: 4px;
    color: var(--text);
    font-size: var(--fs-sm);
    font-weight: 600;
    line-height: 1.2;
  }

  .far-label:hover .far-inner,
  .tile.selected .far-inner {
    color: var(--accent);
  }

  .far-title {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow-wrap: anywhere;
    overflow: hidden;
  }

  .resize-handle {
    position: absolute;
    z-index: 3;
    padding: 0;
    border: 0;
    background: transparent;
    touch-action: none;
  }

  .resize-handle.nw {
    top: -4px;
    left: -4px;
    width: 14px;
    height: 14px;
    cursor: nwse-resize;
  }

  .resize-handle.n {
    top: -4px;
    left: 12px;
    right: 12px;
    height: 8px;
    cursor: ns-resize;
  }

  .resize-handle.ne {
    top: -4px;
    right: -4px;
    width: 14px;
    height: 14px;
    cursor: nesw-resize;
  }

  .resize-handle.e {
    top: 12px;
    bottom: 12px;
    right: -4px;
    width: 8px;
    cursor: ew-resize;
  }

  .resize-handle.se {
    right: 0;
    bottom: 0;
    width: 16px;
    height: 16px;
    cursor: nwse-resize;
  }

  .resize-handle.se::after {
    content: '';
    position: absolute;
    right: 4px;
    bottom: 4px;
    width: 6px;
    height: 6px;
    border-right: 1.5px solid var(--border-strong);
    border-bottom: 1.5px solid var(--border-strong);
    border-radius: 0 0 2px 0;
    opacity: 0;
    transition: opacity var(--dur) var(--ease-out);
  }

  .tile:hover .resize-handle.se::after,
  .tile.selected .resize-handle.se::after {
    opacity: 1;
  }

  .resize-handle.s {
    bottom: -4px;
    left: 12px;
    right: 12px;
    height: 8px;
    cursor: ns-resize;
  }

  .resize-handle.sw {
    bottom: -4px;
    left: -4px;
    width: 14px;
    height: 14px;
    cursor: nesw-resize;
  }

  .resize-handle.w {
    top: 12px;
    bottom: 12px;
    left: -4px;
    width: 8px;
    cursor: ew-resize;
  }

  .tile.focused {
    inset: 0 !important;
    width: 100% !important;
    height: 100% !important;
    z-index: var(--z-focus) !important;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    contain: none;
    background: var(--bg);
  }

  .tile.focused:is([data-kind=agent], .media) .titlebar { cursor: default; }
  .tile.focused:not([data-kind=agent], .media) .titlebar,
  .tile.focused .tile-actions,
  .tile.focused .resize-handle {
    display: none;
  }

  .tile.focused .tile-body {
    background: var(--bg);
  }
</style>
