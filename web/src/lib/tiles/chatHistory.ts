import * as Schema from 'effect/Schema'
import { AgentEventSchema, type AgentEvent, type Asset } from '../../../../packages/shared'
import { chatExtension } from '../../../../packages/shared/chat'
import type { Call } from './subagent'

type Message = { kind: 'user' | 'assistant'; text: string; attachments?: string; error?: string }
type Row = Message | { kind: 'tools'; calls: Call[] } | { kind: 'widget'; title: string; html: string }
  | { kind: 'note'; text: string } | { kind: 'thread'; id: string; status: string; task?: string; output?: string; rows: Row[] }
export interface ChatHistory { title: string; date: string; context: string[]; images: string[]; rows: Row[] }

export function isChatFile(asset: Asset) {
  return asset.transcript || asset.filename.endsWith(chatExtension) || / \d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.md$/.test(asset.filename)
}

class Conversation {
  readonly rows: Row[] = []
  private readonly calls = new Map<string, Call>()
  private readonly prompts = new Map<string, Message>()
  private readonly threads = new Map<string, { row: Extract<Row, { kind: 'thread' }>; chat: Conversation }>()

  constructor(readonly images: string[]) {}

  turn(role: Message['kind'], text: string, attachments?: string) {
    const row: Message = { kind: role, text, attachments }
    this.rows.push(row)
    if (attachments) for (const match of attachments.matchAll(/^!\[.*\]\(art:\/\/([a-f0-9]+)\)$/gm)) this.images.push(match[1])
    return row
  }

  thread(id: string) {
    const existing = this.threads.get(id)
    if (existing) return existing
    const chat = new Conversation(this.images)
    const row: Extract<Row, { kind: 'thread' }> = { kind: 'thread', id, status: '', rows: chat.rows }
    this.rows.push(row)
    const thread = { row, chat }
    this.threads.set(id, thread)
    return thread
  }

  add(event: AgentEvent) {
    const last = this.rows.at(-1)
    switch (event.type) {
      case 'UserPrompt': this.prompts.set(event.id, this.turn('user', event.text, event.attachments)); break
      case 'PromptRejected': {
        const prompt = this.prompts.get(event.id)
        if (prompt) prompt.error = event.error
        break
      }
      case 'AssistantDelta':
        if (last?.kind === 'assistant') last.text += event.text
        else this.turn('assistant', event.text)
        break
      case 'ToolCall': {
        const call = this.calls.get(event.id)
        if (call) { Object.assign(call, event); break }
        const next: Call = { started: event.done ? undefined : event.time, ...event }
        this.calls.set(event.id, next)
        if (last?.kind === 'tools') last.calls.push(next)
        else this.rows.push({ kind: 'tools', calls: [next] })
        break
      }
      case 'SubagentEntry': {
        const { chat } = this.thread(event.id)
        const entry = event.entry
        if (entry.type === 'message') chat.turn(entry.role, entry.text)
        else chat.add(entry)
        break
      }
      case 'Subagent': {
        const { row } = this.thread(event.id)
        row.status = event.status
        row.task ??= event.task
        row.output = event.output
        break
      }
      case 'Widget': this.rows.push({ kind: 'widget', title: event.title, html: event.html }); break
      case 'ApprovalRequest': this.rows.push({ kind: 'note', text: event.text }); break
    }
  }
}

const isEvent = Schema.is(AgentEventSchema)
const isHeader = Schema.is(Schema.Struct({
  type: Schema.Literal('CairnChat'), version: Schema.Literal(1), title: Schema.String, date: Schema.String,
  context: Schema.Array(Schema.String), images: Schema.optional(Schema.Array(Schema.String)),
}))

export async function restoreChat(id: string, bytes: number, signal: AbortSignal, add: (event: AgentEvent) => void) {
  const response = await fetch(`/api/assets/${encodeURIComponent(id)}`, { signal, headers: { Range: `bytes=0-${bytes - 1}` } })
  if (response.status !== 206) throw new Error('Saved conversation unavailable.')
  const lines = (await response.text()).split('\n')
  signal.throwIfAborted()
  if (!isHeader(JSON.parse(lines[0]))) throw new Error('Unknown conversation format.')
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue
    const event = JSON.parse(lines[i])
    if (!isEvent(event)) throw new Error('Invalid saved message.')
    switch (event.type) {
      case 'UserPrompt': case 'PromptRejected': case 'AssistantDelta': case 'ToolCall':
      case 'Widget': case 'Subagent': case 'SubagentEntry': add(event)
    }
  }
}

