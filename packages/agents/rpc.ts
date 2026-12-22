import { decodeUnknownOption } from 'effect/Schema'
import { AgentEventSchema, type AgentCommand, type AgentDriver, type AgentEvent, type AgentOptions } from '../shared'
import { buildMcpServers, injectOmpMcpConfig, type McpInjection } from './mcp'
import {
  agentEnv,
  asRecord,
  closeStdin,
  drainStream,
  errorDetail,
  extractDiff,
  extractText,
  parseCommand,
  pumpLines,
  scheduleKill,
  stringifyInput,
  writeJsonLine,
  type AgentProcess,
} from './util'

type RpcMode = 'omp-rpc' | 'omp-rpc-ui'
type PendingApproval = { kind: 'select'; options: string[] } | { kind: 'confirm' }
type Question = Extract<AgentEvent, { type: 'Question' }>
type Answer = Extract<AgentCommand, { type: 'answer' }>['response']
const decodeQuestion = decodeUnknownOption(AgentEventSchema)
type ToolCallEvent = Extract<AgentEvent, { type: 'ToolCall' }>
type AgentStateEvent = Extract<AgentEvent, { type: 'AgentState' }>
type ModelChoicesEvent = Extract<AgentEvent, { type: 'ModelChoices' }>
type ModelPickerRow = ModelChoicesEvent['rows'][number]
type CommandRow = Extract<AgentEvent, { type: 'CommandChoices' }>['rows'][number]
type PendingRequest =
  | { kind: 'state'; coalesced: boolean; actionRequestId?: string }
  | { kind: 'commands'; requestId: string }
  | { kind: 'models'; requestId: string; limit: number }
  | { kind: 'setModel'; requestId: string }
  | { kind: 'setThinkingLevel'; requestId: string }
  | { kind: 'cancelSubagent' | 'steerSubagent'; requestId: string }

const MAX_MODEL_ROWS = 50
const MAX_QUERY_LENGTH = 120
const MAX_FRAME_BYTES = 1024 * 1024
const MAX_PROMPT_ASSETS = 32
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

type PromptImage = { type: 'image'; mimeType: string; data: string }
type Prompt = { message: string; images?: PromptImage[] }

