<script lang="ts">
  import { tick } from 'svelte'
  import type { Ticket, TicketStatus, Tile } from '../../../../packages/shared'
  import IssueComposer from './IssueComposer.svelte'
  import IssueDetail from './IssueDetail.svelte'
  import IssueList from '../IssueList.svelte'
  import Icon from '../canvas/Icon.svelte'
  import Button from '../design/Button.svelte'
  import { state as projectState, openRef } from '../store'
  import { clampPriority } from './util'

  interface Props {
    tile?: Tile
    focused?: boolean
    zoom?: number
  }

  let { tile, focused = false }: Props = $props()

  const COLUMNS: { status: TicketStatus; label: string }[] = [
    { status: 'open', label: 'Open' },
    { status: 'claimed', label: 'Claimed' },
    { status: 'review', label: 'Review' },
    { status: 'done', label: 'Done' },
    { status: 'dropped', label: 'Dropped' },
  ]
  const PRIORITY_NAMES = ['Urgent', 'High', 'Normal', 'Low']
  const COLUMN_BATCH = 20

  let selectedId = $state<number | null>(null)
  let boardOpen = $state(false)
  let backButton = $state<HTMLButtonElement | null>(null)
  let panePercent = $state(55)
  let split: HTMLDivElement

  function setPane(percent: number) {
    panePercent = Math.max(25, Math.min(75, Math.round(percent)))
  }

  function resizePane(event: PointerEvent) {
    const bar = event.currentTarget as HTMLElement
    if (!bar.hasPointerCapture(event.pointerId)) return
    const rect = split.getBoundingClientRect()
    setPane((rect.bottom - event.clientY) * 100 / rect.height)
  }
  let columnLimits = $state<Record<TicketStatus, number>>({
    open: COLUMN_BATCH,
    claimed: COLUMN_BATCH,
    review: COLUMN_BATCH,
    done: COLUMN_BATCH,
    dropped: COLUMN_BATCH,
  })
  let actionError = $state('')
  let showNew = $state(false)

  const tickets = $derived($projectState?.tickets ?? [])
  const single = $derived(tile?.kind === 'ticket')
  const targetId = $derived(tile ? parseTargetId(tile.target_ref) : null)
  const selected = $derived(selectedId === null ? null : (tickets.find((ticket) => ticket.id === selectedId) ?? null))
  const showColumns = $derived(!single || boardOpen || selectedId === null)
  const showDetail = $derived(selectedId !== null && !(single && boardOpen))

  const grouped = $derived.by(() => {
    const map: Record<TicketStatus, Ticket[]> = { open: [], claimed: [], review: [], done: [], dropped: [] }
    if (!tile) return map
    for (const ticket of tickets) map[ticket.status].push(ticket)
    for (const list of Object.values(map)) {
      list.sort((a, b) => a.priority - b.priority || b.id - a.id)
    }
    return map
  })

  const readyIds = $derived.by(() => {
    const closed = new Set<number>()
    for (const ticket of tickets) {
      if (ticket.status === 'done' || ticket.status === 'dropped') closed.add(ticket.id)
    }
    const ready = new Set<number>()
    for (const ticket of tickets) {
      if (ticket.status === 'open' && ticket.deps.every(dep => closed.has(dep))) ready.add(ticket.id)
    }
    return ready
  })

  function parseTargetId(ref: string): number | null {
    const match = /^#?(\d+)$/.exec(ref.trim())
    if (!match) return null
    const value = Number(match[1])
    return Number.isInteger(value) ? value : null
  }

  function priorityLabel(priority: number): string {
    const clamped = clampPriority(priority)
    return `P${clamped} ${PRIORITY_NAMES[clamped]}`
  }

  function ticketTitle(id: number): string {
    const found = tickets.find((ticket) => ticket.id === id)
    return found ? `#${id} ${found.title}` : `#${id}`
  }

  $effect(() => {
    selectedId = single ? targetId : null
    boardOpen = false
  })

  function selectTicket(id: number): void {
    selectedId = id
    actionError = ''
    if (single) boardOpen = false
    void tick().then(() => {
      if (backButton?.offsetWidth) backButton.focus({ preventScroll: true })
      else if (!tile) document.getElementById(`issue-row-${id}`)?.scrollIntoView({ block: 'nearest' })
    })
  }

  async function backToList(): Promise<void> {
    const id = selectedId
    selectedId = null
    actionError = ''
    await tick()
    if (!tile && id !== null) document.getElementById(`issue-row-${id}`)?.focus()
  }
</script>

<div
  class={[
    'ticket-tile',
    focused && 'is-focused',
    !tile && 'standalone',
    showDetail && 'has-selection',
  ]}
  data-ticket-board={tile?.kind ?? 'issues'}
