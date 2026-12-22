<script lang="ts">
  import Button from '../design/Button.svelte'
  import Modal from '../design/Modal.svelte'
  import type { ProjectState, SearchHit } from '../../../../packages/shared'
  import { errorMessage, search } from '../store'
  import Icon from './Icon.svelte'
  import type { IconName } from './icons'
  import { orderedTiles, tileMeta } from './model'
  import { rankBy, type PaletteCommand } from './palette'

  interface Props {
    project: ProjectState
    commands: PaletteCommand[]
    onclose: () => void
    onpick: (hit: SearchHit) => void
    onreveal: (tileId: string) => void
  }

  let { project, commands, onclose, onpick, onreveal }: Props = $props()

  interface Item {
    key: string
    section: string
    icon: IconName
    title: string
    sub: string
    keys?: string[]
    revealable?: boolean
    run: (reveal: boolean) => void
  }

  let query = $state('')
  let hits = $state<SearchHit[]>([])
  let loading = $state(false)
  let error = $state<string | null>(null)
  let activeIndex = $state(0)
  let listEl = $state<HTMLDivElement | null>(null)

  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let requestSeq = 0

  const commandMode = $derived(query.trimStart().startsWith('>'))
  const text = $derived((commandMode ? query.trimStart().slice(1) : query).trim())

  const tileItems = $derived(
    orderedTiles(project.canvas.tiles).map((tile): Item => {
      const meta = tileMeta(tile, project)
      return {
        key: `tile:${tile.id}`,
        section: 'Tiles',
        icon: tile.kind,
        title: meta.label,
        sub: meta.sub,
        revealable: true,
        run: (reveal) =>
          reveal ? onreveal(tile.id) : onpick({ kind: 'tile', ref: tile.id, title: meta.label, snippet: meta.sub }),
      }
    }),
  )

  const commandItems = $derived(
    commands.map(
      (command): Item => ({
        key: `cmd:${command.id}`,
        section: 'Commands',
        icon: command.icon,
        title: command.label,
        sub: '',
        keys: command.keys,
        run: () => command.run(),
      }),
    ),
  )

  const recentItems = $derived([
    ...project.pages.slice(0, 4).map((page) =>
      hitItem({ kind: 'page', ref: page.slug, title: page.title, snippet: page.slug }, 'Pages'),
    ),
    ...project.tickets
      .filter((ticket) => ticket.status !== 'done' && ticket.status !== 'dropped')
      .slice(0, 4)
      .map((ticket) =>
        hitItem({ kind: 'ticket', ref: `#${ticket.id}`, title: ticket.title, snippet: `#${ticket.id} · ${ticket.status}` }, 'Tickets'),
      ),
  ])

  const localTileIds = $derived(new Set(project.canvas.tiles.map((tile) => tile.id)))

  const items = $derived.by((): Item[] => {
    const fields = (item: Item) => [item.title, item.sub]
    if (commandMode) return rankBy(text, commandItems, fields)
    if (!text) return [...tileItems, ...commandItems, ...recentItems]
    const remote = hits
      .filter((hit) => !(hit.kind === 'tile' && localTileIds.has(hit.ref)))
      .map((hit) => hitItem(hit, SECTION[hit.kind]))
    return [
      ...rankBy(text, tileItems, fields).slice(0, 6),
      ...rankBy(text, commandItems, fields).slice(0, 3),
      ...remote,
    ]
  })

  const active = $derived(Math.min(activeIndex, Math.max(0, items.length - 1)))
  const activeItem = $derived(items[active])

  const SECTION: Record<SearchHit['kind'], string> = {
    page: 'Pages',
    ticket: 'Tickets',
    commit: 'Commits',
    artifact: 'Artifacts',
    tile: 'Tiles',
  }

  const HIT_ICON: Record<SearchHit['kind'], IconName> = {
    page: 'page',
    ticket: 'ticket',
    commit: 'commits',
    artifact: 'artifacts',
    tile: 'fit',
  }

  function hitItem(hit: SearchHit, section: string): Item {
    return {
      key: `${hit.kind}:${hit.ref}`,
      section,
      icon: HIT_ICON[hit.kind],
      title: hit.title || hit.ref,
      sub: hit.snippet || hit.ref,
      run: () => onpick(hit),
    }
  }

  $effect(() => {
    const q = commandMode ? '' : text
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    const seq = ++requestSeq
    error = null
    activeIndex = 0
    if (!q) {
      loading = false
      hits = []
      return
    }
    loading = true
    hits = []
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      search(q)
        .then((result) => {
          if (seq !== requestSeq) return
          hits = Array.isArray(result) ? result : []
          loading = false
        })
        .catch((err: unknown) => {
          if (seq !== requestSeq) return
          hits = []
          error = errorMessage(err)
          loading = false
        })
    }, 120)
    return () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
    }
  })

  $effect(() => {
    if (listEl && active === 0) listEl.scrollTop = 0
    else listEl?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  })

  function move(delta: number): void {
    if (items.length) activeIndex = (active + delta + items.length) % items.length
  }

  function handleInputKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return
    const ctrl = event.ctrlKey && !event.metaKey && !event.altKey
    let handled = true
    if (event.key === 'ArrowDown' || (ctrl && event.key === 'n')) move(1)
    else if (event.key === 'ArrowUp' || (ctrl && event.key === 'p')) move(-1)
    else if (event.key === 'PageDown') move(5)
    else if (event.key === 'PageUp') move(-5)
    else if (event.key === 'Enter') activeItem?.run(event.shiftKey && activeItem.revealable === true)
    else if (event.key === 'Escape') onclose()
    else handled = false
    if (handled) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
