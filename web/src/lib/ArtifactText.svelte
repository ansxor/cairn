<script lang="ts">
  import { tick } from 'svelte'
  import type { Asset } from '../../../packages/shared'
  import Icon from './canvas/Icon.svelte'
  import Button from './design/Button.svelte'
  import { errorMessage, transcriptUpdate } from './store'
  import AgentReply from './tiles/AgentReply.svelte'
  import ChatHistory from './tiles/ChatHistory.svelte'
  import { isChatFile, readChat } from './tiles/chatHistory'

  let { asset }: { asset: Asset } = $props()
  const markdown = $derived(asset.mime === 'text/markdown' || /\.(md|markdown)$/i.test(asset.filename))
  let text = $state<string>()
  let error = $state('')
  let query = $state('')
  let current = $state(0)
  let mark = $state<HTMLElement>()
  let chatMatches = $state(0)
  const chat = $derived(text && isChatFile(asset) ? readChat(text) : undefined)
  const matches = $derived.by(() => {
    if (chat || !query || !text) return []
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
    return Array.from(text.matchAll(pattern), match => match.index)
  })
  const count = $derived(chat ? chatMatches : matches.length)
  const index = $derived(matches[current])

  $effect(() => {
    const controller = new AbortController()
    const src = `/api/assets/${encodeURIComponent(asset.id)}`
    let loading = false
    let changed = false
    async function load() {
      if (loading) { changed = true; return }
      loading = true
      try {
        const response = await fetch(src, { signal: controller.signal })
        if (!response.ok) throw new Error(`Could not read file (${response.status})`)
        const next = await response.text()
        if (controller.signal.aborted) return
        error = ''
        text = next
      } catch (err) {
        if (!controller.signal.aborted) error = errorMessage(err)
      } finally {
        loading = false
        if (changed && !controller.signal.aborted) { changed = false; void load() }
      }
    }
    const unsubscribe = asset.transcript ? transcriptUpdate.subscribe(update => {
      if (update?.id === asset.id) void load()
    }) : undefined
    if (!loading) void load()
    return () => { controller.abort(); unsubscribe?.() }
  })

  async function find(position: number) {
    current = count ? (position + count) % count : 0
    await tick()
    mark?.scrollIntoView({ block: 'center' })
  }
</script>

<div class="find">
  <Icon name="search" size={15} />
  <input type="search" placeholder={chat ? 'Find in conversation' : markdown ? 'Find in Markdown source' : 'Find in file'} aria-label="Find in file"
    value={query} disabled={!text} oninput={event => { query = event.currentTarget.value; void find(0) }}
    onkeydown={event => { if (event.key === 'Enter') void find(current + (event.shiftKey ? -1 : 1)) }}>
  {#if query}
    <span role="status">{count ? `${current + 1} / ${count}` : 'No matches'}</span>
    <Button size="compact" variant="ghost" aria-label="Previous match" disabled={!count} onclick={() => find(current - 1)}><Icon name="expand" /></Button>
    <Button size="compact" variant="ghost" aria-label="Next match" disabled={!count} onclick={() => find(current + 1)}><Icon name="collapse" /></Button>
  {/if}
</div>
<article>
  {#if error}
    <span role="alert">{error}</span>
  {:else if !text}
    <span role="status">{text === undefined ? 'Loading file…' : 'Empty file'}</span>
  {:else if chat}
    <ChatHistory {chat} {query} {current} onmatches={n => chatMatches = n} />
  {:else if index !== undefined}
    <pre>{text.slice(0, index)}<mark bind:this={mark}>{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length)}</pre>
  {:else if markdown && !query}
    <AgentReply {text} />
  {:else}
    <pre>{text}</pre>
  {/if}
</article>

<style>
  .find { display: flex; align-items: center; gap: 4px; padding: 4px 14px; border-bottom: 1px solid var(--border); color: var(--muted); font-size: var(--fs-sm); }
  input { flex: 1; min-width: 0; height: 28px; border: 0; background: none; color: var(--text); }
  article { flex: 1; min-height: 0; overflow: auto; padding: clamp(14px, 4cqw, 36px); background: var(--surface); user-select: text; }
  pre { margin: 0; font: var(--fs-sm)/1.6 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
  mark { color: var(--on-accent); background: var(--accent); }
</style>
