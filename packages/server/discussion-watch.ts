import { z } from 'zod'
import type { Hub } from '../core'
import type { AgentCommand, AgentEvent, Tile } from '../shared'
import { BatchWindow } from './reply-judge'
import { boardChannel, boardEntries, logSources, type DiscussionLog, type LogEntry } from '../shared/log'
import { collectNotes, unsafe, type HandoffEvent, type WatchState } from '../shared/discussion'
import { HandoffClassifier, type ReviewHistory } from './handoff'
import { classifyDiscussion } from './classify-discussion'
import type { WatcherModel } from './watcher-settings'

type Submit = (recipient: string, input: Extract<AgentCommand, { type: 'input' }>) => boolean

const command = z.object({
  source: z.string().min(1), channel: z.string(), agent: z.string().min(1), recipient: z.string().min(1),
  after: z.number().int().nonnegative(),
  entries: z.array(z.object({ id: z.number().int().positive(), at: z.number().optional(), author: z.string().max(128), text: z.string().max(100_000) })).max(50).optional(),
  rule: z.string().trim().max(4000).optional(),
  action: z.enum(['watch', 'recent', 'reject', 'approve', 'disconnect', 'retry']),
  draft: z.string().optional(), reason: z.string().trim().max(300).optional(),
  text: z.string().max(100_000).optional(), files: z.array(z.string()).optional(),
})

export class DiscussionWatches {
  private classifier: HandoffClassifier
  private readonly watches = new Map<string, Watch>()

  constructor(private readonly hub: Hub, private readonly notify: (source: string, agent: string) => void,
    private readonly submit: Submit, model: WatcherModel, private readonly session: (id: string) => readonly AgentEvent[]) {
    this.classifier = new HandoffClassifier(model)
  }

  configure(model: WatcherModel) {
    void this.classifier.close()
    this.classifier = new HandoffClassifier(model)
    for (const watch of this.watches.values()) watch.configure(this.classifier)
  }

  async handle(request: Request) {
    if (!request.headers.get('content-type')?.startsWith('application/json')) return Response.json({ error: 'Expected JSON' }, { status: 415 })
    const input = command.safeParse(await request.json().catch(() => null))
    if (!input.success) return Response.json({ error: 'Invalid connection' }, { status: 400 })
    const { source, channel, agent, recipient, action, after } = input.data
    const key = JSON.stringify([source, channel, agent, recipient])
    let watch = this.watches.get(key)
    if (action === 'disconnect') {
      watch?.close()
      this.watches.delete(key)
      return Response.json({})
    }
    if (!watch) {
      const { tiles } = this.hub.canvas()
      const from = tiles.find(t => logSources[t.kind] && t.id === source && t.target_ref === channel)
      const to = tiles.find(t => t.kind === 'agent' && t.id === agent && t.target_ref === recipient)
      if (!from || !to) return Response.json({ error: 'The connected cards changed.' }, { status: 409 })
      watch = new Watch(this.hub, this.classifier, from, to, after, () => this.notify(source, agent), () => this.session(recipient))
      this.watches.set(key, watch)
    }
    if (input.data.entries && !watch.receive(input.data.entries, action === 'recent')) {
      return Response.json({ error: 'Invalid log batch' }, { status: 400 })
    }
    if (input.data.rule !== undefined) watch.setRule(input.data.rule)
    if (action === 'recent') watch.recent()
    else if (action === 'retry') watch.retry()
    else if (action === 'reject' || action === 'approve') {
      const error = watch.finish(input.data, this.submit)
      if (error) return Response.json({ error }, { status: 409 })
    }
    watch.refresh()
    return Response.json(watch.state)
  }

  refresh() {
    if (!this.watches.size) return
    const { tiles } = this.hub.canvas()
    for (const [key, watch] of this.watches) {
      if (!watch.connected(tiles)) {
        watch.close()
        this.watches.delete(key)
      } else watch.refresh()
    }
  }

  async close() {
    for (const watch of this.watches.values()) watch.close()
    this.watches.clear()
    await this.classifier.close()
  }
}

class BoardLog implements DiscussionLog {
  constructor(private readonly hub: Hub, private readonly channel: string) {}

