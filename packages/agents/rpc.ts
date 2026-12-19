import type { AgentCommand, AgentDriver, AgentEvent, AgentOptions } from '../shared'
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
type ToolCallEvent = Extract<AgentEvent, { type: 'ToolCall' }>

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
  if (!args.some((arg) => arg === '--mode' || arg.startsWith('--mode='))) {
    args.push(mode === 'omp-rpc-ui' ? '--mode=rpc-ui' : '--mode=rpc')
  }
  if (!args.includes('--no-ui')) args.push('--no-ui')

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
      env: agentEnv(options),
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
  let exited = false
  let requestSeq = 0
  let cumulativeCost = 0
  let cumulativeTokens = 0
  let lastStatusKey = ''
  const pendingApprovals = new Map<string, PendingApproval>()
  const seenMessages = new Set<string>()
  const emittedTextMessages = new Set<string>()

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

  const sendPrompt = (text: string): void => {
    workPending = true
    setStatus('working')
    write({ id: nextId(), type: 'prompt', message: text })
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
    if (workPending) setStatus('working')
    else setStatus('idle')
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
    }
  }

  const handleUiRequest = (frame: Record<string, unknown>): void => {
    const method = typeof frame.method === 'string' ? frame.method : ''
    const rawId = frame.id
    const requestId = typeof rawId === 'string' ? rawId : typeof rawId === 'number' ? String(rawId) : undefined
    if (method === 'cancel') {
      const target = typeof frame.targetId === 'string' ? frame.targetId : typeof frame.targetId === 'number' ? String(frame.targetId) : undefined
      if (target) pendingApprovals.delete(target)
      if (pendingApprovals.size === 0 && workPending) setStatus('working')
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
    if (['notify', 'setStatus', 'setWidget', 'setTitle', 'set_editor_text', 'open_url'].includes(method)) return
    // No interactive UI is wired for non-approval dialogs; cancel so the agent does not hang.
    write({ type: 'extension_ui_response', id: requestId, cancelled: true })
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
        restoreOnce()
        if (!workPending) setStatus('idle')
        break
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
      case 'tool_execution_start': {
        const id = typeof frame.toolCallId === 'string' ? frame.toolCallId : `tool-${nextId()}`
        const name = typeof frame.toolName === 'string' ? frame.toolName : 'tool'
        const input = stringifyInput(frame.args)
        emit(input === undefined ? { type: 'ToolCall', id, name, done: false } : { type: 'ToolCall', id, name, input, done: false })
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
        const event: ToolCallEvent = { type: 'ToolCall', id, name, done: true }
        if (output !== undefined) event.output = output
        if (diff !== undefined) event.diff = diff
        emit(event)
        break
      }
      case 'agent_end': {
        const yielded = frame.yielded === true || frame.isTerminal === true || (frame.yielded === undefined && frame.isTerminal === undefined)
        if (yielded) {
          workPending = false
          setStatus('idle')
        }
        break
      }
      case 'prompt_result': {
        workPending = false
        const status = typeof frame.status === 'string' ? frame.status : 'completed'
        if (status === 'error') setStatus('blocked', errorFromPromptResult(frame))
        else setStatus('idle', status === 'aborted' ? 'aborted' : undefined)
        break
      }
      case 'session_settled':
        if (!workPending) setStatus('idle')
        break
      case 'response': {
        if (frame.command === 'prompt') {
          if (frame.success === false) {
            workPending = false
            setStatus('blocked', typeof frame.error === 'string' ? frame.error : 'prompt failed')
          } else {
            const data = asRecord(frame.data)
            if (data && data.agentInvoked === false) {
              workPending = false
              setStatus('idle')
            }
          }
        }
        break
      }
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
    sendPrompt(options.prompt)
  }

  void proc.exited.then((code) => {
    restoreOnce()
    if (exited) return
    exited = true
    workPending = false
    pendingApprovals.clear()
    const detail = code === 0 ? undefined : `exit ${code}`
    setStatus('exited', detail)
  })

  return {
    send(command: AgentCommand) {
      if (closed || exited) return
      switch (command.type) {
        case 'input':
          if (command.text.length > 0) sendPrompt(command.text)
          break
        case 'resize':
          break
        case 'approval':
          resolveApproval(command.id, command.approve)
          break
        case 'stop':
          write({ id: nextId(), type: 'abort' })
          break
      }
    },
    close() {
      if (closed) return
      closed = true
      pendingApprovals.clear()
      restoreOnce()
      writeJsonLine(proc, { id: nextId(), type: 'abort' })
      closeStdin(proc)
      scheduleKill(proc)
    },
  }
}
