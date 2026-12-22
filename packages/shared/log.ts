import type { AgentMessage, Tile } from './index'

export interface LogEntry {
  id: number
  author: string
  text: string
  blocker?: boolean
  at?: number
}

export interface DiscussionLog {
  latest(): number
  read(after: number, recent?: boolean): LogEntry[]
}

export const logSources: Partial<Record<Tile['kind'], 'project' | 'pane'>> = {
  board: 'project',
  qcs: 'pane',
}

export function boardEntries(messages: AgentMessage[], channel: string, after: number): LogEntry[] {
  const result: LogEntry[] = []
  for (const note of messages) {
    if (note.id <= after || note.to_target !== channel) continue
    result.push({ id: note.id, at: note.ts, author: note.from_ws, text: note.body, blocker: note.kind === 'blocker' })
  }
  return result
}

export function boardChannel(ref: string) {
  return '#' + (ref.replace(/^#+/, '').trim() || 'general')
}
