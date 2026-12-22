import { createHash } from 'node:crypto'
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Hub } from '../core'
import type { AgentEvent, Asset, Workstream } from '../shared'
import { chatExtension, chatHeader, chatLine } from '../shared/chat'
import { assetPath } from '../wiki'

export class Transcript {
  readonly id: string
  readonly historyBytes: number
  private readonly hash = createHash('sha256')
  private readonly parts: string[] = []
  private readonly replies: string[] = []
  private readonly children = new Set<string>()
  private model = ''
  private asset?: Asset
  private timer?: NodeJS.Timeout
  private pending: Promise<void> = Promise.resolve()

  constructor(private readonly hub: Hub, private readonly stream: Workstream,
    private readonly changed: (id: string, sha256: string) => void, previous?: string) {
    const asset = previous && hub.asset(previous)
    this.id = previous ?? crypto.randomUUID().replaceAll('-', '')
    this.historyBytes = 0
    if (!asset) return
    if (!asset.transcript || asset.created_by !== stream.id) throw new Error('Transcript does not belong to this workstream.')
    const file = Bun.file(assetPath(hub, asset))
    if (!file.size) throw new Error('Saved transcript file is missing.')
    this.asset = asset
    this.historyBytes = file.size
    this.pending = this.rehash(file)
  }

  private async rehash(file: Blob) {
    for await (const chunk of file.stream()) this.hash.update(chunk)
  }

  private start() {
    if (!this.asset) {
      const { name, id, branch, ticket_id } = this.stream
      const title = ticket_id ? `#${ticket_id} · ${name}` : name
      const date = new Date().toISOString()
      this.parts.push(chatHeader(title, date, [branch, this.model].filter(Boolean)))
      this.asset = {
        id: this.id, sha256: '', filename: `${id} ${date.replaceAll(':', '-')}${chatExtension}`, mime: 'text/plain',
        width: null, height: null, created_by: id, created_at: Date.now(), transcript: true,
      }
    }
  }

  private finishReply() {
    if (!this.replies.length) return
    this.parts.push(chatLine({ type: 'AssistantDelta', text: this.replies.join('') }))
    this.replies.length = 0
  }

  record(event: AgentEvent) {
    switch (event.type) {
      case 'AgentState': this.model = event.model?.id ?? this.model; return
      case 'AssistantDelta':
        if (!event.text) return
        this.start()
        this.replies.push(event.text)
        this.timer ??= setTimeout(() => this.flush(), 750)
        return
      case 'StatusChange':
        if (event.status !== 'working') void this.flush()
        return
      case 'Subagent':
        if (event.status === 'running' || event.status === 'pending') {
          if (this.children.has(event.id)) return
          this.children.add(event.id)
        } else this.children.delete(event.id)
        break
      case 'ToolCall':
        if (!event.done && !event.input) return
        break
      case 'UserPrompt': case 'PromptRejected': case 'Widget': case 'ApprovalRequest': case 'SubagentEntry': break
      default: return
    }
    this.start()
    this.finishReply()
    this.parts.push(chatLine(event))
    void this.flush()
  }

  flush() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.finishReply()
    if (!this.parts.length || !this.asset) return this.pending
    const text = this.parts.join('')
    this.parts.length = 0
    const asset = this.asset
    this.pending = this.pending.then(async () => {
      const file = assetPath(this.hub, asset)
      const first = !asset.sha256
      if (first) await mkdir(dirname(file), { recursive: true })
      await appendFile(file, text, { mode: 0o600 })
      this.hash.update(text)
      asset.sha256 = this.hash.copy().digest('hex')
      if (first) {
        const folder = this.hub.db.query<{ id: string }, []>("SELECT id FROM artifacts WHERE name = 'Transcripts' AND parent_id IS NULL AND asset_id IS NULL").get()
          ?? this.hub.createFolder('Transcripts', null)
        this.hub.saveAsset(asset)
        this.hub.moveArtifact(asset.id, asset.filename, folder.id)
        this.hub.indexArtifactText(asset.id, text)
      } else {
        this.hub.appendTranscript(asset.id, asset.sha256, text)
      }
      this.changed(asset.id, asset.sha256)
    }).catch(error => console.error('Could not update transcript', this.stream.id, error))
    return this.pending
  }
}
