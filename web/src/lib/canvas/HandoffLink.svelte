<script lang="ts">
  import type { ProjectState, Tile } from '../../../../packages/shared'
  import { onMount, untrack } from 'svelte'
  import { logSources } from '../../../../packages/shared/log'
  import { paneLogs, watchedPanes } from '../logs'
  import { SvelteMap } from 'svelte/reactivity'
  import HandoffPrompt from './HandoffPrompt.svelte'
  import type { Candidate, HandoffEvent, WatchState } from '../../../../packages/shared/discussion'
  import { collectCard } from '../handoff'
  import HandoffLog from './HandoffLog.svelte'
  import HandoffReview from '../HandoffReview.svelte'
  import { api, connection, handoffUpdate, liveSessions, notify, sendAgent } from '../store'
  import { tileMeta, tileRect, type TileLinkPreviews } from './model'
  import Icon from './Icon.svelte'

  interface Props {
    from: Tile
    ruleKey: string
    to: Tile
    after: number
    latest: number
    project: ProjectState
    previews: TileLinkPreviews
    zoom: number
    hidden: boolean
    onsave: (value?: number) => void
  }
  let { from, to, after, latest, project, previews, zoom, hidden, onsave, ruleKey }: Props = $props()
  let rule = $state('')
  let judge = $state.raw<WatchState['judge']>()
  let batching = $state(false)

  function changeRule(text: string) {
    rule = text.trim()
    try { localStorage.setItem(ruleKey, rule) } catch { notify('Rule saved for this tab only.') }
    void sync('watch')
  }
  let candidates = $state.raw<Candidate[]>([])
  let anchor = $state<HTMLDivElement>()
  let selected = $state('')
  let saving = $state(false)
  const edits = new SvelteMap<string, { text: string; files: Candidate['files'] }>()
  const index = $derived(Math.max(0, candidates.findIndex(item => item.id === selected)))
  const active = $derived(candidates[index])
  const discussion = $derived(!!logSources[from.kind])
  const pane = $derived(logSources[from.kind] === 'pane')
  const edit = $derived(active && edits.get(active.id))
  const review = $derived(discussion && active ? [active] : candidates)
  const text = $derived(edit?.text ?? review.map(item => item.text).join('\n\n'))
  const files = $derived(edit?.files ?? [])
  let through = $state(0)
  let open = $state(false)
  let details = $state(false)
  let quiet = $state(false)
  let reviewed = $state(false)
  const tooltipId = $props.id()
  let hovering = $state(false)
  let keyboardFocus = $state(false)
  let below = $state(false)
  let offset = $state(0)
  let outcome = $state('')
  const showStatus = $derived((hovering || keyboardFocus) && !open && !details)
  const online = $derived($connection === 'online' && liveSessions.has(to.target_ref))
  let busy = $state(false)
  let failure = $state('')
  const pending = $derived(!discussion && latest > Math.max(after, through) && !open && !reviewed)
  const status = $derived.by(() => {
    if (!online) return 'Agent offline'
    if (pane && !paneLogs.has(from.id)) return 'Waiting for chat access'
    if (batching) return 'Collecting messages…'
    if (busy) return 'Pi is reading the discussion…'
    if (failure) return 'Pi could not finish · click for details'
    if (pending) return 'Checking changes…'
    if (reviewed) return latest > through ? 'Draft saved · new changes waiting' : 'Draft saved for review'
    if (candidates.length) return candidates.length === 1 ? '1 draft to review' : `${candidates.length} drafts to review`
    return judge?.last || outcome || 'No new matches'
  })
  let events = $state<HandoffEvent[]>([])
  function record(action: string, message: string) {
    events.push({ at: Date.now(), action, message })
    if (events.length > 200) events.shift()
  }

  function placeTooltip(button: HTMLElement) {
    const bounds = button.getBoundingClientRect()
    const x = bounds.left + bounds.width / 2
    below = bounds.top < 104
    offset = Math.max(132 - x, Math.min(0, window.innerWidth - 132 - x))
  }

  const agent = $derived(tileMeta(to, project).label)
  const source = $derived(tileMeta(from, project).label)
  const wire = $derived.by(() => {
    const a = previews[from.id] ?? tileRect(from)
    const b = previews[to.id] ?? tileRect(to)
    let x = a.x + a.w / 2, y = a.y + a.h / 2
    let X = b.x + b.w / 2, Y = b.y + b.h / 2
    const gapX = Math.abs(X - x) - (a.w + b.w) / 2
    const gapY = Math.abs(Y - y) - (a.h + b.h) / 2
    let mx, my, d
    if (Math.max(gapX, gapY) < 12 / zoom) {
      y = a.y; Y = b.y
      mx = (x + X) / 2; my = Math.min(y, Y) - 38 / zoom
      d = `M${x},${y} Q${x},${my} ${mx},${my} Q${X},${my} ${X},${Y}`
    } else if (gapX >= gapY) {
      const sign = Math.sign(X - x)
      x += sign * a.w / 2; X -= sign * b.w / 2
      mx = (x + X) / 2; my = (y + Y) / 2
      d = `M${x},${y} C${mx},${y} ${mx},${Y} ${X},${Y}`
    } else {
      const sign = Math.sign(Y - y)
      y += sign * a.h / 2; Y -= sign * b.h / 2
      mx = (x + X) / 2; my = (y + Y) / 2
      d = `M${x},${y} C${x},${my} ${X},${my} ${X},${Y}`
    }
    return { d, mx, my, X, Y }
  })

  let requestId = 0
  async function sync(action: 'watch' | 'retry' | 'recent' | 'approve' | 'reject', decision?: {
    draft: string; reason?: string; text?: string; files?: string[]
  }) {
    const id = ++requestId
    try {
      const cursor = Math.max(after, through)
      const log = paneLogs.get(from.id)
      const entries = action === 'recent' ? log?.read(0, true)
        : log && latest > cursor && !decision && !busy ? log.read(cursor) : undefined
      const state = await api<WatchState>('/api/handoff', 'POST', {
        action, source: from.id, channel: from.target_ref, agent: to.id, recipient: to.target_ref, after, entries, rule, ...decision,
      })
      if (decision) {
        if (action === 'approve') notify(`Handed off to ${agent}`, 'success')
        outcome = action === 'approve' ? 'Handoff submitted' : 'Rejected · nothing sent'
      }
      if (requestId !== id) return
      busy = state.status === 'running'
      batching = state.status === 'batching'
      judge = state.judge
      failure = state.error
      events = state.events
      through = state.through
      if (state.drafts.length !== candidates.length || state.drafts.some((item, i) => item.id !== candidates[i].id)) {
        const previous = new Map(candidates.map(item => [item.id, item]))
        const current = active?.id
        candidates = state.drafts.map(item => previous.get(item.id) ?? item)
        if (current && !candidates.some(item => item.id === current)) {
          edits.delete(current)
          selected = ''
          open = reviewed = false
        }
        quiet = false
      }
      if (state.after > after) onsave(state.after)
    } catch (error) {
      if (decision) {
        notify(error instanceof Error ? error.message : 'Could not review this handoff.')
        return
      }
      if (id !== requestId) return
      busy = false
      failure = error instanceof Error ? error.message : 'Cannot reach the handoff watcher.'
      record('Error', failure)
    }
  }

  $effect(() => {
    if (!pane || $connection !== 'online' || busy || failure || latest <= Math.max(after, through)) return
    untrack(() => void sync('watch'))
  })

  onMount(() => {
    if (!discussion) return
    const sourceId = from.id
    try { rule = localStorage.getItem(ruleKey) ?? '' } catch { rule = '' }
    if (pane) watchedPanes.set(sourceId, (watchedPanes.get(sourceId) ?? 0) + 1)
    const reconnect = connection.subscribe(status => {
      if (status === 'online' && (!pane || latest <= after || failure)) void sync('watch')
    })
    const update = handoffUpdate.subscribe(event => {
      if (event?.source === from.id && event.agent === to.id) void sync('watch')
    })
    return () => {
      requestId++
      reconnect()
      update()
      if (pane) {
        const count = watchedPanes.get(sourceId) ?? 0
        if (count > 1) watchedPanes.set(sourceId, count - 1)
        else watchedPanes.delete(sourceId)
      }
    }
  })

  $effect(() => {
    if (!pending) return
    const until = latest
    const timer = setTimeout(() => {
      candidates = collectCard(from, project, after)
      through = until
      quiet = false
      for (const item of candidates) record('Matched', item.reason)
      if (!candidates.length) {
        record('Skipped', 'No eligible content in this revision')
        onsave(until)
      }
    }, 500)
    return () => clearTimeout(timer)
  })

  async function decide(action: 'approve' | 'reject', reason?: string, message = text, attachments = files) {
    if (!active || saving) return
    if (action === 'approve' && !online) return notify('This agent is offline. Nothing was sent.')
    const ids = attachments.map(file => file.id)
    if (discussion) {
      saving = true
      try {
        const draft = active.id
        await sync(action, action === 'approve' ? { draft, text: message, files: ids } : { draft, reason })
      } finally { saving = false }
      return
    }
    if (action === 'approve') {
      const refs = attachments.map(f => `${f.image ? '!' : ''}[${f.name.replace(/[\[\]\\\n]/g, '_')}](art://${f.id})`).join('\n')
      sendAgent(to.target_ref, { type: 'input', text: message, assets: ids, turn: { id: crypto.randomUUID(), attachments: refs } })
      record('Submitted', `${message.length} characters · ${ids.length} files → ${agent}`)
      notify(`Handed off to ${agent}`, 'success')
    } else record('Rejected', reason || 'Nothing sent')
    onsave(through)
    edits.clear()
    candidates = []
    open = details = reviewed = false
  }
