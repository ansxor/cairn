<script lang="ts">
  import type { AgentMessage, Tile } from '../../../../packages/shared'
  import { state as projectState, api, refresh } from '../store'
  import LinkText from './LinkText.svelte'
  import { errorText, formatDateTime, formatTime } from './util'

  interface Props {
    tile: Tile
    focused?: boolean
    zoom?: number
  }

  let { tile, focused = false }: Props = $props()

  let overrideChannel = $state<string | null>(null)
  let composer = $state('')
  let sending = $state(false)
  let error = $state('')
  let stick = $state(true)
  let scroller = $state<HTMLDivElement | null>(null)

  const ui = { base: '' }

  function normalizeChannel(ref: string): string {
    const trimmed = ref.trim()
    if (!trimmed) return '#general'
    return trimmed.startsWith('#') ? trimmed : `#${trimmed}`
  }

  const baseChannel = $derived(normalizeChannel(tile.target_ref))
  const allMessages = $derived($projectState?.messages ?? [])

  const channels = $derived.by(() => {
    const set = new Set<string>(['#general', baseChannel])
    if (overrideChannel) set.add(overrideChannel)
    for (const message of allMessages) {
      if (message.to_target.startsWith('#')) set.add(message.to_target)
    }
    return Array.from(set).sort()
  })

  const channel = $derived(overrideChannel && channels.includes(overrideChannel) ? overrideChannel : baseChannel)

  const messages = $derived.by(() =>
    allMessages
      .filter((message) => message.to_target === channel)
      .sort((a, b) => a.ts - b.ts || a.id - b.id),
  )

  const boardMessages = $derived(messages)

  $effect(() => {
    const base = baseChannel
    if (ui.base !== base) {
      ui.base = base
      overrideChannel = null
      stick = true
    }
  })

  $effect(() => {
    const active = channel
    const count = boardMessages.length
    const lastId = count > 0 ? (boardMessages[count - 1]?.id ?? 0) : 0
    void active
    void count
    void lastId
    if (!stick) return
    const frame = requestAnimationFrame(() => {
      if (scroller) scroller.scrollTop = scroller.scrollHeight
    })
    return () => cancelAnimationFrame(frame)
  })

  function handleScroll(event: Event): void {
    const el = event.currentTarget instanceof HTMLDivElement ? event.currentTarget : null
    if (!el) return
    stick = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }

  async function sendMessage(): Promise<void> {
    const body = composer.trim()
    if (!body || sending) return
    sending = true
    error = ''
    try {
      await api<AgentMessage>('/api/messages', 'POST', { to: channel, body })
      composer = ''
      stick = true
      await refresh()
    } catch (err) {
      error = errorText(err)
    } finally {
      sending = false
    }
  }

  function onComposerKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      void sendMessage()
    }
  }
</script>

