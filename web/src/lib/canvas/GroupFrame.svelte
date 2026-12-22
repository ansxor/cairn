<script lang="ts">
  import type { CanvasGroup } from '../../../../packages/shared'
  import Icon from './Icon.svelte'
  import { GROUP_COLOR_OPTIONS, groupRect } from './groups'
  import type { Rect, ResizeEdge } from './math'

  interface Props {
    group: CanvasGroup
    selected: boolean
    preview?: Rect | null
    ondragstart: (event: PointerEvent, group: CanvasGroup) => void
    onresizestart: (event: PointerEvent, group: CanvasGroup, edge: ResizeEdge) => void
    onselect: (group: CanvasGroup) => void
    onupdate: (group: CanvasGroup, patch: Partial<Pick<CanvasGroup, 'title' | 'color'>>) => void
    ondelete: (group: CanvasGroup) => void
  }

  let {
    group,
    selected,
    preview = null,
    ondragstart,
    onresizestart,
    onselect,
    onupdate,
    ondelete,
  }: Props = $props()

  const rect = $derived(preview ?? groupRect(group))
  const frameStyle = $derived(
    `left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;height:${rect.h}px;--group-tone:var(--${group.color});`,
  )
  const edges: ResizeEdge[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

  function handleHeaderPointerDown(event: PointerEvent): void {
    const target = event.target instanceof Element ? event.target : null
    event.stopPropagation()
    if (event.button !== 0) return
    if (target?.closest('button, select, option, a')) return
    if (target?.closest('input')) {
      onselect(group)
      return
    }
    event.preventDefault()
    onselect(group)
    ondragstart(event, group)
  }

  function handleTitleChange(event: Event): void {
    const input = event.currentTarget
    if (!(input instanceof HTMLInputElement)) return
    const title = input.value.trim() || 'Group'
    input.value = title
    onupdate(group, { title })
  }

  function handleTitleKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      if (event.currentTarget instanceof HTMLInputElement) {
        event.currentTarget.value = group.title
        event.currentTarget.blur()
      }
      return
    }
    if (event.key === 'Enter') {
      event.stopPropagation()
      if (event.currentTarget instanceof HTMLInputElement) event.currentTarget.blur()
    }
  }

  function handleColorChange(event: Event): void {
    const select = event.currentTarget
    if (!(select instanceof HTMLSelectElement)) return
    const color = GROUP_COLOR_OPTIONS.find((option) => option.value === select.value)?.value
    if (color) onupdate(group, { color })
  }

  function handleResizePointerDown(event: PointerEvent, edge: ResizeEdge): void {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    onselect(group)
    onresizestart(event, group, edge)
  }
</script>

<section
  class={['group-frame', selected && 'selected', preview !== null && 'dragging']}
  style={frameStyle}
  data-group-frame={group.id}
  aria-label={`Group frame ${group.title}`}