</script>

<Modal label="Command palette" placement="top" {onclose}>
  <div class="palette">
    <div class="search-row">
      <span class={['search-icon', commandMode && 'cmd']} aria-hidden="true">
        {#if commandMode}<span class="cmd-glyph">&gt;</span>{:else}<Icon name="search" size={19} />{/if}
      </span>
      <input
        class="search-input"
        type="text"
        bind:value={query}
        onkeydown={handleInputKeydown}
        placeholder="Search tiles, pages, and commands"
        aria-label="Search workspace"
        aria-controls="palette-results"
        aria-activedescendant={activeItem ? `palette-item-${active}` : undefined}
        role="combobox"
        aria-expanded="true"
        autocomplete="off"
        spellcheck="false"
      />
      {#if loading}<span class="spinner" aria-label="Searching" role="status"></span>{/if}
      <Button size="compact" variant="ghost" aria-label="Close command palette" title="Close (Esc)" onclick={onclose}>
        <Icon name="close" size={17} />
      </Button>
    </div>

    <div class="results" id="palette-results" role="listbox" bind:this={listEl}>
      {#if error}
        <div class="status error" role="alert">{error}</div>
      {/if}
      {#if items.length === 0 && !loading}
        <div class="status">{text ? `Nothing matches “${text}”` : 'Nothing here yet'}</div>
      {/if}
      {#each items as item, index (item.key)}
        {#if index === 0 || items[index - 1]?.section !== item.section}
          <div class="section" role="presentation">{item.section}</div>
        {/if}
        <button
          type="button"
          id="palette-item-{index}"
          role="option"
          aria-selected={index === active}
          tabindex="-1"
          class={['row', index === active && 'active']}
          data-index={index}
          onclick={(event) => item.run(event.shiftKey && item.revealable === true)}
          onpointermove={() => {
            if (activeIndex !== index) activeIndex = index
          }}
        >
          <span class="row-icon"><Icon name={item.icon} size={17} /></span>
          <span class="row-title">{item.title}</span>
          {#if item.sub}<span class="row-sub">{item.sub}</span>{/if}
          {#if item.keys}
            <span class="row-keys">{#each item.keys as key}<kbd>{key}</kbd>{/each}</span>
          {/if}
        </button>
      {/each}
    </div>

    <div class="footer" aria-hidden="true">
      <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
      <span><kbd>↵</kbd> {activeItem?.revealable ? 'focus' : 'open'}</span>
      {#if activeItem?.revealable}<span><kbd>⇧</kbd><kbd>↵</kbd> show on canvas</span>{/if}
      <span class="footer-end"><kbd>&gt;</kbd> commands</span>
    </div>
  </div>
</Modal>

<style>
  .palette {
    width: min(620px, calc(100vw - 32px));
    max-height: min(75dvh, 570px);
    display: flex;
    flex-direction: column;
  }

  .search-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    height: 58px;
    flex: none;
    border-bottom: 1px solid var(--border);
  }

  .search-icon {
    color: var(--muted);
    display: inline-flex;
    width: 19px;
    justify-content: center;
    flex: none;
  }

  .search-icon.cmd {
    color: var(--accent);
  }

  .cmd-glyph {
    font-size: 20px;
    line-height: 1;
    margin-top: -2px;
  }

  .search-input {
    flex: 1;
    min-width: 0;
    height: 100%;
    background: transparent;
    border: 0;
    outline: none;
    color: var(--text);
    font-size: var(--fs-lg);
    caret-color: var(--accent);
  }

  .search-input::placeholder {
    color: var(--faint);
  }

  .spinner {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 1.5px solid var(--border-strong);
    border-top-color: var(--text-2);
    animation: spin 0.7s linear infinite;
    flex: none;
  }

  .results {
    overflow-y: auto;
    padding: 4px 8px 8px;
    flex: 1 1 auto;
    min-height: 48px;
    overscroll-behavior: contain;
  }

  .section {
    padding: 12px 10px 6px;
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--muted);
  }

  .status {
    padding: 22px 12px;
    text-align: center;
    font-size: var(--fs-sm);
    color: var(--muted);
  }

  .status.error {
    color: var(--danger);
  }

  .row {
    position: relative;
    width: 100%;
    height: 39px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--r-md);
    background: transparent;
    color: var(--text-2);
    text-align: left;
    font-size: var(--fs-md);
    outline: none;
  }

  .row.active {
    background: var(--accent-soft);
    color: var(--text);
  }

  .row-icon {
    display: inline-flex;
    color: var(--muted);
    flex: none;
  }

  .row.active .row-icon {
    color: var(--accent);
  }

  .row-title {
    flex: 0 1 auto;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .row-sub {
    flex: 1 1 0;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: var(--fs-sm);
    color: var(--muted);
  }

  .row-keys {
    display: inline-flex;
    gap: 3px;
    margin-left: auto;
    flex: none;
  }

  .footer {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 11px 16px;
    flex: none;
    border-top: 1px solid var(--border);
    background: var(--surface);
    font-size: var(--fs-sm);
    color: var(--muted);
  }

  .footer kbd {
    margin-right: 2px;
  }

  .footer-end {
    margin-left: auto;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (max-width: 560px) {
    .palette {
      width: calc(100vw - 20px);
      max-height: calc(100dvh - 28px);
    }

    .row-sub,
    .footer {
      display: none;
    }

    .search-row {
      gap: 6px;
      padding-inline: 12px;
    }

    .search-input {
      font-size: 14px;
    }
  }
</style>
