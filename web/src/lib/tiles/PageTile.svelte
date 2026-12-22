<script module lang="ts">
  type MermaidApi = (typeof import('mermaid'))['default']
  let mermaidSeq = 0
  let mermaidPromise: Promise<MermaidApi> | null = null

  function getMermaid(): Promise<MermaidApi> {
    if (!mermaidPromise) {
      mermaidPromise = (async () => {
        const mod = await import('mermaid')
        const api = mod.default
        api.initialize({ startOnLoad: false, securityLevel: 'strict' })
        return api
      })()
      mermaidPromise.catch(() => {
        mermaidPromise = null
      })
    }
    return mermaidPromise
  }
</script>

<script lang="ts">
  import DOMPurify from 'dompurify'
  import { onDestroy } from 'svelte'
  import type { Page, PageKind, PageView, Tile } from '../../../../packages/shared'
  import { readMermaidThemeConfig, type ThemeMode } from '../design/palette'
  import { theme } from '../design/theme'
  import { state as projectState, api, openRef, refresh } from '../store'
  import MarkdownEditor from './MarkdownEditor.svelte'
  import { MarkdownDraft } from './markdownDraft'
  import { errorText } from './util'

  interface Props {
    tile: Tile
    focused?: boolean
    zoom?: number
  }

  let { tile, focused = false }: Props = $props()

  const KIND_LABEL: Record<PageKind, string> = {
    markdown: 'Markdown',
    diagram: 'Diagram',
    html_widget: 'HTML sandbox',
    artboard: 'Artboard',
  }

  const PAGE_KINDS: PageKind[] = ['markdown', 'diagram', 'html_widget', 'artboard']

  let view = $state<PageView | null>(null)
  let html = $state('')
  let loading = $state(false)
  let error = $state('')
  let editing = $state(false)
  let saving = $state(false)
  let editError = $state('')
  let editTitle = $state('')
  let editKind = $state<PageKind>('markdown')
  let editBody = $state('')
  let editSummary = $state('')
  let editor = $state<MarkdownEditor>()
  let sourceMode = $state(false)
  let draft = $state.raw<MarkdownDraft>()
  const markdown = $derived(view?.page.kind === 'markdown')
  const live = $derived(markdown && !sourceMode)
  const modeLabel = $derived(live ? 'Edit Markdown source' : 'Live preview')
  let loadedRev = $state(-1)

  const counters = { page: 0 }
  const ui = { slug: '', failedKey: '' }

  function metaRevKey(slug: string): string {
    const meta = $projectState?.pages.find((page) => page.slug === slug)
    return `${slug}|${meta?.rev ?? ''}`
  }

  async function loadPage(slug: string, key: string): Promise<void> {
    if (loading || !slug) return
    const seq = ++counters.page
    loading = true
    try {
      const result = await api<PageView>(`/api/page?slug=${encodeURIComponent(slug)}`)
      if (seq !== counters.page || tile.target_ref !== slug) return
      view = result
      loadedRev = result.page.rev
      if (result.page.kind === 'markdown') {
        editBody = result.page.body
        const session = new MarkdownDraft(result.page, (page, pending) => {
          if (draft !== session || !view) return
          view = { ...view, page }
          loadedRev = page.rev
          editing = pending
          editError = ''
        }, err => {
          if (draft === session) editError = errorText(err)
        })
        draft = session
      } else {
        draft = undefined
        sourceMode = false
      }
      ui.failedKey = ''
      error = ''
      if (result.page.kind === 'html_widget' || result.page.kind === 'artboard') {
        html = ''
      } else {
        html = DOMPurify.sanitize(result.html, { ADD_ATTR: ['data-ref'] })
      }
    } catch (err) {
      if (seq === counters.page && tile.target_ref === slug) {
        error = errorText(err)
        ui.failedKey = key
      }
    } finally {
      if (seq === counters.page) loading = false
    }
  }

  $effect(() => {
    const slug = tile.target_ref
    const meta = $projectState?.pages.find((page) => page.slug === slug)
    const metaRev = meta?.rev
    if (ui.slug !== slug) {
      void draft?.flush()
      draft = undefined
      ui.slug = slug
      ui.failedKey = ''
      view = null
      html = ''
      editing = false
      sourceMode = false
      editError = ''
      loadedRev = -1
      error = ''
    }
    if (!slug) {
      loading = false
      return
    }
    void metaRev
    if (
      view &&
      view.page.slug === slug &&
      loadedRev === view.page.rev &&
      (metaRev === undefined || metaRev <= view.page.rev)
    ) {
      return
    }
    if (loading || editing) return
    const key = `${slug}|${metaRev ?? ''}`
    if (ui.failedKey === key) return
    void loadPage(slug, key)
  })

  function enhanceBody(root: HTMLElement) {
    for (const chip of Array.from(root.querySelectorAll<HTMLElement>('[data-ref]'))) {
      chip.classList.add('crosslink-chip')
      if (!(chip instanceof HTMLAnchorElement) && !(chip instanceof HTMLButtonElement)) {
        if (!chip.hasAttribute('tabindex')) chip.setAttribute('tabindex', '0')
        if (!chip.hasAttribute('role')) chip.setAttribute('role', 'link')
      }
    }
    for (const anchor of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
      const href = anchor.getAttribute('href') ?? ''
      if (/^https?:\/\//i.test(href)) {
        anchor.setAttribute('target', '_blank')
        anchor.setAttribute('rel', 'noopener noreferrer')
      }
    }
    for (const img of Array.from(root.querySelectorAll<HTMLImageElement>('img'))) {
      img.loading = 'lazy'
      img.decoding = 'async'
      if (!img.alt) img.alt = 'Embedded image'
    }
    const found: Array<{ node: HTMLElement; source: string }> = []
    for (const node of Array.from(root.querySelectorAll<HTMLElement>('pre.mermaid'))) {
      const source = (node.textContent ?? '').trim()
      if (source) found.push({ node, source })
    }
    if (!found.length) return
    let generation = 0
    const unsubscribe = theme.subscribe(mode => {
      const current = ++generation
      void renderDiagrams(found, mode, () => current !== generation)
    })
    return () => {
      generation++
      unsubscribe()
    }
  }

  async function renderMermaidNode(
    mermaid: MermaidApi,
    node: HTMLElement,
    source: string,
    mode: ThemeMode,
    isStale: () => boolean,
  ): Promise<void> {
    try {
      const id = `cairn-mermaid-${++mermaidSeq}`
      const result = await mermaid.render(id, source, { config: readMermaidThemeConfig(mode) })
      if (isStale()) return
      node.classList.remove('mermaid', 'mermaid-error')
      node.classList.add('mermaid-rendered')
      node.innerHTML = result.svg
      result.bindFunctions?.(node)
    } catch (err) {
      if (isStale()) return
      node.classList.remove('mermaid', 'mermaid-rendered')
      node.classList.add('mermaid-error')
      node.textContent = `Diagram error: ${errorText(err)}\n\n${source}`
    }
  }

  async function renderDiagrams(
    items: Array<{ node: HTMLElement; source: string }>,
    mode: ThemeMode,
    isStale: () => boolean,
  ): Promise<void> {
    let mermaid: MermaidApi
    try {
      mermaid = await getMermaid()
    } catch (err) {
      if (isStale()) return
      for (const { node } of items) {
        if (node.classList.contains('mermaid')) {
          node.textContent = `Unable to load Mermaid: ${errorText(err)}`
        }
      }
      return
    }
    if (isStale()) return
    for (const { node, source } of items) {
      if (isStale()) return
      await renderMermaidNode(mermaid, node, source, mode, isStale)
    }
  }

  function stopLoading() {
    if (!loading) return
    counters.page++
    loading = false
  }

  function startEdit(): void {
    if (!view || editing) return
    stopLoading()
    editTitle = view.page.title
    editKind = view.page.kind
    editBody = view.page.body
    editSummary = ''
    editError = ''
    editing = true
  }

  function cancelEdit(): void {
    editing = false
    sourceMode = false
    editError = ''
  }

  function markdownChanged(read: () => string) {
    stopLoading()
    editing = true
    draft?.change(read)
  }

  function flushMarkdown() {
    void draft?.flush()
  }

  onDestroy(flushMarkdown)

  function toggleSource() {
    if (editor) editBody = editor.value()
    sourceMode = !sourceMode
    flushMarkdown()
  }

  function saveShortcut(node: HTMLElement) {
    function keydown(event: KeyboardEvent) {
      if ((!markdown && !editing) || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      if (markdown) flushMarkdown()
      else void saveEdit()
    }
    node.addEventListener('keydown', keydown)
    node.addEventListener('focusout', flushMarkdown)
    return () => {
      node.removeEventListener('keydown', keydown)
      node.removeEventListener('focusout', flushMarkdown)
    }
  }

  async function saveEdit(): Promise<void> {
    if (!view || !editTitle.trim() || saving) return
    const current = view
    saving = true
    editError = ''
    try {
      const saved = await api<Page>('/api/page', 'POST', {
        slug: view.page.slug,
        title: editTitle.trim() || view.page.slug,
        kind: editKind,
        body: editBody,
        summary: editSummary.trim(),
        expected_rev: view.page.rev,
        author: 'human',
      })
      if (view !== current) return
      await loadPage(saved.slug, metaRevKey(saved.slug))
      if (tile.target_ref !== saved.slug) return
      cancelEdit()
      await refresh()
    } catch (err) {
      if (view === current) editError = errorText(err)
    } finally {
      saving = false
    }
  }

  function retryLoad(): void {
    ui.failedKey = ''
    const slug = tile.target_ref
    if (!slug) return
    void loadPage(slug, metaRevKey(slug))
  }

  function onBodyClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    const chip = target.closest<HTMLElement>('[data-ref]')
    if (chip) {
      event.preventDefault()
      const ref = chip.dataset.ref
      if (ref) openRef(ref)
      return
    }
    const anchor = target.closest<HTMLAnchorElement>('a')
    if (!anchor) return
    const href = anchor.getAttribute('href') ?? ''
    if (href.startsWith('#') && href.length > 1) {
      event.preventDefault()
      openRef(decodeURIComponent(href.slice(1)))
    }
  }

  function onBodyKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const target = event.target instanceof HTMLElement ? event.target : null
    if (!target) return
    const chip = target.closest<HTMLElement>('[data-ref]')
    if (!chip || chip !== target) return
    if (chip instanceof HTMLAnchorElement || chip instanceof HTMLButtonElement) return
    event.preventDefault()
    const ref = chip.dataset.ref
    if (ref) openRef(ref)
  }

  function attachBodyLinks(node: HTMLElement) {
    node.addEventListener('click', onBodyClick)
    node.addEventListener('keydown', onBodyKeydown)
    return () => {
      node.removeEventListener('click', onBodyClick)
      node.removeEventListener('keydown', onBodyKeydown)
    }
  }
