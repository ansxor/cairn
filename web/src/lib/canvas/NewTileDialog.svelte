<script lang="ts">
  import { onMount } from 'svelte'
  import { get } from 'svelte/store'
  import type {
    Backend,
    Driver,
    ProjectState,
    Spawn,
    Tile,
    TileKind,
    Workstream,
  } from '../../../../packages/shared'
  import { api, createTile, errorMessage, refresh, state as projectState } from '../store'
  import Icon from './Icon.svelte'
  import { TILE_KINDS } from './model'
  import { pageSlug, ticketNumber } from './refs'

  interface Props {
    project: ProjectState
    onclose: () => void
    oncreated: (tile: Tile, options: { focus: boolean }) => void
  }

  let { project, onclose, oncreated }: Props = $props()

  let selectedKind = $state<TileKind>('agent')
  let target = $state('')
  let driver = $state<Driver>('omp-rpc-ui')
  let cmd = $state('')
  let prompt = $state('')
  let ticketId = $state('')
  let backend = $state<'' | Backend>('')
  let workstreamId = $state('')
  let busy = $state(false)
  let error = $state<string | null>(null)
  let dialogEl = $state<HTMLDivElement | null>(null)

  const selectedInfo = $derived(
    TILE_KINDS.find((entry) => entry.kind === selectedKind) ?? TILE_KINDS[0],
  )
  const spawnWorkstreams = $derived(
    project.workstreams.filter((ws) => ws.status === 'active' || ws.status === 'ready'),
  )
  const spawnTickets = $derived(
    project.tickets.filter((ticket) => ticket.status !== 'done' && ticket.status !== 'dropped'),
  )
  const channels = $derived(
    Array.from(
      new Set([
        '#general',
        ...project.messages
          .map((message) => message.to_target)
          .filter((name) => name.startsWith('#')),
        ...project.canvas.tiles
          .filter((tile) => tile.kind === 'board' && tile.target_ref.startsWith('#'))
          .map((tile) => tile.target_ref),
      ]),
    ),
  )

  function suggestTarget(kind: TileKind): string {
    switch (kind) {
      case 'page':
        return (
          project.pages.find((page) => page.kind !== 'artboard')?.slug ??
          project.pages[0]?.slug ??
          'home'
        )
      case 'artboard':
        return (
          project.pages.find((page) => page.kind === 'artboard')?.slug ??
          project.pages[0]?.slug ??
          'home'
        )
      case 'ticket': {
        const ticket =
          project.tickets.find((entry) => entry.status === 'open') ?? project.tickets[0]
        return ticket ? String(ticket.id) : ''
      }
      case 'diff': {
        const ws =
          project.workstreams.find((entry) => entry.status === 'active') ??
          project.workstreams[0]
        return ws ? ws.id : ''
      }
      case 'board':
        return '#general'
      default:
        return ''
    }
  }

  function selectKind(kind: TileKind): void {
    if (kind === selectedKind) return
    selectedKind = kind
    error = null
    target = suggestTarget(kind)
    if (kind === 'terminal') driver = 'pty'
    else if (kind === 'agent' && driver === 'pty') driver = 'omp-rpc-ui'
  }

  function normalizeStaticTarget(kind: TileKind, raw: string): string {
    const trimmed = raw.trim()
    if (kind === 'ticket_board') return ''
    if (kind === 'timeline') return 'all'
    if (kind === 'board') {
      const channel = trimmed || '#general'
      return channel.startsWith('#') ? channel : `#${channel}`
    }
    if (kind === 'ticket') return ticketNumber(trimmed)
    if (kind === 'page' || kind === 'artboard') return pageSlug(trimmed)
    return trimmed
  }

  function validateTarget(kind: TileKind, ref: string): string | null {
    if (kind === 'page' || kind === 'artboard') {
      if (!ref) return 'Enter a page slug or pick a page from the list.'
      return null
    }
    if (kind === 'ticket') {
      if (!ref) return 'Enter a ticket number or pick a ticket from the list.'
      if (!/^\d+$/.test(ref)) return 'Ticket references must be a numeric id, e.g. 14.'
      return null
    }
    if (kind === 'diff') {
      if (!ref) return 'Pick a workstream for the diff tile.'
      return null
    }
    return null
  }

  async function addStaticTile(): Promise<void> {
    if (busy) return
    const finalRef = normalizeStaticTarget(selectedKind, target)
    const validation = validateTarget(selectedKind, finalRef)
    if (validation) {
      error = validation
      return
    }
    busy = true
    error = null
    try {
      const tile = await createTile(selectedKind, finalRef)
      busy = false
      oncreated(tile, { focus: false })
    } catch (err) {
      error = errorMessage(err)
      busy = false
    }
  }

  async function spawnTile(kind: 'agent' | 'terminal'): Promise<void> {
    if (busy) return
    busy = true
    error = null
    try {
      const trimmedCmd = cmd.trim()
      const trimmedPrompt = prompt.trim()
      const payload: Spawn = {
        driver: kind === 'agent' ? driver : 'pty',
        ...(trimmedCmd ? { cmd: trimmedCmd } : {}),
        ...(kind === 'agent' && trimmedPrompt ? { prompt: trimmedPrompt } : {}),
        ...(workstreamId
          ? { workstream_id: workstreamId }
          : {
              ...(ticketId ? { ticket_id: Number(ticketId) } : {}),
              ...(backend ? { backend } : {}),
            }),
      }
      const ws = await api<Workstream>('/api/spawn', 'POST', payload)
      if (!ws || typeof ws.id !== 'string' || !ws.id) {
        throw new Error('Spawn response did not include a workstream id')
      }
      await refresh()
      const latest = get(projectState)
      let tile = latest?.canvas.tiles.find(
        (entry) => entry.kind === kind && entry.target_ref === ws.id,
      )
      if (!tile) tile = await createTile(kind, ws.id)
      busy = false
      oncreated(tile, { focus: true })
    } catch (err) {
      error = errorMessage(err)
      busy = false
    }
  }

  function handleSubmit(event: SubmitEvent): void {
    event.preventDefault()
    if (busy) return
    if (selectedKind === 'agent' || selectedKind === 'terminal') {
      void spawnTile(selectedKind)
    } else {
      void addStaticTile()
    }
  }

  onMount(() => {
    dialogEl?.focus()
  })

  function handleKindKeys(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('input, textarea, select, [contenteditable]')) return
    const index = TILE_KINDS.findIndex((info) => info.kind === selectedKind)
    let next = -1
    if (event.key === 'ArrowDown' || event.key === 'j') next = (index + 1) % TILE_KINDS.length
    else if (event.key === 'ArrowUp' || event.key === 'k') next = (index - 1 + TILE_KINDS.length) % TILE_KINDS.length
    else if (/^[1-9]$/.test(event.key)) next = Number(event.key) - 1
    const info = TILE_KINDS[next]
    if (!info) return
    event.preventDefault()
    selectKind(info.kind)
  }
