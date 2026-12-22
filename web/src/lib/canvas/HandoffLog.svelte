<script lang="ts">
  import { onMount, tick } from 'svelte'
  import Modal from '../design/Modal.svelte'
  import Button from '../design/Button.svelte'
  import { onAgent } from '../store'
  import Icon from './Icon.svelte'
  import type { HandoffEvent, JudgeStats } from '../../../../packages/shared/discussion'

  interface Props {
    agent: string
    source: string
    target: string
    events: HandoffEvent[]
    count: number
    oncheck?: () => void
    onretry?: () => void
    busy: boolean
    judge?: JudgeStats
    rule: string
    onrule?: (value: string) => void
    onreview: () => void
    ondisconnect: () => void
    onclose: () => void
  }
  let { agent, source, target, events, count, busy, judge, rule, onrule, oncheck, onretry, onreview, ondisconnect, onclose }: Props = $props()
  let editing = $state(false)
  let draft = $state('')
  let session = $state(false)
  let log: HTMLDivElement
  let follow = true
  const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  const feed = $state<{ label: string; text: string; time?: number }[]>([])

  onMount(() => onAgent(target, event => {
    switch (event.type) {
      case 'SessionStart': feed.length = 0; break
      case 'UserPrompt': feed.push({ label: 'You', text: [event.text, event.attachments].filter(Boolean).join('\n') }); break
      case 'AssistantDelta': {
        const last = feed.at(-1)
        if (last?.label === 'Assistant') last.text += event.text
        else feed.push({ label: 'Assistant', text: event.text })
        break
      }
      case 'PromptRejected': feed.push({ label: 'Rejected', text: event.error }); break
      case 'StatusChange': feed.push({ label: event.status, text: event.detail ?? '' }); break
      case 'ToolCall': {
        if (!event.done && !event.input) return
        const result = event.done ? event.failed ? ' · failed' : ' · result' : ''
        feed.push({ label: event.name + result, time: event.time, text: [event.input, event.output, event.diff].filter(Boolean).join('\n') })
        break
      }
      case 'Subagent': feed.push({ label: event.id, time: event.time, text: [event.status, event.intent ?? event.task, event.output].filter(Boolean).join(' · ') }); break
      default: return
    }
    if (feed.length > 500) feed.shift()
  }))

  $effect(() => {
    if (session) { void feed.length; void feed.at(-1)?.text }
    else void events.at(-1)
    if (follow) void tick().then(() => { if (log) log.scrollTop = log.scrollHeight })
  })
</script>

<Modal label="Agent log" {onclose}>
  <section>
    <header>
      <Icon name="agent" size={16} />
      <strong>Agent log</strong>
      <span>{source} → {agent}</span>
      <Button variant="ghost" size="compact" aria-label="Close agent log" onclick={onclose}><Icon name="close" size={16} /></Button>
    </header>
    <nav>
      <button type="button" aria-pressed={!session} onclick={() => { follow = true; session = false }}>Handoffs</button>
      <button type="button" aria-pressed={session} onclick={() => { follow = true; session = true }}>Coding agent</button>
    </nav>
    {#if !session && onrule}
      <div class="judge">
        {#if judge}
          <span>{judge.reply} reply · {judge.wait} wait · {judge.tokens.toLocaleString()} tokens{judge.cost ? ` · $${judge.cost.toFixed(4)}` : ''}</span>
          {#if judge.failures}<span class={{ warn: judge.streak >= 3 }}>{judge.failures} errors{judge.streak >= 3 ? ` · ${judge.streak} in a row` : ''}</span>{/if}
        {/if}
        <Button variant="ghost" onclick={() => { draft = rule; editing = !editing }}>{editing ? 'Cancel' : 'Watch rule'}</Button>
      </div>
      {#if editing}
        <form onsubmit={event => { event.preventDefault(); onrule?.(draft); editing = false }}>
          <textarea aria-label="Watch rule" placeholder="Use project instructions, or specify what matters on this connection…" maxlength="4000" rows="3" bind:value={draft}></textarea>
          <Button type="submit">Apply rule</Button>
        </form>
      {/if}
    {/if}
    {#if session && feed.length === 1 && feed[0].label === 'idle'}
      <div class="notice">{count ? 'A draft is ready. Review it before sending to the agent.' : 'No prompt yet. Only approved handoffs reach the coding agent.'}</div>
    {/if}
    <div class="log" role="log" aria-label={session ? 'Coding agent events' : 'Handoff events'} bind:this={log}
      onscroll={({ currentTarget: el }) => follow = el.scrollHeight - el.scrollTop - el.clientHeight < 30}>
      {#if session}
        {#each feed as row}
          <div class="line">
            <time>{row.time ? clock.format(row.time) : ''}</time>
            <div><b>{row.label}</b>{#if row.text}<pre>{row.text}</pre>{/if}</div>
          </div>
        {:else}<p>No events from this session yet.</p>{/each}
      {:else}
        {#each events as row}
          <div class="line">
            <time>{clock.format(row.at)}</time>
            <div><b>{row.action}</b> {row.message}</div>
          </div>
        {:else}<p>Waiting for new activity on this connection.</p>{/each}
      {/if}
    </div>
    <footer>
      <Button variant="ghost" onclick={ondisconnect}>Disconnect</Button>
      {#if busy}
        <span role="status">Pi is reading the discussion…</span>
      {:else if onretry}
        <Button onclick={onretry}>Try again</Button>
      {/if}
      {#if count}
        <Button variant="primary" onclick={onreview}>Review handoff ({count})</Button>
      {:else if oncheck && !busy && !onretry}
        <Button onclick={() => { session = false; follow = true; oncheck?.() }}>Check recent notes</Button>
      {/if}
    </footer>
  </section>
</Modal>

<style>
  section { width: min(640px, 100vw - 34px); height: min(478px, 100dvh - 36px); display: flex; flex-direction: column; font-size: 13px; }
  header, nav, footer { display: flex; align-items: center; gap: 8px; padding: 12px 16px; }
  header strong { white-space: nowrap; font-size: 14px; }
  header span { font-size: 11px; color: var(--muted); margin-right: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  nav { padding-block: 0; border-bottom: 1px solid var(--border); gap: 16px; }
  nav button { padding: 6px 0 9px; color: var(--muted); background: none; border: 0; border-bottom: 2px solid transparent; font: inherit; font-size: 12px; }
  nav button[aria-pressed=true] { color: var(--text); border-bottom-color: var(--accent); }
  .log { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; color: var(--text-2); padding: 9px 16px; background: var(--surface); }
  .line { display: grid; grid-template-columns: 62px 1fr; gap: 8px; padding-block: 5px; font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }
  time, pre { font: 11px/1.6 var(--mono, monospace); color: var(--muted); }
  pre { white-space: pre-wrap; margin: 2px 0 0; color: inherit; }
  b { margin-right: 6px; color: var(--text); font-weight: 600; }
  p { color: var(--muted); }
  .notice { color: var(--muted); font-size: 12px; padding: 10px 16px 0; }
  .judge, form { --button-height: 28px; display: flex; align-items: center; gap: 8px; padding: 6px 16px; color: var(--muted); font-size: 11px; }
  .judge { flex-wrap: wrap; }
  .judge span:first-child { margin-right: auto; }
  .warn { color: var(--danger); }
  textarea { flex: 1; min-width: 0; resize: vertical; font: inherit; color: var(--text); padding: 8px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); }
  footer { justify-content: space-between; border-top: 1px solid var(--border); flex-wrap: wrap; }
</style>
