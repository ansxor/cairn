<script lang="ts">
  import { tick } from 'svelte'
  import { paneLogs, watchedPanes } from '../logs'
  import { unsafe } from '../../../../packages/shared/discussion'
  import type { Tile } from '../../../../packages/shared'
  import Icon from '../canvas/Icon.svelte'
  import Button from '../design/Button.svelte'
  import QcsMarkup from './QcsMarkup.svelte'
  import { QcsError, QcsFeed, qcsRoom, type QcsHistory, type QcsPost } from './qcs'
  import { formatDateLabel } from './util'

  interface Props {
    tile: Tile
    focused: boolean
    zoom: number
  }

  let { tile, focused }: Props = $props()
  const target = $derived(tile.target_ref)
  const room = $derived(qcsRoom(target))
  const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

  let access = $state.raw<{ target: string; token: string }>()
  const token = $derived(access?.target === target ? access.token : '')
  let editing = $state(false)
  let tokenInput = $state<HTMLInputElement>()!
  let chat = $state.raw<QcsHistory>()
  let error = $state('')
  let busy = $state(false)
  let paging = $state(false)
  let draft = $state('')
  let markup = $state('12y2')
  let sending = $state(false)
  let sendError = $state('')
  let editor = $state<HTMLTextAreaElement>()
  let send = $state<() => Promise<void>>()
  let load = $state<(older?: boolean) => void>()
  let scroller: HTMLDivElement
  let history: HTMLDivElement
  let following = $state(true)
  let lastSeen = $state(0)
  let pinnedTop = 0
  const messages = $derived(chat?.messages ?? [])
  const unread = $derived(following ? 0 : messages.length - messages.findLastIndex(message => message.id <= lastSeen) - 1)

  $effect(() => {
    if (!chat) return
    const id = tile.id
    paneLogs.set(id, {
      latest: () => messages.at(-1)?.id ?? 0,
      read(after, recent) {
        const start = recent ? Math.max(0, messages.length - 20) : messages.findLastIndex(m => m.id <= after) + 1
        return messages.slice(start, start + 50).map(m => ({
          id: m.id, at: m.ts,
          author: m.automated ? 'system' : m.username,
          text: m.automated || m.text.startsWith('\\h') || unsafe(m.text) ? '' : m.text.replace(/art:\/\/[\w-]+/gi, '').slice(0, 100_000),
        }))
      },
    })
    return () => { paneLogs.delete(id) }
  })

  $effect(() => {
    const server = room
    chat = undefined
    following = true
    editing = false
    paging = busy = false
    sending = false
    sendError = ''
    error = ''
    if (!server) return
    const controller = new AbortController()
    const feed = new QcsFeed(server, token, controller.signal)
    let timer: number
    let pending = false
    let refreshAfterRead = false
    let failures = 0

    async function read(older = false) {
      if (pending || controller.signal.aborted) return
      window.clearTimeout(timer)
      pending = busy = true
      paging = older
      let delay = 6000
      try {
        const { history: result, catchingUp } = await feed.read(older)
        if (controller.signal.aborted) return
        const prepended = older && result.messages[0]?.id !== messages[0]?.id
        const distance = prepended ? scroller.scrollHeight - scroller.scrollTop : 0
        if (prepended) {
          if (following) lastSeen = messages.at(-1)?.id ?? 0
          following = false
        }
        chat = result
        error = ''
        failures = 0
        if (catchingUp) delay = 100
        if (prepended) {
          await tick()
          if (!controller.signal.aborted) scroller.scrollTop = scroller.scrollHeight - distance
        }
      } catch (cause) {
        if (controller.signal.aborted) return
        error = cause instanceof QcsError ? cause.message : 'Could not reach ContentAPI. Check the server address and connection.'
        if (cause instanceof QcsError && cause.unavailable) {
          chat = undefined
          delay = 0
        } else {
          delay = Math.max(Math.min(60_000, 5000 * 2 ** failures++), cause instanceof QcsError ? cause.retryAfter || 0 : 0)
        }
      } finally {
        if (!controller.signal.aborted) {
          pending = paging = busy = false
          if (refreshAfterRead) {
            refreshAfterRead = false
            void read()
          } else if (delay) timer = window.setTimeout(poll, delay)
        }
      }
    }

    function poll() {
      window.clearTimeout(timer)
      const watching = watchedPanes.has(tile.id)
      if (document.hidden && !watching) return
      if (tile.minimized && !focused && !watching) timer = window.setTimeout(poll, 6000)
      else void read()
    }

    send = async () => {
      if (!draft.trim() || sending || controller.signal.aborted) return
      if (!token) {
        if (!editing) await toggleAccess()
        else tokenInput.focus()
        return
      }
      sending = true
      sendError = ''
      const text = draft
      try {
        await feed.send(text, markup)
        if (controller.signal.aborted) return
        if (draft === text) draft = ''
        jumpToEnd()
        if (pending) refreshAfterRead = true
        else void read()
      } catch (cause) {
        if (controller.signal.aborted) return
        sendError = cause instanceof QcsError ? cause.message : 'Delivery unconfirmed. Check the room before resending.'
      } finally {
        if (!controller.signal.aborted) {
          sending = false
          editor?.focus({ preventScroll: true })
        }
      }
    }
    load = read
    void read()
    document.addEventListener('visibilitychange', poll)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  })

  $effect(() => {
    const observer = new ResizeObserver(() => {
      if (following) jumpToEnd()
      else handleScroll()
    })
    observer.observe(scroller)
    observer.observe(history)
    return () => observer.disconnect()
  })

  async function toggleAccess() {
    editing = !editing
    await tick()
    if (editing) tokenInput.focus({ preventScroll: true })
  }

  function jumpToEnd() {
    following = true
    scroller.scrollTop = scroller.scrollHeight
    pinnedTop = scroller.scrollTop
  }

  function handleScroll() {
    if (following && scroller.scrollTop === pinnedTop) return
    const atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 20
    if (following && !atEnd) lastSeen = messages.at(-1)?.id ?? 0
    following = atEnd
  }
