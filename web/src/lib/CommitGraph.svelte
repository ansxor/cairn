<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte'
  import type { CommitGraph, GraphCommit } from '../../../packages/shared'
  import { layoutCommitGraph, type GraphPath } from './commitGraph'
  import { api } from './store'
  import Icon from './canvas/Icon.svelte'
  import Button from './design/Button.svelte'
  import { errorText } from './tiles/util'

  const GRAPH_PAD = 22
  const LANE_GAP = 22
  const MAX_GRAPH_W = 260
  const LANE_TONES = 5

  let graph = $state<CommitGraph | null>(null)
  let loading = $state(true)
  let error = $state('')
  let selectedHash = $state<string | null>(null)
  let copiedKey = $state('')
  let copyError = $state('')
  let listEl = $state<HTMLDivElement | null>(null)
  let listWidth = $state(960)
  const rowHeight = $derived(listWidth <= 600 ? 58 : 42)
  let pageSkip = $state(0)
  let search = $state('')
  let detailEl = $state<HTMLElement>()
  let requestSeq = 0
  let copyTimer: ReturnType<typeof setTimeout> | null = null

  const commits = $derived<GraphCommit[]>(graph?.state === 'ok' ? graph.commits : [])
  const term = $derived(search.trim().toLowerCase())
  const matches = $derived(term ? commits.filter((commit) =>
    commit.subject.toLowerCase().includes(term) || commit.hash.includes(term)
      || commit.author.toLowerCase().includes(term) || commit.labels.some(label => label.toLowerCase().includes(term))
  ) : [])
  const matchingHashes = $derived(new Set(matches.map((commit) => commit.hash)))
  const matchIndex = $derived(matches.findIndex((commit) => commit.hash === selectedHash))
  const layout = $derived(layoutCommitGraph(commits))
  const laneCount = $derived(Math.max(1, layout.lanes))
  const graphWidth = $derived.by(() => {
    const needed = GRAPH_PAD * 2 + Math.max(0, laneCount - 1) * LANE_GAP
    const cap = Math.max(72, Math.min(MAX_GRAPH_W, Math.floor(listWidth * 0.28)))
    return Math.min(needed, cap)
  })
  const laneSpacing = $derived(laneCount > 1 ? (graphWidth - GRAPH_PAD * 2) / (laneCount - 1) : 0)
  const dotRadius = $derived(Math.max(2.4, Math.min(4.4, (laneCount > 1 ? laneSpacing : LANE_GAP) * 0.3)))
  const layoutHeight = $derived(commits.length * rowHeight)
  const selectedCommit = $derived(
    selectedHash ? (commits.find((commit) => commit.hash === selectedHash) ?? null) : null,
  )
  const visibleHashes = $derived(new Set(commits.map((commit) => commit.hash)))
  const pageLimit = $derived(graph?.limit ?? 0)
  const pageNumber = $derived(graph ? Math.floor(pageSkip / Math.max(1, graph.limit)) + 1 : 1)
  const pageRange = $derived(
    commits.length === 0 ? '0 commits' : `${pageSkip + 1}–${pageSkip + commits.length}`,
  )

  function laneX(lane: number): number {
    if (laneCount <= 1) return graphWidth / 2
    return GRAPH_PAD + lane * laneSpacing
  }

  function laneClass(lane: number): string {
    return `lane-${lane % LANE_TONES}`
  }

  function pathData(path: GraphPath): string {
    const x1 = laneX(path.from.lane)
    const y1 = path.from.y * rowHeight
    const x2 = laneX(path.to.lane)
    const y2 = path.to.y * rowHeight
    if (path.from.lane === path.to.lane) return `M ${x1} ${y1} L ${x2} ${y2}`
    const dy = y2 - y1
    return `M ${x1} ${y1} C ${x1} ${y1 + dy * 0.5} ${x2} ${y2 - dy * 0.5} ${x2} ${y2}`
  }

  function labelText(label: string): string {
    return label.startsWith('tag: ') ? label.slice(5) : label
  }

  function labelClass(label: string): string {
    if (label === 'HEAD') return 'head'
    if (label.startsWith('tag: ')) return 'tag'
    return 'branch'
  }

  function isoDate(ts: number): string | undefined {
    const date = new Date(ts)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  }

  function formatShortDate(ts: number): string {
    const date = new Date(ts)
    if (Number.isNaN(date.getTime())) return '—'
    const sameYear = date.getFullYear() === new Date().getFullYear()
    return date.toLocaleDateString(undefined, sameYear
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: '2-digit' })
  }

  function formatFullDate(ts: number): string {
    const date = new Date(ts)
    return Number.isNaN(date.getTime()) ? 'Unknown date' : date.toLocaleString()
  }

  async function loadGraph(skip: number = pageSkip): Promise<void> {
    const seq = ++requestSeq
    loading = true
    error = ''
    try {
      const query = skip > 0 ? `?skip=${skip}` : ''
      const result = await api<CommitGraph>(`/api/graph${query}`)
      if (seq !== requestSeq) return
      const pageChanged = result.skip !== pageSkip
      graph = result
      pageSkip = result.skip
      if (pageChanged && listEl) listEl.scrollTop = 0
      if (selectedHash && !result.commits.some((commit) => commit.hash === selectedHash)) {
        selectedHash = null
      }
    } catch (err) {
      if (seq !== requestSeq) return
      error = errorText(err)
    } finally {
      if (seq === requestSeq) loading = false
    }
  }

  function changePage(skip: number): void {
    if (loading || skip < 0) return
    void loadGraph(skip)
  }

  function jumpMatch(direction: number): void {
    if (!matches.length) return
    const current = matchIndex < 0 && direction < 0 ? 0 : matchIndex
    const target = matches[(current + matches.length + direction) % matches.length]
    if (target) selectCommit(target.hash, true)
  }

  function navigateRows(event: KeyboardEvent, index: number): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const offset = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!offset) return
    event.preventDefault()
    const target = commits[index + offset]
    if (!target) return
    listEl?.querySelector<HTMLElement>(`[data-hash="${target.hash}"]`)?.focus()
    if (selectedHash) selectCommit(target.hash)
  }

  function closeDetails(): void {
    listEl?.querySelector<HTMLElement>(`[data-hash="${selectedHash}"]`)?.focus()
    selectedHash = null
  }

  async function selectCommit(hash: string, reveal = false): Promise<void> {
    const opening = !selectedHash
    selectedHash = hash
    if (detailEl) detailEl.scrollTop = 0
    copiedKey = ''
    copyError = ''
    if (!opening && !reveal) return
    await tick()
    const row = listEl?.querySelector<HTMLElement>(`[data-hash="${hash}"]`)
    if (!row) return
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    row.scrollIntoView({ block: reveal ? 'center' : 'nearest', behavior: reduce || !reveal ? 'auto' : 'smooth' })
  }

  async function copyValue(value: string, key: string): Promise<void> {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard is unavailable')
      await navigator.clipboard.writeText(value)
      copiedKey = key
      copyError = ''
    } catch (err) {
      copiedKey = ''
      copyError = errorText(err) || 'Copy failed'
    }
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedKey = ''
      copyError = ''
      copyTimer = null
    }, 1800)
  }

  $effect(() => {
    const el = listEl
    if (!el) return
    listWidth = el.clientWidth || listWidth
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      listWidth = el.clientWidth || listWidth
    })
    observer.observe(el)
    return () => observer.disconnect()
  })

  onMount(() => {
    void loadGraph()
  })

  onDestroy(() => {
    if (copyTimer) clearTimeout(copyTimer)
  })
