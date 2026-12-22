<script lang="ts">
  import type { Ticket, TicketStatus, TimelineEvent } from '../../../packages/shared'
  import Icon from './canvas/Icon.svelte'
  import Button from './design/Button.svelte'
  import { issueWatches } from './issueWatches'
  import { state as projectState } from './store'
  import { clampPriority, formatDateTime } from './tiles/util'

  interface Props {
    tickets: Ticket[]
    readyIds: Set<number>
    selectedId: number | null
    onselect: (id: number) => void
    onnew: () => void
  }

  let { tickets, readyIds, selectedId, onselect, onnew }: Props = $props()

  const VIEWS = [
    { label: 'All', title: 'All project issues' },
    { label: 'Assigned', title: 'Issues assigned to me' },
    { label: 'Created', title: 'Issues I created' },
    { label: 'Subscribed', title: 'Issues I follow on this device' },
    { label: 'Activity', title: 'Latest project activity on each issue' },
  ] as const
  type View = typeof VIEWS[number]['label']
  type StatusFilter = TicketStatus | 'active' | 'ready' | 'closed' | 'all'
  type SortKey = 'updated' | 'newest' | 'priority'

  const STATUS_NAMES: Record<TicketStatus, string> = {
    open: 'Open', claimed: 'Claimed', review: 'Review', done: 'Done', dropped: 'Dropped',
  }
  const STATUS_FILTERS: Record<StatusFilter, string> = {
    all: 'All statuses', active: 'Open work', ready: 'Ready to claim', ...STATUS_NAMES, closed: 'Closed',
  }
  const SORTS: Record<SortKey, string> = {
    updated: 'Recently updated', newest: 'Newest', priority: 'Priority',
  }
  const ACTIONS: Record<string, string> = {
    create: 'created this issue', claim: 'claimed this issue', release: 'released this issue',
    update: 'updated this issue', comment: 'commented', dependency_add: 'added a dependency',
    dependency_remove: 'removed a dependency',
  }
  const PRIORITY_NAMES = ['Urgent', 'High', 'Normal', 'Low']
  const PAGE_SIZE = 40
  const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

  let view = $state<View>('All')
  let query = $state('')
  let statusFilter = $state<StatusFilter>('all')
  let sortBy = $state<SortKey>('updated')
  let page = $state(1)
  let scrollEl = $state<HTMLDivElement | null>(null)
  const hasFilters = $derived(!!query || statusFilter !== 'all' || sortBy !== 'updated')

  const workers = $derived(new Map($projectState?.workstreams.map(worker => [worker.id, worker.name])))
  function workerName(id: string): string {
    return id === 'human' ? 'Me' : workers.get(id) || id
  }

  function action(event: TimelineEvent): string {
    try {
      return JSON.parse(event.payload_json)?.action ?? ''
    } catch {
      return ''
    }
  }

  const created = $derived.by(() => {
    const ids = new Set<number>()
    for (const event of $projectState?.timeline ?? []) {
      if (event.kind === 'ticket_change' && event.actor === 'human' && action(event) === 'create') {
        ids.add(Number(event.ref_id.slice(1)))
      }
    }
    return ids
  })

  const activity = $derived.by(() => {
    const latest = new Map<number, TimelineEvent>()
    for (const event of $projectState?.timeline ?? []) {
      if (event.kind !== 'ticket_change') continue
      const id = Number(event.ref_id.slice(1))
      if (!latest.has(id)) latest.set(id, event)
    }
    return latest
  })

  function matchesView(ticket: Ticket): boolean {
    switch (view) {
      case 'Assigned': return ticket.claimed_by === 'human'
      case 'Created': return created.has(ticket.id)
      case 'Subscribed': return $issueWatches.has(ticket.id)
      case 'Activity': return activity.has(ticket.id)
      case 'All': return true
    }
  }

  function matchesStatus(status: TicketStatus, ready: boolean): boolean {
    switch (statusFilter) {
      case 'active': return status !== 'done' && status !== 'dropped'
      case 'closed': return status === 'done' || status === 'dropped'
      case 'ready': return ready
      case 'all': return true
      default: return statusFilter === status
    }
  }

  const searchText = $derived.by(() => {
    const map = new Map<number, string>()
    for (const ticket of tickets) {
      const assignee = ticket.claimed_by ?? ''
      map.set(ticket.id, `#${ticket.id}\n${ticket.title}\n${ticket.body}\n${ticket.acceptance}\n${assignee}\n${workerName(assignee)}\n${ticket.labels.join('\n')}`.toLowerCase())
    }
    return map
  })

  function updated(ticket: Ticket): number {
    return view === 'Activity' ? activity.get(ticket.id)!.ts : ticket.updated_at
  }

  const results = $derived.by(() => {
    const q = query.trim().toLowerCase()
    const idMatch = /^#(\d+)$/.exec(q)
    const rows: Ticket[] = []
    let readyCount = 0
    for (const ticket of tickets) {
      if (!matchesView(ticket)) continue
      if (idMatch ? ticket.id !== Number(idMatch[1]) : q && !searchText.get(ticket.id)?.includes(q)) continue
      const ready = readyIds.has(ticket.id)
      if (ready) readyCount++
      if (matchesStatus(ticket.status, ready)) rows.push(ticket)
    }
    if (sortBy === 'newest') {
      rows.sort((a, b) => b.created_at - a.created_at || b.id - a.id)
    } else {
      rows.sort((a, b) => (sortBy === 'priority' && a.priority - b.priority) || updated(b) - updated(a) || b.id - a.id)
    }
    return { rows, readyCount }
  })

  const total = $derived(results.rows.length)
  const pageCount = $derived(Math.max(1, Math.ceil(total / PAGE_SIZE)))
  const currentPage = $derived(Math.min(page, pageCount))
  const pageStart = $derived((currentPage - 1) * PAGE_SIZE)
  const pageItems = $derived(results.rows.slice(pageStart, pageStart + PAGE_SIZE))

  $effect(() => {
    void currentPage
    void view
    void query
    void statusFilter
    void sortBy
    if (scrollEl) scrollEl.scrollTop = 0
  })

  $effect(() => {
    if (selectedId !== null) {
      scrollEl?.querySelector(`#issue-row-${selectedId}`)?.scrollIntoView({ block: 'nearest' })
    }
  })

  function navigateRows(event: KeyboardEvent, index: number): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const offset = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!offset) return
    event.preventDefault()
    const ticket = pageItems[index + offset]
    if (ticket) document.getElementById(`issue-row-${ticket.id}`)?.focus()
  }

  function clearFilters(): void {
    query = ''
    statusFilter = 'all'
    sortBy = 'updated'
    page = 1
  }
