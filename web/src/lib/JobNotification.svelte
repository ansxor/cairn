<script lang="ts">
  import { prefersReducedMotion } from 'svelte/motion'
  import { fade } from 'svelte/transition'
  import type { ProjectState } from '../../../packages/shared'
  import Icon from './canvas/Icon.svelte'
  import { jobNotices, openRef, type JobNotice } from './store'

  let { job, project }: { job: JobNotice; project: ProjectState } = $props()
  let hovered = $state(false)
  let focused = $state(false)

  const tile = $derived(project.canvas.tiles.find(t => t.kind === 'agent' && t.target_ref === job.workstreamId))
  const title = $derived.by(() => {
    const stream = project.workstreams.find(ws => ws.id === job.workstreamId)
    const name = job.child || stream?.name || job.workstreamId
    const ticket = !job.child && stream?.ticket_id ? project.tickets.find(t => t.id === stream.ticket_id) : null
    const summary = ticket?.title || job.summary
    return summary && summary !== name ? `${name}: ${summary}` : name
  })

  function dismiss() {
    jobNotices.update(jobs => jobs.filter(entry => entry.id !== job.id))
  }

  function dismissOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    dismiss()
  }

  function open() {
    if (tile) openRef(tile.id)
    dismiss()
  }

  $effect(() => {
    if (hovered || focused) return
    const timer = setTimeout(dismiss, 6500)
    return () => clearTimeout(timer)
  })
</script>

{#if tile}
  <div
    class="job"
    data-status={job.status}
    role="group"
    onpointerenter={() => hovered = true}
    onpointerleave={() => hovered = false}
    onfocusin={() => focused = true}
    onfocusout={() => focused = false}
    out:fade|global={{ duration: prefersReducedMotion.current ? 0 : 160 }}
  >
    <button type="button" class="open" aria-label="Open {title} · {job.status}" onclick={open} onkeydown={dismissOnEscape}>
      <span class="mark">
        <Icon name="logo" size={16} />
        <span class="badge"><Icon name={job.status === 'Finished' ? 'check' : job.status === 'Failed' ? 'close' : 'minus'} size={11} /></span>
      </span>
      <span class="copy">
        <strong {title}>{title}</strong>
        <span>{job.status}</span>
      </span>
    </button>
    <button type="button" class="dismiss" aria-label="Dismiss notification for {title}" onclick={dismiss} onkeydown={dismissOnEscape}>
      <Icon name="close" size={14} />
    </button>
  </div>
{/if}

<style>
  .job {
    position: relative;
    pointer-events: auto;
    border-radius: 18px;
    border: 1px solid color-mix(in oklab, var(--border-strong) 72%, transparent);
    background: color-mix(in oklab, var(--surface-raised) 82%, transparent);
    backdrop-filter: blur(20px) saturate(125%);
    box-shadow: 0 1px 0 rgb(255 255 255 / 0.08) inset, 0 9px 24px -6px rgb(0 0 0 / 0.2);
    animation: arrive var(--dur-slow) var(--ease-out);
  }

  button {
    display: flex;
    align-items: center;
    border: none;
    background: transparent;
  }

  .open {
    width: 100%;
    min-height: 58px;
    padding: 10px 38px 10px 15px;
    gap: 15px;
    text-align: left;
    border-radius: inherit;
  }

  .open:hover { background: var(--hover); }

  .mark, .badge {
    display: grid;
    place-items: center;
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.15);
  }

  .mark {
    position: relative;
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 7px;
    background: linear-gradient(var(--surface-raised), var(--surface-2));
    color: var(--text-bright);
  }

  .badge {
    position: absolute;
    right: -5px;
    bottom: -5px;
    width: 15px;
    height: 15px;
    border-radius: 50%;
    background: var(--ok);
    color: var(--surface);
  }

  .badge :global(svg) { stroke-width: 2.6; }
  [data-status='Failed'] .badge { background: var(--danger); }
  [data-status='Aborted'] .badge { background: var(--warn); }

  .copy {
    display: grid;
    min-width: 0;
    color: var(--text-2);
    font-size: var(--fs-md);
    line-height: 17px;
  }

  strong {
    color: var(--text);
    font-weight: 570;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dismiss {
    position: absolute;
    right: 7px;
    top: 7px;
    justify-content: center;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    color: var(--muted);
    transition: opacity var(--dur) var(--ease-out);
  }

  .dismiss:hover {
    background: var(--active);
    color: var(--text);
  }

  @media (hover: hover) {
    .job:not(:hover, :focus-within) .dismiss { opacity: 0; }
  }

  @keyframes arrive {
    from { opacity: 0; transform: translateX(12px); }
  }
</style>
