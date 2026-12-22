<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte'
  import type { ProjectState, Tile } from '../../../../packages/shared'
  import { boardChannel, logSources } from '../../../../packages/shared/log'
  import { paneLogs } from '../logs'
  import { api, liveSessions, notify } from '../store'
  import HandoffLink from './HandoffLink.svelte'
  import type { TileLinkPreviews } from './model'
  import { pageSlug, ticketNumber } from './refs'

  let { project, previews, zoom, hidden }: { project: ProjectState; previews: TileLinkPreviews; zoom: number; hidden: boolean } = $props()
  let choosing = $state<{ id: string; x: number; y: number }>()
  let drag = $state<{ x: number; y: number; endX: number; endY: number }>()
  let origin: SVGSVGElement
  let release: (() => void) | undefined
  let root = $state('')
  let cursors = $state<Record<string, number>>({})
  onMount(() => {
    api<{ root: string }>('/api/health').then(health => {
      root = health.root
      try {
        const data = localStorage.getItem(`cairn:handoffs:${root}`)
        if (data) cursors = JSON.parse(data)
      } catch { notify('Could not load saved connections.') }
    }).catch(() => notify('Could not identify this project for agent connections.'))
  })
  const agents = $derived(project.canvas.tiles.filter(t => t.kind === 'agent' && t.target_ref))
  const source = $derived(choosing && project.canvas.tiles.find(t => t.id === choosing?.id))

  function key(from: Tile, to: Tile) {
    return JSON.stringify([from.id, from.target_ref, to.id, to.target_ref])
  }

  function save(id: string, value?: number) {
    if (value === undefined) {
      const [source, channel, agent, recipient] = JSON.parse(id)
      if (project.canvas.tiles.some(tile => tile.id === source && logSources[tile.kind])) {
        void api('/api/handoff', 'POST', { source, channel, agent, recipient, action: 'disconnect', after: 0 })
          .catch(() => notify('Could not stop the background watcher.'))
      }
      delete cursors[id]
      try { localStorage.removeItem(`cairn:judge:${root}:${id}`) } catch { /* Browser storage disabled. */ }
    } else cursors[id] = value
    try {
      localStorage.setItem(`cairn:handoffs:${root}`, JSON.stringify(cursors))
    } catch { notify('Connections are temporary because browser storage is disabled.', 'info') }
  }

  function latest(tile: Tile) {
    if (logSources[tile.kind] === 'pane') return paneLogs.get(tile.id)?.latest() ?? 0
    if (tile.kind === 'board') {
      const channel = boardChannel(tile.target_ref)
      return project.messages.findLast(m => m.to_target === channel)?.id ?? 0
    }
    if (tile.kind === 'ticket') return project.tickets.find(t => t.id === Number(ticketNumber(tile.target_ref)))?.updated_at ?? 0
    if (tile.target_ref.startsWith('art://')) return 1
    return project.pages.find(p => p.slug === pageSlug(tile.target_ref))?.rev ?? 0
  }

  const links = $derived.by(() => {
    const tiles = project.canvas.tiles
    return Object.entries(cursors).flatMap(([id, after]) => {
      const [fromId, fromRef, toId, toRef] = JSON.parse(id)
      const from = tiles.find(tile => tile.id === fromId && tile.target_ref === fromRef)
      const to = agents.find(tile => tile.id === toId && tile.target_ref === toRef)
      return from && to ? [{ id, from, to, after, latest: latest(from) }] : []
    })
  })

  function connect(from: Tile, to: Tile) {
    if (!liveSessions.has(to.target_ref)) return notify('Start the agent before connecting it.')
    const id = key(from, to)
    if (!root) return notify('Project information is not available yet.')
    if (logSources[from.kind] === 'pane' && !paneLogs.has(from.id)) return notify('Wait for the chat to load before connecting it.')
    if (cursors[id] === undefined) save(id, logSources[from.kind] ? latest(from) : 0)
    choosing = undefined
  }

  function cancel() {
    choosing = undefined
    drag = undefined
  }

  export function target(tile: Tile) {
    if (!source || hidden) return
    if (source.id === tile.id) return 'Source'
    if (tile.kind !== 'agent' || !tile.target_ref) return
    if (cursors[key(source, tile)] !== undefined) return 'Disconnect'
    return liveSessions.has(tile.target_ref) ? 'Connect' : 'Offline'
  }

  function choose(tile: Tile, x: number, y: number) {
    if (source?.id === tile.id) return cancel()
    if (!agents.length) return notify('Start a coding agent in this workspace first.', 'info')
    choosing = { id: tile.id, x, y }
    drag = undefined
  }

  export function pick(tile: Tile) {
    if (tile.kind === 'agent') {
      if (!source) return
      const id = key(source, tile)
      if (cursors[id] !== undefined) save(id)
      else connect(source, tile)
      cancel()
      return
    }
    choose(tile, tile.x + tile.w, tile.y)
    if (choosing) void tick().then(() => {
      document.querySelector<HTMLButtonElement>('.connection-target:enabled')?.focus({ preventScroll: true })
    })
  }

  $effect(() => {
    const start = choosing
    if (!start) return
    if (!source || hidden || !agents.length) return cancel()
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      cancel()
    }, options)
    window.addEventListener('pointerdown', event => {
      if (event.target instanceof Element && event.target.closest('.connection-target, .connect-btn')) return
      cancel()
    }, options)
    window.addEventListener('pointermove', event => {
      const bounds = origin.getBoundingClientRect()
      drag = { x: start.x, y: start.y, endX: (event.clientX - bounds.left) / zoom, endY: (event.clientY - bounds.top) / zoom }
    }, options)
    window.addEventListener('blur', cancel, { signal: controller.signal })
    return () => controller.abort()
  })

  export function start(event: PointerEvent, tile: Tile) {
    if (event.button !== 0 || release) return
    event.stopPropagation()
    if (choosing) {
      const same = choosing.id === tile.id
      cancel()
      if (same) return
    }
    const bounds = origin.getBoundingClientRect()
    const x = (event.clientX - bounds.left) / zoom
    const y = (event.clientY - bounds.top) / zoom
    function move(e: PointerEvent) {
      if (e.pointerId !== event.pointerId) return
      if (!drag && Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 5) return
      drag = { x, y, endX: (e.clientX - bounds.left) / zoom, endY: (e.clientY - bounds.top) / zoom }
    }
    function end(e: PointerEvent) {
      if (e.pointerId !== event.pointerId) return
      if (drag && e.type === 'pointerup') {
        const id = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-tile-frame]')?.dataset.tileFrame
        const target = agents.find(t => t.id === id)
        if (target) connect(tile, target)
      } else if (e.type === 'pointerup') choose(tile, x, y)
      release?.()
    }
    const controller = new AbortController()
    const options = { signal: controller.signal }
    release = () => { controller.abort(); release = undefined; drag = undefined }
    window.addEventListener('pointermove', move, options)
    window.addEventListener('pointerup', end, options)
    window.addEventListener('pointercancel', end, options)
    window.addEventListener('blur', release, options)
  }
  onDestroy(() => release?.())
</script>

<svg class="wire" bind:this={origin} aria-hidden="true" width="1" height="1">
  {#if drag}<path d={`M${drag.x} ${drag.y}L${drag.endX} ${drag.endY}`} />{/if}
</svg>
{#each links as link (link.id)}
  <HandoffLink {...link} ruleKey={`cairn:judge:${root}:${link.id}`} {project} {previews} {zoom} {hidden} onsave={value => save(link.id, value)} />
{/each}

<style>
  .wire { position:absolute; left:0; top:0; pointer-events:none; overflow:visible; z-index:9999; }
  path { fill:none; stroke:var(--accent); stroke-width:2; stroke-dasharray:6 4; vector-effect:non-scaling-stroke; }
</style>