</script>

{#snippet avatar(author: QcsPost)}
  <span class="avatar" aria-hidden="true">
    {Array.from(author.name)[0]?.toLocaleUpperCase()}
    {#if author.src}
      {#key author.src}
        <img src={author.src} alt="" loading="lazy" crossorigin="anonymous" referrerpolicy="no-referrer"
          class={{ pixel: author.pixel }} onerror={event => event.currentTarget.setAttribute('hidden', '')} />
      {/key}
    {/if}
  </span>
{/snippet}

<div class={['qcs-tile', { focused }]}>
  {#if room}
    <header>
      <span class="hash" aria-hidden="true">#</span>
      <strong title={`${room.origin} · Room ${room.id}`}>{chat?.name || `Room ${room.id}`}</strong>
      <span class={['status', { live: chat && !error, stale: error }]}>
        {error ? 'Offline' : chat ? 'Live' : 'Connecting'}
      </span>
      <Button variant="ghost" size="compact" title="Refresh chat" aria-label="Refresh chat" disabled={busy} onclick={() => load?.()}>
        <Icon name="refresh" size={14} />
      </Button>
      <Button variant="ghost" size="compact" aria-label="Room access" title={token ? 'Manage session token' : 'Add a session token'}
        aria-expanded={editing} aria-pressed={!!token} onclick={toggleAccess}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
          <path d="M14 13a6 6 0 1 0-3-3l-8 8v3h4v-3h3v-2z" />
          <circle cx="16.5" cy="7.5" r="1" />
        </svg>
      </Button>
    </header>
    {#if editing}
      <form autocomplete="off" onsubmit={event => {
        event.preventDefault()
        const next = tokenInput.value.trim().replace(/^Bearer\s+/i, '')
        if (!next) return
        if (token === next) load?.()
        else access = { target, token: next }
        editing = false
      }}>
        <label>
          <span>Session token for <b>{room.origin}</b> · Not saved</span>
          <input type="password" bind:this={tokenInput} placeholder="ContentAPI token" required autocomplete="off"
            pattern="\S+(?: \S+)?" onkeydown={event => { if (event.key === 'Escape') editing = false }} />
        </label>
        <div class="buttons">
          {#if token}<Button variant="destructive" onclick={() => access = undefined}>Forget token</Button>{/if}
          <Button variant="ghost" onclick={() => editing = false}>Cancel</Button>
          <Button variant="primary" type="submit">Connect</Button>
        </div>
      </form>
    {/if}
  {/if}
  {#if error && chat}
    <div class="warning" role="status">{error} Retrying…</div>
  {/if}
  <div class="conversation">
    <div class="message-scroll" bind:this={scroller} onscroll={handleScroll} role="log" aria-label="QCS chat">
      <div class="history" bind:this={history}>
        {#if !room}
          <div class="empty">Invalid QCS room address.</div>
        {:else if !chat}
          <div class="empty">
            {#if error}
              <Icon name="alert" size={20} />
              <strong>{error}</strong>
              <span>{room.origin} · Room {room.id}</span>
              <div class="buttons">
                <Button disabled={busy} onclick={() => load?.()}>Retry</Button>
                {#if !editing}<Button variant="primary" onclick={toggleAccess}>{token ? 'Change token' : 'Add token'}</Button>{/if}
              </div>
            {:else}
              Loading messages…
            {/if}
          </div>
        {:else}
          {#if chat.more}
            <button type="button" class="older" disabled={busy} onclick={() => load?.(true)}>
              {paging ? 'Loading…' : 'Load earlier messages'}
            </button>
          {/if}
          {#each messages as message, index (message.id)}
            {const previous = $derived(messages[index - 1])}
            {const date = $derived(new Date(message.ts))}
            {const stamp = $derived(timestamp.format(date))}
            {const dayStart = $derived(!previous || new Date(previous.ts).toDateString() !== date.toDateString())}
            {const runStart = $derived(dayStart || previous.createUserId !== message.createUserId || previous.name !== message.name ||
              previous.src !== message.src || message.ts - previous.ts >= 5 * 60_000)}
            {#if dayStart}
              <div class="day">{formatDateLabel(message.ts)}</div>
            {/if}
            <article class={{ runStart }} aria-label={`${message.name}, ${stamp}`}>
              {#if runStart}
                <div class="portrait">{@render avatar(message)}</div>
                <div class="byline">
                  <strong title={message.username}>{message.name}</strong>
                  {#if message.name !== message.username}<span class="username">@{message.username}</span>{/if}
                  <time datetime={date.toISOString()} title={stamp}>{clock.format(date)}</time>
                </div>
              {:else if Math.floor(previous.ts / 60_000) !== Math.floor(message.ts / 60_000)}
                <time class="minute" datetime={date.toISOString()} title={stamp}>{clock.format(date)}</time>
              {/if}
              {#if message.replyId}
                {const quoted = $derived(chat?.byId.get(message.replyId))}
                <blockquote>
                  {#if quoted}
                    {@render avatar(quoted)}
                    <strong>{quoted.name}</strong>
                    <span>{quoted.text.startsWith('\\h') ? 'Spoiler' : quoted.text}</span>
                  {:else}
                    Message unavailable
                  {/if}
                </blockquote>
              {/if}
              <QcsMarkup text={message.text} lang={message.lang} origin={room.origin} />
              {#if message.edited}<span class="edited" title={message.editDate ? timestamp.format(new Date(message.editDate)) : undefined}>edited</span>{/if}
            </article>
          {:else}
            {#if !chat.more}<div class="empty">No messages yet.</div>{/if}
          {/each}
        {/if}
      </div>
    </div>
    {#if !following && chat}
      <button type="button" class="jump" onclick={jumpToEnd}>
        <Icon name="collapse" size={15} />
        {unread ? `${unread} new ${unread === 1 ? 'message' : 'messages'}` : 'Jump to latest'}
      </button>
    {/if}
  </div>
  {#if room && (chat || draft)}
    {#if sendError}<div role="alert" class="warning">{sendError}</div>{/if}
    <footer>
      <textarea bind:this={editor} bind:value={draft} rows="1" aria-label="QCS message"
        placeholder={`Message #${chat?.name ?? room.id}`} onkeydown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault()
            void send?.()
          }
        }}></textarea>
      <div class="compose-actions">
        <select aria-label="Message format" bind:value={markup}>
          <option value="12y2">12y2</option>
          <option value="12y">12y</option>
          <option value="bbcode">BBCode</option>
          <option value="plaintext">Plain text</option>
        </select>
        {#if !token}
          <button type="button" class="access" onclick={toggleAccess}>{editing ? 'Cancel' : 'Connect to send'}</button>
        {:else}
          <button type="button" class="send" aria-label="Send message" title="Send message (Enter)" disabled={sending || !draft.trim()} onclick={() => send?.()}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" aria-hidden="true"><path d="M8 13V3m-4.5 4.5L8 3l4.5 4.5"/></svg>
          </button>
        {/if}
      </div>
    </footer>
  {/if}
</div>

<style>
  .qcs-tile {
    --pad: 10px;
    --gutter: 52px;
    container: qcs / size;
    display: flex;
    height: 100%;
    flex-direction: column;
    background: var(--surface);
    color: var(--text);
    font-size: var(--fs-md);
  }

  .focused {
    --pad: clamp(12px, 3vw, 32px);
    --gutter: 62px;
    font-size: var(--fs-lg);
    background: var(--bg);
  }

  header, form, .history, .warning, footer {
    width: min(calc(100% - 2 * var(--pad)), 800px);
    margin-inline: auto;
  }

  header, .status, .buttons, .byline, .day, .jump, blockquote {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  header {
    flex: none;
    height: clamp(38px, 9cqh, 62px);
    border-bottom: 1px solid var(--border-faint);
    padding-left: 6px;
  }

  .hash { color: var(--accent); font-weight: 600; font-size: 1.17em; }
  strong, .username, blockquote > span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  strong { font-weight: 650; color: var(--text); }

  .status, time, .day, .edited, .username, .older {
    color: var(--muted);
    font-size: var(--fs-xs);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .status { margin-left: auto; padding-inline: 4px; }
  .status::before {
    content: '';
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--faint);
  }
  .live::before { background: var(--ok); }
  .stale::before { background: var(--warn); }

  form {
    flex: none;
    display: grid;
    gap: 8px;
    padding: 10px 6px;
    border-bottom: 1px solid var(--border-faint);
    font-size: var(--fs-sm);
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  label { display: grid; gap: 6px; min-width: 0; }
  input {
    min-width: 0;
    width: 100%;
    background: var(--surface-raised);
    padding: 6px 8px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border);
    color: var(--text);
  }
  input:focus { outline: 1px solid var(--accent); }
  .buttons { justify-content: end; flex-wrap: wrap; --button-height: 28px; }
  .buttons :global(.btn) { padding-inline: 8px; font-size: var(--fs-sm); }
  .warning { color: var(--warn); padding: 5px 6px; font-size: var(--fs-sm); }

  footer {
    flex: none; border: 1px solid var(--border); border-radius: 14px; background: var(--surface-raised);
    padding: 9px 9px 6px; margin-bottom: var(--pad);
  }
  footer:focus-within { border-color: var(--accent-line); }
  textarea {
    display: block; width: 100%; min-height: 26px; max-height: min(180px, 26cqh); field-sizing: content;
    padding: 0 3px 5px; border: 0; background: none; color: inherit; font: inherit; line-height: 1.45; resize: none;
  }
  textarea:focus { outline: none; }
  .compose-actions { display: flex; align-items: center; justify-content: space-between; min-height: 26px; }
  select, .access { background: transparent; color: var(--muted); font-size: var(--fs-xs); border: 0; padding: 3px; }
  select:hover, .access:hover { color: var(--text); }
  option { background: var(--surface); }
  .send { display: grid; place-items: center; border: 0; width: 26px; height: 26px; border-radius: 50%; color: var(--on-accent); background: var(--accent); }
  .send:disabled { opacity: .4; }
  .conversation { flex: 1; min-height: 0; position: relative; }
  .message-scroll { height: 100%; overflow: auto; overscroll-behavior: contain; outline-offset: -2px; }
  .history {
    min-height: 100%;
    display: flex;
    flex-direction: column;
    padding-block: 6px 12px;
  }
  .history > * { flex: none; }
  .day { gap: 12px; justify-content: center; margin-block: 10px 3px; }
  .day:first-child, .older { margin-top: auto; padding-top: 6px; }
  .day::before, .day::after { content: ''; flex: 1; height: 1px; background: var(--border-faint); }
  .older { align-self: center; background: transparent; border: 0; padding: 6px 12px; }
  .older:hover:enabled { color: var(--accent); }

  article {
    position: relative;
    min-width: 0;
    padding: 2px 6px 2px var(--gutter);
    border-radius: var(--r-md);
    line-height: 1.48;
    overflow-wrap: anywhere;
  }
  article:hover, article:focus-within { background: var(--hover); }
  .runStart { margin-top: 0.6em; min-height: calc(2.5em + 4px); }
  .byline { margin-bottom: 1px; font-size: 0.96em; }
  .byline time { margin-left: auto; }
  .portrait, .minute {
    position: absolute;
    inset: 2px auto auto 0;
    width: var(--gutter);
    display: flex;
    justify-content: center;
  }
  .minute { font-size: 10px; line-height: 2; color: var(--faint); }
  .avatar {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
    width: 2.45em;
    aspect-ratio: 1;
    border-radius: 28%;
    overflow: hidden;
    color: var(--accent);
    background: var(--accent-soft);
    font-weight: 650;
  }
  img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; background: var(--surface-2); }
  img.pixel { image-rendering: pixelated; }
  blockquote {
    margin: 2px 0 4px;
    padding: 4px 8px;
    border-left: 2px solid var(--accent-line);
    border-radius: 0 var(--r-sm) var(--r-sm) 0;
    color: var(--muted);
    background: var(--surface-2);
    font-size: 0.91em;
    line-height: 1.35;
  }
  blockquote .avatar { width: 1.4em; }
  blockquote strong { flex-shrink: 0; max-width: 40%; }
  .empty {
    margin: auto;
    display: grid;
    gap: 8px;
    justify-items: center;
    text-align: center;
    color: var(--muted);
    padding: 12px;
    overflow-wrap: anywhere;
  }
  .empty .buttons { justify-content: center; }
  .jump {
    position: absolute;
    bottom: 8px;
    left: 50%;
    transform: translateX(-50%);
    padding: 6px 12px;
    border-radius: var(--r-pill);
    border: 1px solid var(--border);
    background: var(--surface-raised);
    box-shadow: var(--shadow-art);
    white-space: nowrap;
    color: var(--text);
    font-size: var(--fs-sm);
    font-weight: 550;
  }
  .jump:hover { border-color: var(--accent-line); color: var(--accent); }
  @container qcs (width < 320px) {
    .status { font-size: 0; gap: 0; }
    .history { --gutter: 40px; }
    .portrait .avatar { width: 2.1em; }
  }
</style>
