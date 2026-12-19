<script lang="ts">
  import type { ProjectState, Tile } from '../../../../packages/shared'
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
    /** Alt+N jump number, shown while Alt is held. */
    badge?: number | null
    preview?: Rect | null
    ondragstart: (event: PointerEvent, tile: Tile) => void
    onresizestart: (event: PointerEvent, tile: Tile, edge: ResizeEdge) => void
    onselect: (tile: Tile) => void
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
    badge = null,
    preview = null,
    ondragstart,
    onresizestart,
    onselect,
    onfocus,
    onminimize,
    ondelete,
  }: Props = $props()

  /** Below this zoom tile text is unreadable; overlay a counter-scaled label instead. */
  const FAR_ZOOM = 0.45

  const meta = $derived(tileMeta(tile, project))
  const rect = $derived(preview ?? { x: tile.x, y: tile.y, w: tile.w, h: tile.h })
  const collapsed = $derived(tile.minimized !== 0 && !focused)
  const far = $derived(!focused && zoom < FAR_ZOOM)
  const frameStyle = $derived(
    `left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;` +
      `height:${collapsed ? TILE_HEADER_H : rect.h}px;z-index:${tile.z_index + 1};` +
      (far ? `--far-scale:${Math.min(1 / zoom, 5).toFixed(3)};` : ''),
  )
  const edges: ResizeEdge[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

  function handleTitlePointerDown(event: PointerEvent): void {
    if (focused || event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('button')) return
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
    selected && 'selected',
    focused && 'focused',
    collapsed && 'minimized',
    preview !== null && 'dragging',
    far && 'far',
  ]}
  style={frameStyle}
  data-tile-frame={tile.id}
  data-kind={tile.kind}
  aria-label={`${meta.label} tile`}
  onpointerdown={() => onselect(tile)}
  onfocusin={() => onselect(tile)}
>
  <header
    class="titlebar"
    role="presentation"
    title="Drag to move · double-click or Enter to focus"
    onpointerdown={handleTitlePointerDown}
    ondblclick={handleTitleDoubleClick}
  >
    {#if badge !== null}
      <kbd class="badge" aria-hidden="true">{badge}</kbd>
    {:else}
      <span class="kind-icon"><Icon name={tile.kind} size={14} /></span>
    {/if}
    <span class="tile-title" title={meta.label}>{meta.label}</span>
    {#if meta.sub}
      <span class="tile-sub" title={meta.sub}>{meta.sub}</span>
    {/if}
    <span class="tile-actions">
      <button
        type="button"
        class="tile-btn"
        aria-label={collapsed ? 'Restore tile' : 'Minimize tile'}
        title={collapsed ? 'Restore' : 'Minimize'}
        onclick={(event) => {
          event.stopPropagation()
          onminimize(tile)
        }}
      >
        <Icon name={collapsed ? 'expand' : 'collapse'} size={13} />
      </button>
      <button
        type="button"
        class="tile-btn"
        aria-label="Focus tile"
        title="Focus (Enter)"
        onclick={(event) => {
          event.stopPropagation()
          onfocus(tile)
        }}
      >
        <Icon name="focus" size={12} />
      </button>
      <button
        type="button"
        class="tile-btn close"
        aria-label="Remove tile from canvas"
        title="Remove from canvas"
        onclick={(event) => {
          event.stopPropagation()
          ondelete(tile)
        }}
      >
        <Icon name="close" size={13} />
      </button>
    </span>
  </header>

  <div class={['tile-body', collapsed && 'collapsed']}>
    <TileContent {tile} {focused} zoom={focused ? 1 : zoom} />
  </div>

  {#if far && !collapsed}
    <div class="far-label" aria-hidden="true">
      <span class="far-inner">
        {#if badge !== null}<kbd class="badge">{badge}</kbd>{:else}<Icon name={tile.kind} size={16} />{/if}
        <span class="far-title">{meta.label}</span>
      </span>
    </div>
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

  .tile.dragging {
    transition: none;
    box-shadow:
      0 0 0 1px var(--accent-line),
      0 34px 70px -24px rgb(0 0 0 / 0.95);
  }

  .titlebar {
    flex: none;
    height: 34px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 4px 0 11px;
    border-bottom: 1px solid var(--border-faint);
    cursor: grab;
    user-select: none;
    touch-action: none;
  }

  .tile.minimized .titlebar {
    border-bottom-color: transparent;
  }

  .titlebar:active {
    cursor: grabbing;
  }

  .kind-icon {
    display: inline-flex;
    color: var(--faint);
    flex: none;
    transition: color var(--dur) var(--ease-out);
  }

  .tile.selected .kind-icon {
    color: var(--accent);
  }

  .badge {
    flex: none;
    min-width: 18px;
    padding: 3px 4px;
    color: var(--text);
    border-color: var(--accent-line);
    background: var(--accent-soft);
  }

  .tile-title {
    flex: 0 1 auto;
    min-width: 0;
    font-size: var(--fs-sm);
    font-weight: 550;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: color var(--dur) var(--ease-out);
  }

  .tile.selected .tile-title,
  .tile:hover .tile-title {
    color: var(--text);
  }

  .tile-sub {
    flex: 1 1 0;
    min-width: 0;
    font-family: var(--mono);
    font-size: var(--fs-2xs);
    color: var(--faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tile-actions {
    display: flex;
    align-items: center;
    gap: 1px;
    flex: none;
    margin-left: auto;
    opacity: 0;
    transition: opacity var(--dur) var(--ease-out);
  }

  .tile:hover .tile-actions,
  .tile.selected .tile-actions,
  .tile-actions:focus-within {
    opacity: 1;
  }

  @media (hover: none) {
    .tile-actions {
      opacity: 1;
    }
  }

  .tile-btn {
    width: 24px;
    height: 24px;
    padding: 0;
    border-radius: var(--r-sm);
    border: 0;
    background: transparent;
    color: var(--muted);
    display: grid;
    place-items: center;
  }

  .tile-btn:hover {
    background: var(--hover);
    color: var(--text);
  }

  .tile-btn.close:hover {
    background: var(--danger-soft);
    color: var(--danger);
  }

  .tile-body {
    position: absolute;
    top: 34px;
    left: 0;
    right: 0;
    bottom: 0;
    overflow: hidden;
    background: var(--surface);
  }

  .tile-body.collapsed {
    display: none;
  }

  .tile.far .tile-body {
    opacity: 0.22;
  }

  .tile.far .titlebar {
    visibility: hidden;
  }

  .far-label {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 12px;
    pointer-events: none;
    overflow: hidden;
  }

  .far-inner {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    max-width: calc(100% / var(--far-scale, 1));
    transform: scale(var(--far-scale, 1));
    color: var(--text);
    font-size: var(--fs-md);
    font-weight: 600;
    white-space: nowrap;
  }

  .tile.selected .far-inner {
    color: var(--accent);
  }

  .far-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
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
    position: fixed !important;
    inset: 0 !important;
    width: 100vw !important;
    height: 100dvh !important;
    z-index: var(--z-focus) !important;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    contain: none;
    background: var(--bg);
  }

  .tile.focused .titlebar,
  .tile.focused .resize-handle {
    display: none;
  }

  .tile.focused .tile-body {
    top: 0;
    background: var(--bg);
  }
</style>
