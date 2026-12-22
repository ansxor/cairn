import type { AgentEvent, ArtifactEntry, Asset } from '../../../../packages/shared'
import { chatExtension, chatHeader, chatLine } from '../../../../packages/shared/chat'
import { api } from '../store'
import type { Call, Child } from './subagent'

export type ToolItem = { kind: 'tool'; key: string; calls: Call[] }
export type ApprovalItem = { kind: 'approval'; key: string; id: string; text: string; decision: boolean | null }
export type StreamItem =
  | { kind: 'assistant'; key: string; text: string }
  | { kind: 'user'; key: string; text: string; attachments: string; error?: string }
  | ToolItem
  | ApprovalItem
  | { kind: 'widget'; key: string; title: string; html: string }
  | { kind: 'question'; key: string; question: Extract<AgentEvent, { type: 'Question' }> }
  | { kind: 'finished'; key: string; child: Child }

interface Snapshot {
  title: string
  context: string[]
  items: StreamItem[]
  children: Child[]
  thread?: Child
  images: string[]
}

export function transcript({ title, context, items, children, thread, images }: Snapshot, date: string) {
  const lines = [chatHeader(title, date, context, thread ? images : undefined)]
  const emit = (event: AgentEvent) => lines.push(chatLine(event))
  function saveChild(child: Child) {
    const { entries, steps, started, ended, ...progress } = child
    emit(progress)
    for (const entry of entries) {
      if (entry.kind === 'tools') {
        for (const call of entry.calls) emit({ type: 'SubagentEntry', id: child.id, entry: call })
      } else emit({ type: 'SubagentEntry', id: child.id, entry: { type: 'message', role: entry.kind, text: entry.text } })
    }
  }
  if (thread) saveChild(thread)
  else {
    for (const item of items) {
      switch (item.kind) {
        case 'user':
          emit({ type: 'UserPrompt', id: item.key, text: item.text, attachments: item.attachments })
          if (item.error) emit({ type: 'PromptRejected', id: item.key, error: item.error })
          break
        case 'assistant': emit({ type: 'AssistantDelta', text: item.text }); break
        case 'tool': for (const call of item.calls) emit(call); break
        case 'widget': emit({ type: 'Widget', id: item.key, title: item.title, html: item.html }); break
        case 'approval': emit({ type: 'ApprovalRequest', id: item.id, text: `${item.decision === null ? 'Approval requested' : item.decision ? 'Approved' : 'Declined'}: ${item.text}` }); break
        case 'finished': saveChild(item.child); break
        case 'question': break
      }
    }
    for (const child of children) {
      if (!items.some(item => item.kind === 'finished' && item.child === child)) saveChild(child)
    }
  }
  return lines.join('')
}

export async function archiveTranscript(snapshot: Snapshot) {
  const date = new Date().toISOString()
  const name = `${snapshot.title.slice(0, 96).replace(/[\\/:*?"<>|\x00-\x1f]/g, '-')} ${date.replaceAll(':', '-')}${chatExtension}`
  const data = new FormData()
  data.set('file', new File([transcript(snapshot, date)], name, { type: 'text/plain' }))
  const entries = await api<ArtifactEntry[]>('/api/artifacts')
  const folder = entries.find(e => !e.asset && !e.parent_id && e.name === 'Transcripts')
    ?? await api<ArtifactEntry>('/api/artifacts', 'POST', { name: 'Transcripts', parent_id: null })
  const file = await api<Asset>('/api/assets', 'POST', data)
  await api(`/api/artifacts/${file.id}`, 'PATCH', { name, parent_id: folder.id })
}
