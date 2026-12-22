<script lang="ts">
  import type { Tile, TimelineEvent } from '../../../../packages/shared'
  import Icon from '../canvas/Icon.svelte'
  import Button from '../design/Button.svelte'
  import type { IconName } from '../canvas/icons'
  import { state as projectState, refresh } from '../store'
  import LinkText from './LinkText.svelte'
  import { linkify } from './links'
  import { errorText, formatDateLabel, formatDateTime, formatTime, prettyJson } from './util'

  interface Props {
    tile?: Tile
    focused?: boolean
    zoom?: number
  }

  let { tile, focused = false }: Props = $props()

  const KIND_LABELS: Record<string, string> = {
    commit: 'Commit',
    page_edit: 'Page',
    ticket_change: 'Ticket',
    workstream: 'Workstream',
    artifact: 'Artifact',
    check: 'Check',
  }
  const KIND_ICONS: Record<string, IconName> = {
    page_edit: 'page',
    ticket_change: 'ticket',
    workstream: 'agent',
    artifact: 'artboard',
    check: 'check',
  }
  const BATCH = 80

  interface TimelineGroup {
    key: string
    label: string
    events: TimelineEvent[]
  }

  let kindFilter = $state('all')
  let query = $state('')
  let limit = $state(BATCH)
  let refreshing = $state(false)
  let refreshError = $state('')
  let scrollEl = $state<HTMLDivElement>()

  const events = $derived($projectState?.timeline ?? [])
  const kinds = $derived.by(() => {
    const set = new Set<string>()
    for (const event of events) set.add(event.kind || 'event')
    return Array.from(set).sort()
  })

  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase()
    if (kindFilter === 'all' && !q) return events
    return events.filter((event) => {
      if (kindFilter !== 'all' && (event.kind || 'event') !== kindFilter) return false
      return !q || event.summary.toLowerCase().includes(q) || event.actor.toLowerCase().includes(q)
        || event.ref_id.toLowerCase().includes(q) || event.kind.toLowerCase().includes(q)
    })
  })

  const groups = $derived.by(() => {
    const out: TimelineGroup[] = []
    for (let index = 0; index < Math.min(limit, filtered.length); index++) {
      const event = filtered[index]!
      const key = new Date(event.ts).toDateString()
      let group = out.at(-1)
      if (group?.key !== key) {
        group = { key, label: formatDateLabel(event.ts), events: [] }
        out.push(group)
      }
      group.events.push(event)
    }
    return out
  })

  $effect(() => {
    if (kindFilter !== 'all' && !kinds.includes(kindFilter)) kindFilter = 'all'
  })

  $effect(() => {
    void query
    void kindFilter
    limit = BATCH
    if (scrollEl) scrollEl.scrollTop = 0
  })

  function kindLabel(kind: string): string {
    return KIND_LABELS[kind] ?? (kind ? kind.replaceAll('_', ' ') : 'Event')
  }

  function showReference(event: TimelineEvent): boolean {
    return !!event.ref_id && (!event.summary.includes(event.ref_id)
      || !linkify(event.summary).some((token) => token.kind === 'chip' && token.ref === event.ref_id))
  }

  function clearFilters(): void {
    query = ''
    kindFilter = 'all'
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

<div class={['timeline-tile', focused && 'is-focused', tile && 'embedded']} data-timeline>
  <header class="tile-head">
    <div class="title-wrap">
      {#if tile}<Icon name="timeline" />{/if}
      <span class="tile-title">{tile ? 'Timeline' : 'Activity'}</span>
      <span class="badge" aria-live="polite">{filtered.length}{filtered.length === events.length ? '' : ` / ${events.length}`}</span>
    </div>
    <Button disabled={refreshing} onclick={doRefresh}>
      <Icon name="refresh" class={refreshing ? 'spinning' : ''} />{refreshing ? 'Refreshing…' : 'Refresh'}
    </Button>
  </header>

  <div class="filters">
    <label class="filter-field grow">
      <Icon name="search" size={17} />
      <input type="search" aria-label="Search timeline" bind:value={query} placeholder="Search activity…" title="Search events, actors or references" autocomplete="off" />
    </label>
    <label class="filter-field kind-filter">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 4h13M4 8h8M6.5 12h3" /></svg>
      <select bind:value={kindFilter} aria-label="Filter timeline by kind">
        <option value="all">All kinds</option>
        {#each kinds as kind (kind)}
          <option value={kind}>{kindLabel(kind)}</option>
        {/each}
      </select>
      <Icon name="collapse" size={14} />
    </label>
    {#if query || kindFilter !== 'all'}
      <button type="button" class="btn subtle" aria-label="Clear filters" title="Clear filters" onclick={clearFilters}>
        <Icon name="close" /><span>Clear</span>
      </button>
    {/if}
  </div>

  {#if refreshError}
    <div class="banner error" role="alert">
      <span>{refreshError}</span>
      <button type="button" class="btn subtle" onclick={() => (refreshError = '')}>Dismiss</button>
    </div>
  {/if}

  <div class="events-scroll" bind:this={scrollEl}>
    {#if !$projectState && events.length === 0}
      <div class="state-center" role="status">Loading timeline…</div>
    {:else if events.length === 0}
      <div class="state-center">
        <Icon name="timeline" size={34} />
        <h3>No activity yet</h3>
        <p>Page edits, ticket changes, workstreams and checks will appear here.</p>
      </div>
    {:else if filtered.length === 0}
      <div class="state-center">
        <Icon name="search" size={30} />
        <h3>No matching events</h3>
        <p>Try another search or change the event kind.</p>
        <button type="button" class="btn" onclick={clearFilters}>Clear filters</button>
      </div>
    {:else}
      {#each groups as group (group.key)}
        <section class="day-group" aria-label={group.label}>
          <h2 class="day-heading">{group.label}</h2>
          <ol class="events">
            {#each group.events as event (event.id)}
              {const payload = $derived(prettyJson(event.payload_json))}
              {let expanded = $state(false)}
              <li class={['event', `kind-${event.kind}`, expanded && 'expanded']}>
                <time class="time" datetime={new Date(event.ts).toISOString()} title={formatDateTime(event.ts)}>{formatTime(event.ts)}</time>
                <span class="rail" aria-hidden="true">
                  <span class="dot">
                    {#if event.kind === 'commit'}
                      <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
                        <path d="M1.5 10h4.5m8 0h4.5" /><circle cx="10" cy="10" r="4" />
                      </svg>
                    {:else}
                      <Icon name={KIND_ICONS[event.kind] ?? 'timeline'} size={17} />
                    {/if}
                  </span>
                </span>
                <article class="event-card">
                  <span class="kind-badge">{kindLabel(event.kind)}</span>
                  <div class="event-summary">
                    <LinkText text={event.summary || '—'} />
                    {#if showReference(event)}
                      <span class="event-ref"><LinkText text={event.ref_id} /></span>
                    {/if}
                  </div>
                  <span class="actor" title={`Actor: ${event.actor}`}>{event.actor || 'system'}</span>
                  {#if payload}
                    <button type="button" class="payload" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
                      Payload<Icon name={expanded ? 'expand' : 'collapse'} size={14} />
                    </button>
                    {#if expanded}<pre>{payload}</pre>{/if}
                  {/if}
                </article>
              </li>
            {/each}
          </ol>
        </section>
      {/each}
      {#if filtered.length > limit}
        <div class="more">
          <button class="btn" type="button" onclick={() => (limit += BATCH)}>Show more <Icon name="collapse" size={15} /></button>
          <span>{limit} of {filtered.length} events</span>
        </div>
      {/if}
    {/if}
  </div>
</div>

<style>
  .timeline-tile {
    width: 100%;
    height: 100%;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    container-type: inline-size;
    background: var(--surface);
    color: var(--text);
  }

  .tile-head, .title-wrap, .btn, .filters, .filter-field, .banner, .day-heading, .more, .payload {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .tile-head, .filters, .banner, .day-heading {
    flex: none;
    border-bottom: 1px solid var(--border);
    padding: 12px 20px;
  }

  .tile-head, .banner { justify-content: space-between; }
  .tile-head { padding-block: 15px; }
  .title-wrap { gap: 10px; }
  .tile-title { font-size: 20px; font-weight: 650; letter-spacing: -.035em; }
  .badge {
    background: var(--active);
    border-radius: var(--r-sm);
    padding: 3px 7px;
    font-weight: 550;
    color: var(--text-2);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .embedded .tile-head { padding: 7px 10px; background: var(--surface-2); }
  .embedded .tile-title { font-size: var(--fs-md); letter-spacing: 0; }
  .embedded .filters { padding: 8px 10px; }
  .embedded .tile-head { --button-height: 30px; }
  .embedded .btn, .embedded .filter-field { height: 30px; }
  .embedded .title-wrap { gap: 6px; }

  .btn, .filter-field {
    height: 34px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--surface);
    font-size: var(--fs-sm);
    font-weight: 540;
    color: var(--text-2);
    padding-inline: 11px;
    transition: background var(--dur-fast), border-color var(--dur-fast), box-shadow var(--dur-fast);
  }

  .btn { gap: 6px; flex: none; justify-content: center; white-space: nowrap; }
  .subtle { background: transparent; border: none; padding: 0 7px; color: var(--muted); }
  .btn:hover:enabled, .kind-filter:hover { background: var(--hover); color: var(--text); }
  .tile-head :global(.spinning) { animation: spin .8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }

  .filter-field.grow { flex: 1 1 360px; max-width: 460px; color: var(--muted); padding: 0 10px; }
  .filter-field:focus-within {
    border-color: var(--accent-line);
    box-shadow: 0 0 0 3px var(--accent-soft);
    color: var(--accent);
  }

  input, select {
    border: none;
    outline: none;
    background: transparent;
    color: var(--text);
    min-width: 0;
    width: 100%;
    height: 100%;
    padding: 0;
  }

  input { font-size: var(--fs-md); font-weight: 400; }
  input::placeholder { color: var(--muted); }
  select { cursor: pointer; appearance: none; text-overflow: ellipsis; padding: 0 26px 0 32px; }
  option { background: var(--surface); }
  .kind-filter { padding: 0; position: relative; flex: none; max-width: 40%; }
  .kind-filter svg, .kind-filter :global(.icon) { position: absolute; pointer-events: none; }
  .kind-filter :global(.icon) { right: 8px; }
  .kind-filter svg {
    left: 10px;
    width: 15px;
    height: 15px;
    stroke: currentColor;
    stroke-linecap: round;
    stroke-width: 1.5;
    fill: none;
  }

  .banner { color: var(--danger); background: var(--danger-soft); overflow-wrap: anywhere; }
  .events-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .day-heading {
    position: sticky;
    z-index: 1;
    top: 0;
    margin: 0;
    height: 36px;
    background: var(--bg);
    color: var(--text-2);
    font-size: var(--fs-sm);
    font-weight: 590;
  }

  .events { margin: 0; padding: 0; list-style: none; }
  .event {
    --tone: var(--muted);
    display: grid;
    grid-template-columns: 74px 30px minmax(0, 1fr);
    gap: 14px;
    padding: 0 20px;
    transition: background var(--dur-fast);
  }

  .event:hover { background: var(--hover); }
  .event.expanded { background: color-mix(in oklab, var(--surface) 60%, var(--bg)); }
  .kind-ticket_change { --tone: var(--info); }
  .kind-workstream, .kind-artifact { --tone: var(--warn); }
  .kind-commit, .kind-check { --tone: var(--ok); }
  .kind-page_edit { --tone: var(--accent); }
  .time { line-height: 52px; font-size: var(--fs-sm); font-variant-numeric: tabular-nums; color: var(--muted); white-space: nowrap; }
  .rail { display: flex; justify-content: center; position: relative; }
  .rail::before { content: ''; position: absolute; inset-block: 0; width: 1px; background: var(--border); }
  .event:first-child .rail::before { top: 26px; }
  .event:last-child .rail::before { bottom: calc(100% - 26px); }
  .dot {
    position: relative;
    margin-top: 12px;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--tone);
    background: color-mix(in oklab, var(--tone) 12%, var(--surface));
  }

  .event-card {
    min-height: 52px;
    display: grid;
    grid-template-columns: 92px minmax(0, 1fr) clamp(120px, 15cqw, 240px) 80px;
    align-items: center;
    gap: 14px;
    padding: 10px 0;
    border-bottom: 1px solid var(--border-faint);
  }

  .kind-badge, .actor {
    font-size: var(--fs-sm);
    font-weight: 530;
    color: var(--text-2);
    white-space: nowrap;
    text-overflow: ellipsis;
    overflow: hidden;
  }

  .event-summary { font-size: var(--fs-md); line-height: 1.55; min-width: 0; overflow-wrap: anywhere; }
  .event-ref { margin-left: 4px; color: var(--muted); }
  .event-summary :global(.ref-chip) { max-width: 100%; text-align: left; overflow-wrap: anywhere; }
  .actor { color: var(--muted); font-weight: 450; }
  .payload {
    justify-self: end;
    background: transparent;
    border: 0;
    font-size: var(--fs-sm);
    color: var(--muted);
    padding: 6px;
    gap: 3px;
    border-radius: var(--r-sm);
  }
  .payload:hover { background: var(--hover); color: var(--text); }
  .expanded .payload { color: var(--text); }
  pre {
    grid-column: 1 / -1;
    margin: 0;
    min-width: 0;
    max-height: 280px;
    overflow: auto;
    padding: 12px 14px;
    background: var(--surface-sunken);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    font: var(--fs-sm)/1.6 var(--mono);
    color: var(--text-2);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .more, .state-center { justify-content: center; padding: 24px; color: var(--muted); }
  .more { gap: 12px; font-size: var(--fs-sm); }
  .state-center { min-height: 100%; display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center; }
  h3, p { margin: 0; }
  h3 { font-size: 17px; letter-spacing: -.02em; color: var(--text); }
  .state-center .btn { margin-top: 8px; }

  @container (max-width: 840px) {
    .event { grid-template-columns: 68px 28px minmax(0, 1fr); padding-inline: 14px; gap: 10px; }
    .event-card { grid-template-columns: auto minmax(0, 1fr) auto; gap: 5px 12px; padding-block: 11px; }
    .kind-badge { color: var(--tone); }
    .event-summary { grid-column: 1 / -1; grid-row: 2; }
    .actor { grid-column: 2; grid-row: 1; }
    .payload { grid-column: 3; grid-row: 1; padding: 3px 5px; }
    pre { margin-top: 4px; }
    .tile-head, .filters, .day-heading { padding-inline: 14px; }
    .tile-head { padding-block: 12px; }
  }

  @container (max-width: 560px) {
    .event { grid-template-columns: 28px minmax(0, 1fr); position: relative; }
    .event-card { grid-template-columns: auto minmax(0, 1fr) 70px; gap: 5px 8px; }
    .time { position: absolute; top: 12px; right: 14px; line-height: 20px; font-size: var(--fs-xs); }
    .dot { margin-top: 9px; }
    .kind-badge, .actor { line-height: 20px; }
    .filters { padding-block: 10px; gap: 6px; }
    .kind-filter { max-width: 32%; }
    .kind-filter svg, .subtle span { display: none; }
    select { padding-left: 9px; }
    .payload { grid-row: 3; grid-column: 1 / -1; justify-self: start; padding: 3px 0; }
    .event-card:not(:has(.payload)) { padding-bottom: 14px; }
  }

  @container (max-width: 340px) {
    .tile-head, .filters, .day-heading, .event { padding-inline: 9px; }
    .title-wrap { gap: 5px; }
    .tile-title { font-size: 17px; }
    .badge { font-size: var(--fs-xs); padding: 2px 4px; }
    .event { gap: 7px; }
    .time { right: 9px; }
    .kind-badge { max-width: 80px; }
  }
</style>
