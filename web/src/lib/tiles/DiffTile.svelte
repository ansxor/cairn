<script lang="ts">
  import type { CheckResult, Diff, Tile } from '../../../../packages/shared'
  import { state as projectState, api, openRef, refresh } from '../store'
  import { buildDiffBlocks, fileStatusLetter } from './diff'
  import { errorText } from './util'

  interface Props {
    tile: Tile
    focused?: boolean
    zoom?: number
  }

  let { tile, focused = false }: Props = $props()

  const ACTION_LABELS: Record<string, string> = {
    check: 'Check',
    merge: 'Merge',
    'cherry-pick': 'Cherry-pick',
    rebase: 'Rebase',
    discard: 'Discard',
  }

  let diff = $state<Diff | null>(null)
  let loading = $state(false)
  let error = $state('')
  let expanded = $state<Record<string, boolean>>({})
  let busy = $state(false)
  let actionName = $state('')
  let actionError = $state('')
  let actionResult = $state<{ action: string; ok: boolean; output: string } | null>(null)

  const counters = { diff: 0 }
  const ui = { slug: '' }

  const workstream = $derived($projectState?.workstreams.find((ws) => ws.id === tile.target_ref) ?? null)
  const stats = $derived.by(() => {
    if (!diff) return { files: 0, additions: 0, deletions: 0 }
    let additions = 0
    let deletions = 0
    for (const file of diff.files) {
      additions += file.additions ?? 0
      deletions += file.deletions ?? 0
    }
    return { files: diff.files.length, additions, deletions }
  })

  function statusTone(status: string): string {
    const letter = fileStatusLetter(status)
    if (letter === 'A') return 'add'
    if (letter === 'D') return 'del'
    if (letter === 'R') return 'ren'
    if (letter === 'M') return 'mod'
    return 'other'
  }

  async function loadDiff(id: string): Promise<void> {
    const seq = ++counters.diff
    loading = true
    try {
      const result = await api<Diff>(`/api/workstreams/${encodeURIComponent(id)}/diff`)
      if (seq !== counters.diff || tile.target_ref !== id) return
      diff = result
      error = ''
    } catch (err) {
      if (seq === counters.diff && tile.target_ref === id) error = errorText(err)
    } finally {
      if (seq === counters.diff) loading = false
    }
  }

  $effect(() => {
    const slug = tile.target_ref
    const stateRef = $projectState
    if (ui.slug !== slug) {
      ui.slug = slug
      diff = null
      error = ''
      expanded = {}
      actionResult = null
      actionError = ''
      loading = !!slug
    }
    if (!slug) {
      loading = false
      return
    }
    void stateRef
    void loadDiff(slug)
  })

  function isExpanded(path: string): boolean {
    return expanded[path] ?? (diff?.files.length ?? 0) <= 2
  }

  function toggleFile(path: string): void {
    expanded[path] = !isExpanded(path)
  }

  async function runAction(action: string): Promise<void> {
    const id = tile.target_ref
    if (!id || busy) return
    busy = true
    actionName = action
    actionError = ''
    actionResult = null
    try {
      const result = await api<CheckResult>(`/api/workstreams/${encodeURIComponent(id)}/${action}`, 'POST')
      actionResult = {
        action,
        ok: Boolean(result?.ok),
        output: typeof result?.output === 'string' ? result.output : '',
      }
      if (action !== 'check') await refresh()
      await loadDiff(id)
    } catch (err) {
      actionError = errorText(err)
    } finally {
      busy = false
      actionName = ''
    }
  }

  function requestAction(action: string): void {
    if (busy) return
    if (action === 'discard') {
      if (!window.confirm('Discard all changes in this workstream? This cannot be undone.')) return
    }
    void runAction(action)
  }
</script>

