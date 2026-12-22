<script lang="ts">
  import { onMount } from 'svelte'
  import type { Ticket, TicketComment, TimelineEvent } from '../../../../packages/shared'
  import { api, refresh, state as projectState } from '../store'
  import { issueWatches, toggleWatch } from '../issueWatches'
  import Icon from '../canvas/Icon.svelte'
  import AttachmentPicker from './AttachmentPicker.svelte'
  import DraftFiles from './DraftFiles.svelte'
  import { attachOnTransfer, uploadFiles, type DraftFile } from './attachments'
  import IssueText from './IssueText.svelte'
  import { errorText, formatDateTime } from './util'

  let { ticket }: { ticket: Ticket } = $props()
  const path = $derived(`/api/tickets/${ticket.id}/comments`)
  const updated = $derived(ticket.updated_at)
  const watching = $derived($issueWatches.has(ticket.id))
  let now = $state(Date.now())
  let comments = $state.raw<TicketComment[]>([])
  let loadError = $state('')
  let comment = $state('')
  let files = $state<DraftFile[]>([])
  let posting = $state(false)
  let postError = $state('')
  const canPost = $derived(!posting && (comment.trim() !== '' || files.length > 0))

  interface Entry {
    key: string
    time: number
    actor: string
    action: string
    body?: string
  }

  function actionLabel(event: TimelineEvent): string {
    const payload = JSON.parse(event.payload_json)
    switch (payload.action) {
      case 'create': return 'created'
      case 'claim': return 'claimed this'
      case 'release': return 'released this'
      case 'dependency_add': return `added dependency #${payload.depends_on}`
      case 'dependency_remove': return `removed dependency #${payload.depends_on}`
      case 'comment': return ''
      case 'update': {
        if (payload.changes.status) return `changed status to ${payload.changes.status}`
        const fields = Object.keys(payload.changes).map(key => key === 'body' ? 'description' : key === 'acceptance' ? 'acceptance criteria' : key)
        return `updated ${fields.join(', ')}`
      }
      default: return event.summary
    }
  }

  const activity = $derived.by(() => {
    const entries: Entry[] = []
    let creator = ''
    for (const event of $projectState?.timeline ?? []) {
      if (event.kind !== 'ticket_change' || event.ref_id !== `#${ticket.id}`) continue
      const action = actionLabel(event)
      if (action === 'created') creator = event.actor
      else if (action) entries.push({ key: `event-${event.id}`, time: event.ts, actor: event.actor, action })
    }
    for (const row of comments) {
      entries.push({ key: `comment-${row.id}`, time: row.created_at, actor: row.author, action: '', body: row.body })
    }
    entries.sort((a, b) => a.time - b.time)
    entries.unshift({ key: 'created', time: ticket.created_at, actor: creator, action: creator ? 'created' : 'Created' })
    return entries
  })

  onMount(() => {
    const timer = setInterval(() => now = Date.now(), 60_000)
    return () => clearInterval(timer)
  })

  function age(time: number) {
    const minutes = Math.floor((now - time) / 60_000)
    if (minutes < 1) return 'just now'
    if (minutes < 60) return `${minutes}m ago`
    if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`
    return formatDateTime(time)
  }

  $effect(() => {
    void updated
    let active = true
    loadError = ''
    api<TicketComment[]>(path).then(rows => {
      if (active) comments = rows
    }, reason => {
      if (active) loadError = errorText(reason)
    })
    return () => active = false
  })

  function addFiles(list: FileList) {
    if (!posting) for (const file of list) files.push({ file })
  }

  async function post() {
    if (!canPost) return
    const url = path
    posting = true
    postError = ''
    try {
      const refs = await uploadFiles(files)
      const body = [comment.trim(), refs].filter(Boolean).join('\n\n')
      await api(url, 'POST', { body })
      comment = ''
      files = []
      await refresh()
    } catch (reason) {
      postError = errorText(reason)
    } finally {
      posting = false
    }
  }
</script>

{#snippet avatar(actor: string)}
  <span class="avatar" aria-hidden="true">
    {#if actor}{actor === 'human' ? 'Y' : actor.slice(0, 1).toUpperCase()}{:else}<Icon name="ticket" size={14} />{/if}
  </span>
{/snippet}

<section class="activity">
  <header>
    <h3>Activity</h3>
    <button class="subscribe" type="button" aria-pressed={watching} title={watching ? 'Remove from Subscribed on this device' : 'Show in Subscribed on this device'} onclick={() => toggleWatch(ticket.id)}>
      {watching ? 'Unsubscribe' : 'Subscribe'}
    </button>
    {#if watching}{@render avatar('human')}{/if}
  </header>
  <ol>
    {#each activity as entry (entry.key)}
      <li>
        {@render avatar(entry.actor)}
        <div>
          {#if entry.actor}<strong>{entry.actor === 'human' ? 'You' : entry.actor}</strong>{/if}
          {entry.action} <span aria-hidden="true">·</span> <time title={formatDateTime(entry.time)}>{age(entry.time)}</time>
          {#if entry.body !== undefined}<div class="comment"><IssueText text={entry.body} /></div>{/if}
        </div>
      </li>
    {/each}
  </ol>
  {#if loadError}<div role="alert">{loadError}</div>{/if}
  <form aria-label="Comment" {@attach attachOnTransfer(addFiles)} onsubmit={event => { event.preventDefault(); void post() }}>
    <DraftFiles bind:files disabled={posting} />
    <div class="compose">
      {@render avatar('human')}
      <textarea rows="1" aria-label="Add a comment" placeholder="Leave a comment…" bind:value={comment} disabled={posting} onkeydown={event => {
        if (!event.isComposing && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          void post()
        }
      }}></textarea>
      <AttachmentPicker add={addFiles} disabled={posting} />
      <button type="submit" aria-label="Comment" title="Comment (Ctrl/⌘+Enter)" disabled={!canPost}>
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 16V4m-5 5 5-5 5 5" /></svg>
      </button>
    </div>
  </form>
  {#if postError}<div role="alert">{postError}</div>{/if}
</section>

<style>
  .activity { grid-area: activity; min-width: 0; border-top: 1px solid var(--border-faint); padding-top: 20px; }
  header, .compose, li { display: flex; align-items: center; gap: 8px; }
  h3 { margin: 0 auto 0 0; font-size: var(--fs-lg); font-weight: 600; letter-spacing: -.015em; }
  button { padding: 0; border: 0; background: transparent; color: var(--text-2); }
  .subscribe { border-radius: var(--r-sm); padding: 6px; font-size: var(--fs-md); }
  .subscribe:hover { background: var(--hover); color: var(--text); }
  ol { list-style: none; margin: 18px 0; padding: 0; }
  li { position: relative; align-items: start; gap: 10px; color: var(--muted); font-size: var(--fs-md); line-height: 20px; }
  li:not(:last-child) { padding-bottom: 17px; }
  li:not(:last-child)::after { content: ''; position: absolute; width: 1px; background: var(--border-faint); left: 10px; top: 24px; bottom: 4px; }
  .avatar { display: grid; place-items: center; width: 20px; height: 20px; flex: none; border-radius: 50%; background: var(--accent-soft); color: var(--accent); font-size: 10px; font-weight: 650; }
  strong { color: var(--text-2); font-weight: 550; }
  time { font-size: var(--fs-sm); }
  .comment { font-size: 14px; margin-top: 4px; color: var(--text); line-height: 1.55; }
  form { border: 1px solid var(--border); border-radius: 12px; background: var(--surface-raised); box-shadow: 0 1px 3px rgb(0 0 0 / .04); }
  form:focus-within { border-color: var(--border-strong); }
  form:global([data-dropping]) { border-color: var(--accent); }
  .compose { padding: 9px 10px 9px 13px; gap: 5px; align-items: end; }
  .compose .avatar { margin: 4px 5px 4px 0; align-self: start; }
  textarea { min-width: 0; flex: 1; min-height: 28px; max-height: 36dvh; field-sizing: content; resize: none; padding: 4px 0; font-size: 14px; line-height: 20px; outline: none; background: transparent; border: none; }
  textarea::placeholder { color: var(--faint); }
  button[type=submit] { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; }
  button[type=submit]:enabled { background: var(--accent); color: var(--on-accent); }
  button[type=submit]:enabled:hover { background: var(--accent-hover); }
  button[type=submit]:disabled { color: var(--muted); }
  [role=alert] { color: var(--danger); margin: 8px 0; }
  @container issue-detail (width < 360px) {
    .compose { gap: 2px; padding-inline: 8px; }
    .compose .avatar { display: none; }
  }
</style>
