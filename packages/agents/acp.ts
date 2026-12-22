import { basename } from 'node:path'
import type { AgentCommand, AgentDriver, AgentEvent, AgentOptions } from '../shared'
import { buildMcpServers, toAcpMcpServers } from './mcp'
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

interface PermissionOption {
  optionId: string
  name?: string
  kind?: string
}

interface PendingPermission {
  rawId: string | number
  options: PermissionOption[]
}

type ToolCallEvent = Extract<AgentEvent, { type: 'ToolCall' }>

function rpcErrorMessage(error: unknown): string {
  const record = asRecord(error)
  if (record && typeof record.message === 'string') return record.message
  if (typeof error === 'string') return error
  return 'ACP request failed'
}

function choosePermissionOption(options: PermissionOption[], approve: boolean): string | undefined {
  const isAllow = (option: PermissionOption): boolean =>
    (option.kind?.startsWith('allow') ?? false) || /allow|approve|accept|yes/i.test(option.name ?? '')
  const isReject = (option: PermissionOption): boolean =>
    (option.kind?.startsWith('reject') ?? false) || /reject|deny|decline|cancel|no/i.test(option.name ?? '')
  if (approve) {
    return (
      options.find(isAllow)?.optionId ??
      options.find((option) => !isReject(option))?.optionId
    )
  }
  return options.find(isReject)?.optionId ?? (options.length > 1 ? options[options.length - 1]?.optionId : undefined)
}

function acpCommand(options: AgentOptions): { program: string; args: string[] } {
  const base = parseCommand(options.cmd, ['omp', '--mode=acp'])
  const args = [...base.args]
  const program = basename(base.program)
  if (options.cmd === undefined) return { program: base.program, args }
  if (program === 'omp' || program === 'oh-my-pi') {
    if (!args.includes('acp') && !args.some((arg) => arg === '--mode' || arg.startsWith('--mode='))) {
      args.push('--mode=acp')
    }
  }
  return { program: base.program, args }
}

