<script lang="ts">
  import { onMount, tick } from 'svelte'
  import type { ArtifactEntry, Asset } from '../../../packages/shared'
  import ArtifactsReader from './ArtifactsReader.svelte'
  import { isChatFile } from './tiles/chatHistory'
  import Icon from './canvas/Icon.svelte'
  import Button from './design/Button.svelte'
  import Modal from './design/Modal.svelte'
  import { api, errorMessage, notify, openRef, state as project, transcriptUpdate } from './store'
  import { attachOnTransfer } from './tiles/attachments'
  import CopyAction from './tiles/CopyAction.svelte'
  import { formatDateTime } from './tiles/util'

  let { initialId }: { initialId?: string } = $props()
  let entries = $state.raw<ArtifactEntry[]>([])
  let folder = $state<string | null>(null)
  let selected = $state<string>()
  let reader = $state.raw<ArtifactEntry>()
  let query = $state('')
  let busy = $state('Loading artifacts…')
  let error = $state('')
  let picker: HTMLInputElement
  let list: HTMLDivElement
  const byId = $derived(new Map(entries.map(entry => [entry.id, entry])))
  const canvas = $derived(new Set($project?.canvas.tiles.filter(tile => tile.kind === 'artboard').map(tile => tile.target_ref)))
  const search = $derived(query.trim().toLowerCase())
  const crumbs = $derived(trail(folder))
  const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

  function trail(id: string | null) {
    const chain: ArtifactEntry[] = []
    while (id) {
      const entry = byId.get(id)
      if (!entry) break
      chain.push(entry)
      id = entry.parent_id
    }
    return chain.reverse()
  }

  const paths = $derived.by(() => {
    const paths = new Map<string | null, string>([[null, '/']])
    for (const entry of entries) {
      if (!entry.asset) paths.set(entry.id, `/${trail(entry.id).map(part => part.name).join('/')}/`)
    }
    return paths
  })
  const counts = $derived.by(() => {
    const counts = new Map<string | null, number>()
    for (const { parent_id } of entries) counts.set(parent_id, (counts.get(parent_id) ?? 0) + 1)
    return counts
  })
  const rows = $derived(entries.filter(entry => search
    ? `${paths.get(entry.parent_id)}${entry.name}\n${entry.asset?.filename ?? ''}\n${entry.asset?.mime ?? ''}\nart://${entry.id}`.toLowerCase().includes(search)
    : entry.parent_id === folder
  ).sort((a, b) => Number(!!a.asset) - Number(!!b.asset) || names.compare(a.name, b.name)))

  function kind(entry: ArtifactEntry) {
    if (!entry.asset) {
      const count = counts.get(entry.id) ?? 0
      return `${count} item${count === 1 ? '' : 's'}`
    }
    if (isChatFile(entry.asset)) return 'Conversation'
    const { mime, filename, width, height } = entry.asset
    const ext = /\.([\w]{1,10})$/.exec(filename)?.[1]
    const type = ext?.toUpperCase() || mime || 'File'
    return width && height ? `${type} · ${width} × ${height}` : type
  }

  function readable(asset: Asset) {
    return isChatFile(asset) || asset.mime.startsWith('text/') || /\.(md|markdown|txt|log|json|csv)$/i.test(asset.filename)
  }

  function navigate(id: string | null) {
    folder = id
    selected = undefined
    query = ''
    list.scrollTop = 0
  }

  async function reveal(entry: ArtifactEntry) {
    navigate(entry.parent_id)
    selected = entry.id
    await tick()
    list?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
  }

  function open(entry: ArtifactEntry) {
    if (!entry.asset) return navigate(entry.id)
    selected = entry.id
    if (readable(entry.asset)) reader = entry
    else openRef(`art://${entry.id}`)
  }

  async function reload(target?: string) {
    busy = 'Loading artifacts…'
    error = ''
    try {
      entries = await api<ArtifactEntry[]>('/api/artifacts')
      if (folder && !byId.has(folder)) navigate(null)
      if (target) {
        const entry = byId.get(target)
        if (!entry) return notify('Artifact not found')
        await reveal(entry)
        if (entry.asset && readable(entry.asset)) reader = entry
      }
    } catch (err) {
      error = errorMessage(err)
    } finally {
      busy = ''
    }
  }
  onMount(() => {
    void reload(initialId)
    return transcriptUpdate.subscribe(update => {
      if (!update || busy) return
      if (!byId.has(update.id)) void reload()
    })
  })

  async function upload(files: FileList) {
    if (!files.length) return
    if (busy) return notify('Wait for the current operation to finish')
    const destination = folder
    const known = new Set(byId.keys())
    const batch = Array.from(files)
    let failed = 0
    let failure = ''
    let duplicates = 0
    let uploaded: string | undefined
    for (const file of batch) {
      busy = `Uploading ${file.name}…`
      let stored = false
      try {
        const body = new FormData()
        body.set('file', file)
        const asset = await api<Asset>('/api/assets', 'POST', body)
        if (known.has(asset.id)) {
          duplicates++
          continue
        }
        known.add(asset.id)
        stored = true
        if (destination) {
          await api(`/api/artifacts/${encodeURIComponent(asset.id)}`, 'PATCH', { name: asset.filename, parent_id: destination })
        }
        uploaded = asset.id
      } catch (err) {
        failed++
        failure = `${file.name}${stored ? ' was saved at the root but could not be moved' : ''}: ${errorMessage(err)}`
      }
    }
    await reload()
    const entry = uploaded && byId.get(uploaded)
    if (entry && folder === destination && list) await reveal(entry)
    if (failed) notify(failed > 1 ? `${failed} problems. ${failure}` : failure)
    else if (duplicates) notify(`${duplicates} already in Artifacts. Existing names and folders kept.`, 'info')
    else notify(batch.length === 1 ? `Uploaded ${batch[0].name}` : `Uploaded ${batch.length} files`, 'success')
  }

  let editing = $state.raw<ArtifactEntry | null>()
  let name = $state('')
  let parentId = $state<string | null>(null)
  let saving = $state(false)
  let formError = $state('')
  const destinations = $derived(entries.filter(entry => !entry.asset &&
    (!editing || editing.asset || !trail(entry.id).some(part => part.id === editing?.id))
  ).sort((a, b) => names.compare(paths.get(a.id)!, paths.get(b.id)!)))

  function edit(entry: ArtifactEntry | null) {
    editing = entry
    name = entry?.name ?? ''
    parentId = entry ? entry.parent_id : folder
    formError = ''
  }

  async function save(remove = false) {
    if (saving) return
    saving = true
    formError = ''
    const endpoint = editing ? `/api/artifacts/${encodeURIComponent(editing.id)}` : '/api/artifacts'
    try {
      if (remove && editing) {
        await api(endpoint, 'DELETE')
        entries = entries.filter(entry => entry.id !== editing?.id)
        if (folder && !byId.has(folder)) navigate(null)
      } else {
        const saved = await api<ArtifactEntry>(endpoint, editing ? 'PATCH' : 'POST', { name: name.trim(), parent_id: parentId })
        entries = editing ? entries.map(entry => entry.id === saved.id ? saved : entry) : [...entries, saved]
        await reveal(saved)
      }
      editing = undefined
    } catch (err) {
      formError = errorMessage(err)
    } finally {
      saving = false
    }
  }