</script>

{#if !hidden}
  <svg class="route" aria-hidden="true" width="1" height="1">
    <path d={wire.d} />
    <circle cx={wire.X} cy={wire.Y} r={4 / zoom} />
  </svg>
  <div class="relay" bind:this={anchor} style:left="{wire.mx}px" style:top="{wire.my}px" style:transform="translate(-50%,-50%) scale({1 / zoom})">
    <button type="button" class={['bot', candidates.length && 'ready', { busy, failed: !!failure }]} aria-busy={busy}
      aria-label="Review connection from {source} to {agent}" aria-describedby={showStatus ? tooltipId : undefined}
      onpointerenter={event => {
        keyboardFocus = false
        placeTooltip(event.currentTarget)
        hovering = event.pointerType !== 'touch'
      }}
      onpointerleave={() => hovering = false}
      onfocus={event => { placeTooltip(event.currentTarget); keyboardFocus = event.currentTarget.matches(':focus-visible') }}
      onblur={() => keyboardFocus = false}
      onkeydown={event => { if (event.key === 'Escape') hovering = keyboardFocus = false }}
      onclick={() => {
        hovering = keyboardFocus = false
        details = true
      }}>
      <Icon name="agent" size={17} />
    </button>
    {#if showStatus && (!active || quiet || !below)}
      <div id={tooltipId} role="tooltip" class={['status', { below }]} style:margin-left="{offset}px">{status}</div>
    {/if}
    {#if anchor && active && !quiet && !open && !details}
      {#key active.id}
        <HandoffPrompt {anchor} {text} {files} {agent} {online} {saving} {index} total={discussion ? candidates.length : 1}
          onmove={next => { selected = candidates[next].id; reviewed = edits.has(selected) }}
          onedit={() => open = true} onhide={() => quiet = true}
          onapprove={() => void decide('approve')} onreject={reason => void decide('reject', reason)} />
      {/key}
    {/if}
  </div>
  {#if details}
    <HandoffLog {source} {agent} {events} {busy} target={to.target_ref} count={candidates.length} onclose={() => details = false}
      {judge} {rule} onrule={discussion ? changeRule : undefined}
      onretry={failure ? () => void sync('retry') : undefined}
      oncheck={discussion && latest > 0 ? () => void sync('recent') : undefined}
      ondisconnect={() => onsave()} onreview={() => { details = false; open = true }} />
  {:else if open && candidates.length}
    <HandoffReview {source} {agent} candidates={review} {saving}
      onapprove={(message, attachments) => void decide('approve', undefined, message, attachments)}
      onclose={(text, files) => {
        edits.set(active.id, { text, files })
        record('Draft saved', 'Waiting for review')
        reviewed = true
        open = quiet = false
      }} onreject={reason => void decide('reject', reason)} />
  {/if}
{/if}

<style>
  .route { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; color: var(--accent); }
  path { fill: none; stroke: currentColor; stroke-width: 1.6; opacity: .6; vector-effect: non-scaling-stroke; }
  circle { fill: currentColor; }
  .relay { position: absolute; z-index: 10000; font-size: 12px; }
  button { display: grid; place-items: center; padding: 5px; border: 0; border-radius: 6px; background: transparent; font: inherit; color: inherit; }
  button:hover { color: var(--accent); background: var(--hover); }
  .bot { border-radius: 50%; border: 1px solid var(--accent-line); background: var(--surface-raised); color: var(--accent); box-shadow: var(--shadow-tile); width: 30px; height: 30px; }
  .bot.ready, .bot:hover { color: var(--on-accent); background: var(--accent); }
  .bot.failed { color: var(--danger); border-color: currentColor; }
  .bot.busy::after { content: ''; position: absolute; inset: -3px; border: 2px solid var(--accent-line); border-top-color: var(--accent); border-radius: 50%; }
  @media (prefers-reduced-motion: no-preference) {
    .bot.busy::after { animation: scan 1s linear infinite; }
    @keyframes scan { to { transform: rotate(360deg); } }
  }
  .status {
    position: absolute; width: max-content; max-width: min(240px, 100vw - 24px);
    bottom: 36px; left: 50%; transform: translateX(-50%); pointer-events: none;
    padding: 4px 8px; font-size: 11px; line-height: 1.4; color: var(--muted);
    background: var(--surface-raised); border: 1px solid var(--border-faint); border-radius: 7px;
    box-shadow: 0 2px 6px #0001;
  }
  .status.below { bottom: auto; top: 36px; }
</style>
