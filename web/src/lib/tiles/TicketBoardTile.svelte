<script lang="ts">
  import type { Ticket, TicketComment, TicketInput, TicketStatus, Tile } from '../../../../packages/shared'
  import { state as projectState, api, openRef, refresh } from '../store'
  import LinkText from './LinkText.svelte'
  import { clampPriority, errorText, formatDateTime, parseLabels } from './util'

  interface Props {
    tile: Tile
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

  let selectedId = $state<number | null>(null)
  let boardOpen = $state(false)
  let comments = $state<TicketComment[]>([])
  let commentsLoading = $state(false)
  let commentsError = $state('')
  let actionError = $state('')
  let busy = $state(false)
  let showNew = $state(false)
  let newTitle = $state('')
  let newBody = $state('')
  let newAcceptance = $state('')
  let newLabels = $state('')
  let newPriority = $state(2)
  let newError = $state('')
  let claimWorker = $state('human')
  let depPick = $state('')
  let commentText = $state('')
  let editMode = $state(false)
  let editTitle = $state('')
  let editBody = $state('')
  let editAcceptance = $state('')
  let editLabels = $state('')
  let editPriority = $state(2)
  let editError = $state('')

  const counters = { comments: 0 }
  const selection = { id: null as number | null }

  const tickets = $derived($projectState?.tickets ?? [])
  const single = $derived(tile.kind === 'ticket')
  const targetId = $derived(parseTargetId(tile.target_ref))
  const selected = $derived(selectedId === null ? null : (tickets.find((ticket) => ticket.id === selectedId) ?? null))
  const showColumns = $derived(!single || boardOpen)
  const showDetail = $derived(single ? !boardOpen : selectedId !== null)

  const grouped = $derived.by(() => {
    const map: Record<TicketStatus, Ticket[]> = { open: [], claimed: [], review: [], done: [], dropped: [] }
    for (const ticket of tickets) map[ticket.status].push(ticket)
    for (const list of Object.values(map)) {
      list.sort((a, b) => a.priority - b.priority || b.id - a.id)
    }
    return map
  })

  const readyIds = $derived.by(() => {
    const byId = new Map<number, Ticket>()
    for (const ticket of tickets) byId.set(ticket.id, ticket)
    const ready = new Set<number>()
    for (const ticket of tickets) {
      if (ticket.status !== 'open') continue
      if (ticket.deps.every((dep) => byId.get(dep)?.status === 'done')) ready.add(ticket.id)
    }
    return ready
  })

  const depOptions = $derived.by(() => {
    if (!selected) return []
    return tickets
      .filter((ticket) => ticket.id !== selected.id && !selected.deps.includes(ticket.id))
      .sort((a, b) => a.id - b.id)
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

  function depStatusLabel(id: number): string {
    const found = tickets.find((ticket) => ticket.id === id)
    return found ? found.status : 'missing'
  }

  async function loadComments(id: number): Promise<void> {
    const seq = ++counters.comments
    commentsLoading = true
    commentsError = ''
    try {
      const list = await api<TicketComment[]>(`/api/tickets/${id}/comments`)
      if (seq === counters.comments) comments = Array.isArray(list) ? list : []
    } catch (err) {
      if (seq === counters.comments) commentsError = errorText(err)
    } finally {
      if (seq === counters.comments) commentsLoading = false
    }
  }

  $effect(() => {
    const id = targetId
    const isSingle = tile.kind === 'ticket'
    boardOpen = false
    if (isSingle && id !== null) selectedId = id
  })

  $effect(() => {
    const id = selectedId
    const updated = selected?.updated_at
    if (selection.id !== id) {
      selection.id = id
      editMode = false
      editError = ''
      actionError = ''
      depPick = ''
      commentText = ''
    }
    if (id === null) {
      counters.comments++
      comments = []
      commentsLoading = false
      commentsError = ''
      return
    }
    void updated
    void loadComments(id)
  })

  function selectTicket(id: number): void {
    selectedId = id
    if (single) boardOpen = false
  }

  async function runAction(task: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false
    busy = true
    actionError = ''
    try {
      await task()
      await refresh()
      return true
    } catch (err) {
      actionError = errorText(err)
      return false
    } finally {
      busy = false
    }
  }

  async function changeStatus(ticket: Ticket, event: Event): Promise<void> {
    const select = event.currentTarget instanceof HTMLSelectElement ? event.currentTarget : null
    if (!select) return
    const status = select.value as TicketStatus
    const ok = await runAction(() => api<Ticket>(`/api/tickets/${ticket.id}`, 'PATCH', { status }))
    if (!ok) select.value = ticket.status
  }

  async function claimTicket(ticket: Ticket): Promise<void> {
    const worker = claimWorker.trim() || 'human'
    await runAction(() => api<Ticket>(`/api/tickets/${ticket.id}/claim`, 'POST', { worker }))
  }

  async function addDependency(ticket: Ticket): Promise<void> {
    const dep = Number(depPick)
    if (!Number.isInteger(dep) || dep <= 0) {
      actionError = 'Choose a ticket to add as a dependency.'
      return
    }
    const ok = await runAction(() => api(`/api/tickets/${ticket.id}/deps`, 'POST', { depends_on: dep }))
    if (ok) depPick = ''
  }

  function startEdit(ticket: Ticket): void {
    editTitle = ticket.title
    editBody = ticket.body
    editAcceptance = ticket.acceptance
    editLabels = ticket.labels.join(', ')
    editPriority = ticket.priority
    editError = ''
    editMode = true
  }

  async function saveEdit(ticket: Ticket): Promise<void> {
    if (busy) return
    if (!editTitle.trim()) {
      editError = 'Title is required.'
      return
    }
    busy = true
    editError = ''
    try {
      await api<Ticket>(`/api/tickets/${ticket.id}`, 'PATCH', {
        title: editTitle.trim(),
        body: editBody,
        acceptance: editAcceptance,
        priority: clampPriority(editPriority),
        labels: parseLabels(editLabels),
      })
      await refresh()
      editMode = false
    } catch (err) {
      editError = errorText(err)
    } finally {
      busy = false
    }
  }

  async function createTicket(): Promise<void> {
    const title = newTitle.trim()
    if (!title) {
      newError = 'Title is required.'
      return
    }
    if (busy) return
    busy = true
    newError = ''
    try {
      const input: TicketInput = {
        title,
        body: newBody,
        acceptance: newAcceptance,
        priority: clampPriority(newPriority),
        labels: parseLabels(newLabels),
      }
      const created = await api<Ticket>('/api/tickets', 'POST', input)
      await refresh()
      showNew = false
      newTitle = ''
      newBody = ''
      newAcceptance = ''
      newLabels = ''
      newPriority = 2
      if (created && typeof created.id === 'number') selectedId = created.id
    } catch (err) {
      newError = errorText(err)
    } finally {
      busy = false
    }
  }

  async function postComment(): Promise<void> {
    const id = selectedId
    const body = commentText.trim()
    if (id === null || !body || busy) return
    busy = true
    actionError = ''
    try {
      await api<TicketComment>(`/api/tickets/${id}/comments`, 'POST', { body })
      commentText = ''
      await refresh()
      await loadComments(id)
    } catch (err) {
      actionError = errorText(err)
    } finally {
      busy = false
    }
  }
</script>

<div class="ticket-tile {focused ? 'is-focused' : ''}" data-ticket-board={tile.kind}>
  <header class="tile-head">
    <div class="title-wrap">
      <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.5 4.5a1.5 1.5 0 0 1 1.5-1.5h8a1.5 1.5 0 0 1 1.5 1.5v1a1.5 1.5 0 0 0 0 3v1a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5v-1a1.5 1.5 0 0 0 0-3v-1Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
        <path d="M6.5 6h4M6.5 8.5h3" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />
      </svg>
      <span class="tile-title">
        {#if single && !boardOpen}
          {#if selected}#{selected.id} — {selected.title}{:else}Ticket{/if}
        {:else}
          Tickets
        {/if}
      </span>
      <span class="badge">{tickets.length}</span>
    </div>
    <div class="head-actions">
      {#if single}
        <button type="button" class="btn" onclick={() => (boardOpen = !boardOpen)} aria-pressed={boardOpen}>
          {boardOpen ? 'Ticket' : 'Board'}
        </button>
      {/if}
      {#if showColumns}
        <button
          type="button"
          class="btn primary"
          aria-expanded={showNew}
          onclick={() => {
            showNew = !showNew
            newError = ''
          }}
        >{showNew ? 'Close form' : 'New ticket'}</button>
      {/if}
    </div>
  </header>

  {#if actionError}
    <div class="banner error" role="alert">
      <span>{actionError}</span>
      <button type="button" class="btn subtler" onclick={() => (actionError = '')}>Dismiss</button>
    </div>
  {/if}

  <div class="board-body">
    {#if showColumns}
      <section class="columns-wrap" aria-label="Ticket board">
        {#if showNew}
          <form
            class="new-ticket"
            onsubmit={(event) => {
              event.preventDefault()
              void createTicket()
            }}
          >
            <div class="form-title">New ticket</div>
            <div class="form-grid">
              <label class="field grow">
                <span>Title</span>
                <input type="text" bind:value={newTitle} required autocomplete="off" placeholder="Short action-oriented title" />
              </label>
              <label class="field narrow">
                <span>Priority</span>
                <select
                  value={newPriority}
                  onchange={(event) => {
                    newPriority = Number(event.currentTarget.value)
                  }}
                >
                  {#each [0, 1, 2, 3] as value (value)}
                    <option value={value}>{priorityLabel(value)}</option>
                  {/each}
                </select>
              </label>
              <label class="field">
                <span>Labels</span>
                <input type="text" bind:value={newLabels} placeholder="ui, backend" autocomplete="off" />
              </label>
            </div>
            <label class="field">
              <span>Description</span>
              <textarea bind:value={newBody} rows="2" placeholder="Details, links #1, [[page]] references"></textarea>
            </label>
            <label class="field">
              <span>Acceptance criteria</span>
              <textarea bind:value={newAcceptance} rows="2" placeholder="How will this be verified?"></textarea>
            </label>
            {#if newError}<div class="form-error" role="alert">{newError}</div>{/if}
            <div class="form-actions">
              <button type="button" class="btn" onclick={() => (showNew = false)} disabled={busy}>Cancel</button>
              <button type="submit" class="btn primary" disabled={busy || !newTitle.trim()}>{busy ? 'Creating…' : 'Create ticket'}</button>
            </div>
          </form>
        {/if}
        {#if tickets.length === 0 && !showNew}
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
                {#each grouped[column.status] as ticket (ticket.id)}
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
              </div>
            </section>
          {/each}
        </div>
      </section>
    {/if}

    {#if showDetail}
      <aside class="detail" aria-label="Ticket details">
        {#if selected}
          <div class="detail-scroll">
            <div class="detail-head">
              <div class="detail-title-wrap">
                <span class="ticket-id">#{selected.id}</span>
                {#if editMode}
                  <span class="detail-title">Editing ticket</span>
                {:else}
                  <h2 class="detail-title">{selected.title}</h2>
                {/if}
              </div>
              <div class="detail-head-actions">
                {#if !editMode}
                  <button type="button" class="btn" onclick={() => startEdit(selected)} disabled={busy}>Edit</button>
                {/if}
                {#if !single}
                  <button type="button" class="icon-btn" aria-label="Close ticket details" title="Close" onclick={() => (selectedId = null)}>
                    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg>
                  </button>
                {/if}
              </div>
            </div>

            {#if editMode}
              <form
                class="edit-form"
                onsubmit={(event) => {
                  event.preventDefault()
                  void saveEdit(selected)
                }}
              >
                {#if editError}<div class="form-error" role="alert">{editError}</div>{/if}
                <label class="field">
                  <span>Title</span>
                  <input type="text" bind:value={editTitle} required autocomplete="off" />
                </label>
                <div class="form-grid">
                  <label class="field narrow">
                    <span>Priority</span>
                    <select
                      value={editPriority}
                      onchange={(event) => {
                        editPriority = Number(event.currentTarget.value)
                      }}
                    >
                      {#each [0, 1, 2, 3] as value (value)}
                        <option value={value}>{priorityLabel(value)}</option>
                      {/each}
                    </select>
                  </label>
                  <label class="field grow">
                    <span>Labels</span>
                    <input type="text" bind:value={editLabels} placeholder="ui, backend" autocomplete="off" />
                  </label>
                </div>
                <label class="field">
                  <span>Description</span>
                  <textarea bind:value={editBody} rows="4"></textarea>
                </label>
                <label class="field">
                  <span>Acceptance criteria</span>
                  <textarea bind:value={editAcceptance} rows="3"></textarea>
                </label>
                <div class="form-actions">
                  <button type="button" class="btn" onclick={() => (editMode = false)} disabled={busy}>Cancel</button>
                  <button type="submit" class="btn primary" disabled={busy || !editTitle.trim()}>{busy ? 'Saving…' : 'Save'}</button>
                </div>
              </form>
            {:else}
              <div class="meta-strip">
                <span class="status-badge status-{selected.status}">{selected.status}</span>
                <span class="prio prio-{clampPriority(selected.priority)}">{priorityLabel(selected.priority)}</span>
                {#if selected.status === 'open'}
                  {#if readyIds.has(selected.id)}
                    <span class="ready-badge ready">ready</span>
                  {:else}
                    <span class="ready-badge blocked">blocked by deps</span>
                  {/if}
                {/if}
                {#if selected.claimed_by}<span class="muted">claimed by {selected.claimed_by}</span>{/if}
                {#if selected.checkout_id}<span class="muted mono">{selected.checkout_id}</span>{/if}
              </div>

              <div class="control-row">
                <label class="inline-field">
                  <span>Status</span>
                  <select
                    value={selected.status}
                    disabled={busy}
                    onchange={(event) => {
                      void changeStatus(selected, event)
                    }}
                  >
                    {#each COLUMNS as column (column.status)}
                      <option value={column.status}>{column.label}</option>
                    {/each}
                  </select>
                </label>
                {#if selected.status === 'open'}
                  <label class="inline-field">
                    <span>Worker</span>
                    <input type="text" bind:value={claimWorker} autocomplete="off" />
                  </label>
                  <button
                    type="button"
                    class="btn primary"
                    disabled={busy || !readyIds.has(selected.id)}
                    title={readyIds.has(selected.id) ? 'Claim this ticket' : 'Blocked by dependencies'}
                    onclick={() => claimTicket(selected)}
                  >Claim</button>
                {/if}
              </div>

              <section class="detail-section">
                <div class="section-label">Description</div>
                {#if selected.body.trim()}
                  <div class="body-text"><LinkText text={selected.body} /></div>
                {:else}
                  <div class="muted">No description.</div>
                {/if}
              </section>

              {#if selected.labels.length > 0}
                <section class="detail-section">
                  <div class="section-label">Labels</div>
                  <div class="label-row">
                    {#each selected.labels as label (label)}
                      <span class="label-chip">{label}</span>
                    {/each}
                  </div>
                </section>
              {/if}

              {#if selected.acceptance.trim()}
                <section class="detail-section">
                  <div class="section-label">Acceptance criteria</div>
                  <div class="body-text"><LinkText text={selected.acceptance} /></div>
                </section>
              {/if}

              <section class="detail-section">
                <div class="section-label">Dependencies</div>
                {#if selected.deps.length === 0}
                  <div class="muted">No dependencies.</div>
                {:else}
                  <div class="dep-list">
                    {#each selected.deps as dep (dep)}
                      <span class="dep-item">
                        <button
                          type="button"
                          class="dep-chip"
                          data-ref={'#' + dep}
                          title={`Open ${ticketTitle(dep)}`}
                          onclick={() => openRef('#' + dep)}
                        >#{dep}</button>
                        <span class="dep-status status-text-{depStatusLabel(dep)}">{depStatusLabel(dep)}</span>
                        <span class="dep-title">{ticketTitle(dep).replace(`#${dep} `, '')}</span>
                      </span>
                    {/each}
                  </div>
                {/if}
                <div class="dep-add">
                  <label class="inline-field grow">
                    <span>Add dependency</span>
                    <select bind:value={depPick} disabled={busy || depOptions.length === 0}>
                      <option value="">{depOptions.length === 0 ? 'No other tickets' : 'Choose ticket…'}</option>
                      {#each depOptions as dep (dep.id)}
                        <option value={String(dep.id)}>#{dep.id} — {dep.title}</option>
                      {/each}
                    </select>
                  </label>
                  <button type="button" class="btn" disabled={busy || !depPick} onclick={() => addDependency(selected)}>Add</button>
                </div>
              </section>

              <section class="detail-section comments-section">
                <div class="section-label">Comments</div>
                {#if commentsLoading && comments.length === 0}
                  <div class="muted">Loading comments…</div>
                {:else if commentsError}
                  <div class="form-error" role="alert">{commentsError}</div>
                {:else if comments.length === 0}
                  <div class="muted">No comments yet.</div>
                {:else}
                  <div class="comment-list">
                    {#each comments as comment (comment.id)}
                      <article class="comment">
                        <div class="comment-meta">
                          <span class="comment-author">{comment.author}</span>
                          <span class="muted" title={formatDateTime(comment.created_at)}>{formatDateTime(comment.created_at)}</span>
                        </div>
                        <div class="comment-body"><LinkText text={comment.body} /></div>
                      </article>
                    {/each}
                  </div>
                {/if}
                <form
                  class="comment-form"
                  onsubmit={(event) => {
                    event.preventDefault()
                    void postComment()
                  }}
                >
                  <textarea
                    bind:value={commentText}
                    rows="2"
                    aria-label="Add a comment"
                    placeholder="Add a comment… links like #1, [[page]], @workstream work here"
                  ></textarea>
                  <button type="submit" class="btn primary" disabled={busy || !commentText.trim()}>{busy ? 'Posting…' : 'Comment'}</button>
                </form>
              </section>
            {/if}
          </div>
        {:else if selectedId !== null}
          <div class="detail-empty">
            {#if !$projectState}
              <p>Loading ticket #{selectedId}…</p>
            {:else}
              <p>Ticket #{selectedId} was not found.</p>
            {/if}
            {#if single && !boardOpen}
              <button type="button" class="btn" onclick={() => (boardOpen = true)}>View board</button>
            {/if}
          </div>
        {:else}
          <div class="detail-empty">
            <p>No ticket selected.</p>
            {#if $projectState && tickets.length === 0}
              <p class="muted">Create a ticket to get started.</p>
            {:else}
              <p class="muted">Select a ticket from the board to inspect its DAG, comments and status.</p>
            {/if}
            {#if single && !boardOpen}
              <button type="button" class="btn" onclick={() => (boardOpen = true)}>View board</button>
            {/if}
          </div>
        {/if}
      </aside>
    {/if}
  </div>
</div>

<style>
  .ticket-tile {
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
    flex: 1;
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
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .badge {
    flex: none;
    font-size: 10px;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 1px 6px;
    background: var(--bg);
    font-variant-numeric: tabular-nums;
  }

  .head-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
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
  }

  .btn:hover:not(:disabled) {
    border-color: var(--border-strong);
    background: var(--surface-3);
  }

  .btn:focus-visible,
  .icon-btn:focus-visible,
  .ticket-card:focus-visible,
  .dep-chip:focus-visible,
  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  .btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .btn.primary {
    background: var(--text);
    border-color: var(--text);
    color: var(--bg);
    font-weight: 650;
  }

  .btn.primary:hover:not(:disabled) {
    background: var(--text-bright);
    border-color: var(--text-bright);
  }

  .btn.subtler {
    background: transparent;
    padding: 2px 8px;
    border-color: color-mix(in oklab, var(--danger) 35%, transparent);
    color: var(--danger);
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

  .new-ticket {
    flex: none;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface-2);
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    max-height: 46%;
    overflow: auto;
  }

  .form-title {
    font-size: 12px;
    font-weight: 650;
    color: var(--text-2);
  }

  .form-grid {
    display: flex;
    gap: 7px;
    flex-wrap: wrap;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }

  .field.grow {
    flex: 2 1 160px;
  }

  .field.narrow {
    flex: 1 1 120px;
  }

  .field > span,
  .inline-field > span {
    font-size: 10.5px;
    font-weight: 650;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.035em;
  }

  input,
  select,
  textarea {
    font: inherit;
    font-size: 12px;
    padding: 5px 7px;
    border-radius: 5px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    min-width: 0;
  }

  textarea {
    resize: vertical;
    line-height: 1.4;
  }

  .form-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }

  .form-error {
    font-size: 12px;
    color: var(--danger);
    background: var(--danger-soft);
    border: 1px solid color-mix(in oklab, var(--danger) 35%, transparent);
    border-radius: 5px;
    padding: 5px 8px;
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

  .ticket-card {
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
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    color: var(--text-2);
    font-weight: 650;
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
    font-size: 10px;
    color: var(--text-2);
    background: var(--surface-3);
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
    flex: 0 1 340px;
    min-width: 240px;
    min-height: 0;
    border-left: 1px solid var(--border);
    background: var(--surface-2);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .detail-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }

  .detail-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }

  .detail-title-wrap {
    min-width: 0;
    display: flex;
    align-items: baseline;
    gap: 5px;
    flex-wrap: wrap;
  }

  .detail-title {
    margin: 0;
    font-size: 14px;
    font-weight: 680;
    line-height: 1.3;
    overflow-wrap: anywhere;
  }

  .detail-head-actions {
    flex: none;
    display: flex;
    align-items: center;
    gap: 5px;
  }

  .icon-btn {
    width: 26px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--border);
    border-radius: 5px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    padding: 0;
  }

  .icon-btn:hover {
    color: var(--text);
    border-color: var(--border-strong);
  }

  .icon-btn svg {
    width: 13px;
    height: 13px;
  }

  .meta-strip {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 11px;
  }

  .status-badge {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--muted);
  }

  .status-open {
    color: var(--text-2);
    border-color: color-mix(in oklab, var(--text-2) 40%, transparent);
  }

  .status-claimed {
    color: var(--info);
    border-color: color-mix(in oklab, var(--info) 40%, transparent);
  }

  .status-review {
    color: var(--warn);
    border-color: color-mix(in oklab, var(--warn) 40%, transparent);
  }

  .status-done {
    color: var(--ok);
    border-color: color-mix(in oklab, var(--ok) 40%, transparent);
    background: color-mix(in oklab, var(--ok) 10%, transparent);
  }

  .status-dropped {
    color: var(--muted);
  }

  .control-row {
    display: flex;
    align-items: flex-end;
    gap: 6px;
    flex-wrap: wrap;
  }

  .inline-field {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 90px;
  }

  .inline-field.grow {
    flex: 1;
    min-width: 130px;
  }

  .inline-field input,
  .inline-field select {
    padding: 4px 6px;
    font-size: 11.5px;
  }

  .detail-section {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }

  .section-label {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
  }

  .body-text {
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }

  .muted {
    color: var(--muted);
    font-size: 12px;
  }

  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }

  .dep-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .dep-item {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }

  .dep-status {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    color: var(--muted);
    flex: none;
  }

  .status-text-open {
    color: var(--text-2);
  }

  .status-text-claimed {
    color: var(--info);
  }

  .status-text-review {
    color: var(--warn);
  }

  .status-text-done {
    color: var(--ok);
  }

  .dep-title {
    font-size: 11.5px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .dep-add {
    display: flex;
    align-items: flex-end;
    gap: 6px;
    margin-top: 2px;
  }

  .comments-section {
    border-top: 1px solid var(--border);
    padding-top: 9px;
  }

  .comment-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .comment {
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    padding: 6px 8px;
  }

  .comment-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 10.5px;
    margin-bottom: 3px;
  }

  .comment-author {
    font-weight: 650;
    color: var(--text-2);
  }

  .comment-body {
    font-size: 12px;
    overflow-wrap: anywhere;
  }

  .comment-form {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin-top: 4px;
  }

  .comment-form textarea {
    min-height: 48px;
  }

  .comment-form .btn {
    align-self: flex-end;
  }

  .edit-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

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

  .detail-empty p {
    margin: 0;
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

  @media (max-width: 720px) {
    .board-body {
      flex-direction: column;
    }

    .detail {
      flex: 1;
      min-width: 200px;
      border-left: 0;
      border-top: 1px solid var(--border);
    }
  }
</style>