  latest() {
    return this.hub.db.query<{ id: number }, [string]>('SELECT id FROM agent_messages WHERE to_target = ? ORDER BY id DESC LIMIT 1').get(this.channel)?.id ?? 0
  }

  read(after: number, recent = false) {
    const messages = this.hub.messages(this.channel, recent ? 0 : after)
    return boardEntries(recent ? messages.slice(-20) : messages, this.channel, recent ? 0 : after)
  }
}

class PaneLog implements DiscussionLog {
  private pending: LogEntry[] = []
  private recent: LogEntry[] = []

  receive(entries: LogEntry[], recent: boolean, through: number) {
    if (entries.some((item, i) => i > 0 && entries[i - 1].id >= item.id)) return false
    if (recent) this.recent = entries.slice(-20)
    else {
      const cursor = Math.max(through, this.latest())
      for (const entry of entries) if (entry.id > cursor) this.pending.push(entry)
    }
    return true
  }

  latest() { return this.pending.at(-1)?.id ?? 0 }
  read(after: number, recent = false) {
    return recent ? this.recent : this.pending.filter(entry => entry.id > after)
  }
  advance(through: number) {
    this.pending = this.pending.filter(entry => entry.id > through)
    this.recent = []
  }
}

class Watch {
  readonly state: WatchState
  private readonly log: BoardLog | PaneLog
  private readonly controller = new AbortController()
  private attemptedThrough = 0
  private context: string[] = []
  private readonly rejected: ReviewHistory['rejected'] = []
  private feedbackVersion = 0
  private recentRequested = false
  private rule = ''
  private window = new BatchWindow()
  private timer?: NodeJS.Timeout

  constructor(private readonly hub: Hub, private classifier: HandoffClassifier,
    private readonly source: Tile, private readonly agent: Tile, after: number, private readonly notify: () => void,
    private readonly session: () => readonly AgentEvent[]) {
    this.log = logSources[source.kind] === 'pane' ? new PaneLog() : new BoardLog(hub, boardChannel(source.target_ref))
    this.state = { after, through: after, status: 'idle', error: '', drafts: [], events: [],
      judge: { reply: 0, wait: 0, failures: 0, streak: 0, tokens: 0, cost: 0, last: '' } }
  }

  setRule(rule: string) {
    if (this.rule === rule) return
    this.rule = rule
    this.feedbackVersion++
    this.record('Rule', rule || 'Using project instructions')
  }

  receive(entries: LogEntry[], recent: boolean) {
    return this.log instanceof PaneLog && this.log.receive(entries, recent, this.state.through)
  }

  configure(classifier: HandoffClassifier) {
    this.classifier = classifier
    this.record('Model changed', classifier.settings.model)
    if (this.state.status === 'failed') this.retry()
    else {
      this.window = new BatchWindow()
      this.refresh()
      this.notify()
    }
  }

  connected(tiles: Tile[]) {
    return [this.source, this.agent].every(card => tiles.some(t => t.id === card.id && t.kind === card.kind && t.target_ref === card.target_ref))
  }

  private record = (action: string, message: string) => {
    const events: HandoffEvent[] = this.state.events
    events.push({ at: Date.now(), action, message })
    if (events.length > 200) events.shift()
  }

