<script lang="ts">
  import { tick } from 'svelte'
  import ProviderMark from '../design/ProviderMark.svelte'
  import type { AgentCommand, AgentEvent } from '../../../../packages/shared'

  type AgentStateEvent = Extract<AgentEvent, { type: 'AgentState' }>
  type ModelChoicesEvent = Extract<AgentEvent, { type: 'ModelChoices' }>
  type AgentActionResultEvent = Extract<AgentEvent, { type: 'AgentActionResult' }>
  type PickerRow = ModelChoicesEvent['rows'][number]

  interface Props {
    agentState: AgentStateEvent | null
    choices: ModelChoicesEvent | null
    actionResult: AgentActionResultEvent | null
    disabled?: boolean
    connected: boolean
    onCommand: (command: AgentCommand) => void
  }

  let { agentState, choices, actionResult, disabled = false, connected, onCommand }: Props = $props()

  let open = $state(false)
  let query = $state('')
  let rows = $state<PickerRow[]>([])
  let total = $state<number | null>(null)
  let searching = $state(false)
  let pickerError = $state('')
  let activeIndex = $state(0)
  let searchEl = $state<HTMLInputElement | null>(null)
  let listEl = $state<HTMLDivElement | null>(null)
  let effortEl = $state<HTMLSelectElement | null>(null)
  let modelTriggerEl = $state<HTMLButtonElement | null>(null)
  let rootEl = $state<HTMLDivElement | null>(null)
  let contextEl = $state<HTMLDivElement | null>(null)
  let contextOpen = $state(false)
  let contextPinned = $state(false)
  let contextFocused = $state(false)
  let pendingAction = $state<{ kind: 'model' | 'effort'; requestId: string } | null>(null)
  let actionError = $state('')

  let querySeq = 0
  let actionSeq = 0
  let activeQueryId: string | null = null
  let queryTimer: ReturnType<typeof setTimeout> | null = null
  let pickOnReply = false
  let returnFocus: HTMLElement | null = null
  const roleMode = $derived(query.startsWith('@'))
  const selected = $derived(rows[activeIndex])
  const uid = $props.id()
  const contextId = `agent-context-${uid}`
  const clientId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${uid}`

  const modelName = $derived(agentState?.model?.name ?? agentState?.model?.id ?? 'Model')
  const currentLevel = $derived(agentState?.configuredThinkingLevel ?? agentState?.thinkingLevel ?? '')
  const levels = $derived(agentState?.thinkingLevels ?? [])
  const effortLevels = $derived(currentLevel && !levels.includes(currentLevel) ? [currentLevel, ...levels] : levels)
  const usage = $derived(agentState?.contextUsage ?? null)
  const effortBars = $derived(currentLevel === 'off' ? 0 : currentLevel === 'low' || currentLevel === 'minimal' ? 1
    : currentLevel === 'medium' ? 2 : currentLevel === 'high' ? 3 : 4)
  const blocked = $derived(disabled || !connected)
  const contextTitle = $derived(
    usage
      ? `Context: ${usage.tokens.toLocaleString()} / ${usage.contextWindow.toLocaleString()} tokens (${contextPercent(usage.percent)})`
      : '',
  )
  const contextAvailable = $derived(usage ? Math.max(0, usage.contextWindow - usage.tokens) : 0)
  const contextPopoverLabel = $derived(
    usage
      ? `Context usage: ${usage.tokens.toLocaleString()} of ${usage.contextWindow.toLocaleString()} tokens used, ${contextAvailable.toLocaleString()} available`
      : 'Context usage',
  )

  function contextPercent(percent: number): string {
    if (!Number.isFinite(percent) || percent <= 0) return '0%'
    return percent < 1 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`
  }

  function contextProgress(percent: number): number {
    if (!Number.isFinite(percent)) return 0
    return Math.min(100, Math.max(0, percent))
  }

  function closeContext(): void {
    contextPinned = false
    contextOpen = false
  }

  function toggleContext(): void {
    if (open) closePicker()
    if (contextPinned) {
      contextPinned = false
      contextOpen = false
    } else {
      contextPinned = true
      contextOpen = true
    }
  }

  function scrollActive(): void {
    const option = listEl?.querySelector<HTMLElement>('[data-active="true"]')
    if (!listEl || !option) return
    const bottom = option.offsetTop + option.offsetHeight
    if (option.offsetTop < listEl.scrollTop) listEl.scrollTop = option.offsetTop
    else if (bottom > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = bottom - listEl.clientHeight
  }

  function closePicker(restoreFocus = false): void {
    if (!open) return
    open = false
    activeQueryId = null
    searching = false
    pickOnReply = false
    const target = returnFocus
    returnFocus = null
    if (queryTimer) {
      clearTimeout(queryTimer)
      queryTimer = null
    }
    if (restoreFocus) {
      void tick().then(() => {
        if (!blocked && !open) target?.focus({ preventScroll: true })
      })
    }
  }

  function requestQuery(): void {
    if (queryTimer) clearTimeout(queryTimer)
    queryTimer = null
    const requestId = `${clientId}-q-${++querySeq}`
    activeQueryId = requestId
    onCommand({ type: 'queryModels', requestId, query, limit: 50 })
  }

  function search(text: string): void {
    query = text
    activeQueryId = null
    pickOnReply = false
    rows = []
    total = null
    activeIndex = 0
    pickerError = ''
    searching = true
    if (text === '' || text === '@') requestQuery()
    else {
      if (queryTimer) clearTimeout(queryTimer)
      queryTimer = setTimeout(requestQuery, 80)
    }
  }

  async function openPicker(from: HTMLElement | null = modelTriggerEl): Promise<void> {
    if (blocked || pendingAction || open) return
    closeContext()
    returnFocus = from
    open = true
    actionError = ''
    search('')
    await tick()
    searchEl?.focus({ preventScroll: true })
  }

  export function showModels(): boolean {
    if (blocked || pendingAction) return false
    void openPicker(rootEl?.closest('.composer-card')?.querySelector<HTMLElement>('.editor') ?? modelTriggerEl)
    return true
  }

  function cancelSearch(): void {
    if (!query) {
      closePicker(true)
      return
    }
    search('')
    searchEl?.focus({ preventScroll: true })
  }

  $effect(() => {
    const tile = rootEl?.closest<HTMLElement>('.agent-tile')
    if (!tile) return
    const shortcut = (event: KeyboardEvent): void => {
      if (event.isComposing || event.defaultPrevented || !event.altKey || event.ctrlKey || event.metaKey ||
        event.shiftKey || event.code !== 'KeyP' || blocked || pendingAction) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (open) closePicker(true)
      else void openPicker(event.target instanceof HTMLElement ? event.target : modelTriggerEl)
    }
    tile.addEventListener('keydown', shortcut)
    return () => tile.removeEventListener('keydown', shortcut)
  })

  function onSearchKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return
    if (event.shiftKey || event.metaKey || event.altKey || event.ctrlKey) {
      if (event.key === 'Enter') event.preventDefault()
      return
    }
    const last = rows.length - 1
    switch (event.key) {
      case 'ArrowDown':
        activeIndex = activeIndex >= last ? 0 : activeIndex + 1
        break
      case 'ArrowUp':
        activeIndex = activeIndex === 0 ? Math.max(0, last) : activeIndex - 1
        break
      case 'Home':
        activeIndex = 0
        break
      case 'End':
        activeIndex = Math.max(0, last)
        break
      case 'PageUp':
      case 'PageDown': {
        if (listEl && selected) {
          const row = listEl.querySelector<HTMLElement>('.option')
          const page = row ? Math.max(1, Math.floor(listEl.clientHeight / row.offsetHeight)) : 1
          activeIndex = Math.max(0, Math.min(last, activeIndex + (event.key === 'PageUp' ? -page : page)))
        }
        break
      }
      case 'Enter':
        event.preventDefault()
        event.stopPropagation()
        if (selected) chooseModel(selected)
        else if (searching) {
          pickOnReply = true
          if (queryTimer) requestQuery()
        }
        return
      default:
        return
    }
    event.preventDefault()
    event.stopPropagation()
    pickOnReply = false
    void tick().then(scrollActive)
  }

  function chooseModel(row: PickerRow): void {
    if (blocked || pendingAction) return
    const requestId = `${clientId}-model-${++actionSeq}`
    pendingAction = { kind: 'model', requestId }
    actionError = ''
    onCommand({
      type: 'setModel',
      requestId,
      provider: row.provider,
      modelId: row.id,
      ...(row.role
        ? { role: row.role, ...(row.thinkingLevel ? { thinkingLevel: row.thinkingLevel } : {}) }
        : {}),
    })
    closePicker(true)
  }

  function changeEffort(event: Event): void {
    const target = event.currentTarget
    if (!(target instanceof HTMLSelectElement) || blocked || pendingAction) return
    const level = target.value
    if (!level || level === currentLevel) return
    const requestId = `${clientId}-effort-${++actionSeq}`
    pendingAction = { kind: 'effort', requestId }
    actionError = ''
    onCommand({ type: 'setThinkingLevel', requestId, level })
  }

  $effect(() => {
    if (!open) return
    const dismiss = ({ target }: Event): void => {
      if (!(target instanceof Element)) return
      if (!rootEl?.contains(target) || !target.closest('.model-panel, .model-trigger')) closePicker()
    }
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('focusin', dismiss)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('focusin', dismiss)
    }
  })

  $effect(() => {
    if (!blocked) return
    if (open) closePicker()
    closeContext()
    searching = false
    activeQueryId = null
    if (pendingAction) {
      pendingAction = null
      actionError = disabled ? 'Agent is no longer available' : 'Connection lost'
    }
  })

  $effect(() => {
    if (connected && actionError === 'Connection lost') actionError = ''
  })

  $effect(() => {
    const choice = choices
    if (!open || !choice || !activeQueryId || choice.requestId !== activeQueryId) return
    activeQueryId = null
    searching = false
    if (choice.error) {
      pickerError = choice.error
      rows = []
      total = null
      activeIndex = 0
      return
    }
    pickerError = ''
    rows = choice.rows
    total = choice.total ?? null
    activeIndex = query === '' || query === '@' ? Math.max(0, rows.findIndex(row => row.current)) : 0
    if (pickOnReply && rows[activeIndex]) chooseModel(rows[activeIndex])
    else void tick().then(scrollActive)
  })

  $effect(() => {
    if (agentState?.requestId && pendingAction && agentState.requestId === pendingAction.requestId) {
      pendingAction = null
      actionError = ''
    }
  })

  $effect(() => {
    const result = actionResult
    if (!result || !pendingAction || result.requestId !== pendingAction.requestId) return
    if (!result.ok) actionError = result.error ?? 'Update failed'
    else actionError = ''
    pendingAction = null
  })

  $effect(() => {
    const level = agentState?.configuredThinkingLevel ?? agentState?.thinkingLevel ?? ''
    if (effortEl && pendingAction?.kind !== 'effort') effortEl.value = level
  })

  $effect(() => {
    if (!contextOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeContext()
    }
    const onPointer = (event: PointerEvent): void => {
      if (contextEl && event.target instanceof Node && !contextEl.contains(event.target)) closeContext()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointer)
    }
  })

  $effect(() => () => {
    if (queryTimer) clearTimeout(queryTimer)
  })
