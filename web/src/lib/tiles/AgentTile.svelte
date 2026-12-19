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

<div class="agent-tile {focused ? 'is-focused' : ''}" data-agent={tile.target_ref}>
  <header class="tile-head">
    <div class="head-main">
      <div class="title-row">
        <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 1.5 9.7 5l3.8.5-2.8 2.7.7 3.8L8 10.2 4.6 12l.7-3.8L2.5 5.5 6.3 5 8 1.5Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
        </svg>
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
          {formatCost(cost)} · {formatTokens(tokens)} tok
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
        <article class="msg user-msg">
          <div class="msg-role">You</div>
          <div class="msg-body"><LinkText text={item.text} /></div>
        </article>
      {:else if item.kind === 'assistant'}
        <article class="msg assistant-msg">
          <div class="msg-role">Assistant</div>
          <div class="msg-body"><LinkText text={item.text} /></div>
        </article>
      {:else if item.kind === 'tool'}
        <details class="tool-call" open={!item.done}>
          <summary>
            <span class="tool-caret" aria-hidden="true">▸</span>
            <span class="tool-name">{item.name || 'tool'}</span>
            <span class="tool-state {item.done ? 'done' : ''}">{item.done ? 'done' : 'running'}</span>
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
      rows="2"
      placeholder={tile.target_ref ? `Prompt ${agentLabel}… (Enter to send, Shift+Enter for newline)` : 'No workstream attached'}
      aria-label="Agent prompt"
      disabled={!tile.target_ref}
    ></textarea>
    <button type="submit" class="btn primary send-btn" disabled={!composer.trim() || !tile.target_ref}>Send</button>
  </form>
</div>

