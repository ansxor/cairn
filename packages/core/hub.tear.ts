import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, choice, expect, host, test, type Choice } from '@anomaly/tear/mbt'
import type {
  AgentMessage,
  Canvas,
  Page,
  Revision,
  Ticket,
  TicketComment,
  TicketStatus,
} from '../shared'
import { Hub } from './index'

type Conn = 0 | 1

type Act =
  | {
      op: 'writePage'
      conn: Conn
      slug: string
      title: string
      body: string
      author: string
    }
  | {
      op: 'createTicket'
      conn: Conn
      title: string
      body: string
      priority: number
      labels: string[]
    }
  | { op: 'claimTicket'; conn: Conn; id: number; worker: string }
  | { op: 'updateTicket'; conn: Conn; id: number; status: TicketStatus }
  | { op: 'addDep'; conn: Conn; id: number; dependsOn: number }
  | { op: 'removeDep'; conn: Conn; id: number; dependsOn: number }
  | { op: 'commentTicket'; conn: Conn; id: number; body: string }
  | {
      op: 'sendMessage'
      conn: Conn
      from: string
      to: string
      body: string
      kind: AgentMessage['kind']
    }
  | { op: 'ackMessage'; conn: Conn; id: number; target: string }
  | { op: 'inbox'; conn: Conn; target: string }
  | { op: 'restart' }

interface HostReply {
  ok: boolean
  op: string
  data?: unknown
  error?: string
}

interface PageView {
  id: number
  slug: string
  title: string
  kind: Page['kind']
  body: string
  rev: number
  pinned: number
}

interface RevisionView {
  id: number
  page_id: number
  rev: number
  author: string
  summary: string
  body: string
}

interface TicketView {
  id: number
  title: string
  body: string
  status: TicketStatus
  priority: number
  labels: string[]
  claimed_by: string | null
  checkout_id: string | null
  acceptance: string
  deps: number[]
}

interface MessageView {
  id: number
  from_ws: string
  to_target: string
  kind: AgentMessage['kind']
  body: string
  read: boolean
}

interface TimelineView {
  id: number
  kind: string
  actor: string
  ref_id: string
  summary: string
  payload_json: string
}

interface CanvasView {
  id: string
  name: string
  viewport: Canvas['viewport']
  tiles: Canvas['tiles']
  groups: Canvas['groups']
}

interface Snap {
  pages: PageView[]
  revisions: Record<string, RevisionView[]>
  tickets: TicketView[]
  ready: number[]
  messages: MessageView[]
  timeline: TimelineView[]
  stateTimeline: TimelineView[]
  canvas: CanvasView
}

interface State {
  seq: number
  claims: Record<string, string>
  edges: Record<string, boolean>
  sent: Record<string, { from: string; to: string; body: string; kind: AgentMessage['kind'] }>
  acked: Record<string, boolean>
  seenRevs: Record<string, number[]>
}

interface App {
  root: string
  hubs: [Hub, Hub]
}

const pageView = (page: Page): PageView => ({
  id: page.id,
  slug: page.slug,
  title: page.title,
  kind: page.kind,
  body: page.body,
  rev: page.rev,
  pinned: page.pinned,
})

const revisionView = (revision: Revision): RevisionView => ({
  id: revision.id,
  page_id: revision.page_id,
  rev: revision.rev,
  author: revision.author,
  summary: revision.summary,
  body: revision.body,
})

const ticketView = (ticket: Ticket): TicketView => ({
  id: ticket.id,
  title: ticket.title,
  body: ticket.body,
  status: ticket.status,
  priority: ticket.priority,
  labels: ticket.labels,
  claimed_by: ticket.claimed_by,
  checkout_id: ticket.checkout_id,
  acceptance: ticket.acceptance,
  deps: ticket.deps,
})