<div class="board-tile {focused ? 'is-focused' : ''}" data-channel={channel}>
  <header class="tile-head">
    <div class="title-wrap">
      <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.5 3h7.5v5.5H6L3.5 10.5V8.5H2.5V3Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
        <path d="M6.5 9.5h7V13l-2-1.5H8.5L6.5 13V9.5Z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" />
      </svg>
      <span class="tile-title">Board</span>
      <span class="badge">{messages.length}</span>
    </div>
    <label class="channel-field">
      <span>Channel</span>
      <select
        value={channel}
        aria-label="Board channel"
        onchange={(event) => {
          overrideChannel = event.currentTarget.value
          stick = true
        }}
      >
        {#each channels as ch (ch)}
          <option value={ch}>{ch}</option>
        {/each}
      </select>
    </label>
  </header>

  {#if error}
    <div class="banner error" role="alert">
      <span>{error}</span>
      <button type="button" class="btn subtler" onclick={() => (error = '')}>Dismiss</button>
    </div>
  {/if}

  <div
    class="message-scroll {messages.length === 0 ? 'empty' : ''}"
    bind:this={scroller}
    onscroll={handleScroll}
    aria-live="polite"
    aria-label={`${channel} board messages`}
  >
    {#if messages.length === 0}
      <div class="empty-state">
        <svg class="empty-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 5h12v8H8l-3 2.5V13H4V5Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
          <path d="M8 8h5M8 10.5h3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
        </svg>
        <p>No messages in {channel} yet.</p>
        <p class="muted">Post an update or share links like #1, [[page]], @workstream.</p>
      </div>
    {:else}
      {#each messages as message (message.id)}
        <article class="board-msg from-{message.from_ws === 'human' ? 'human' : 'agent'} kind-{message.kind}">
          <div class="msg-head">
            <span class="avatar" aria-hidden="true">{(message.from_ws || '?').slice(0, 1).toUpperCase()}</span>
            <span class="sender" title={`From ${message.from_ws}`}>{message.from_ws || 'unknown'}</span>
            {#if message.kind !== 'msg'}
              <span class="kind-tag">{message.kind}</span>
            {/if}
            <time class="time" datetime={new Date(message.ts).toISOString()} title={formatDateTime(message.ts)}>{formatTime(message.ts)}</time>
          </div>
          <div class="msg-body"><LinkText text={message.body} /></div>
        </article>
      {/each}
    {/if}
  </div>

  <form
    class="composer"
    onsubmit={(event) => {
      event.preventDefault()
      void sendMessage()
    }}
  >
    <textarea
      bind:value={composer}
      onkeydown={onComposerKeydown}
      rows="2"
      placeholder={`Message ${channel}… (Enter to send, Shift+Enter for newline)`}
      aria-label={`Message ${channel}`}
    ></textarea>
    <button type="submit" class="btn primary send-btn" disabled={sending || !composer.trim()}>{sending ? 'Sending…' : 'Send'}</button>
  </form>
</div>

<style>
  .board-tile {
    height: 100%;
    width: 100%;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--surface);
    color: var(--text);
  }

  .tile-head {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 10px;
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
  }

  .title-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .icon {
    width: 14px;
    height: 14px;
    color: var(--text-2);
    flex: none;
  }

  .tile-title {
    font-weight: 650;
    font-size: 13px;
  }

  .badge {
    font-size: 10px;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 1px 6px;
    background: var(--bg);
    font-variant-numeric: tabular-nums;
  }

  .channel-field {
    display: flex;
    align-items: center;
    gap: 5px;
    flex: none;
    font-size: 11px;
    color: var(--muted);
  }

  .channel-field select {
    font: inherit;
    font-size: 11.5px;
    padding: 3px 6px;
    border-radius: 5px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    max-width: 160px;
  }

  .btn {
    font: inherit;
    font-size: 12px;
    padding: 4px 10px;
    border-radius: 5px;
    border: 1px solid var(--border);
    background: var(--surface-3);
    color: var(--text);
    cursor: pointer;
    line-height: 1.35;
    white-space: nowrap;
    flex: none;
  }

  .btn:hover:not(:disabled) {
    border-color: var(--border-strong);
    background: var(--surface-3);
  }

  .btn:focus-visible,
  select:focus-visible,
  textarea:focus-visible {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  .btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .btn.primary {
    background: var(--text);
    border-color: var(--text);
    color: var(--bg);
    font-weight: 650;
  }

  .btn.primary:hover:not(:disabled) {
    background: var(--text-bright);
    border-color: var(--text-bright);
  }

  .btn.subtler {
    background: transparent;
    padding: 2px 8px;
    border-color: color-mix(in oklab, var(--danger) 35%, transparent);
    color: var(--danger);
  }

  .banner {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 10px;
    font-size: 12px;
    border-bottom: 1px solid var(--border);
  }

  .banner.error {
    color: var(--danger);
    background: var(--danger-soft);
    border-color: color-mix(in oklab, var(--danger) 35%, transparent);
  }

  .message-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }

  .message-scroll.empty {
    justify-content: center;
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    padding: 18px 12px;
    text-align: center;
    color: var(--muted);
  }

  .empty-state p {
    margin: 0;
  }

  .empty-icon {
    width: 28px;
    height: 28px;
    opacity: 0.7;
  }

  .muted {
    color: var(--muted);
    font-size: 12px;
  }

  .board-msg {
    border: 1px solid var(--border);
    border-radius: 7px;
    background: var(--bg);
    padding: 7px 9px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .board-msg.from-human {
    background: var(--surface-3);
    border-color: var(--border-strong);
  }

  .board-msg.kind-blocker {
    border-color: color-mix(in oklab, var(--danger) 45%, transparent);
    background: var(--danger-soft);
  }

  .board-msg.kind-handoff {
    border-color: color-mix(in oklab, var(--info) 40%, transparent);
  }

  .board-msg.kind-artifact {
    border-color: color-mix(in oklab, var(--text-2) 40%, transparent);
  }

  .msg-head {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    flex-wrap: wrap;
  }

  .avatar {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--surface-3);
    border: 1px solid var(--border);
    color: var(--text-2);
    font-size: 9.5px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
  }

  .from-human .avatar {
    background: var(--surface-3);
    border-color: var(--border-strong);
    color: var(--info);
  }

  .sender {
    font-weight: 650;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 200px;
  }

  .kind-tag {
    font-size: 9.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 0 5px;
  }

  .kind-blocker .kind-tag {
    color: var(--danger);
    border-color: color-mix(in oklab, var(--danger) 40%, transparent);
  }

  .kind-handoff .kind-tag {
    color: var(--info);
    border-color: color-mix(in oklab, var(--info) 40%, transparent);
  }

  .kind-artifact .kind-tag {
    color: var(--text-2);
    border-color: color-mix(in oklab, var(--text-2) 40%, transparent);
  }

  .time {
    margin-left: auto;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    flex: none;
  }

  .msg-body {
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }

  .composer {
    flex: none;
    display: flex;
    gap: 7px;
    align-items: flex-end;
    padding: 8px 10px;
    border-top: 1px solid var(--border);
    background: var(--surface-2);
  }

  .composer textarea {
    flex: 1;
    min-width: 0;
    resize: none;
    min-height: 44px;
    max-height: 140px;
    padding: 6px 8px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    font: inherit;
    font-size: 12.5px;
    line-height: 1.4;
  }

  .composer textarea::placeholder {
    color: var(--faint);
  }

  .send-btn {
    height: 30px;
  }

  .board-tile.is-focused {
    background: var(--bg);
  }

  .board-tile.is-focused .message-scroll {
    padding-inline: max(12px, calc((100% - 760px) / 2));
  }
</style>