export function readChat(source: string): ChatHistory | undefined {
  if (source.startsWith('# ')) return readMarkdownChat(source)
  const lines = source.split('\n')
  try {
    const header = JSON.parse(lines[0])
    if (!isHeader(header)) return
    const chat = new Conversation([...(header.images ?? [])])
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue
      const event = JSON.parse(lines[i])
      if (!isEvent(event)) return
      chat.add(event)
    }
    return { title: header.title, date: header.date, context: [...header.context], images: chat.images, rows: chat.rows }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
}

// Older archives labelled turns with headings. Ignore headings inside variable-length code fences.
function readMarkdownChat(source: string): ChatHistory | undefined {
  const header = /^# (.+)\n\n(\d{4}-\d\d-\d\dT[\d:.]+Z)(?: · (.*))?\n\n(Session: `[a-f0-9]+`\n\n)?/.exec(source)
  if (!header) return
  const chat = new Conversation([])
  const snapshot = !header[4]
  const sections: { title: string; level: number; start: number; end: number }[] = []
  let fence = ''
  for (const line of source.matchAll(/^ *(?:(`{3,}|~{3,})(.*)|(#{2,3}) (.+))$/gm)) {
    const [, run, suffix, hashes, title] = line
    if (fence) {
      if (run?.startsWith(fence) && !suffix.trim()) fence = ''
    } else if (run) fence = run
    else if (line.index >= header[0].length && (snapshot || hashes.length === 2)) {
      const start = line.index + line[0].length
      if (!/^(?:You(?: · Not delivered: .*)?|Assistant|Not delivered|Widget · .*|.+ · (?:assistant|user|completed|aborted|failed|running|pending)|Approval requested|Approved|Declined)$/.test(title)
          && !/^\s*```/.test(source.slice(start, start + 12))) continue
      const prev = sections.at(-1)
      if (prev) prev.end = line.index
      sections.push({ title, level: hashes.length, start, end: source.length })
    }
  }
  if (!sections.length) return
  const pending = new Map<string, string[]>()
  let thread: string | undefined
  for (const section of sections) {
    const { title, start, end, level } = section
    const text = source.slice(start, end).replace(/^\n+|\n+$/g, '')
    if (level === 2) thread = undefined
    const child = /^(.+) · (assistant|user|completed|aborted|failed|running|pending)$/.exec(title)
    if (child) {
      const sub = chat.thread(child[1])
      const kind = child[2]
      if (kind === 'assistant' || kind === 'user') sub.chat.turn(kind, text)
      else {
        sub.row.status = kind
        if (snapshot) { thread = child[1]; sub.row.task = text }
        else sub.row.output = text
      }
      continue
    }
    const target = thread ? chat.thread(thread).chat : chat
    if (title.startsWith('You · Not delivered: ') || title === 'You') {
      const refs = /(?:^|\n\n)((?:!?\[.*\]\(art:\/\/[\da-f]+\)\n?)+)$/.exec(text)
      const row = target.turn('user', refs ? text.slice(0, refs.index) : text, refs?.[1])
      if (title !== 'You') row.error = title.slice(21)
    } else if (title === 'Assistant' || title === thread) target.turn('assistant', text)
    else if (title === 'Not delivered' || /^(Approval requested|Approved|Declined)$/.test(title)) target.rows.push({ kind: 'note', text: `${title}: ${text}` })
    else {
      const blocks = [...text.matchAll(/^(`{3,})(\w*)\n([\s\S]*?)\n\1$/gm)]
      if (!blocks.length) { target.turn('assistant', text); continue }
      if (title.startsWith('Widget · ') || blocks[0][2] === 'html') {
        target.rows.push({ kind: 'widget', title: title.replace(/^Widget · /, ''), html: blocks[0][3] })
        continue
      }
      const label = title.replace(/ · (Result|Failed|Running)$/, '')
      const [name, parent] = label.split(' · ').reverse()
      const owner = parent ? chat.thread(parent).chat : target
      const result = / · (Result|Failed)$/.test(title)
      const queue = pending.get(label) ?? []
      const id = (!snapshot && result && queue.shift()) || String(start)
      if (!snapshot && !result) { queue.push(id); pending.set(label, queue) }
      const call: Call = { type: 'ToolCall', id, name, done: true, failed: title.endsWith(' · Failed') }
      if (!snapshot && result) call.output = blocks[0][3]
      else {
        call.input = blocks[0][3]
        if (blocks[1]?.[2] !== 'diff') call.output = blocks[1]?.[3]
        call.diff = blocks.find(block => block[2] === 'diff')?.[3]
      }
      owner.add(call)
    }
  }
  return { title: header[1], date: header[2], context: header[3]?.split(' · ') ?? [], images: chat.images, rows: chat.rows }
}
