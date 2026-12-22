<script lang="ts">
  import type { ChatHistory } from './chatHistory'
  import ChatMessage from './ChatMessage.svelte'
  import ToolActivity from './ToolActivity.svelte'
  import AgentWidget from './AgentWidget.svelte'

  let { chat, query, current, onmatches }: { chat: ChatHistory; query: string; current: number; onmatches: (count: number) => void } = $props()
  type Row = ChatHistory['rows'][number]
  const date = $derived(new Date(chat.date))
  const term = $derived(query.toLowerCase().trim())
  const matches = $derived.by(() => {
    const results: Row[] = []
    if (!term) return results
    const has = (value?: string) => value?.toLowerCase().includes(term)
    for (const row of chat.rows) {
      if (row.kind === 'tools' ? row.calls.some(call => has(call.name) || has(call.input) || has(call.output) || has(call.diff))
        : row.kind === 'thread' ? has(row.id) || has(row.task) || has(row.output) || has(JSON.stringify(row.rows))
        : row.kind === 'widget' ? has(row.title) || has(row.html) : has(row.text) || ('attachments' in row && has(row.attachments))) results.push(row)
    }
    return results
  })
  const active = $derived(matches[current])
  let root: HTMLDivElement
  $effect(() => onmatches(matches.length))
  $effect(() => {
    if (active) root.querySelector('.match')?.scrollIntoView({ block: 'center' })
  })
</script>

{#snippet rows(items: Row[], nested: boolean, reveal: boolean)}
  {#each items as row, i (i)}
    {const selected = $derived(row === active)}
    <div class={['entry', { match: selected }]}>
      {#if row.kind === 'tools'}
        <ToolActivity calls={row.calls} reveal={selected || reveal} />
      {:else if row.kind === 'thread'}
        <details open={selected || items.length === 1}>
          <summary>{row.id} <small>{row.status}</small></summary>
          <div class="thread">
            {#if row.task && !row.rows.some(r => r.kind === 'user' && r.text === row.task)}<ChatMessage role="user" text={row.task} markdown />{/if}
            {@render rows(row.rows, true, selected)}
            {#if row.output && !row.rows.some(r => r.kind === 'assistant' && r.text === row.output)}<ChatMessage role="assistant" text={row.output} images={chat.images} />{/if}
          </div>
        </details>
      {:else if row.kind === 'widget'}
        <AgentWidget title={row.title} html={row.html} />
      {:else if row.kind === 'note'}
        <small>{row.text}</small>
      {:else}
        <ChatMessage role={row.kind} text={row.text} attachments={row.attachments} error={row.error} images={chat.images} markdown={nested} />
      {/if}
    </div>
  {/each}
{/snippet}

<div class="chat-history" bind:this={root} role="region" aria-label="Saved conversation">
  <header>
    <strong>{chat.title}</strong>
    <small>{[date.toLocaleString(), ...chat.context].join(' · ')}</small>
  </header>
  {@render rows(chat.rows, false, false)}
</div>

<style>
  .chat-history, .entry, .thread { display: flex; flex-direction: column; min-width: 0; }
  .chat-history { margin: auto; max-width: 740px; gap: 20px; color: var(--text); font-size: 14px; overflow-wrap: anywhere; }
  header { display: grid; gap: 6px; padding-bottom: 14px; border-bottom: 1px solid var(--border-faint); }
  strong { font-size: 17px; letter-spacing: -.02em; }
  small { color: var(--muted); font-size: 12px; font-weight: 400; }
  summary { cursor: pointer; font-weight: 550; font-size: 13px; }
  summary small { margin-left: 6px; }
  .thread { gap: 16px; padding: 4px 0 12px 14px; border-left: 2px solid var(--border); margin-top: 12px; }
  .match { outline: 2px solid var(--accent-line); outline-offset: 5px; border-radius: 8px; }
</style>