export async function startAcpDriver(options: AgentOptions, emit: (event: AgentEvent) => void): Promise<AgentDriver> {
  const { program, args } = acpCommand(options)
  let proc: AgentProcess
  try {
    proc = Bun.spawn([program, ...args], {
      cwd: options.workstream.path,
      env: agentEnv(options),
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    }) as unknown as AgentProcess
  } catch (error) {
    throw new Error(`failed to spawn ${program}: ${errorDetail(error)}`, { cause: error })
  }

  let closed = false
  let exited = false
  let requestSeq = 0
  let initRequestId = 0
  let sessionRequestId = 0
  let canLoad = false
  let sessionId: string | undefined
  let workPending = false
  let lastStatusKey = ''
  let lastCost = 0
  let lastTokens = 0
  const pendingPrompts: string[] = []
  const promptRequestIds = new Set<string>()
  const pendingPermissions = new Map<string, PendingPermission>()
  const toolNames = new Map<string, string>()

  const setStatus = (status: 'working' | 'blocked' | 'waiting-approval' | 'idle' | 'exited', detail?: string): void => {
    const key = `${status}\u0000${detail ?? ''}`
    if (key === lastStatusKey) return
    lastStatusKey = key
    emit(detail === undefined ? { type: 'StatusChange', status } : { type: 'StatusChange', status, detail })
  }

  const nextId = (): number => {
    requestSeq += 1
    return requestSeq
  }

  const write = (value: unknown): void => {
    if (closed) return
    writeJsonLine(proc, value)
  }

  const sendSessionPrompt = (text: string): void => {
    if (!sessionId) {
      pendingPrompts.push(text)
      return
    }
    const id = nextId()
    promptRequestIds.add(String(id))
    workPending = true
    setStatus('working')
    write({
      jsonrpc: '2.0',
      id,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text }] },
    })
  }

  const cancelPendingPermissions = (): void => {
    for (const pending of pendingPermissions.values()) {
      write({ jsonrpc: '2.0', id: pending.rawId, result: { outcome: { outcome: 'cancelled' } } })
    }
    pendingPermissions.clear()
  }

  const resolvePermission = (id: string, approve: boolean): void => {
    const pending = pendingPermissions.get(id)
    if (!pending) return
    pendingPermissions.delete(id)
    const optionId = choosePermissionOption(pending.options, approve)
    if (optionId === undefined) {
      write({ jsonrpc: '2.0', id: pending.rawId, result: { outcome: { outcome: 'cancelled' } } })
    } else {
      write({ jsonrpc: '2.0', id: pending.rawId, result: { outcome: { outcome: 'selected', optionId } } })
    }
    if (workPending) setStatus('working')
    else setStatus('idle')
  }

  const handleSessionUpdate = (update: Record<string, unknown>): void => {
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    if (kind === 'agent_message_chunk') {
      const content = asRecord(update.content)
      if (content && content.type === 'text' && typeof content.text === 'string' && content.text.length > 0) {
        emit({ type: 'AssistantDelta', text: content.text })
      }
      return
    }
    if (kind === 'tool_call') {
      const id = typeof update.toolCallId === 'string' ? update.toolCallId : ''
      if (!id) return
      const title = typeof update.title === 'string' ? update.title : undefined
      const name = (typeof update.name === 'string' ? update.name : undefined) ?? title ?? toolNames.get(id) ?? 'tool'
      toolNames.set(id, name)
      const input = stringifyInput(update.rawInput)
      const output = extractText(update.content) ?? extractText(update.rawOutput)
      const diff = extractDiff(update.content)
      const status = typeof update.status === 'string' ? update.status : undefined
      const done = status === 'completed' || status === 'failed'
      const event: ToolCallEvent = { type: 'ToolCall', id, name, done }
      if (input !== undefined) event.input = input
      if (output !== undefined) event.output = output
      if (diff !== undefined) event.diff = diff
      emit(event)
      return
    }
    if (kind === 'tool_call_update') {
      const id = typeof update.toolCallId === 'string' ? update.toolCallId : ''
      if (!id) return
      const name = (typeof update.name === 'string' ? update.name : undefined) ?? toolNames.get(id) ?? 'tool'
      toolNames.set(id, name)
      const status = typeof update.status === 'string' ? update.status : undefined
      const output = extractText(update.content) ?? extractText(update.rawOutput)
      const diff = extractDiff(update.content)
      const hasContent = output !== undefined || diff !== undefined
      if (!hasContent && status === undefined && update.rawInput === undefined) return
      const event: ToolCallEvent = { type: 'ToolCall', id, name, done: status === 'completed' || status === 'failed' }
      if (output !== undefined) event.output = output
      if (diff !== undefined) event.diff = diff
      emit(event)
      return
    }
    if (kind === 'usage_update') {
      const costRecord = asRecord(update.cost)
      if (costRecord && typeof costRecord.amount === 'number') lastCost = costRecord.amount
      if (typeof update.used === 'number') lastTokens = update.used
      if (lastCost > 0 || lastTokens > 0) {
        emit({ type: 'CostUpdate', cost: lastCost, tokens: lastTokens })
      }
    }
  }

  const handleIncomingRequest = (frame: Record<string, unknown>, method: string, rawId: string | number): void => {
    if (method === 'session/request_permission') {
      const params = asRecord(frame.params)
      const toolCall = asRecord(params?.toolCall)
      const options: PermissionOption[] = []
      if (params && Array.isArray(params.options)) {
        for (const item of params.options) {
          const option = asRecord(item)
          if (!option || typeof option.optionId !== 'string') continue
          options.push({
            optionId: option.optionId,
            name: typeof option.name === 'string' ? option.name : undefined,
            kind: typeof option.kind === 'string' ? option.kind : undefined,
          })
        }
      }
      const key = String(rawId)
      pendingPermissions.set(key, { rawId, options })
      const title = typeof toolCall?.title === 'string' ? toolCall.title : typeof toolCall?.name === 'string' ? toolCall.name : undefined
      const text = title ?? 'Permission requested'
      setStatus('waiting-approval', text)
      emit({ type: 'ApprovalRequest', id: key, text })
      return
    }
    write({ jsonrpc: '2.0', id: rawId, error: { code: -32601, message: `Method not supported by cairn: ${method}` } })
  }

  function failSession(detail: string) {
    exited = true
    setStatus('exited', detail)
    closeStdin(proc)
    scheduleKill(proc)
  }

  const handleResponse = (frame: Record<string, unknown>): void => {
    const rawId = frame.id
    const id = typeof rawId === 'number' ? rawId : typeof rawId === 'string' ? rawId : undefined
    if (id === undefined) return
    if (initRequestId !== 0 && id === initRequestId) {
      if (frame.error !== undefined) {
        failSession(rpcErrorMessage(frame.error))
        return
      }
      canLoad = asRecord(asRecord(frame.result)?.agentCapabilities)?.loadSession === true
      if (options.resumeSession && !canLoad) {
        failSession('This ACP agent no longer supports session loading.')
        return
      }
      sessionRequestId = nextId()
      write({
        jsonrpc: '2.0',
        id: sessionRequestId,
        method: options.resumeSession ? 'session/load' : 'session/new',
        params: {
          sessionId: options.resumeSession,
          cwd: options.workstream.path,
          mcpServers: toAcpMcpServers(buildMcpServers(options)),
        },
      })
      return
    }
    if (sessionRequestId !== 0 && id === sessionRequestId) {
      if (frame.error !== undefined) {
        failSession(rpcErrorMessage(frame.error))
        return
      }
      const loaded = options.resumeSession ?? asRecord(frame.result)?.sessionId
      if (typeof loaded === 'string' && loaded) {
        sessionId = loaded
        if (canLoad && !closed && !exited) options.onSession?.(sessionId)
        if (!workPending) setStatus('idle')
        const queued = pendingPrompts.splice(0)
        for (const text of queued) sendSessionPrompt(text)
      } else {
        setStatus('blocked', 'ACP session/new returned no sessionId')
      }
      return
    }
    const key = String(id)
    if (promptRequestIds.has(key)) {
      promptRequestIds.delete(key)
      workPending = false
      if (frame.error !== undefined) {
        setStatus('blocked', rpcErrorMessage(frame.error))
      } else {
        const result = asRecord(frame.result)
        const stopReason = result && typeof result.stopReason === 'string' ? result.stopReason : 'end_turn'
        setStatus('idle', stopReason === 'cancelled' ? 'cancelled' : undefined)
      }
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
    const method = typeof frame.method === 'string' ? frame.method : undefined
    const frameId = frame.id
    if (method) {
      if (typeof frameId !== 'string' && typeof frameId !== 'number') {
        if (method === 'session/update') {
          const params = asRecord(frame.params)
          const update = asRecord(params?.update)
          if (update && (!options.resumeSession || sessionId)) handleSessionUpdate(update)
        }
        return
      }
      handleIncomingRequest(frame, method, frameId)
      return
    }
    handleResponse(frame)
  }

  pumpLines(proc.stdout, handleFrame)
  drainStream(proc.stderr)

  initRequestId = nextId()
  write({
    jsonrpc: '2.0',
    id: initRequestId,
    method: 'initialize',
    params: {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    },
  })

  if (options.prompt !== undefined && options.prompt.length > 0) {
    sendSessionPrompt(options.prompt)
  }

  void proc.exited.then((code) => {
    if (exited) return
    exited = true
    workPending = false
    pendingPermissions.clear()
    promptRequestIds.clear()
    setStatus('exited', code === 0 ? undefined : `exit ${code}`)
  })

  return {
    send(command: AgentCommand) {
      if (closed || exited) return
      switch (command.type) {
        case 'input':
          if (command.text.length > 0) sendSessionPrompt(command.text)
          break
        case 'resize':
          break
        case 'approval':
          resolvePermission(command.id, command.approve)
          break
        case 'stop':
          if (sessionId) {
            cancelPendingPermissions()
            write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
          }
          break
      }
    },
    close() {
      if (closed) return
      if (sessionId) {
        write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
      }
      cancelPendingPermissions()
      closed = true
      closeStdin(proc)
      scheduleKill(proc)
    },
  }
}