const messageView = (message: AgentMessage): MessageView => ({
  id: message.id,
  from_ws: message.from_ws,
  to_target: message.to_target,
  kind: message.kind,
  body: message.body,
  read: message.read_at !== null,
})

const timelineView = (event: {
  id: number
  kind: string
  actor: string
  ref_id: string
  summary: string
  payload_json: string
}): TimelineView => ({
  id: event.id,
  kind: event.kind,
  actor: event.actor,
  ref_id: event.ref_id,
  summary: event.summary,
  payload_json: event.payload_json,
})

const canvasView = (canvas: Canvas): CanvasView => ({
  id: canvas.id,
  name: canvas.name,
  viewport: canvas.viewport,
  tiles: canvas.tiles.map((tile) => ({ ...tile })),
  groups: canvas.groups.map((group) => ({ ...group })),
})

function applyAction(app: App, action: Act): unknown {
  const hub = app.hubs['conn' in action ? action.conn : 1]
  switch (action.op) {
    case 'writePage':
      return pageView(
        hub.writePage({
          slug: action.slug,
          title: action.title,
          body: action.body,
          author: action.author,
        }),
      )
    case 'createTicket':
      return ticketView(
        hub.createTicket({
          title: action.title,
          body: action.body,
          priority: action.priority,
          labels: action.labels,
        }),
      )
    case 'claimTicket':
      return ticketView(hub.claimTicket(action.id, action.worker))
    case 'updateTicket':
      return ticketView(hub.updateTicket(action.id, { status: action.status }))
    case 'addDep':
      hub.addDependency(action.id, action.dependsOn)
      return { id: action.id, dependsOn: action.dependsOn }
    case 'removeDep':
      hub.removeDependency(action.id, action.dependsOn)
      return { id: action.id, dependsOn: action.dependsOn }
    case 'commentTicket': {
      const comment: TicketComment = hub.commentTicket(action.id, action.body)
      return { id: comment.id, ticket_id: comment.ticket_id, author: comment.author, body: comment.body }
    }
    case 'sendMessage':
      return messageView(hub.sendMessage(action.from, action.to, action.body, action.kind))
    case 'ackMessage':
      hub.ack(action.id, action.target)
      return { id: action.id, target: action.target }
    case 'inbox':
      return hub.messages(action.target).map((message) => messageView(message))
    case 'restart': {
      for (const connection of app.hubs) connection.close()
      app.hubs = [new Hub(app.root), new Hub(app.root)]
      return { restarted: true }
    }
  }
}

