<script lang="ts">
  import type { Tile, TimelineEvent } from '../../../../packages/shared'
  import { state as projectState, refresh } from '../store'
  import LinkText from './LinkText.svelte'
  import { errorText, formatDateLabel, formatDateTime, formatTime, prettyJson } from './util'

  interface Props {
    tile: Tile
    focused?: boolean
    zoom?: number
  }

  let { tile, focused = false }: Props = $props()

  const KIND_LABELS: Record<string, string> = {
    commit: 'commit',
    page_edit: 'page',
    ticket_change: 'ticket',
    workstream: 'workstream',
    artifact: 'artifact',
    check: 'check',
  }

  interface TimelineGroup {
    key: string
    label: string
    events: TimelineEvent[]
  }

  let kindFilter = $state('all')
  let query = $state('')
  let refreshing = $state(false)
  let refreshError = $state('')

  const events = $derived.by(() =>
    [...($projectState?.timeline ?? [])].sort((a, b) => b.ts - a.ts || b.id - a.id),
  )

  const kinds = $derived.by(() => {
    const set = new Set<string>()
    for (const event of events) set.add(event.kind || 'event')
    return Array.from(set).sort()
  })

  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase()
    return events.filter((event) => {
      if (kindFilter !== 'all' && event.kind !== kindFilter) return false
      if (!q) return true
      return [event.summary, event.actor, event.ref_id, event.kind].some((value) =>
        (value ?? '').toLowerCase().includes(q),
      )
    })
  })

  const groups = $derived.by(() => {
    const out: TimelineGroup[] = []
    const map = new Map<string, TimelineGroup>()
    for (const event of filtered) {
      const date = new Date(event.ts)
      const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
      let group = map.get(key)
      if (!group) {
        group = { key, label: formatDateLabel(event.ts), events: [] }
        map.set(key, group)
        out.push(group)
      }
      group.events.push(event)
    }
    return out
  })

  $effect(() => {
    if (kindFilter !== 'all' && !kinds.includes(kindFilter)) kindFilter = 'all'
  })

  function kindLabel(kind: string): string {
    return KIND_LABELS[kind] ?? (kind ? kind.replaceAll('_', ' ') : 'event')
  }

  async function doRefresh(): Promise<void> {
    if (refreshing) return
    refreshing = true
    refreshError = ''
    try {
      await refresh()
    } catch (err) {
      refreshError = errorText(err)
    } finally {
      refreshing = false
    }
  }
</script>

