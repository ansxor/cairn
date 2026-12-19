<script lang="ts">
  import { untrack } from 'svelte'
  import type { AgentEvent, Tile } from '../../../../packages/shared'
  import { state as projectState, onAgent, openRef, sendAgent } from '../store'
  import LinkText from './LinkText.svelte'
  import { parseInlineDiff } from './diff'
  import { formatCost, formatTokens, prettyMaybe } from './util'

  interface Props {
    tile: Tile
    focused?: boolean
    zoom?: number
  }

  let { tile, focused = false }: Props = $props()

  type AgentStatus = 'working' | 'blocked' | 'waiting-approval' | 'idle' | 'exited'

  interface AssistantItem {
    kind: 'assistant'
    key: string
    text: string
  }
  interface UserItem {
    kind: 'user'
    key: string
    text: string
  }
  interface ToolItem {
    kind: 'tool'
    key: string
    id: string
    name: string
    input?: string
    output?: string
    diff?: string
    done: boolean
  }
  interface ApprovalItem {
    kind: 'approval'
    key: string
    id: string
    text: string
    decision: boolean | null
  }
  type StreamItem = AssistantItem | UserItem | ToolItem | ApprovalItem

  const STATUS_LABEL: Record<AgentStatus, string> = {
    working: 'Working',
    blocked: 'Blocked',
    'waiting-approval': 'Waiting for approval',
    idle: 'Idle',
    exited: 'Exited',
  }

  let items = $state<StreamItem[]>([])
  let status = $state<AgentStatus>('idle')
  let statusDetail = $state('')
  let cost = $state(0)
  let tokens = $state(0)
  let composer = $state('')
  let autoScroll = true
  let scroller = $state<HTMLDivElement | null>(null)
  const counters = { seq: 0 }

  const workstream = $derived($projectState?.workstreams.find((ws) => ws.id === tile.target_ref) ?? null)
  const agentLabel = $derived(workstream?.name ?? (tile.target_ref || 'Agent'))

  function scrollToEnd(): void {
    if (!autoScroll) return
    queueMicrotask(() => {
      if (scroller) scroller.scrollTop = scroller.scrollHeight
    })
  }

  function handleScroll(event: Event): void {
    const el = event.currentTarget instanceof HTMLDivElement ? event.currentTarget : null
    if (!el) return
    autoScroll = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }

  $effect(() => {
    const id = tile.target_ref
    items = []
    status = 'idle'
    statusDetail = ''
    cost = 0
    tokens = 0
    autoScroll = true
    counters.seq = 0
    if (!id) return

    const listener = (event: AgentEvent): void => {
      switch (event.type) {
        case 'AssistantDelta': {
          if (!event.text) break
          const last = items.length > 0 ? items[items.length - 1] : undefined
          if (last && last.kind === 'assistant') {
            last.text += event.text
          } else {
            items.push({ kind: 'assistant', key: `a-${++counters.seq}`, text: event.text })
          }
          break
        }
        case 'ToolCall': {
          const index = items.findIndex((item) => item.kind === 'tool' && item.id === event.id)
          if (index >= 0) {
            const existing = items[index]
            if (existing && existing.kind === 'tool') {
              if (event.name) existing.name = event.name
              if (event.input !== undefined) existing.input = event.input
              if (event.output !== undefined) existing.output = event.output
              if (event.diff !== undefined) existing.diff = event.diff
              existing.done = event.done ?? existing.done
            }
          } else {
            items.push({
              kind: 'tool',
              key: `t-${event.id}`,
              id: event.id,
              name: event.name || 'tool',
              input: event.input,
              output: event.output,
              diff: event.diff,
              done: event.done ?? false,
            })
          }
          break
        }
        case 'ApprovalRequest': {
          if (!items.some((item) => item.kind === 'approval' && item.id === event.id)) {
            items.push({
              kind: 'approval',
              key: `p-${event.id}`,
              id: event.id,
              text: event.text,
              decision: null,
            })
          }
          break
        }
        case 'StatusChange': {
          status = event.status
          statusDetail = event.detail ?? ''
          break
        }
        case 'CostUpdate': {
          cost = event.cost
          tokens = event.tokens
          break
        }
        case 'TerminalOutput':
          break
      }
      scrollToEnd()
    }

    const unsubscribe = untrack(() => onAgent(id, listener))
    return () => {
      unsubscribe()
    }
  })

  function sendPrompt(): void {
    const text = composer.trim()
    if (!text || !tile.target_ref) return
    sendAgent(tile.target_ref, { type: 'input', text })
    items.push({ kind: 'user', key: `u-${++counters.seq}`, text })
    composer = ''
    autoScroll = true
    scrollToEnd()
  }

  function stopAgent(): void {
    if (!tile.target_ref) return
    sendAgent(tile.target_ref, { type: 'stop' })
  }

  function respondApproval(item: ApprovalItem, approve: boolean): void {
    if (item.decision !== null || !tile.target_ref) return
    sendAgent(tile.target_ref, { type: 'approval', id: item.id, approve })
    item.decision = approve
  }

  function onComposerKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      sendPrompt()
    }
  }
