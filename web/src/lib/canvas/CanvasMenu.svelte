<script lang="ts">
  import { onMount } from 'svelte'
  import Icon from './Icon.svelte'

  const choices = [
    ['agent', 'Agent'], ['terminal', 'Terminal'], ['board', 'Notes'], ['qcs', 'QCS chat'], ['drawing', 'Drawing'],
    ['group', 'Group'], ['page', 'Page'], ['ticket_board', 'Kanban'], ['fit', 'Fit all'],
  ] as const
  type Action = typeof choices[number][0]
  let { x, y, onchoose, onclose }: { x: number; y: number; onchoose: (action: Action) => void; onclose: () => void } = $props()
  let dialog: HTMLDialogElement
  let active = $state(-1)
  let width = $state(innerWidth)
  let height = $state(innerHeight)
  const radius = $derived(Math.min(117, Math.min(width, height) / 2.72))
  const extent = $derived(radius * 1.36)
  const clamp = (v: number, max: number) => Math.max(extent, Math.min(max - extent, v))
  const cx = $derived(clamp(x, width))
  const cy = $derived(clamp(y, height))
  const sector = 2 * Math.PI / choices.length
  let dragged = false

  function hit(e: MouseEvent, dragging = false) {
    const dx = e.clientX - cx, dy = e.clientY - cy
    const distance = Math.hypot(dx, dy)
    if (distance < radius * .44 || (!dragging && distance > extent)) return -1
    return (Math.round(Math.atan2(dx, -dy) / sector) + choices.length) % choices.length
  }
  function point(e: PointerEvent) {
    const dragging = (e.buttons & 2) !== 0 || e.button === 2
    if (dragging && Math.hypot(e.clientX - x, e.clientY - y) < radius * .25) {
      active = -1
      return
    }
    if (dragging) dragged = true
    active = hit(e, dragging)
  }
  function release(e: PointerEvent) {
    if (e.button !== 2) return
    point(e)
    if (dragged) choose(active)
  }
  function choose(i: number) {
    if (i < 0) onclose()
    else onchoose(choices[i][0])
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') choose(active)
    else if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) active = (active + 1) % choices.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'Tab') active = (Math.max(active, 0) + choices.length - 1) % choices.length
    else if (e.key === 'Escape') onclose()
    else return
    e.stopPropagation()
    e.preventDefault()
  }
  onMount(() => {
    dialog.showModal()
    dialog.focus()
    return () => dialog.close()
  })
</script>

<svelte:window bind:innerWidth={width} bind:innerHeight={height} />

<dialog bind:this={dialog} aria-label="Canvas actions" oncancel={onclose} oncontextmenu={e => e.preventDefault()}
  onpointermove={point} onpointerup={release} onpointercancel={onclose}
  onkeydown={key} onclick={e => { if (e.target === dialog) choose(hit(e)) }}>
  <div class="ring" style:left="{cx}px" style:top="{cy}px" style:--radius="{radius}px">
    {#if active >= 0}<span class="beam" style:transform="rotate({active * sector}rad)"></span>{/if}
    <button class="hub" type="button" aria-label="Close menu" onclick={onclose}>
      <span aria-live="polite">{active < 0 ? 'Create' : choices[active][1]}</span>
      <small>{active < 0 ? 'Esc to close' : active === 7 ? 'Workspace' : 'New'}</small>
    </button>
    {#each choices as [action, label], i (action)}
      <button type="button" class={['petal', active === i && 'current']} aria-label={action === 'fit' ? label : `New ${label}`}
        style:left="{Math.sin(i * sector) * radius}px" style:top="{-Math.cos(i * sector) * radius}px"
        onfocus={() => active = i} onclick={() => onchoose(action)}>
        <Icon name={action} size={19} />{label}
      </button>
    {/each}
  </div>
</dialog>

<style>
  dialog { position: fixed; inset: 0; margin: 0; width: 100vw; height: 100dvh; max-width: none; max-height: none; padding: 0; border: 0; outline: none; background: transparent; user-select: none; }
  dialog::backdrop { background: color-mix(in oklab, var(--bg) 28%, transparent); }
  .ring { position: absolute; pointer-events: none; animation: appear .14s ease-out; }
  button { position: absolute; display: grid; place-content: center; justify-items: center; gap: 4px; border-radius: 50%; translate: -50% -50%; pointer-events: auto; color: var(--text); font-weight: 550; background: color-mix(in oklab, var(--surface-raised) 90%, transparent); backdrop-filter: blur(16px); border: 1px solid var(--border-strong); box-shadow: 0 4px 14px #0002, 0 1px 3px #0001; }
  .hub { width: calc(var(--radius)*.87); aspect-ratio: 1; padding: 0; font-size: 13px; border: 2px solid var(--accent); box-shadow: 0 0 0 5px var(--accent-soft), 0 6px 24px #0003; }
  small { color: var(--muted); font-size: 10px; font-weight: 400; }
  .petal { width: calc(var(--radius)*.62); aspect-ratio: 1; padding: 0; font-size: min(10.5px, calc(var(--radius)*.105)); white-space: nowrap; transition: scale .12s ease-out; }
  .petal :global(svg) { color: var(--accent); }
  .current { background: var(--accent); color: var(--on-accent); border-color: transparent; scale: 1.12; }
  .current :global(svg) { color: inherit; }
  .beam { position: absolute; bottom: 0; left: -2px; width: 4px; height: var(--radius); background: var(--accent); transform-origin: 50% bottom; }
  @keyframes appear { from { scale: .86; opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { .ring { animation: none; } .petal { transition: none; } }
</style>