>
  <header class="tile-head">
    <div class="title-wrap">
      {#if tile}<Icon name="ticket" size={17} />{/if}
      <span class="tile-title">
        {#if !showColumns}
          {#if selected}#{selected.id} — {selected.title}{:else}Ticket{/if}
        {:else if tile}
          Tickets
        {:else}
          Issues
        {/if}
      </span>
      {#if tile}<span class="badge">{tickets.length}</span>{/if}
    </div>
    <div class="head-actions">
      {#if single && selectedId !== null}
        <Button onclick={() => (boardOpen = !boardOpen)} aria-pressed={boardOpen}>
          {boardOpen ? 'Ticket' : 'Board'}
        </Button>
      {/if}
      {#if showColumns}
        <Button variant={tile ? 'primary' : 'ghost'} aria-haspopup="dialog" onclick={() => showNew = true}>
          <Icon name="plus" size={15} />
          {tile ? 'New ticket' : 'New issue'}
        </Button>
      {/if}
    </div>
  </header>

  {#if actionError}
    <div class="banner error" role="alert">
      <span>{actionError}</span>
      <Button variant="ghost" onclick={() => (actionError = '')}>Dismiss</Button>
    </div>
  {/if}

  <IssueComposer
    bind:open={showNew}
    ticket={!!tile}
    priorities={PRIORITY_NAMES}
    statuses={COLUMNS}
    oncreated={async (id, warning) => {
      selectTicket(id)
      await tick()
      actionError = warning
    }}
  />

  <div class="board-body" bind:this={split} style:--pane={`${panePercent}%`}>
    {#if showColumns}
      <section class="columns-wrap" aria-label={tile ? 'Ticket board' : 'Issues'}>
        {#if tile}
          {#if tickets.length === 0}
            <div class="board-hint">No tickets yet. Use “New ticket” to create one.</div>
          {/if}
          <div class="columns">
          {#each COLUMNS as column (column.status)}
            <section class="column" aria-label={`${column.label} tickets`}>
              <header class="col-head">
                <span class="col-title">{column.label}</span>
                <span class="count">{grouped[column.status].length}</span>
              </header>
              <div class="col-list">
                {#each grouped[column.status].slice(0, columnLimits[column.status]) as ticket (ticket.id)}
                  <div
                    class="ticket-card {selectedId === ticket.id ? 'active' : ''}"
                    role="button"
                    tabindex="0"
                    aria-label={`Ticket #${ticket.id}: ${ticket.title}`}
                    onclick={() => selectTicket(ticket.id)}
                    onkeydown={(event) => {
                      if (event.target !== event.currentTarget) return
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        selectTicket(ticket.id)
                      }
                    }}
                  >
                    <div class="card-top">
                      <span class="ticket-id">#{ticket.id}</span>
                      <span class="prio prio-{clampPriority(ticket.priority)}">{priorityLabel(ticket.priority)}</span>
                    </div>
                    <div class="card-title">{ticket.title}</div>
                    {#if ticket.labels.length > 0}
                      <div class="label-row">
                        {#each ticket.labels as label (label)}
                          <span class="label-chip">{label}</span>
                        {/each}
                      </div>
                    {/if}
                    {#if ticket.deps.length > 0}
                      <div class="dep-row">
                        <span class="dep-label">deps</span>
                        {#each ticket.deps as dep (dep)}
                          <button
                            type="button"
                            class="dep-chip"
                            data-ref={'#' + dep}
                            title={`Depends on ${ticketTitle(dep)}`}
                            onclick={(event) => {
                              event.stopPropagation()
                              openRef('#' + dep)
                            }}
                            onkeydown={(event) => event.stopPropagation()}
                          >#{dep}</button>
                        {/each}
                      </div>
                    {/if}
                    <div class="card-foot">
                      {#if ticket.status === 'open'}
                        {#if readyIds.has(ticket.id)}
                          <span class="ready-badge ready">ready</span>
                        {:else}
                          <span class="ready-badge blocked">blocked</span>
                        {/if}
                      {/if}
                      {#if ticket.claimed_by}
                        <span class="claimed" title={`Claimed by ${ticket.claimed_by}`}>{ticket.claimed_by}</span>
                      {/if}
                    </div>
                  </div>
                {/each}
                {#if grouped[column.status].length === 0}
                  <div class="col-empty">Empty</div>
                {/if}
                {#if grouped[column.status].length > columnLimits[column.status]}
                  <button
                    type="button"
                    class="show-more"
                    aria-label={`Show more ${column.label} tickets, ${grouped[column.status].length - columnLimits[column.status]} remaining`}
                    onclick={() => (columnLimits[column.status] += COLUMN_BATCH)}
                  >
                    <span>Show more</span>
                    <span class="show-more-count">{grouped[column.status].length - columnLimits[column.status]}</span>
                  </button>
                {/if}
              </div>
            </section>
          {/each}
        </div>
        {:else}
          <IssueList
            {tickets}
            {readyIds}
            {selectedId}
            onselect={selectTicket}
            onnew={() => showNew = true}
          />
        {/if}
      </section>
    {/if}

    {#if showDetail}
      {#if !tile}
        <button
          type="button" class="splitter" role="slider" aria-orientation="vertical" aria-label="Issue reading pane height"
          aria-valuemin="25" aria-valuemax="75" aria-valuenow={panePercent} title="Drag to resize · Double-click to reset"
          onpointerdown={e => e.currentTarget.setPointerCapture(e.pointerId)}
          onpointermove={resizePane}
          ondblclick={() => panePercent = 55}
          onkeydown={e => {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
            e.preventDefault()
            setPane(panePercent + (e.key === 'ArrowUp' ? 5 : -5))
          }}
        ></button>
      {/if}
      <aside class="detail" aria-label={tile ? 'Ticket details' : 'Issue details'}>
        {#if !single}
          <header class="detail-nav">
            <button
              type="button"
              class="detail-back"
              bind:this={backButton}
              aria-label={tile ? 'Back to board' : 'Back to issues'}
              onclick={backToList}
            >
              <Icon name="back" size={16} />{tile ? 'Board' : 'Issues'}
            </button>
            <span>{tile ? 'Ticket' : 'Issue'} #{selectedId}</span>
            <span class="detail-close">
              <Button variant="ghost" size="compact" aria-label={tile ? 'Close ticket details' : 'Close issue details'} title="Close" onclick={backToList}>
                <Icon name="close" size={17} />
              </Button>
            </span>
          </header>
        {/if}
        {#if selected}
          {#key selected.id}
            <IssueDetail
              ticket={selected}
              ready={readyIds.has(selected.id)}
              priorities={PRIORITY_NAMES}
              statuses={COLUMNS}
              ondependency={tile ? id => openRef(`#${id}`) : selectTicket}
            />
          {/key}
        {:else}
          <div class="detail-empty">
            {#if !$projectState}
              Loading {tile ? 'ticket' : 'issue'} #{selectedId}&hellip;
            {:else}
              {tile ? 'Ticket' : 'Issue'} #{selectedId} was not found.
            {/if}
            {#if single}
              <Button onclick={() => boardOpen = true}>View board</Button>
            {/if}
          </div>
        {/if}
      </aside>
    {/if}
  </div>
</div>

<style>
  .ticket-tile {
    container: ticket-board / inline-size;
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

  .standalone .columns-wrap { padding: 0; gap: 0; }
  .standalone .tile-head { padding: 6px 8px 6px 20px; background: var(--surface); }
  .standalone .tile-title { font-size: 14px; font-weight: 500; letter-spacing: -.015em; }
  .standalone .head-actions :global(button) { font-weight: 500; }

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
    flex: 1;
  }

  .tile-title {
    font-weight: 650;
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .badge {
    flex: none;
    font-size: var(--fs-sm);
    font-weight: 550;
    color: var(--text-2);
    border-radius: var(--r-sm);
    padding: 3px 7px;
    background: var(--active);
    font-variant-numeric: tabular-nums;
  }

  .head-actions {
    --button-height: 32px;
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
  }

  .ticket-card:focus-visible {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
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

  .board-body {
    flex: 1;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }

  .columns-wrap {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    padding: 8px;
    gap: 8px;
  }

  .board-hint {
    flex: none;
    font-size: 12px;
    color: var(--muted);
    padding: 0 2px;
  }

  .columns {
    flex: 1;
    min-height: 0;
    display: flex;
    gap: 8px;
    overflow-x: auto;
    overflow-y: hidden;
    padding-bottom: 2px;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }

  .column {
    flex: 1 0 170px;
    min-width: 170px;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface-sunken);
    overflow: hidden;
  }

  .col-head {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
  }

  .col-title {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.045em;
    color: var(--muted);
  }

  .count {
    font-size: 10.5px;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 0 5px;
    background: var(--bg);
    font-variant-numeric: tabular-nums;
  }

  .col-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }

  .col-empty {
    font-size: 11px;
    color: var(--faint);
    text-align: center;
    padding: 8px 0;
  }

  .show-more {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    width: 100%;
    padding: 5px 8px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    font: inherit;
    font-size: 11.5px;
    cursor: pointer;
  }

  .show-more:hover {
    border-color: var(--border-strong);
    background: var(--hover);
    color: var(--text);
  }

  .show-more-count {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .ticket-card {
    flex: none;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface-2);
    padding: 6px 7px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    cursor: pointer;
    min-width: 0;
  }

  .ticket-card:hover {
    border-color: var(--border-strong);
    background: var(--surface-3);
  }

  .ticket-card.active {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px color-mix(in oklab, var(--accent) 35%, transparent);
  }

  .card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 5px;
  }

  .ticket-id {
    font: 550 var(--fs-sm) var(--mono);
    color: var(--muted);
    flex: none;
  }

  .prio {
    font-size: 9.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    padding: 1px 5px;
    border-radius: 999px;
    border: 1px solid var(--border);
    white-space: nowrap;
  }

  .prio-0 {
    color: var(--danger);
    border-color: color-mix(in oklab, var(--danger) 50%, transparent);
    background: color-mix(in oklab, var(--danger) 12%, transparent);
  }

  .prio-1 {
    color: var(--warn);
    border-color: color-mix(in oklab, var(--warn) 45%, transparent);
    background: color-mix(in oklab, var(--warn) 10%, transparent);
  }

  .prio-2 {
    color: var(--text-2);
    border-color: color-mix(in oklab, var(--text-2) 35%, transparent);
    background: color-mix(in oklab, var(--text-2) 8%, transparent);
  }

  .prio-3 {
    color: var(--muted);
  }

  .card-title {
    font-size: 12px;
    font-weight: 600;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }

  .label-row {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .label-chip {
    font-size: var(--fs-xs);
    color: var(--text-2);
    background: var(--bg);
    overflow-wrap: anywhere;
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 0 5px;
    line-height: 1.5;
  }

  .dep-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
  }

  .dep-label {
    font-size: 9.5px;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .dep-chip {
    display: inline-flex;
    align-items: center;
    font: inherit;
    font-size: 10.5px;
    padding: 0 5px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--surface-2);
    color: var(--text-2);
    cursor: pointer;
    line-height: 1.45;
  }

  .dep-chip:hover {
    border-color: var(--border-strong);
    background: var(--hover);
  }

  .card-foot {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
    min-height: 4px;
  }

  .ready-badge {
    font-size: 9.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    padding: 0 5px;
    border-radius: 999px;
    border: 1px solid var(--border);
  }

  .ready-badge.ready {
    color: var(--ok);
    border-color: color-mix(in oklab, var(--ok) 40%, transparent);
  }

  .ready-badge.blocked {
    color: var(--warn);
    border-color: color-mix(in oklab, var(--warn) 40%, transparent);
  }

  .claimed {
    font-size: 10px;
    color: var(--info);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .detail {
    container: issue-detail / inline-size;
    display: flex;
    flex-direction: column;
    flex: 0 0 clamp(340px, 52%, 780px);
    min-width: 0;
    min-height: 0;
    border-left: 1px solid var(--border);
    background: var(--surface);
  }

  .standalone .board-body { flex-direction: column; }
  .standalone .detail { flex: 0 0 var(--pane); border-left: 0; }
  .standalone .detail-nav { padding-top: 1px; }
  .splitter {
    border: 0;
    padding: 0;
    flex: none;
    height: 9px;
    cursor: row-resize;
    position: relative;
    touch-action: none;
    background: linear-gradient(transparent 4px, var(--border) 4px 5px, transparent 5px);
  }
  .splitter::after {
    content: '';
    position: absolute;
    left: calc(50% - 20px);
    top: 3px;
    width: 40px;
    height: 3px;
    border-radius: 3px;
    background: var(--border-strong);
  }
  .splitter:is(:hover, :focus-visible, :active)::after { background: var(--accent); }
  .detail:only-child { flex: 1; border-left: none; }

  .detail-nav {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex: none;
    gap: 8px;
    padding: 8px 12px 0 clamp(16px, 4cqi, 48px);
    font-size: var(--fs-sm);
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .detail-back {
    display: none;
    align-items: center;
    gap: 5px;
    padding: 7px 8px;
    margin-left: -8px;
    background: transparent;
    border: 0;
    border-radius: var(--r-sm);
    color: var(--text-2);
  }

  .detail-back:hover { background: var(--hover); color: var(--text); }

  .detail-empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 18px;
    color: var(--muted);
    text-align: center;
  }

  @media (max-height: 490px) {
    .standalone.has-selection :is(.columns-wrap, .splitter, .detail-close) { display: none; }
    .standalone .detail { flex: 1; }
    .standalone .detail-back { display: inline-flex; }
  }

  @container ticket-board (width < 660px) {
    .ticket-tile:not(.standalone).has-selection .columns-wrap { display: none; }
    .ticket-tile:not(.standalone) .detail { flex: 1; border-left: none; }
    .ticket-tile:not(.standalone) .detail-back { display: inline-flex; }
    .ticket-tile:not(.standalone) .detail-close { display: none; }
    .standalone .tile-head { padding-inline: 16px 4px; }
  }
</style>