</script>

<svelte:window onblur={flushMarkdown} onpagehide={flushMarkdown} />

<div class="page-tile {focused ? 'is-focused' : ''}" data-page={tile.target_ref} {@attach saveShortcut}>
  {#if markdown}
    <div class="live-actions">
      <button type="button" class="source-toggle" title={modeLabel} aria-label={modeLabel} onclick={toggleSource}>
        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          {#if live}
            <path d="m4.5 4-3.5 4 3.5 4M11.5 4 15 8l-3.5 4M9.5 2 6.5 14"/>
          {:else}
            <path d="M1 3q3-1.5 7 .5 4-2 7-.5v10q-3-1.5-7 .5-4-2-7-.5ZM8 3.5v10"/>
          {/if}
        </svg>
      </button>
    </div>
  {:else}
  <header class="tile-head">
    <div class="title-wrap">
      <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3.5 2h6l3 3v9h-9V2Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
        <path d="M9.5 2v3h3M5.5 8h5M5.5 10.5h5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />
      </svg>
      <span class="page-title" title={tile.target_ref}>{view?.page.title ?? (tile.target_ref || 'Page')}</span>
      {#if view}
        <span class="badge">{KIND_LABEL[view.page.kind]}</span>
        <span class="muted rev">rev {view.page.rev}</span>
      {/if}
    </div>
    <div class="head-actions">
      {#if editing}
        <button type="button" class="btn" onclick={cancelEdit} disabled={saving}>Cancel</button>
        <button type="button" class="btn primary" onclick={saveEdit} disabled={saving || !editTitle.trim()}>{saving ? 'Saving…' : 'Save'}</button>
      {:else if view}
        <button type="button" class="btn" onclick={startEdit}>Edit</button>
      {/if}
    </div>
  </header>
  {/if}

  {#if editError}
    <div class="banner error" role="alert">
      <span>{editError}</span>
      {#if markdown}<button type="button" class="btn subtler" onclick={flushMarkdown}>Retry</button>{/if}
    </div>
  {/if}
  {#if markdown && sourceMode}
    <textarea class="source-body" aria-label="Markdown source" spellcheck="false" value={editBody}
      oninput={event => {
        const value = event.currentTarget.value
        editBody = value
        markdownChanged(() => value)
      }}></textarea>
  {:else if editing && view && !markdown}
    <form
      class="edit-form"
      onsubmit={(event) => {
        event.preventDefault()
        void saveEdit()
      }}
    >
      <label class="field">
        <span class="field-label">Title</span>
        <input type="text" bind:value={editTitle} autocomplete="off" disabled={saving} />
      </label>
      <div class="field-row">
        <label class="field">
          <span class="field-label">Kind</span>
          <select bind:value={editKind} disabled={saving}>
            {#each PAGE_KINDS as kind (kind)}
              <option value={kind}>{KIND_LABEL[kind]}</option>
            {/each}
          </select>
        </label>
        <label class="field grow">
          <span class="field-label">Summary</span>
          <input type="text" bind:value={editSummary} placeholder="What changed? (optional)" autocomplete="off" disabled={saving} />
        </label>
      </div>
      <label class="field grow">
        <span class="field-label">
          Body
          {#if editKind === 'markdown'}— Markdown, [[links]], #tickets, Mermaid, &#123;&#123;tickets&#125;&#125; queries{/if}
          {#if editKind === 'diagram'}— Mermaid or statechart source{/if}
          {#if editKind === 'html_widget'}— HTML for the sandboxed iframe{/if}
          {#if editKind === 'artboard'}— Artboard JSON (normally edited in an Artboard tile){/if}
        </span>
        <textarea bind:value={editBody} spellcheck="false" disabled={saving}></textarea>
      </label>
    </form>
  {:else if view}
    <div class="page-scroll">
      {#if error}
        <div class="banner error" role="alert">
          <span>{error}</span>
          <button type="button" class="btn subtler" onclick={retryLoad}>Retry</button>
        </div>
      {/if}
      {#if live}
        <article class="page-body prose live" {@attach attachBodyLinks}>
          {#key draft}
            <MarkdownEditor bind:this={editor} source={editBody}
              {html} change={markdownChanged} enhance={enhanceBody} />
          {/key}
        </article>
      {:else if view.page.kind === 'html_widget'}
        <div class="sandbox-wrap">
          <iframe
            class="sandbox-frame"
            sandbox="allow-scripts"
            srcdoc={view.page.body}
            title={`${view.page.title} — sandboxed HTML`}
          ></iframe>
        </div>
      {:else if view.page.kind === 'artboard'}
        <div class="state-center">
          <p>This artboard page is best viewed and edited in an Artboard tile.</p>
          <pre class="raw-json">{view.page.body}</pre>
        </div>
      {:else}
        {#key html}
          <article class="page-body prose" {@attach attachBodyLinks} {@attach enhanceBody}>{@html html}</article>
        {/key}
      {/if}
      {#if view.backlinks.length > 0}
        <footer class="backlinks">
          <div class="section-label">Backlinks</div>
          <div class="chip-row">
            {#each view.backlinks as link (link.ref + link.title)}
              <button
                type="button"
                class="ref-chip"
                data-ref={link.ref}
                title={link.ref}
                onclick={() => openRef(link.ref)}
              >{link.title || link.ref}</button>
            {/each}
          </div>
        </footer>
      {/if}
    </div>
  {:else if loading}
    <div class="state-center">Loading page…</div>
  {:else if error}
    <div class="state-center error" role="alert">
      <p>{error}</p>
      <button type="button" class="btn" onclick={retryLoad}>Retry</button>
    </div>
  {:else}
    <div class="state-center">No page selected.</div>
  {/if}
</div>

<style>
  .page-tile {
    position: relative;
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

  .live-actions {
    position: absolute;
    bottom: 8px;
    right: 12px;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 3px;
    border-radius: 8px;
    background: var(--surface);
    opacity: 0;
    transition: opacity 120ms ease;
  }

  .page-tile:hover .live-actions,
  .page-tile:focus-within .live-actions { opacity: 1; }

  .source-body {
    flex: 1;
    resize: none;
    background: transparent;
    padding: 18px 22px 52px;
    border: none;
    font: 13px/1.6 ui-monospace, monospace;
    tab-size: 2;
  }

  .source-body:focus-visible { outline: none; }

  .source-toggle {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    padding: 0;
    background: transparent;
    border: none;
    border-radius: 5px;
    color: var(--muted);
    cursor: pointer;
  }

  .source-toggle:hover { color: var(--text); background: var(--hover); }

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

  .page-title {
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

  .muted {
    color: var(--muted);
  }

  .rev {
    flex: none;
    font-size: 11px;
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
    padding: 4px 10px;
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
  .ref-chip:focus-visible,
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
    padding: 2px 8px;
    background: transparent;
    border-color: color-mix(in oklab, var(--danger) 35%, transparent);
    color: var(--danger);
  }

  .edit-form {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 9px;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .field.grow {
    flex: 1;
    min-height: 0;
  }

  .field-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .field-label {
    font-size: 11px;
    color: var(--muted);
    font-weight: 600;
  }

  input,
  select,
  textarea {
    font: inherit;
    font-size: 12.5px;
    padding: 6px 8px;
    border-radius: 5px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    min-width: 0;
  }

  .edit-form textarea {
    flex: 1;
    min-height: 220px;
    resize: vertical;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
    line-height: 1.5;
    tab-size: 2;
  }

  .page-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }

  .banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
    font-size: 12px;
    border-bottom: 1px solid var(--border);
  }

  .banner.error {
    color: var(--danger);
    background: var(--danger-soft);
    border-color: color-mix(in oklab, var(--danger) 35%, transparent);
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

  .raw-json {
    max-width: 100%;
    max-height: 260px;
    overflow: auto;
    text-align: left;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 8px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    color: var(--text-2);
  }

  .sandbox-wrap {
    flex: 1;
    min-height: 320px;
    display: flex;
    padding: 8px;
  }

  .sandbox-frame {
    flex: 1;
    width: 100%;
    height: 100%;
    min-height: 300px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--text);
  }

  .page-body {
    flex: 1;
    min-width: 0;
    padding: 12px 16px 18px;
    overflow-wrap: anywhere;
  }

  .page-body.live {
    display: flex;
    flex-direction: column;
    width: 100%;
    padding: 18px 22px 52px;
    font-size: 14px;
    line-height: 1.6;
  }

  .prose :global(h1),
  .prose :global(h2),
  .prose :global(h3),
  .prose :global(h4) {
    line-height: 1.25;
    margin: 1em 0 0.45em;
    color: var(--text);
    font-weight: 680;
  }

  .prose :global(h1) {
    font-size: 1.65em;
    letter-spacing: -.025em;
    margin-top: 0.2em;
  }

  .prose :global(h2) {
    font-size: 1.28em;
  }

  .prose :global(h3) {
    font-size: 1.1em;
  }

  .prose :global(p),
  .prose :global(ul),
  .prose :global(ol),
  .prose :global(blockquote),
  .prose :global(table),
  .prose :global(pre) {
    margin: 0.65em 0;
  }

  .prose :global(p:first-child) {
    margin-top: 0;
  }

  .prose :global(a) {
    color: var(--text-2);
    text-decoration: underline;
    text-decoration-color: color-mix(in oklab, var(--text-2) 45%, transparent);
    text-underline-offset: 2px;
  }

  .prose :global(a:hover) {
    text-decoration-color: var(--text-2);
  }

  .prose :global([data-ref]),
  .prose :global(.crosslink-chip) {
    display: inline-flex;
    align-items: center;
    margin: 0 1px;
    padding: 0 5px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--surface-2);
    color: var(--text-2);
    font-size: 0.92em;
    line-height: 1.45;
    text-decoration: none;
    cursor: pointer;
    vertical-align: baseline;
  }

  .live :global(a.crosslink-chip) {
    display: inline;
    font-size: inherit;
    border: none;
    padding: 0;
    margin: 0;
    background: transparent;
    color: var(--accent);
    text-decoration: underline;
    text-decoration-color: color-mix(in oklab, var(--accent) 40%, transparent);
    text-underline-offset: .16em;
  }

  .live :global(ul),
  .live :global(ol) {
    padding-left: 1.5em;
  }

  .prose :global([data-ref]:hover),
  .prose :global(.crosslink-chip:hover) {
    border-color: var(--border-strong);
    background: var(--hover);
  }

  .prose :global([data-ref]:focus-visible),
  .prose :global(.crosslink-chip:focus-visible) {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  .prose :global(code) {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.9em;
    background: var(--surface-3);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 1px 4px;
  }

  .prose :global(pre) {
    background: var(--surface-sunken);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 9px 10px;
    overflow: auto;
    max-height: 480px;
    font-size: 12px;
    line-height: 1.5;
    tab-size: 2;
  }

  .prose :global(pre code) {
    background: transparent;
    border: 0;
    padding: 0;
    font-size: inherit;
  }

  .prose :global(blockquote) {
    border-left: 3px solid var(--text-2);
    padding: 4px 10px;
    color: var(--text-2);
    background: color-mix(in oklab, var(--text-2) 6%, transparent);
    border-radius: 0 5px 5px 0;
    margin-left: 0;
  }

  .prose :global(table) {
    border-collapse: collapse;
    width: 100%;
    font-size: 12.5px;
  }

  .prose :global(th),
  .prose :global(td) {
    border: 1px solid var(--border);
    padding: 5px 8px;
    text-align: left;
    vertical-align: top;
  }

  .prose :global(th) {
    background: var(--surface-2);
    font-weight: 650;
  }

  .prose :global(img) {
    max-width: 100%;
    height: auto;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg);
  }

  .prose :global(hr) {
    border: 0;
    border-top: 1px solid var(--border);
    margin: 1em 0;
  }

  .prose :global(pre.mermaid) {
    background: transparent;
    border: 1px dashed var(--border);
    color: var(--muted);
    white-space: pre-wrap;
    text-align: left;
  }

  .prose :global(pre.mermaid-rendered) {
    background: var(--surface-sunken);
    border: 1px solid var(--border);
    max-height: none;
    display: flex;
    justify-content: center;
    padding: 12px;
  }

  .prose :global(pre.mermaid-rendered svg) {
    max-width: 100%;
    height: auto;
  }

  .prose :global(pre.mermaid-error) {
    background: var(--danger-soft);
    border-color: color-mix(in oklab, var(--danger) 40%, transparent);
    color: var(--danger);
    white-space: pre-wrap;
  }

  .prose :global(.hljs-keyword),
  .prose :global(.hljs-selector-tag),
  .prose :global(.hljs-literal),
  .prose :global(.hljs-section),
  .prose :global(.hljs-link) {
    color: var(--text-2);
  }

  .prose :global(.hljs-string),
  .prose :global(.hljs-title),
  .prose :global(.hljs-name),
  .prose :global(.hljs-type),
  .prose :global(.hljs-attribute),
  .prose :global(.hljs-symbol),
  .prose :global(.hljs-bullet),
  .prose :global(.hljs-addition),
  .prose :global(.hljs-variable),
  .prose :global(.hljs-template-tag),
  .prose :global(.hljs-template-variable) {
    color: var(--ok);
  }

  .prose :global(.hljs-comment),
  .prose :global(.hljs-quote),
  .prose :global(.hljs-deletion),
  .prose :global(.hljs-meta) {
    color: var(--muted);
  }

  .prose :global(.hljs-number),
  .prose :global(.hljs-regexp),
  .prose :global(.hljs-built_in),
  .prose :global(.hljs-builtin-name),
  .prose :global(.hljs-params) {
    color: var(--warn);
  }

  .prose :global(.hljs-function .hljs-title) {
    color: var(--info);
  }

  .backlinks {
    flex: none;
    border-top: 1px solid var(--border);
    padding: 8px 14px 12px;
    background: var(--surface-sunken);
  }

  .section-label {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    margin-bottom: 5px;
  }

  .chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }

  .ref-chip {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--surface-2);
    color: var(--text-2);
    font: inherit;
    font-size: 11.5px;
    cursor: pointer;
  }

  .ref-chip:hover {
    border-color: var(--border-strong);
    background: var(--hover);
  }

  .page-tile.is-focused {
    background: var(--bg);
  }

  .page-tile.is-focused .page-body {
    max-width: 72ch;
    margin-inline: auto;
    padding-block: 24px 64px;
    font-size: 15px;
    line-height: 1.7;
  }
</style>
