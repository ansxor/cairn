<script lang="ts">
  import type { Snippet } from 'svelte'
  import { newStrokeId, type ArtStroke } from './artboard'

  interface Props {
    strokes: ArtStroke[]
    hasImages: boolean
    onChange: (strokes: ArtStroke[], summary: string, immediate?: boolean) => void
    actions: Snippet
    children: Snippet<[Snippet]>
  }

  let { strokes, hasImages, onChange, actions, children }: Props = $props()
  const tools = [
    ['pen', 'Pen', 'M2 15Q7 -2 10 12T22 9'],
    ['line', 'Straight line', 'M3 19 21 5'],
    ['rectangle', 'Rectangle', 'M4 5H20V19H4Z'],
    ['filled', 'Filled rectangle', 'M4 5H20V19H4Z'],
    ['eraser', 'Eraser', 'm3 15 11-12 8 7-10 11H9Zm5-5 8 7m-4 4h9'],
  ] as const
  type Tool = typeof tools[number][0] | 'select'
  let tool = $state<Tool>('pen')
  let color = $state('#333333')
  let thickness = $state(3)
  let draft = $state<ArtStroke | null>(null)
  let pointer: number | null = null
  let undoStack = $state.raw<ArtStroke[][]>([])
  let redoStack = $state.raw<ArtStroke[][]>([])
  let surface = $state<HTMLButtonElement>()!
  let canvas: SVGSVGElement

  function round(value: number) { return Math.round(value * 10) / 10 }

  function strokePath(points: number[]): string {
    let path = `M ${points[0]} ${points[1]}`
    for (let i = 2; i + 3 < points.length; i += 2) {
      path += ` Q ${points[i]} ${points[i + 1]} ${round((points[i] + points[i + 2]) / 2)} ${round((points[i + 1] + points[i + 3]) / 2)}`
    }
    return `${path} L ${points[points.length - 2]} ${points[points.length - 1]}`
  }

  function cancelDraft() {
    if (pointer !== null && surface?.hasPointerCapture(pointer)) surface.releasePointerCapture(pointer)
    pointer = null
    draft = null
  }

  function commit(next: ArtStroke[], summary: string) {
    undoStack = [...undoStack.slice(-49), strokes]
    redoStack = []
    onChange(next, summary)
  }

  function undo() {
    const previous = undoStack.at(-1)
    if (!previous) return
    cancelDraft()
    undoStack = undoStack.slice(0, -1)
    redoStack = [...redoStack, strokes]
    onChange(previous, 'Undo drawing', true)
  }

  function redo() {
    const next = redoStack.at(-1)
    if (!next) return
    cancelDraft()
    redoStack = redoStack.slice(0, -1)
    undoStack = [...undoStack, strokes]
    onChange(next, 'Redo drawing', true)
  }

  function eraseAt(x: number, y: number) {
    const point = new DOMPoint(x, y)
    for (let i = strokes.length - 1; i >= 0; i--) {
      const shape = canvas.children[i] as SVGGeometryElement
      if ((shape.getAttribute('fill') !== 'none' && shape.isPointInFill(point)) || shape.isPointInStroke(point)) {
        commit(strokes.toSpliced(i, 1), 'Erase stroke')
        return
      }
    }
  }

  function position(event: PointerEvent, rect: DOMRect) {
    return {
      x: round(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * surface.offsetWidth),
      y: round(Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) * surface.offsetHeight),
    }
  }

  function begin(event: PointerEvent) {
    if (event.button !== 0 || pointer !== null) return
    event.preventDefault()
    surface.focus({ preventScroll: true })
    const { x, y } = position(event, surface.getBoundingClientRect())
    if (tool === 'eraser') return eraseAt(x, y)
    surface.setPointerCapture(event.pointerId)
    pointer = event.pointerId
    draft = { id: newStrokeId(), color, width: thickness, points: [x, y],
      ...(tool === 'rectangle' || tool === 'filled' ? { shape: tool } : {}) }
  }

  function move(event: PointerEvent) {
    if (!draft || pointer !== event.pointerId) return
    const rect = surface.getBoundingClientRect()
    const points = draft.points
    if (tool !== 'pen') {
      const { x, y } = position(event, rect)
      points[2] = x
      points[3] = y
      return
    }
    const samples = event.getCoalescedEvents?.()
    for (const sample of samples?.length ? samples : [event]) {
      const { x, y } = position(sample, rect)
      if (Math.hypot(x - points[points.length - 2], y - points[points.length - 1]) >= 1.2) points.push(x, y)
    }
  }

  function finish(event: PointerEvent) {
    if (!draft || pointer !== event.pointerId) return
    move(event)
    const stroke = draft
    const [x, y, x2, y2] = stroke.points
    cancelDraft()
    if (stroke.shape && (x === x2 || y === y2)) return
    commit([...strokes, stroke], stroke.shape ? 'Draw rectangle' : 'Draw stroke')
  }

  function choose(next: Tool) {
    cancelDraft()
    tool = next
  }

  function keydown(event: KeyboardEvent) {
    if (event.target instanceof HTMLInputElement) return
    if (event.key === 'Escape' && (draft || tool !== 'pen')) choose('pen')
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') event.shiftKey ? redo() : undo()
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') redo()
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  $effect(() => { if (!hasImages && tool === 'select') choose('pen') })
</script>

{#snippet shape(stroke: ArtStroke)}
  {const p = $derived(stroke.points)}
  {const ink = $derived(/^#[0-9a-f]{3,8}$/i.test(stroke.color) ? stroke.color : '#333333')}
  {const size = $derived(Math.max(.5, Math.min(64, stroke.width)))}
  {#if stroke.shape && p.length >= 4}
    <rect x={Math.min(p[0], p[2])} y={Math.min(p[1], p[3])} width={Math.abs(p[2] - p[0])} height={Math.abs(p[3] - p[1])}
      fill={stroke.shape === 'filled' ? ink : 'none'} stroke={stroke.shape === 'filled' ? 'none' : ink} stroke-width={size} />
  {:else if p.length >= 4}
    <path d={strokePath(p)} fill="none" stroke={ink} stroke-width={size} stroke-linecap="round" stroke-linejoin="round" />
  {:else}
    <circle cx={p[0]} cy={p[1]} r={size / 2} fill={ink} />
  {/if}
{/snippet}

{#snippet layer()}
  <svg class="stroke-canvas" aria-hidden="true" bind:this={canvas}>
    {#each strokes as stroke (stroke.id)}{@render shape(stroke)}{/each}
    {#if draft}{@render shape(draft)}{/if}
  </svg>
  {#if tool !== 'select'}
    <button type="button" bind:this={surface} class={['draw-surface', tool === 'eraser' && 'eraser']}
      aria-label="Drawing surface. Drag to draw, or tap to place a dot." aria-roledescription="drawing canvas"
      onpointerdown={begin} onpointermove={move} onpointerup={finish}
      onlostpointercapture={event => { if (pointer === event.pointerId) cancelDraft() }} onkeydown={keydown}></button>
  {/if}
{/snippet}

<div class="draw-toolbar" role="toolbar" aria-label="Drawing controls" tabindex="-1" onkeydown={keydown}>
  <div role="group" aria-label="Drawing tool">
    {#if hasImages}
      <button type="button" title="Select and move images" aria-label="Select and move images" aria-pressed={tool === 'select'} onclick={() => choose('select')}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 3 16 10-7 1-3 7Z" /></svg>
      </button>
    {/if}
    {#each tools as [id, label, path]}
      <button type="button" title={label} aria-label={label} aria-pressed={tool === id} onclick={() => choose(id)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={path} fill={id === 'filled' ? 'currentColor' : 'none'} /></svg>
      </button>
    {/each}
  </div>
  <div role="group" aria-label="Drawing history">
    <button type="button" aria-label="Undo drawing" title="Undo (Ctrl/⌘ Z)" disabled={!undoStack.length} onclick={undo}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4v7h7M4 11a8 8 0 1 1 2 8" /></svg>
    </button>
    <button type="button" aria-label="Redo drawing" title="Redo (Ctrl/⌘ Shift Z)" disabled={!redoStack.length} onclick={redo}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4v7h-7m7 0a8 8 0 1 0-2 8" /></svg>
    </button>
  </div>
  <div role="group" aria-label="Brush thickness">
    <label title="Drawing color" style:background={color}><input type="color" bind:value={color} aria-label="Drawing color" /></label>
    {#each [1, 3, 6, 12, 24] as size}
      <button type="button" title="{size} px" aria-label="{size} px" aria-pressed={thickness === size} onclick={() => thickness = size}>{size}</button>
    {/each}
  </div>
  {@render actions()}
</div>
{@render children(layer)}

<style>
  .stroke-canvas, .draw-surface {
    position: absolute; inset: 0; width: 100%; height: 100%; z-index: 2;
  }
  .stroke-canvas { pointer-events: none; overflow: visible; }
  .draw-surface {
    padding: 0; border: none; background: transparent; cursor: crosshair; touch-action: none; user-select: none;
  }
  .draw-surface:focus-visible { outline: 1.5px solid var(--accent); outline-offset: -2px; }
  .eraser { cursor: cell; }
  .draw-toolbar {
    display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; padding: 5px 7px;
    color: var(--text-2); background: var(--surface-2); border-bottom: 1px solid var(--border);
  }
  [role='group'] { display: flex; align-items: center; gap: 2px; }
  [role='group'] + [role='group'] { border-left: 1px solid var(--border-strong); padding-left: 6px; }
  .draw-toolbar button, label {
    display: grid; place-items: center; width: 25px; height: 25px; border-radius: 6px;
    font: 550 12px var(--font-mono, monospace); color: inherit; cursor: pointer; padding: 0; background: none; border: none;
  }
  .draw-toolbar button:hover:enabled { background: var(--hover); color: var(--text); }
  .draw-toolbar button[aria-pressed='true'] { color: var(--accent); background: var(--accent-soft); }
  .draw-toolbar button:disabled { opacity: .32; cursor: default; }
  .draw-toolbar svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.85; stroke-linecap: round; stroke-linejoin: round; }
  label { width: 19px; height: 19px; margin: 0 4px; border-radius: 50%; box-shadow: 0 0 0 2px var(--surface), 0 0 0 3px var(--border-strong); }
  label:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
  input { opacity: 0; width: 100%; height: 100%; cursor: pointer; padding: 0; }
</style>