async function preparePrompt(
  text: string,
  ids: readonly string[],
  resolveAsset: NonNullable<AgentOptions['resolveAsset']>,
  cancelled: () => boolean,
): Promise<Prompt> {
  const files = []
  for (const id of new Set(ids.slice(0, MAX_PROMPT_ASSETS))) {
    const file = resolveAsset(id)
    if (file) files.push(file)
  }
  if (!files.length) return { message: text }

  const message = `${text}\n\nLocal attachments:\n${files.map(file => file.path).join('\n')}`
  // Reserve the JSONL envelope, including the request id, images array and newline.
  let remaining = MAX_FRAME_BYTES - Buffer.byteLength(JSON.stringify(message)) - 128
  if (remaining < 0) return { message: text }
  const images: PromptImage[] = []
  for (const { path, mime } of files) {
    if (cancelled()) break
    if (!IMAGE_TYPES.includes(mime)) continue
    const file = Bun.file(path)
    try {
      const { size } = await file.stat()
      const image: PromptImage = { type: 'image', mimeType: mime, data: '' }
      const bytes = JSON.stringify(image).length + 1 + Math.ceil(size / 3) * 4
      if (!size || bytes > remaining || cancelled()) continue
      const data = await file.arrayBuffer()
      if (data.byteLength !== size || cancelled()) continue
      image.data = Buffer.from(data).toString('base64')
      images.push(image)
      remaining -= bytes
    } catch {
      // Unreadable blobs still have their original links in the prompt.
    }
  }
  return images.length ? { message, images } : { message }
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function textField(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

function childUpdate(frame: Record<string, unknown>): Extract<AgentEvent, { type: 'Subagent' }> | undefined {
  const payload = asRecord(frame.payload)
  if (!payload) return
  const progress = asRecord(payload.progress)
  const id = textField(progress?.id ?? payload.id, 256)
  const status = payload.status === 'started' ? 'running' : progress?.status ?? payload.status
  if (!id || (status !== 'pending' && status !== 'running' && status !== 'completed' && status !== 'aborted' && status !== 'failed')) return
  const agent = textField(payload.agent, 128) ?? 'worker'
  const task = textField(payload.task ?? payload.description, 8192)
  const event: Extract<AgentEvent, { type: 'Subagent' }> = { type: 'Subagent', id, agent, status, time: Date.now() }
  if (typeof payload.parentToolCallId === 'string') event.parent = payload.parentToolCallId
  if (task) event.task = task
  if (!progress) return event
  const intent = textField(progress.currentToolIntent ?? progress.lastIntent ?? progress.currentTool, 256)
  const model = textField(progress.resolvedModel, 180)
  if (intent) event.intent = intent
  if (model) event.model = model
  if (Array.isArray(progress.recentOutput)) {
    const output = progress.recentOutput.slice(-8).filter(line => typeof line === 'string').join('\n').slice(-4096)
    if (output) event.output = output
  }
  event.tokens = finiteNumber(progress.tokens)
  event.cost = finiteNumber(progress.cost)
  event.durationMs = finiteNumber(progress.durationMs)
  event.tools = finiteNumber(progress.toolCount)
  const limit = finiteNumber(progress.contextWindow)
  const used = finiteNumber(progress.contextTokens)
  if (limit && used !== undefined) event.percent = Math.round(100 * used / limit)
  return event
}

function cleanLevels(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const levels: string[] = []
  for (const item of value) {
    const level = textField(item, 32)
    if (!level || levels.includes(level)) continue
    levels.push(level)
    if (levels.length >= 16) break
  }
  return levels.length > 0 ? levels : undefined
}

function cleanModel(value: unknown): AgentStateEvent['model'] {
  const record = asRecord(value)
  if (!record) return undefined
  const provider = textField(record.provider, 120)
  const id = textField(record.id, 200)
  if (!provider || !id) return undefined
  return { provider, id, name: textField(record.name, 200) ?? id }
}

function cleanContextUsage(value: unknown): AgentStateEvent['contextUsage'] {
  const record = asRecord(value)
  if (!record) return undefined
  const tokens = finiteNumber(record.tokens)
  const contextWindow = finiteNumber(record.contextWindow)
  if (tokens === undefined || contextWindow === undefined || contextWindow <= 0) return undefined
  const percent = finiteNumber(record.percent) ?? (tokens / contextWindow) * 100
  return {
    tokens: Math.max(0, Math.round(tokens)),
    contextWindow: Math.max(1, Math.round(contextWindow)),
    percent: Math.max(0, percent),
  }
}

function cleanAgentState(value: unknown): Omit<AgentStateEvent, 'type' | 'requestId'> | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  const state: Omit<AgentStateEvent, 'type' | 'requestId'> = {}
  const model = cleanModel(record.model)
  if (model) state.model = model
  const thinkingLevel = textField(record.thinkingLevel, 32)
  if (thinkingLevel) state.thinkingLevel = thinkingLevel
  const configuredThinkingLevel = textField(record.configuredThinkingLevel, 32)
  if (configuredThinkingLevel) state.configuredThinkingLevel = configuredThinkingLevel
  const thinkingLevels = cleanLevels(record.thinkingLevels)
  if (thinkingLevels) state.thinkingLevels = thinkingLevels
  const contextUsage = cleanContextUsage(record.contextUsage)
  if (contextUsage) state.contextUsage = contextUsage
  return Object.keys(state).length > 0 ? state : undefined
}

function isCommandName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.startsWith('/') && !/\s/.test(value)
}

function commandSubcommands(value: unknown): CommandRow['subcommands'] {
  if (!Array.isArray(value)) return
  const rows: NonNullable<CommandRow['subcommands']>[number][] = []
  for (const item of value) {
    const sub = asRecord(item)
    const name = textField(sub?.name, 256)
    if (!name) continue
    const description = textField(sub?.description, 1024)
    const usage = textField(sub?.usage, 512)
    rows.push({ name, ...(description && { description }), ...(usage && { usage }) })
  }
  return rows.length ? rows : undefined
}

function commandRows(value: unknown): CommandRow[] | undefined {
  if (!Array.isArray(value)) return
  const rows: CommandRow[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const command = asRecord(item)
    if (!command || !isCommandName(command.name) || seen.has(command.name)) continue
    seen.add(command.name)
    const source = textField(command.source, 64)
    const argumentHint = textField(asRecord(command.input)?.hint, 512)
    const aliases = Array.isArray(command.aliases) ? command.aliases.filter(isCommandName) : undefined
    const subcommands = commandSubcommands(command.subcommands)
    rows.push({
      name: command.name, description: textField(command.description, 2048) ?? '',
      ...(source && { source }), ...(argumentHint && { argumentHint }),
      ...(aliases?.length && { aliases }), ...(subcommands && { subcommands }),
    })
  }
  return rows
}