>
  <header
    class="group-header"
    role="presentation"
    title="Drag to move frame and enclosed tiles"
    onpointerdown={handleHeaderPointerDown}
  >
    <span class="group-grip" aria-hidden="true"><Icon name="grid" size={11} /></span>
    <input
      class="group-title"
      type="text"
      value={group.title}
      aria-label="Group label"
      title="Group label"
      onkeydown={handleTitleKeydown}
      onchange={handleTitleChange}
    />
    <span class="group-spacer"></span>
    <label
      class="group-color"
      title="Frame color"
      onpointerdown={(event) => event.stopPropagation()}
    >
      <span class="swatch" aria-hidden="true"></span>
      <select
        aria-label="Group color"
        value={group.color}
        onpointerdown={(event) => event.stopPropagation()}
        onchange={handleColorChange}
      >
        {#each GROUP_COLOR_OPTIONS as option (option.value)}
          <option value={option.value}>{option.label}</option>
        {/each}
      </select>
    </label>
    <button
      type="button"
      class="group-remove"
      aria-label="Remove group frame"
      title="Remove frame (cards stay)"
      onpointerdown={(event) => event.stopPropagation()}
      onclick={(event) => {
        event.stopPropagation()
        ondelete(group)
      }}
    >
      <Icon name="close" size={12} />
    </button>
  </header>

  {#each edges as edge}
    <button
      type="button"
      class="resize-handle group-resize {edge}"
      tabindex="-1"
      aria-label={`Resize group ${edge}`}
      onpointerdown={(event) => handleResizePointerDown(event, edge)}
    ></button>
  {/each}
</section>

<style>
  .group-frame {
    position: absolute;
    z-index: 0;
    pointer-events: none;
    border: 1px solid color-mix(in oklab, var(--group-tone) 38%, var(--border));
    border-radius: var(--r-xl);
    background: color-mix(in oklab, var(--group-tone) 7%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--group-tone) 7%, transparent);
    transition:
      border-color var(--dur) var(--ease-out),
      box-shadow var(--dur) var(--ease-out);
  }

  .group-frame.selected {
    border-color: color-mix(in oklab, var(--group-tone) 62%, var(--border));
    box-shadow:
      0 0 0 1px color-mix(in oklab, var(--group-tone) 25%, transparent),
      inset 0 0 0 1px color-mix(in oklab, var(--group-tone) 10%, transparent);
  }

  .group-frame.dragging {
    transition: none;
  }

  .group-header {
    pointer-events: auto;
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 30px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 5px 0 9px;
    border-radius: calc(var(--r-xl) - 1px) calc(var(--r-xl) - 1px) 0 0;
    background: color-mix(in oklab, var(--group-tone) 13%, transparent);
    cursor: grab;
    user-select: none;
    touch-action: none;
  }

  .group-header:active {
    cursor: grabbing;
  }

  .group-grip {
    display: inline-flex;
    flex: none;
    color: color-mix(in oklab, var(--group-tone) 72%, var(--muted));
  }

  .group-title {
    flex: 0 1 160px;
    min-width: 48px;
    height: 22px;
    padding: 0 5px;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: var(--fs-xs);
    font-weight: 600;
    text-overflow: ellipsis;
  }

  .group-title:hover {
    border-color: color-mix(in oklab, var(--group-tone) 28%, transparent);
    background: color-mix(in oklab, var(--group-tone) 9%, transparent);
  }

  .group-title:focus {
    outline: none;
    border-color: color-mix(in oklab, var(--group-tone) 55%, transparent);
    background: var(--surface);
  }

  .group-spacer {
    flex: 1 1 auto;
    min-width: 0;
    align-self: stretch;
  }

  .group-color {
    position: relative;
    flex: none;
    width: 21px;
    height: 21px;
    display: grid;
    place-items: center;
    border-radius: var(--r-sm);
    cursor: pointer;
  }

  .group-color:hover {
    background: var(--hover);
  }

  .group-color:has(select:focus-visible) {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  .swatch {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--group-tone);
    box-shadow: 0 0 0 1px color-mix(in oklab, var(--group-tone) 65%, var(--border));
    pointer-events: none;
  }

  .group-color select {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    border: 0;
    opacity: 0;
    cursor: pointer;
  }

  .group-color select:focus-visible {
    outline: none;
  }

  .group-remove {
    flex: none;
    width: 22px;
    height: 22px;
    padding: 0;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--muted);
  }

  .group-remove:hover {
    background: var(--danger-soft);
    color: var(--danger);
  }

  .group-resize {
    pointer-events: auto;
    position: absolute;
    z-index: 2;
    padding: 0;
    border: 0;
    background: transparent;
    touch-action: none;
    opacity: 0;
    transition: opacity var(--dur) var(--ease-out);
  }

  .group-frame:hover .group-resize,
  .group-frame.selected .group-resize {
    opacity: 1;
  }

  .group-resize.nw {
    top: -4px;
    left: -4px;
    width: 14px;
    height: 14px;
    cursor: nwse-resize;
  }

  .group-resize.n {
    top: -4px;
    left: 12px;
    right: 12px;
    height: 8px;
    cursor: ns-resize;
  }

  .group-resize.ne {
    top: -4px;
    right: -4px;
    width: 14px;
    height: 14px;
    cursor: nesw-resize;
  }

  .group-resize.e {
    top: 12px;
    bottom: 12px;
    right: -4px;
    width: 8px;
    cursor: ew-resize;
  }

  .group-resize.se {
    right: 0;
    bottom: 0;
    width: 16px;
    height: 16px;
    cursor: nwse-resize;
    opacity: 0.55;
  }

  .group-resize.se::after {
    content: '';
    position: absolute;
    right: 4px;
    bottom: 4px;
    width: 6px;
    height: 6px;
    border-right: 1.5px solid color-mix(in oklab, var(--group-tone) 70%, var(--border-strong));
    border-bottom: 1.5px solid color-mix(in oklab, var(--group-tone) 70%, var(--border-strong));
    border-radius: 0 0 2px 0;
  }

  .group-resize.s {
    bottom: -4px;
    left: 12px;
    right: 12px;
    height: 8px;
    cursor: ns-resize;
  }

  .group-resize.sw {
    bottom: -4px;
    left: -4px;
    width: 14px;
    height: 14px;
    cursor: nesw-resize;
  }

  .group-resize.w {
    top: 12px;
    bottom: 12px;
    left: -4px;
    width: 8px;
    cursor: ew-resize;
  }
</style>
