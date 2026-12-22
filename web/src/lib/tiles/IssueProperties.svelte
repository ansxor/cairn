<script lang="ts">
  import { tick } from 'svelte'
  import type { Ticket, TicketPatch, TicketStatus } from '../../../../packages/shared'
  import { api, refresh, state as projectState } from '../store'
  import Icon from '../canvas/Icon.svelte'
  import Button from '../design/Button.svelte'
  import IssueProperty from './IssueProperty.svelte'
  import { errorText, parseLabels } from './util'

  interface Props {
    ticket: Ticket
    ready: boolean
    priorities: string[]
    statuses: { status: TicketStatus; label: string }[]
    ondependency: (id: number) => void
  }

  let { ticket, ready, priorities, statuses, ondependency }: Props = $props()
  const path = $derived(`/api/tickets/${ticket.id}`)
  const blocked = $derived(ticket.status === 'open' && !ready)
  const statusOptions = $derived(statuses
    .filter(s => s.status !== 'claimed' || ready || ticket.status === 'claimed')
    .map(s => ({ value: s.status, label: s.label })))
  const priorityOptions = $derived(priorities.map((label, index) => ({ value: String(index), label })))
  const workers = $derived.by(() => {
    const streams = $projectState?.workstreams ?? []
    const owner = ticket.claimed_by
    if (owner) {
      const label = owner === 'human' ? 'Me' : streams.find(w => w.id === owner)?.name || owner
      return [{ value: owner, label }, { value: '', label: 'Unassign and reopen' }]
    }
    return [
      { value: 'human', label: 'Me' },
      ...streams.filter(w => w.status === 'active' || w.status === 'ready').map(w => ({ value: w.id, label: w.name || w.id })),
      { value: '', label: 'Other worker…' },
    ]
  })
  const tickets = $derived($projectState?.tickets ?? [])
  let pendingLabels = $state.raw<string[]>()
  const selectedLabels = $derived(pendingLabels ?? ticket.labels)
  const suggestions = $derived.by(() => {
    const labels = new Set<string>()
    for (const item of tickets) for (const label of item.labels) labels.add(label)
    if (!labels.size) for (const label of ['Bug', 'Feature', 'Improvement']) labels.add(label)
    for (const label of selectedLabels) labels.add(label)
    return [...labels].map(value => ({ value, label: value }))
  })
  const dependencies = $derived(tickets.filter(t => ticket.deps.includes(t.id)))
  const candidates = $derived(tickets.filter(t => t.id !== ticket.id && !ticket.deps.includes(t.id)))
  let busy = $state(false)
  let error = $state('')
  let showWorker = $state(false)
  let worker = $state('')
  let workerInput = $state<HTMLInputElement>()

  async function change(method: 'PATCH' | 'DELETE' | 'POST', suffix: string, data?: TicketPatch | { worker: string } | { depends_on: number }) {
    if (busy) return
    busy = true
    error = ''
    try {
      await api(path + suffix, method, data)
      await refresh()
      showWorker = false
    } catch (reason) {
      error = errorText(reason)
    } finally {
      busy = false
    }
  }

  function claim(name: string) {
    return change('POST', '/claim', { worker: name })
  }

  function setStatus(status: TicketStatus) {
    if (status === ticket.status) return
    if (status === 'claimed') return claim('human')
    return change('PATCH', '', { status })
  }

  async function assign(name: string) {
    if (name === ticket.claimed_by) return
    if (name) return claim(name)
    if (ticket.claimed_by) return setStatus('open')
    showWorker = true
    await tick()
    workerInput?.focus()
  }

  async function toggleLabel(value: string) {
    const labels = new Set(selectedLabels)
    for (const label of parseLabels(value)) {
      if (!labels.delete(label)) labels.add(label)
    }
    const saving = !!pendingLabels
    pendingLabels = [...labels]
    if (saving) return
    const url = path
    error = ''
    try {
      while (pendingLabels) {
        const next: string[] = pendingLabels
        await api(url, 'PATCH', { labels: next })
        await refresh()
        if (next === pendingLabels) pendingLabels = undefined
      }
    } catch (reason) {
      pendingLabels = undefined
      error = errorText(reason)
    }
  }
</script>

