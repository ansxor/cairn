import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import type { Asset, CanvasGroup, Ticket, Workstream } from '../shared'
import {
  DependencyCycle,
  Hub,
  HubService,
  InvalidInput,
  MessageNotFound,
  MessageTargetMismatch,
  PageRevisionConflict,
  TicketNotReady,
  hubLayer,
} from './index'
import { MIGRATIONS } from './schema'

const roots: string[] = []
const hubs: Hub[] = []

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'cairn-core-'))
  roots.push(root)
  return root
}

function openHub(root = tempRoot()): Hub {
  const hub = new Hub(root)
  hubs.push(hub)
  return hub
}

function errorTag(error: unknown): string | undefined {
  if (error && typeof error === 'object' && '_tag' in error && typeof error._tag === 'string') {
    return error._tag
  }
  return undefined
}

afterEach(() => {
  for (const hub of hubs.splice(0)) {
    try {
      hub.close()
    } catch {
      // already closed by the test
    }
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('Hub fresh init and schema', () => {
  test('creates WAL database, FTS5 tables, welcome page and default canvas tiles', () => {
    const hub = openHub()
    expect(existsSync(join(hub.root, '.cairn', 'cairn.db'))).toBe(true)

    const journal = hub.db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get()
    expect(journal?.journal_mode).toBe('wal')
    const version = hub.db.query<{ user_version: number }, []>('PRAGMA user_version').get()
    expect(version?.user_version).toBeGreaterThanOrEqual(3)

    const names = hub.db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
      .all()
      .map((row) => row.name)
    for (const expected of [
      'pages',
      'page_revisions',
      'assets',
      'artifacts',
      'tickets',
      'ticket_deps',
      'ticket_comments',
      'workstreams',
      'agent_messages',
      'timeline_events',
      'canvases',
      'tiles',
      'canvas_groups',
      'backlinks',
      'search_fts',
    ]) {
      expect(names).toContain(expected)
    }

    const state = hub.state()
    expect(state.canvas.id).toBe('default')
    expect(state.canvas.viewport).toEqual({ x: 0, y: 0, zoom: 1 })
    expect(state.canvas.groups).toEqual([])
    const kinds = state.canvas.tiles.map((tile) => tile.kind)
    expect(kinds).toContain('page')
    expect(kinds).toContain('ticket_board')
    expect(kinds).toContain('timeline')
    expect(kinds).toContain('board')
    expect(state.canvas.tiles.some((tile) => tile.kind === 'page' && tile.target_ref === 'home')).toBe(true)

    const home = state.pages.find((page) => page.slug === 'home')
    expect(home?.pinned).toBe(1)
    expect(home?.rev).toBe(1)
    expect(state.tickets).toEqual([])
    expect(state.workstreams).toEqual([])
    expect(state.messages).toEqual([])
    expect(state.timeline.some((event) => event.kind === 'page_edit' && event.ref_id === '[[home]]')).toBe(true)
  })

  test('reopening an existing hub does not reseed or reset data', () => {
    const root = tempRoot()
    const first = openHub(root)
    first.writePage({ slug: 'notes', body: 'persisted' })
    first.close()

    const second = openHub(root)
    expect(second.page('notes')?.body).toBe('persisted')
    expect(second.pages().filter((page) => page.slug === 'home').length).toBe(1)
    expect(second.canvas().tiles.length).toBe(4)
  })

  test('upgrades version-2 databases in place and preserves existing canvas data', () => {
    const root = tempRoot()
    mkdirSync(join(root, '.cairn'), { recursive: true })
    const db = new Database(join(root, '.cairn', 'cairn.db'), { create: true })
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 2)) db.run(migration.sql)
    db.run('PRAGMA user_version = 2')
    db.run('INSERT INTO canvases(id, name) VALUES(?, ?)', ['default', 'default'])
    db.run(
      `INSERT INTO tiles(id, canvas_id, kind, target_ref, x, y, w, h, z_index, minimized)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['tile-old', 'default', 'page', 'home', 10, 20, 320, 240, 2, 0],
    )
    db.close()

    const hub = openHub(root)
    expect(hub.canvas().tiles.map((tile) => tile.id)).toEqual(['tile-old'])
    expect(hub.canvas().groups).toEqual([])
    const group: CanvasGroup = {
      id: 'group-upgraded',
      canvas_id: 'default',
      title: 'Upgraded',
      color: 'warn',
      x: 0,
      y: 0,
      w: 400,
      h: 300,
    }
    expect(hub.saveGroup(group)).toEqual(group)
    expect(hub.canvas().groups).toEqual([group])
  })
})

test('status edits cannot bypass blockers, and reopening releases the previous checkout', () => {
  const hub = openHub()
  const blocker = hub.createTicket({ title: 'First' })
  const task = hub.createTicket({ title: 'Next', deps: [blocker.id] })
  expect(() => hub.updateTicket(task.id, { status: 'claimed' }, 'second')).toThrow(TicketNotReady)
  hub.updateTicket(blocker.id, { status: 'done' })
  hub.claimTicket(task.id, 'first', 'ws-1')
  expect(hub.updateTicket(task.id, { status: 'open' })).toMatchObject({ claimed_by: null, checkout_id: null })
  expect(hub.claimTicket(task.id, 'second').claimed_by).toBe('second')
})

describe('pages and revisions', () => {
  test('writePage bumps revisions monotonically and preserves bodies', () => {
    const hub = openHub()
    const first = hub.writePage({ slug: 'design/audio', body: 'one', author: 'agent:a', summary: 'start' })
    expect(first.rev).toBe(1)
    expect(first.title).toBe('Audio')
    expect(first.kind).toBe('markdown')

    const second = hub.writePage({
      slug: 'design/audio',
      title: 'Audio Design',
      body: 'two',
      kind: 'diagram',
      pinned: 1,
      expected_rev: 1,
      author: 'human',
      summary: 'revise',
    })
    expect(second.rev).toBe(2)
    expect(second.title).toBe('Audio Design')
    expect(second.kind).toBe('diagram')
    expect(second.pinned).toBe(1)
    expect(second.id).toBe(first.id)

    const revisions = hub.revisions('design/audio')
    expect(revisions.map((revision) => revision.rev)).toEqual([1, 2])
    expect(revisions.map((revision) => revision.body)).toEqual(['one', 'two'])
    expect(revisions.map((revision) => revision.author)).toEqual(['agent:a', 'human'])
    expect(revisions.map((revision) => revision.summary)).toEqual(['start', 'revise'])
    expect(revisions[1]!.id).toBeGreaterThan(revisions[0]!.id)
    expect(hub.revisions('missing')).toEqual([])
    expect(hub.page('missing')).toBeNull()
  })

  test('expected_rev rejects stale writes and allows optimistic creation at zero', () => {
    const hub = openHub()
    let thrown: unknown
    try {
      hub.writePage({ slug: 'draft', body: 'created', expected_rev: 0 })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeUndefined()
    expect(hub.page('draft')?.rev).toBe(1)

    try {
      hub.writePage({ slug: 'draft', body: 'conflict', expected_rev: 0 })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(PageRevisionConflict)
    expect(errorTag(thrown)).toBe('PageRevisionConflict')
    expect((thrown as Error).message).toContain('expected 0')
    expect(hub.page('draft')?.body).toBe('created')

    try {
      hub.writePage({ slug: 'brand-new', body: 'nope', expected_rev: 3 })
    } catch (error) {
      thrown = error
    }
    expect(errorTag(thrown)).toBe('PageRevisionConflict')
    expect(hub.page('brand-new')).toBeNull()
  })
})

describe('backlinks index', () => {
  test('tracks pages, tickets and comments and removes stale links on update', () => {
    const hub = openHub()
    hub.writePage({ slug: 'arch', title: 'Architecture', body: 'Core design' })
    hub.writePage({
      slug: 'index',
      title: 'Project Index',
      body: 'See [[arch]], #1, @ws-parser, art://asset01 and commit:a1b2c3',
    })
    const ticket = hub.createTicket({ title: 'Link ticket', body: 'Relates to [[arch]] and [[index]]' })
    const comment = hub.commentTicket(ticket.id, 'Also [[arch]]', 'agent:w1')

    const backlinks = hub.backlinks('[[arch]]')
    expect(backlinks.length).toBe(3)
    expect(backlinks.some((link) => link.ref === '[[index]]' && link.title === 'Project Index')).toBe(true)
    expect(backlinks.some((link) => link.ref === '#1' && link.title === 'Link ticket')).toBe(true)
    expect(
      backlinks.some((link) => link.ref === `#${comment.ticket_id}` && link.title.includes('Comment')),
    ).toBe(true)
    expect(hub.backlinks('arch')).toEqual(backlinks)
    expect(hub.backlinks('#1')).toEqual([{ ref: '[[index]]', title: 'Project Index' }])
    expect(hub.backlinks('@ws-parser')).toEqual([{ ref: '[[index]]', title: 'Project Index' }])
    expect(hub.backlinks('art://asset01')).toEqual([{ ref: '[[index]]', title: 'Project Index' }])
    expect(hub.backlinks('commit:a1b2c3')).toEqual([{ ref: '[[index]]', title: 'Project Index' }])

    hub.updateTicket(ticket.id, { body: 'No links now' })
    expect(hub.backlinks('[[arch]]').length).toBe(2)
    expect(hub.backlinks('[[arch]]').some((link) => link.title === 'Link ticket')).toBe(false)

    hub.writePage({ slug: 'index', body: 'Index without references' })
    expect(hub.backlinks('[[arch]]').length).toBe(1)

    hub.updateTicket(ticket.id, { title: 'Renamed ticket', body: 'Links [[arch]] again' })
    expect(hub.backlinks('[[arch]]').some((link) => link.ref === '#1' && link.title === 'Renamed ticket')).toBe(true)
    expect(hub.backlinks('[[arch]]').length).toBe(2)
  })
})

describe('tickets DAG and claims', () => {
  test('readyTickets respects dependencies and claims require readiness', () => {
    const hub = openHub()
    const a = hub.createTicket({ title: 'A', priority: 2 }, 'human')
    const b = hub.createTicket({ title: 'B', priority: 1, deps: [a.id] })
    expect(b.deps).toEqual([a.id])
    expect(hub.readyTickets().map((ticket) => ticket.id)).toEqual([a.id])
    expect(hub.tickets().map((ticket) => ticket.id)).toEqual([a.id, b.id])

    let thrown: unknown
    try {
      hub.claimTicket(b.id, 'worker-1')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(TicketNotReady)
    expect(errorTag(thrown)).toBe('TicketNotReady')
    expect((thrown as TicketNotReady).blockedBy).toEqual([a.id])

    const claimed = hub.claimTicket(a.id, 'worker-1', 'ws-a')
    expect(claimed.status).toBe('claimed')
    expect(claimed.claimed_by).toBe('worker-1')
    expect(claimed.checkout_id).toBe('ws-a')
    expect(hub.readyTickets()).toEqual([])

    try {
      hub.claimTicket(a.id, 'worker-2')
    } catch (error) {
      thrown = error
    }
    expect(errorTag(thrown)).toBe('TicketNotReady')

    hub.updateTicket(a.id, { status: 'done' }, 'worker-1')
    expect(hub.readyTickets().map((ticket) => ticket.id)).toEqual([b.id])
    const claimedB = hub.claimTicket(b.id, 'worker-2')
    expect(claimedB.claimed_by).toBe('worker-2')
    hub.updateTicket(b.id, { status: 'dropped' })

    const c = hub.createTicket({ title: 'C', deps: [a.id, b.id] })
    expect(c.deps).toEqual([a.id, b.id])
    expect(hub.readyTickets().map((ticket) => ticket.id)).toEqual([c.id])
    hub.removeDependency(c.id, b.id)
    expect(hub.ticket(c.id)?.deps).toEqual([a.id])

    try {
      hub.ticket(999)
      thrown = undefined
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeUndefined()
    expect(hub.ticket(999)).toBeNull()
  })

  test('dependency cycles are rejected for self, 2-node and 3-node edges', () => {
    const hub = openHub()
    const a = hub.createTicket({ title: 'A' })
    const b = hub.createTicket({ title: 'B' })
    const c = hub.createTicket({ title: 'C' })
    hub.addDependency(a.id, b.id)
    hub.addDependency(b.id, c.id)

    const reject = (fn: () => void): unknown => {
      try {
        fn()
        return undefined
      } catch (error) {
        return error
      }
    }

    const selfError = reject(() => hub.addDependency(a.id, a.id))
    expect(errorTag(selfError)).toBe('DependencyCycle')
    const twoError = reject(() => hub.addDependency(b.id, a.id))
    expect(twoError).toBeInstanceOf(DependencyCycle)
    const threeError = reject(() => hub.addDependency(c.id, a.id))
    expect(errorTag(threeError)).toBe('DependencyCycle')

    expect(hub.ticket(a.id)?.deps).toEqual([b.id])
    expect(hub.ticket(b.id)?.deps).toEqual([c.id])
    expect(hub.ticket(c.id)?.deps).toEqual([])

    const missing = reject(() => hub.addDependency(a.id, 999))
    expect(errorTag(missing)).toBe('TicketNotFound')
    const missingRemove = reject(() => hub.removeDependency(a.id, 999))
    expect(errorTag(missingRemove)).toBe('TicketNotFound')
    const missingTicket = reject(() => hub.updateTicket(999, { status: 'done' }))
    expect(errorTag(missingTicket)).toBe('TicketNotFound')
    const missingComment = reject(() => hub.commentTicket(999, 'hi'))
    expect(errorTag(missingComment)).toBe('TicketNotFound')
  })

  test('updateTicket and commentTicket persist fields and comments', () => {
    const hub = openHub()
    const ticket = hub.createTicket({
      title: 'Initial',
      body: 'body',
      priority: 3,
      labels: ['ui'],
      acceptance: 'passes tests',
    })
    const updated = hub.updateTicket(
      ticket.id,
      {
        title: 'Updated',
        body: 'new body',
        priority: 0,
        labels: ['api', 'urgent'],
        acceptance: 'ships',
        status: 'review',
      },
      'agent:w1',
    )
    expect(updated.title).toBe('Updated')
    expect(updated.body).toBe('new body')
    expect(updated.priority).toBe(0)
    expect(updated.labels).toEqual(['api', 'urgent'])
    expect(updated.acceptance).toBe('ships')
    expect(updated.status).toBe('review')
    expect(updated.updated_at).toBeGreaterThanOrEqual(ticket.updated_at)

    const first = hub.commentTicket(ticket.id, 'first comment', 'agent:w1')
    const second = hub.commentTicket(ticket.id, 'second comment')
    expect(first.ticket_id).toBe(ticket.id)
    expect(first.author).toBe('agent:w1')
    expect(second.author).toBe('human')
    expect(hub.comments(ticket.id).map((comment) => comment.body)).toEqual(['first comment', 'second comment'])
    expect(hub.comments(999)).toEqual([])

    const summaries = hub.timeline().filter((event) => event.ref_id === `#${ticket.id}`).map((event) => event.kind)
    expect(summaries.every((kind) => kind === 'ticket_change')).toBe(true)
  })
})

describe('artifact catalog', () => {
  test('upgrades existing assets and disambiguates uploads without changing CAS metadata', () => {
    const root = tempRoot()
    mkdirSync(join(root, '.cairn'))
    const db = new Database(join(root, '.cairn', 'cairn.db'), { create: true })
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 3)) db.run(migration.sql)
    db.run('PRAGMA user_version = 3')
    db.run(`INSERT INTO assets(id, sha256, filename, mime, created_by, created_at) VALUES
      ('one', x'01', '/old/report.pdf', 'application/pdf', 'human', 1),
      ('two', x'02', 'report (2).pdf', 'application/pdf', 'human', 2),
      ('three', x'03', 'report.pdf', 'application/pdf', 'human', 3)`)
    db.close()

    const hub = openHub(root)
    const previous = hub.asset('three')!
    hub.saveAsset({ ...previous, id: 'four', sha256: '04' })
    expect(Object.fromEntries(hub.artifacts().map((entry) => [entry.id, entry.name]))).toEqual({
      one: 'report.pdf', two: 'report (2).pdf', three: 'report (3).pdf', four: 'report (4).pdf',
    })
    expect(hub.artifacts().every((entry) => entry.parent_id === null)).toBe(true)
    expect(hub.asset('one')?.filename).toBe('/old/report.pdf')
    expect(hub.asset('four')?.filename).toBe('report.pdf')
    expect(hub.search('application/pdf').map((hit) => hit.ref).sort()).toEqual([
      'art://four', 'art://one', 'art://three', 'art://two',
    ])
  })

  test('guards the hierarchy and keeps text, references and storage metadata across moves and restarts', () => {
    const hub = openHub()
    const file = hub.saveAsset({
      id: 'transcript-1', filename: 'original.txt', mime: 'text/plain', sha256: 'aa',
      created_by: 'human', created_at: 100, width: null, height: null,
    })
    hub.indexArtifactText(file.id, `needle ${'é '.repeat(45000)}beyondlimit`)
    const parent = hub.createFolder('Archive', null)
    const child = hub.createFolder('Sessions', parent.id)
    const deep = hub.createFolder('Past', child.id)
    for (const name of ['', ' ', '.', '..', '/tmp', 'a/b', 'a\\b', 'bad\u0000name', 'archive', 'original.txt']) {
      expect(() => hub.createFolder(name, null)).toThrow(InvalidInput)
    }
    expect(() => hub.createFolder('Missing', 'missing')).toThrow(InvalidInput)
    expect(() => hub.createFolder('Nested', file.id)).toThrow(InvalidInput)
    expect(() => hub.moveArtifact(parent.id, parent.name, parent.id)).toThrow(InvalidInput)
    expect(() => hub.moveArtifact(parent.id, parent.name, deep.id)).toThrow(InvalidInput)
    expect(() => hub.moveArtifact(file.id, 'Past', child.id)).toThrow(InvalidInput)
    expect(() => hub.moveArtifact(file.id, 'Copy', file.id)).toThrow(InvalidInput)
    expect(() => hub.removeFolder(file.id)).toThrow(InvalidInput)
    expect(() => hub.removeFolder(parent.id)).toThrow(InvalidInput)
    expect(hub.artifacts()).toContainEqual(parent)
    const moved = hub.moveArtifact(file.id, 'Minutes.txt', deep.id)
    expect(moved.asset).toEqual(file)
    expect(() => hub.removeFolder(deep.id)).toThrow(InvalidInput)
    hub.saveAsset(file)
    hub.close()

    const reopened = openHub(hub.root)
    expect(reopened.artifacts()).toContainEqual(moved)
    expect(reopened.search('needle')).toMatchObject([{ kind: 'artifact', title: 'Minutes.txt', ref: 'art://transcript-1' }])
    expect(reopened.search('art://transcript-1')[0]?.title).toBe('Minutes.txt')
    expect(reopened.search('original.txt')).toEqual([])
    expect(reopened.search('beyondlimit')).toEqual([])
    reopened.moveArtifact(file.id, 'Minutes.txt', null)
    reopened.removeFolder(deep.id)
    expect(reopened.artifacts()).not.toContainEqual(deep)
  })
})

describe('assets, workstreams, messages, timeline', () => {
  test('assets store sha256 as a BLOB and round-trip hex', () => {
    const hub = openHub()
    const sha = 'ab'.repeat(32)
    const input: Asset = {
      id: 'asset-1',
      sha256: sha.toUpperCase(),
      filename: 'screenshot.png',
      mime: 'image/png',
      width: 640,
      height: 480,
      created_by: 'human',
      created_at: 1234,
    }
    const saved = hub.saveAsset(input)
    expect(saved.sha256).toBe(sha)
    expect(saved).toEqual({ ...input, sha256: sha })
    expect(hub.asset('asset-1')).toEqual(saved)
    expect(hub.asset('missing')).toBeNull()
    expect(hub.assets().length).toBe(1)

    const raw = hub.db
      .query<{ sha256: Uint8Array; typeof_sha: string }, [string]>(
        'SELECT sha256, typeof(sha256) AS typeof_sha FROM assets WHERE id = ?',
      )
      .get('asset-1')
    expect(raw?.typeof_sha).toBe('blob')
    expect(raw?.sha256.byteLength).toBe(32)
    expect(Buffer.from(raw!.sha256).toString('hex')).toBe(sha)

    const updated = hub.saveAsset({ ...input, filename: 'renamed.png' })
    expect(updated.filename).toBe('renamed.png')
    expect(hub.assets().length).toBe(1)

    let thrown: unknown
    try {
      hub.saveAsset({ ...input, id: 'bad', sha256: 'not-hex' })
    } catch (error) {
      thrown = error
    }
    expect(errorTag(thrown)).toBe('InvalidInput')
  })

  test('workstreams upsert while preserving created_at', () => {
    const hub = openHub()
    const ticket = hub.createTicket({ title: 'Ticket' })
    const ws: Workstream = {
      id: 'ws-auth',
      name: 'Auth work',
      backend: 'ovnfs',
      path: '/tmp/ws-auth',
      branch: 'ws/auth',
      base_rev: 'abc123',
      ticket_id: null,
      harness_cmd: 'omp',
      status: 'active',
      created_at: 111,
    }
    expect(hub.saveWorkstream(ws)).toEqual(ws)
    const updated = hub.saveWorkstream({
      ...ws,
      status: 'ready',
      ticket_id: ticket.id,
      created_at: 999,
    })
    expect(updated.status).toBe('ready')
    expect(updated.ticket_id).toBe(ticket.id)
    expect(updated.created_at).toBe(111)
    expect(hub.workstream('ws-auth')?.status).toBe('ready')
    expect(hub.workstreams().length).toBe(1)
    expect(hub.workstream('missing')).toBeNull()

    let thrown: unknown
    try {
      hub.saveWorkstream({ ...ws, id: 'bad', backend: 'svn' as Workstream['backend'] })
    } catch (error) {
      thrown = error
    }
    expect(errorTag(thrown)).toBe('InvalidInput')
  })

  test('messages deliver by target and ack only from the addressee', () => {
    const hub = openHub()
    const direct = hub.sendMessage('human', 'ws-auth', 'hello there', 'handoff')
    const board = hub.sendMessage('ws-auth', '#general', 'shipping', 'artifact')
    expect(direct.kind).toBe('handoff')
    expect(direct.read_at).toBeNull()
    expect(hub.messages('ws-auth').map((message) => message.id)).toEqual([direct.id])
    expect(hub.messages('#general').map((message) => message.id)).toEqual([board.id])
    expect(hub.messages().map((message) => message.id)).toEqual([direct.id, board.id])
    expect(hub.messages('nobody')).toEqual([])

    hub.ack(direct.id, 'ws-auth')
    const acked = hub.messages('ws-auth')[0]!
    expect(acked.read_at).not.toBeNull()

    let thrown: unknown
    try {
      hub.ack(board.id, 'ws-auth')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(MessageTargetMismatch)
    expect(errorTag(thrown)).toBe('MessageTargetMismatch')
    expect(hub.messages('#general')[0]!.read_at).toBeNull()

    try {
      hub.ack(999, 'ws-auth')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(MessageNotFound)
    expect(errorTag(thrown)).toBe('MessageNotFound')
  })

  test('timeline logs payloads newest-first, respects limits and indexes commits', () => {
    const hub = openHub()
    const first = hub.log('check', 'agent:w1', '@ws-auth', 'Ran unit tests', { ok: true })
    const second = hub.log('commit', 'agent:w1', 'commit:deadbeef', 'Add core hub', { files: 3 })
    expect(JSON.parse(first.payload_json)).toEqual({ ok: true })
    expect(JSON.parse(second.payload_json)).toEqual({ files: 3 })
    const all = hub.timeline()
    expect(all.map((event) => event.id)).toEqual([second.id, first.id, ...all.slice(2).map((event) => event.id)])
    expect(hub.timeline(2).map((event) => event.id)).toEqual([second.id, first.id])
    expect(hub.timeline(0)).toEqual([])
    expect(hub.state().timeline).toEqual(all)
    // default seed event remains oldest
    expect(all[all.length - 1]!.kind).toBe('page_edit')

    const hits = hub.search('deadbeef')
    expect(hits.some((hit) => hit.kind === 'commit' && hit.ref === 'commit:deadbeef')).toBe(true)
    const commitHits = hub.search('core hub')
    expect(commitHits.some((hit) => hit.kind === 'commit' && hit.ref === 'commit:deadbeef')).toBe(true)
  })
})

describe('canvas and tiles', () => {
  test('saveViewport, saveTile and deleteTile work across canvases', () => {
    const hub = openHub()
    hub.saveViewport('default', { x: 10, y: -20, zoom: 1.5 })
    expect(hub.canvas().viewport).toEqual({ x: 10, y: -20, zoom: 1.5 })
    expect(hub.canvas().tiles.length).toBe(4)

    const tile = {
      id: 'tile-art',
      canvas_id: 'art',
      kind: 'artboard' as const,
      target_ref: 'art-1',
      x: 1,
      y: 2,
      w: 300,
      h: 200,
      z_index: 5,
      minimized: 0,
    }
    expect(hub.saveTile(tile)).toEqual(tile)
    const art = hub.canvas('art')
    expect(art.id).toBe('art')
    expect(art.name).toBe('art')
    expect(art.viewport).toEqual({ x: 0, y: 0, zoom: 1 })
    expect(art.tiles).toEqual([tile])
    expect(hub.canvas('default').tiles.length).toBe(4)

    hub.saveTile({ ...tile, x: 50, w: 400 })
    expect(hub.canvas('art').tiles[0]!.x).toBe(50)
    expect(hub.canvas('art').tiles[0]!.w).toBe(400)

    const before = hub.search('artboard')
    expect(before.some((hit) => hit.kind === 'tile' && hit.ref === 'tile-art')).toBe(true)
    hub.deleteTile('tile-art')
    expect(hub.canvas('art').tiles).toEqual([])
    const after = hub.search('artboard')
    expect(after.some((hit) => hit.kind === 'tile' && hit.ref === 'tile-art')).toBe(false)

    let thrown: unknown
    try {
      hub.saveTile({ ...tile, kind: 'bogus' as never })
    } catch (error) {
      thrown = error
    }
    expect(errorTag(thrown)).toBe('InvalidInput')
  })

  test('groups move only selected existing same-canvas tiles by position delta', () => {
    const hub = openHub()
    const initial = hub.canvas()
    const home = initial.tiles.find((tile) => tile.id === 'tile-home')!
    const timeline = initial.tiles.find((tile) => tile.id === 'tile-timeline')!
    const artTile = {
      id: 'tile-art',
      canvas_id: 'art',
      kind: 'artboard' as const,
      target_ref: 'art',
      x: 5,
      y: 6,
      w: 300,
      h: 200,
      z_index: 0,
      minimized: 0,
    }
    hub.saveTile(artTile)
    const group: CanvasGroup = {
      id: 'group-a',
      canvas_id: 'default',
      title: 'Core',
      color: 'accent',
      x: 10,
      y: 20,
      w: 200,
      h: 150,
    }

    expect(hub.saveGroup(group, [home.id])).toEqual(group)
    expect(hub.canvas().groups).toEqual([group])
    expect(hub.canvas('art').groups).toEqual([])
    expect(hub.canvas().tiles.find((tile) => tile.id === home.id)).toEqual(home)

    const resized: CanvasGroup = { ...group, title: 'Renamed', color: 'info', w: 240, h: 180 }
    expect(hub.saveGroup(resized, [home.id])).toEqual(resized)
    expect(hub.canvas().groups).toEqual([resized])
    expect(hub.canvas().tiles.find((tile) => tile.id === home.id)).toEqual(home)

    const moved: CanvasGroup = { ...resized, color: 'ok', x: 40, y: 50 }
    expect(hub.saveGroup(moved, [home.id, home.id, 'missing', artTile.id])).toEqual(moved)
    const after = hub.canvas()
    expect(after.groups).toEqual([moved])
    expect(after.tiles.find((tile) => tile.id === home.id)).toEqual({
      ...home,
      x: home.x + 30,
      y: home.y + 30,
    })
    expect(after.tiles.find((tile) => tile.id === timeline.id)).toEqual(timeline)
    expect(hub.canvas('art').tiles.find((tile) => tile.id === artTile.id)).toEqual(artTile)

    hub.deleteGroup(group.id)
    expect(hub.canvas().groups).toEqual([])
    expect(hub.canvas().tiles.find((tile) => tile.id === home.id)).toEqual({
      ...home,
      x: home.x + 30,
      y: home.y + 30,
    })
  })

  test('groups validate geometry and color and roll back atomic tile moves', () => {
    const hub = openHub()
    const group: CanvasGroup = {
      id: 'group-valid',
      canvas_id: 'default',
      title: 'Valid',
      color: 'accent',
      x: 10,
      y: 20,
      w: 200,
      h: 150,
    }
    expect(() => hub.saveGroup({ ...group, id: '' })).toThrow(InvalidInput)
    expect(() => hub.saveGroup({ ...group, canvas_id: '' })).toThrow(InvalidInput)
    expect(() => hub.saveGroup({ ...group, color: 'danger' as never })).toThrow(InvalidInput)
    expect(() => hub.saveGroup({ ...group, x: Number.NaN })).toThrow(InvalidInput)
    expect(() => hub.saveGroup({ ...group, y: Number.POSITIVE_INFINITY })).toThrow(InvalidInput)
    expect(() => hub.saveGroup({ ...group, w: 0 })).toThrow(InvalidInput)
    expect(() => hub.saveGroup({ ...group, h: -1 })).toThrow(InvalidInput)
    expect(() => hub.saveGroup(group, 'tile-home' as never)).toThrow(InvalidInput)

    const home = hub.canvas().tiles.find((tile) => tile.id === 'tile-home')!
    hub.saveGroup(group)
    hub.db.run(
      `CREATE TRIGGER block_tile_move BEFORE UPDATE ON tiles
       WHEN NEW.id = 'tile-timeline' BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
    )
    expect(() =>
      hub.saveGroup({ ...group, x: 25, y: 35 }, ['tile-home', 'tile-timeline', 'tile-home']),
    ).toThrow()
    hub.db.run('DROP TRIGGER block_tile_move')
    expect(hub.canvas().groups).toEqual([group])
    expect(hub.canvas().tiles.find((tile) => tile.id === 'tile-home')).toEqual(home)
  })
})

describe('search', () => {
  test('indexes pages, tickets and tiles and reflects updates', () => {
    const hub = openHub()
    hub.writePage({ slug: 'benchmarks', title: 'Benchmarks v2', body: 'Throughput needle measurements' })
    const ticket = hub.createTicket({ title: 'Speed up needle', body: 'Optimize throughput', acceptance: 'fast' })
    hub.saveTile({
      id: 'tile-speed',
      canvas_id: 'default',
      kind: 'page',
      target_ref: 'benchmarks',
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      z_index: 1,
      minimized: 0,
    })

    const hits = hub.search('needle')
    expect(hits.some((hit) => hit.kind === 'page' && hit.ref === '[[benchmarks]]')).toBe(true)
    expect(hits.some((hit) => hit.kind === 'ticket' && hit.ref === `#${ticket.id}`)).toBe(true)
    for (const hit of hits) {
      expect(hit.title.length).toBeGreaterThan(0)
      expect(hit.snippet.length).toBeGreaterThan(0)
    }
    expect(hub.search('thr').some((hit) => hit.kind === 'page')).toBe(true)
    expect(hub.search('tile-speed').some((hit) => hit.kind === 'tile' && hit.ref === 'tile-speed')).toBe(true)

    hub.writePage({ slug: 'benchmarks', body: 'Numbers replaced' })
    expect(hub.search('needle').some((hit) => hit.kind === 'page')).toBe(false)
    expect(hub.search('Numbers').some((hit) => hit.kind === 'page')).toBe(true)

    hub.updateTicket(ticket.id, { title: 'Renamed ticket', body: 'No old words', acceptance: 'still fast' })
    expect(hub.search('needle').some((hit) => hit.kind === 'ticket')).toBe(false)
    expect(hub.search('Renamed').some((hit) => hit.kind === 'ticket' && hit.ref === `#${ticket.id}`)).toBe(true)
    expect(hub.search('').length).toBe(0)
    expect(hub.search('"').length).toBe(0)
    expect(() => hub.search('OR AND NEAR (')).not.toThrow()
  })
})

describe('multiple connections and restart', () => {
  test('two real SQLite connections see commits, serialize claims and cycles, and survive restart', () => {
    const root = tempRoot()
    const a = openHub(root)
    const b = openHub(root)

    const ticket = a.createTicket({ title: 'Race' })
    expect(b.ticket(ticket.id)?.id).toBe(ticket.id)

    const outcomes: { ok: boolean; value?: Ticket; tag?: string }[] = []
    for (const [connection, worker] of [
      [a, 'w1'],
      [b, 'w2'],
    ] as const) {
      try {
        outcomes.push({ ok: true, value: connection.claimTicket(ticket.id, worker) })
      } catch (error) {
        outcomes.push({ ok: false, tag: errorTag(error) })
      }
    }
    expect(outcomes.filter((outcome) => outcome.ok).length).toBe(1)
    expect(outcomes.find((outcome) => !outcome.ok)?.tag).toBe('TicketNotReady')
    const claimedBy = outcomes.find((outcome) => outcome.ok)!.value!.claimed_by
    expect(claimedBy === 'w1' || claimedBy === 'w2').toBe(true)
    expect(a.ticket(ticket.id)?.claimed_by).toBe(claimedBy)
    expect(b.ticket(ticket.id)?.claimed_by).toBe(claimedBy)

    const x = a.createTicket({ title: 'X' })
    const y = b.createTicket({ title: 'Y' })
    a.addDependency(x.id, y.id)
    let cycleError: unknown
    try {
      b.addDependency(y.id, x.id)
    } catch (error) {
      cycleError = error
    }
    expect(errorTag(cycleError)).toBe('DependencyCycle')
    expect(a.ticket(y.id)?.deps).toEqual([])

    a.writePage({ slug: 'shared', body: 'one' })
    b.writePage({ slug: 'shared', body: 'two', expected_rev: 1 })
    let conflict: unknown
    try {
      a.writePage({ slug: 'shared', body: 'three', expected_rev: 1 })
    } catch (error) {
      conflict = error
    }
    expect(errorTag(conflict)).toBe('PageRevisionConflict')
    expect(b.revisions('shared').map((revision) => revision.body)).toEqual(['one', 'two'])
    expect(a.page('shared')?.rev).toBe(2)

    const message = a.sendMessage('human', 'w1', 'before restart')
    const ws: Workstream = {
      id: 'ws-restart',
      name: 'Restart',
      backend: 'jj',
      path: '/tmp/ws-restart',
      branch: 'ws/restart',
      base_rev: 'base',
      ticket_id: ticket.id,
      harness_cmd: null,
      status: 'active',
      created_at: 42,
    }
    a.saveWorkstream(ws)
    a.saveViewport('default', { x: 5, y: 6, zoom: 2 })
    hubClose(a)
    hubClose(b)

    const reopened = openHub(root)
    expect(reopened.page('shared')?.rev).toBe(2)
    expect(reopened.revisions('shared').map((revision) => revision.body)).toEqual(['one', 'two'])
    expect(reopened.ticket(ticket.id)?.claimed_by).toBe(claimedBy)
    expect(reopened.ticket(x.id)?.deps).toEqual([y.id])
    expect(reopened.messages('w1').map((item) => item.id)).toEqual([message.id])
    expect(reopened.workstream('ws-restart')).toEqual(ws)
    expect(reopened.canvas('default').viewport).toEqual({ x: 5, y: 6, zoom: 2 })
    expect(reopened.search('Numbers').some((hit) => hit.kind === 'page')).toBe(false)
    expect(reopened.state().timeline.length).toBeGreaterThanOrEqual(8)
  })
})

function hubClose(hub: Hub): void {
  hub.close()
  try {
    const index = hubs.indexOf(hub)
    if (index >= 0) hubs.splice(index, 1)
  } catch {
    // ignore
  }
}

describe('Effect Integration', () => {
  test('HubService with hubLayer provides a scoped Hub and closes it on release', async () => {
    const root = tempRoot()
    const captured: Hub[] = []
    const result = await Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const hub = yield* HubService
          captured.push(hub)
          const page = hub.writePage({ slug: 'effect', body: 'from layer' })
          const ticket = hub.createTicket({ title: 'Effect ticket' })
          return { slug: page.slug, rev: page.rev, ticket: ticket.id }
        }),
        hubLayer(root),
      ),
    )
    expect(result).toEqual({ slug: 'effect', rev: 1, ticket: 1 })
    expect(captured.length).toBe(1)
    let released = false
    try {
      captured[0]!.page('effect')
    } catch {
      released = true
    }
    expect(released).toBe(true)

    const verify = openHub(root)
    expect(verify.page('effect')?.body).toBe('from layer')
    expect(verify.ticket(1)?.title).toBe('Effect ticket')
  })

  test('domain invariant errors are typed tagged errors usable with catchTag', async () => {
    const hub = openHub()
    hub.writePage({ slug: 'tagged', body: 'v1' })
    const recovered = await Effect.runPromise(
      Effect.try({
        try: () => hub.writePage({ slug: 'tagged', body: 'v2', expected_rev: 0 }),
        catch: (error) =>
          error instanceof PageRevisionConflict
            ? error
            : new PageRevisionConflict({ message: String(error), slug: 'tagged', expected: 0, current: 0 }),
      }).pipe(Effect.catchTag('PageRevisionConflict', (error) => Effect.succeed(error.current))),
    )
    expect(recovered).toBe(1)
  })
})