<div class="timeline-tile {focused ? 'is-focused' : ''}" data-timeline>
  <header class="tile-head">
    <div class="title-wrap">
      <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.2" />
        <path d="M8 5v3.2l2.1 1.2" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <span class="tile-title">Timeline</span>
      <span class="badge">{filtered.length}{filtered.length === events.length ? '' : ` / ${events.length}`}</span>
    </div>
    <button type="button" class="btn" disabled={refreshing} onclick={doRefresh}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>
  </header>

  <div class="filters">
    <label class="filter-field">
      <span class="sr-only">Filter timeline by kind</span>
      <select bind:value={kindFilter}>
        <option value="all">All kinds</option>
        {#each kinds as kind (kind)}
          <option value={kind}>{kindLabel(kind)}</option>
        {/each}
      </select>
    </label>
    <label class="filter-field grow">
      <span class="sr-only">Search timeline</span>
      <input type="search" bind:value={query} placeholder="Search events, actors, refs…" autocomplete="off" />
    </label>
    {#if query || kindFilter !== 'all'}
      <button
        type="button"
        class="btn subtle"
        onclick={() => {
          query = ''
          kindFilter = 'all'
        }}
      >Clear</button>
    {/if}
  </div>

  {#if refreshError}
    <div class="banner error" role="alert">
      <span>{refreshError}</span>
      <button type="button" class="btn subtler" onclick={() => (refreshError = '')}>Dismiss</button>
    </div>
  {/if}

  <div class="events-scroll">
    {#if !$projectState && events.length === 0}
      <div class="state-center">Loading timeline…</div>
    {:else if events.length === 0}
      <div class="state-center">No activity yet. Page edits, ticket changes, workstreams and checks will appear here.</div>
    {:else if filtered.length === 0}
      <div class="state-center">
        <p>No events match the current filters.</p>
        <button
          type="button"
          class="btn"
          onclick={() => {
            query = ''
            kindFilter = 'all'
          }}
        >Clear filters</button>
      </div>
    {:else}
      {#each groups as group (group.key)}
        <section class="day-group" aria-label={group.label}>
          <h2 class="day-heading">{group.label}</h2>
          <ol class="events">
            {#each group.events as event (event.id)}
              <li class="event kind-{event.kind}">
                <span class="rail" aria-hidden="true"><span class="dot"></span></span>
                <article class="event-card">
                  <div class="event-top">
                    <span class="kind-badge">{kindLabel(event.kind)}</span>
                    <span class="actor" title={`Actor: ${event.actor}`}>{event.actor || 'system'}</span>
                    <time class="time" datetime={new Date(event.ts).toISOString()} title={formatDateTime(event.ts)}>{formatTime(event.ts)}</time>
                  </div>
                  <div class="event-summary"><LinkText text={event.summary || '—'} /></div>
                  {#if event.ref_id}
                    <div class="event-ref">
                      <span class="ref-caption">ref</span>
                      <LinkText text={event.ref_id} />
                    </div>
                  {/if}
                  {#if prettyJson(event.payload_json)}
                    <details class="payload">
                      <summary>Payload</summary>
                      <pre>{prettyJson(event.payload_json)}</pre>
                    </details>
                  {/if}
                </article>
              </li>
            {/each}
          </ol>
        </section>
      {/each}
    {/if}
  </div>
</div>

<style>
  .timeline-tile {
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
  }

  .icon {
    width: 14px;
    height: 14px;
    color: var(--text-2);
    flex: none;
  }

  .tile-title {
    font-weight: 650;
    font-size: 13px;
  }

  .badge {
    font-size: 10px;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 1px 6px;
    background: var(--bg);
    font-variant-numeric: tabular-nums;
  }

  .btn {
    font: inherit;
    font-size: 12px;
    padding: 4px 9px;
    border-radius: 5px;
    border: 1px solid var(--border);
    background: var(--surface-3);
    color: var(--text);
    cursor: pointer;
    line-height: 1.35;
    white-space: nowrap;
    flex: none;
  }

  .btn:hover:not(:disabled) {
    border-color: var(--border-strong);
    background: var(--surface-3);
  }

  .btn:focus-visible,
  input:focus-visible,
  select:focus-visible,
  .payload summary:focus-visible {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  .btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .btn.subtle {
    background: transparent;
  }

  .btn.subtler {
    background: transparent;
    padding: 2px 8px;
    border-color: color-mix(in oklab, var(--danger) 35%, transparent);
    color: var(--danger);
  }

  .filters {
    flex: none;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    background: var(--surface-sunken);
  }

  .filter-field {
    display: flex;
    min-width: 0;
  }

  .filter-field.grow {
    flex: 1;
  }

  .filters select,
  .filters input {
    font: inherit;
    font-size: 12px;
    padding: 4px 7px;
    border-radius: 5px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    min-width: 0;
    width: 100%;
  }

  .filters input::placeholder {
    color: var(--faint);
  }

  .banner {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 10px;
    font-size: 12px;
    border-bottom: 1px solid var(--border);
  }

  .banner.error {
    color: var(--danger);
    background: var(--danger-soft);
    border-color: color-mix(in oklab, var(--danger) 35%, transparent);
  }

  .events-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 8px 10px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }

  .state-center {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 20px;
    color: var(--muted);
    text-align: center;
  }

  .state-center p {
    margin: 0;
    max-width: 420px;
  }

  .day-group {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .day-heading {
    margin: 0;
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    position: sticky;
    top: 0;
    z-index: 1;
    padding: 3px 2px;
    background: var(--surface);
  }

  .events {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .event {
    display: flex;
    gap: 8px;
    min-width: 0;
  }

  .rail {
    flex: none;
    width: 12px;
    display: flex;
    justify-content: center;
    padding-top: 9px;
    position: relative;
  }

  .rail::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: -5px;
    left: 50%;
    width: 1px;
    background: var(--border);
    transform: translateX(-50%);
  }

  .event:first-child .rail::before {
    top: 9px;
  }

  .event:last-child .rail::before {
    bottom: auto;
    height: 9px;
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--muted);
    border: 2px solid var(--surface);
    box-shadow: 0 0 0 1px var(--border);
    position: relative;
    z-index: 1;
    margin-top: 2px;
  }

  .event.kind-commit .dot {
    background: var(--text-2);
  }

  .event.kind-page_edit .dot {
    background: var(--info);
  }

  .event.kind-ticket_change .dot {
    background: var(--warn);
  }

  .event.kind-workstream .dot {
    background: var(--warn);
  }

  .event.kind-artifact .dot {
    background: var(--text-2);
  }

  .event.kind-check .dot {
    background: var(--ok);
  }

  .event-card {
    flex: 1;
    min-width: 0;
    border: 1px solid var(--border);
    border-radius: 7px;
    background: var(--bg);
    padding: 6px 9px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .event-card:hover {
    border-color: var(--border-strong);
  }

  .event-top {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    font-size: 11px;
  }

  .kind-badge {
    font-size: 9.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 0 6px;
    background: var(--surface-2);
    white-space: nowrap;
  }

  .event.kind-commit .kind-badge {
    color: var(--text-2);
    border-color: color-mix(in oklab, var(--text-2) 35%, transparent);
  }

  .event.kind-page_edit .kind-badge {
    color: var(--info);
    border-color: color-mix(in oklab, var(--info) 35%, transparent);
  }

  .event.kind-ticket_change .kind-badge {
    color: var(--warn);
    border-color: color-mix(in oklab, var(--warn) 35%, transparent);
  }

  .event.kind-workstream .kind-badge {
    color: var(--warn);
    border-color: color-mix(in oklab, var(--warn) 35%, transparent);
  }

  .event.kind-artifact .kind-badge {
    color: var(--text-2);
    border-color: color-mix(in oklab, var(--text-2) 35%, transparent);
  }

  .event.kind-check .kind-badge {
    color: var(--ok);
    border-color: color-mix(in oklab, var(--text-2) 35%, transparent);
  }

  .actor {
    color: var(--text-2);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 180px;
  }

  .time {
    margin-left: auto;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    flex: none;
  }

  .event-summary {
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }

  .event-ref {
    font-size: 11.5px;
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
  }

  .ref-caption {
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
  }

  .payload summary {
    cursor: pointer;
    font-size: 11px;
    color: var(--muted);
    user-select: none;
  }

  .payload summary:hover {
    color: var(--text);
  }

  .payload pre {
    margin: 5px 0 0;
    padding: 6px 7px;
    border-radius: 5px;
    background: var(--surface-sunken);
    border: 1px solid var(--border);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 220px;
    overflow: auto;
    color: var(--text-2);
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

  .timeline-tile.is-focused {
    background: var(--bg);
  }

  .timeline-tile.is-focused .events-scroll {
    padding-inline: max(12px, calc((100% - 820px) / 2));
  }
</style>
