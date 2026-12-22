<script module lang="ts">
  let boardName = $state('')
  try { boardName = localStorage.getItem('cairn:board-name') ?? '' } catch {}
</script>

<script lang="ts">
  import { tick } from 'svelte'
  import type { AgentMessage, Tile } from '../../../../packages/shared'
  import Icon from '../canvas/Icon.svelte'
  import Button from '../design/Button.svelte'
  import { api, notify, refresh, saveTile, state as projectState } from '../store'
  import AgentReply from './AgentReply.svelte'
  import { attachOnTransfer, uploadFiles, type DraftFile } from './attachments'
  import DraftFiles from './DraftFiles.svelte'
  import AttachmentPicker from './AttachmentPicker.svelte'
  import { errorText, formatDateLabel } from './util'

  interface Props {
    tile: Tile
    focused?: boolean
    zoom?: number
  }

  interface Draft {
    text: string
    reply: AgentMessage | null
    recalled: string | null
    sending: boolean
    files: DraftFile[]
  }

  let { tile, focused = false }: Props = $props()
  let drafts = $state<Record<string, Draft>>({})
  let creating = $state(false)
  let channelName = $state('')
  let channelInput = $state<HTMLInputElement>()
  let composer: HTMLTextAreaElement
  let scroller: HTMLDivElement
  let history: HTMLDivElement
  let following = $state(true)
  let lastSeen = $state(0)
  let pinnedTop = 0
  let copied = $state<number | null>(null)

  const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

  function channelRef(name: string): string {
    return `#${name.trim().replace(/^#+/, '').trim() || 'general'}`
  }

  const channel = $derived(channelRef(tile.target_ref))
  const allMessages = $derived($projectState?.messages ?? [])
  const channels = $derived.by(() => {
    const names = new Set(['#general', channel, ...Object.keys(drafts)])
    for (const board of $projectState?.canvas.tiles ?? []) {
      if (board.kind === 'board') names.add(channelRef(board.target_ref))
    }
    for (const message of allMessages) {
      if (message.to_target.startsWith('#')) names.add(message.to_target)
    }
    return [...names].sort()
  })
  const messages = $derived(
    allMessages.filter((message) => message.to_target === channel).sort((a, b) => a.ts - b.ts || a.id - b.id),
  )
  const draft = $derived(drafts[channel])
  let naming = $state(false)
  const author = $derived(boardName ? `human:${boardName}` : 'human')
  const recallable = $derived(messages.findLast((message) => message.from_ws === author))
  const unread = $derived(following ? 0 : messages.length - 1 - messages.findLastIndex((message) => message.id === lastSeen))

  $effect.pre(() => {
    drafts[channel] ??= { text: '', reply: null, recalled: null, sending: false, files: [] }
    following = true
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

  $effect(() => {
    if (focused) composer.focus({ preventScroll: true })
  })

  $effect(() => {
    if (copied === null) return
    const timer = setTimeout(() => (copied = null), 1500)
    return () => clearTimeout(timer)
  })

  function jumpToEnd(): void {
    following = true
    scroller.scrollTop = scroller.scrollHeight
    pinnedTop = scroller.scrollTop
  }

  function handleScroll(): void {
    if (following && scroller.scrollTop === pinnedTop) return
    const atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 20
    if (following && !atEnd) lastSeen = messages.at(-1)?.id ?? 0
    following = atEnd
  }

  async function switchChannel(next: string): Promise<void> {
    creating = false
    channelName = ''
    if (next !== channel) {
      saveTile({ ...tile, target_ref: next }).catch((error) => notify(`Could not open ${next}: ${errorText(error)}`))
    }
    await tick()
    jumpToEnd()
    composer.focus({ preventScroll: true })
  }

  function sender(message: AgentMessage): string {
    return message.from_ws === 'human' ? 'You' : message.from_ws.replace(/^human:/, '')
  }

  function agentColor(name: string): string {
    const colors = ['--info', '--ok', '--warn']
    let hash = 0
    for (const character of name) hash = (hash * 31 + character.charCodeAt(0)) | 0
    return `var(${colors[Math.abs(hash) % colors.length]})`
  }

  function quote(message: AgentMessage): string {
    const author = message.from_ws.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>]/g, '\\$&')
    const body = message.body.replace(/\r\n?/g, '\n').replace(/^/gm, '> ')
    return `> **${author}**\n${body}\n\n`
  }

  async function copy(message: AgentMessage): Promise<void> {
    try {
      await navigator.clipboard.writeText(message.body)
      copied = message.id
    } catch (error) {
      notify(`Could not copy note: ${errorText(error)}`)
    }
  }

  function cancelContext(): void {
    if (draft.recalled === draft.text) draft.text = ''
    draft.recalled = null
    draft.reply = null
    composer.focus({ preventScroll: true })
  }

  function addFiles(list: FileList) {
    if (draft.sending) return
    for (const file of Array.from(list)) draft.files.push({ file })
    composer.focus({ preventScroll: true })
  }

  async function sendMessage(): Promise<void> {
    const pending = draft
    const to = channel
    const text = pending.text.trim()
    if ((!text && !pending.files.length) || pending.sending) return
    pending.sending = true
    composer.focus({ preventScroll: true })
    try {
      const attachments = await uploadFiles(pending.files, true)
      const content = [text, attachments].filter(Boolean).join('\n\n')
      const body = pending.reply ? quote(pending.reply) + content : content
      await api<AgentMessage>('/api/messages', 'POST', { to, body, name: boardName || undefined })
      pending.files = []
      pending.text = ''
      pending.reply = null
      pending.recalled = null
    } catch (error) {
      notify(`Could not send to ${to}: ${errorText(error)}`)
      return
    } finally {
      pending.sending = false
    }
    await refresh().catch((error) => notify(`Note sent, but refresh failed: ${errorText(error)}`))
  }

  function onComposerKeydown(event: KeyboardEvent): void {
    if (event.isComposing || draft.sending) return
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void sendMessage()
    } else if (event.key === 'Escape' && (draft.reply || draft.recalled !== null)) {
      event.preventDefault()
      cancelContext()
    } else if (event.key === 'ArrowUp' && !draft.text && !draft.reply && recallable && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault()
      draft.recalled = draft.text = recallable.body
      void tick().then(() => composer.setSelectionRange(composer.value.length, composer.value.length))
    }
  }
