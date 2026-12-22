<script lang="ts">
  import { tick } from 'svelte'
  import type { Ticket, TicketPatch, TicketStatus } from '../../../../packages/shared'
  import { api, refresh } from '../store'
  import Icon from '../canvas/Icon.svelte'
  import Button from '../design/Button.svelte'
  import AttachmentPicker from './AttachmentPicker.svelte'
  import DraftFiles from './DraftFiles.svelte'
  import { attachOnTransfer, uploadFiles, type DraftFile } from './attachments'
  import IssueActivity from './IssueActivity.svelte'
  import IssueProperties from './IssueProperties.svelte'
  import IssueText from './IssueText.svelte'
  import { errorText } from './util'

  interface Props {
    ticket: Ticket
    ready: boolean
    priorities: string[]
    statuses: { status: TicketStatus; label: string }[]
    ondependency: (id: number) => void
  }

  let { ticket, ready, priorities, statuses, ondependency }: Props = $props()
  let original: Ticket
  let editing = $state(false)
  let title = $state('')
  let body = $state('')
  let acceptance = $state('')
  let files = $state<DraftFile[]>([])
  let titleInput = $state<HTMLTextAreaElement>()
  let bodyInput = $state<HTMLTextAreaElement>()
  let saving = $state(false)
  let error = $state('')

  async function edit(field: 'title' | 'body') {
    original = ticket
    title = ticket.title
    body = ticket.body
    acceptance = ticket.acceptance
    error = ''
    editing = true
    await tick()
    if (field === 'title') titleInput?.focus()
    else bodyInput?.focus()
  }

  function addFiles(list: FileList) {
    if (saving || !list.length) return
    if (!editing) void edit('body')
    for (const file of list) files.push({ file })
  }

  function closeEditor() {
    files = []
    editing = false
    error = ''
  }

  async function save() {
    if (saving || !title.trim()) return
    saving = true
    error = ''
    try {
      const refs = await uploadFiles(files)
      const patch: TicketPatch = {}
      if (title.trim() !== original.title) patch.title = title.trim()
      if (body !== original.body || refs) patch.body = [body, refs].filter(Boolean).join('\n\n')
      if (acceptance !== original.acceptance) patch.acceptance = acceptance
      if (Object.keys(patch).length) {
        await api(`/api/tickets/${original.id}`, 'PATCH', patch)
        await refresh()
      }
      closeEditor()
    } catch (reason) {
      error = errorText(reason)
    } finally {
      saving = false
    }
  }

  function editKey(event: KeyboardEvent) {
    if (event.isComposing || saving) return
    if (event.key === 'Escape') closeEditor()
    else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey || event.currentTarget === titleInput)) void save()
    else return
    event.preventDefault()
    event.stopPropagation()
  }
</script>

<div class="detail-scroll">
  <form class="story" {@attach attachOnTransfer(addFiles)} onsubmit={event => { event.preventDefault(); void save() }}>
    {#if editing}
      <textarea class="title" aria-label="Title" required rows="1" bind:this={titleInput} bind:value={title} disabled={saving} onkeydown={editKey}></textarea>
      <textarea aria-label="Description" placeholder="Add description…" rows="3" bind:this={bodyInput} bind:value={body} disabled={saving} onkeydown={editKey}></textarea>
      <textarea aria-label="Acceptance criteria" placeholder="Acceptance criteria…" rows="2" bind:value={acceptance} disabled={saving} onkeydown={editKey}></textarea>
      <DraftFiles bind:files disabled={saving} />
      {#if error}<div role="alert">{error}</div>{/if}
    {:else}
      <h2 class="title"><button type="button" title="Edit title" onclick={() => edit('title')}>{ticket.title}</button></h2>
      {#if ticket.body.trim()}
        <div><IssueText text={ticket.body} /></div>
      {:else}
        <button class="placeholder" type="button" onclick={() => edit('body')}>Add description…</button>
      {/if}
      {#if ticket.acceptance.trim()}
        <div><h3>Acceptance criteria</h3><IssueText text={ticket.acceptance} /></div>
      {/if}
    {/if}
    <div class="tools">
      {#if !editing}
        <Button size="compact" variant="ghost" aria-label="Edit" title="Edit description and acceptance criteria" onclick={() => edit('body')}>
          <Icon name="drawing" size={16} />
        </Button>
      {/if}
      <AttachmentPicker add={addFiles} disabled={saving} />
      {#if editing}
        <div class="actions">
          <Button variant="ghost" disabled={saving} onclick={closeEditor}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={saving || !title.trim()} title="Save (Ctrl/⌘+Enter)">{saving ? 'Saving…' : 'Save'}</Button>
        </div>
      {/if}
    </div>
  </form>
  <IssueProperties {ticket} {ready} {priorities} {statuses} {ondependency} />
  <IssueActivity {ticket} />
</div>

<style>
  .detail-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    display: grid;
    grid-template-columns: minmax(0, 1fr) clamp(154px, 22%, 230px);
    grid-template-rows: max-content 1fr;
    grid-template-areas: 'story properties' 'activity properties';
    align-items: start;
    column-gap: clamp(24px, 5cqi, 60px);
    padding: clamp(15px, 2.5cqi, 30px) clamp(16px, 4cqi, 48px) 40px;
    overflow-wrap: anywhere;
  }

  .story {
    grid-area: story;
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 20px;
    padding-bottom: 20px;
    color: var(--text);
    font-size: var(--fs-lg);
    line-height: 1.6;
  }

  .title { margin: 0; font-size: clamp(22px, 3.2cqi, 30px); font-weight: 660; line-height: 1.28; letter-spacing: -.035em; }
  button { border: 0; background: transparent; padding: 0; text-align: left; }
  .title button { display: block; width: 100%; letter-spacing: inherit; overflow-wrap: anywhere; cursor: text; }
  .placeholder { color: var(--faint); cursor: text; align-self: start; }
  h3 { margin: 0 0 6px; font-size: var(--fs-md); font-weight: 600; color: var(--text-2); }
  .tools, .actions { display: flex; align-items: center; gap: 5px; --button-height: 30px; }
  .tools { margin-left: -6px; }
  .actions { margin-left: auto; }
  textarea {
    display: block;
    width: 100%;
    field-sizing: content;
    resize: vertical;
    min-height: 3lh;
    border: 0;
    padding: 0;
    background: transparent;
    color: var(--text);
    border-radius: var(--r-xs);
    outline: 1px solid var(--border);
    outline-offset: 6px;
  }
  textarea.title { resize: none; min-height: 1lh; }
  textarea:focus, .story:global([data-dropping]) { outline: 1.5px solid var(--accent-line); outline-offset: 6px; }
  [role=alert] { font-size: var(--fs-md); color: var(--danger); }

  @container issue-detail (width < 590px) {
    .detail-scroll { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'story' 'properties' 'activity'; grid-template-rows: auto auto 1fr; }
    .story { gap: 14px; padding-bottom: 12px; font-size: 14px; }
  }
</style>
