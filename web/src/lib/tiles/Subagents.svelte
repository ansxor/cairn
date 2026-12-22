<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity'
  import Icon from '../canvas/Icon.svelte'
  import { formatCost, formatTokens } from './util'
  import { isRunning, type Child } from './subagent'

  let { agents, active, preview = $bindable(''), working, onopen, onstop, ontape }: {
    agents: Child[]
    active: string
    preview: string
    working: boolean
    onopen: (id: string) => void
    onstop: (id: string) => void
    ontape: () => void
  } = $props()

  const dismissed = new SvelteSet<string>()
  const visible = $derived(agents.filter(c => !dismissed.has(c.id) || isRunning(c) || c.id === preview || c.id === active))
  const live = $derived(visible.filter(isRunning).length)
  const selected = $derived(visible.find(c => c.id === preview))
  let unfolded = $state<boolean>()
  let confirm = $state('')
  let now = $state(Date.now())
  const open = $derived(!!active || !!selected || (unfolded ?? !!(live || working)))
  const duration = (child: Child) => (Math.max(0, child.ended && child.durationMs != null ? child.durationMs : (child.ended ?? now) - child.started) / 1000).toFixed(1) + 's'
  const model = (child: Child) => child.model?.split('/').at(-1)?.replace(/:([^:]+)$/, ' · $1') ?? child.agent

  $effect(() => {
    if (!live) return
    const timer = setInterval(() => now = Date.now(), 250)
    return () => clearInterval(timer)
  })

  function back() {
    if (preview) preview = ''
    else {
      onopen('')
      unfolded = false
    }
  }
</script>

