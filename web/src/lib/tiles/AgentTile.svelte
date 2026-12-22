<script lang="ts">
  import { onMount, tick, untrack, type Snippet } from 'svelte'
  import { attachOnTransfer, uploadFiles, type DraftFile } from './attachments'
  import PromptEditor from './PromptEditor.svelte'
  import type { CommandChoices } from './commands'
  import WorkTape from './WorkTape.svelte'
  import AttachmentPicker from './AttachmentPicker.svelte'
  import type { AgentEvent, Tile } from '../../../../packages/shared'
  import { api, connection, notify, state as projectState, onAgent, openRef, sendAgent } from '../store'
  import { restoreChat } from './chatHistory'
  import AgentReply from './AgentReply.svelte'
  import ChatMessage from './ChatMessage.svelte'
  import Trailhead from './Trailhead.svelte'
  import CopyAction from './CopyAction.svelte'
  import LinkText from './LinkText.svelte'
  import AgentControls from './AgentControls.svelte'
  import ToolActivity from './ToolActivity.svelte'
  import { addChildEvent, isRunning, updateChild, type Call, type Child } from './subagent'
  import AgentWidget from './AgentWidget.svelte'
  import AgentQuestion from './AgentQuestion.svelte'
  import Subagents from './Subagents.svelte'
  import { formatCost, formatTokens } from './util'
  import { archiveTranscript, type ApprovalItem, type StreamItem, type ToolItem } from './transcript'

  interface Props {
    tile: Tile
    focused?: boolean
    zoom?: number
    agentHeader?: Snippet
  }

  let { tile, focused = false, agentHeader = $bindable() }: Props = $props()
  onMount(() => {
    agentHeader = titlebar
    return () => { agentHeader = undefined }
  })

  type AgentStatus = 'working' | 'blocked' | 'waiting-approval' | 'idle' | 'exited'

  let archiving = $state(false)

  const STATUS_LABEL: Record<AgentStatus, string> = {
    working: 'Working',
    blocked: 'Blocked',
    'waiting-approval': 'Waiting for approval',
    idle: 'Ready',
    exited: 'Exited',
  }

  let items = $state<StreamItem[]>([])
  let images = $state.raw<string[]>([])
  let children = $state<Child[]>([])
  let preview = $state('')
  let active = $state('')
  let tape = $state(false)
  const thread = $derived(children.find(child => child.id === active))
  const pendingChildren = new Map<string, { child: Child; message?: string }>()
  const calls = new Map<string, Call>()
  let status = $state<AgentStatus>('idle')
  let statusDetail = $state('')
  let resumable = $state(false)
  let harness = $state('Agent')
  let resuming = $state(false)
  let restoring = $state(false)
  let cost = $state(0)
  let tokens = $state(0)
  let agentState = $state<Extract<AgentEvent, { type: 'AgentState' }> | null>(null)
  let modelChoices = $state<Extract<AgentEvent, { type: 'ModelChoices' }> | null>(null)
  let actionResult = $state<Extract<AgentEvent, { type: 'AgentActionResult' }> | null>(null)
  let composer = $state('')
  let files = $state<DraftFile[]>([])
  let sending = $state(false)
  let autoScroll = $state(true)
  let scroller = $state<HTMLDivElement | null>(null)
  let composerEl: PromptEditor
  let resumeRow = $state<HTMLDivElement>()
  let composerCard: HTMLDivElement
  let controls = $state<AgentControls>()!
  let commands = $state.raw<CommandChoices | null>(null)
  let commandRequest: string | null = null
  let steering = $state('')
  const counters = { seq: 0 }

  const agentId = $derived(tile.target_ref)
  const workstream = $derived($projectState?.workstreams.find((ws) => ws.id === agentId) ?? null)
  const agentLabel = $derived(workstream?.name ?? (tile.target_ref || 'Agent'))
  const ticketRef = $derived(workstream?.ticket_id != null ? `#${workstream.ticket_id}` : null)
  const task = $derived(ticketRef ? $projectState?.tickets.find(t => t.id === workstream?.ticket_id) : null)
  const canChat = $derived(Boolean(tile.target_ref) && status !== 'exited' && !restoring && !resuming)
  const online = $derived($connection === 'online')
  const emptyHeading = $derived(!tile.target_ref ? 'No agent attached'
    : restoring ? 'Loading conversation…'
    : status === 'idle' ? task?.title ?? 'What should we work on?'
    : status === 'exited' ? resumable ? 'Ready to start' : 'Session ended'
    : STATUS_LABEL[status])

  const wantsCommands = $derived(online && canChat && !thread && !files.length && composer.trimStart().startsWith('/'))

  $effect(() => {
    commands = null
    commandRequest = null
    if (!wantsCommands) return
    commandRequest = crypto.randomUUID()
    sendAgent(agentId, { type: 'queryCommands', requestId: commandRequest })
  })

  let pendingScroll = false
  function scrollToEnd(): void {
    if (!autoScroll || pendingScroll) return
    pendingScroll = true
    void tick().then(() => {
      pendingScroll = false
      if (scroller && autoScroll) scroller.scrollTop = scroller.scrollHeight
    })
  }

  function jumpToLatest(): void {
    autoScroll = true
    scrollToEnd()
  }

  function handleScroll(event: Event): void {
    const el = event.currentTarget instanceof HTMLDivElement ? event.currentTarget : null
    if (!el) return
    autoScroll = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }

  function updateTool(event: Call) {
    let call = calls.get(event.id)
    if (!call) {
      const last = items.at(-1)
      if (last?.kind !== 'tool') items.push({ kind: 'tool', key: `t-${event.id}`, calls: [] })
      const group = items[items.length - 1] as ToolItem
      group.calls.push({ ...event, started: event.done ? undefined : event.time })
      call = group.calls[group.calls.length - 1]
      calls.set(event.id, call)
    } else {
      Object.assign(call, event)
    }
  }

  function useStarter(event: MouseEvent): void {
    if (!(event.currentTarget instanceof HTMLButtonElement)) return
    const prompt = event.currentTarget.dataset.prompt
    if (!prompt) return
    if (files.length) return
    composerEl.reset(composer.trim() ? `${composer.trimEnd()}\n${prompt}` : prompt)
  }

  function openThread(id: string) {
    tape = false
    preview = ''
    active = id
    steering = ''
    jumpToLatest()
    void tick().then(() => {
      if (!id) composerEl?.focus()
      else scroller?.parentElement?.querySelector('textarea')?.focus()
    })
  }

  function stopChild(id: string) {
    const child = children.find(c => c.id === id)
    if (!child || !online || !canChat) return
    const requestId = crypto.randomUUID()
    pendingChildren.set(requestId, { child })
    sendAgent(agentId, { type: 'cancelSubagent', requestId, id })
  }

  function resetConversation() {
    resumable = resuming = restoring = false
    items = []
    images = []
    calls.clear()
    children = []
    active = preview = ''
    tape = false
    pendingChildren.clear()
    status = 'idle'
    statusDetail = ''
    cost = 0
    tokens = 0
    agentState = null
    modelChoices = null
    actionResult = null
    autoScroll = true
    counters.seq = 0
  }

  $effect(() => {
    const id = agentId
    resetConversation()
    if (!id) return

    const apply = (event: AgentEvent): void => {
      switch (event.type) {
        case 'UserPrompt':
          if (!items.some(item => item.kind === 'user' && item.key === event.id)) {
            const attachments = event.attachments ?? ''
            if (attachments) {
              const incoming = Array.from(attachments.matchAll(/^!\[.*\]\(art:\/\/([a-f0-9]+)\)$/gm), m => m[1])
              if (incoming.length) images = [...images, ...incoming]
            }
            items.push({ kind: 'user', key: event.id, text: event.text, attachments })
          }
          break
        case 'PromptRejected': {
          const item = items.find(i => i.kind === 'user' && i.key === event.id)
          if (item?.kind === 'user') item.error = event.error
          break
        }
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
        case 'ToolCall':
          updateTool(event)
          break
        case 'Widget':
          items.push({ kind: 'widget', key: `w-${event.id}`, title: event.title, html: event.html })
          break
        case 'Subagent': {
          const child = updateChild(children, event)
          if (!isRunning(child) && !items.some(i => i.kind === 'finished' && i.child === child)) {
            items.push({ kind: 'finished', key: `finished-${++counters.seq}`, child })
          }
          break
        }
        case 'SubagentEntry': {
          const child = children.find(c => c.id === event.id)
          if (child) addChildEvent(child, event)
          break
        }
        case 'Question':
          if (!items.some(i => i.kind === 'question' && i.question.id === event.id)) {
            items.push({ kind: 'question', question: event, key: `q-${event.id}` })
          }
          break
        case 'QuestionClosed':
          items = items.filter(i => i.kind !== 'question' || i.question.id !== event.id)
          break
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
          if (resuming && status !== 'exited') void revealComposer()
          statusDetail = event.detail ?? ''
          resumable = !!event.resumable
          resuming = false
          if (status === 'exited') {
            items = items.filter(i => i.kind !== 'question')
            for (const child of children) {
              if (child.status === 'pending' || child.status === 'running') child.status = 'aborted'
            }
          }
          break
        }
        case 'CostUpdate': {
          cost = event.cost
          tokens = event.tokens
          break
        }
        case 'AgentState':
          agentState = event
          break
        case 'CommandChoices':
          if (event.requestId === commandRequest) {
            commands = event
            if (event.error) notify(event.error)
          }
          return
        case 'ModelChoices':
          modelChoices = event
          break
        case 'AgentActionResult': {
          const pending = pendingChildren.get(event.requestId)
          if (pending) {
            pendingChildren.delete(event.requestId)
            if (!event.ok) notify(event.error || 'Could not update subagent')
            else if (pending.message) {
              pending.child.entries.push({ kind: 'user', text: pending.message })
              if (active === pending.child.id && steering.trim() === pending.message) steering = ''
            }
          } else actionResult = event
          break
        }
        case 'TerminalOutput':
          break
      }
      scrollToEnd()
    }

    let loading: AbortController | undefined
    let queued: AgentEvent[] = []
    const listener = (event: AgentEvent) => {
      if (event.type !== 'SessionStart') {
        if (loading) queued.push(event)
        else apply(event)
        return
      }
      loading?.abort()
      loading = undefined
      queued = []
      if (resuming && !event.transcript) void revealComposer()
      resetConversation()
      harness = event.driver?.startsWith('omp-') ? 'OMP' : event.driver === 'acp' ? 'ACP' : 'Agent'
      if (!event.transcript || !event.bytes) return
      restoring = true
      loading = new AbortController()
      const { signal } = loading
      void restoreChat(event.transcript, event.bytes, signal, apply).catch(() => {
        if (!signal.aborted) notify('Could not load the saved conversation.')
      }).finally(() => {
        if (signal.aborted) return
        for (const child of children) if (isRunning(child)) child.status = 'aborted'
        for (const call of calls.values()) if (!call.done) call.done = call.failed = true
        loading = undefined
        restoring = false
        for (const pending of queued) apply(pending)
        queued = []
        jumpToLatest()
      })
    }
    const unsubscribe = untrack(() => onAgent(id, listener))
    return () => {
      loading?.abort()
      unsubscribe()
    }
  })

  async function revealComposer() {
    const from = resumeRow?.offsetHeight
    await tick()
    if (!composerCard?.isConnected || composerCard.hidden) return
    if (document.activeElement === document.body) composerEl.focus()
    if (!from || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const to = composerCard.offsetHeight
    const motion = composerCard.animate({
      height: [`${from}px`, `${to}px`],
      opacity: [0.35, 1],
      overflow: ['clip', 'clip'],
      justifyContent: ['flex-end', 'flex-end'],
    }, { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
    if (autoScroll && scroller) {
      const observer = new ResizeObserver(scrollToEnd)
      observer.observe(scroller)
      motion.onfinish = motion.oncancel = () => observer.disconnect()
    }
  }

  async function resumeSession() {
    if (!online || !resumable || resuming) return
    resuming = true
    try {
      await api(`/api/workstreams/${encodeURIComponent(agentId)}/resume`, 'POST')
    } catch (error) {
      resuming = false
      notify(error instanceof Error ? error.message : 'Could not resume session.')
    }
  }

  function addFiles(list: FileList) {
    if (!sending && canChat && !thread) composerEl.insert(list)
  }

  async function sendPrompt(): Promise<void> {
    if (thread) {
      const message = steering.trim()
      if (!canChat || !online || !message || !isRunning(thread)) return
      const requestId = crypto.randomUUID()
      pendingChildren.set(requestId, { child: thread, message })
      sendAgent(agentId, { type: 'steerSubagent', requestId, id: thread.id, message })
      return
    }
    const text = composer.trim()
    const target = tile.target_ref
    if ((!text && !files.length) || sending || !canChat || !online) return
    if (!files.length && (text === '/model' || text === '/models') && agentState && controls.showModels()) {
      composerEl.reset()
      return
    }
    sending = true
    try {
      const id = crypto.randomUUID()
      let attachments = ''
      if (files.length) {
        attachments = await uploadFiles(files, true)
        if (target !== tile.target_ref || !online || !canChat) throw new Error('Agent disconnected during upload')
        const assets = files.map(item => item.asset!.id)
        const links = files.map((item, i) => {
          const ref = item.file.type.startsWith('image/') && 'number' in item ? `[Image #${item.number}] ` : ''
          return `${ref}${JSON.stringify(item.file.name)}: ${location.origin}/api/assets/${assets[i]}`
        })
        sendAgent(target, {
          type: 'input', text: [text, 'Attachments:', ...links].filter(Boolean).join('\n'),
          assets, turn: { id, caption: composerEl.caption(), attachments },
        })
      } else {
        sendAgent(target, { type: 'input', text, turn: { id } })
      }
      composerEl.reset()
      jumpToLatest()
      void tick().then(() => composerEl.focus())
    } catch (error) {
      notify(`Could not send: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      sending = false
    }
  }

  async function saveTranscript() {
    if (archiving) return
    archiving = true
    try {
      const model = agentState?.model
      await archiveTranscript({
        title: thread?.id || task?.title || agentLabel,
        context: [agentLabel, ticketRef, workstream?.branch, thread?.model || model?.id].filter((s): s is string => !!s),
        items, children, thread, images,
      })
      notify('Transcript saved to Artifacts / Transcripts', 'success')
    } catch (error) {
      notify(`Could not archive transcript: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      archiving = false
    }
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

{#snippet titlebar()}
  <div class="agent-meta">
    <div class="meta-main">
      <span class="agent-name">{agentState ? 'OMP' : harness}</span>
      <span class="session-name" title={agentLabel}>{agentLabel}</span>
      <span class="status-badge status-{status}" aria-live="polite" title={statusDetail || STATUS_LABEL[status]}>
        <span class="status-dot" aria-hidden="true"></span>
        <span class="status-label">{resuming ? 'Connecting…' : resumable ? items.length ? 'Saved' : 'Offline' : STATUS_LABEL[status]}</span>
        {#if statusDetail}<span class="status-detail">{statusDetail}</span>{/if}
      </span>
    </div>
    <div class="meta-right">
      {#if items.length || thread}
        <button type="button" class="archive" disabled={!online || archiving} onclick={saveTranscript}
          aria-label="Save transcript to Artifacts" title={archiving ? 'Saving…' : `Save ${thread?.id ?? 'conversation'} and tool details to Artifacts`}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 3v12m-4-4 4 4 4-4M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" />
          </svg>
        </button>
      {/if}
      {#if ticketRef}
        <button
          type="button"
          class="ref-chip"
          data-ref={ticketRef}
          title={`Open ticket ${ticketRef}`}
          onclick={() => ticketRef && openRef(ticketRef)}
        >{ticketRef}</button>
      {/if}
      {#if status !== 'idle' && status !== 'exited' && tile.target_ref}
        <button type="button" class="stop-btn" onclick={stopAgent} title="Stop this agent" aria-label="Stop agent">
          <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4.5" y="4.5" width="7" height="7" rx="1.6" fill="currentColor" /></svg>
          <span class="stop-label">Stop</span>
        </button>
      {/if}
    </div>
  </div>
{/snippet}

<div class="agent-tile {focused ? 'is-focused' : ''}" data-agent={tile.target_ref} data-status={status} {@attach attachOnTransfer(addFiles)}>
  {#if tape}
    <WorkTape agents={children} onopen={openThread} onclose={() => tape = false} />
  {/if}
  <div
    class="stream {items.length === 0 ? 'is-empty' : ''}"
    bind:this={scroller}
    onscroll={handleScroll}
    aria-live="polite"
    aria-label="Agent activity stream"
  >
    {#if thread}
      {#if thread.task && thread.entries.some(e => e.kind === 'user')}
        <details class="shared-context"><summary>Assignment</summary><AgentReply text={thread.task} /></details>
      {:else if thread.task}
        <ChatMessage role="user" text={thread.task} markdown />
      {/if}
      {#each thread.entries as entry, index (index)}
        {#if entry.kind === 'tools'}
          <ToolActivity calls={entry.calls} />
        {:else}
          <ChatMessage role={entry.kind} text={entry.text} markdown />
        {/if}
      {/each}
      {#if thread.output && !thread.entries.some(e => e.kind === 'assistant')}
        <ChatMessage role="assistant" text={thread.output} />
      {/if}
      {#if isRunning(thread)}<div class="working"><span></span>{thread.intent || 'Thinking'}</div>{/if}
    {:else}
    {#if items.length === 0}
      <div class="empty-state">
        <div class="empty-art"><Trailhead /></div>
        <h3 class="empty-heading">{emptyHeading}</h3>
        {#if canChat && status === 'idle'}
          <div class={['starters', files.length && 'hidden']} role="group" aria-label="Prompt starters">
            <button type="button" class="starter" data-prompt="Review my current changes and point out anything risky." onclick={useStarter}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.4 3.2h9.2a1 1 0 0 1 1 1v7.6a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1V4.2a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
                <path d="M5.2 6.1h5.4M5.2 9h3.1M10.5 8.3l1 1 1.4-1.7" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <span>Review changes</span>
            </button>
            <button type="button" class="starter" data-prompt={task ? `Plan the next steps for #${task.id}: ${task.title}` : 'Help me plan the next step for this workstream.'} onclick={useStarter}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M2.7 12.7c1.2-4.3 3.4-6.5 6.6-6.6 2-.1 3.5.8 4 2.4" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
                <path d="m10.8 7.3 2.6 1.4-1.7 2.3" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
                <circle cx="3" cy="12.6" r="1.2" fill="none" stroke="currentColor" stroke-width="1.2" />
              </svg>
              <span>Plan next step</span>
            </button>
            <button type="button" class="starter" data-prompt="Find the tests most relevant to my changes and how to run them." onclick={useStarter}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M6.2 2.7h3.6M7 2.7v3.5l-3 5.2c-.6 1 .1 2.1 1.2 2.1h5.6c1.1 0 1.7-1.1 1.2-2.1L9 6.2V2.7" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
                <path d="M5.6 10.1h4.8" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
              </svg>
              <span>Find tests</span>
            </button>
          </div>
        {/if}
      </div>
    {/if}

    {#each items as item (item.key)}
      {#if item.kind === 'user'}
        <ChatMessage role="user" text={item.text} attachments={item.attachments} error={item.error} />
      {:else if item.kind === 'assistant'}
        <ChatMessage role="assistant" text={item.text} {images} />
      {:else if item.kind === 'tool'}
        <ToolActivity calls={item.calls} agents={children} onopen={openThread} />
      {:else if item.kind === 'finished'}
        <button type="button" class="finished" onclick={() => preview = item.child.id}>
          <span>{item.child.status === 'completed' ? '✓' : '×'}</span>
          {item.child.id} {item.child.status === 'completed' ? 'finished' : item.child.status}
          <code>{item.child.output ?? ''}</code>
          <small>{((item.child.durationMs ?? 0) / 1000).toFixed(1)}s{item.child.cost != null ? ' · $' + item.child.cost.toFixed(4) : ''}</small>
        </button>
      {:else if item.kind === 'widget'}
        <AgentWidget title={item.title} html={item.html} />
      {:else if item.kind === 'question'}
        <AgentQuestion question={item.question} onanswer={command => sendAgent(tile.target_ref, command)} disabled={!online || !canChat} />
      {:else if item.kind === 'approval'}
        <div class="approval-card {item.decision !== null ? 'decided' : ''}" role="group" aria-label="Approval request">
          <div class="approval-head">
            <span class="approval-title">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M8 2.2 14 13H2L8 2.2Z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
                <path d="M8 6.2v3.2M8 11.1v.25" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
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
    {#if status === 'working' && items.length > 0 && items.at(-1)?.kind !== 'assistant' && items.at(-1)?.kind !== 'tool'}
      <div class="working" role="status"><span></span>Working</div>
    {/if}
    {/if}
  </div>

  <form
    class="composer"
    onsubmit={(event) => {
      event.preventDefault()
      sendPrompt()
    }}
  >
    {#if !autoScroll && items.length}
      <button type="button" class="jump" onclick={jumpToLatest} aria-label="Jump to latest message">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M8 2v11m-5-5 5 5 5-5"/></svg>
        Latest
      </button>
    {/if}
    {#if workstream?.path || tokens || cost}
      <div class="composer-meta">
        {#if workstream?.path}
          <CopyAction text={workstream.path} label={'Copy checkout path: ' + workstream.path}>
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true">
              <circle cx="4" cy="3" r="1.6" /><circle cx="4" cy="13" r="1.6" /><circle cx="12" cy="4" r="1.6" />
              <path d="M4 4.6v6.8M4 11c0-4 8-1 8-5.4" />
            </svg>
            <span class="workdir-path meta-branch">{workstream.branch || 'Checkout'}</span>
          </CopyAction>
        {/if}
        {#if cost || tokens}
          <span class="pill" title={`Cost ${formatCost(cost)} · ${tokens.toLocaleString()} tokens`}>
            <span class="token-count">{formatTokens(tokens)} tokens</span>
            <span>{formatCost(cost)}</span>
          </span>
        {/if}
      </div>
    {/if}
    {#if children.length}
      <Subagents agents={children} {active} bind:preview working={status === 'working'} onopen={openThread} onstop={stopChild} ontape={() => tape = true} />
    {/if}
    {#if resumable && !thread}
      <div class="resume" bind:this={resumeRow}>
        <span>{statusDetail || 'Continue in this checkout'}</span>
        <button class="btn primary" type="button" disabled={!online || resuming} onclick={resumeSession}>
          {resuming ? 'Connecting…' : items.length ? 'Resume session' : 'Start session'}
        </button>
      </div>
    {/if}
    <div class="composer-card" bind:this={composerCard} hidden={resumable && !thread}>
      <div hidden={!!thread}>
        <PromptEditor bind:this={composerEl} bind:value={composer} bind:files onsend={sendPrompt}
          {commands} {agentState} loadingCommands={wantsCommands && !commands}
          placeholder={!canChat ? 'Session unavailable' : !online ? 'Reconnecting…' : 'Ask a question or describe a task…'}
          disabled={!canChat || sending} />
      </div>
      {#if thread}
        <textarea bind:value={steering} rows="1" aria-label="Message {active}" onkeydown={onComposerKeydown}
          disabled={!canChat || !isRunning(thread)} placeholder={isRunning(thread) ? `Message ${active}` : `${active} ${thread.status}`} ></textarea>
      {/if}
      <div class="composer-bar">
        {#if thread}
          <button type="button" class="btn" onclick={() => openThread('')}>← Main</button>
          {thread.model ?? thread.agent}
        {:else}
        <AttachmentPicker add={addFiles} disabled={!canChat || sending} />
        <AgentControls
          bind:this={controls}
          agentState={agentState}
          choices={modelChoices}
          actionResult={actionResult}
          disabled={!tile.target_ref || status === 'exited'}
          connected={$connection === 'online'}
          onCommand={(command) => {
            if (tile.target_ref) sendAgent(tile.target_ref, command)
          }}
        />
        {/if}
        <button type="submit" class="send-btn" aria-label="Send" title="Send (Enter)" disabled={sending || (thread ? !isRunning(thread) || !steering.trim() : !composer.trim() && !files.length) || !canChat || !online}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M3 8l5-5 5 5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </div>
    </div>
  </form>
</div>

<style>
  .agent-tile {
    --paper: var(--surface);
    --pad: clamp(12px, 3%, 22px);
    --col: 760px;
    container: agent / size;
    position: relative;
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--paper);
    color: var(--text);
  }

  .is-focused { --paper: color-mix(in oklab, var(--surface) 60%, var(--bg)); }

  .stream, .composer {
    padding-inline: max(var(--pad), (100% - var(--col)) / 2);
  }

  .agent-meta, .meta-main, .meta-right, .status-badge, .pill, .stop-btn, .jump, .working {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .agent-meta {
    flex: 1;
    justify-content: space-between;
    font-size: var(--fs-xs);
    color: var(--muted);
    white-space: nowrap;
  }
  .meta-main { flex: 1; }
  .meta-right { flex: none; }
  .archive {
    display: grid; place-items: center; width: 23px; height: 23px; padding: 0;
    color: var(--muted); background: none; border: 0; border-radius: 5px;
  }
  .archive:hover { background: var(--hover); color: var(--text); }
  .archive:disabled { opacity: .5; }
  .starters.hidden { display: none; }
  .shared-context { color: var(--muted); }
  .shared-context summary { cursor: pointer; text-align: center; }
  .finished { display: flex; align-items: center; gap: 9px; border: 0; background: none; color: var(--muted); padding: 3px 0; font-size: var(--fs-sm); white-space: nowrap; }
  .finished + .finished { margin-top: -13px; }
  .finished span { color: var(--ok); }
  .finished code { overflow: hidden; text-overflow: ellipsis; }
  .finished small { margin-left: auto; font: 11px var(--mono); }
  .finished:not(:hover,:focus-visible) :is(code,small) { visibility: hidden; }
  .session-name, .workdir-path, .status-detail {
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 25cqw;
  }
  .agent-name { font-size: var(--fs-sm); font-weight: 600; color: var(--text); }
  .session-name { font-size: var(--fs-sm); color: var(--text-2); max-width: 50cqw; }
  @container (max-width: 490px) {
    .status-detail, .stop-label { display: none; }
  }
  @container (max-width: 360px) {
    .status-label, .meta-right .ref-chip { display: none; }
    .meta-main { gap: 5px; }
  }
  .workdir-path { font-family: var(--mono); }
  .status-badge { gap: 6px; flex: none; }
  .status-dot, .working span {
    width: 6px;
    height: 6px;
    background: currentColor;
    border-radius: 50%;
    flex: none;
  }
  .status-idle .status-dot { color: var(--ok); }
  .status-working .status-dot, .working span {
    color: var(--accent);
    animation: pulse 1.3s ease-in-out infinite;
  }
  .status-blocked { color: var(--danger); }
  .status-waiting-approval { color: var(--warn); }
  .composer-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 8px 3px;
    color: var(--muted);
    font-size: var(--fs-xs);
    white-space: nowrap;
  }
  .composer-meta :global(button) { min-width: 0; }
  .pill { margin-left: auto; flex: none; font-variant-numeric: tabular-nums; gap: 10px; }
  .pill span + span { padding-left: 10px; border-left: 1px solid var(--border); }
  .ref-chip, .stop-btn {
    height: 25px;
    padding: 0 7px;
    border-radius: var(--r-sm);
    background: var(--surface-2);
    color: var(--text-2);
    border: none;
    gap: 4px;
  }
  .ref-chip:hover { background: var(--surface-3); }
  .stop-btn { color: var(--danger); background: var(--danger-soft); }
  .stop-btn:hover { box-shadow: inset 0 0 0 1px currentColor; }
  .stop-btn svg { width: 14px; height: 14px; }

  .stream {
    flex: 1;
    overflow: hidden auto;
    padding-block: 18px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    overscroll-behavior: contain;
  }
  .stream > :global(*) { flex: none; }
  .is-focused .stream { padding-block: 30px; gap: 22px; }
  .stream.is-empty { padding-block: 6px; }
  .empty-state {
    margin: auto;
    display: grid;
    justify-items: center;
    text-align: center;
    width: 100%;
    gap: clamp(10px, 3cqh, 22px);
  }
  .empty-art {
    width: min(90%, 56cqh, 300px);
    margin-bottom: -6px;
  }
  .empty-heading {
    font-size: clamp(17px, 3.6cqw, 26px);
    line-height: 1.22;
    letter-spacing: -.04em;
    font-weight: 610;
    text-wrap: balance;
    overflow-wrap: anywhere;
    margin: 0;
  }
  .starters {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 7px;
  }
  .starter {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 7px 11px;
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    background: var(--surface-raised);
    color: var(--text-2);
    font-size: var(--fs-sm);
    font-weight: 500;
    white-space: nowrap;
    box-shadow: 0 1px 2px rgb(0 0 0 / .04);
    transition: transform var(--dur), border-color var(--dur);
  }
  .starter svg { width: 15px; height: 15px; color: var(--muted); }
  .starter:hover { transform: translateY(-2px); border-color: var(--border-strong); }
  .starter:hover svg { color: var(--accent); }
  .starter:active { transform: translateY(0); }

  .is-focused .stream > :global(.msg) { font-size: 15px; }
  .is-focused .stream > :global(.assistant-msg + .activity) { margin-top: -17px; }
  .working { font-size: var(--fs-sm); color: var(--muted); padding: 4px; }
  .jump {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 50%;
    transform: translateX(-50%);
    background: var(--surface-raised);
    border: 1px solid var(--border);
    box-shadow: var(--shadow-tile);
    color: var(--text-2);
    border-radius: var(--r-pill);
    font-size: var(--fs-xs);
    padding: 7px 12px 7px 9px;
  }
  .jump:hover { color: var(--text); border-color: var(--border-strong); }

  .approval-card {
    border: 1px solid color-mix(in oklab, var(--warn) 45%, var(--border));
    border-left: 3px solid var(--warn);
    border-radius: var(--r-md);
    background: color-mix(in oklab, var(--warn) 7%, var(--surface-raised));
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .approval-card.decided {
    border-color: var(--border-faint);
    border-left-color: var(--border-strong);
    background: transparent;
    padding: 8px 10px;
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

  .approval-title svg {
    width: 14px;
    height: 14px;
    flex: none;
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
    line-height: 1.55;
    overflow-wrap: anywhere;
  }

  .approval-actions {
    display: flex;
    gap: 6px;
    justify-content: flex-end;
  }

  .btn {
    height: 28px;
    padding: 0 11px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-strong);
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: var(--fs-xs);
    font-weight: 550;
    cursor: pointer;
    transition:
      background var(--dur-fast) var(--ease-out),
      border-color var(--dur-fast) var(--ease-out);
  }

  .btn:hover:not(:disabled) {
    border-color: var(--faint);
    background: var(--surface-3);
  }

  .btn.primary {
    background: var(--text);
    border-color: var(--text);
    color: var(--bg);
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

  .composer {
    flex: none;
    position: relative;
    padding-block: 7px var(--pad);
  }
  .resume { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12px; color: var(--muted); padding: 8px 0; }
  .resume span { min-width: 0; overflow-wrap: anywhere; }
  .resume button { flex: none; }
  .composer-card[hidden] { display: none; }
  .composer-card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 11px 9px 8px;
    border: 1px solid var(--border-strong);
    border-radius: 17px;
    background: var(--surface-raised);
    box-shadow: var(--shadow-tile);
    transition: border-color var(--dur), box-shadow var(--dur);
  }
  .agent-tile:global([data-dropping]) .composer-card { background: var(--accent-soft); border-color: var(--accent); }
  .composer-card:focus-within {
    border-color: color-mix(in oklab, var(--accent) 65%, var(--border-strong));
    box-shadow: 0 0 0 3px var(--accent-soft), var(--shadow-tile);
  }
  .composer textarea {
    width: 100%;
    min-height: min(3.6em, 18cqh);
    max-height: min(180px, 32cqh);
    padding: 2px 6px;
    resize: none;
    field-sizing: content;
    border: none;
    background: transparent;
    color: var(--text);
    line-height: 1.5;
    outline: none;
  }
  .composer textarea::placeholder { color: var(--muted); }
  .composer-bar { position: relative; display: flex; align-items: center; gap: 6px; }
  .send-btn {
    margin-left: auto;
    display: grid;
    place-items: center;
    flex: none;
    width: 30px;
    height: 30px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
    transition: background var(--dur-fast), transform var(--dur-fast);
  }
  .send-btn svg { width: 17px; height: 17px; }
  .send-btn:hover:not(:disabled) { background: var(--accent-hover); transform: translateY(-1px); }
  .send-btn:active:not(:disabled) { transform: scale(.92); }
  .send-btn:disabled { background: var(--surface-2); color: var(--faint); }
  @container agent (min-width: 650px) and (min-height: 490px) {
    .composer-card { padding: 14px 12px 10px; }
    .composer textarea, .stream > :global(.msg) { font-size: 14px; }
    .composer-bar { gap: 12px; }
    .send-btn { width: 33px; height: 33px; }
    .stream.is-empty { flex: 0 1 auto; margin-top: auto; padding-bottom: 4cqh; }
    .stream.is-empty + .composer { margin-bottom: auto; }
    .stream.is-empty + .composer :global(.model-panel) { max-height: min(360px, 50cqh); }
  }
  @container agent (max-width: 540px) {
    .pill span + span { border: none; padding: 0; }
    .starter { padding: 6px 8px; font-size: var(--fs-xs); gap: 4px; }
    .starters { gap: 5px; }
  }
  @container agent (max-width: 390px) {
    .starter { padding: 6px; }
    .starter svg { display: none; }
  }
  @container agent (max-height: 370px) {
    .composer { padding-block: 0 6px; }
    .composer-card { padding: 6px; gap: 3px; border-radius: 13px; }
    .composer textarea { min-height: 2em; }
    .empty-art { width: min(46cqh, 160px); }
    .empty-heading { font-size: 15px; }
    .empty-state { gap: 8px; }
  }
  @container agent (max-height: 265px) {
    .empty-art { display: none; }
  }
  @keyframes pulse { 50% { opacity: .35; } }
</style>