<style>
  .agent-tile {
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
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
    flex: none;
  }

  .head-main {
    min-width: 96px;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .icon {
    width: 14px;
    height: 14px;
    color: var(--accent);
    flex: none;
  }

  .icon.sm {
    width: 13px;
    height: 13px;
  }

  .agent-name {
    font-weight: 650;
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }

  .status-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 10.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.035em;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid var(--border);
    color: var(--muted);
    background: var(--bg);
    white-space: nowrap;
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
    border-color: rgba(120, 224, 192, 0.35);
  }

  .status-working .status-dot {
    animation: pulse 1.1s ease-in-out infinite;
  }

  .status-blocked {
    color: var(--danger);
    border-color: rgba(255, 138, 138, 0.4);
  }

  .status-waiting-approval {
    color: var(--warn);
    border-color: rgba(255, 212, 121, 0.45);
  }

  .status-waiting-approval .status-dot {
    animation: pulse 1.1s ease-in-out infinite;
  }

  .status-exited {
    color: var(--muted);
  }

  @keyframes pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.35;
    }
  }

  .meta-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    font-size: 11px;
  }

  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }

  .muted {
    color: var(--muted);
  }

  .head-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    flex-wrap: wrap;
    justify-content: flex-end;
  }

  .pill {
    font-size: 11px;
    color: var(--muted);
    padding: 2px 7px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--bg);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  .status-detail {
    padding: 4px 10px;
    font-size: 11.5px;
    color: var(--muted);
    border-bottom: 1px solid var(--border);
    background: rgba(24, 24, 32, 0.85);
    flex: none;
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
  }

  .btn:hover:not(:disabled) {
    border-color: #4a4a64;
    background: #2a2a3a;
  }

  .btn:focus-visible,
  .ref-chip:focus-visible,
  textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .btn.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #06251e;
    font-weight: 650;
  }

  .btn.primary:hover:not(:disabled) {
    background: #8debd0;
    border-color: #8debd0;
  }

  .btn.danger {
    color: var(--danger);
    border-color: rgba(255, 138, 138, 0.4);
    background: rgba(255, 138, 138, 0.08);
  }

  .btn.danger:hover:not(:disabled) {
    border-color: var(--danger);
    background: rgba(255, 138, 138, 0.16);
  }

  .btn.subtle {
    background: transparent;
  }

  .ref-chip {
    display: inline-flex;
    align-items: center;
    padding: 0 5px;
    border: 1px solid #3b3b4f;
    border-radius: 4px;
    background: #20202c;
    color: var(--accent);
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }

  .ref-chip:hover {
    border-color: var(--accent);
    background: #263a3a;
  }

  .stream {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 9px;
    scrollbar-width: thin;
    scrollbar-color: #3a3a50 transparent;
  }

  .stream.is-empty {
    justify-content: center;
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    color: var(--muted);
    padding: 18px 12px;
    text-align: center;
  }

  .empty-state p {
    margin: 0;
  }

  .empty-icon {
    width: 28px;
    height: 28px;
    opacity: 0.7;
  }

  .msg {
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 7px 9px;
    background: var(--bg);
    min-width: 0;
  }

  .user-msg {
    background: #1c2430;
    border-color: #32465e;
  }

  .assistant-msg {
    background: #191922;
  }

  .msg-role {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.045em;
    color: var(--muted);
    margin-bottom: 3px;
  }

  .user-msg .msg-role {
    color: var(--info);
  }

  .assistant-msg .msg-role {
    color: var(--accent);
  }

  .msg-body {
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }

  .tool-call {
    border: 1px solid var(--border);
    border-radius: 7px;
    background: #14141d;
    overflow: hidden;
    min-width: 0;
  }

  .tool-call summary {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 6px 9px;
    cursor: pointer;
    list-style: none;
    user-select: none;
  }

  .tool-call summary::-webkit-details-marker {
    display: none;
  }

  .tool-call summary:hover {
    background: #1a1a26;
  }

  .tool-call summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .tool-caret {
    display: inline-block;
    transition: transform 0.12s ease;
    color: var(--muted);
    font-size: 11px;
  }

  .tool-call[open] .tool-caret {
    transform: rotate(90deg);
  }

  .tool-name {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
  }

  .tool-state {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--warn);
    border: 1px solid rgba(255, 212, 121, 0.35);
    border-radius: 999px;
    padding: 0 6px;
  }

  .tool-state.done {
    color: var(--muted);
    border-color: var(--border);
  }

  .tool-body {
    border-top: 1px solid var(--border);
    padding: 8px 9px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  .tool-section {
    min-width: 0;
  }

  .section-label {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    margin-bottom: 3px;
  }

  pre {
    margin: 0;
    padding: 7px 8px;
    border-radius: 5px;
    background: #0d0d14;
    border: 1px solid #26263a;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    line-height: 1.45;
    white-space: pre;
    overflow: auto;
    max-height: 260px;
    color: #d8d8e4;
    tab-size: 2;
  }

  .inline-diff {
    white-space: pre;
    max-height: 320px;
  }

  .diff-line {
    display: inline;
  }

  .diff-add {
    color: #96f0d2;
    background: rgba(120, 224, 192, 0.1);
  }

  .diff-del {
    color: #ffadad;
    background: rgba(255, 138, 138, 0.1);
  }

  .diff-hunk {
    color: var(--info);
  }

  .diff-meta {
    color: var(--muted);
  }

  .approval-card {
    border: 1px solid rgba(255, 212, 121, 0.55);
    border-radius: 7px;
    background: #241f16;
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .approval-card.decided {
    opacity: 0.75;
    border-color: var(--border);
    background: var(--bg);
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
    gap: 5px;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--warn);
  }

  .approval-decision {
    font-size: 11px;
    font-weight: 650;
    color: var(--danger);
  }

  .approval-decision.approved {
    color: var(--accent);
  }

  .approval-text {
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }

  .approval-actions {
    display: flex;
    gap: 7px;
    justify-content: flex-end;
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
    color: #6f6f84;
  }

  .composer textarea:disabled {
    opacity: 0.5;
  }

  .send-btn {
    flex: none;
    height: 30px;
  }
</style>