<div class="diff-tile {focused ? 'is-focused' : ''}" data-workstream={tile.target_ref}>
  <header class="tile-head">
    <div class="title-wrap">
      <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4 2.5v11M12 2.5v11M4 8h8" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
        <circle cx="4" cy="2.8" r="1.2" fill="currentColor" />
        <circle cx="12" cy="13.2" r="1.2" fill="currentColor" />
      </svg>
      <span class="ws-name" title={tile.target_ref}>{workstream?.name ?? (tile.target_ref || 'Diff')}</span>
      {#if workstream}
        <span class="badge status-{workstream.status}">{workstream.status}</span>
        {#if workstream.ticket_id !== null}
          <button
            type="button"
            class="ref-chip"
            data-ref={'#' + workstream.ticket_id}
            title={`Open ticket #${workstream.ticket_id}`}
            onclick={() => openRef('#' + workstream.ticket_id)}
          >#{workstream.ticket_id}</button>
        {/if}
      {/if}
    </div>
    <div class="meta-row">
      {#if workstream}<span class="mono muted" title="Branch">{workstream.branch}</span>{/if}
      {#if diff}
        <span class="stat" title={`Ahead ${diff.ahead}, behind ${diff.behind}`}>↑{diff.ahead} ↓{diff.behind}</span>
        <span class="stat add">+{stats.additions}</span>
        <span class="stat del">−{stats.deletions}</span>
        <span class="muted">{stats.files} {stats.files === 1 ? 'file' : 'files'}</span>
      {:else if loading}
        <span class="muted" role="status">Loading diff…</span>
      {/if}
      {#if loading && diff}
        <span class="muted" role="status">Refreshing…</span>
      {/if}
    </div>
  </header>

  {#if tile.target_ref}
    <div class="action-bar">
      <button type="button" class="btn" disabled={busy} onclick={() => void loadDiff(tile.target_ref)}>Refresh</button>
      <button type="button" class="btn primary" disabled={busy} onclick={() => requestAction('check')}>
        {actionName === 'check' ? 'Checking…' : 'Check'}
      </button>
      <button type="button" class="btn" disabled={busy} onclick={() => requestAction('merge')}>
        {actionName === 'merge' ? 'Merging…' : 'Merge'}
      </button>
      <button type="button" class="btn" disabled={busy} onclick={() => requestAction('cherry-pick')}>
        {actionName === 'cherry-pick' ? 'Cherry-picking…' : 'Cherry-pick'}
      </button>
      <button type="button" class="btn" disabled={busy} onclick={() => requestAction('rebase')}>
        {actionName === 'rebase' ? 'Rebasing…' : 'Rebase'}
      </button>
      <button type="button" class="btn danger" disabled={busy} onclick={() => requestAction('discard')}>
        {actionName === 'discard' ? 'Discarding…' : 'Discard'}
      </button>
    </div>
  {/if}

  {#if actionError}
    <div class="banner error" role="alert">
      <span>{actionError}</span>
      <button type="button" class="btn subtler" onclick={() => (actionError = '')}>Dismiss</button>
    </div>
  {/if}

  {#if actionResult}
    <div class="action-result {actionResult.ok ? 'ok' : ''}" role="status">
      <div class="result-head">
        <span class="result-title {actionResult.ok ? 'ok' : ''}">
          {ACTION_LABELS[actionResult.action] ?? actionResult.action}: {actionResult.ok ? 'passed' : 'failed'}
        </span>
        <button type="button" class="btn subtler" onclick={() => (actionResult = null)}>Dismiss</button>
      </div>
      {#if actionResult.output}
        <pre class="result-output">{actionResult.output}</pre>
      {:else}
        <div class="muted">No output.</div>
      {/if}
    </div>
  {/if}

  <div class="diff-scroll">
    {#if !tile.target_ref}
      <div class="state-center">No workstream attached to this diff tile.</div>
    {:else if !diff && loading}
      <div class="state-center">Loading diff…</div>
    {:else if !diff && error}
      <div class="state-center error" role="alert">
        <p>{error}</p>
        <button type="button" class="btn" onclick={() => void loadDiff(tile.target_ref)}>Retry</button>
      </div>
    {:else if diff}
      {#if error}
        <div class="banner error" role="alert">
          <span>{error}</span>
          <button type="button" class="btn subtler" onclick={() => (error = '')}>Dismiss</button>
        </div>
      {/if}
      {#if diff.files.length === 0}
        <div class="state-center">No changes relative to the base revision.</div>
      {:else}
        {#each diff.files as file (file.path)}
          <section class="file-card">
            <button
              type="button"
              class="file-head"
              aria-expanded={isExpanded(file.path)}
              onclick={() => toggleFile(file.path)}
            >
              <span class="chevron {isExpanded(file.path) ? 'open' : ''}" aria-hidden="true">▸</span>
              <span class="status-letter tone-{statusTone(file.status)}" title={file.status}>{fileStatusLetter(file.status)}</span>
              <span class="file-path" title={file.path}>{file.path}</span>
              <span class="file-stats">
                <span class="add">+{file.additions}</span>
                <span class="del">−{file.deletions}</span>
              </span>
            </button>
            {#if isExpanded(file.path)}
              <div class="file-body">
                {#if file.hunks.length === 0}
                  <div class="no-hunks muted">No textual diff available.</div>
                {:else}
                  {#each buildDiffBlocks(file.hunks) as block, blockIndex (blockIndex)}
                    <div class="hunk">
                      {#if block.header}<div class="hunk-header">{block.header}</div>{/if}
                      <div class="side-grid">
                        {#each block.rows as row, rowIndex (rowIndex)}
                          <div class="side-row kind-{row.kind}">
                            <div class="side left {!row.left ? 'empty' : ''}">
                              {#if row.left}
                                <span class="ln">{row.left.num}</span>
                                <span class="code">{row.left.text}</span>
                              {:else}
                                <span class="ln"></span>
                                <span class="code"></span>
                              {/if}
                            </div>
                            <div class="side right {!row.right ? 'empty' : ''}">
                              {#if row.right}
                                <span class="ln">{row.right.num}</span>
                                <span class="code">{row.right.text}</span>
                              {:else}
                                <span class="ln"></span>
                                <span class="code"></span>
                              {/if}
                            </div>
                          </div>
                        {/each}
                      </div>
                    </div>
                  {/each}
                {/if}
              </div>
            {/if}
          </section>
        {/each}
      {/if}
    {:else}
      <div class="state-center">No diff loaded.</div>
    {/if}
  </div>
</div>

<style>
  .diff-tile {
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
    flex-wrap: wrap;
  }

  .title-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1 1 160px;
  }

  .icon {
    width: 14px;
    height: 14px;
    color: var(--text-2);
    flex: none;
  }

  .ws-name {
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
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 1px 6px;
    background: var(--bg);
    white-space: nowrap;
  }

  .badge.status-active {
    color: var(--accent);
    border-color: color-mix(in oklab, var(--accent) 35%, transparent);
  }

  .badge.status-ready {
    color: var(--info);
    border-color: color-mix(in oklab, var(--info) 40%, transparent);
  }

  .badge.status-merged {
    color: var(--ok);
  }

  .badge.status-archived {
    color: var(--muted);
  }

  .meta-row {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
    font-size: 11px;
    flex: none;
  }

  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }

  .muted {
    color: var(--muted);
  }

  .stat {
    font-variant-numeric: tabular-nums;
    color: var(--muted);
    font-size: 11px;
  }

  .stat.add,
  .add {
    color: var(--ok);
  }

  .stat.del,
  .del {
    color: var(--danger);
  }

  .ref-chip {
    display: inline-flex;
    align-items: center;
    padding: 0 5px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--surface-2);
    color: var(--text-2);
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }

  .ref-chip:hover {
    border-color: var(--border-strong);
    background: var(--hover);
  }

  .action-bar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    background: var(--surface-sunken);
    overflow-x: auto;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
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
  .ref-chip:focus-visible,
  .file-head:focus-visible {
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

  .btn.danger {
    color: var(--danger);
    border-color: color-mix(in oklab, var(--danger) 40%, transparent);
    background: color-mix(in oklab, var(--danger) 8%, transparent);
  }

  .btn.danger:hover:not(:disabled) {
    border-color: var(--danger);
    background: color-mix(in oklab, var(--danger) 16%, transparent);
  }

  .btn.subtler {
    background: transparent;
    padding: 2px 8px;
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

  .action-result {
    flex: none;
    border-bottom: 1px solid var(--border);
    background: var(--surface-raised);
    padding: 7px 10px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    max-height: 34%;
    overflow: auto;
  }

  .action-result.ok {
    border-bottom-color: color-mix(in oklab, var(--ok) 35%, transparent);
  }

  .result-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .result-title {
    font-size: 12px;
    font-weight: 650;
    color: var(--danger);
  }

  .result-title.ok {
    color: var(--ok);
  }

  .result-output {
    margin: 0;
    padding: 7px 8px;
    border-radius: 5px;
    background: var(--surface-sunken);
    border: 1px solid var(--border);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--text-2);
  }

  .diff-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 8px 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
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

  .state-center.error {
    color: var(--danger);
  }

  .state-center p {
    margin: 0;
    max-width: 460px;
  }

  .file-card {
    flex: none;
    border: 1px solid var(--border);
    border-radius: 7px;
    background: var(--surface-raised);
    overflow: hidden;
  }

  .file-head {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    padding: 6px 9px;
    border: 0;
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    text-align: left;
  }

  .file-head:hover {
    background: var(--surface-3);
  }

  .chevron {
    display: inline-block;
    color: var(--muted);
    font-size: 11px;
    transition: transform 0.12s ease;
    flex: none;
  }

  .chevron.open {
    transform: rotate(90deg);
  }

  .status-letter {
    flex: none;
    width: 17px;
    height: 17px;
    border-radius: 4px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 10px;
    font-weight: 700;
    border: 1px solid var(--border);
    background: var(--bg);
  }

  .tone-add {
    color: var(--ok);
    border-color: color-mix(in oklab, var(--ok) 40%, transparent);
  }

  .tone-del {
    color: var(--danger);
    border-color: color-mix(in oklab, var(--danger) 40%, transparent);
  }

  .tone-mod {
    color: var(--warn);
    border-color: color-mix(in oklab, var(--warn) 40%, transparent);
  }

  .tone-ren {
    color: var(--info);
    border-color: color-mix(in oklab, var(--info) 40%, transparent);
  }

  .tone-other {
    color: var(--muted);
  }

  .file-path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
  }

  .file-stats {
    flex: none;
    display: inline-flex;
    gap: 6px;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }

  .file-body {
    border-top: 1px solid var(--border);
    overflow: hidden;
  }

  .no-hunks {
    padding: 8px 10px;
    font-size: 12px;
  }

  .hunk {
    overflow-x: auto;
    border-bottom: 1px solid var(--hover);
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }

  .hunk:last-child {
    border-bottom: 0;
  }

  .hunk-header {
    padding: 2px 8px;
    background: var(--surface-2);
    color: var(--info);
    border-bottom: 1px solid var(--hover);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    white-space: pre;
  }

  .side-grid {
    min-width: 680px;
    display: flex;
    flex-direction: column;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    line-height: 1.5;
  }

  .side-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    border-bottom: 1px solid var(--hover);
  }

  .side-row:last-child {
    border-bottom: 0;
  }

  .side {
    display: grid;
    grid-template-columns: 42px minmax(0, 1fr);
    min-width: 0;
    overflow: hidden;
    background: var(--surface-sunken);
  }

  .side.right {
    border-left: 1px solid var(--border);
  }

  .side.empty {
    background: var(--bg);
  }

  .kind-del .side.left,
  .kind-change .side.left {
    background: var(--danger-soft);
  }

  .kind-add .side.right,
  .kind-change .side.right {
    background: color-mix(in oklab, var(--ok) 13%, transparent);
  }

  .ln {
    text-align: right;
    padding: 0 6px 0 4px;
    color: var(--faint);
    background: var(--surface-sunken);
    border-right: 1px solid var(--hover);
    user-select: none;
    font-variant-numeric: tabular-nums;
    font-size: 10.5px;
  }

  .code {
    padding: 0 8px;
    white-space: pre;
    overflow-x: auto;
    overflow-y: hidden;
    color: var(--text-2);
    scrollbar-width: none;
    tab-size: 2;
  }

  .code::-webkit-scrollbar {
    display: none;
  }
</style>