</script>

<div class="agent-tile {focused ? 'is-focused' : ''}" data-agent={tile.target_ref} data-status={status}>
  <header class="tile-head">
    <div class="head-main">
      <div class="title-row">
        <span class="agent-name" title={tile.target_ref}>{agentLabel}</span>
        <span class="status-badge status-{status}" aria-live="polite" title={statusDetail || STATUS_LABEL[status]}>
          <span class="status-dot" aria-hidden="true"></span>
          {STATUS_LABEL[status]}
        </span>
      </div>
      {#if workstream}
        <div class="meta-row">
          <span class="muted mono" title="Branch">{workstream.branch}</span>
          {#if workstream.ticket_id !== null}
            <button
              type="button"
              class="ref-chip ref-ticket"
              data-ref={'#' + workstream.ticket_id}
              title={'Open ticket #' + workstream.ticket_id}
              onclick={() => openRef('#' + workstream.ticket_id)}
            >#{workstream.ticket_id}</button>
          {/if}
        </div>
      {/if}
    </div>
    <div class="head-meta">
      {#if cost > 0 || tokens > 0}
        <span class="pill" title={`Cost ${formatCost(cost)} · ${tokens} tokens`}>
          {formatCost(cost)}<span class="pill-sep" aria-hidden="true">·</span>{formatTokens(tokens)}
        </span>
      {/if}
      {#if status !== 'idle' && status !== 'exited' && tile.target_ref}
        <button type="button" class="btn subtle" onclick={stopAgent} title="Stop this agent">Stop</button>
      {/if}
    </div>
  </header>

  {#if statusDetail}
    <div class="status-detail" role="status">{statusDetail}</div>
  {/if}

  <div
    class="stream {items.length === 0 ? 'is-empty' : ''}"
    bind:this={scroller}
    onscroll={handleScroll}
    aria-live="polite"
    aria-label="Agent activity stream"
  >
    {#if items.length === 0}
      <div class="empty-state">
        <svg class="empty-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 5h16v11H8l-4 3.5V5Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
          <path d="M8 9h8M8 12h5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        </svg>
        <p>{status === 'working' ? 'Working — waiting for the agent to respond…' : 'No activity yet.'}</p>
        {#if !tile.target_ref}<p class="muted">No workstream is attached to this tile.</p>{/if}
      </div>
    {/if}

    {#each items as item (item.key)}
      {#if item.kind === 'user'}
        <article class="msg user-msg" aria-label="You">
          <div class="msg-body"><LinkText text={item.text} /></div>
        </article>
      {:else if item.kind === 'assistant'}
        <article class="msg assistant-msg" aria-label="Assistant">
          <div class="msg-body"><LinkText text={item.text} /></div>
        </article>
      {:else if item.kind === 'tool'}
        <details class="tool-call" open={!item.done}>
          <summary>
            <span class="tool-state {item.done ? 'done' : ''}" title={item.done ? 'Done' : 'Running'} aria-label={item.done ? 'done' : 'running'}></span>
            <span class="tool-name">{item.name || 'tool'}</span>
            {#if item.diff}<span class="tool-tag">diff</span>{/if}
            <span class="tool-caret" aria-hidden="true">›</span>
          </summary>
          <div class="tool-body">
            {#if item.input !== undefined && item.input !== ''}
              <div class="tool-section">
                <div class="section-label">Input</div>
                <pre>{prettyMaybe(item.input)}</pre>
              </div>
            {/if}
            {#if item.diff}
              <div class="tool-section">
                <div class="section-label">Changes</div>
                <pre class="inline-diff">{#each parseInlineDiff(item.diff) as line, i (i)}<span class="diff-line diff-{line.kind}">{line.text + '\n'}</span>{/each}</pre>
              </div>
            {/if}
            {#if item.output !== undefined && item.output !== ''}
              <div class="tool-section">
                <div class="section-label">Output</div>
                <pre>{item.output}</pre>
              </div>
            {/if}
            {#if (item.input === undefined || item.input === '') && (item.output === undefined || item.output === '') && !item.diff && !item.done}
              <div class="muted">Running…</div>
            {/if}
          </div>
        </details>
      {:else if item.kind === 'approval'}
        <div class="approval-card {item.decision !== null ? 'decided' : ''}" role="group" aria-label="Approval request">
          <div class="approval-head">
            <span class="approval-title">
              <svg class="icon sm" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M8 2 14 13H2L8 2Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
                <path d="M8 6.2v3.2M8 11.1v.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
              Approval required
            </span>
            {#if item.decision !== null}
              <span class="approval-decision {item.decision ? 'approved' : ''}">{item.decision ? 'Approved' : 'Denied'}</span>
            {/if}
          </div>
          <div class="approval-text"><LinkText text={item.text} /></div>
          {#if item.decision === null}
            <div class="approval-actions">
              <button type="button" class="btn primary" onclick={() => respondApproval(item, true)}>Approve</button>
              <button type="button" class="btn danger" onclick={() => respondApproval(item, false)}>Deny</button>
            </div>
          {/if}
        </div>
      {/if}
    {/each}
  </div>

  <form
    class="composer"
    onsubmit={(event) => {
      event.preventDefault()
      sendPrompt()
    }}
  >
    <textarea
      bind:value={composer}
      onkeydown={onComposerKeydown}
      rows="1"
      placeholder={tile.target_ref ? `Message ${agentLabel}` : 'No workstream attached'}
      aria-label="Agent prompt (Enter to send, Shift+Enter for newline)"
      disabled={!tile.target_ref}
    ></textarea>
    <button type="submit" class="send-btn" aria-label="Send" title="Send (Enter)" disabled={!composer.trim() || !tile.target_ref}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
  </form>
</div>

<style>
  .agent-tile {
    --col: 100%;
    --status: var(--faint);
    position: relative;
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

  .agent-tile.is-focused {
    --col: 780px;
    background: var(--bg);
  }

  .agent-tile[data-status='working'] {
    --status: var(--accent);
  }

  .agent-tile[data-status='waiting-approval'] {
    --status: var(--warn);
  }

  .agent-tile[data-status='blocked'] {
    --status: var(--danger);
  }

  /* status hairline: legible state even when the canvas is zoomed far out */
  .agent-tile::before {
    content: '';
    position: absolute;
    inset: 0 0 auto;
    height: 2px;
    background: var(--status);
    opacity: 0;
    transition: opacity var(--dur-slow) var(--ease-out);
    z-index: 2;
  }

  .agent-tile:not([data-status='idle']):not([data-status='exited'])::before {
    opacity: 1;
  }

  .agent-tile[data-status='working']::before {
    background: linear-gradient(90deg, transparent, var(--accent) 30%, var(--accent) 70%, transparent);
    background-size: 50% 100%;
    background-repeat: no-repeat;
    animation: scan 1.8s var(--ease-in-out) infinite;
  }

  .tile-head,
  .status-detail,
  .stream,
  .composer {
    padding-inline: max(12px, calc((100% - var(--col)) / 2));
  }

  .tile-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding-block: 9px;
    border-bottom: 1px solid var(--border-faint);
    flex: none;
  }

  .head-main {
    min-width: 96px;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .icon {
    width: 14px;
    height: 14px;
    flex: none;
  }

  .icon.sm {
    width: 12px;
    height: 12px;
  }

  .agent-name {
    font-weight: 600;
    font-size: var(--fs-md);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .status-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-xs);
    color: var(--muted);
    white-space: nowrap;
    flex: none;
  }

  .status-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    display: inline-block;
  }

  .status-working {
    color: var(--accent);
  }

  .status-working .status-dot,
  .status-waiting-approval .status-dot {
    animation: pulse 1.1s ease-in-out infinite;
  }

  .status-blocked {
    color: var(--danger);
  }

  .status-waiting-approval {
    color: var(--warn);
  }

  .status-idle .status-dot,
  .status-exited .status-dot {
    background: transparent;
    box-shadow: inset 0 0 0 1px currentColor;
  }

  .status-exited {
    color: var(--faint);
  }

  .meta-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    font-size: var(--fs-xs);
  }

  .mono {
    font-family: var(--mono);
  }

  .muted {
    color: var(--muted);
  }

  .head-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 20px;
    padding: 0 7px;
    border-radius: var(--r-pill);
    background: var(--surface-2);
    font-family: var(--mono);
    font-size: var(--fs-2xs);
    color: var(--text-2);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  .pill-sep {
    color: var(--faint);
  }

  .status-detail {
    padding-block: 5px;
    font-size: var(--fs-xs);
    color: var(--muted);
    border-bottom: 1px solid var(--border-faint);
    flex: none;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .btn {
    font: inherit;
    font-size: var(--fs-sm);
    height: 26px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-strong);
    background: var(--surface-2);
    color: var(--text);
    cursor: pointer;
    transition:
      background var(--dur-fast) var(--ease-out),
      border-color var(--dur-fast) var(--ease-out);
  }

  .btn:hover:not(:disabled) {
    border-color: var(--faint);
    background: var(--surface-3);
  }

  .btn:focus-visible,
  .ref-chip:focus-visible {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  .btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .btn.primary {
    background: var(--text);
    border-color: var(--text);
    color: var(--bg);
    font-weight: 600;
  }

  .btn.primary:hover:not(:disabled) {
    background: var(--text-bright);
    border-color: var(--text-bright);
  }

  .btn.danger {
    color: var(--danger);
    border-color: transparent;
    background: transparent;
  }

  .btn.danger:hover:not(:disabled) {
    border-color: transparent;
    background: var(--danger-soft);
  }

  .btn.subtle {
    height: 22px;
    padding: 0 8px;
    border-color: var(--border);
    background: transparent;
    color: var(--muted);
    font-size: var(--fs-xs);
  }

  .btn.subtle:hover:not(:disabled) {
    color: var(--danger);
    border-color: color-mix(in oklab, var(--danger) 40%, transparent);
    background: var(--danger-soft);
  }

  .ref-chip {
    display: inline-flex;
    align-items: center;
    padding: 0 5px;
    border: 1px solid var(--border);
    border-radius: var(--r-xs);
    background: var(--surface-sunken);
    color: var(--text-2);
    font: inherit;
    font-family: var(--mono);
    font-size: var(--fs-2xs);
    line-height: 1.6;
    cursor: pointer;
  }

  .ref-chip:hover {
    border-color: var(--border-strong);
    background: var(--hover);
  }

  .stream {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding-block: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    overscroll-behavior: contain;
  }

  .stream.is-empty {
    justify-content: center;
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    color: var(--faint);
    padding: 18px 12px;
    text-align: center;
    font-size: var(--fs-sm);
  }

  .empty-state p {
    margin: 0;
  }

  .empty-icon {
    width: 22px;
    height: 22px;
    opacity: 0.8;
  }

  .msg {
    min-width: 0;
  }

  .user-msg {
    align-self: flex-end;
    max-width: 88%;
    padding: 6px 10px;
    border-radius: var(--r-lg) var(--r-lg) var(--r-xs) var(--r-lg);
    background: var(--surface-3);
    color: var(--text);
  }

  .assistant-msg {
    color: var(--text);
  }

  .msg-body {
    font-size: var(--fs-md);
    line-height: 1.55;
    overflow-wrap: anywhere;
  }

  .tool-call {
    border-radius: var(--r-md);
    background: var(--surface-sunken);
    border: 1px solid var(--border-faint);
    overflow: hidden;
    min-width: 0;
  }

  .tool-call summary {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 28px;
    padding: 0 8px 0 10px;
    cursor: pointer;
    list-style: none;
    user-select: none;
  }

  .tool-call summary::-webkit-details-marker {
    display: none;
  }

  .tool-call summary:hover {
    background: var(--hover);
  }

  .tool-call summary:focus-visible {
    outline: 1.5px solid var(--accent);
    outline-offset: -1.5px;
  }

  .tool-state {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: none;
    background: var(--warn);
    animation: pulse 1.1s ease-in-out infinite;
  }

  .tool-state.done {
    background: var(--faint);
    animation: none;
  }

  .tool-name {
    font-family: var(--mono);
    font-size: var(--fs-xs);
    color: var(--text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
  }

  .tool-tag {
    font-family: var(--mono);
    font-size: var(--fs-2xs);
    color: var(--muted);
  }

  .tool-caret {
    color: var(--faint);
    font-size: 14px;
    line-height: 1;
    transition: transform var(--dur) var(--ease-out);
  }

  .tool-call[open] .tool-caret {
    transform: rotate(90deg);
  }

  .tool-body {
    border-top: 1px solid var(--border-faint);
    padding: 8px 10px 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  .tool-section {
    min-width: 0;
  }

  .section-label {
    font-size: var(--fs-2xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--faint);
    margin-bottom: 4px;
  }

  pre {
    margin: 0;
    padding: 7px 9px;
    border-radius: var(--r-sm);
    background: var(--bg);
    font-family: var(--mono);
    font-size: var(--fs-xs);
    line-height: 1.5;
    white-space: pre;
    overflow: auto;
    max-height: 260px;
    color: var(--text-2);
    tab-size: 2;
  }

  .inline-diff {
    max-height: 320px;
  }

  .diff-line {
    display: inline;
  }

  .diff-add {
    color: var(--ok);
    background: var(--ok-soft);
  }

  .diff-del {
    color: var(--danger);
    background: var(--danger-soft);
  }

  .diff-hunk {
    color: var(--info);
  }

  .diff-meta {
    color: var(--faint);
  }

  .approval-card {
    border: 1px solid color-mix(in oklab, var(--warn) 45%, transparent);
    border-radius: var(--r-md);
    background: var(--warn-soft);
    padding: 9px 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .approval-card.decided {
    border-color: var(--border-faint);
    background: transparent;
    padding-block: 6px;
    color: var(--muted);
  }

  .approval-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .approval-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-xs);
    font-weight: 600;
    color: var(--warn);
  }

  .decided .approval-title {
    color: var(--muted);
  }

  .approval-decision {
    font-size: var(--fs-xs);
    color: var(--danger);
  }

  .approval-decision.approved {
    color: var(--ok);
  }

  .approval-text {
    font-size: var(--fs-md);
    overflow-wrap: anywhere;
  }

  .approval-actions {
    display: flex;
    gap: 6px;
    justify-content: flex-end;
  }

  .composer {
    flex: none;
    position: relative;
    display: flex;
    padding-block: 10px 12px;
  }

  .composer textarea {
    flex: 1;
    min-width: 0;
    resize: none;
    field-sizing: content;
    min-height: 36px;
    max-height: 160px;
    padding: 8px 40px 8px 11px;
    border-radius: var(--r-lg);
    border: 1px solid var(--border);
    background: var(--surface-sunken);
    color: var(--text);
    font: inherit;
    font-size: var(--fs-md);
    line-height: 1.45;
    outline: none;
    transition: border-color var(--dur) var(--ease-out);
  }

  .composer textarea:focus-visible {
    border-color: var(--accent-line);
  }

  .composer textarea::placeholder {
    color: var(--faint);
  }

  .composer textarea:disabled {
    opacity: 0.5;
  }

  .send-btn {
    position: absolute;
    right: calc(max(12px, calc((100% - var(--col)) / 2)) + 5px);
    bottom: 17px;
    width: 26px;
    height: 26px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    border-radius: var(--r-sm);
    background: var(--text);
    color: var(--bg);
    transition:
      opacity var(--dur-fast) var(--ease-out),
      background var(--dur-fast) var(--ease-out);
  }

  .send-btn svg {
    width: 14px;
    height: 14px;
  }

  .send-btn:disabled {
    background: var(--surface-3);
    color: var(--faint);
  }

  .send-btn:focus-visible {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }

  @keyframes scan {
    from {
      background-position: -100% 0;
    }
    to {
      background-position: 200% 0;
    }
  }
</style>
