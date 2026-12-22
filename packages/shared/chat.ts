import type { AgentEvent } from './index'

export function chatHeader(title: string, date: string, context: string[], images?: string[]) {
  return JSON.stringify({ type: 'CairnChat', version: 1, title, date, context, images }) + '\n'
}

export function chatLine(event: AgentEvent) {
  return JSON.stringify(event) + '\n'
}

export const chatExtension = '.chat.jsonl'