  refresh() {
    const { status, through } = this.state
    if (status === 'running' || this.controller.signal.aborted) return
    const latest = this.log.latest()
    if (latest <= Math.max(through, this.attemptedThrough)) return
    const delay = this.window.delay(latest, Date.now(), this.classifier.settings.judge)
    if (!delay) return void this.run(false)
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.refresh(), delay)
    if (status !== 'batching') {
      this.state.status = 'batching'
      this.notify()
    }
  }

  recent() {
    if (!this.state.drafts.length && this.state.status !== 'running') void this.run(true)
  }

  retry() {
    if (this.state.status === 'failed') void this.run(this.recentRequested)
  }

  private async run(recent: boolean): Promise<void> {
    clearTimeout(this.timer)
    this.window = new BatchWindow()
    this.recentRequested = recent
    const { signal } = this.controller
    const classifier = this.classifier
    this.state.status = 'running'
    this.state.error = ''
    try {
      const messages = this.log.read(this.state.through, recent)
      const through = Math.max(this.state.through, messages.at(-1)?.id ?? 0)
      this.attemptedThrough = through
      const project = { canvas: this.hub.canvas(), tickets: this.hub.tickets(), workstreams: this.hub.workstreams() }
      if (recent) this.record('Checking', `${messages.length} recent messages`)
      const notes = collectNotes(messages, this.agent, project, (id, action, reason) => this.record(action, `Note ${id} · ${reason}`))
      const work = project.workstreams.find(ws => ws.id === this.agent.target_ref)
      const issue = project.tickets.find(t => t.id === work?.ticket_id)
      const target = [work?.name || this.agent.target_ref, issue && `#${issue.id}: ${issue.title}`].filter(Boolean).join(', ')
      const version = this.feedbackVersion
      const history = { rejected: this.rejected, pending: this.state.drafts.slice(-6).map(item => item.text.slice(0, 240)) }
      const chat = {
        source: this.log instanceof BoardLog ? boardChannel(this.source.target_ref) : `QCS ${this.source.target_ref.split('/').at(-1)}`,
        instructions: this.rule, events: this.session(),
        timing: new Map(messages.map(note => [String(note.id), { at: note.at, addressed: /(?:^|\s)(?:@|ws:|workstream:)/i.test(note.text) }])),
      }
      const result = classifyDiscussion(classifier, notes, target, recent ? [] : this.context, history, signal, this.record, chat, this.state.judge)
      this.notify()
      const { drafts, context } = await result
      if (signal.aborted) return
      if (classifier !== this.classifier) return this.run(recent)
      if (version !== this.feedbackVersion) {
        this.record('Rechecking', 'New feedback arrived during classification')
        return this.run(recent)
      }
      this.state.through = through
      if (this.log instanceof PaneLog) this.log.advance(through)
      this.context = context
      this.state.drafts.push(...drafts)
      if (drafts.length) this.record('Grouped', `${drafts.length} ${drafts.length === 1 ? 'item' : 'items'} for review`)
      if (!this.state.drafts.length) this.state.after = through
      this.state.status = 'idle'
    } catch (error) {
      if (signal.aborted) return
      if (classifier !== this.classifier) return this.run(recent)
      this.state.status = 'failed'
      this.state.error = error instanceof Error ? error.message : 'Classification failed.'
      this.record('Error', this.state.error)
    }
    this.notify()
    this.refresh()
  }

  finish(input: z.infer<typeof command>, submit: Submit) {
    const index = this.state.drafts.findIndex(item => item.id === input.draft)
    if (index < 0) return 'This handoff is no longer pending.'
    const item = this.state.drafts[index]
    if (input.action === 'approve') {
      const text = input.text ?? item.text
      if (!text.trim()) return 'Enter a message before approving.'
      const ids = new Set(input.files)
      const files = new Map(item.files.filter(file => ids.has(file.id)).map(file => [file.id, file]))
      if (files.size !== ids.size) return 'The selected attachments changed. Review again.'
      const attachments = Array.from(files.values(), file =>
        `${file.image ? '!' : ''}[${file.name.replace(/[\[\]\\\n]/g, '_')}](art://${file.id})`).join('\n')
      if (!submit(this.agent.target_ref, { type: 'input', text, assets: [...ids], turn: { id: crypto.randomUUID(), attachments } })) {
        return 'Could not submit to the agent. Your draft is still pending.'
      }
      this.record('Submitted', `To ${this.agent.target_ref}`)
    } else {
      const reason = input.reason || 'Not relevant to this agent'
      if (unsafe(reason)) return 'Please leave private information out of the rejection reason.'
      this.rejected.push({ draft: item.text.slice(0, 320), reason })
      if (this.rejected.length > 6) this.rejected.shift()
      this.feedbackVersion++
      this.record('Rejected', reason)
    }
    this.state.drafts.splice(index, 1)
    if (!this.state.drafts.length) this.state.after = this.state.through
    this.notify()
  }

  close() {
    clearTimeout(this.timer)
    this.controller.abort()
  }
}