</script>

{#snippet portrait(name: string)}
  <span class="portrait" style:--ink={name === 'human' ? 'var(--accent)' : agentColor(name)} aria-hidden="true">
    <svg viewBox="0 0 24 24" fill="currentColor" shape-rendering="crispEdges">
      {#if name === 'human' || name.startsWith('human:')}
        <path d="M3 4h3v2h2v2h8V6h2V4h3v14h-2v2H5v-2H3z" />
        <path fill="var(--surface-raised)" d="M7 11h2v4H7zm8 0h2v4h-2zm-5 4h4v2h-4z" />
      {:else}
        <path d="M10 2h4v3h-1v2h6v2h2v3h2v4h-2v2h-2v2H5v-2H3v-2H1v-4h2V9h2V7h6V5h-1z" />
        <path fill="var(--surface-raised)" d="M6 10h12v7H6z" />
        <path d="M8 11h2v4H8zm6 0h2v4h-2z" />
      {/if}
    </svg>
  </span>
{/snippet}

<div class={['board-tile', { focused }]} data-channel={channel} {@attach attachOnTransfer(addFiles)}>
  <header>
    {#if naming}
      <form class="channel-form" onsubmit={event => {
        event.preventDefault()
        boardName = String(new FormData(event.currentTarget).get('name')).trim()
        try { localStorage.setItem('cairn:board-name', boardName) } catch { notify('Name saved for this tab only.', 'info') }
        naming = false
      }}>
        <input name="name" aria-label="Board display name" value={boardName} maxlength="40" placeholder="Your name on this board"
          pattern={String.raw`\p{L}[\p{L}\p{M}\p{N}_. \-]{0,39}`} title="Start with a letter. Use letters, numbers, spaces, dots, underscores or dashes."
          onkeydown={event => { if (event.key === 'Escape') naming = false }} />
        <Button variant="ghost" size="compact" aria-label="Cancel" onclick={() => naming = false}><Icon name="close" /></Button>
        <Button type="submit" variant="primary" size="compact" aria-label="Save display name"><Icon name="check" /></Button>
      </form>
    {:else if creating}
      <form
        class="channel-form"
        onsubmit={(event) => {
          event.preventDefault()
          void switchChannel(channelRef(channelName))
        }}
      >
        <span aria-hidden="true">#</span>
        <input
          bind:this={channelInput}
          bind:value={channelName}
          placeholder="Channel name"
          aria-label="Channel name"
          onkeydown={(event) => {
            if (event.key === 'Escape' && !event.isComposing) {
              event.preventDefault()
              void switchChannel(channel)
            }
          }}
        />
        <Button variant="ghost" size="compact" aria-label="Cancel" onclick={() => switchChannel(channel)}><Icon name="close" /></Button>
        <Button type="submit" variant="primary" size="compact" aria-label="Open channel" disabled={!/[^#\s]/.test(channelName)}><Icon name="check" /></Button>
      </form>
    {:else}
      <label class="channel-select" title="Switch channel">
        <span aria-hidden="true" class="hash">#</span>
        <strong>{channel.slice(1)}</strong>
        <Icon name="collapse" size={14} />
        <select aria-label="Board channel" value={channel} onchange={(event) => switchChannel(event.currentTarget.value)}>
          {#each channels as name (name)}
            <option value={name}>{name}{name !== channel && (drafts[name]?.text || drafts[name]?.files.length) ? ' · Draft' : ''}</option>
          {/each}
        </select>
      </label>
      <span class="count">{messages.length} {messages.length === 1 ? 'note' : 'notes'}</span>
      <Button
        variant="ghost"
        class="new-channel"
        aria-label="New channel"
        title="New channel"
        onclick={async () => {
          creating = true
          await tick()
          channelInput?.focus({ preventScroll: true })
        }}
      >
        <Icon name="plus" size={15} /><span>New channel</span>
      </Button>
      <button type="button" class="identity" title="Board display name · {boardName || 'You'}" aria-label="Set board display name"
        onclick={async event => {
          const header = event.currentTarget.parentElement
          naming = true
          await tick()
          header?.querySelector('input')?.select()
        }}>{boardName || 'You'}</button>
    {/if}
  </header>

  <div class="conversation">
    <div
      class="message-scroll"
      bind:this={scroller}
      onscroll={handleScroll}
      role="log"
      aria-label={`${channel} board messages`}
    >
      <div class="history" bind:this={history}>
        {#each messages as message, index (message.id)}
          {const previous = $derived(messages[index - 1])}
          {const date = $derived(new Date(message.ts))}
          {const stamp = $derived(timestamp.format(date))}
          {const dayStart = $derived(!previous || new Date(previous.ts).toDateString() !== date.toDateString())}
          {const runStart = $derived(
            dayStart || previous.from_ws !== message.from_ws || previous.kind !== message.kind || message.ts - previous.ts >= 5 * 60_000
          )}
          {#if dayStart}
            <div class="day">{formatDateLabel(message.ts)}</div>
          {/if}
          <article class={['board-msg', { runStart }]} aria-label={`${sender(message)}, ${stamp}`}>
            {#if runStart}
              <div class="avatar">{@render portrait(message.from_ws)}</div>
              <div class="byline">
                <strong title={message.from_ws}>{sender(message)}</strong>
                {#if message.kind !== 'msg'}
                  <span class="kind {message.kind}">{message.kind}</span>
                {/if}
                <time datetime={date.toISOString()} title={stamp}>{clock.format(date)}</time>
              </div>
            {:else if Math.floor(previous.ts / 60_000) !== Math.floor(message.ts / 60_000)}
              <time class="minute" datetime={date.toISOString()} title={stamp}>{clock.format(date)}</time>
            {/if}
            <AgentReply text={message.body} />
            <div class="actions">
              <Button
                variant="ghost"
                size="compact"
                aria-label="Quote reply"
                title="Quote reply"
                disabled={draft.sending}
                onclick={() => {
                  draft.reply = message
                  draft.recalled = null
                  composer.focus({ preventScroll: true })
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 5-7 6 7 6v-4c6 0 8 1 11 5 0-7-4-10-11-10z" /></svg>
              </Button>
              <Button variant="ghost" size="compact" aria-label="Copy note" title={copied === message.id ? 'Copied' : 'Copy note'} onclick={() => copy(message)}>
                {#if copied === message.id}
                  <Icon name="check" />
                {:else}
                  <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M15 5V3H5a2 2 0 0 0-2 2v10h2" /></svg>
                {/if}
              </Button>
            </div>
          </article>
        {:else}
          <div class="empty">
            {@render portrait('human')}
            <strong>Write the first note in {channel}</strong>
            <span class="tip">Link a ticket with #1, a [[page]] or an @agent.</span>
          </div>
        {/each}
      </div>
    </div>
    {#if !following}
      <button class="jump" onclick={jumpToEnd}>
        <Icon name="collapse" size={15} />
        {unread ? `${unread} new ${unread === 1 ? 'note' : 'notes'}` : 'Jump to latest'}
      </button>
    {/if}
  </div>

  <form
    class="composer"
    onsubmit={(event) => {
      event.preventDefault()
      void sendMessage()
    }}
  >
    {#if draft.reply || draft.recalled !== null}
      <div class="context">
        {#if draft.reply}
          <strong>Reply to {sender(draft.reply)}</strong><span>{draft.reply.body}</span>
        {:else}
          <strong>Last note</strong><span>Sends as a new note</span>
        {/if}
        <Button variant="ghost" size="compact" title="Cancel (Esc)" aria-label="Cancel" disabled={draft.sending} onclick={cancelContext}><Icon name="close" size={14} /></Button>
      </div>
    {/if}
    <DraftFiles bind:files={draft.files} disabled={draft.sending} />
    <div class="writing">
      <AttachmentPicker add={addFiles} disabled={draft.sending} />
      <textarea
        bind:this={composer}
        bind:value={draft.text}
        onkeydown={onComposerKeydown}
        rows="1"
        enterkeyhint="send"
        readonly={draft.sending}
        placeholder={`Write in ${channel}…`}
        aria-label={`Message ${channel}`}
      ></textarea>
      <Button type="submit" class="send" variant="primary" size="icon" aria-label="Send" title="Send (Enter)" disabled={draft.sending || (!draft.text.trim() && !draft.files.length)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7" /></svg>
      </Button>
    </div>
    <div class="hints">
      <span>Markdown</span>
      {#if recallable && !draft.text && !draft.reply}<span class="recall"><b>↑</b> recall</span>{/if}
      <span><b>Shift + Enter</b> new line</span>
      <span><b>Enter</b> send</span>
    </div>
  </form>
</div>

<style>
  .board-tile {
    --pad: 10px;
    --gutter: 52px;
    --column: 800px;
    container: board / size;
    height: 100%;
    display: flex;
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

  header, .history, .composer {
    width: min(calc(100% - 2 * var(--pad)), var(--column));
    margin-inline: auto;
  }

  header, .channel-form, .channel-select, .byline, .actions, .day, .context, .writing, .hints, .jump {
    display: flex;
    align-items: center;
  }

  header {
    flex: none;
    gap: 8px;
    height: clamp(38px, 9cqh, 62px);
    border-bottom: 1px solid var(--border-faint);
    --button-height: 28px;
  }

  .channel-select {
    position: relative;
    min-width: 0;
    gap: 5px;
    padding: 5px 7px;
    color: var(--muted);
    border-radius: var(--r-sm);
  }

  .channel-select:hover, .channel-select:focus-within {
    background: var(--hover);
  }

  .channel-select:has(:focus-visible) {
    outline: 2px solid var(--accent);
  }

  .channel-select select {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
  }

  .channel-select strong, .byline strong, .context strong, .context span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--text);
    font-weight: 650;
  }

  .hash, .channel-form > span {
    color: var(--accent);
    font-weight: 600;
    font-size: 1.17em;
  }

  .count, time, .day, .hints {
    color: var(--muted);
    font-size: var(--fs-xs);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .identity {
    max-width: 25%;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 3px 8px;
    color: var(--muted);
    font: inherit;
    font-size: var(--fs-xs);
  }
  .identity:hover { color: var(--accent); }

  header :global(.new-channel) {
    margin-left: auto;
    padding: 0 7px;
    gap: 4px;
    font-size: var(--fs-sm);
    color: var(--muted);
  }

  .channel-form {
    gap: 5px;
    width: 100%;
    padding-inline-start: 7px;
  }

  input {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: 0;
    border-bottom: 1px solid var(--accent-line);
    outline: none;
    padding-block: 4px;
  }

  .conversation {
    position: relative;
    flex: 1;
    min-height: 0;
  }

  .message-scroll {
    height: 100%;
    overflow: auto;
    overscroll-behavior: contain;
    outline-offset: -2px;
  }

  .history {
    min-height: 100%;
    display: flex;
    flex-direction: column;
    padding-block: 6px 12px;
  }

  .day {
    gap: 12px;
    justify-content: center;
    margin-block: 10px 3px;
  }

  .day:first-child {
    margin-top: auto;
    padding-top: 6px;
  }

  .day::before, .day::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--border-faint);
  }

  .board-msg {
    flex: none;
    position: relative;
    padding: 2px 6px 2px var(--gutter);
    border-radius: var(--r-md);
  }

  .runStart {
    margin-top: 0.6em;
  }

  .board-msg:hover, .board-msg:focus-within {
    background: var(--hover);
  }

  .avatar, .actions, .minute {
    position: absolute;
    inset: 2px auto auto 0;
    width: var(--gutter);
    display: flex;
    justify-content: center;
  }

  .portrait {
    display: grid;
    place-items: center;
    width: 2.45em;
    aspect-ratio: 1;
    color: var(--ink);
    background: color-mix(in oklab, var(--ink) 13%, var(--surface));
    border: 1px solid color-mix(in oklab, var(--ink) 19%, transparent);
    border-radius: 28%;
  }

  .portrait svg {
    width: 79%;
  }

  .byline {
    gap: 8px;
    font-size: 0.96em;
    line-height: 1.45;
    margin-bottom: 1px;
  }

  .byline time {
    margin-left: auto;
  }

  .minute {
    font-size: 10px;
    line-height: 2;
    color: var(--faint);
  }

  .kind {
    color: var(--info);
    font-size: var(--fs-xs);
    font-weight: 550;
  }

  .kind.blocker { color: var(--danger); }
  .kind.artifact { color: var(--ok); }

  .board-msg :global(.agent-reply) {
    line-height: 1.48;
  }

  .board-msg :global(.agent-reply blockquote) {
    border-color: var(--accent-line);
    font-size: 0.94em;
  }

  .board-msg :global(.ref-chip) {
    max-width: 100%;
    overflow-wrap: anywhere;
  }

  .actions {
    opacity: 0;
    pointer-events: none;
    top: 0;
    bottom: auto;
  }

  .actions :global(.btn) {
    --button-height: calc(var(--gutter) / 2 - 2px);
  }

  .runStart .actions { top: 5px; }
  .board-msg:is(:hover, :focus-within) .actions { opacity: 1; pointer-events: auto; }
  .board-msg:is(:hover, :focus-within) :is(.avatar, .minute) { visibility: hidden; }

  .actions svg, .writing svg {
    width: 15px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .empty {
    margin: auto;
    padding: 12px;
    text-align: center;
    display: grid;
    justify-items: center;
    gap: 6px;
    overflow-wrap: anywhere;
  }

  .empty .portrait { font-size: 1.4em; margin-bottom: 5px; }
  .tip { color: var(--muted); font-size: 0.92em; }

  .jump {
    position: absolute;
    bottom: 8px;
    left: 50%;
    transform: translateX(-50%);
    gap: 4px;
    padding: 6px 12px;
    border-radius: var(--r-pill);
    border: 1px solid var(--border);
    background: var(--surface-raised);
    box-shadow: var(--shadow-art);
    white-space: nowrap;
    font-size: var(--fs-sm);
    font-weight: 550;
  }

  .jump:hover { border-color: var(--accent-line); color: var(--accent); }

  .composer {
    flex: none;
    margin-bottom: clamp(8px, 2.8cqh, 28px);
    border-radius: var(--r-xl);
    border: 1px solid var(--border-strong);
    background: var(--surface-raised);
    box-shadow: 0 2px 6px rgb(0 0 0 / 0.04);
    transition: border-color var(--dur) var(--ease-out), box-shadow var(--dur) var(--ease-out);
  }

  .board-tile:global([data-dropping]) .composer { background: var(--accent-soft); border-color: var(--accent); }
  .composer:focus-within {
    border-color: var(--accent-line);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }

  .context {
    gap: 8px;
    margin: 4px 6px 0 12px;
    border-bottom: 1px solid var(--border-faint);
    font-size: var(--fs-sm);
  }

  .context strong { color: var(--accent); max-width: 50%; flex: none; }
  .context span { color: var(--muted); font-weight: 400; flex: 1; }

  .writing {
    align-items: flex-end;
    padding: 6px;
    gap: 5px;
  }

  textarea {
    flex: 1;
    min-width: 0;
    resize: none;
    field-sizing: content;
    min-height: 32px;
    max-height: min(35cqh, 12lh);
    padding: 6px 0;
    outline: none;
    border: 0;
    background: transparent;
    line-height: 1.5;
    caret-color: var(--accent);
    overscroll-behavior: contain;
  }

  textarea::placeholder, input::placeholder { color: var(--faint); }
  .writing :global(.send) { --button-height: 32px; border-radius: 9px; }
  .writing :global(.send:disabled) { color: var(--muted); background: var(--surface-2); border-color: var(--border-faint); opacity: 1; box-shadow: none; }
  .writing svg { width: 18px; stroke-width: 2.1; }

  .hints {
    gap: 16px;
    padding: 0 12px 9px;
  }

  .hints span:first-child { margin-right: auto; }
  .hints b { font-weight: 550; color: var(--text-2); }

  @container board (width < 420px) {
    header :global(.new-channel span), .recall { display: none; }
    .hints { gap: 10px; }
  }

  @container board (width < 320px) or (height < 300px) {
    .hints, .count { display: none; }
  }

  @container board (height < 190px) {
    .empty .portrait, .empty > span { display: none; }
    .history { padding-block: 2px; }
  }
</style>
