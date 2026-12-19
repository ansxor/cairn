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
    preview = null,
    ondragstart,
    onresizestart,
    onselect,
    onfocus,
    onminimize,
    ondelete,
  }: Props = $props()

  const meta = $derived(tileMeta(tile, project))
  const rect = $derived(preview ?? { x: tile.x, y: tile.y, w: tile.w, h: tile.h })
  const collapsed = $derived(tile.minimized !== 0 && !focused)
  const frameStyle = $derived(
    `left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;` +
      `height:${collapsed ? TILE_HEADER_H : rect.h}px;z-index:${tile.z_index + 1};`,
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

  function stop(event: MouseEvent): void {
    event.stopPropagation()
  }
</script>

<section
  class={[
    'tile',
    selected ? 'selected' : '',
    focused ? 'focused' : '',
    collapsed ? 'minimized' : '',
    preview !== null ? 'dragging' : '',
  ]}
  style={frameStyle}
  aria-label={`${meta.label} tile`}
  onpointerdown={() => onselect(tile)}
  onfocusin={() => onselect(tile)}
>
  <header
    class="titlebar"
    role="presentation"
    title="Drag to move · Double-click to focus"
    onpointerdown={handleTitlePointerDown}
    ondblclick={handleTitleDoubleClick}
  >
    <span class="kind-icon"><Icon name={tile.kind} size={15} /></span>
    <span class="tile-titles">
      <span class="tile-title" title={meta.label}>{meta.label}</span>
      {#if meta.sub}
        <span class="tile-sub" title={meta.sub}>{meta.sub}</span>
      {/if}
    </span>
    <span class="tile-actions">
      <button
        type="button"
        class="tile-btn"
        aria-label={collapsed ? 'Restore tile' : 'Minimize tile'}
        title={collapsed ? 'Restore' : 'Minimize'}
        onclick={(event) => {
          stop(event)
          onminimize(tile)
        }}
      >
        <Icon name={collapsed ? 'expand' : 'collapse'} size={14} />
      </button>
      <button
        type="button"
        class="tile-btn"
        aria-label="Focus tile"
        title="Focus tile (Enter)"
        onclick={(event) => {
          stop(event)
          onfocus(tile)
        }}
      >
        <Icon name="focus" size={13} />
      </button>
      <button
        type="button"
        class="tile-btn close"
        aria-label="Remove tile from canvas"
        title="Remove tile"
        onclick={(event) => {
          stop(event)
          ondelete(tile)
        }}
      >
        <Icon name="close" size={14} />
      </button>
    </span>
  </header>

  <div class={['tile-content', collapsed ? 'collapsed' : '']}>
    <TileContent {tile} {focused} zoom={focused ? 1 : zoom} />
  </div>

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
    background: var(--surface, #181820);
    border: 1px solid var(--border, #303040);
    border-radius: 12px;
    box-shadow:
      0 18px 40px -18px rgba(0, 0, 0, 0.78),
      0 2px 6px rgba(0, 0, 0, 0.35);
    overflow: hidden;
    color: var(--text, #e8e8f0);
    outline: none;
    transition:
      border-color 0.14s ease,
      box-shadow 0.14s ease;
  }

  .tile.selected {
    border-color: rgba(120, 224, 192, 0.75);
    box-shadow:
      0 0 0 1px rgba(120, 224, 192, 0.5),
      0 22px 48px -18px rgba(0, 0, 0, 0.82),
      0 0 34px -10px rgba(120, 224, 192, 0.32);
  }

  .tile.dragging {
    transition: none;
  }

  .tile.minimized {
    min-height: 0;
  }

  .titlebar {
    flex: none;
    height: 38px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 6px 0 10px;
    background: linear-gradient(180deg, #1c1c27, #181820);
    border-bottom: 1px solid var(--border, #303040);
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
    color: var(--accent, #78e0c0);
    flex: none;
    opacity: 0.92;
  }

  .tile-titles {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
    line-height: 1.15;
    gap: 2px;
  }

  .tile-title {
    font-size: 12.5px;
    font-weight: 600;
    letter-spacing: 0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tile-sub {
    font-size: 10.5px;
    color: var(--muted, #9898a8);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  }

  .tile-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: none;
  }

  .tile-btn {
    width: 26px;
    height: 26px;
    padding: 0;
    border-radius: 6px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted, #9898a8);
    display: grid;
    place-items: center;
    cursor: pointer;
  }

  .tile-btn:hover {
    background: rgba(48, 48, 64, 0.55);
    color: var(--text, #e8e8f0);
  }

  .tile-btn.close:hover {
    background: rgba(240, 122, 138, 0.16);
    color: #f09aa6;
  }

  .tile-content {
    position: absolute;
    top: 38px;
    left: 0;
    right: 0;
    bottom: 0;
    overflow: hidden;
    background: var(--surface, #181820);
  }

  .tile-content.collapsed {
    display: none;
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
    border-right: 1.5px solid rgba(152, 152, 168, 0.45);
    border-bottom: 1.5px solid rgba(152, 152, 168, 0.45);
    border-radius: 0 0 2px 0;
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
    left: 0 !important;
    top: 0 !important;
    width: 100vw !important;
    height: 100vh !important;
    height: 100dvh !important;
    z-index: 1000 !important;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    background: var(--bg, #101018);
    animation: tile-focus-in 160ms ease-out;
  }

  .tile.focused .titlebar,
  .tile.focused .resize-handle {
    display: none;
  }

  .tile.focused .tile-content {
    top: 0;
  }

  @keyframes tile-focus-in {
    from {
      opacity: 0.82;
      transform: scale(0.985);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .tile.focused {
      animation: none;
    }
  }
</style>
