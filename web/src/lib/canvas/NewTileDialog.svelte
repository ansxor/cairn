<script lang="ts">
  import { onMount, tick } from 'svelte'
  import Button from '../design/Button.svelte'
  import Modal from '../design/Modal.svelte'
  import { get } from 'svelte/store'
  import type {
    Backend,
    Driver,
    Page,
    ProjectState,
    Spawn,
    Tile,
    TileKind,
    Workstream,
  } from '../../../../packages/shared'
  import { api, createTile, errorMessage, refresh, state as projectState } from '../store'
  import { emptyArtboard, serializeArtboard } from '../tiles/artboard'
  import { qcsRoom } from '../tiles/qcs'
  import Icon from './Icon.svelte'
  import { TILE_KINDS } from './model'
  import { pageSlug, ticketNumber } from './refs'

  interface Props {
    project: ProjectState
    initialKind: CreationKind
    onclose: () => void
    oncreated: (tile: Tile, options: { focus: boolean }) => void
  }

  let { project, initialKind, onclose, oncreated }: Props = $props()

  type CreationKind = TileKind | 'drawing'
  const choices = [
    ...TILE_KINDS.map((info, index) => ({ ...info, key: info.kind === 'qcs' ? 'Q' : String(index + 1) })),
    {
      kind: 'drawing',
      label: 'Drawing',
      description: 'Create a blank artboard and open it ready to draw.',
      key: 'D',
    } as const,
  ]
  let selectedKind = $state<CreationKind>('agent')
  let target = $state('')
  let qcsOrigin = $state('https://qcs.shsbs.xyz')
  let driver = $state<Driver>('omp-rpc-ui')
  let cmd = $state('')
  let prompt = $state('')
  let ticketId = $state('')
  let backend = $state<'' | Backend>('')
  let workstreamId = $state('')
  let busy = $state(false)
  let error = $state<string | null>(null)
  let kindList: HTMLDivElement
  let fields: HTMLDivElement
  const selectedInfo = $derived(choices.find((info) => info.kind === selectedKind)!)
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

  function uniqueDrawingSlug(): string {
    const used = new Set(project.pages.map((page) => page.slug))
    for (let index = 1; index < 10000; index++) {
      const slug = `drawing-${index}`
      if (!used.has(slug)) return slug
    }
    return `drawing-${Date.now().toString(36)}`
  }

  function suggestTarget(kind: CreationKind): string {
    switch (kind) {
      case 'drawing':
        return uniqueDrawingSlug()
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

  function selectKind(kind: CreationKind): void {
    if (busy || kind === selectedKind) return
    fields.scrollTop = 0
    selectedKind = kind
    error = null
    target = suggestTarget(kind)
    if (kind === 'terminal') driver = 'pty'
    else if (kind === 'agent' && driver === 'pty') driver = 'omp-rpc-ui'
  }

  onMount(() => {
    selectKind(initialKind)
    void tick().then(() => {
      kindList.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      fields.querySelector<HTMLElement>('textarea, input:not(details input), select')?.focus()
    })
  })

  function normalizeStaticTarget(kind: CreationKind, raw: string): string {
    const trimmed = raw.trim()
    if (kind === 'qcs') {
      const id = /(?:^#?|[?#~]page\/)([1-9]\d*)(?:[?&#~].*)?$/.exec(trimmed)?.[1]
      return id ? `${qcsOrigin.trim().replace(/\/$/, '')}/${id}` : ''
    }
    if (kind === 'ticket_board') return ''
    if (kind === 'timeline') return 'all'
    if (kind === 'board') {
      const channel = trimmed || '#general'
      return channel.startsWith('#') ? channel : `#${channel}`
    }
    if (kind === 'ticket') return ticketNumber(trimmed)
    if (kind === 'page' || kind === 'artboard' || kind === 'drawing') return pageSlug(trimmed)
    return trimmed
  }

  function validateTarget(kind: CreationKind, ref: string): string | null {
    if (kind === 'qcs' && !qcsRoom(ref)) return 'Enter a numeric room ID or SBS2 page link and a ContentAPI origin without a path.'
    if (kind === 'drawing') {
      if (!ref) return 'Enter a slug for the new drawing page.'
      if (project.pages.some((page) => page.slug === ref)) {
        return `A page with slug "${ref}" already exists. Choose a different slug.`
      }
      return null
    }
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

  async function createDrawing(): Promise<void> {
    if (busy) return
    const slug = normalizeStaticTarget('drawing', target)
    const validation = validateTarget('drawing', slug)
    if (validation) {
      error = validation
      return
    }
    busy = true
    error = null
    try {
      const page = await api<Page>('/api/page', 'POST', {
        slug,
        title: slug,
        kind: 'artboard',
        body: serializeArtboard(emptyArtboard()),
        summary: 'Create drawing',
        author: 'human',
        expected_rev: 0,
      })
      await refresh()
      const tile = await createTile('artboard', page.slug)
      busy = false
      oncreated(tile, { focus: true })
    } catch (err) {
      error = errorMessage(err)
      busy = false
    }
  }

  async function addStaticTile(): Promise<void> {
    if (busy) return
    if (selectedKind === 'drawing' || selectedKind === 'agent' || selectedKind === 'terminal') return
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
    if (selectedKind === 'drawing') {
      void createDrawing()
    } else if (selectedKind === 'agent' || selectedKind === 'terminal') {
      void spawnTile(selectedKind)
    } else {
      void addStaticTile()
    }
  }

  function handleKindKeys(event: KeyboardEvent): void {
    if (busy || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || event.isComposing) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('input, textarea, select, [contenteditable]')) return
    const index = choices.indexOf(selectedInfo)
    const key = event.key
    const next = key === 'ArrowDown' || key === 'j'
      ? choices[(index + 1) % choices.length]
      : key === 'ArrowUp' || key === 'k'
        ? choices[(index + choices.length - 1) % choices.length]
        : choices.find((info) => info.key === key.toUpperCase())
    if (!next) return
    event.preventDefault()
    selectKind(next.kind)
    void tick().then(() => kindList.querySelector<HTMLButtonElement>('.active')?.focus())
  }
</script>

<svelte:window onkeydown={handleKindKeys} />

<Modal label="New tile" {onclose}>
  <div class="dialog">
    <header class="dialog-head">
      <h2 id="new-tile-heading" class="dialog-title">New {selectedInfo.label.toLowerCase()}</h2>
      <Button variant="ghost" size="compact" class="close-btn" aria-label="Close new tile dialog" onclick={onclose}>
        <Icon name="close" size={17} />
      </Button>
    </header>

    <div class="dialog-body">
      <div class="kind-list" role="group" aria-label="Tile kind" bind:this={kindList}>
        {#each choices as info (info.kind)}
          <button
            type="button"
            class={['kind-btn', info.kind === 'drawing' && 'drawing-kind', selectedKind === info.kind && 'active']}
            aria-pressed={selectedKind === info.kind}
            title={`${info.label} · ${info.key} — ${info.description}`}
            aria-label={info.label}
            disabled={busy}
            onclick={() => selectKind(info.kind)}
          >
            <Icon name={info.kind} size={17} />
            <span class="kind-name">{info.label}</span>
          </button>
        {/each}
      </div>
      <form class="config-panel" onsubmit={handleSubmit}>
        <div class="config-fields" bind:this={fields}>
        {#if selectedKind === 'drawing'}
          <label class="field" for="tile-target">
            <span class="field-label">New artboard slug</span>
            <input
              id="tile-target"
              class="input"
              type="text"
              bind:value={target}
              placeholder="e.g. drawing-1"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
        {:else if selectedKind === 'agent' || selectedKind === 'terminal'}
          {#if selectedKind === 'agent'}
            <textarea id="spawn-prompt" rows="3" aria-label="Initial prompt" bind:value={prompt}
              placeholder="What should the agent work on?"
              onkeydown={e => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  e.currentTarget.form?.requestSubmit()
                }
              }}></textarea>
          {/if}
          <div class="settings">
            <label class="chip">
              <Icon name="group" size={14} />
              <select id="spawn-workstream" aria-label="Workstream" bind:value={workstreamId}>
                <option value="">New worktree</option>
                {#each spawnWorkstreams as ws (ws.id)}
                  <option value={ws.id}>{ws.name || ws.id} · {ws.status}</option>
                {/each}
              </select>
            </label>
            {#if selectedKind === 'agent'}
              <label class="chip">
                <Icon name="agent" size={14} />
                <select id="spawn-driver" aria-label="Harness driver" bind:value={driver}>
                  <option value="omp-rpc-ui">OMP</option>
                  <option value="omp-rpc">OMP RPC</option>
                  <option value="acp">ACP</option>
                </select>
              </label>
            {/if}
            {#if !workstreamId}
              <label class="chip">
                <Icon name="ticket" size={14} />
                <select id="spawn-ticket" aria-label="Ticket" bind:value={ticketId}>
                  <option value="">Link issue</option>
                  {#each spawnTickets as ticket (ticket.id)}
                    <option value={String(ticket.id)}>#{ticket.id} {ticket.title}</option>
                  {/each}
                </select>
              </label>
            {/if}
          </div>
          <details class="advanced">
            <summary>More options</summary>
            <div class="options">
              {#if !workstreamId}
                <label class="field" for="spawn-backend">
                  <span class="field-label">Checkout backend</span>
                  <select id="spawn-backend" class="input" bind:value={backend}>
                    <option value="">Auto-detect</option>
                    <option value="ovnfs">ovnfs</option>
                    <option value="git-worktree">git worktree</option>
                    <option value="jj">jj</option>
                  </select>
                </label>
              {/if}
              <label class="field" for="spawn-cmd">
                <span class="field-label">Command override</span>
                <input id="spawn-cmd" class="input" type="text" bind:value={cmd}
                  placeholder={selectedKind === 'terminal' ? 'Default shell' : 'Default command'} autocomplete="off" spellcheck="false" />
              </label>
            </div>
          </details>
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
        {:else if selectedKind === 'qcs'}
          <label class="field">
            <span class="field-label">Room ID or SBS2 link</span>
            <input class="input" type="text" bind:value={target} placeholder="123 or #page/123" autocomplete="off" spellcheck="false" />
          </label>
          <label class="field">
            <span class="field-label">ContentAPI server</span>
            <input class="input" type="url" bind:value={qcsOrigin} required autocomplete="off" spellcheck="false" />
          </label>
          <p class="field-note">Read-only. Only the server and room ID are saved to this workspace.</p>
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

        </div>

        {#if error}
          <p class="form-error" role="alert">{error}</p>
        {/if}

        <footer class="config-footer">
          <Button variant="ghost" onclick={onclose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {#if selectedKind === 'drawing'}
              <Icon name="plus" size={14} />
              <span>{busy ? 'Creating drawing…' : 'Create & draw'}</span>
            {:else if selectedKind === 'agent'}
              <Icon name="play" size={14} />
              <span>{busy ? 'Spawning agent…' : 'Spawn agent'}</span>
            {:else if selectedKind === 'terminal'}
              <Icon name="play" size={14} />
              <span>{busy ? 'Spawning terminal…' : 'Spawn terminal'}</span>
            {:else}
              <Icon name="plus" size={14} />
              <span>{busy ? 'Adding tile…' : 'Add tile to canvas'}</span>
            {/if}
          </Button>
        </footer>
      </form>
    </div>
  </div>
</Modal>

<style>
  .dialog {
    width: min(560px, calc(100vw - 24px));
    max-height: calc(100dvh - 32px);
    display: flex;
    flex-direction: column;
  }
  .dialog-head, .settings, .chip, .kind-list, .kind-btn { display: flex; align-items: center; }
  .dialog-head { justify-content: space-between; padding: 14px 16px 4px 21px; }
  .dialog-title { margin: 0; font-size: 18px; letter-spacing: -.03em; font-weight: 590; }
  .dialog-body, .config-panel { display: flex; flex-direction: column; min-height: 0; }
  .kind-list { flex: none; overflow: auto; padding: 6px 16px; gap: 3px; scrollbar-width: thin; }
  .kind-btn { border: 0; padding: 8px; border-radius: 9px; background: none; color: var(--muted); gap: 6px; }
  .kind-name { display: none; white-space: nowrap; }
  .kind-btn:hover { background: var(--hover); color: var(--text); }
  .kind-btn.active { color: var(--accent); background: var(--accent-soft); }
  .kind-btn.active .kind-name { display: inline; font-size: 12px; font-weight: 550; }
  .config-fields { display: flex; flex-direction: column; gap: 14px; padding: 14px 20px; overflow: auto; }
  .config-fields > * { flex: none; }
  textarea { width: 100%; border: none; background: transparent; color: var(--text); font: inherit; font-size: 15px; outline: none; line-height: 1.5; resize: none; field-sizing: content; min-height: 4.5em; max-height: 28dvh; }
  textarea::placeholder { color: var(--muted); }
  .settings { gap: 6px; flex-wrap: wrap; }
  .chip { border: 1px solid var(--border); border-radius: 20px; font-size: var(--fs-sm); color: var(--text-2); padding: 0 9px; gap: 4px; }
  .chip:focus-within, .chip:hover { background: var(--hover); color: var(--text); }
  .chip select { font: inherit; color: inherit; background: transparent; border: 0; max-width: min(170px, 62vw); field-sizing: content; height: 29px; text-overflow: ellipsis; cursor: pointer; }
  .chip option { color: var(--text); background: var(--surface-raised); }
  .advanced, .field-note { font-size: var(--fs-sm); color: var(--muted); margin: 0; }
  summary { cursor: pointer; width: fit-content; }
  .options { margin-top: 12px; display: flex; flex-wrap: wrap; gap: 12px; }
  .options > * { flex: 1 1 160px; }
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }

  .field-label {
    display: flex;
    align-items: baseline;
    gap: 7px;
    font-size: var(--fs-sm);
    font-weight: 570;
    color: var(--text-2);
  }


  .input {
    width: 100%;
    min-height: 36px;
    padding: 7px 10px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--surface);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.045);
    color: var(--text);
    font-size: var(--fs-md);
    outline: none;
    transition: border-color var(--dur-fast), box-shadow var(--dur-fast);
  }

  .input::placeholder {
    color: var(--muted);
  }

  .input:hover {
    border-color: var(--border-strong);
  }

  .input:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }

  .form-error {
    margin: 0 16px 10px;
    max-height: 18dvh;
    overflow: auto;
    overflow-wrap: anywhere;
    font-size: var(--fs-sm);
    color: var(--danger);
    padding: 8px 10px;
    border-radius: var(--r-md);
    background: var(--danger-soft);
  }

  .config-footer {
    flex: none;
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 8px;
    padding: 14px 24px;
    border-top: 1px solid var(--border);
  }

  .config-footer :global(button) { border-radius: 18px; }
</style>