<fieldset class="rail" aria-label="Issue properties" disabled={busy}>
  {#if ready && !showWorker}
    <button type="button" class="claim" title="Claim as me" onclick={() => claim('human')}>
      <Icon name="ticket" size={16} />Claim
    </button>
  {:else if blocked}
    <span class="blocked"><Icon name="link" size={15} />Blocked by dependencies</span>
  {/if}
  <section>
    <h3>Properties</h3>
    <IssueProperty field="Status" options={statusOptions} selected={[ticket.status]} onselect={value => setStatus(value as TicketStatus)} />
    <IssueProperty field="Priority" options={priorityOptions} selected={[String(ticket.priority)]} onselect={value => Number(value) !== ticket.priority && change('PATCH', '', { priority: Number(value) })} />
    {#if ready || ticket.claimed_by}
      <IssueProperty field="Assignee" options={workers} selected={ticket.claimed_by ? [ticket.claimed_by] : []} onselect={assign} />
    {:else}
      <span class="unassigned" title={blocked ? 'Resolve dependencies to assign' : 'Reopen to assign'}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
          <circle cx="8" cy="8" r="6.9" stroke-dasharray="2 2"/><circle cx="8" cy="6" r="2"/><path d="M3.5 13c.6-4.5 8.4-4.5 9 0"/>
        </svg>
        Unassigned
      </span>
    {/if}
    {#if showWorker && ready}
      <form onsubmit={event => { event.preventDefault(); if (worker.trim()) void claim(worker.trim()) }}>
        <input aria-label="Worker" placeholder="Worker name" bind:value={worker} bind:this={workerInput} required autocomplete="off" />
        <Button size="compact" variant="ghost" aria-label="Cancel" onclick={() => showWorker = false}><Icon name="close" size={15} /></Button>
        <Button size="compact" type="submit" variant="outline" aria-label="Claim" title="Claim as worker" disabled={!worker.trim()}><Icon name="check" size={15} /></Button>
      </form>
    {/if}
    {#if ticket.checkout_id}<span class="checkout">Checkout: {ticket.checkout_id}</span>{/if}
  </section>
  <section class="labels">
    {#if selectedLabels.length}<h3>Labels</h3>{/if}
    <IssueProperty field="Labels" options={suggestions} selected={selectedLabels} onselect={toggleLabel} />
  </section>
  <section class="dependencies">
    {#if dependencies.length}<h3>Dependencies</h3>{/if}
    {#each dependencies as dep (dep.id)}
      <div class="dependency">
        <button type="button" class="dep-link" data-ref={'#' + dep.id} title={`Open #${dep.id} — ${dep.title}`} onclick={() => ondependency(dep.id)}>
          <span>#{dep.id} {dep.title}</span><small>{dep.status}</small>
        </button>
        <Button variant="ghost" size="compact" aria-label={`Remove dependency #${dep.id}`} onclick={() => change('DELETE', `/deps/${dep.id}`)}><Icon name="close" size={14} /></Button>
      </div>
    {/each}
    {#if candidates.length}
      <label class="dep-add">
        <Icon name="plus" size={16} />Add dependency
        <select aria-label="Add dependency" onchange={event => {
          const id = Number(event.currentTarget.value)
          event.currentTarget.value = ''
          void change('POST', '/deps', { depends_on: id })
        }}>
          <option value="" disabled selected>Add dependency</option>
          {#each candidates as dep (dep.id)}<option value={dep.id}>#{dep.id} — {dep.title}</option>{/each}
        </select>
      </label>
    {/if}
  </section>
  {#if error}<div role="alert">{error}</div>{/if}
</fieldset>

<style>
  .rail {
    grid-area: properties;
    display: flex;
    align-items: start;
    flex-direction: column;
    gap: 24px;
    color: var(--text-2);
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
    font-size: var(--fs-md);
  }

  section { display: flex; flex-direction: column; align-items: start; gap: 2px; width: 100%; min-width: 0; }
  h3 { margin: 0 0 6px; color: var(--muted); font-size: var(--fs-md); font-weight: 500; }
  .rail :global(.property), .unassigned, .dep-add, .blocked {
    display: flex;
    align-items: center;
    gap: 9px;
    color: var(--text-2);
    padding: 5px 7px;
    margin-left: -7px;
    border-radius: var(--r-sm);
    border: none;
    box-shadow: none;
    height: auto;
    min-height: 31px;
    max-width: 100%;
    font-size: var(--fs-md);
    line-height: 1.45;
  }
  .labels :global(.property .label) { white-space: normal; overflow-wrap: anywhere; }
  .claim {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 32px;
    padding: 0 14px;
    border-radius: var(--r-pill);
    border: 1px solid var(--border-strong);
    background: var(--surface-raised);
    color: var(--text);
    font-weight: 550;
    box-shadow: 0 1px 2px rgb(0 0 0 / .04);
  }
  .claim:hover, .dep-link:hover, .dep-add:hover { background: var(--hover); color: var(--text); }
  .blocked { color: var(--warn); font-size: var(--fs-sm); }
  .unassigned, .checkout { color: var(--muted); }
  .checkout { font-size: var(--fs-sm); }
  form, .dependency { display: flex; align-items: center; gap: 4px; width: 100%; min-width: 0; }
  input { min-width: 0; width: 100%; background: var(--surface-raised); border: 1px solid var(--border); border-radius: var(--r-sm); padding: 5px; }
  .dep-link { padding: 5px 7px; margin-left: -7px; text-align: left; min-width: 0; border: 0; border-radius: var(--r-sm); background: transparent; flex: 1; }
  .dep-link span { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  small { color: var(--muted); text-transform: capitalize; }
  .dep-add { position: relative; }
  .dep-add:focus-within { outline: 1.5px solid var(--accent); }
  select { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; }
  [role=alert] { color: var(--danger); }

  @container issue-detail (width < 590px) {
    .rail, section { flex-direction: row; align-items: center; flex-wrap: wrap; gap: 4px 12px; }
    .rail { border-top: 1px solid var(--border-faint); padding: 12px 0; }
    section { display: contents; }
    h3 { display: none; }
    .rail :global(.property), .unassigned, .dep-add, .blocked { gap: 6px; }
    .claim { height: 29px; padding-inline: 10px; }
    .dependency { max-width: 250px; }
  }
</style>
