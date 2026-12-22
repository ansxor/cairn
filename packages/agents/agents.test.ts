import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect, Schema } from 'effect'
import { AgentCommandSchema, type AgentEvent, type AgentOptions, type Workstream } from '../shared'
import {
  AgentDriverError,
  AgentLive,
  AgentService,
  acquireAgentDriver,
  buildMcpServers,
  injectOmpMcpConfig,
  isPtyDriver,
  nativePtyAvailable,
  startAgent,
  toAcpMcpServers,
} from './index'

const tempDirs: string[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

class EventLog {
  items: AgentEvent[] = []
  private waiters: Array<{ predicate: (items: AgentEvent[]) => AgentEvent | undefined; resolve: (event: AgentEvent) => void }> = []

  push = (event: AgentEvent): void => {
    this.items.push(event)
    this.flush()
  }

  private flush(): void {
    const remaining: typeof this.waiters = []
    for (const waiter of this.waiters) {
      const match = waiter.predicate(this.items)
      if (match) waiter.resolve(match)
      else remaining.push(waiter)
    }
    this.waiters = remaining
  }

  waitFor(predicate: (items: AgentEvent[]) => AgentEvent | undefined): Promise<AgentEvent> {
    const existing = predicate(this.items)
    if (existing) return Promise.resolve(existing)
    const { promise, resolve } = Promise.withResolvers<AgentEvent>()
    this.waiters.push({ predicate, resolve })
    return promise
  }

  text(kind: 'AssistantDelta' | 'TerminalOutput'): string {
    if (kind === 'TerminalOutput') {
      return this.items
        .filter((event): event is Extract<AgentEvent, { type: 'TerminalOutput' }> => event.type === 'TerminalOutput')
        .map((event) => event.data)
        .join('')
    }
    return this.items
      .filter((event): event is Extract<AgentEvent, { type: 'AssistantDelta' }> => event.type === 'AssistantDelta')
      .map((event) => event.text)
      .join('')
  }
}

function workstream(path: string): Workstream {
  return {
    id: 'ws-auth',
    name: 'auth',
    backend: 'git-worktree',
    path,
    branch: 'ws/auth',
    base_rev: 'HEAD',
    ticket_id: 7,
    harness_cmd: 'omp',
    status: 'active',
    created_at: Date.now(),
  }
}

function optionsFor(dir: string, overrides: Partial<AgentOptions>): AgentOptions {
  return {
    root: join(dir, 'project'),
    url: 'http://127.0.0.1:7750',
    workstream: workstream(dir),
    driver: 'omp-rpc',
    role: 'worker',
    ...overrides,
  }
}

function writeMockRpc(dir: string): string {
  const script = join(dir, 'mock-rpc.mjs')
  writeFileSync(
    script,
    `import { createInterface } from 'node:readline'
const write = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n')
const role = process.env.CAIRN_ROLE || 'missing'
const ticket = process.env.CAIRN_TICKET_ID || 'missing'
write({ type: 'ready', protocolVersion: 1, supportedProtocolVersions: [1], maxFrameBytes: 1048576, maxReassembledFrameBytes: 67108864 })
write({ type: 'available_commands_update', commands: [] })
let pending = null
let count = 0
const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let frame
  try { frame = JSON.parse(line) } catch { return }
  if (frame.type === 'prompt') {
    const { mcpServers } = JSON.parse(require('node:fs').readFileSync('.omp/mcp.json', 'utf8'))
    require('node:fs').writeFileSync('loaded-servers.json', JSON.stringify(Object.keys(mcpServers).sort()))
    count += 1
    const n = count
    write({ type: 'response', id: frame.id, command: 'prompt', success: true, data: { agentInvoked: true } })
    write({ type: 'agent_start' })
    write({ type: 'message_update', messageId: 'm-' + n, assistantMessageEvent: { type: 'text_delta', delta: 'Hel' } })
    write({ type: 'message_update', messageId: 'm-' + n, assistantMessageEvent: { type: 'text_delta', delta: 'lo ' + frame.message + ' ' + role + ':' + ticket } })
    write({ type: 'tool_execution_start', toolCallId: 'call-' + n, toolName: 'bash', args: { command: 'echo ' + frame.message } })
    write({ type: 'tool_execution_update', toolCallId: 'call-' + n, toolName: 'bash', partialResult: { content: [{ type: 'text', text: 'partial' }] } })
    pending = { id: 'appr-' + n, callId: 'call-' + n, n, message: frame.message, promptId: frame.id }
    write({ type: 'extension_ui_request', id: pending.id, method: 'select', title: 'Allow command?', options: ['Allow once', 'Reject'], approval: true, toolCallId: pending.callId })
  } else if (frame.type === 'extension_ui_response' && pending && frame.id === pending.id) {
    const p = pending
    pending = null
    write({ type: 'tool_execution_end', toolCallId: p.callId, toolName: 'bash', result: { content: [{ type: 'text', text: 'approved:' + frame.value }], details: { diff: '--- a/x\\n+++ b/x\\n+ok' } }, isError: false })
    write({ type: 'message_end', messageId: 'm-' + p.n, message: { role: 'assistant', content: [{ type: 'text', text: 'Hello ' + p.message + ' ' + role + ':' + ticket }], usage: { totalTokens: 42, cost: { total: 0.05 } } } })
    write({ type: 'agent_end', messages: [], isTerminal: true, yielded: true })
    write({ type: 'prompt_result', id: p.promptId, agentInvoked: true, status: 'completed', sessionSettled: true })
    write({ type: 'session_settled' })
  } else if (frame.type === 'abort') {
    write({ type: 'agent_end', messages: [], isTerminal: true, yielded: true })
  }
})
rl.on('close', () => process.exit(0))
`,
  )
  return script
}

function writeMockRpcControls(dir: string): string {
  const script = join(dir, 'mock-rpc-controls.mjs')
  writeFileSync(
    script,
    `import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
const sideFile = process.argv[2]
const write = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n')
const record = (frame) => appendFileSync(sideFile, JSON.stringify(frame) + '\\n')
let model = { provider: 'p', id: 'm', name: 'M' }
let thinking = 'high'
let deferred = null
let commandsAvailable = false
const state = () => ({
  model: { ...model, baseUrl: 'https://secret.example', headers: { Authorization: 'Bearer SECRET' } },
  thinkingLevel: thinking,
  configuredThinkingLevel: thinking,
  thinkingLevels: ['off', 'auto', 'low', 'high'],
  contextUsage: { tokens: 3831, contextWindow: 1048576, percent: 0.365 },
  systemPrompt: ['SYSTEM SECRET'],
  dumpTools: [{ name: 'secret' }],
})
write({ type: 'ready', protocolVersion: 1, supportedProtocolVersions: [1, 2], maxFrameBytes: 1048576, maxReassembledFrameBytes: 67108864 })
const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let frame
  try { frame = JSON.parse(line) } catch { return }
  record(frame)
  if (frame.type === 'get_state') {
    write({ type: 'response', id: frame.id, command: 'get_state', success: true, data: state() })
  } else if (frame.type === 'get_available_commands') {
    if (!commandsAvailable) {
      commandsAvailable = true
      write({ type: 'response', id: frame.id, command: frame.type, success: false, error: 'catalog unavailable' })
      return
    }
    write({ type: 'response', id: frame.id, command: frame.type, success: true, data: { commands: [
      { name: 'memory', source: 'builtin', aliases: ['mem', '', 1], input: { hint: '<subcommand>' },
        subcommands: [{ name: 'mm list', description: 'List memories', usage: 'mm list [filter]', other: 'SECRET' }, null] },
      { name: 'skill:sample', source: 'skill', description: ' Run sample\\n', filePath: 'SECRET' },
      { name: 'memory' }, { name: '' }, { name: 'bad name' }, null,
    ] } })
  } else if (frame.type === 'prompt' && frame.message === 'run') {
    write({ type: 'response', id: frame.id, command: 'prompt', success: true, data: { agentInvoked: true } })
    write({ type: 'agent_start' })
  } else if (frame.type === 'prompt' && frame.message === '/memory mm list') {
    write({ type: 'command_output', text: 'Stored memories:' })
    write({ type: 'command_output', text: 'None' })
    write({ type: 'available_commands_update', commands: [{ name: 'dirs', description: 'List directories' }] })
    write({ type: 'response', id: frame.id, command: 'prompt', success: true, data: { agentInvoked: false } })
  } else if (frame.type === 'prompt' && frame.message === '/dirs') {
    write({ type: 'response', id: frame.id, command: 'prompt', success: false, error: 'access denied' })
  } else if (frame.type === 'get_model_picker') {
    const respond = (f) => {
      if (f.query === 'fail') {
        write({ type: 'response', id: f.id, command: 'get_model_picker', success: false, error: 'search denied' })
        return
      }
      const marker = f.query === 'slow' ? 'slow' : f.query === 'fast' ? 'fast' : 'many'
      const count = f.query === 'fast' || f.query === 'slow' ? 1 : 60
      const rows = Array.from({ length: count }, (_, i) => ({
        provider: 'p', id: i === 0 ? 'm' : 'm' + i, name: marker + '-' + i, extra: 'LEAK',
        roles: [{ role: 'slow', label: 'slow', secret: true }],
        thinking: ['auto', 'off', 'high', 'hidden'], thinkingLevel: 'high',
        current: i === 0, overContext: true, hiddenField: 'LEAK',
      }))
      write({ type: 'response', id: f.id, command: 'get_model_picker', success: true, data: { rows, recent: 2, total: 535, hiddenTop: 'LEAK' } })
    }
    if (frame.query === 'slow' && !deferred) deferred = frame
    else {
      respond(frame)
      if (deferred) {
        respond(deferred)
        deferred = null
      }
    }
  } else if (frame.type === 'set_model') {
    model = { provider: frame.provider, id: frame.modelId, name: 'Model ' + frame.modelId }
    write({ type: 'response', id: frame.id, command: 'set_model', success: true, data: { ...model, baseUrl: 'https://secret.example' } })
  } else if (frame.type === 'set_thinking_level') {
    if (frame.level === 'bad') {
      write({ type: 'response', id: frame.id, command: 'set_thinking_level', success: false, error: 'unsupported level' })
    } else {
      thinking = frame.level
      write({ type: 'response', id: frame.id, command: 'set_thinking_level', success: true })
    }
  }
})
rl.on('close', () => process.exit(0))
`,
  )
  return script
}

function writeMockAcp(dir: string): string {
  const script = join(dir, 'mock-acp.mjs')
  writeFileSync(
    script,
    `import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
const sideFile = process.argv[2]
const record = (entry) => appendFileSync(sideFile, JSON.stringify(entry) + '\\n')
const write = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n')
let promptId = null
let promptText = ''
const sessionId = 'sess-mock'
const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let frame
  try { frame = JSON.parse(line) } catch { return }
  record({ method: frame.method ?? null, id: frame.id ?? null, params: frame.params ?? null, result: frame.result ?? null, env: { role: process.env.CAIRN_ROLE, ws: process.env.CAIRN_WORKSTREAM_ID, ticket: process.env.CAIRN_TICKET_ID, root: process.env.CAIRN_ROOT, url: process.env.CAIRN_URL } })
  if (frame.method === 'initialize') {
    write({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentInfo: { name: 'mock', version: '1' }, authMethods: [], agentCapabilities: { loadSession: true } } })
  } else if (frame.method === 'session/load' && frame.params.sessionId === sessionId) {
    write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Archived reply' } } } })
    write({ jsonrpc: '2.0', id: frame.id, result: {} })
  } else if (frame.method === 'session/new') {
    write({ jsonrpc: '2.0', id: frame.id, result: { sessionId } })
  } else if (frame.method === 'session/prompt') {
    promptId = frame.id
    promptText = frame.params?.prompt?.[0]?.text ?? ''
    write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working ' } } } })
    write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'Write file', name: 'write_file', kind: 'edit', status: 'pending', rawInput: { path: 'a.txt' } } } })
    write({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 'tc-1', title: 'Write a.txt' }, options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] } })
  } else if (!frame.method && frame.id === 99) {
    write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'done writing' } }, { type: 'diff', path: 'a.txt', oldText: 'old', newText: 'new' }] } } })
    write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 1000, size: 128000, cost: { amount: 0.12, currency: 'USD' } } } })
    write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'session_info_update', title: 'Mock' } } })
    write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: promptText + '!' } } } })
    write({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } })
  }
})
rl.on('close', () => process.exit(0))
`,
  )
  return script
}

test('MCP injection builds cairn stdio server, passthrough servers, and restores files', () => {
  const dir = tempDir('cairn-agents-mcp-')
  const opts = optionsFor(dir, {
    mcpServers: {
      beads: { type: 'stdio', command: '/usr/bin/bd', args: ['mcp'], env: { BEADS: '1' } },
      remote: { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer x' } },
    },
  })
  const servers = buildMcpServers(opts)
  expect(Object.keys(servers).sort()).toEqual(['beads', 'cairn', 'remote'])
  const cairn = servers.cairn as Record<string, unknown>
  expect(cairn.type).toBe('stdio')
  expect(typeof cairn.command).toBe('string')
  const env = cairn.env as Record<string, string>
  expect(env).toMatchObject({
    CAIRN_ROOT: opts.root,
    CAIRN_URL: opts.url,
    CAIRN_WORKSTREAM_ID: 'ws-auth',
    CAIRN_TICKET_ID: '7',
    CAIRN_ROLE: 'worker',
  })

  const acp = toAcpMcpServers(servers)
  const acpCairn = acp.find((server) => server.name === 'cairn') as Record<string, unknown>
  expect(acpCairn.type).toBe('stdio')
  expect(acpCairn.env).toEqual(
    expect.arrayContaining([
      { name: 'CAIRN_ROOT', value: opts.root },
      { name: 'CAIRN_ROLE', value: 'worker' },
    ]),
  )
  const acpBeads = acp.find((server) => server.name === 'beads') as Record<string, unknown>
  expect(acpBeads.env).toEqual([{ name: 'BEADS', value: '1' }])
  const acpRemote = acp.find((server) => server.name === 'remote') as Record<string, unknown>
  expect(acpRemote.type).toBe('http')
  expect(acpRemote.headers).toEqual([{ name: 'Authorization', value: 'Bearer x' }])

  const fresh = tempDir('cairn-agents-clean-')
  const freshInjection = injectOmpMcpConfig(fresh, { cairn })
  expect(existsSync(join(fresh, '.omp/mcp.json'))).toBe(true)
  freshInjection.restore()
  expect(existsSync(join(fresh, '.omp/mcp.json'))).toBe(false)
  expect(existsSync(join(fresh, '.omp'))).toBe(false)

  const mergeDir = tempDir('cairn-agents-merge-')
  mkdirSync(join(mergeDir, '.omp'), { recursive: true })
  const original = `${JSON.stringify({ mcpServers: { existing: { command: '/bin/true' } }, disabledServers: ['noisy'] }, null, 2)}\n`
  writeFileSync(join(mergeDir, '.omp/mcp.json'), original)
  const mergeInjection = injectOmpMcpConfig(mergeDir, { cairn })
  const merged = JSON.parse(readFileSync(join(mergeDir, '.omp/mcp.json'), 'utf8')) as Record<string, unknown>
  expect(Object.keys(merged.mcpServers as Record<string, unknown>).sort()).toEqual(['cairn', 'existing'])
  expect(merged.disabledServers).toEqual(['noisy'])
  mergeInjection.restore()
  expect(readFileSync(join(mergeDir, '.omp/mcp.json'), 'utf8')).toBe(original)
})

test('omp-rpc driver parses streaming events, approvals, cost, env, and lifecycle', async () => {
  const dir = tempDir('cairn-agents-rpc-')
  const script = writeMockRpc(dir)
  const log = new EventLog()
  const opts = optionsFor(dir, {
    driver: 'omp-rpc',
    cmd: `${process.execPath} ${script}`,
    prompt: 'first',
    mcpServers: { beads: { type: 'stdio', command: '/bin/true' } },
  })
  const driver = await startAgent(opts, log.push)
  try {
    const approval = await log.waitFor((items) => items.find((event) => event.type === 'ApprovalRequest'))
    expect(await Bun.file(join(dir, 'loaded-servers.json')).json()).toEqual(['beads', 'cairn'])
    expect(approval).toMatchObject({ type: 'ApprovalRequest', id: 'appr-1', text: 'Allow command?' })
    expect(log.items.some((event) => event.type === 'StatusChange' && event.status === 'working')).toBe(true)
    expect(log.items.some((event) => event.type === 'StatusChange' && event.status === 'waiting-approval')).toBe(true)
    expect(log.text('AssistantDelta')).toBe('Hello first worker:7')
    const startCall = log.items.find((event) => event.type === 'ToolCall' && event.id === 'call-1' && event.done === false)
    expect(startCall).toMatchObject({ type: 'ToolCall', name: 'bash', input: '{"command":"echo first"}' })
    const partialCall = log.items.find((event) => event.type === 'ToolCall' && event.id === 'call-1' && event.output === 'partial')
    expect(partialCall).toMatchObject({ type: 'ToolCall', done: false })

    driver.send({ type: 'approval', id: 'appr-1', approve: true })
    const finishedCall = await log.waitFor((items) =>
      items.find((event) => event.type === 'ToolCall' && event.id === 'call-1' && event.done === true),
    )
    expect(finishedCall).toMatchObject({
      type: 'ToolCall',
      output: 'approved:Allow once',
      done: true,
    })
    expect(finishedCall.type === 'ToolCall' ? finishedCall.diff : undefined).toContain('+ok')
    await log.waitFor((items) => items.find((event) => event.type === 'CostUpdate'))
    const cost = log.items.find((event) => event.type === 'CostUpdate')
    expect(cost).toMatchObject({ type: 'CostUpdate', cost: 0.05, tokens: 42 })
    await log.waitFor((items) => items.find((event) => event.type === 'StatusChange' && event.status === 'idle'))

    driver.send({ type: 'input', text: 'second' })
    await log.waitFor((items) => items.find((event) => event.type === 'ApprovalRequest' && event.id === 'appr-2'))
    driver.send({ type: 'approval', id: 'appr-2', approve: false })
    const rejectCall = await log.waitFor((items) =>
      items.find((event) => event.type === 'ToolCall' && event.id === 'call-2' && event.done === true),
    )
    expect(rejectCall.type === 'ToolCall' ? rejectCall.output : undefined).toBe('approved:Reject')
  } finally {
    driver.close()
  }
  expect(existsSync(join(dir, '.omp/mcp.json'))).toBe(false)
  expect(existsSync(join(dir, '.omp'))).toBe(false)
  await log.waitFor((items) => items.find((event) => event.type === 'StatusChange' && event.status === 'exited'))
})

test('omp-rpc keeps attachment prompts ordered, bounded, and cancellable', async () => {
  const dir = tempDir('cairn-agents-attachments-')
  const sideFile = join(dir, 'frames.jsonl')
  const png = join(dir, 'photo.png')
  const large = join(dir, 'large.jpg')
  const text = join(dir, 'notes.txt')
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  await Bun.write(png, Buffer.from(data, 'base64'))
  await Bun.write(large, new Uint8Array(800_000))
  await Bun.write(text, 'look here')
  const files: Record<string, { path: string; mime: string }> = {
    photo: { path: png, mime: 'image/png' },
    large: { path: large, mime: 'image/jpeg' },
    notes: { path: text, mime: 'text/plain' },
    missing: { path: join(dir, 'absent.png'), mime: 'image/png' },
  }
  const log = new EventLog()
  const driver = await startAgent(optionsFor(dir, {
    cmd: `${process.execPath} ${writeMockRpcControls(dir)} ${sideFile}`,
    resolveAsset: id => files[id] ?? null,
  }), log.push)
  try {
    const decode = Schema.decodeUnknownSync(AgentCommandSchema)
    const links = 'Compare /api/assets/photo with /api/assets/large and /api/assets/notes'
    driver.send(decode({ type: 'input', text: 'cancelled', assets: ['photo'] }))
    driver.send({ type: 'input', text: 'also cancelled' })
    driver.send({ type: 'stop' })
    driver.send(decode({ type: 'input', text: links, assets: ['large', 'missing', 'photo', 'notes', png], turn: { id: 'photo-turn' } }))
    driver.send({ type: 'input', text: 'next' })
    driver.send({ type: 'queryModels', requestId: 'barrier' })
    await log.waitFor(items => items.find(event => event.type === 'ModelChoices' && event.requestId === 'barrier'))
    const frames = (await Bun.file(sideFile).text()).trim().split('\n').map(line => JSON.parse(line))
    const prompts = frames.filter(frame => frame.type === 'prompt')
    expect(prompts).toHaveLength(2)
    expect(prompts[0].message).toContain(links)
    expect(prompts[0].message).toContain(large)
    expect(prompts[0].message).toContain(text)
    expect(prompts[0].images).toEqual([{ type: 'image', mimeType: 'image/png', data }])
    expect(prompts[0]).toMatchObject({ id: 'photo-turn', streamingBehavior: 'followUp' })
    expect(prompts[1]).toMatchObject({ type: 'prompt', message: 'next', streamingBehavior: 'followUp' })
  } finally {
    driver.close()
  }
})

test('OMP slash commands surface discovery errors, live metadata, local output and rejected turns', async () => {
  const dir = tempDir('cairn-agents-commands-')
  const log = new EventLog()
  const driver = await startAgent(optionsFor(dir, {
    driver: 'omp-rpc-ui',
    cmd: `${process.execPath} ${writeMockRpcControls(dir)} ${join(dir, 'commands.jsonl')}`,
  }), log.push)
  const query = (requestId: string) => {
    driver.send({ type: 'queryCommands', requestId })
    return log.waitFor(items => items.find(event => event.type === 'CommandChoices' && event.requestId === requestId))
  }
  try {
    expect(await query('initial')).toMatchObject({ rows: [], error: 'catalog unavailable' })
    expect(await query('menu')).toEqual({
      type: 'CommandChoices', requestId: 'menu',
      rows: [
        { name: 'memory', source: 'builtin', description: '', argumentHint: '<subcommand>', aliases: ['mem'],
          subcommands: [{ name: 'mm list', description: 'List memories', usage: 'mm list [filter]' }] },
        { name: 'skill:sample', description: 'Run sample', source: 'skill' },
      ],
    })
    const start = log.items.length
    driver.send({ type: 'input', text: '/memory mm list', turn: { id: 'list' } })
    await log.waitFor(items => items.find((event, i) => i >= start && event.type === 'StatusChange' && event.status === 'idle'))
    expect(log.text('AssistantDelta').trim()).toBe('Stored memories:\n\nNone')
    expect(await query('changed')).toMatchObject({ rows: [{ name: 'dirs', description: 'List directories' }] })
    driver.send({ type: 'input', text: '/dirs', turn: { id: 'list-dirs' } })
    const rejection = await log.waitFor(items => items.find(event => event.type === 'PromptRejected'))
    expect(rejection).toEqual({ type: 'PromptRejected', id: 'list-dirs', error: 'access denied' })

    const running = log.items.length
    driver.send({ type: 'input', text: 'run' })
    driver.send({ type: 'input', text: '/memory mm list' })
    driver.send({ type: 'queryModels', requestId: 'barrier' })
    await log.waitFor(items => items.find(event => event.type === 'ModelChoices' && event.requestId === 'barrier'))
    expect(log.items.slice(running).filter(event => event.type === 'StatusChange')).toEqual([
      { type: 'StatusChange', status: 'working' },
    ])
  } finally {
    driver.close()
  }
})

test('omp-rpc controls forward whitelisted state, correlate staggered picker replies, and report action errors', async () => {
  const dir = tempDir('cairn-agents-rpc-controls-')
  const sideFile = join(dir, 'rpc-controls.jsonl')
  const script = writeMockRpcControls(dir)
  const log = new EventLog()
  const driver = await startAgent(
    optionsFor(dir, {
      driver: 'omp-rpc',
      cmd: `${process.execPath} ${script} ${sideFile}`,
      prompt: undefined,
    }),
    log.push,
  )
  try {
    const initial = await log.waitFor((items) => items.find((event) => event.type === 'AgentState'))
    expect(initial).toEqual({
      type: 'AgentState',
      model: { provider: 'p', id: 'm', name: 'M' },
      thinkingLevel: 'high',
      configuredThinkingLevel: 'high',
      thinkingLevels: ['off', 'auto', 'low', 'high'],
      contextUsage: { tokens: 3831, contextWindow: 1048576, percent: 0.365 },
    })
    expect(JSON.stringify(log.items)).not.toContain('SECRET')

    driver.send({ type: 'queryModels', requestId: 'q-big', query: 'a'.repeat(300), limit: 999 })
    const big = await log.waitFor(
      (items) => items.find((event) => event.type === 'ModelChoices' && event.requestId === 'q-big'),
    )
    expect(big.type === 'ModelChoices' ? big.rows.length : 0).toBe(50)
    expect(big).toMatchObject({ type: 'ModelChoices', requestId: 'q-big', total: 535 })
    expect(big).not.toHaveProperty('recent')
    const first = big.type === 'ModelChoices' ? big.rows[0] : undefined
    expect(first).toEqual({
      provider: 'p',
      id: 'm',
      name: 'many-0',
      roles: [{ role: 'slow', label: 'slow' }],
      thinkingLevel: 'high',
      current: true,
      overContext: true,
    })
    expect(JSON.stringify(big)).not.toContain('LEAK')

    driver.send({ type: 'queryModels', requestId: 'q-slow', query: 'slow', limit: 30 })
    driver.send({ type: 'queryModels', requestId: 'q-fast', query: 'fast', limit: 30 })
    const slow = await log.waitFor(
      (items) =>
        items.find((event) => event.type === 'ModelChoices' && event.requestId === 'q-slow') &&
        items.find((event) => event.type === 'ModelChoices' && event.requestId === 'q-fast'),
    )
    expect(slow).toBeDefined()
    const slowChoice = log.items.find((event) => event.type === 'ModelChoices' && event.requestId === 'q-slow')
    const fastChoice = log.items.find((event) => event.type === 'ModelChoices' && event.requestId === 'q-fast')
    expect(slowChoice).toMatchObject({ rows: [{ name: 'slow-0' }] })
    expect(fastChoice).toMatchObject({ rows: [{ name: 'fast-0' }] })

    driver.send({ type: 'queryModels', requestId: 'q-fail', query: 'fail', limit: 30 })
    const failedSearch = await log.waitFor(
      (items) => items.find((event) => event.type === 'ModelChoices' && event.requestId === 'q-fail'),
    )
    expect(failedSearch).toEqual({
      type: 'ModelChoices',
      requestId: 'q-fail',
      rows: [],
      error: 'search denied',
    })

    driver.send({
      type: 'setModel',
      requestId: 'act-model',
      provider: 'p',
      modelId: 'm2',
      role: 'slow',
      thinkingLevel: 'xhigh',
    })
    const modelResult = await log.waitFor(
      (items) => items.find((event) => event.type === 'AgentActionResult' && event.requestId === 'act-model'),
    )
    expect(modelResult).toMatchObject({ ok: true })
    const modelState = await log.waitFor(
      (items) => items.find((event) => event.type === 'AgentState' && event.requestId === 'act-model'),
    )
    expect(modelState).toMatchObject({ model: { provider: 'p', id: 'm2', name: 'Model m2' } })

    driver.send({ type: 'setThinkingLevel', requestId: 'act-bad', level: 'bad' })
    const badResult = await log.waitFor(
      (items) => items.find((event) => event.type === 'AgentActionResult' && event.requestId === 'act-bad'),
    )
    expect(badResult).toMatchObject({ ok: false, error: 'unsupported level' })

    driver.send({ type: 'setThinkingLevel', requestId: 'act-effort', level: 'low' })
    await log.waitFor(
      (items) => items.find((event) => event.type === 'AgentActionResult' && event.requestId === 'act-effort'),
    )
    const effortState = await log.waitFor(
      (items) => items.find((event) => event.type === 'AgentState' && event.requestId === 'act-effort'),
    )
    expect(effortState).toMatchObject({ thinkingLevel: 'low', configuredThinkingLevel: 'low' })

    const frames = readFileSync(sideFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const picker = frames.find((frame) => frame.type === 'get_model_picker')
    expect(picker).toMatchObject({ query: 'a'.repeat(120), limit: 50 })
    expect(frames.find((frame) => frame.type === 'set_model')).toMatchObject({
      provider: 'p',
      modelId: 'm2',
      role: 'slow',
      thinkingLevel: 'xhigh',
    })
    expect(frames.filter((frame) => frame.type === 'set_thinking_level').map((frame) => frame.level)).toEqual(['bad', 'low'])
    expect(frames.some((frame) => frame.type === 'prompt')).toBe(false)
  } finally {
    driver.close()
  }
})

test('acp driver completes handshake, pass-through MCP servers, permission, tool diff, cost, and cancel on close', async () => {
  const dir = tempDir('cairn-agents-acp-')
  const script = writeMockAcp(dir)
  const sideFile = join(dir, 'acp-side.jsonl')
  const log = new EventLog()
  const opts = optionsFor(dir, {
    driver: 'acp',
    cmd: `${process.execPath} ${script} ${sideFile}`,
    prompt: 'go',
    mcpServers: {
      beads: { type: 'stdio', command: '/usr/bin/bd', args: ['mcp'], env: { BEADS: '1' } },
      remote: { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer x' } },
    },
  })
  const driver = await startAgent(opts, log.push)
  try {
    const approval = await log.waitFor((items) => items.find((event) => event.type === 'ApprovalRequest'))
    expect(approval).toMatchObject({ type: 'ApprovalRequest', id: '99', text: 'Write a.txt' })
    expect(log.text('AssistantDelta')).toContain('Working ')
    const pendingCall = log.items.find((event) => event.type === 'ToolCall' && event.id === 'tc-1')
    expect(pendingCall).toMatchObject({
      type: 'ToolCall',
      name: 'write_file',
      input: '{"path":"a.txt"}',
      done: false,
    })

    driver.send({ type: 'approval', id: '99', approve: true })
    const finishedCall = await log.waitFor((items) =>
      items.find((event) => event.type === 'ToolCall' && event.id === 'tc-1' && event.done === true),
    )
    expect(finishedCall).toMatchObject({ type: 'ToolCall', name: 'write_file', output: 'done writing', done: true })
    const finishedDiff = finishedCall.type === 'ToolCall' ? finishedCall.diff : undefined
    expect(finishedDiff).toContain('--- a/a.txt')
    expect(finishedDiff).toContain('+new')
    await log.waitFor((items) => items.find((event) => event.type === 'CostUpdate'))
    const cost = log.items.find((event) => event.type === 'CostUpdate')
    expect(cost).toMatchObject({ type: 'CostUpdate', cost: 0.12, tokens: 1000 })
    await log.waitFor((items) => items.find((event) => event.type === 'StatusChange' && event.status === 'idle'))
    expect(log.text('AssistantDelta')).toBe('Working go!')

    const logged = readFileSync(sideFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const initialize = logged.find((entry) => entry.method === 'initialize') as {
      params: Record<string, unknown>
      env: Record<string, string>
    }
    expect(initialize.params.protocolVersion).toBe(1)
    expect(initialize.env).toMatchObject({
      role: 'worker',
      ws: 'ws-auth',
      ticket: '7',
      root: opts.root,
      url: opts.url,
    })
    const sessionNew = logged.find((entry) => entry.method === 'session/new') as {
      params: { cwd: string; mcpServers: Array<Record<string, unknown>> }
    }
    expect(sessionNew.params.cwd).toBe(dir)
    expect(sessionNew.params.mcpServers.map((server) => server.name).sort()).toEqual(['beads', 'cairn', 'remote'])
    const cairnServer = sessionNew.params.mcpServers.find((server) => server.name === 'cairn') as {
      env: Array<{ name: string; value: string }>
    }
    expect(cairnServer.env).toEqual(
      expect.arrayContaining([
        { name: 'CAIRN_ROOT', value: opts.root },
        { name: 'CAIRN_URL', value: opts.url },
        { name: 'CAIRN_WORKSTREAM_ID', value: 'ws-auth' },
        { name: 'CAIRN_TICKET_ID', value: '7' },
        { name: 'CAIRN_ROLE', value: 'worker' },
      ]),
    )
    const permissionReply = logged.find((entry) => !entry.method && entry.id === 99 && entry.params === null)
    expect(permissionReply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
  } finally {
    driver.close()
  }
})

test('ACP load keeps the previous session and suppresses repeated history before the next turn', async () => {
  const dir = tempDir('cairn-agents-acp-resume-')
  const script = writeMockAcp(dir)
  const log = new EventLog()
  const driver = await startAgent(optionsFor(dir, {
    driver: 'acp', cmd: `${process.execPath} ${script} ${join(dir, 'log')}`, resumeSession: 'sess-mock',
  }), log.push)
  try {
    await log.waitFor(items => items.find(event => event.type === 'StatusChange' && event.status === 'idle'))
    driver.send({ type: 'input', text: 'Continue' })
    await log.waitFor(items => items.find(event => event.type === 'ApprovalRequest'))
    expect(log.text('AssistantDelta')).toBe('Working ')
    expect(readFileSync(join(dir, 'log'), 'utf8')).toContain('"method":"session/load"')
  } finally {
    driver.close()
  }
})

test('AgentLive layer scopes driver acquisition and close with Effect Scope', async () => {
  const dir = tempDir('cairn-agents-effect-')
  const script = writeMockRpc(dir)
  const opts = optionsFor(dir, {
    driver: 'omp-rpc',
    cmd: `${process.execPath} ${script}`,
    prompt: undefined,
  })
  const log = new EventLog()
  let injectionPresentInsideScope = false
  const program = Effect.gen(function* () {
    const service = yield* AgentService
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const driver = yield* service.start(opts, log.push)
        injectionPresentInsideScope = existsSync(join(dir, '.omp/mcp.json'))
        return driver !== undefined
      }),
    )
  })
  const result = await Effect.runPromise(Effect.provide(program, AgentLive))
  expect(result).toBe(true)
  expect(injectionPresentInsideScope).toBe(true)
  expect(existsSync(join(dir, '.omp/mcp.json'))).toBe(false)
})

test('driver failures are typed AgentDriverError values', async () => {
  const dir = tempDir('cairn-agents-error-')
  const opts = optionsFor(dir, {
    driver: 'omp-rpc',
    cmd: '/no/such/cairn-agent-program',
  })
  let caught: unknown
  try {
    await startAgent(opts, () => {})
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(AgentDriverError)
  expect(caught).toMatchObject({ _tag: 'AgentDriverError', driver: 'omp-rpc', operation: 'start' })

  const recovered = await Effect.runPromise(
    acquireAgentDriver(opts, () => {}).pipe(
      Effect.catchTag('AgentDriverError', (error) => Effect.succeed(`caught:${error.driver}:${error.operation}`)),
    ),
  )
  expect(recovered).toBe('caught:omp-rpc:start')
})

const ptyTest = nativePtyAvailable() ? test : test.skip

ptyTest('pty driver streams output, resizes PTY, tracks scrollback, and reports exit', async () => {
  const dir = tempDir('cairn-agents-pty-')
  const log = new EventLog()
  const opts = optionsFor(dir, {
    driver: 'pty',
    cmd: `/bin/sh -c 'printf "size:"; stty size; read line; printf "got:%s\\n" "$line"; stty size; read line2; exit 7'`,
  })
  const driver = await startAgent(opts, log.push)
  expect(isPtyDriver(driver)).toBe(true)
  try {
    await log.waitFor((items) => (log.text('TerminalOutput').includes('32 120') ? items[items.length - 1] : undefined))
    if (isPtyDriver(driver)) {
      driver.send({ type: 'resize', cols: 40, rows: 10 })
      driver.send({ type: 'input', text: 'hello\r' })
      await log.waitFor((items) =>
        log.text('TerminalOutput').includes('got:hello') && log.text('TerminalOutput').includes('10 40')
          ? items[items.length - 1]
          : undefined,
      )
      driver.send({ type: 'input', text: 'bye\r' })
      const exited = await log.waitFor((items) =>
        items.find((event) => event.type === 'StatusChange' && event.status === 'exited'),
      )
      expect(exited).toMatchObject({ type: 'StatusChange', status: 'exited', detail: 'exit 7' })
      expect(driver.scrollback()).toContain('got:hello')
      expect(driver.alive()).toBe(false)
    }
  } finally {
    driver.close()
  }
})

ptyTest('pty driver kills process on close', async () => {
  const dir = tempDir('cairn-agents-pty-close-')
  const log = new EventLog()
  const opts = optionsFor(dir, { driver: 'pty', cmd: '/bin/sh -c "sleep 30"' })
  const driver = await startAgent(opts, log.push)
  try {
    expect(isPtyDriver(driver) && driver.alive()).toBe(true)
  } finally {
    driver.close()
  }
  await log.waitFor((items) => items.find((event) => event.type === 'StatusChange' && event.status === 'exited'))
})