</script>

<div class="issue-list-view">
  <div class="list-toolbar">
    <div class="views" role="group" aria-label="Issue views">
      {#each VIEWS as option (option.label)}
        <button type="button" title={option.title} aria-pressed={view === option.label}
          onclick={() => { view = option.label; page = 1 }}
        >{option.label}</button>
      {/each}
    </div>
    <div class="tools">
      <button type="button" class="summary" aria-pressed={statusFilter === 'ready'}
        aria-label="{results.readyCount} ready to claim" title="Show issues ready to claim"
        onclick={() => { statusFilter = statusFilter === 'ready' ? 'all' : 'ready'; page = 1 }}
      >{results.readyCount} ready</button>
      <label class={['round', 'search-field', query && 'filled']} title="Search issues by text, #number or label">
        <Icon name="search" size={15} />
        <input type="search" aria-label="Search issues" bind:value={query} oninput={() => page = 1}
          onkeydown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              scrollEl?.querySelector('button')?.focus()
            } else if (event.key === 'Enter' && !event.isComposing && pageItems[0]) {
              onselect(pageItems[0].id)
            }
          }}
          placeholder="Search issues…" autocomplete="off"
        />
      </label>
      <label class={['round', statusFilter !== 'all' && 'changed']} title="Filter by status: {STATUS_FILTERS[statusFilter]}">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 4h13M4 8h8M6.5 12h3" /></svg>
        <select aria-label="Filter by status" value={statusFilter}
          onchange={(event) => { statusFilter = event.currentTarget.value as StatusFilter; page = 1 }}>
          {#each Object.entries(STATUS_FILTERS) as [value, label] (value)}
            <option {value}>{label}</option>
          {/each}
        </select>
      </label>
      <label class={['round', sortBy !== 'updated' && 'changed']} title="Sort issues: {SORTS[sortBy]}">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 2.5v11m-2.5-3 2.5 3 2.5-3M8 3h6M8 7h4m-4 4h2" /></svg>
        <select aria-label="Sort issues" value={sortBy}
          onchange={(event) => { sortBy = event.currentTarget.value as SortKey; page = 1 }}>
          {#each Object.entries(SORTS) as [value, label] (value)}
            <option {value}>{label}</option>
          {/each}
        </select>
      </label>
      {#if hasFilters}
        <button type="button" class="round" aria-label="Clear filters" title="Clear filters" onclick={clearFilters}>
          <Icon name="close" size={14} />
        </button>
      {/if}
    </div>
  </div>

  <div class="list-scroll" bind:this={scrollEl}>
    {#if tickets.length === 0}
      <div class="list-empty">
        <Icon name="ticket" size={34} />
        <h3>No issues yet</h3>
        <p>Track work, set priorities and link dependencies.</p>
        <Button variant="primary" onclick={onnew}><Icon name="plus" /> Create the first issue</Button>
      </div>
    {:else if !total}
      <div class="list-empty">
        <Icon name="search" size={28} />
        {#if view === 'Subscribed' && !$issueWatches.size}
          <h3>No subscriptions yet</h3>
          <p>Open an issue and choose Subscribe to follow it on this device.</p>
        {:else if !hasFilters && view === 'Assigned'}
          <h3>No issues assigned to you</h3>
        {:else if !hasFilters && view === 'Created'}
          <h3>No issues created by you</h3>
        {:else if !hasFilters && view === 'Activity'}
          <h3>No issue activity yet</h3>
        {:else}
          <h3>No matching issues</h3>
          <p>Try another search or change the status filter.</p>
        {/if}
        <Button onclick={() => { view = 'All'; clearFilters() }}>Show all issues</Button>
      </div>
    {:else}
      <div class="issue-list">
        {#each pageItems as ticket, index (ticket.id)}
          {const priority = $derived(clampPriority(ticket.priority))}
          {const status = $derived(ticket.status === 'open' ? (readyIds.has(ticket.id) ? 'Open · Ready to claim' : 'Open · Blocked') : STATUS_NAMES[ticket.status])}
          {const assignee = $derived(ticket.claimed_by ? workerName(ticket.claimed_by) : '')}
          {const event = $derived(view === 'Activity' ? activity.get(ticket.id) : undefined)}
          {const timestamp = $derived(event?.ts ?? ticket.updated_at)}
          <button type="button" id="issue-row-{ticket.id}" class="issue-row"
            aria-current={selectedId === ticket.id ? 'true' : undefined}
            onclick={() => onselect(ticket.id)} onkeydown={(event) => navigateRows(event, index)}>
            <span class="prio" data-priority={priority} title="P{priority} {PRIORITY_NAMES[priority]}">
              <span class="sr-only">{PRIORITY_NAMES[priority]} priority</span>
              <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                {#if priority === 0}
                  <rect x="1" y="1" width="14" height="14" rx="3" />
                  <path d="M8 4v5m0 2.5v.1" stroke="var(--surface)" stroke-width="1.7" stroke-linecap="round" />
                {:else}
                  {#each [6, 9, 12] as h, bar (h)}
                    <rect x={1.5 + bar * 5} y={14 - h} width="3" height={h} rx="1" opacity={bar < 4 - priority ? 1 : .28} />
                  {/each}
                {/if}
              </svg>
            </span>
            <span class="status" data-status={ticket.status} title={status}>
              <span class="sr-only">{status}</span>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
                <circle cx="8" cy="8" r="6.4" stroke-dasharray={ticket.status === 'open' ? '1.7 1.7' : undefined} />
                {#if ticket.status === 'claimed'}
                  <path d="M8 4a4 4 0 0 1 0 8Z" fill="currentColor" stroke="none" />
                {:else if ticket.status === 'review'}
                  <circle cx="8" cy="8" r="3.6" fill="currentColor" stroke="none" />
                {:else if ticket.status === 'done'}
                  <path d="m4.6 8 2.1 2.2 4.8-4.9" />
                {:else if ticket.status === 'dropped'}
                  <path d="M5.5 5.5l5 5m0-5-5 5" />
                {/if}
              </svg>
            </span>
            <span class="row-id">#{ticket.id}</span>
            <span class="row-main">
              <span class="row-title" title={ticket.title}>{ticket.title}</span>
              {#if event}
                <span class="activity" title={event.summary}>{event.actor === 'human' ? 'You' : workerName(event.actor)} {ACTIONS[action(event)] ?? event.summary}</span>
              {/if}
            </span>
            <span class="metadata">
              {#if ticket.deps.length}
                <span class={['deps', ticket.status === 'open' && !readyIds.has(ticket.id) && 'blocked']} title="Depends on #{ticket.deps.join(', #')}">
                  <Icon name="link" size={13} />{ticket.deps.length}
                </span>
              {/if}
              {#if ticket.labels.length}
                <span class="labels" title={ticket.labels.join(', ')}>
                  {#each ticket.labels.slice(0, 2) as label}
                    <span class="label-chip">{label}</span>
                  {/each}
                  {#if ticket.labels.length > 2}<span>+{ticket.labels.length - 2}</span>{/if}
                </span>
              {/if}
            </span>
            <span class="assignee" title={assignee ? `Assigned to ${assignee}` : 'Unassigned'}>
              {#if assignee}
                <span class="avatar" aria-hidden="true">{assignee.slice(0, 1).toUpperCase()}</span>
                <span class="sr-only">Assigned to {assignee}</span>
              {:else}
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
                  <circle cx="8" cy="8" r="6.9" stroke-dasharray="2 2"/>
                  <circle cx="8" cy="6" r="2"/><path d="M3.5 13c.6-4.5 8.4-4.5 9 0"/>
                </svg>
                <span class="sr-only">Unassigned</span>
              {/if}
            </span>
            <span class="row-updated" title={formatDateTime(timestamp)}>{shortDate.format(timestamp)}</span>
          </button>
        {/each}
      </div>
    {/if}
  </div>

  {#if total}
    <footer class="pager" aria-label="Issue pagination">
      <span aria-live="polite">{pageStart + 1}–{pageStart + pageItems.length} of {total} {total === 1 ? 'issue' : 'issues'}</span>
      {#if pageCount > 1}
        <div class="pager-actions">
          <button type="button" disabled={currentPage <= 1} aria-label="Previous" onclick={() => page = currentPage - 1}>
            <Icon name="collapse" class="prev" /><span>Previous</span>
          </button>
          <span>{currentPage} / {pageCount}</span>
          <button type="button" disabled={currentPage >= pageCount} aria-label="Next" onclick={() => page = currentPage + 1}>
            <span>Next</span><Icon name="collapse" class="next" />
          </button>
        </div>
      {/if}
    </footer>
  {/if}
</div>

<style>
  .issue-list-view {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    container-type: inline-size;
    background: var(--surface);
    font-size: var(--fs-md);
  }
  .list-toolbar, .views, .tools, .pager, .pager-actions, button, .round, .metadata, .labels, .deps {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  button {
    background: transparent;
    border: none;
    color: inherit;
    justify-content: center;
    padding: 0;
  }
  .list-toolbar, .pager {
    flex: none;
    justify-content: space-between;
    padding: 10px 15px;
    color: var(--text-2);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }
  .list-toolbar { flex-wrap: wrap; gap: 8px; }
  .views button, .summary, .round {
    flex: none;
    height: 29px;
    border-radius: var(--r-pill);
    white-space: nowrap;
    font-weight: 510;
    transition: background var(--dur-fast), color var(--dur-fast);
  }
  .views button, .round {
    background: var(--surface-raised);
    border: 1px solid var(--border-faint);
    box-shadow: 0 1px 2px rgb(0 0 0 / .035);
  }
  .views button { padding: 0 11px; font-size: var(--fs-md); }
  .views button[aria-pressed=true] {
    background: var(--surface-2);
    border-color: var(--border-faint);
    box-shadow: none;
    color: var(--text);
    font-weight: 580;
  }
  .tools { margin-left: auto; }
  .summary { color: var(--muted); padding: 0 8px; }
  .summary::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--ok); }
  .summary[aria-pressed=true] { color: var(--ok); background: var(--ok-soft); }
  .round { position: relative; justify-content: center; width: 29px; }
  .round svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  .round:focus-within { border-color: var(--accent-line); box-shadow: 0 0 0 2px var(--accent-soft); }
  .round.changed { background: var(--accent-soft); color: var(--accent); }
  .round select, .search-field input { width: 100%; height: 100%; cursor: pointer; }
  .round select { position: absolute; inset: 0; opacity: 0; }
  .search-field :global(.icon) { position: absolute; left: 6px; pointer-events: none; }
  .search-field input {
    background: transparent;
    color: var(--text);
    border: none;
    outline: none;
    padding: 0 0 0 27px;
    min-width: 0;
    border-radius: inherit;
  }
  .search-field input::placeholder { color: var(--muted); }
  .search-field:is(:focus-within, .filled) { width: clamp(140px, 100cqw - 630px, 230px); }
  .search-field:is(:focus-within, .filled) input { padding-right: 9px; cursor: text; }
  button:enabled:hover, .round:hover { background: var(--hover); color: var(--text); }
  .list-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .issue-row {
    width: 100%;
    min-height: 41px;
    padding: 7px 23px;
    gap: 10px;
    text-align: left;
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
    color: var(--muted);
    transition: background var(--dur-fast);
  }
  .issue-row[aria-current=true] { background: var(--accent-soft); }
  .issue-row[aria-current=true] .row-id { color: var(--accent); }
  .issue-row:focus-visible { outline-offset: -2px; }
  .prio, .status, .assignee { display: grid; flex: none; width: 15px; height: 15px; color: var(--faint); }
  .issue-row svg { width: 100%; height: 100%; }
  [data-priority='0'] { color: var(--danger); }
  [data-status=claimed], .blocked { color: var(--warn); }
  [data-status=review] { color: var(--info); }
  [data-status=done] { color: var(--ok); }
  .row-id { min-width: 4ch; }
  .row-main { flex: 1; min-width: 0; }
  .row-title, .activity, .label-chip { display: block; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
  .row-title { font-size: var(--fs-md); color: var(--text); font-weight: 520; line-height: 1.55; }
  .activity { margin-top: 2px; color: var(--muted); line-height: 1.4; }
  .metadata { max-width: 34%; gap: 10px; justify-content: flex-end; }
  .deps { flex: none; gap: 3px; }
  .labels { font-size: var(--fs-xs); gap: 4px; }
  .label-chip { border-radius: var(--r-pill); border: 1px solid var(--border); padding: 2px 7px; line-height: 1.3; }
  .assignee { width: 18px; height: 18px; margin-left: 3px; }
  .avatar { display: grid; place-items: center; border-radius: 50%; color: var(--info); background: var(--info-soft); font-size: var(--fs-2xs); font-weight: 650; }
  .row-updated { min-width: 52px; text-align: right; white-space: nowrap; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .pager { border-top: 1px solid var(--border-faint); padding: 6px 16px; color: var(--muted); min-height: 40px; }
  .pager-actions button { border-radius: var(--r-sm); height: 29px; gap: 3px; padding: 0 7px; }
  .pager-actions button:disabled { opacity: .45; }
  .pager :global(.prev) { transform: rotate(90deg); }
  .pager :global(.next) { transform: rotate(-90deg); }
  .list-empty {
    min-height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    padding: 24px;
    gap: 8px;
    color: var(--muted);
    text-align: center;
  }
  h3, p { margin: 0; }
  h3 { font-size: var(--fs-lg); letter-spacing: -.02em; color: var(--text); }
  p { max-width: 36ch; line-height: 1.5; }
  .list-empty :global(.btn) { margin-top: 8px; }

  @container (max-width: 780px) {
    .list-toolbar, .pager { padding-inline: 12px; }
    .issue-row { gap: 8px; padding-inline: 15px; }
    .metadata { max-width: 28%; }
    .views button { font-size: var(--fs-sm); padding-inline: 9px; }
  }
  @container (max-width: 725px) {
    .tools { width: 100%; }
    .search-field, .search-field:is(:focus-within, .filled) { flex: 1; width: auto; }
    .search-field input { padding-right: 7px; cursor: text; }
  }
  @container (max-width: 540px) {
    .views { justify-content: space-between; width: 100%; gap: 4px; flex-wrap: wrap; }
    .views button { flex: auto; padding-inline: 6px; }
    .issue-row {
      display: grid;
      grid-template-columns: 14px 14px auto minmax(0, 1fr) 18px auto;
      padding: 10px 14px;
      gap: 5px 8px;
    }
    .row-main { grid-column: 1 / -1; grid-row: 2; }
    .row-title { white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; }
    .row-id { min-width: 0; }
    .metadata { max-width: none; gap: 6px; }
    .assignee { margin-left: 0; }
    .row-updated { min-width: 44px; }
    .pager-actions button span { display: none; }
    .pager-actions button { width: 32px; }
  }
  @container (max-width: 380px) {
    .list-toolbar { padding-inline: 8px; }
    .views button { font-size: var(--fs-xs); padding-inline: 5px; }
    .issue-row { padding-inline: 11px; }
    .summary { padding-inline: 4px; }
  }
</style>