function cleanPickerRoles(value: unknown): ModelPickerRow['roles'] {
  if (!Array.isArray(value)) return undefined
  const roles: NonNullable<ModelPickerRow['roles']> = []
  for (const item of value) {
    const record = asRecord(item)
    if (!record) continue
    const role = textField(record.role, 80)
    if (!role) continue
    roles.push({ role, label: textField(record.label, 80) ?? role })
    if (roles.length >= 16) break
  }
  return roles.length > 0 ? roles : undefined
}

function cleanPickerRow(value: unknown): ModelPickerRow | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  const provider = textField(record.provider, 120)
  const id = textField(record.id, 200)
  if (!provider || !id) return undefined
  const role = textField(record.role, 80)
  const roles = cleanPickerRoles(record.roles)
  const thinkingLevel = textField(record.thinkingLevel, 32)
  const row: ModelPickerRow = {
    provider,
    id,
    name: textField(record.name, 200) ?? id,
    ...(role ? { role } : {}),
    ...(roles ? { roles } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(record.overContext === true ? { overContext: true } : {}),
    ...(record.current === true ? { current: true } : {}),
  }
  return row
}

function cleanPickerResult(value: unknown, limit: number): Omit<ModelChoicesEvent, 'type' | 'requestId'> {
  const record = asRecord(value)
  if (!record) return { rows: [] }
  const rows: ModelPickerRow[] = []
  const rawRows = Array.isArray(record.rows) ? record.rows : []
  const max = Math.min(Math.max(1, Math.trunc(limit)), MAX_MODEL_ROWS)
  for (const item of rawRows) {
    if (rows.length >= max) break
    const row = cleanPickerRow(item)
    if (row) rows.push(row)
  }
  const result: Omit<ModelChoicesEvent, 'type' | 'requestId'> = { rows }
  const total = finiteNumber(record.total)
  if (total !== undefined && total >= 0) result.total = Math.trunc(total)
  return result
}

function responseError(frame: Record<string, unknown>, fallback: string): string {
  return textField(frame.error, 300) ?? fallback
}

function errorFromPromptResult(result: Record<string, unknown>): string {
  const error = asRecord(result.error)
  if (error && typeof error.message === 'string') return error.message
  if (typeof result.error === 'string') return result.error
  return 'prompt failed'
}

function pickSelectOption(options: string[], approve: boolean): string {
  const rejectPattern = /reject|deny|decline|cancel|no\b|disallow/i
  const allowPattern = /allow|approve|accept|yes\b|once|always/i
  if (approve) {
    return options.find((option) => allowPattern.test(option)) ?? options.find((option) => !rejectPattern.test(option)) ?? options[0] ?? ''
  }
  return options.find((option) => rejectPattern.test(option)) ?? [...options].reverse().find((option) => !allowPattern.test(option)) ?? options[options.length - 1] ?? ''
}

