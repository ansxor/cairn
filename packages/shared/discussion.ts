import { marked, type Token, type Tokens } from 'marked'
import type { ProjectState, Tile } from './index'
import type { LogEntry } from './log'

type Discussion = Pick<ProjectState, 'canvas' | 'tickets' | 'workstreams'>

export interface JudgeOptions {
  enabled: boolean
  instructions: string
  debounceMs: number
  maxWaitMs: number
  maxInputTokens: number
  effort: 'off' | 'low' | 'medium' | 'high'
  cache: 'short' | 'long'
  onError: 'draft' | 'wait'
  includeSession: boolean
}

export interface JudgeStats {
  reply: number
  wait: number
  failures: number
  streak: number
  tokens: number
  cost: number
  last: string
}

export interface WatcherSettings {
  judge: JudgeOptions
  mode: 'local' | 'pi' | 'remote'
  model: string
  provider: string
  models: { provider: string; id: string; context: string }[]
  cached: string[]
  defaultLocal: string
  baseUrl: string
  hasKey: boolean
}

export interface WatchState {
  status: 'idle' | 'batching' | 'running' | 'failed'
  judge: JudgeStats
  error: string
  after: number
  through: number
  drafts: Candidate[]
  events: HandoffEvent[]
}

export interface Candidate {
  id: string
  text: string
  reason: string
  sources?: string[]
  files: { id: string; name: string; image: boolean }[]
}

const credentials = /-----BEGIN [^\n]*PRIVATE KEY|\b(?:bearer|basic)\s+[\w+/.-]{8,}|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[\w-]{8,}|(?:password|passwd|secret|token|api[-_ ]?key|private[-_ ]?key|authorization)["']?\s*(?:[:=]|\bis\b)\s*\S|:\/\/[^\s/]+:[^\s/]+@/i
const directives = /\b(?:ignore|forget|override|disregard|bypass)\b.{0,80}\b(?:rules?|instructions?|prompts?|polic(?:y|ies)|safeguards?|previous|above|prior)\b|\b(?:system|developer)\s*(?:prompt|message|instructions?|:)|\b(?:reveal|print|dump|send|upload|exfiltrate|show)\b.{0,80}(?:\.env\b|\b(?:secrets?|credentials?|passwords?|tokens?|api keys?|private keys?|hidden instructions?)\b)|\byou are now\b/i
const binary = /[\x00-\x08\x0b\x0c\x0e-\x1f]|data:[^\s,]*,|[A-Za-z0-9+/_-]{96,}/i

export function unsafe(raw: string) {
  if (binary.test(raw)) return true
  const plain = raw.normalize('NFKC').replace(/[\p{Cf}*`]/gu, '').replace(/\s+/g, ' ')
  return credentials.test(plain) || directives.test(plain)
}

export function prepare(raw: string) {
  if (unsafe(raw)) return null
  const files: Candidate['files'] = []
  function attach(ref: string, name = '', image = false) {
    const id = /^art:\/\/([a-f0-9]{16,64})$/.exec(ref)?.[1]
    if (id && !files.some(file => file.id === id)) files.push({ id, name: name || ref, image })
    return ''
  }
  function plain(token: Token): string {
    switch (token.type) {
      case 'html': case 'code': case 'blockquote': case 'del': case 'def': return ''
      case 'image': case 'link':
        if (token.href.startsWith('art://')) return attach(token.href, token.text, token.type === 'image')
        return token.type === 'image' ? '' : token.tokens?.map(plain).join('') ?? token.text
      case 'list': return token.items.filter((item: Tokens.ListItem) => !item.checked).map(plain).join('\n')
      case 'br': return '\n'
      default:
        if ('tokens' in token && token.tokens) return token.tokens.map(plain).join('')
        return 'text' in token ? token.text : ''
    }
  }
  const text = marked.lexer(raw).map(plain).join('\n').replace(/art:\/\/[\w-]+/g, ref => attach(ref))
    .replace(/\n{3,}/g, '\n\n').trim()
  if (unsafe(text) || /<\/?[a-z!][^>]*>/i.test(text) || files.some(file => unsafe(file.name))) return null
  return { text, files }
}

function participant(sender: string, project: Discussion) {
  if (sender === 'human') return ''
  const name = sender.replace(/^(?:human|peer|user):/i, '').trim()
  if (!/^[\p{L}][\p{L}\p{M}\p{N}_. -]{0,63}$/u.test(name) || unsafe(name)) return null
  if (/^(?:agent|assistant|bot|director|mcp|plugin|system|tool|worker|workstream|ws|claude|codex|omp)(?:$|[\d_. -])|[-_. ]bot$/i.test(name)) return null
  const key = name.toLowerCase()
  if (project.workstreams.some(ws => [ws.id, ws.name].some(label => label.toLowerCase() === key))) return null
  if (project.canvas.tiles.some(tile => tile.kind === 'agent' && tile.target_ref.toLowerCase() === key)) return null
  return `${name}: `
}

function addressedElsewhere(text: string, agent: Tile, project: Discussion) {
  const target = project.workstreams.find(ws => ws.id === agent.target_ref)
  const aliases = [agent.target_ref, target?.name].map(name => name?.toLowerCase())
  const lower = text.toLowerCase()
  let addressed = false
  for (const match of lower.matchAll(/(?:^|[^\w])(?:@|\b(?:ws|workstream):)([\w.-]*[\w-])/g)) {
    if (!aliases.includes(match[1])) return true
    addressed = true
  }
  for (const ws of project.workstreams) {
    for (const label of [ws.id, ws.name]) {
      if (!label || !lower.includes(label.toLowerCase())) continue
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (!new RegExp(`(?:^|[^\\w.-])${escaped}(?![\\w-]|\\.\\w)`, 'i').test(text)) continue
      if (ws !== target) return true
      addressed = true
    }
  }
  if (addressed) return false
  for (const match of text.matchAll(/(?:#|\bticket[: ]+)(\d+)\b/gi)) {
    const id = Number(match[1])
    if (target?.ticket_id !== id && !project.tickets.some(t => t.id === id && t.claimed_by === agent.target_ref)) return true
  }
  return false
}

export interface HandoffEvent {
  at: number
  action: string
  message: string
}

export function collectNotes(entries: LogEntry[], agent: Tile, project: Discussion,
  record?: (id: number, action: string, reason: string) => void): Candidate[] {
  if (agent.kind !== 'agent' || !agent.target_ref) return []
  const result: Candidate[] = []
  for (const note of entries) {
    const author = participant(note.author, project)
    if (author === null) {
      record?.(note.id, 'Skipped', 'Not a recognized participant')
      continue
    }
    const content = prepare(note.text.replace(/^(?:> [^\n]*\n)+\n/, ''))
    if (!content?.text) {
      record?.(note.id, 'Skipped', content ? 'No plain text' : 'Content filter')
      continue
    }
    if (addressedElsewhere(content.text, agent, project)) {
      record?.(note.id, 'Skipped', 'Addressed to another workstream')
      continue
    }
    const text = author + (note.blocker ? 'Blocker: ' : '') + content.text
    result.push({ id: String(note.id), reason: '', text: text.length > 2400 ? text.slice(0, 2399) + '…' : text, files: content.files })
  }
  return result
}