</script>

<svelte:window onkeydown={handleKindKeys} />

<button
  type="button"
  class="modal-backdrop"
  aria-label="Close new tile dialog"
  onclick={onclose}
></button>

<div class="modal-shell">
  <div
    class="dialog"
    role="dialog"
    aria-modal="true"
    aria-labelledby="new-tile-heading"
    tabindex="-1"
    bind:this={dialogEl}
  >
    <header class="dialog-head">
      <div>
        <h2 id="new-tile-heading" class="dialog-title">New tile</h2>
        <p class="dialog-sub">Add a view to the canvas or spawn a new workstream.</p>
      </div>
      <button
        type="button"
        class="close-btn"
        aria-label="Close new tile dialog"
        onclick={onclose}
      >
        <Icon name="close" size={15} />
      </button>
    </header>

    <div class="dialog-body">
      <div class="kind-panel">
        <span class="panel-label">Tile kind</span>
        <div class="kind-list" role="group" aria-label="Tile kind">
          {#each TILE_KINDS as info, index (info.kind)}
            <button
              type="button"
              class={['kind-btn', selectedKind === info.kind ? 'active' : '']}
              aria-pressed={selectedKind === info.kind}
              onclick={() => selectKind(info.kind)}
            >
              <span class="kind-icon"><Icon name={info.kind} size={16} /></span>
              <span class="kind-text">
                <span class="kind-name">{info.label}</span>
                <span class="kind-desc">{info.description}</span>
              </span>
              <kbd class="kind-key" aria-hidden="true">{index + 1}</kbd>
            </button>
          {/each}
        </div>
      </div>

      <form class="config-panel" onsubmit={handleSubmit}>
        <div class="config-head">
          <span class="config-icon"><Icon name={selectedInfo.kind} size={18} /></span>
          <div>
            <h3 class="config-title">{selectedInfo.label}</h3>
            <p class="config-desc">{selectedInfo.description}</p>
          </div>
        </div>

        {#if selectedKind === 'agent' || selectedKind === 'terminal'}
          <label class="field" for="spawn-workstream">
            <span class="field-label">Workstream</span>
            <select id="spawn-workstream" class="input" bind:value={workstreamId}>
              <option value="">Create a new isolated checkout</option>
              {#each spawnWorkstreams as ws (ws.id)}
                <option value={ws.id}>{ws.name || ws.id} · {ws.status}</option>
              {/each}
            </select>
          </label>

          {#if selectedKind === 'agent'}
            <label class="field" for="spawn-driver">
              <span class="field-label">Harness driver</span>
              <select id="spawn-driver" class="input" bind:value={driver}>
                <option value="omp-rpc-ui">omp · rpc-ui (structured)</option>
                <option value="omp-rpc">omp · rpc</option>
                <option value="acp">ACP client</option>
              </select>
            </label>
          {:else}
            <p class="field-note">Runs a raw PTY through the native terminal driver.</p>
          {/if}

          {#if !workstreamId}
            <div class="field-row">
              <label class="field" for="spawn-backend">
                <span class="field-label">Checkout backend</span>
                <select id="spawn-backend" class="input" bind:value={backend}>
                  <option value="">Auto-detect</option>
                  <option value="ovnfs">ovnfs</option>
                  <option value="git-worktree">git worktree</option>
                  <option value="jj">jj</option>
                </select>
              </label>

              <label class="field" for="spawn-ticket">
                <span class="field-label">Ticket (optional)</span>
                <select id="spawn-ticket" class="input" bind:value={ticketId}>
                  <option value="">None</option>
                  {#each spawnTickets as ticket (ticket.id)}
                    <option value={String(ticket.id)}>#{ticket.id} {ticket.title}</option>
                  {/each}
                </select>
              </label>
            </div>
          {/if}

          <label class="field" for="spawn-cmd">
            <span class="field-label">Command override (optional)</span>
            <input
              id="spawn-cmd"
              class="input"
              type="text"
              bind:value={cmd}
              placeholder={selectedKind === 'terminal' ? 'e.g. fish (default shell)' : 'e.g. omp, codex-acp'}
              autocomplete="off"
              spellcheck="false"
            />
          </label>

          {#if selectedKind === 'agent'}
            <label class="field" for="spawn-prompt">
              <span class="field-label">Initial prompt (optional)</span>
              <textarea
                id="spawn-prompt"
                class="input textarea"
                rows="3"
                bind:value={prompt}
                placeholder="Kick off the agent with a focused task…"
              ></textarea>
            </label>
          {/if}
        {:else if selectedKind === 'page' || selectedKind === 'artboard'}
          <label class="field" for="tile-target">
            <span class="field-label">
              {selectedKind === 'artboard' ? 'Artboard page slug' : 'Page slug'}
            </span>
            <input
              id="tile-target"
              class="input"
              type="text"
              bind:value={target}
              list="pages-list"
              placeholder="e.g. home"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
          <datalist id="pages-list">
            {#each project.pages as page (page.id)}
              <option value={page.slug}>{page.title} · {page.kind}</option>
            {/each}
          </datalist>
        {:else if selectedKind === 'ticket'}
          <label class="field" for="tile-target">
            <span class="field-label">Ticket number</span>
            <input
              id="tile-target"
              class="input"
              type="text"
              bind:value={target}
              list="tickets-list"
              placeholder="e.g. 14"
              inputmode="numeric"
              autocomplete="off"
            />
          </label>
          <datalist id="tickets-list">
            {#each project.tickets as ticket (ticket.id)}
              <option value={String(ticket.id)}>#{ticket.id} {ticket.title}</option>
            {/each}
          </datalist>
        {:else if selectedKind === 'diff'}
          <label class="field" for="tile-target">
            <span class="field-label">Workstream</span>
            <input
              id="tile-target"
              class="input"
              type="text"
              bind:value={target}
              list="workstreams-list"
              placeholder="Workstream id"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
          <datalist id="workstreams-list">
            {#each project.workstreams as ws (ws.id)}
              <option value={ws.id}>{ws.name || ws.id} · {ws.status}</option>
            {/each}
          </datalist>
        {:else if selectedKind === 'board'}
          <label class="field" for="tile-target">
            <span class="field-label">Channel</span>
            <input
              id="tile-target"
              class="input"
              type="text"
              bind:value={target}
              list="channels-list"
              placeholder="#general"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
          <datalist id="channels-list">
            {#each channels as channel}
              <option value={channel}></option>
            {/each}
          </datalist>
        {:else if selectedKind === 'ticket_board'}
          <p class="field-note">
            The board shows every ticket grouped by status, including dependency edges and
            ready work.
          </p>
        {:else}
          <p class="field-note">
            Follows live page edits, ticket changes, checkouts, artifacts, and agent activity
            across the project.
          </p>
        {/if}

        {#if selectedKind === 'agent' || selectedKind === 'terminal'}
          <p class="field-note">
            Spawning creates a tile bound to the workstream so its agent, diff, and ticket
            stay linked on the canvas.
          </p>
        {/if}

        {#if error}
          <p class="form-error" role="alert">{error}</p>
        {/if}

        <footer class="config-footer">
          <button type="button" class="btn ghost" onclick={onclose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" class="btn primary" disabled={busy}>
            {#if selectedKind === 'agent'}
              <Icon name="play" size={14} />
              <span>{busy ? 'Spawning agent…' : 'Spawn agent'}</span>
            {:else if selectedKind === 'terminal'}
              <Icon name="play" size={14} />
              <span>{busy ? 'Spawning terminal…' : 'Spawn terminal'}</span>
            {:else}
              <Icon name="plus" size={14} />
              <span>{busy ? 'Adding tile…' : 'Add tile to canvas'}</span>
            {/if}
          </button>
        </footer>
      </form>
    </div>
  </div>
</div>

<style>
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-overlay);
    padding: 0;
    border: 0;
    background: var(--scrim);
    cursor: default;
  }

  .modal-shell {
    position: fixed;
    inset: 0;
    z-index: calc(var(--z-overlay) + 10);
    display: grid;
    place-items: center;
    padding: 16px;
    pointer-events: none;
  }

  .dialog {
    pointer-events: auto;
    width: min(880px, 100%);
    max-height: calc(100dvh - 32px);
    display: flex;
    flex-direction: column;
    background: var(--surface-raised);
    border-radius: var(--r-xl);
    box-shadow: var(--shadow-pop);
    animation: rise var(--dur-slow) var(--ease-out);
    color: var(--text);
    overflow: hidden;
    outline: none;
  }

  .dialog-head {
    flex: none;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 16px 18px 14px;
    border-bottom: 1px solid var(--border);
      }

  .dialog-title {
    margin: 0;
    font-size: 16px;
    font-weight: 650;
    letter-spacing: 0.01em;
  }

  .dialog-sub {
    margin: 3px 0 0;
    font-size: 12px;
    color: var(--muted);
  }

  .close-btn {
    flex: none;
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border-radius: var(--r-md);
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }

  .close-btn:hover {
    background: var(--hover);
    color: var(--text);
  }

  .dialog-body {
    overflow-y: auto;
    display: grid;
    grid-template-columns: 244px minmax(0, 1fr);
    min-height: 0;
  }

  .kind-panel {
    padding: 14px 12px;
    border-right: 1px solid var(--border);
    background: var(--surface-sunken);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .panel-label {
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
    padding: 0 6px;
  }

  .kind-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .kind-btn {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    width: 100%;
    padding: 8px 9px;
    border-radius: var(--r-md);
    border: 1px solid transparent;
    background: transparent;
    color: var(--text);
    text-align: left;
    cursor: pointer;
  }

  .kind-btn:hover {
    background: var(--hover);
  }

  .kind-btn.active {
    background: var(--active);
  }

  .kind-icon {
    color: var(--muted);
    display: inline-flex;
    margin-top: 1px;
    flex: none;
  }

  .kind-key {
    margin-left: auto;
    align-self: center;
    opacity: 0;
    transition: opacity var(--dur) var(--ease-out);
  }

  .kind-btn:hover .kind-key,
  .kind-btn.active .kind-key {
    opacity: 1;
  }

  .kind-btn.active .kind-icon {
    color: var(--accent);
  }

  .kind-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .kind-name {
    font-size: 12.5px;
    font-weight: 600;
  }

  .kind-desc {
    font-size: 10.5px;
    line-height: 1.3;
    color: var(--muted);
  }

  .config-panel {
    padding: 16px 18px 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }

  .config-head {
    display: flex;
    align-items: flex-start;
    gap: 10px;
  }

  .config-icon {
    width: 34px;
    height: 34px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: var(--r-lg);
    background: var(--surface-2);
    border: 1px solid var(--border);
    color: var(--text-2);
  }

  .config-title {
    margin: 0;
    font-size: 14px;
    font-weight: 650;
  }

  .config-desc {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--muted);
    line-height: 1.4;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }

  .field-label {
    font-size: 11.5px;
    font-weight: 550;
    color: var(--text-2);
  }

  .field-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .input {
    width: 100%;
    min-height: 36px;
    padding: 7px 10px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--surface-sunken);
    color: var(--text);
    font-size: 13px;
    outline: none;
  }

  .input::placeholder {
    color: var(--faint);
  }

  .input:focus-visible {
    border-color: var(--accent-line);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }

  .textarea {
    resize: vertical;
    min-height: 74px;
    line-height: 1.45;
    font-family: inherit;
  }

  select.input {
    cursor: pointer;
  }

  .field-note {
    margin: 0;
    font-size: 12px;
    line-height: 1.5;
    color: var(--muted);
    padding: 9px 11px;
    border-radius: var(--r-md);
    border: 1px dashed var(--border);
    background: transparent;
  }

  .form-error {
    margin: 0;
    font-size: 12px;
    color: var(--danger);
    padding: 8px 10px;
    border-radius: var(--r-md);
    border: 1px solid color-mix(in oklab, var(--danger) 36%, transparent);
    background: color-mix(in oklab, var(--danger) 8%, transparent);
  }

  .config-footer {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 8px;
    padding-top: 4px;
  }

  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 13px;
    border-radius: var(--r-md);
    border: 1px solid transparent;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }

  .btn:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .btn.ghost {
    background: transparent;
    border-color: var(--border);
    color: var(--muted);
  }

  .btn.ghost:hover:not(:disabled) {
    color: var(--text);
    background: var(--hover);
  }

  .btn.primary {
    background: var(--text);
    color: var(--bg);
  }

  .btn.primary:hover:not(:disabled) {
    background: var(--text-bright);
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(4px) scale(0.99);
    }
  }

  @media (max-width: 760px) {
    .dialog-body {
      grid-template-columns: 1fr;
    }

    .kind-panel {
      border-right: 0;
      border-bottom: 1px solid var(--border);
      padding: 12px;
    }

    .kind-list {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 5px;
    }

    .kind-desc {
      display: none;
    }

    .kind-btn {
      align-items: center;
      padding: 8px 10px;
    }

    .config-panel {
      padding: 14px;
    }
  }

  @media (max-width: 480px) {
    .field-row {
      grid-template-columns: 1fr;
    }

    .dialog-head {
      padding: 14px 14px 12px;
    }
  }
</style>