{#snippet face(child: Child)}
  <div class="name">
    {#if child.status === 'completed'}<Icon name="check" size={13} />{:else}<i></i>{/if}
    {#if active === child.id}<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-label="Current thread"><path d="M1 8Q8-2 15 8Q8 18 1 8Z"/><circle cx="8" cy="8" r="2"/></svg>{/if}
    <strong>{child.id}</strong><span class="time">{duration(child)}/{child.tools ?? 0}</span>
    <svg width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 16 16" aria-label="Tools"><circle cx="8" cy="8" r="5"/><circle cx="8" cy="8" r="1.8"/><path d="M8 0v3m0 10v3M0 8h3m10 0h3M2 2l2 2m8 8 2 2M2 14l2-2m8-8 2-2"/></svg>
  </div>
  <div class="line">{isRunning(child) ? child.intent || 'Thinking' : child.output || child.status}</div>
  {#if isRunning(child)}<div class="line">{model(child)}</div>{:else}<span class="result">{child.status === 'completed' ? 'Result' : child.status}</span>{/if}
{/snippet}

{#if visible.length}
  <section class={['rail', open && 'open']} aria-label="Subagents" {@attach node => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); back() }
    }
    node.addEventListener('keydown', escape)
    return () => node.removeEventListener('keydown', escape)
  }}>
    {#if !open}
      <button type="button" class="folded" aria-label="Show {visible.length} subagents" onclick={() => unfolded = true}>
        {#if live}<i></i>{live}{:else}<Icon name="check" size={12} />{visible.length}{/if}
      </button>
      <div class="quick" data-state={visible[0].status}>{@render face(visible[0])}<div class="guide">↵ unfold · esc back</div></div>
    {:else}
      {#if selected}
        <div class="preview" data-state={selected.status}>
          <div class="meta">
            <i></i><strong>{selected.id}</strong>
            <span class="stats">{selected.agent} · {model(selected)} · {selected.tools ?? 0} tools{#if selected.percent != null} · {selected.percent}%{:else if selected.tokens} · {formatTokens(selected.tokens)} tokens{/if}{#if selected.cost != null} · {formatCost(selected.cost)}{/if}</span>
            <span class="time">{duration(selected)}</span>
            <button type="button" onclick={() => onopen(selected!.id)}>Open ↵</button>
            {#if isRunning(selected)}
              <button type="button" onclick={() => { if (confirm === selected?.id) onstop(confirm); else confirm = selected?.id ?? '' }}>{confirm === selected.id ? 'Confirm stop' : 'Stop'}</button>
            {:else}
              <button type="button" onclick={() => { dismissed.add(preview); if (active === preview) onopen(''); preview = '' }}>Dismiss</button>
            {/if}
            <button type="button" aria-label="Close preview" onclick={back}><Icon name="close" size={14} /></button>
          </div>
          {#if selected.task}<div class="line" title={selected.task}>{selected.task}</div>{/if}
          {#each selected.steps as step, i (i)}
            <div class="step"><span>{step.failed ? '×' : step.ended ? '✓' : '·'}</span>{step.name}<span class="line">{step.label}</span></div>
          {/each}
        </div>
      {/if}
      <div class="strip">
        {#if active}<button type="button" class="main" onclick={() => { preview = ''; back() }}>Main</button>{/if}
        <div class="cards">
          {#each visible as child (child.id)}
            <button type="button" class="worker" data-state={child.status} data-thread={child.id === active} aria-label="Preview {child.id}" aria-expanded={preview === child.id}
              onclick={event => {
                confirm = ''
                if (event.detail === 2) onopen(child.id)
                else preview = child.id === preview ? '' : child.id
              }}
              onkeydown={event => { if (event.key === 'Enter' && preview === child.id) { event.preventDefault(); onopen(child.id) } }}>
              {@render face(child)}
            </button>
          {/each}
        </div>
      </div>
      <div class="footer">
        <button class="segments" type="button" aria-label={active ? 'Return to main' : 'Fold subagents'} onclick={back}>
          {#each visible as child (child.id)}<span data-state={child.status}></span>{/each}
        </button>
        <button type="button" class="count" aria-label="Fold subagents" onclick={() => { preview = ''; back() }}>{#if live}<i></i>{live}{:else}<Icon name="check" size={11} />{visible.length}{/if}</button>
        <button type="button" onclick={ontape}>Tape</button>
      </div>
    {/if}
  </section>
{/if}

<style>
  .rail { --ink: light-dark(#107878, #66d0c8); position: relative; margin: 0 8px; font-size: 11.5px; color: var(--muted); white-space: nowrap; }
  [data-state=completed] { --ink: var(--ok); }
  [data-state=failed], [data-state=aborted] { --ink: var(--danger); }
  .open { border: 1px solid var(--border); border-radius: 15px 15px 0 0; background: var(--surface-raised); margin-bottom: -15px; padding-bottom: 15px; }
  button { display: flex; align-items: center; justify-content: center; gap: 3px; padding: 1px 5px; border: 0; color: inherit; background: transparent; font: inherit; border-radius: 5px; }
  button:hover, button:focus-visible { color: var(--text); background: var(--hover); }
  .folded { min-height: 21px; }
  .quick { display: none; position: absolute; z-index: 4; bottom: 100%; left: 0; width: min(280px,100%); padding: 9px 12px; border: 1px solid var(--border); background: var(--surface-raised); box-shadow: var(--shadow-pop); border-radius: 14px; }
  .folded:is(:hover,:focus-visible) + .quick { display: block; }
  .guide { margin-top: 4px; }
  .preview { background: color-mix(in oklab, var(--ink) 9%, var(--surface-raised)); border-radius: 14px 14px 0 0; min-height: min(152px, 24cqh); max-height: 32cqh; overflow: auto; padding: 8px 12px; }
  .meta, .name, .step, .strip, .cards, .footer { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .meta, .step { min-height: 22px; }
  .stats, .line, strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .line { line-height: 18px; }
  .time { margin-left: auto; font-variant-numeric: tabular-nums; }
  .name { gap: 4px; line-height: 19px; }
  .name :global(.icon), .step > span:first-child { color: var(--ink); }
  strong { color: var(--text); font-size: 12.5px; font-weight: 530; }
  i { width: 7px; height: 7px; border-radius: 50%; background: var(--ink); flex: none; }
  .strip { gap: 0; }
  .cards { flex: 1; align-items: stretch; overflow: auto; gap: 0; scrollbar-width: thin; border-radius: 14px 14px 0 0; }
  .main { writing-mode: vertical-rl; transform: rotate(180deg); padding: 7px 3px; color: var(--text); }
  .worker { display: block; flex: 1 0 min(180px, 100%); text-align: left; height: 64px; padding: 4px 12px; border-radius: 0; color: var(--text-2); }
  .worker[aria-expanded=true] { background: var(--hover); box-shadow: inset 0 0 0 1px var(--ink); }
  .worker[data-thread=true] { background: var(--warn-soft); box-shadow: inset 0 0 0 1px var(--warn); }
  .result { border-radius: 4px; border: 1px solid color-mix(in oklab, var(--ink) 30%, transparent); padding: 0 4px; font-size: 10.5px; color: var(--ink); background: color-mix(in oklab, var(--ink) 8%, transparent); }
  .footer { height: 16px; padding: 0 8px 0 14px; font-size: 11px; }
  .segments { flex: 1; gap: 1px; height: 100%; }
  .segments span { height: 3px; flex: 1; background: var(--ink); border-radius: 2px; }
  .count { color: var(--ink); }
  @container agent (max-width: 520px) { .meta { flex-wrap: wrap; } .stats { order: 1; width: 100%; } }
  @container agent (max-height: 390px) { .preview { position: absolute; bottom: 100%; left: -1px; right: -1px; z-index: 3; box-shadow: var(--shadow-pop); } }
</style>