</script>

{#if agentState}
  <div
    class="agent-controls"
    role="toolbar"
    aria-label="Model and effort controls"
    aria-busy={!!pendingAction}
    tabindex="-1"
    bind:this={rootEl}
    onkeydown={(event) => {
      if (open && event.key === 'Escape' && !event.isComposing) {
        event.stopPropagation()
        event.preventDefault()
        cancelSearch()
      }
    }}
  >
    <button
      bind:this={modelTriggerEl}
      type="button"
      class="model-trigger"
      disabled={blocked}
      aria-disabled={!!pendingAction}
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-keyshortcuts="Alt+P"
      title={`${agentState.model ? `${agentState.model.provider}/${agentState.model.id}` : 'Switch model'} (Alt+P)`}
      onclick={() => open ? closePicker() : openPicker()}
      onkeydown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        void openPicker()
      }}
    >
      {#if agentState.model}<ProviderMark provider={agentState.model.provider} />{/if}
      <span class="trigger-label">{pendingAction?.kind === 'model' ? 'Switching…' : modelName}</span>
      <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true">
        <path d="m4.2 6.2 3.8 3.8 3.8-3.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>

    {#if effortLevels.length > 0}
      <label class="effort-wrap" title="Thinking effort">
        <svg class="effort-icon" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
          {#each [4, 7, 10, 13] as height, i (height)}
            <rect x={1 + i * 4} y={14 - height} width="2.4" height={height} rx="1"
              opacity={i < effortBars ? 1 : .22} />
          {/each}
        </svg>
        <select
          bind:this={effortEl}
          class="effort-select"
          disabled={blocked || !!pendingAction || effortLevels.length < 2}
          onchange={changeEffort}
          aria-label="Thinking effort"
        >
          {#each effortLevels as level (level)}
            <option value={level}>{level}</option>
          {/each}
        </select>
        <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m4.2 6.2 3.8 3.8 3.8-3.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </label>
    {/if}

    {#if usage}
      <div class="ctx-wrap" bind:this={contextEl}>
        <button
          type="button"
          class="ctx-pill"
          aria-haspopup="dialog"
          aria-expanded={contextOpen}
          aria-controls={contextId}
          aria-label={contextTitle}
          onpointerenter={() => {
            if (!contextPinned) contextOpen = true
          }}
          onpointerleave={() => {
            if (!contextPinned && !contextFocused) contextOpen = false
          }}
          onfocus={() => {
            contextFocused = true
            contextOpen = true
          }}
          onblur={() => {
            contextFocused = false
            if (!contextPinned) contextOpen = false
          }}
          onclick={toggleContext}
        >
          <svg class="ctx-ring" viewBox="0 0 16 16" aria-hidden="true">
            <circle class="ctx-track" cx="8" cy="8" r="5.5" />
            <circle
              class={contextProgress(usage.percent) >= 85 ? 'ctx-value ctx-high' : 'ctx-value'}
              cx="8"
              cy="8"
              r="5.5"
              pathLength="100"
              stroke-dasharray="100"
              stroke-dashoffset={100 - contextProgress(usage.percent)}
              transform="rotate(-90 8 8)"
            />
          </svg>
          <span class="ctx-pct">{contextPercent(usage.percent)}</span>
        </button>
        {#if contextOpen}
          <div class="context-popover" id={contextId} role="dialog" aria-label={contextPopoverLabel}>
            <div class="context-popover-head">
              <span class="context-popover-title">Context</span>
              <span class="ctx-popover-pct mono">{contextPercent(usage.percent)}</span>
            </div>
            <div class="context-slim" aria-hidden="true">
              <span
                class={contextProgress(usage.percent) >= 85 ? 'context-slim-fill high' : 'context-slim-fill'}
                style={`width: ${contextProgress(usage.percent)}%`}
              ></span>
            </div>
            <div class="context-row">
              <span class="context-key">Used / limit</span>
              <span class="context-value mono">{usage.tokens.toLocaleString()} / {usage.contextWindow.toLocaleString()}</span>
            </div>
            <div class="context-row">
              <span class="context-key">Available</span>
              <span class="context-value mono">{contextAvailable.toLocaleString()} tokens</span>
            </div>
          </div>
        {/if}
      </div>
    {/if}

    <span class="sr-only control-status" role="status">{#if pendingAction}Updating…{/if}</span>

    {#if actionError}
      <div class="control-error" role="alert">{actionError}</div>
    {/if}

    {#if open}
      <div class="model-panel">
        <div class="panel-heading">
          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round">
            <rect x="3" y="3" width="10" height="10" rx="2" />
            <path d="M6 1v2m4-2v2M6 13v2m4-2v2M1 6h2m-2 4h2m10-4h2m-2 4h2M6 6h4v4H6z" />
          </svg>
          <strong>Switch model</strong>
          <span class="scope">{roleMode ? 'Model and effort' : 'Session only'}</span>
          <button
            type="button"
            class="role-switch"
            aria-pressed={roleMode}
            title="Type @ to switch to a quick role"
            onclick={() => {
              search(roleMode ? '' : '@')
              searchEl?.focus({ preventScroll: true })
            }}
          >
            <span class="mono">@</span> Quick roles
          </button>
        </div>
        <div class="search-row">
          <svg class="search-icon" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.4" />
            <path d="m10.5 10.5 3 3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          </svg>
          <input
            bind:this={searchEl}
            class="search-input"
            type="search"
            value={query}
            maxlength="120"
            disabled={blocked}
            oninput={(event) => search(event.currentTarget.value)}
            onkeydown={onSearchKeydown}
            placeholder="Search models, @ for quick roles…"
            aria-label="Search models"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={`agent-model-options-${uid}`}
            aria-activedescendant={selected ? `agent-model-opt-${uid}-${activeIndex}` : undefined}
            autocomplete="off"
            spellcheck="false"
          />
          {#if !searching && !pickerError}
            <span class="result-count mono" role="status">
              {rows.length}{#if total !== null && total > rows.length} / {total}{/if}
              <span class="sr-only">{roleMode ? 'roles' : 'models'}</span>
            </span>
          {/if}
        </div>
        <div class="option-list" bind:this={listEl} id={`agent-model-options-${uid}`} role="listbox" aria-label={roleMode ? 'Quick roles' : 'Models'} aria-busy={searching}>
          {#if pickerError}
            <div class="picker-error" role="alert">{pickerError}</div>
          {:else if searching}
            <div class="picker-empty" role="status">Searching…</div>
          {:else if !rows.length}
            <div class="picker-empty">{roleMode ? 'No matching quick roles' : query ? 'No matching models' : 'No models available'}</div>
          {:else}
            {#each rows as row, index (`${row.provider}/${row.id}/${row.role ?? ''}`)}
              <button
                type="button"
                class={['option', row.overContext && 'over-context']}
                role="option"
                id={`agent-model-opt-${uid}-${index}`}
                title={`${row.name} · ${row.provider}/${row.id}`}
                aria-selected={index === activeIndex}
                data-active={index === activeIndex}
                data-current={!!row.current}
                tabindex="-1"
                disabled={blocked || !!pendingAction}
                onpointermove={(event) => {
                  if (event.pointerType === 'mouse') activeIndex = index
                }}
                onclick={() => chooseModel(row)}
              >
                <svg class="cursor" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="m4 2.5 3.5 3.5L4 9.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
                <ProviderMark provider={row.provider} />
                <span class="option-main mono">
                  {#if row.role}
                    <span class="option-role">@{row.role}</span>
                    <span class="role-model">{row.id}</span>
                  {:else}
                    <span class="option-provider">{row.provider}/</span><span class="option-id">{row.id}</span>
                  {/if}
                </span>
                {#if row.current}
                  <span class="option-check" role="img" aria-label="Current model" title="Current model">
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="m3 8 3 3 7-7" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </span>
                {/if}
                {#if row.overContext}
                  <span class="warn-tag">Over context</span>
                {:else if row.thinkingLevel}
                  <span class="option-level mono">{row.thinkingLevel}</span>
                {:else if !row.role && row.roles?.length}
                  <span class="tag">{row.roles[0].label}{row.roles.length > 1 ? ` +${row.roles.length - 1}` : ''}</span>
                {/if}
              </button>
            {/each}
          {/if}
        </div>
        {#if selected}
          <div class="preview">
            <span class="option-name" title={`${selected.name} · ${selected.provider}/${selected.id}`}>{selected.name}</span>
            {#if selected.overContext}
              <span class="warn-tag">Context exceeds model limit</span>
            {:else}
              {#if selected.current}<span class="current-tag">Current</span>{/if}
              {#if selected.role}
                <span class="mono">{selected.provider}</span>
              {:else if selected.roles}
                {#each selected.roles as held (held.role)}
                  <span class="tag" title={held.label}>@{held.role}</span>
                {/each}
              {/if}
            {/if}
          </div>
        {/if}
        <div class="panel-foot">
          <span class="navigate"><kbd>↑↓</kbd> {roleMode ? 'Roles' : 'Models'}</span>
          <span><kbd>↵</kbd> {roleMode ? 'Apply role' : 'Use for session'}</span>
          <span><kbd>Esc</kbd> {query ? 'Clear' : 'Close'}</span>
        </div>
      </div>
    {/if}
  </div>
{/if}

<style>
  .agent-controls {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 2px;
    color: var(--text-2);
    font-size: var(--fs-xs);
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }

  .model-trigger {
    flex: 0 1 auto;
    min-width: 0;
    max-width: min(42cqw, 280px);
    height: 28px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 6px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    font: inherit;
    font-size: var(--fs-sm);
    font-weight: 560;
    text-align: left;
    cursor: pointer;
    transition:
      background var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }

  .model-trigger:hover:not(:disabled),
  .model-trigger[aria-expanded='true'] {
    background: var(--hover);
    color: var(--text);
  }

  .model-trigger:disabled,
  .model-trigger[aria-disabled='true'],
  .effort-select:disabled,
  .option:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .trigger-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .chevron {
    width: 12px;
    height: 12px;
    flex: none;
    color: var(--muted);
  }

  .effort-wrap {
    flex: none;
    height: 28px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 6px;
    border-radius: var(--r-sm);
    color: var(--text-2);
    cursor: pointer;
    transition:
      background var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }

  .effort-wrap:hover {
    background: var(--hover);
    color: var(--text-2);
  }

  .effort-wrap:has(.effort-select:focus-visible) {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  .effort-icon {
    width: 13px;
    height: 13px;
    flex: none;
  }

  .effort-select {
    min-width: 0;
    field-sizing: content;
    appearance: none;
    height: 24px;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: var(--fs-sm);
    text-transform: capitalize;
    cursor: pointer;
    outline: none;
  }

  .ctx-wrap {
    margin-left: auto;
    flex: none;
    display: inline-flex;
    align-items: center;
  }

  .ctx-pill {
    flex: none;
    height: 28px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 5px;
    border: 0;
    border-radius: var(--r-pill);
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: var(--fs-xs);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }

  .ctx-pill:hover,
  .ctx-pill[aria-expanded='true'] {
    background: var(--hover);
    color: var(--text-2);
  }

  .context-popover {
    position: absolute;
    right: 0;
    bottom: calc(100% + 10px);
    z-index: 8;
    width: 224px;
    max-width: 100%;
    padding: 10px 11px;
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    background: var(--surface-raised);
    box-shadow: var(--shadow-pop);
    color: var(--text);
    font-size: var(--fs-xs);
    pointer-events: none;
    animation: pop var(--dur) var(--ease-out);
  }

  .context-popover-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }

  .context-popover-title {
    font-weight: 600;
    color: var(--text-2);
  }

  .ctx-popover-pct {
    color: var(--muted);
    font-size: var(--fs-2xs);
  }

  .context-slim {
    height: 4px;
    margin-bottom: 8px;
    border-radius: var(--r-pill);
    background: var(--border);
    overflow: hidden;
  }

  .context-slim-fill {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--text-2);
    transition: width var(--dur-slow) var(--ease-out);
  }

  .context-slim-fill.high {
    background: var(--warn);
  }

  .context-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    padding-top: 5px;
  }

  .context-row + .context-row {
    margin-top: 5px;
    border-top: 1px solid var(--border-faint);
  }

  .context-key {
    color: var(--muted);
    white-space: nowrap;
  }

  .context-value {
    color: var(--text-2);
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .ctx-ring {
    width: 15px;
    height: 15px;
    flex: none;
    overflow: visible;
  }

  .ctx-track,
  .ctx-value {
    fill: none;
    stroke-width: 1.6;
  }

  .ctx-track {
    stroke: var(--border-strong);
  }

  .ctx-value {
    stroke: var(--text-2);
    stroke-linecap: round;
    transition: stroke-dashoffset var(--dur-slow) var(--ease-out);
  }

  .ctx-value.ctx-high {
    stroke: var(--warn);
  }

  .ctx-pct {
    line-height: 1;
  }

  .model-trigger:focus-visible,
  .ctx-pill:focus-visible,
  .option:focus-visible {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  .control-error {
    position: absolute;
    left: 0;
    right: 0;
    bottom: calc(100% + 8px);
    z-index: 7;
    padding: 7px 9px;
    border: 1px solid color-mix(in oklab, var(--danger) 35%, var(--border));
    border-radius: var(--r-md);
    background: var(--surface-raised);
    box-shadow: var(--shadow-pop);
    color: var(--danger);
    font-size: var(--fs-xs);
    overflow-wrap: anywhere;
  }

  .model-panel {
    container: picker / size;
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    z-index: 6;
    width: min(100%, 430px);
    height: min(360px, 72cqh, 100cqh - 78px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-lg);
    background: var(--surface-raised);
    box-shadow: var(--shadow-pop);
    animation: pop var(--dur) var(--ease-out);
  }

  .mono {
    font-family: var(--mono);
  }

  .panel-heading, .search-row, .preview, .panel-foot {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 12px;
    color: var(--muted);
    white-space: nowrap;
  }

  .panel-heading {
    height: 36px;
    border-bottom: 1px solid var(--border-faint);
  }

  .panel-heading svg, .search-icon {
    flex: none;
    width: 14px;
    height: 14px;
    color: var(--text-2);
  }

  .panel-heading strong {
    color: var(--text);
    font-size: var(--fs-sm);
    font-weight: 600;
  }

  .role-switch {
    margin-left: auto;
    padding: 4px 6px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
  }

  .role-switch:hover {
    background: var(--hover);
  }

  .role-switch[aria-pressed='true'] {
    color: var(--accent);
    background: var(--accent-soft);
  }

  .search-row {
    height: 36px;
    border-bottom: 1px solid var(--border);
  }

  .search-icon {
    color: var(--muted);
  }

  .search-input {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text);
    font-size: var(--fs-sm);
    caret-color: var(--accent);
    outline: none;
    appearance: none;
  }

  .search-input::placeholder {
    color: var(--muted);
  }

  .search-input::-webkit-search-cancel-button {
    display: none;
  }

  .result-count {
    font-size: var(--fs-2xs);
  }

  .option-list {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 4px;
  }

  .option {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 28px;
    padding: 0 8px 0 3px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text);
    text-align: left;
    white-space: nowrap;
  }

  .option[data-active='true'] {
    background: var(--accent-soft);
  }

  .cursor {
    flex: none;
    width: 12px;
    height: 12px;
    opacity: 0;
    color: var(--accent);
  }

  .option[data-active='true'] .cursor {
    opacity: 1;
  }

  .option-main {
    display: flex;
    flex: 1;
    min-width: 0;
    align-items: center;
  }

  .option-provider, .option-id, .option-role, .role-model, .tag, .option-name {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .option-provider {
    flex: none;
    max-width: 40%;
    color: var(--muted);
  }

  .option[data-active='true'] .option-id, .option-role {
    color: color-mix(in oklab, var(--accent) 75%, var(--text));
    font-weight: 600;
  }

  .role-model {
    margin-left: 10px;
    color: var(--muted);
  }

  .option-role {
    flex: none;
    max-width: 60%;
  }

  .option-check {
    color: var(--ok);
  }

  .option-check svg {
    display: block;
    width: 14px;
    height: 14px;
  }

  .option.over-context .option-main {
    opacity: 0.68;
  }

  .option-level, .warn-tag, .tag, .current-tag {
    font-size: var(--fs-2xs);
  }

  .option-level {
    color: var(--muted);
  }

  .tag, .current-tag {
    padding: 2px 5px;
    border-radius: var(--r-xs);
    background: var(--surface-3);
    color: var(--text-2);
    max-width: 28%;
  }

  .current-tag {
    color: var(--ok);
    background: var(--ok-soft);
  }

  .warn-tag {
    color: var(--warn);
  }

  .preview {
    height: 34px;
    gap: 5px;
    overflow: hidden;
    border-top: 1px solid var(--border);
  }

  .option-name {
    flex: 1 0 38%;
    color: var(--text-2);
    font-weight: 550;
  }

  .picker-empty, .picker-error {
    padding: 12px 8px;
    color: var(--muted);
    text-align: center;
    overflow-wrap: anywhere;
  }

  .picker-error {
    color: var(--danger);
  }

  .panel-foot {
    height: 33px;
    gap: 14px;
    border-top: 1px solid var(--border-faint);
    background: var(--surface);
    font-size: var(--fs-2xs);
  }

  .panel-foot span {
    display: flex;
    align-items: center;
    gap: 5px;
  }

  .panel-foot span:last-child {
    margin-left: auto;
  }

  .panel-foot kbd {
    padding: 2px 4px;
    color: var(--text-2);
    background: var(--surface-raised);
  }

  @container picker (max-width: 345px) {
    .scope, .panel-foot .navigate { display: none; }
    .role-switch { padding-inline: 3px; }
    .panel-heading, .search-row, .panel-foot, .preview { padding-inline: 8px; gap: 5px; }
    .option { gap: 4px; padding-right: 5px; }
    .option-provider { max-width: 31%; }
    .option .tag { display: none; }
    .preview .warn-tag { max-width: 55%; overflow: hidden; text-overflow: ellipsis; }
  }

  @container picker (max-width: 240px) {
    .panel-heading svg, .option-provider, .result-count, .preview { display: none; }
    .panel-heading strong { font-size: var(--fs-xs); }
    .option-role { max-width: 100%; }
    .role-model { display: none; }
  }

  @container picker (max-height: 235px) {
    .preview { display: none; }
    .panel-heading, .search-row, .panel-foot { height: 30px; }
    .option { height: 25px; }
  }

  @container picker (max-height: 190px) {
    .panel-heading { display: none; }
  }

  @container picker (max-height: 145px) {
    .panel-foot { display: none; }
  }

  @container agent (max-width: 430px) {
    .model-trigger, .effort-select { font-size: var(--fs-xs); }
    .model-trigger { max-width: 48cqw; }
    .effort-wrap { padding-inline: 4px; }
    .effort-wrap .chevron { display: none; }
    .ctx-pill { gap: 2px; padding: 0 3px; }
  }
  @container agent (max-width: 300px) {
    .ctx-pct, .effort-icon { display: none; }
  }

  @keyframes pop {
    from {
      opacity: 0;
      transform: translateY(4px) scale(0.985);
    }
  }

</style>