const hub = host<App, Act, HostReply, Snap>({
  open: () => {
    const root = mkdtempSync(join(tmpdir(), 'cairn-tear-'))
    return { root, hubs: [new Hub(root), new Hub(root)] }
  },
  act: (app, action) => {
    try {
      return { ok: true, op: action.op, data: applyAction(app, action) }
    } catch (error) {
      return {
        ok: false,
        op: action.op,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  },
  observe: (app) => {
    const current = app.hubs[0]
    const revisions: Record<string, RevisionView[]> = {}
    const pages = current.pages()
    for (const page of pages) {
      revisions[page.slug] = current.revisions(page.slug).map((revision) => revisionView(revision))
    }
    const state = current.state()
    return {
      pages: pages.map((page) => pageView(page)),
      revisions,
      tickets: current.tickets().map((ticket) => ticketView(ticket)),
      ready: current.readyTickets().map((ticket) => ticket.id),
      messages: current.messages().map((message) => messageView(message)),
      timeline: current.timeline().map((event) => timelineView(event)),
      stateTimeline: state.timeline.map((event) => timelineView(event)),
      canvas: canvasView(state.canvas),
    }
  },
  close: (app) => {
    for (const connection of app.hubs) {
      try {
        connection.close()
      } catch {
        // already closed by a restart
      }
    }
    rmSync(app.root, { recursive: true, force: true })
  },
})

const ALLOWED_TIMELINE_KINDS = new Set([
  'commit',
  'page_edit',
  'ticket_change',
  'workstream',
  'artifact',
  'check',
])

function computeReady(tickets: readonly TicketView[]): number[] {
  const statusById = new Map<number, TicketStatus>(tickets.map((ticket) => [ticket.id, ticket.status]))
  return tickets
    .filter(
      (ticket) =>
        ticket.status === 'open' &&
        ticket.deps.every((dep) => {
          const status = statusById.get(dep)
          return status === 'done' || status === 'dropped'
        }),
    )
    .sort((a, b) => a.priority - b.priority || a.id - b.id)
    .map((ticket) => ticket.id)
}

function findCycle(tickets: readonly TicketView[]): number[] | null {
  const deps = new Map<number, readonly number[]>(tickets.map((ticket) => [ticket.id, ticket.deps]))
  const state = new Map<number, number>()
  const stack: number[] = []
  const visit = (id: number): number[] | null => {
    const mark = state.get(id) ?? 0
    if (mark === 1) return [...stack.slice(stack.indexOf(id)), id]
    if (mark === 2) return null
    state.set(id, 1)
    stack.push(id)
    for (const dep of deps.get(id) ?? []) {
      const cycle = visit(dep)
      if (cycle !== null) return cycle
    }
    stack.pop()
    state.set(id, 2)
    return null
  }
  for (const ticket of tickets) {
    const cycle = visit(ticket.id)
    if (cycle !== null) return cycle
  }
  return null
}

export default test<Act, State, { hub: typeof hub }>({
  id: 'core-hub-transactions',
  description:
    'Seeded concurrent rounds over two real SQLite Hub connections with restarts: monotone page revisions, single claims, acyclic dependency updates, message delivery and timeline consistency.',
  maxSteps: 22,
  concurrency: 2,
  hosts: { hub },
  state: () => ({
    seq: 0,
    claims: {},
    edges: {},
    sent: {},
    acked: {},
    seenRevs: {},
  }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.hub
    const state = w.state
    const conn: Conn = state.seq % 2 === 0 ? 0 : 1
    const choices: Choice<Act>[] = []
    const slugs = ['alpha', 'beta', 'guide']
    const slug = slugs[state.seq % slugs.length]!

    choices.push(
      choice<Act>(
        {
          op: 'writePage',
          conn,
          slug,
          title: `Page ${slug}`,
          body: `Body for ${slug} step ${state.seq} with [[beta]] notes`,
          author: state.seq % 2 === 0 ? 'human' : 'agent:w1',
        },
        4,
      ),
    )

    const tickets = snap.tickets
    choices.push(
      choice<Act>(
        {
          op: 'createTicket',
          conn,
          title: `Task ${state.seq}`,
          body: state.seq % 2 === 0 ? 'Plain task body' : 'Related to [[alpha]] and #1',
          priority: state.seq % 4,
          labels: state.seq % 3 === 0 ? ['ui'] : [],
        },
        3,
      ),
    )

    for (const readyId of snap.ready.slice(0, 2)) {
      choices.push(choice<Act>({ op: 'claimTicket', conn, id: readyId, worker: 'w1' }, 3))
      choices.push(choice<Act>({ op: 'claimTicket', conn, id: readyId, worker: 'w2' }, 3))
    }
    const blocked = tickets.find((ticket) => ticket.status === 'open' && !snap.ready.includes(ticket.id))
    if (blocked) {
      choices.push(choice<Act>({ op: 'claimTicket', conn, id: blocked.id, worker: 'w1' }, 1))
    }

    if (tickets.length >= 2) {
      const first = tickets[0]!
      const second = tickets[1]!
      choices.push(choice<Act>({ op: 'addDep', conn, id: first.id, dependsOn: second.id }, 2))
      choices.push(choice<Act>({ op: 'addDep', conn, id: second.id, dependsOn: first.id }, 2))
      if (tickets.length >= 3) {
        choices.push(choice<Act>({ op: 'addDep', conn, id: tickets[2]!.id, dependsOn: first.id }, 2))
        choices.push(choice<Act>({ op: 'addDep', conn, id: first.id, dependsOn: tickets[2]!.id }, 2))
      }
      const existingDep = tickets.slice(0, 3).find((ticket) => ticket.deps.length > 0)
      if (existingDep) {
        choices.push(
          choice<Act>(
            { op: 'removeDep', conn, id: existingDep.id, dependsOn: existingDep.deps[0]! },
            1,
          ),
        )
      }
    }

    if (tickets.length >= 1) {
      const first = tickets[0]!
      choices.push(choice<Act>({ op: 'updateTicket', conn, id: first.id, status: 'done' }, 2))
      choices.push(choice<Act>({ op: 'updateTicket', conn, id: first.id, status: 'review' }, 1))
      choices.push(
        choice<Act>(
          { op: 'commentTicket', conn, id: first.id, body: `Comment ${state.seq} sees [[beta]]` },
          2,
        ),
      )
    }

    const parties = ['w1', 'w2', 'human', '#general']
    const from = parties[state.seq % parties.length]!
    const to = parties[(state.seq + 1) % parties.length]!
    const kinds: readonly AgentMessage['kind'][] = ['msg', 'handoff', 'blocker', 'artifact']
    choices.push(
      choice<Act>(
        {
          op: 'sendMessage',
          conn,
          from,
          to,
          body: `Message ${state.seq}`,
          kind: kinds[state.seq % kinds.length]!,
        },
        3,
      ),
    )
    const unread = snap.messages.find((message) => !message.read)
    if (unread) {
      choices.push(
        choice<Act>({ op: 'ackMessage', conn, id: unread.id, target: unread.to_target }, 2),
      )
    }
    if (snap.messages.length > 0) {
      const target = snap.messages[snap.messages.length - 1]!.to_target
      choices.push(choice<Act>({ op: 'inbox', conn, target }, 1))
    }

    choices.push(choice<Act>({ op: 'restart' }, 1))
    return choices
  },
  act(w, action) {
    w.state.seq += 1
    w.hosts.hub.send(action)
  },
  reply(w, sent, rawReply) {
    const reply = rawReply as HostReply
    const action = sent.action
    if (!reply || typeof reply !== 'object') return
    if (!reply.ok) {
      if (
        action.op === 'writePage' ||
        action.op === 'createTicket' ||
        action.op === 'updateTicket' ||
        action.op === 'commentTicket' ||
        action.op === 'sendMessage' ||
        action.op === 'restart'
      ) {
        assert(false, 'unexpected-error', `${action.op} failed: ${reply.error ?? 'unknown'}`)
      }
      return
    }
    switch (action.op) {
      case 'writePage': {
        const page = reply.data as PageView
        assert(page !== undefined && page !== null, 'write-reply-page', 'writePage reply missing page')
        const seen = w.state.seenRevs[page.slug] ?? []
        assert(
          !seen.includes(page.rev),
          'revision-unique',
          `revision ${page.rev} returned twice for ${page.slug}`,
        )
        seen.push(page.rev)
        w.state.seenRevs[page.slug] = seen
        break
      }
      case 'claimTicket': {
        const ticket = reply.data as TicketView
        assert(ticket !== undefined && ticket !== null, 'claim-reply-ticket', 'claim reply missing ticket')
        assert(
          w.state.claims[String(ticket.id)] === undefined,
          'claimed-once',
          `ticket ${ticket.id} was claimed twice`,
        )
        assert(ticket.claimed_by === action.worker, 'claim-worker', `ticket ${ticket.id} claimed by ${String(ticket.claimed_by)}`)
        w.state.claims[String(ticket.id)] = action.worker
        break
      }
      case 'addDep':
        w.state.edges[`${action.id}->${action.dependsOn}`] = true
        break
      case 'removeDep':
        delete w.state.edges[`${action.id}->${action.dependsOn}`]
        break
      case 'sendMessage': {
        const message = reply.data as MessageView
        assert(message !== undefined && message !== null, 'send-reply-message', 'sendMessage reply missing message')
        w.state.sent[String(message.id)] = {
          from: action.from,
          to: action.to,
          body: action.body,
          kind: action.kind,
        }
        break
      }
      case 'ackMessage':
        w.state.acked[String(action.id)] = true
        break
      case 'inbox': {
        const list = reply.data as MessageView[]
        assert(Array.isArray(list), 'inbox-array', 'inbox reply must be an array')
        for (const message of list) {
          assert(
            message.to_target === action.target,
            'inbox-target',
            `inbox for ${action.target} returned message for ${message.to_target}`,
          )
        }
        break
      }
    }
  },
  check(w) {
    const snap = w.snapshots.hub
    const state = w.state

    expect(snap.pages.filter((page) => page.slug === 'home').length, 'home-page-count').toEqual(1)
    expect(snap.canvas.id, 'default-canvas-id').toEqual('default')
    assert(
      snap.canvas.tiles.some((tile) => tile.kind === 'page' && tile.target_ref === 'home'),
      'canvas-home-tile',
      'default canvas must include the home page tile',
    )

    for (const page of snap.pages) {
      const revisions = snap.revisions[page.slug] ?? []
      expect(revisions.length, 'revision-count').toEqual(page.rev)
      assert(page.rev >= 1, 'page-rev-positive', `${page.slug} rev must be positive`)
      for (let index = 0; index < revisions.length; index += 1) {
        const revision = revisions[index]!
        expect(revision.rev, 'revision-sequence').toEqual(index + 1)
        expect(revision.page_id, 'revision-page-id').toEqual(page.id)
        if (index > 0) {
          assert(
            revision.id > revisions[index - 1]!.id,
            'revision-id-increasing',
            `revision ids for ${page.slug} must increase`,
          )
        }
      }
      assert(
        revisions.length > 0 && revisions[revisions.length - 1]!.body === page.body,
        'revision-latest-body',
        `latest revision body for ${page.slug} must equal page body`,
      )
    }

    const ticketIds = new Set(snap.tickets.map((ticket) => ticket.id))
    for (const ticket of snap.tickets) {
      assert(ticket.deps.length <= ticketIds.size, 'deps-bounded', `ticket ${ticket.id} deps out of range`)
      for (let index = 0; index < ticket.deps.length; index += 1) {
        const dep = ticket.deps[index]!
        assert(dep !== ticket.id, 'dep-no-self', `ticket ${ticket.id} depends on itself`)
        assert(ticketIds.has(dep), 'dep-exists', `ticket ${ticket.id} depends on missing #${dep}`)
        if (index > 0) {
          assert(dep > ticket.deps[index - 1]!, 'deps-sorted-unique', `ticket ${ticket.id} deps must be sorted unique`)
        }
      }
      const recordedClaim = state.claims[String(ticket.id)]
      if (ticket.claimed_by !== null) {
        assert(
          recordedClaim === ticket.claimed_by,
          'claim-recorded',
          `ticket ${ticket.id} claimed_by ${ticket.claimed_by} missing from recorded claims`,
        )
      }
      if (recordedClaim !== undefined) {
        assert(
          ticket.claimed_by === recordedClaim,
          'claim-persisted',
          `ticket ${ticket.id} lost claimed_by ${recordedClaim}`,
        )
      }
      const expectedDeps = Object.keys(state.edges)
        .filter((edge) => edge.startsWith(`${ticket.id}->`))
        .map((edge) => Number(edge.split('->')[1]))
        .sort((a, b) => a - b)
      expect(ticket.deps, 'deps-match-state').toEqual(expectedDeps)
    }
    for (const claimedId of Object.keys(state.claims)) {
      assert(ticketIds.has(Number(claimedId)), 'claimed-ticket-exists', `claimed ticket #${claimedId} disappeared`)
    }
    for (const edge of Object.keys(state.edges)) {
      const [sourceText, depText] = edge.split('->')
      assert(
        ticketIds.has(Number(sourceText)),
        'edge-source-exists',
        `dependency source #${sourceText} disappeared`,
      )
      assert(
        ticketIds.has(Number(depText)),
        'edge-dep-exists',
        `dependency target #${depText} disappeared`,
      )
    }
    const cycle = findCycle(snap.tickets)
    assert(cycle === null, 'dependency-acyclic', `dependency cycle: ${cycle?.join(' -> ') ?? ''}`)
    expect(snap.ready, 'ready-derivation').toEqual(computeReady(snap.tickets))

    const messageIds = new Set<number>()
    for (const message of snap.messages) {
      assert(!messageIds.has(message.id), 'message-id-unique', `duplicate message id ${message.id}`)
      messageIds.add(message.id)
      const recorded = state.sent[String(message.id)]
      assert(recorded !== undefined, 'message-tracked', `message ${message.id} missing from sent ledger`)
      if (recorded) {
        expect(
          { from: message.from_ws, to: message.to_target, body: message.body, kind: message.kind },
          'message-fields',
        ).toEqual(recorded)
      }
      if (state.acked[String(message.id)]) {
        expect(message.read, 'message-acked').toEqual(true)
      } else {
        expect(message.read, 'message-unread').toEqual(false)
      }
    }
    for (const sentId of Object.keys(state.sent)) {
      assert(messageIds.has(Number(sentId)), 'message-delivered', `sent message ${sentId} was not delivered`)
    }
    for (const ackedId of Object.keys(state.acked)) {
      assert(messageIds.has(Number(ackedId)), 'acked-message-exists', `acked message ${ackedId} disappeared`)
    }

    const timeline = snap.timeline
    assert(timeline.length > 0, 'timeline-nonempty', 'timeline is empty')
    for (let index = 0; index < timeline.length; index += 1) {
      const event = timeline[index]!
      expect(event.id, 'timeline-contiguous-id').toEqual(timeline.length - index)
      if (index > 0) {
        assert(event.id < timeline[index - 1]!.id, 'timeline-id-desc', 'timeline ids must descend')
      }
      assert(ALLOWED_TIMELINE_KINDS.has(event.kind), 'timeline-kind', `unexpected timeline kind ${event.kind}`)
      assert(event.actor.length > 0, 'timeline-actor', 'timeline actor must be non-empty')
      assert(event.ref_id.length > 0, 'timeline-ref', 'timeline ref must be non-empty')
      let parsed: unknown
      try {
        parsed = JSON.parse(event.payload_json)
      } catch {
        parsed = null
      }
      assert(
        parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed),
        'timeline-payload-object',
        `timeline payload for event ${event.id} must be a JSON object`,
      )
    }
    expect(snap.stateTimeline, 'state-timeline-consistent').toEqual(timeline)

    for (const page of snap.pages) {
      const event = timeline.find(
        (candidate) => candidate.kind === 'page_edit' && candidate.ref_id === `[[${page.slug}]]`,
      )
      assert(event !== undefined, 'page-timeline-event', `page ${page.slug} has no page_edit event`)
      if (event) {
        const payload = JSON.parse(event.payload_json) as { slug?: string; rev?: number }
        expect(payload.slug, 'page-event-slug').toEqual(page.slug)
        expect(payload.rev, 'page-event-rev').toEqual(page.rev)
      }
    }
    for (const ticket of snap.tickets) {
      assert(
        timeline.some(
          (event) => event.kind === 'ticket_change' && event.ref_id === `#${ticket.id}`,
        ),
        'ticket-timeline-event',
        `ticket #${ticket.id} has no ticket_change event`,
      )
    }
  },
})