</script>

<div class="commit-graph">
  <header class="cg-head">
    <div class="title-wrap">
      <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="4.5" cy="3.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.2" />
        <circle cx="4.5" cy="12.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.2" />
        <circle cx="11.5" cy="6" r="1.6" fill="none" stroke="currentColor" stroke-width="1.2" />
        <path d="M4.5 5.1v5.8M11.5 7.6c0 2.4-7 1.8-7 2.9" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
      </svg>
      <h2 class="title">Commit graph</h2>
    </div>
    {#if commits.length}
      <div class="search-field">
        <Icon name="search" size={17} />
        <input type="search" aria-label="Find commits on this page" placeholder="Find on this page…" autocomplete="off"
          bind:value={search}
          onkeydown={(event) => {
            if (event.key === 'Enter') jumpMatch(event.shiftKey ? -1 : 1)
          }}
        />
        {#if term}
          <span class="match-count" aria-live="polite">
            {#if matchIndex !== -1}{matchIndex + 1} / {matches.length}{:else}{matches.length} {matches.length === 1 ? 'match' : 'matches'}{/if}
          </span>
          <button type="button" disabled={!matches.length} title="Previous match (Shift+Enter)" aria-label="Previous match" onclick={() => jumpMatch(-1)}><Icon name="expand" /></button>
          <button type="button" disabled={!matches.length} title="Next match (Enter)" aria-label="Next match" onclick={() => jumpMatch(1)}><Icon name="collapse" /></button>
        {/if}
      </div>
    {/if}
    <Button class="refresh-btn" disabled={loading} onclick={() => void loadGraph()}>
      <Icon name="refresh" class={loading ? 'spinning' : ''} />
      {loading ? (graph ? 'Refreshing…' : 'Loading…') : 'Refresh'}
    </Button>
  </header>

  {#if error && graph !== null}
    <div class="banner" role="alert">
      <span>{error}</span>
      <button type="button" onclick={() => void loadGraph()}>Retry</button>
    </div>
  {/if}

  {#if graph === null && loading}
    <div class="state" role="status" aria-live="polite">
      <span class="spinner" aria-hidden="true"></span>
      <p>Loading commit history…</p>
    </div>
  {:else if graph === null}
    <div class="state" role="alert">
      <svg class="state-icon" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.2" />
        <path d="M8 4.8v3.6M8 11.2h.01" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
      </svg>
      <h3>Couldn't load commit history</h3>
      <p>{error || 'The graph request failed.'}</p>
      <Button class="refresh-btn" onclick={() => void loadGraph()}>Retry</Button>
    </div>
  {:else if graph.state === 'not-git'}
    <div class="state">
      <svg class="state-icon" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="4.5" cy="3.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.2" />
        <circle cx="4.5" cy="12.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.2" />
        <path d="M4.5 5.1v5.8" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
      </svg>
      <h3>Not a Git repository</h3>
      <p>This project does not have a local <code>.git</code> directory at its root, so there is no commit history to graph.</p>
    </div>
  {:else if graph.state === 'unavailable'}
    <div class="state">
      <h3>Git is unavailable</h3>
      <p>Install <code>git</code> on your PATH, then refresh to load the commit graph.</p>
      <Button class="refresh-btn" disabled={loading} onclick={() => void loadGraph()}>Refresh</Button>
    </div>
  {:else if graph.state === 'empty' || (commits.length === 0 && pageSkip === 0)}
    <div class="state">
      <svg class="state-icon" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2.5 2.5" />
      </svg>
      <h3>No commits yet</h3>
      <p>This repository has no commits on any branch yet. Create an initial commit, then refresh.</p>
      <Button class="refresh-btn" disabled={loading} onclick={() => void loadGraph()}>Refresh</Button>
    </div>
  {:else}
    <div class="cg-body">
      <div class="list-pane">
        <div class="list-scroll" bind:this={listEl} style:--graph-width={`${graphWidth}px`}>
          {#if commits.length === 0}
            <div class="page-empty">No commits on this page.</div>
          {:else}
            <div class="list-head">
              <span class="graph-spacer"></span>
              <div class="cols">
                <span>Commit</span>
                <span class="hash-col">Hash</span>
                <span class="author-col">Author</span>
                <span class="date-col">Date</span>
              </div>
            </div>

            <div class="graph-grid">
              <div class="graph-col" style={`width: ${graphWidth}px; height: ${layoutHeight}px`}>
              <svg
                class="lanes"
                width={graphWidth}
                height={layoutHeight}
                viewBox="0 0 {graphWidth} {layoutHeight}"
                aria-hidden="true"
              >
                {#each layout.paths as path}
                  <path class="lane-path {laneClass(path.lane)} {path.kind}" d={pathData(path)} />
                {/each}
                {#each layout.nodes as node, row (node.hash)}
                  {#if selectedHash === node.hash}
                    <circle
                      class="dot-ring"
                      cx={laneX(node.lane)}
                      cy={(row + 0.5) * rowHeight}
                      r={dotRadius + 3}
                    />
                  {/if}
                  <circle
                    class="dot {laneClass(node.lane)}{(commits[row]?.parents.length ?? 0) > 1 ? ' merge' : ''}"
                    cx={laneX(node.lane)}
                    cy={(row + 0.5) * rowHeight}
                    r={dotRadius}
                  />
                {/each}
                </svg>
              </div>

              <div class="rows">
              {#each commits as commit, index (commit.hash)}
                <button
                  type="button"
                  class={['commit-row', selectedHash === commit.hash && 'selected', matchingHashes.has(commit.hash) && 'match']}
                  data-hash={commit.hash}
                  aria-current={selectedHash === commit.hash ? 'true' : undefined}
                  style:height={`${rowHeight}px`}
                  onclick={() => selectCommit(commit.hash)}
                  onkeydown={(event) => navigateRows(event, index)}
                >
                  <span class="commit-main">
                    {#if commit.labels.length > 0}
                      <span class="labels">
                        {#each commit.labels as label (label)}
                          <span class="label {labelClass(label)}" title={label}>
                            {#if labelClass(label) === 'branch'}
                              <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                                <circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="4.5" r="1.8"/>
                                <path d="M4 5.3v5.4M12 6.3c0 4-8 1-8 5" />
                              </svg>
                            {/if}
                            <span>{labelText(label)}</span>
                          </span>
                        {/each}
                      </span>
                    {/if}
                    <span class="subject" title={commit.subject}>{commit.subject || '—'}</span>
                  </span>
                  <span class="hash-col mono" title={commit.hash}>{commit.short}</span>
                  <span class="author-col" title={commit.author}>{commit.author || '—'}</span>
                  <time
                    class="date-col mono"
                    datetime={isoDate(commit.date)}
                    title={formatFullDate(commit.date)}
                  >{formatShortDate(commit.date)}</time>
                </button>
                {/each}
              </div>
            </div>
          {/if}
        </div>
        <div class="pager" aria-label="Commit pages">
          <span class="page-counter" title="Commit range on this page" aria-live="polite">{pageRange}{commits.length ? ' commits' : ''}</span>
          <button
            type="button"
            class="pager-btn"
            disabled={loading || pageSkip === 0}
            onclick={() => changePage(Math.max(0, pageSkip - pageLimit))}
          ><Icon name="collapse" class="prev" />Newer</button>
          <span class="page-number">Page {pageNumber}</span>
          <button
            type="button"
            class="pager-btn"
            disabled={loading || !graph.hasOlder}
            onclick={() => changePage(pageSkip + pageLimit)}
          >Older<Icon name="collapse" class="next" /></button>
        </div>
      </div>

      {#if selectedCommit}
        <aside class="detail" aria-label="Commit details" bind:this={detailEl}>
          <div class="detail-head">
            <span class="detail-kicker">Commit {selectedCommit.short}</span>
            <button
              type="button"
              class="close-btn"
              aria-label="Close commit details"
              onclick={closeDetails}
            ><Icon name="close" size={17} /></button>
          </div>
          <h3 class="detail-subject">{selectedCommit.subject || '—'}</h3>
          {#if selectedCommit.labels.length > 0}
            <div class="detail-labels">
              {#each selectedCommit.labels as label (label)}
                <span class="label {labelClass(label)}" title={label}>{labelText(label)}</span>
              {/each}
            </div>
          {/if}
          <dl class="detail-fields">
            <div class="detail-field">
              <dt>Hash</dt>
              <dd class="hash-line">
                <code>{selectedCommit.hash}</code>
                <button
                  type="button"
                  class="copy-btn"
                  onclick={() => void copyValue(selectedCommit.hash, 'commit')}
                  aria-label="Copy full commit hash"
                >{copiedKey === 'commit' ? 'Copied' : 'Copy'}</button>
              </dd>
            </div>
            <div class="detail-field">
              <dt>Author</dt>
              <dd>{selectedCommit.author || '—'}</dd>
            </div>
            <div class="detail-field">
              <dt>Date</dt>
              <dd>{formatFullDate(selectedCommit.date)}</dd>
            </div>
            <div class="detail-field">
              <dt>Parents</dt>
              <dd>
                {#if selectedCommit.parents.length === 0}
                  <span class="muted">None (root commit)</span>
                {:else}
                  <ul class="parents">
                    {#each selectedCommit.parents as parent (parent)}
                      <li class="parent-item">
                        {#if visibleHashes.has(parent)}
                          <button
                            type="button"
                            class="parent-link mono"
                            title={`Show ${parent}`}
                            onclick={() => selectCommit(parent, true)}
                          >{parent.slice(0, 12)}…</button>
                        {:else}
                          <span class="parent-missing mono" title={parent}>{parent.slice(0, 12)}…</span>
                          <span class="parent-note">outside view</span>
                        {/if}
                        <button
                          type="button"
                          class="copy-btn"
                          onclick={() => void copyValue(parent, `parent:${parent}`)}
                          aria-label={`Copy parent hash ${parent.slice(0, 7)}`}
                        >{copiedKey === `parent:${parent}` ? 'Copied' : 'Copy'}</button>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </dd>
            </div>
          </dl>
          <p class="copy-status" role="status" aria-live="polite">{copyError}</p>
        </aside>
      {/if}
    </div>
  {/if}
</div>

<style>
  .commit-graph {
    flex: 1;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--surface);
    color: var(--text);
    container: graph / inline-size;
  }

  .cg-head {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 15px 20px;
    border-bottom: 1px solid var(--border);
  }

  .title-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    margin-right: auto;
  }

  .icon {
    width: 21px;
    height: 21px;
    color: var(--text-2);
    flex: none;
  }

  .title {
    margin: 0;
    font-size: 20px;
    font-weight: 650;
    letter-spacing: -.035em;
    white-space: nowrap;
  }

  .search-field {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
    min-width: 0;
    flex: 0 1 360px;
    padding: 0 7px 0 10px;
    height: 34px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    transition: box-shadow var(--dur-fast), border-color var(--dur-fast);
  }

  .search-field:focus-within {
    color: var(--accent);
    border-color: var(--accent-line);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }

  .search-field input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: none;
    outline: none;
    background: transparent;
    color: var(--text);
  }

  .search-field input::placeholder { color: var(--muted); }
  .search-field button {
    display: grid;
    place-items: center;
    width: 25px;
    height: 25px;
    color: var(--text-2);
    background: transparent;
    border: none;
    padding: 0;
    border-radius: var(--r-xs);
  }

  .search-field button:hover:enabled { background: var(--hover); }
  .search-field button:disabled { opacity: .4; }
  .match-count { color: var(--muted); font-size: var(--fs-sm); font-variant-numeric: tabular-nums; }

  .cg-head :global(.spinning) {
    animation: spin 0.8s linear infinite;
  }

  .banner {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 6px 14px;
    border-bottom: 1px solid color-mix(in oklab, var(--danger) 35%, transparent);
    background: var(--danger-soft);
    color: var(--danger);
    font-size: var(--fs-sm);
  }

  .banner button {
    flex: none;
    padding: 2px 8px;
    border: 1px solid color-mix(in oklab, var(--danger) 40%, transparent);
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--danger);
    font-size: var(--fs-xs);
  }

  .cg-body {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
  }

  .list-pane {
    container: commits / inline-size;
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--surface);
  }

  .list-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    scroll-padding-top: 36px;
    overscroll-behavior: contain;
  }

  .list-head {
    position: sticky;
    top: 0;
    z-index: 3;
    display: flex;
    align-items: stretch;
    height: 36px;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
  }

  .graph-spacer {
    flex: none;
    width: var(--graph-width);
  }

  .list-head .cols,
  .commit-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 94px clamp(130px, 16cqw, 235px) 90px;
    column-gap: 18px;
    align-items: center;
  }

  .list-head .cols {
    flex: 1;
    min-width: 0;
    padding: 0 22px 0 8px;
    color: var(--muted);
    font-size: var(--fs-sm);
    font-weight: 550;
  }

  .list-head .date-col {
    text-align: right;
  }

  .graph-grid { position: relative; }

  .graph-col {
    position: absolute;
    z-index: 2;
    pointer-events: none;
  }

  .lanes {
    display: block;
  }

  .lane-0 {
    --lane-color: var(--info);
  }

  .lane-1 {
    --lane-color: var(--ok);
  }

  .lane-2 {
    --lane-color: var(--warn);
  }

  .lane-3 {
    --lane-color: var(--accent);
  }

  .lane-4 {
    --lane-color: var(--muted);
  }

  .lane-path {
    fill: none;
    stroke: var(--lane-color);
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.88;
  }

  .lane-path.dangling {
    stroke-dasharray: 2.5 3;
    opacity: 0.65;
  }

  .dot {
    fill: var(--lane-color);
    stroke: var(--surface);
    stroke-width: 2;
  }

  .dot.merge {
    fill: var(--surface);
    stroke: var(--lane-color);
    stroke-width: 2;
  }

  .dot-ring {
    fill: none;
    stroke: var(--accent);
    stroke-width: 1.5;
  }

  .page-empty {
    padding: 36px 20px;
    color: var(--muted);
    font-size: var(--fs-sm);
    text-align: center;
  }

  .pager {
    flex: none;
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 12px;
    padding: 9px 20px;
    border-top: 1px solid var(--border);
    color: var(--text-2);
    font-variant-numeric: tabular-nums;
    font-size: var(--fs-sm);
  }

  .pager-btn, .copy-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text-2);
    font-weight: 540;
    white-space: nowrap;
    border-radius: var(--r-md);
    height: 31px;
    padding: 0 9px;
  }

  .pager-btn:hover:enabled, .copy-btn:hover { background: var(--hover); color: var(--text); }
  .pager-btn:disabled { opacity: .45; }
  .pager-btn :global(.prev) { transform: rotate(90deg); }
  .pager-btn :global(.next) { transform: rotate(-90deg); }
  .page-number { color: var(--muted); }
  .page-counter { margin-right: auto; }

  .commit-row {
    width: 100%;
    padding: 0 22px 0 calc(var(--graph-width) + 8px);
    border: 0;
    border-bottom: 1px solid var(--border-faint);
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    position: relative;
    transition: background var(--dur-fast) var(--ease-out);
  }

  .commit-row:hover {
    background: var(--hover);
  }

  .commit-row.match {
    background: var(--warn-soft);
    box-shadow: inset 3px 0 var(--warn);
  }

  .commit-row.selected {
    background: var(--accent-soft);
  }

  .commit-row.selected::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    width: 2px;
    background: var(--accent);
  }

  .commit-row:focus-visible {
    outline: 1.5px solid var(--accent);
    outline-offset: -1.5px;
    z-index: 1;
  }

  .commit-main {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
  }

  .labels {
    flex: 0 1 auto;
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    max-width: 58%;
    overflow: hidden;
  }

  .label {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    min-width: 0;
    max-width: 180px;
    padding: 2px 6px;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: var(--info-soft);
    color: var(--info);
    font-size: var(--fs-xs);
    font-weight: 590;
    line-height: 1.4;
    white-space: nowrap;
  }

  .label span { overflow: hidden; text-overflow: ellipsis; }
  .label svg { flex: none; }
  .detail .label { max-width: 100%; overflow-wrap: anywhere; white-space: normal; }
  .label.head {
    background: var(--text);
    color: var(--surface);
    flex: none;
  }

  .label.tag {
    border-color: color-mix(in oklab, var(--warn) 35%, transparent);
    background: var(--warn-soft);
    color: var(--warn);
  }

  .subject {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text);
    font-weight: 490;
    font-size: var(--fs-md);
  }

  .commit-row.selected .subject {
    color: var(--text-bright);
  }

  .commit-row .hash-col {
    font-family: var(--mono);
    font-size: var(--fs-sm);
    color: var(--info);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .commit-row .author-col {
    font-size: var(--fs-sm);
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .date-col {
    font-size: var(--fs-sm);
    color: var(--muted);
    white-space: nowrap;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .detail {
    flex: none;
    width: clamp(350px, 33vw, 490px);
    padding: 16px 20px 24px;
    border-left: 1px solid var(--border);
    background: var(--surface);
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .detail > * { flex: none; }
  .detail-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .detail-kicker {
    color: var(--muted);
    font: 550 var(--fs-sm) var(--mono);
  }

  .close-btn {
    width: 32px;
    height: 32px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--muted);
    font-size: 16px;
    line-height: 1;
  }

  .close-btn:hover {
    border-color: var(--border);
    background: var(--hover);
    color: var(--text);
  }

  .detail-subject {
    margin: 0;
    color: var(--text-bright);
    font-size: 18px;
    letter-spacing: -.025em;
    font-weight: 640;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }

  .detail-labels {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }

  .detail-fields {
    border-top: 1px solid var(--border);
    padding-top: 18px;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .detail-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }

  .detail-field dt {
    color: var(--text);
    font-size: var(--fs-md);
    font-weight: 620;
  }

  .detail-field dd {
    margin: 0;
    min-width: 0;
    color: var(--text-2);
    overflow-wrap: anywhere;
    font-size: var(--fs-md);
  }

  .hash-line {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }

  .hash-line code {
    min-width: 0;
    color: var(--text);
    font-family: var(--mono);
    font-size: var(--fs-xs);
    line-height: 1.5;
    overflow-wrap: anywhere;
    word-break: break-all;
  }

  .copy-btn {
    flex: none;
    padding: 0 8px;
    height: 29px;
    font-size: var(--fs-sm);
  }

  .parents {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .parent-item {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .parent-link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--info);
    font-size: var(--fs-xs);
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .parent-link:hover {
    color: var(--text-bright);
  }

  .parent-missing {
    color: var(--muted);
    font-size: var(--fs-xs);
  }

  .parent-note {
    color: var(--faint);
    font-size: var(--fs-2xs);
  }

  .parent-item .copy-btn {
    margin-left: auto;
  }

  .copy-status {
    margin: 0;
    min-height: 16px;
    color: var(--danger);
    font-size: var(--fs-2xs);
  }

  .muted {
    color: var(--muted);
  }

  .state {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 32px 20px;
    background: var(--surface);
    color: var(--muted);
    text-align: center;
  }

  .state-icon {
    width: 34px;
    height: 34px;
    color: var(--faint);
  }

  .state h3 {
    margin: 0;
    color: var(--text);
    font-size: var(--fs-lg);
    font-weight: 600;
  }

  .state p {
    margin: 0;
    max-width: 440px;
    color: var(--muted);
    font-size: var(--fs-sm);
    line-height: 1.5;
  }

  .state code {
    padding: 1px 4px;
    border: 1px solid var(--border);
    border-radius: var(--r-xs);
    background: var(--surface-sunken);
    color: var(--text-2);
    font-family: var(--mono);
    font-size: var(--fs-xs);
  }

  .spinner {
    width: 18px;
    height: 18px;
    border: 2px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @container commits (max-width: 860px) {
    .list-head .cols, .commit-row { grid-template-columns: minmax(0, 1fr) 88px 86px; column-gap: 10px; }
    .author-col { display: none; }
  }

  @container graph (max-width: 860px) {
    .cg-body { flex-direction: column; }
    .detail {
      width: 100%;
      max-height: 47%;
      border-left: 0;
      border-top: 1px solid var(--border);
      padding: 10px 16px 18px;
      gap: 10px;
    }
    .detail-subject { font-size: 16px; }
    .detail-fields { padding-top: 12px; gap: 12px; }
    .cg-head { padding: 12px 14px; flex-wrap: wrap; gap: 10px; }
    .search-field { order: 1; flex: 1 1 100%; }
  }

  @container commits (max-width: 600px) {
    .list-head, .page-number { display: none; }
    .list-scroll { scroll-padding-top: 0; }
    .commit-row {
      grid-template-columns: auto minmax(0, 1fr) auto;
      grid-template-rows: 23px 16px;
      align-content: center;
      gap: 3px 11px;
      padding-right: 14px;
    }
    .commit-main { grid-column: 1 / -1; }
    .labels { max-width: 40%; }
    .labels:has(.head) .branch { display: none; }
    .commit-row .hash-col, .commit-row .author-col, .commit-row .date-col { display: block; font-size: var(--fs-xs); }
    .commit-row .author-col { color: var(--muted); }
    .pager { padding-inline: 12px; gap: 7px; }
    .pager-btn { padding: 0 7px; }
  }

  @container commits (max-width: 360px) {
    .pager-btn :global(.icon) { display: none; }
  }
</style>
