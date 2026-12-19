<script lang="ts">
  import { onMount } from 'svelte'
  import type { ProjectState, SearchHit } from '../../../../packages/shared'
  import { errorMessage, search } from '../store'
  import Icon from './Icon.svelte'
  import type { IconName } from './icons'

  interface Props {
    project: ProjectState
    onclose: () => void
    onpick: (hit: SearchHit) => void
  }

  let { project, onclose, onpick }: Props = $props()

  let query = $state('')
  let hits = $state<SearchHit[]>([])
  let loading = $state(false)
  let error = $state<string | null>(null)
  let activeIndex = $state(0)
  let inputEl = $state<HTMLInputElement | null>(null)
  let listEl = $state<HTMLDivElement | null>(null)

  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let requestSeq = 0

  const quickHits = $derived(buildQuickHits(project))

  function buildQuickHits(state: ProjectState): SearchHit[] {
    const quick: SearchHit[] = []
    for (const page of state.pages.slice(0, 6)) {
      quick.push({
        kind: 'page',
        ref: page.slug,
        title: page.title,
        snippet: `page · ${page.slug}`,
      })
    }
    for (const ticket of state.tickets.slice(0, 6)) {
      quick.push({
        kind: 'ticket',
        ref: `#${ticket.id}`,
        title: ticket.title,
        snippet: `ticket · ${ticket.status}`,
      })
    }
    return quick
  }

  const trimmedQuery = $derived(query.trim())
  const shownHits = $derived(trimmedQuery ? hits : quickHits)
  const active = $derived(Math.min(activeIndex, Math.max(0, shownHits.length - 1)))

  function hitIcon(kind: SearchHit['kind']): IconName {
    if (kind === 'page') return 'page'
    if (kind === 'ticket') return 'ticket'
    if (kind === 'commit') return 'timeline'
    return 'fit'
  }

  onMount(() => {
    inputEl?.focus()
  })

  $effect(() => {
    const q = query.trim()
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    const seq = ++requestSeq
    error = null
    if (!q) {
      loading = false
      hits = []
      activeIndex = 0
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
          error = null
          loading = false
          activeIndex = 0
        })
        .catch((err: unknown) => {
          if (seq !== requestSeq) return
          hits = []
          error = errorMessage(err)
          loading = false
          activeIndex = 0
        })
    }, 140)
    return () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
    }
  })

  $effect(() => {
    const index = active
    const el = listEl?.querySelector<HTMLElement>(`[data-index="${index}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  })

  function handleInputKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      if (shownHits.length) activeIndex = (active + 1) % shownHits.length
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      if (shownHits.length) activeIndex = (active - 1 + shownHits.length) % shownHits.length
    } else if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      const hit = shownHits[active]
      if (hit) onpick(hit)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onclose()
    }
  }
</script>

<button
  type="button"
  class="modal-backdrop"
  aria-label="Close search"
  onclick={onclose}
></button>

<div class="palette-shell">
  <div class="palette" role="dialog" aria-modal="true" aria-label="Search workspace">
    <div class="search-row">
      <span class="search-icon"><Icon name="search" size={17} /></span>
      <input
        class="search-input"
        type="text"
        bind:value={query}
        bind:this={inputEl}
        onkeydown={handleInputKeydown}
        placeholder="Search pages, tickets, tiles, commits…"
        aria-label="Search workspace"
        autocomplete="off"
        spellcheck="false"
      />
      <kbd>Esc</kbd>
    </div>

    <div class="results" bind:this={listEl}>
      {#if loading}
        <div class="palette-status" role="status">Searching…</div>
      {/if}
      {#if error}
        <div class="palette-status error" role="alert">{error}</div>
      {/if}
      {#if !loading && !error && shownHits.length === 0}
        <div class="palette-empty">
          {trimmedQuery ? `No matches for “${trimmedQuery}”` : 'Nothing to open yet.'}
        </div>
      {/if}
      {#if !trimmedQuery && quickHits.length > 0}
        <div class="results-label">Jump to</div>
      {/if}
      {#each shownHits as hit, index (hit.kind + ':' + hit.ref + ':' + index)}
        <button
          type="button"
          class={['result', index === active ? 'active' : '']}
          data-index={index}
          onclick={() => onpick(hit)}
          onpointerenter={() => (activeIndex = index)}
        >
          <span class="result-icon"><Icon name={hitIcon(hit.kind)} size={15} /></span>
          <span class="result-main">
            <span class="result-title">{hit.title || hit.ref}</span>
            <span class="result-snippet">{hit.snippet || hit.ref}</span>
          </span>
          <span class="result-kind">{hit.kind}</span>
        </button>
      {/each}
    </div>

    <div class="palette-footer">
      <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
      <span><kbd>↵</kbd> open</span>
      <span><kbd>Esc</kbd> close</span>
    </div>
  </div>
</div>

<style>
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 1500;
    padding: 0;
    border: 0;
    background: rgba(6, 6, 12, 0.64);
    backdrop-filter: blur(4px);
    cursor: default;
  }

  .palette-shell {
    position: fixed;
    inset: 0;
    z-index: 1510;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding: 11vh 12px 12px;
    pointer-events: none;
  }

  .palette {
    pointer-events: auto;
    width: min(640px, 100%);
    max-height: min(72dvh, 580px);
    display: flex;
    flex-direction: column;
    background: var(--surface-raised, #1b1b26);
    border: 1px solid var(--border, #303040);
    border-radius: 14px;
    box-shadow:
      0 30px 70px -24px rgba(0, 0, 0, 0.85),
      0 0 0 1px rgba(0, 0, 0, 0.3);
    overflow: hidden;
    color: var(--text, #e8e8f0);
  }

  .search-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 14px;
    min-height: 54px;
    border-bottom: 1px solid var(--border, #303040);
  }

  .search-icon {
    color: var(--accent, #78e0c0);
    display: inline-flex;
    flex: none;
  }

  .search-input {
    flex: 1;
    min-width: 0;
    height: 52px;
    background: transparent;
    border: 0;
    outline: none;
    color: var(--text, #e8e8f0);
    font-size: 15px;
  }

  .search-input::placeholder {
    color: var(--muted, #9898a8);
  }

  .results {
    overflow-y: auto;
    padding: 6px;
    flex: 1 1 auto;
    min-height: 60px;
  }

  .results-label {
    padding: 6px 8px 4px;
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted, #9898a8);
  }

  .palette-status,
  .palette-empty {
    padding: 18px 12px;
    text-align: center;
    font-size: 12.5px;
    color: var(--muted, #9898a8);
  }

  .palette-status.error {
    color: #f09aa6;
  }

  .result {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 10px;
    border-radius: 9px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text, #e8e8f0);
    text-align: left;
    cursor: pointer;
  }

  .result.active,
  .result:hover {
    background: rgba(120, 224, 192, 0.1);
    border-color: rgba(120, 224, 192, 0.28);
  }

  .result-icon {
    display: inline-flex;
    color: var(--accent, #78e0c0);
    flex: none;
    opacity: 0.9;
  }

  .result-main {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }

  .result-title {
    font-size: 13px;
    font-weight: 550;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .result-snippet {
    font-size: 11.5px;
    color: var(--muted, #9898a8);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .result-kind {
    flex: none;
    font-family: var(--mono, ui-monospace, monospace);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted, #9898a8);
    padding: 2px 6px;
    border-radius: 999px;
    border: 1px solid var(--border, #303040);
    background: rgba(16, 16, 24, 0.55);
  }

  .palette-footer {
    flex: none;
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 9px 14px;
    border-top: 1px solid var(--border, #303040);
    font-size: 11px;
    color: var(--muted, #9898a8);
    background: rgba(16, 16, 24, 0.35);
  }

  .palette-footer kbd {
    margin-right: 3px;
  }

  @media (max-width: 560px) {
    .palette-shell {
      padding-top: 7vh;
    }

    .palette-footer {
      gap: 10px;
      font-size: 10.5px;
    }
  }
</style>