export async function startOmpRpcDriver(
  options: AgentOptions,
  emit: (event: AgentEvent) => void,
  mode: RpcMode,
): Promise<AgentDriver> {
  const base = parseCommand(options.cmd, ['omp'])
  const args = [...base.args]
  if (options.resumeSession) {
    for (let i = args.length - 1; i >= 0; i--) {
      const flag = args[i]
      if (/^(?:--continue|-c)$/.test(flag)) args.splice(i, 1)
      if (/^(?:--resume|--session-id|--restore|--fork|-r)(?:=|$)/.test(flag)) {
        args.splice(i, flag.includes('=') || args[i + 1]?.startsWith('-') ? 1 : 2)
      }
    }
    args.push(`--resume=${options.resumeSession}`)
  }
  if (!args.some((arg) => arg === '--mode' || arg.startsWith('--mode='))) {
    args.push(mode === 'omp-rpc-ui' ? '--mode=rpc-ui' : '--mode=rpc')
  }

  if (base.program.split('/').at(-1) === 'omp' && !args.some(arg => arg === '--no-tools' || arg.startsWith('--append-system-prompt'))) {
    args.push('--append-system-prompt', 'In this Cairn conversation, use the Cairn MCP render_widget tool for inline HTML visuals. From bash, run mcp-cairn render_widget - with a JSON object {"title":"…","html":"…"} on stdin. Use self-contained HTML, CSS and inline SVG only. No scripts or network. Only widget_ready confirms delivery.')
  }

  let injection: McpInjection | undefined
  try {
    injection = injectOmpMcpConfig(options.workstream.path, buildMcpServers(options))
  } catch (error) {
    throw new Error(`failed to inject MCP config: ${errorDetail(error)}`, { cause: error })
  }

  let proc: AgentProcess
  try {
    proc = Bun.spawn([base.program, ...args], {
      cwd: options.workstream.path,
      env: { OMP_MCP_STARTUP_TIMEOUT_MS: '3000', ...agentEnv(options) },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    }) as unknown as AgentProcess
  } catch (error) {
    injection.restore()
    throw new Error(`failed to spawn ${base.program}: ${errorDetail(error)}`, { cause: error })
  }

  let closed = false
  let workPending = false
  let unansweredPrompts = 0
  let advertisedCommands: CommandRow[] | undefined
  let exited = false
  let requestSeq = 0
  let cumulativeCost = 0
  let cumulativeTokens = 0
  let lastStatusKey = ''
  const pendingApprovals = new Map<string, PendingApproval>()
  const questions = new Map<string, { method: Question['method']; timer?: NodeJS.Timeout }>()
  const pendingRequests = new Map<string, PendingRequest>()
  const seenMessages = new Set<string>()
  const emittedTextMessages = new Set<string>()
  let stateRequestInFlight = false
  let stateRefreshQueued = false
  let lastStateKey = ''
  let sessionId = ''
  let verifyingSession = !!options.resumeSession

  const restoreOnce = (): void => {
    try {
      injection?.restore()
    } catch {
      // Restoring project config is best effort.
    }
  }

  const setStatus = (status: 'working' | 'blocked' | 'waiting-approval' | 'idle' | 'exited', detail?: string): void => {
    const key = `${status}\u0000${detail ?? ''}`
    if (key === lastStatusKey) return
    lastStatusKey = key
    emit(detail === undefined ? { type: 'StatusChange', status } : { type: 'StatusChange', status, detail })
  }

  const nextId = (): string => {
    requestSeq += 1
    return `cairn-${requestSeq}`
  }

  const write = (value: unknown): void => {
    if (closed) return
    writeJsonLine(proc, value)
  }

  const requestState = (): void => {
    if (closed || exited) return
    if (stateRequestInFlight) {
      stateRefreshQueued = true
      return
    }
    stateRequestInFlight = true
    const id = nextId()
    pendingRequests.set(id, { kind: 'state', coalesced: true })
    write({ id, type: 'get_state' })
  }

  const requestActionState = (requestId: string): void => {
    if (closed || exited) return
    const id = nextId()
    pendingRequests.set(id, { kind: 'state', coalesced: false, actionRequestId: requestId })
    write({ id, type: 'get_state' })
  }

  const updateDialogStatus = (): void => {
    if (pendingApprovals.size) return
    if (questions.size) setStatus('blocked', 'Awaiting your answer')
    else setStatus(workPending || unansweredPrompts ? 'working' : 'idle')
  }

  const sendPrompt = (prompt: Prompt, id = nextId()): void => {
    if (!prompt.message) return
    unansweredPrompts++
    updateDialogStatus()
    write({ id, type: 'prompt', streamingBehavior: 'followUp', ...prompt })
  }

  const commandOutput = (text: unknown): void => {
    if (typeof text === 'string' && text) emit({ type: 'AssistantDelta', text: `${text}\n\n` })
  }

  const closeQuestion = (id: string, response?: Answer | { cancelled: true; timedOut: true }): void => {
    const pending = questions.get(id)
    if (!pending) return
    if (response && !('cancelled' in response)) {
      if (pending.method === 'form' ? !('data' in response)
        : pending.method === 'ask' ? !('answers' in response) : !('value' in response)) return
    }
    questions.delete(id)
    clearTimeout(pending.timer)
    if (response) write({ type: 'extension_ui_response', id, ...response })
    emit({ type: 'QuestionClosed', id })
    if (!closed && !exited) updateDialogStatus()
  }

  const resolveApproval = (id: string, approve: boolean): void => {
    const pending = pendingApprovals.get(id)
    if (!pending) return
    pendingApprovals.delete(id)
    if (pending.kind === 'confirm') {
      write({ type: 'extension_ui_response', id, confirmed: approve })
    } else {
      write({ type: 'extension_ui_response', id, value: pickSelectOption(pending.options, approve) })
    }
    updateDialogStatus()
  }

  const updateCost = (message: Record<string, unknown>, messageId: string | undefined): void => {
    if (messageId) {
      if (seenMessages.has(messageId)) return
      seenMessages.add(messageId)
    }
    const usage = asRecord(message.usage)
    if (!usage) return
    let messageCost = 0
    const rawCost = usage.cost
    if (typeof rawCost === 'number') {
      messageCost = rawCost
    } else {
      const costRecord = asRecord(rawCost)
      if (costRecord) {
        if (typeof costRecord.total === 'number') {
          messageCost = costRecord.total
        } else {
          for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
            const value = costRecord[key]
            if (typeof value === 'number') messageCost += value
          }
        }
      }
    }
    let messageTokens = 0
    if (typeof usage.totalTokens === 'number') {
      messageTokens = usage.totalTokens
    } else {
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
        const value = usage[key]
        if (typeof value === 'number') messageTokens += value
      }
    }
    if (messageCost > 0) cumulativeCost += messageCost
    if (messageTokens > 0) cumulativeTokens += messageTokens
    if (messageCost > 0 || messageTokens > 0) {
      emit({ type: 'CostUpdate', cost: cumulativeCost, tokens: cumulativeTokens })
    }
  }

  const handleMessageUpdate = (frame: Record<string, unknown>): void => {
    const event = asRecord(frame.assistantMessageEvent)
    if (!event) return
    if (event.type === 'text_delta' && typeof event.delta === 'string' && event.delta.length > 0) {
      if (typeof frame.messageId === 'string') emittedTextMessages.add(frame.messageId)
      emit({ type: 'AssistantDelta', text: event.delta })
    }
  }

  const handleMessageEnd = (frame: Record<string, unknown>): void => {
    const message = asRecord(frame.message)
    if (!message) return
    const messageId = typeof frame.messageId === 'string' ? frame.messageId : undefined
    if (message.role === 'assistant') {
      if (messageId && !emittedTextMessages.has(messageId)) {
        const text = extractText(message.content)
        if (text) emit({ type: 'AssistantDelta', text })
      }
      updateCost(message, messageId)
      options.onMessageEnd?.()
      requestState()
    }
  }

  const handleUiRequest = (frame: Record<string, unknown>): void => {
    const method = typeof frame.method === 'string' ? frame.method : ''
    const rawId = frame.id
    const requestId = typeof rawId === 'string' ? rawId : typeof rawId === 'number' ? String(rawId) : undefined
    if (method === 'cancel') {
      const target = typeof frame.targetId === 'string' ? frame.targetId : typeof frame.targetId === 'number' ? String(frame.targetId) : undefined
      if (target && pendingApprovals.delete(target)) updateDialogStatus()
      else if (target) closeQuestion(target)
      return
    }
    if (!requestId) return
    if (method === 'select' && frame.approval === true) {
      const optionsList = Array.isArray(frame.options)
        ? frame.options.filter((option): option is string => typeof option === 'string')
        : []
      pendingApprovals.set(requestId, { kind: 'select', options: optionsList })
      const title = typeof frame.title === 'string' && frame.title.length > 0 ? frame.title : 'Approval requested'
      setStatus('waiting-approval', title)
      emit({ type: 'ApprovalRequest', id: requestId, text: title })
      return
    }
    if (method === 'confirm') {
      const title = typeof frame.title === 'string' ? frame.title : 'Confirm'
      const message = typeof frame.message === 'string' ? frame.message : ''
      const text = message ? `${title}\n${message}` : title
      pendingApprovals.set(requestId, { kind: 'confirm' })
      setStatus('waiting-approval', text)
      emit({ type: 'ApprovalRequest', id: requestId, text })
      return
    }
    if (method === 'notify') return commandOutput(frame.message)
    if (['setStatus', 'setWidget', 'setTitle', 'set_editor_text', 'open_url'].includes(method)) return
    const timeout = method !== 'editor' && typeof frame.timeout === 'number' && frame.timeout > 0 ? frame.timeout : 0
    const decoded = decodeQuestion({
      ...frame, type: 'Question', id: requestId, expiresAt: timeout ? Date.now() + timeout : undefined,
    })
    if (decoded._tag === 'None' || decoded.value.type !== 'Question') {
      write({ type: 'extension_ui_response', id: requestId, cancelled: true })
      return
    }
    if (questions.has(requestId)) return
    const timer = timeout && timeout <= 2_147_483_647
      ? setTimeout(() => closeQuestion(requestId, { cancelled: true, timedOut: true }), timeout)
      : undefined
    questions.set(requestId, { method: decoded.value.method, timer })
    updateDialogStatus()
    emit(decoded.value)
  }

  const handleStateResponse = (frame: Record<string, unknown>, pending: Extract<PendingRequest, { kind: 'state' }>): void => {
    if (pending.coalesced) stateRequestInFlight = false
    const actionRequestId = pending.actionRequestId
    if (verifyingSession) {
      if (asRecord(frame.data)?.sessionId !== options.resumeSession) {
        exited = true
        setStatus('exited', 'OMP could not open the saved session.')
        closeStdin(proc)
        scheduleKill(proc)
        return
      }
      verifyingSession = false
      updateDialogStatus()
    }
    if (frame.success === false) {
      if (actionRequestId) {
        emit({ type: 'AgentActionResult', requestId: actionRequestId, ok: false, error: responseError(frame, 'failed to read agent state') })
      }
    } else {
      const data = asRecord(frame.data)
      if (!closed && !exited && typeof data?.sessionId === 'string' && data.sessionId && data.sessionFile && data.sessionId !== sessionId) {
        sessionId = data.sessionId
        options.onSession?.(sessionId)
      }
      const state = cleanAgentState(frame.data)
      if (state) {
        const key = JSON.stringify(state)
        if (actionRequestId || key !== lastStateKey) {
          lastStateKey = key
          emit(actionRequestId ? { type: 'AgentState', requestId: actionRequestId, ...state } : { type: 'AgentState', ...state })
        }
      }
      if (actionRequestId) emit({ type: 'AgentActionResult', requestId: actionRequestId, ok: true })
    }
    if (pending.coalesced && stateRefreshQueued) {
      stateRefreshQueued = false
      requestState()
    }
  }

  const handleResponse = (frame: Record<string, unknown>): void => {
    const rawId = frame.id
    const id = typeof rawId === 'string' ? rawId : typeof rawId === 'number' ? String(rawId) : undefined
    if (frame.command === 'prompt') {
      if (unansweredPrompts) unansweredPrompts--
      if (frame.success === false) {
        const error = responseError(frame, 'Prompt rejected')
        if (id) emit({ type: 'PromptRejected', id, error })
        if (!workPending && !unansweredPrompts) setStatus('blocked', error)
      } else if (asRecord(frame.data)?.agentInvoked === false) {
        updateDialogStatus()
        requestState()
      } else {
        workPending = true
      }
      return
    }
    const pending = id ? pendingRequests.get(id) : undefined
    if (id && pending) pendingRequests.delete(id)
    if (pending) {
      if (pending.kind === 'state') {
        handleStateResponse(frame, pending)
        return
      }
      if (pending.kind === 'cancelSubagent' || pending.kind === 'steerSubagent') {
        const cancelled = asRecord(frame.data)?.cancelled
        const ok = frame.success === true && cancelled !== false
        emit(ok ? { type: 'AgentActionResult', requestId: pending.requestId, ok } : {
          type: 'AgentActionResult', requestId: pending.requestId, ok,
          error: responseError(frame, cancelled === false ? 'Subagent is no longer running' : 'Subagent action failed'),
        })
        return
      }
      if (pending.kind === 'commands') {
        const rows = frame.success === false ? undefined : commandRows(asRecord(frame.data)?.commands)
        emit(rows ? { type: 'CommandChoices', requestId: pending.requestId, rows } : {
          type: 'CommandChoices', requestId: pending.requestId, rows: [],
          error: responseError(frame, 'Could not read OMP commands'),
        })
        return
      }
      if (pending.kind === 'models') {
        if (frame.success === false) {
          emit({ type: 'ModelChoices', requestId: pending.requestId, rows: [], error: responseError(frame, 'model search failed') })
        } else {
          emit({ type: 'ModelChoices', requestId: pending.requestId, ...cleanPickerResult(frame.data, pending.limit) })
        }
        return
      }
      if (frame.success === false) {
        emit({
          type: 'AgentActionResult',
          requestId: pending.requestId,
          ok: false,
          error: responseError(frame, pending.kind === 'setModel' ? 'model update failed' : 'thinking level update failed'),
        })
      } else {
        requestActionState(pending.requestId)
      }
    }
  }

  const childEntry = (frame: Record<string, unknown>): void => {
    const payload = asRecord(frame.payload)
    const id = textField(payload?.id, 256)
    const ev = asRecord(payload?.event)
    if (!ev || !id) return
    if (ev.type === 'message_end') {
      const message = asRecord(ev.message)
      if (!message || message.display === false || (message.role !== 'user' && message.role !== 'assistant')) return
      const content = message.content
      const text = Array.isArray(content)
        ? content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
        : typeof content === 'string' ? content : ''
      if (text) emit({ type: 'SubagentEntry', id, entry: { type: 'message', role: message.role, text } })
    } else if (ev.type === 'tool_execution_start' || ev.type === 'tool_execution_end') {
      if (typeof ev.toolCallId !== 'string' || typeof ev.toolName !== 'string') return
      const done = ev.type === 'tool_execution_end'
      const entry: ToolCallEvent = { type: 'ToolCall', id: ev.toolCallId, name: ev.toolName, time: Date.now(), done }
      if (done) {
        entry.output = extractText(ev.result)?.slice(0, 32000)
        entry.diff = extractDiff(ev.result)
        entry.failed = ev.isError === true
      } else {
        entry.input = stringifyInput(ev.args)
      }
      emit({ type: 'SubagentEntry', id, entry })
    }
  }

  const handleFrame = (line: string): void => {
    if (!line.trim()) return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return
    }
    const frame = asRecord(parsed)
    if (!frame) return
    const type = typeof frame.type === 'string' ? frame.type : ''
    switch (type) {
      case 'ready':
        write({ id: nextId(), type: 'set_ask_dialog', enabled: true })
        write({ id: nextId(), type: 'set_subagent_subscription', level: 'events' })
        if (!verifyingSession) updateDialogStatus()
        requestState()
        break
      case 'available_commands_update':
        advertisedCommands = commandRows(frame.commands)
        if (advertisedCommands) {
          for (const [id, request] of pendingRequests) {
            if (request.kind !== 'commands') continue
            pendingRequests.delete(id)
            emit({ type: 'CommandChoices', requestId: request.requestId, rows: advertisedCommands })
          }
        }
        break
      case 'command_output':
        commandOutput(frame.text)
        break
      case 'extension_error':
        commandOutput(frame.error)
        break
      case 'subagent_event':
        childEntry(frame)
        break
      case 'subagent_lifecycle':
      case 'subagent_progress': {
        const update = childUpdate(frame)
        if (update) emit(update)
        break
      }
      case 'agent_start':
        workPending = true
        setStatus('working')
        break
      case 'message_update':
        handleMessageUpdate(frame)
        break
      case 'message_end':
        handleMessageEnd(frame)
        break
      case 'model_changed':
      case 'thinking_level_changed':
      case 'config_update':
        requestState()
        break
      case 'tool_execution_start': {
        const id = typeof frame.toolCallId === 'string' ? frame.toolCallId : `tool-${nextId()}`
        const name = typeof frame.toolName === 'string' ? frame.toolName : 'tool'
        const input = stringifyInput(frame.args)
        emit({ type: 'ToolCall', id, name, input, done: false, time: Date.now() })
        break
      }
      case 'tool_execution_update': {
        const id = typeof frame.toolCallId === 'string' ? frame.toolCallId : ''
        if (!id) break
        const name = typeof frame.toolName === 'string' ? frame.toolName : 'tool'
        const output = extractText(frame.partialResult)
        emit(output === undefined ? { type: 'ToolCall', id, name, done: false } : { type: 'ToolCall', id, name, output, done: false })
        break
      }
      case 'tool_execution_end': {
        const id = typeof frame.toolCallId === 'string' ? frame.toolCallId : ''
        if (!id) break
        const name = typeof frame.toolName === 'string' ? frame.toolName : 'tool'
        const output = extractText(frame.result)
        const diff = extractDiff(frame.result) ?? extractDiff(frame.details)
        const event: ToolCallEvent = { type: 'ToolCall', id, name, done: true, time: Date.now() }
        if (frame.isError === true) event.failed = true
        if (output !== undefined) event.output = output
        if (diff !== undefined) event.diff = diff
        emit(event)
        break
      }
      case 'agent_end': {
        const yielded = frame.yielded === true || frame.isTerminal === true || (frame.yielded === undefined && frame.isTerminal === undefined)
        if (yielded) {
          workPending = false
          updateDialogStatus()
          requestState()
        }
        break
      }
      case 'prompt_result': {
        workPending = frame.sessionSettled === false
        const status = typeof frame.status === 'string' ? frame.status : 'completed'
        if (status === 'error') {
          const error = errorFromPromptResult(frame)
          if (frame.agentInvoked === false && typeof frame.id === 'string') emit({ type: 'PromptRejected', id: frame.id, error })
          setStatus('blocked', error)
        } else if (!workPending) setStatus('idle', status === 'aborted' ? 'aborted' : undefined)
        requestState()
        break
      }
      case 'session_settled':
        workPending = false
        updateDialogStatus()
        requestState()
        break
      case 'response':
        handleResponse(frame)
        break
      case 'extension_ui_request':
        handleUiRequest(frame)
        break
      case 'notice':
        if (frame.level === 'error' && typeof frame.message === 'string') setStatus('blocked', frame.message)
        break
      default:
        break
    }
  }

  pumpLines(proc.stdout, handleFrame)
  drainStream(proc.stderr)

  if (options.prompt !== undefined && options.prompt.length > 0) {
    sendPrompt({ message: options.prompt })
  }

  void proc.exited.then((code) => {
    restoreOnce()
    if (exited) return
    exited = true
    workPending = false
    stateRequestInFlight = false
    stateRefreshQueued = false
    pendingApprovals.clear()
    for (const id of questions.keys()) closeQuestion(id)
    pendingRequests.clear()
    const detail = code === 0 ? undefined : `exit ${code}`
    setStatus('exited', detail)
  })

  let pending: Promise<void> | undefined
  let stopEpoch = 0

  const dispatch = (command: AgentCommand): void | Promise<void> => {
    if (closed || exited) return
    switch (command.type) {
      case 'input': {
        if (!command.assets?.length || !options.resolveAsset) return sendPrompt({ message: command.text }, command.turn?.id)
        const epoch = stopEpoch
        const cancelled = () => closed || exited || stopEpoch !== epoch
        return preparePrompt(command.text, command.assets, options.resolveAsset, cancelled).then(prompt => {
          if (!cancelled()) sendPrompt(prompt, command.turn?.id)
        })
      }
      case 'resize':
        break
      case 'approval':
        resolveApproval(command.id, command.approve)
        break
      case 'answer':
        closeQuestion(command.id, command.response)
        break
      case 'stop':
        stopEpoch++
        write({ id: nextId(), type: 'abort' })
        break
      case 'cancelSubagent':
      case 'steerSubagent': {
        const id = nextId()
        pendingRequests.set(id, { kind: command.type, requestId: command.requestId })
        write(command.type === 'cancelSubagent'
          ? { id, type: 'cancel_subagent', subagentId: command.id }
          : { id, type: 'steer_subagent', subagentId: command.id, message: command.message })
        break
      }
      case 'queryCommands': {
        if (advertisedCommands) {
          emit({ type: 'CommandChoices', requestId: command.requestId, rows: advertisedCommands })
          break
        }
        const id = nextId()
        pendingRequests.set(id, { kind: 'commands', requestId: command.requestId })
        write({ id, type: 'get_available_commands' })
        break
      }
      case 'queryModels': {
        const query = typeof command.query === 'string' ? command.query.slice(0, MAX_QUERY_LENGTH) : ''
        const requested = typeof command.limit === 'number' && Number.isFinite(command.limit) ? Math.trunc(command.limit) : 30
        const limit = Math.max(1, Math.min(50, requested))
        const id = nextId()
        pendingRequests.set(id, { kind: 'models', requestId: command.requestId, limit })
        write({ id, type: 'get_model_picker', query, limit })
        break
      }
      case 'setModel': {
        const id = nextId()
        pendingRequests.set(id, { kind: 'setModel', requestId: command.requestId })
        const frame: Record<string, unknown> = { id, type: 'set_model', provider: command.provider, modelId: command.modelId }
        if (command.role) frame.role = command.role
        if (command.thinkingLevel) frame.thinkingLevel = command.thinkingLevel
        write(frame)
        break
      }
      case 'setThinkingLevel': {
        const id = nextId()
        pendingRequests.set(id, { kind: 'setThinkingLevel', requestId: command.requestId })
        write({ id, type: 'set_thinking_level', level: command.level })
        break
      }
    }
  }

  return {
    send(command: AgentCommand) {
      const epoch = stopEpoch
      const sent = pending && command.type !== 'stop'
        ? pending.then(() => {
            if (command.type !== 'input' || epoch === stopEpoch) return dispatch(command)
          })
        : dispatch(command)
      if (!sent) return
      const current: Promise<void> = sent.catch(() => {
        if (!closed && !exited && epoch === stopEpoch) setStatus('blocked', 'Could not send agent command')
      }).finally(() => {
        if (pending === current) pending = undefined
      })
      pending = current
    },
    close() {
      if (closed) return
      closed = true
      pendingApprovals.clear()
      for (const id of questions.keys()) closeQuestion(id)
      pendingRequests.clear()
      restoreOnce()
      writeJsonLine(proc, { id: nextId(), type: 'abort' })
      closeStdin(proc)
      scheduleKill(proc)
    },
  }
}