</script>

{#snippet folderIcon(size: number)}
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden=true>
    <path opacity=".25" d="M2 6a2 2 0 0 1 2-2h6l3 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z" />
    <path fill=none stroke="currentColor" stroke-width="1.6" stroke-linejoin=round d="M2 6a2 2 0 0 1 2-2h6l3 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20" />
  </svg>
{/snippet}

<div class=library {@attach attachOnTransfer(upload)}>
  <header>
    <nav aria-label="Artifact folders">
      <button class=root onclick={() => navigate(null)}>{@render folderIcon(18)}Artifacts</button>
      {#each crumbs as part (part.id)}
        <span>/</span>
        <button title={part.name} onclick={() => navigate(part.id)}>{part.name}</button>
      {/each}
    </nav>
    <div class=tools>
      <label class=search>
        <Icon name=search size={15} />
        <input type=search placeholder="Search all files and folders" aria-label="Search all files and folders" bind:value={query} oninput={() => list.scrollTop = 0}>
      </label>
      <Button disabled={!!busy} onclick={() => edit(null)}><Icon name=plus size={15} />New folder</Button>
      <Button variant=primary disabled={!!busy} onclick={() => picker.click()}>
        <svg width=16 height=16 viewBox="0 0 24 24" fill=none stroke="currentColor" stroke-width=2 stroke-linecap=round stroke-linejoin=round aria-hidden=true>
          <path d="M12 16V3m-5 5 5-5 5 5M4 16v4h16v-4" />
        </svg>Upload
      </Button>
      <input hidden multiple type=file bind:this={picker} aria-label="Upload files" onchange={() => { if (picker.files) void upload(picker.files); picker.value = '' }}>
    </div>
  </header>
  {#if error}<div role=alert>{error} <Button onclick={() => reload()}>Retry</Button></div>{/if}
  <div class=list bind:this={list}>
    <div class="row headings">
      <span>{search ? 'Search results · All folders' : 'Name'}</span><span class=kind>Type</span><span class=date>Added</span><span></span>
    </div>
    {#each rows as entry (entry.id)}
      {const asset = $derived(entry.asset)}
      {const ref = $derived(`art://${entry.id}`)}
      {const src = $derived(`/api/assets/${encodeURIComponent(entry.id)}`)}
      {const placed = $derived(canvas.has(ref))}
      <div class={['row', selected === entry.id && 'selected']}>
        <div class=identity>
          <button class=filename title={entry.name} onclick={() => open(entry)}>
            <span class=thumbnail>
              {#if !asset}
                {@render folderIcon(21)}
              {:else if asset.mime.startsWith('image/')}
                <img {src} loading=lazy decoding=async alt="" draggable=false>
              {:else}
                <Icon name={isChatFile(asset) ? 'agent' : asset.mime.startsWith('audio/') ? 'activity' : asset.mime.startsWith('video/') ? 'play' : 'page'} size={18} />
              {/if}
            </span>
            <span>{entry.name}</span>
          </button>
          {#if search}
            <button class=location title="Show containing folder" onclick={() => navigate(entry.parent_id)}>{paths.get(entry.parent_id)}</button>
          {/if}
        </div>
        <span class=kind title={asset?.mime}>{kind(entry)}</span>
        <span class=date title={formatDateTime(entry.created_at)}>{date.format(entry.created_at)}</span>
        <div class=actions>
          {#if asset}
            <button class={['workspace', { placed }]} title={placed ? 'Show on canvas' : 'Open in workspace'} aria-label={placed ? 'Show on canvas' : 'Open in workspace'} onclick={() => openRef(ref)}>
              <Icon name=workspace size={14} /><span>{placed ? 'On canvas' : 'Open'}</span>
            </button>
            <CopyAction text={ref} label="Copy reference" />
            <a href={src} download={entry.name} title="Download" aria-label="Download {entry.name}">
              <svg width=15 height=15 viewBox="0 0 24 24" fill=none stroke="currentColor" stroke-width=2 stroke-linecap=round stroke-linejoin=round aria-hidden=true>
                <path d="M12 3v13m-5-5 5 5 5-5M4 16v4h16v-4" />
              </svg>
            </a>
          {/if}
          <Button size=compact variant=ghost disabled={!!busy} title="Rename or move" aria-label="Rename or move {entry.name}" onclick={() => edit(entry)}><Icon name=drawing size={15} /></Button>
        </div>
      </div>
    {:else}
      {#if !busy && !error}
        <div class=empty>
          {@render folderIcon(34)}
          <strong>{search ? 'No matching artifacts' : folder ? 'This folder is empty' : 'No artifacts yet'}</strong>
          {#if search}
            <Button onclick={() => query = ''}>Clear search</Button>
          {:else}
            <span>Drop files here or upload them to keep them in this project.</span>
          {/if}
        </div>
      {/if}
    {/each}
  </div>
  <footer>
    <span role=status>{busy || `${rows.length} ${rows.length === 1 ? 'item' : 'items'}`}</span>
    <span class=hint>Drop files here to upload</span>
    <Button size=compact variant=ghost disabled={!!busy} aria-label="Refresh artifacts" title="Refresh artifacts" onclick={() => reload()}><Icon name=refresh size={15} /></Button>
  </footer>
</div>

{#if editing !== undefined}
  {const title = $derived(editing ? 'Rename or move' : 'New folder')}
  <Modal label={title} onclose={() => { if (!saving) editing = undefined }}>
    <form onsubmit={event => { event.preventDefault(); void save() }}>
      <strong>{title}</strong>
      <label>Name<input required bind:value={name} disabled={saving} {@attach node => { node.select() }}></label>
      <label>Location
        <select bind:value={parentId} disabled={saving}>
          <option value={null}>Artifacts /</option>
          {#each destinations as destination (destination.id)}
            <option value={destination.id}>{paths.get(destination.id)}</option>
          {/each}
        </select>
      </label>
      {#if formError}<span role=alert>{formError}</span>{/if}
      <div class=controls>
        {#if editing && !editing.asset && !counts.has(editing.id)}
          <Button variant=destructive disabled={saving} onclick={() => save(true)}>Delete folder</Button>
        {/if}
        <Button variant=ghost disabled={saving} onclick={() => editing = undefined}>Cancel</Button>
        <Button type=submit variant=primary disabled={saving || !name.trim()}>{editing ? 'Save' : 'Create'}</Button>
      </div>
    </form>
  </Modal>
{/if}

{#if reader}
  <ArtifactsReader entry={reader} onclose={() => reader = undefined} />
{/if}

<style>
  .library {
    --gutter: clamp(12px, 2vw, 28px);
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--surface);
    container-type: inline-size;
    color: var(--text-2);
  }
  .library:global([data-dropping])::after {
    content: 'Drop files to upload';
    position: absolute;
    inset: 8px;
    z-index: 2;
    display: grid;
    place-items: center;
    background: var(--scrim);
    color: var(--on-scrim);
    font-weight: 600;
    border: 2px dashed var(--accent);
    border-radius: var(--r-lg);
    pointer-events: none;
  }
  header, nav, .tools, .search, .root, .actions, .workspace, a, .filename, .thumbnail, footer, .controls {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  button, a { border: 0; color: inherit; background: none; padding: 0; border-radius: var(--r-xs); }
  button:hover, a:hover { color: var(--text-bright); }
  button, .filename span, .kind, footer span, strong { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  header, footer { flex: none; padding: 12px var(--gutter); }
  header { justify-content: space-between; border-bottom: 1px solid var(--border); }
  nav { flex-wrap: wrap; gap: 5px; max-height: 86px; overflow: auto; color: var(--muted); }
  nav button { padding: 4px 2px; max-width: 200px; font-weight: 550; }
  nav button:hover, .location:hover { text-decoration: underline; }
  nav button:last-child, strong { color: var(--text); }
  .root { font-size: var(--fs-lg); gap: 7px; }
  .tools { --button-height: 32px; flex: none; }
  .search, form input, select {
    height: 32px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--surface-sunken);
    padding: 0 10px;
  }
  .search { width: clamp(210px, 24vw, 340px); color: var(--muted); font-size: var(--fs-sm); }
  .search:focus-within { border-color: var(--accent); }
  .search input { width: 100%; min-width: 0; border: none; outline: 0; padding: 0; color: var(--text); background: none; }
  .list { flex: 1; min-height: 0; overflow: auto; }
  .row {
    display: grid;
    align-items: center;
    grid-template-columns: minmax(0, 1fr) minmax(100px, 17%) 116px 194px;
    gap: 14px;
    min-height: 44px;
    padding: 6px var(--gutter);
    border-bottom: 1px solid var(--border-faint);
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  .row:not(.headings):hover, .row:focus-within { background: var(--hover); }
  .row.selected { background: var(--accent-soft); }
  .headings { position: sticky; top: 0; z-index: 1; background: var(--surface-sunken); min-height: 32px; font-weight: 550; }
  .identity { min-width: 0; }
  .filename { width: 100%; gap: 11px; font-size: var(--fs-md); color: var(--text); font-weight: 520; }
  .filename:hover span:last-child { text-decoration: underline; }
  .thumbnail { justify-content: center; width: 30px; height: 30px; flex: none; color: var(--muted); }
  .thumbnail :global(svg:not(.icon)), .empty :global(svg) { color: var(--info); }
  img { width: 100%; height: 100%; border-radius: var(--r-xs); object-fit: cover; }
  .location { display: block; margin-left: 41px; max-width: calc(100% - 41px); font-size: var(--fs-xs); }
  .actions { justify-content: flex-end; gap: 2px; }
  .actions button, a { height: 28px; justify-content: center; }
  a { width: 28px; flex: none; }
  .workspace { gap: 5px; padding: 0 6px; font-size: var(--fs-xs); font-weight: 550; }
  .workspace.placed { color: var(--ok); }
  .actions button:hover, a:hover { background: var(--hover); }
  .empty { display: grid; justify-items: center; gap: 10px; padding: 15vh 18px 18px; text-align: center; color: var(--muted); }
  .empty strong, form strong { font-size: var(--fs-lg); }
  footer { border-top: 1px solid var(--border); font-size: var(--fs-sm); padding-block: 5px; color: var(--muted); }
  footer span:first-child { margin-right: auto; }
  form { display: grid; gap: 16px; padding: 20px; width: min(410px, 100vw - 32px); max-height: calc(100dvh - 32px); overflow: auto; }
  form label { display: grid; gap: 6px; min-width: 0; font-weight: 500; }
  form input, select { width: 100%; min-width: 0; font-weight: 400; }
  .controls { justify-content: flex-end; flex-wrap: wrap; gap: 4px; }
  .controls :global(.destructive) { margin-right: auto; color: var(--danger); }
  [role=alert] { color: var(--danger); overflow-wrap: anywhere; }
  .library > [role=alert] { padding: 8px var(--gutter); }
  @container (max-width: 760px) {
    header { align-items: stretch; flex-direction: column; }
    .search { flex: 1; }
    .date { display: none; }
    .row { grid-template-columns: minmax(0, 1fr) 100px 194px; }
  }
  @container (max-width: 560px) {
    .tools { flex-wrap: wrap; }
    .search { flex-basis: 100%; }
    .kind, .workspace span, .hint { display: none; }
    .row { grid-template-columns: minmax(0, 1fr) auto; gap: 5px; }
    .workspace { width: 28px; flex: none; }
    .actions { max-width: 45cqw; }
  }
</style>
