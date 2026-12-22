<script lang="ts">
  import { tick } from 'svelte'
  import type { Ticket, TicketStatus } from '../../../../packages/shared'
  import IssueProperty from './IssueProperty.svelte'
  import DraftFiles from './DraftFiles.svelte'
  import AttachmentPicker from './AttachmentPicker.svelte'
  import { attachOnTransfer, uploadFiles, type DraftFile } from './attachments'
  import Icon from '../canvas/Icon.svelte'
  import Button from '../design/Button.svelte'
  import Modal from '../design/Modal.svelte'
  import { api, refresh, state as projectState } from '../store'
  import { errorText } from './util'

  interface Props {
    open: boolean
    ticket: boolean
    priorities: string[]
    statuses: { status: TicketStatus; label: string }[]
    oncreated: (id: number, warning: string) => void
  }
  let { open = $bindable(), ticket, priorities, statuses, oncreated }: Props = $props()
  const noun = $derived(ticket ? 'ticket' : 'issue')
  let title = $state('')
  let body = $state('')
  let priority = $state<number | undefined>()
  let labels = $state<string[]>([])
  let acceptance = $state('')
  let status = $state<TicketStatus>('open')
  let assignee = $state('')
  let files = $state<DraftFile[]>([])
  let criteria = $state(false)
  let expanded = $state(false)
  let more = $state(false)
  let saving = $state(false)
  let error = $state('')
  let notice = $state('')
  let titleInput = $state<HTMLInputElement>()
  let extraInput = $state<HTMLTextAreaElement>()
  const suggestions = $derived.by(() => {
    const options = new Set<string>()
    for (const t of $projectState?.tickets ?? []) for (const l of t.labels) options.add(l)
    if (!options.size) for (const label of ['Bug', 'Feature', 'Improvement']) options.add(label)
    for (const label of labels) options.add(label)
    return [...options].map(value => ({ value, label: value }))
  })
  const workers = $derived([
    { value: '', label: 'No assignee' }, { value: 'human', label: 'Me' },
    ...($projectState?.workstreams ?? []).filter(w => w.status === 'active' || w.status === 'ready')
      .map(w => ({ value: w.id, label: w.name || w.id })),
  ])
  const priorityChoices = $derived([
    { value: '', label: 'Default (Normal)' },
    ...priorities.map((label, i) => ({ value: String(i), label })),
  ])

  $effect(() => {
    if (open) titleInput?.focus()
  })

  function close() {
    if (saving) return
    open = false
    expanded = more = false
    notice = error = ''
  }

  function addFiles(list: FileList) {
    if (!saving) for (const file of Array.from(list)) files.push({ file })
  }

  function changeStatus(next: TicketStatus) {
    status = next
    assignee = next === 'claimed' ? assignee || 'human' : ''
  }

  function changeAssignee(worker: string) {
    assignee = worker
    if (worker) status = 'claimed'
    else if (status === 'claimed') status = 'open'
  }

  function toggleLabel(value: string) {
    const set = new Set(labels)
    for (const label of value.split(',').map(l => l.trim()).filter(Boolean)) {
      if (!set.delete(label)) set.add(label)
    }
    labels = [...set]
  }

  function handleKeys(event: KeyboardEvent) {
    if (!open || event.isComposing || event.defaultPrevented || saving) return
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void create()
    } else if (event.target instanceof HTMLButtonElement && !event.metaKey && !event.ctrlKey && !event.altKey && /^[spal]$/i.test(event.key)) {
      event.preventDefault()
      titleInput?.form?.querySelector<HTMLButtonElement>(`[data-shortcut="${event.key.toUpperCase()}"]`)?.click()
    }
  }

  async function create() {
    if (!title.trim() || saving) return
    saving = true
    notice = error = ''
    let created: Ticket
    try {
      const refs = await uploadFiles(files)
      created = await api<Ticket>('/api/tickets', 'POST', {
        title: title.trim(), body: refs ? [body, refs].filter(Boolean).join('\n\n') : body,
        acceptance, labels, priority: priority ?? 2,
      })
    } catch (reason) {
      error = errorText(reason)
      saving = false
      return
    }

    const path = `/api/tickets/${created.id}`
    let warning = ''
    try {
      if (assignee) await api(`${path}/claim`, 'POST', { worker: assignee })
      else if (status !== 'open') await api(path, 'PATCH', { status })
    } catch (reason) {
      warning = `Created #${created.id}, but could not set ${status}: ${errorText(reason)}`
    }
    try {
      await refresh()
    } catch (reason) {
      warning ||= `Created #${created.id}, but could not refresh: ${errorText(reason)}`
    }
    saving = false
    title = body = acceptance = ''
    files = []
    criteria = false
    if (more && !warning) {
      notice = `Created #${created.id}`
      await tick()
      titleInput?.focus()
    } else {
      priority = undefined
      labels = []
      changeStatus('open')
      close()
      oncreated(created.id, warning)
    }
  }
</script>

<svelte:window onkeydown={open ? handleKeys : undefined} />

{#if open}
  <Modal label="New {noun}" onclose={close}>
    <form class={['issue-composer', expanded && 'expanded']} {@attach attachOnTransfer(addFiles)} onsubmit={(event) => { event.preventDefault(); void create() }}>
      <fieldset disabled={saving}>
        <div class="heading">
          <input bind:this={titleInput} bind:value={title} class="title" aria-label="Issue title" placeholder="Issue title" required autocomplete="off" oninput={() => notice = ''} />
          <Button size="compact" variant="ghost" aria-label={expanded ? 'Restore composer' : 'Expand composer'} aria-pressed={expanded} onclick={() => expanded = !expanded}>
            <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.6" aria-hidden="true">
              <path d={expanded ? 'M3 17l5-5m-5 0h5v5M17 3l-5 5m0-5v5h5' : 'M8 12l-5 5m0-5v5h5M12 8l5-5m-5 0h5v5'} />
            </svg>
          </Button>
          <Button size="compact" variant="ghost" aria-label="Close" title="Close and keep draft" onclick={close}><Icon name="close" size={18} /></Button>
        </div>
        <textarea class="description" aria-label="Description" bind:value={body} placeholder="Add description…" rows="3"></textarea>
        <DraftFiles bind:files disabled={saving} />
        <div class="props">
          <IssueProperty field="Status" options={statuses.map(s => ({ value: s.status, label: s.label }))} selected={[status]} onselect={value => changeStatus(value as TicketStatus)} />
          <IssueProperty field="Priority" options={priorityChoices} selected={[priority === undefined ? '' : String(priority)]} onselect={value => priority = value ? Number(value) : undefined} />
          <IssueProperty field="Assignee" options={workers} selected={[assignee]} onselect={changeAssignee} />
          <IssueProperty field="Labels" options={suggestions} selected={labels} onselect={toggleLabel} />
          <button class="pill more" type="button" aria-expanded={criteria} aria-label="Acceptance criteria" title="Acceptance criteria" onclick={async () => { criteria = !criteria; await tick(); extraInput?.focus() }}>
            {#if acceptance}<Icon name="check" size={15} />Criteria{:else}<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="13" cy="8" r="1.4"/></svg>{/if}
          </button>
        </div>
        {#if criteria}
          <textarea class="extra" bind:this={extraInput} bind:value={acceptance} rows="3" aria-label="Acceptance criteria" placeholder="Acceptance criteria — how will this be verified?"></textarea>
        {/if}
        {#if error}<div role="alert">{error}</div>{/if}
      </fieldset>
      <footer>
        <span class="attach"><AttachmentPicker add={addFiles} disabled={saving} /></span>
        <span role="status">{notice}</span>
        <label class="repeat"><input type="checkbox" role="switch" bind:checked={more} disabled={saving} />Create more</label>
        <Button type="submit" variant="primary" title="Create {noun} (Ctrl/⌘+Enter)" disabled={saving || !title.trim()}>{saving ? 'Creating…' : `Create ${noun}`}</Button>
      </footer>
    </form>
  </Modal>
{/if}

<style>
  form {
    width: min(740px, calc(100vw - 32px));
    max-height: calc(100dvh - 36px);
    display: flex;
    flex-direction: column;
    background: var(--surface-raised);
    --inset: clamp(14px, 3vw, 20px);
  }
  .expanded { width: min(1100px, calc(100vw - 32px)); height: 86dvh; }
  fieldset { display: flex; flex: 1 1 auto; flex-direction: column; min-width: 0; min-height: 0; overflow: auto; border: 0; margin: 0; padding: 17px var(--inset) 16px; gap: 12px; }
  .heading, .props, .pill, footer, .repeat { display: flex; align-items: center; gap: 7px; }
  .heading { gap: 4px; }
  input:not([type=checkbox]), textarea { min-width: 0; padding: 0; border: none; outline: none; background: transparent; color: var(--text); }
  .title { flex: 1; font-size: 21px; font-weight: 600; letter-spacing: -.03em; }
  input::placeholder, textarea::placeholder { color: var(--faint); opacity: 1; }
  .description { width: 100%; font-size: 15px; flex: 1 0 auto; line-height: 1.55; min-height: 76px; resize: none; field-sizing: content; max-height: 48dvh; }
  .expanded .description { max-height: none; flex-basis: 80px; }
  .props { flex-wrap: wrap; }
  .pill {
    position: relative;
    border-radius: var(--r-pill);
    border: 1px solid var(--border);
    background: transparent;
    box-shadow: 0 1px 2px rgb(0 0 0 / .04);
    padding: 0 10px;
    height: 28px;
    font-size: var(--fs-md);
    color: var(--text-2);
    cursor: pointer;
    max-width: 100%;
    gap: 6px;
    transition: background var(--dur-fast), border-color var(--dur-fast);
  }
  .pill:hover, .pill[aria-expanded=true] { background: var(--surface-2); border-color: var(--border-strong); }
  form:global([data-dropping]) { box-shadow: inset 0 0 0 2px var(--accent); border-radius: var(--r-xl); }
  .pill svg { width: 15px; height: 15px; flex: none; }
  .more { padding-inline: 7px; }
  .extra { width: 100%; font-size: var(--fs-md); line-height: 1.5; }
  textarea.extra { padding: 9px 11px; background: var(--surface-sunken); border-radius: var(--r-md); border: 1px solid var(--border); resize: vertical; }
  textarea.extra:focus { border-color: var(--accent-line); }
  [role=alert] { color: var(--danger); }
  footer { flex: none; border-top: 1px solid var(--border-faint); padding: 14px var(--inset); gap: 14px; }
  .attach :global(button) { width: 32px; height: 32px; border: 1px solid var(--border); }
  [role=status] { flex: 1; color: var(--ok); font-size: var(--fs-sm); }
  .repeat { color: var(--text-2); cursor: pointer; white-space: nowrap; }
  input[role=switch] { margin: 0; appearance: none; cursor: pointer; width: 29px; height: 17px; border-radius: 20px; background: var(--border-strong); padding: 3px; transition: background var(--dur); }
  input[role=switch]::after { content: ''; display: block; height: 11px; width: 11px; background: white; border-radius: 50%; box-shadow: 0 1px 2px rgb(0 0 0 / .16); transition: transform var(--dur) var(--ease-out); }
  input[role=switch]:checked { background: var(--accent); }
  input[role=switch]:checked::after { transform: translateX(12px); }
  footer :global(.btn.primary) { border-radius: var(--r-pill); padding-inline: 15px; }
  @media (max-width: 500px) {
    form { width: calc(100vw - 20px); }
    footer { gap: 8px; flex-wrap: wrap; }
    [role=status]:not(:empty) { order: -1; flex-basis: 100%; }
    .repeat { margin-left: auto; font-size: var(--fs-sm); }
    .title { font-size: 18px; }
    .props { gap: 6px; }
    .pill { font-size: var(--fs-sm); }
  }
</style>
