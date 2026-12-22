import { Database, type SQLQueryBindings } from 'bun:sqlite'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context, Effect, Layer, Schema } from 'effect'
import { PageInputSchema, TicketInputSchema, TicketPatchSchema, TILE_KINDS } from '../shared'
import { parseLinks } from '../wiki/links'
import type {
  AgentMessage,
  ArtifactEntry,
  Asset,
  Backlink,
  Canvas,
  CanvasGroup,
  Page,
  PageInput,
  PageKind,
  ProjectState,
  Revision,
  SearchHit,
  Ticket,
  TicketComment,
  TicketInput,
  TicketPatch,
  TicketStatus,
  Tile,
  TileKind,
  TimelineEvent,
  Viewport,
  Workstream,
} from '../shared'
import {
  DependencyCycle,
  DependencyNotFound,
  InvalidInput,
  MessageNotFound,
  MessageTargetMismatch,
  PageRevisionConflict,
  TicketNotFound,
  TicketNotReady,
} from './errors'
import { catalogAsset, MIGRATIONS } from './schema'

export * from './errors'

const isPageInput = Schema.is(PageInputSchema)
const isTicketInput = Schema.is(TicketInputSchema)
const isTicketPatch = Schema.is(TicketPatchSchema)
const MESSAGE_KINDS: readonly AgentMessage['kind'][] = ['msg', 'handoff', 'blocker', 'artifact']
const GROUP_COLORS: readonly CanvasGroup['color'][] = ['accent', 'info', 'ok', 'warn']
const CLOSED_STATUSES: ReadonlySet<TicketStatus> = new Set<TicketStatus>(['done', 'dropped'])

interface PageRow {
  id: number
  slug: string
  title: string
  kind: PageKind
  body: string
  rev: number
  pinned: number
  updated_at: number
}

interface RevisionRow {
  id: number
  page_id: number
  rev: number
  author: string
  summary: string
  body: string
  created_at: number
}

interface AssetRow {
  id: string
  transcript: number
  sha256: Uint8Array | ArrayBuffer | string
  filename: string
  mime: string
  width: number | null
  height: number | null
  created_by: string
  created_at: number
}

type ArtifactRow = (AssetRow | { id: string; sha256: null }) & {
  name: string
  parent_id: string | null
  artifact_created_at: number
}

const selectArtifacts = `
  SELECT a.id, a.name, a.parent_id, a.created_at AS artifact_created_at,
         s.sha256, s.filename, s.mime, s.width, s.height, s.created_by, s.created_at, s.transcript
  FROM artifacts a LEFT JOIN assets s ON s.id = a.asset_id
`

interface TicketRow {
  id: number
  title: string
  body: string
  status: string
  priority: number
  labels_json: string
  claimed_by: string | null
  checkout_id: string | null
  acceptance: string
  created_at: number
  updated_at: number
}

interface TicketCommentRow {
  id: number
  ticket_id: number
  author: string
  body: string
  created_at: number
}

interface WorkstreamRow {
  id: string
  name: string
  backend: string
  path: string
  branch: string
  base_rev: string
  ticket_id: number | null
  harness_cmd: string | null
  status: string
  created_at: number
}

interface MessageRow {
  id: number
  ts: number
  from_ws: string
  to_target: string
  kind: string
  body: string
  read_at: number | null
}

interface TimelineRow {
  id: number
  ts: number
  kind: string
  actor: string
  ref_id: string
  summary: string
  payload_json: string
}

interface CanvasRow {
  id: string
  name: string
  viewport_json: string
}

interface TileRow {
  id: string
  canvas_id: string
  kind: string
  target_ref: string
  x: number
  y: number
  w: number
  h: number
  z_index: number
  minimized: number
}

interface GroupRow {
  id: string
  canvas_id: string
  title: string
  color: string
  x: number
  y: number
  w: number
  h: number
}

interface SearchRow {
  kind: string
  ref: string
  title: string
  body: string
}

interface DependencyRow {
  ticket_id: number
  depends_on: number
}

const HOME_BODY = `# Welcome to Cairn

Your project lives in one local hub: pages, tickets, a unified timeline, and inter-agent mail — all stored under \`.cairn/\`.

## The canvas
- **Home** — this guide. Open any Markdown page to write docs, diagrams, or plans.
- **Ticket Board** — create tickets, link dependencies, and claim ready work. Tickets stay ordered by priority and unblock as dependencies finish.
- **Timeline** — every page edit, ticket change, workstream, artifact, and check recorded in order.
- **Board** — shared channel for messages between agents and humans.

## Cross-links everywhere
Use ticket references, double-bracket page links, workstream mentions, asset references, and commit references in any page, ticket, or comment. The hub indexes backlinks automatically, so every reference is discoverable from both sides.

## Getting started
1. Open the Ticket Board and create a ticket.
2. Write a page to capture design notes or benchmarks.
3. Spawn a worker workstream to claim the ticket and push progress to the timeline.
4. Search everything from the command palette when you need to jump quickly.
`

const DEFAULT_TILES: readonly Tile[] = [
  {
    id: 'tile-home',
    canvas_id: 'default',
    kind: 'page',
    target_ref: 'home',
    x: 40,
    y: 40,
    w: 520,
    h: 400,
    z_index: 1,
    minimized: 0,
  },
  {
    id: 'tile-ticket-board',
    canvas_id: 'default',
    kind: 'ticket_board',
    target_ref: 'all',
    x: 600,
    y: 40,
    w: 640,
    h: 400,
    z_index: 2,
    minimized: 0,
  },
  {
    id: 'tile-timeline',
    canvas_id: 'default',
    kind: 'timeline',
    target_ref: 'all',
    x: 40,
    y: 480,
    w: 680,
    h: 360,
    z_index: 3,
    minimized: 0,
  },
  {
    id: 'tile-board',
    canvas_id: 'default',
    kind: 'board',
    target_ref: '#general',
    x: 760,
    y: 480,
    w: 480,
    h: 360,
    z_index: 4,
    minimized: 0,
  },
]

function titleFromSlug(slug: string): string {
  const leaf = slug.split('/').filter(Boolean).pop() ?? slug
  const words = leaf.split(/[-_\s]+/).filter(Boolean)
  if (words.length === 0) return slug
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

function parseLabels(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json)
    if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    // corrupt labels fall back to empty
  }
  return []
}

function parseViewport(json: string): Viewport {
  try {
    const parsed: unknown = JSON.parse(json)
    if (parsed && typeof parsed === 'object') {
      const data = parsed as Record<string, unknown>
      const x = typeof data.x === 'number' ? data.x : 0
      const y = typeof data.y === 'number' ? data.y : 0
      const zoom = typeof data.zoom === 'number' && data.zoom > 0 ? data.zoom : 1
      return { x, y, zoom }
    }
  } catch {
    // corrupt viewport falls back to defaults
  }
  return { x: 0, y: 0, zoom: 1 }
}

function hexToBytes(hex: string): Uint8Array {
  if (typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    throw new InvalidInput({
      message: 'Asset sha256 must be a non-empty hexadecimal string',
      field: 'sha256',
    })
  }
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

function bytesToHex(value: Uint8Array | ArrayBuffer | string): string {
  if (typeof value === 'string') return value.toLowerCase()
  if (value instanceof ArrayBuffer) return Buffer.from(value).toString('hex')
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex')
}

function requireString(value: unknown, field: string, allowEmpty = true): string {
  if (typeof value !== 'string' || (!allowEmpty && value.trim() === '')) {
    throw new InvalidInput({
      message: `${field} must be ${allowEmpty ? 'a string' : 'a non-empty string'}`,
      field,
    })
  }
  return value
}

function finiteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new InvalidInput({ message: `${field} must be a finite number`, field })
  }
  return value
}

function integerNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new InvalidInput({ message: `${field} must be an integer`, field })
  }
  return value
}

function sqlEscapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

export class Hub {
  readonly root: string
  readonly db: Database
  private closed = false

  constructor(root: string) {
    this.root = root
    const dir = join(root, '.cairn')
    if (mkdirSync(dir, { recursive: true, mode: 0o700 })) {
      writeFileSync(join(dir, '.gitignore'), '*\n', { flag: 'wx' })
    }
    this.db = new Database(join(dir, 'cairn.db'), { create: true })
    try {
      this.configure()
      this.migrate()
      this.seedIfEmpty()
    } catch (error) {
      try {
        this.db.close()
      } catch {
        // keep the original failure
      }
      throw error
    }
  }

  private configure(): void {
    this.db.run('PRAGMA busy_timeout = 5000')
    this.db.run('PRAGMA journal_mode = WAL')
    this.db.run('PRAGMA foreign_keys = ON')
    this.db.run('PRAGMA synchronous = NORMAL')
  }

  private migrate(): void {
    let current = this.pragmaUserVersion()
    for (const migration of MIGRATIONS) {
      if (migration.version <= current) continue
      this.db.run('BEGIN IMMEDIATE')
      try {
        current = this.pragmaUserVersion()
        if (migration.version > current) {
          this.db.run(migration.sql)
          migration.backfill?.(this.db)
          this.db.run(`PRAGMA user_version = ${migration.version}`)
          current = migration.version
        }
        this.db.run('COMMIT')
      } catch (error) {
        try {
          this.db.run('ROLLBACK')
        } catch {
          // ignore rollback failure
        }
        throw error
      }
    }
  }

  private pragmaUserVersion(): number {
    const row = this.get<{ user_version: number }>('PRAGMA user_version')
    return row?.user_version ?? 0
  }

  private seedIfEmpty(): void {
    const count = this.get<{ n: number }>('SELECT COUNT(*) AS n FROM canvases')?.n ?? 0
    if (count > 0) return
    this.tx(() => {
      const again = this.get<{ n: number }>('SELECT COUNT(*) AS n FROM canvases')?.n ?? 0
      if (again > 0) return
      const now = Date.now()
      this.run('INSERT INTO canvases(id, name) VALUES(?, ?)', 'default', 'default')
      const pageInfo = this.run(
        `INSERT INTO pages(slug, title, kind, body, rev, pinned, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?)`,
        'home',
        'Welcome to Cairn',
        'markdown',
        HOME_BODY,
        1,
        1,
        now,
      )
      const pageId = Number(pageInfo.lastInsertRowid)
      this.run(
        `INSERT INTO page_revisions(page_id, rev, author, summary, body, created_at)
         VALUES(?, ?, ?, ?, ?, ?)`,
        pageId,
        1,
        'human',
        'Initial welcome page',
        HOME_BODY,
        now,
      )
      this.reindexSource('page', 'home', '[[home]]', 'Welcome to Cairn', HOME_BODY)
      this.insertTimeline('page_edit', 'human', '[[home]]', 'Seeded welcome page', {
        slug: 'home',
        rev: 1,
      })
      for (const tile of DEFAULT_TILES) {
        this.run(
          `INSERT INTO tiles(id, canvas_id, kind, target_ref, x, y, w, h, z_index, minimized)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          tile.id,
          tile.canvas_id,
          tile.kind,
          tile.target_ref,
          tile.x,
          tile.y,
          tile.w,
          tile.h,
          tile.z_index,
          tile.minimized,
        )
      }
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  private tx<T>(fn: () => T): T {
    this.db.run('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.run('COMMIT')
      return result
    } catch (error) {
      try {
        this.db.run('ROLLBACK')
      } catch {
        // ignore rollback failure
      }
      throw error
    }
  }

  private all<T>(sql: string, ...params: SQLQueryBindings[]): T[] {
    return this.db.query<T, SQLQueryBindings[]>(sql).all(...params)
  }

  private get<T>(sql: string, ...params: SQLQueryBindings[]): T | null {
    return this.db.query<T, SQLQueryBindings[]>(sql).get(...params)
  }

  private run(sql: string, ...params: SQLQueryBindings[]) {
    return this.db.query<unknown, SQLQueryBindings[]>(sql).run(...params)
  }

  private toPage(row: PageRow): Page {
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      kind: row.kind as PageKind,
      body: row.body,
      rev: row.rev,
      pinned: row.pinned,
      updated_at: row.updated_at,
    }
  }

  private toRevision(row: RevisionRow): Revision {
    return {
      id: row.id,
      page_id: row.page_id,
      rev: row.rev,
      author: row.author,
      summary: row.summary,
      body: row.body,
      created_at: row.created_at,
    }
  }

  private toAsset(row: AssetRow): Asset {
    return {
      id: row.id,
      sha256: bytesToHex(row.sha256),
      ...(row.transcript ? { transcript: true as const } : {}),
      filename: row.filename,
      mime: row.mime,
      width: row.width,
      height: row.height,
      created_by: row.created_by,
      created_at: row.created_at,
    }
  }

  private toTicket(row: TicketRow, deps: number[]): Ticket {
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      status: row.status as TicketStatus,
      priority: row.priority,
      labels: parseLabels(row.labels_json),
      claimed_by: row.claimed_by,
      checkout_id: row.checkout_id,
      acceptance: row.acceptance,
      created_at: row.created_at,
      updated_at: row.updated_at,
      deps,
    }
  }

  private toComment(row: TicketCommentRow): TicketComment {
    return {
      id: row.id,
      ticket_id: row.ticket_id,
      author: row.author,
      body: row.body,
      created_at: row.created_at,
    }
  }

  private toWorkstream(row: WorkstreamRow): Workstream {
    return {
      id: row.id,
      name: row.name,
      backend: row.backend as Workstream['backend'],
      path: row.path,
      branch: row.branch,
      base_rev: row.base_rev,
      ticket_id: row.ticket_id,
      harness_cmd: row.harness_cmd,
      status: row.status as Workstream['status'],
      created_at: row.created_at,
    }
  }

  private toMessage(row: MessageRow): AgentMessage {
    return {
      id: row.id,
      ts: row.ts,
      from_ws: row.from_ws,
      to_target: row.to_target,
      kind: row.kind as AgentMessage['kind'],
      body: row.body,
      read_at: row.read_at,
    }
  }

  private toTimeline(row: TimelineRow): TimelineEvent {
    return {
      id: row.id,
      ts: row.ts,
      kind: row.kind,
      actor: row.actor,
      ref_id: row.ref_id,
      summary: row.summary,
      payload_json: row.payload_json,
    }
  }

  private toTile(row: TileRow): Tile {
    return {
      id: row.id,
      canvas_id: row.canvas_id,
      kind: row.kind as TileKind,
      target_ref: row.target_ref,
      x: row.x,
      y: row.y,
      w: row.w,
      h: row.h,
      z_index: row.z_index,
      minimized: row.minimized,
    }
  }

  private toGroup(row: GroupRow): CanvasGroup {
    return {
      id: row.id,
      canvas_id: row.canvas_id,
      title: row.title,
      color: row.color as CanvasGroup['color'],
      x: row.x,
      y: row.y,
      w: row.w,
      h: row.h,
    }
  }

  private insertTimeline(
    kind: string,
    actor: string,
    ref: string,
    summary: string,
    payload?: unknown,
  ): TimelineEvent {
    let payloadJson = '{}'
    if (payload !== undefined) {
      const serialized = JSON.stringify(payload)
      if (serialized !== undefined) payloadJson = serialized
    }
    const ts = Date.now()
    const info = this.run(
      `INSERT INTO timeline_events(ts, kind, actor, ref_id, summary, payload_json)
       VALUES(?, ?, ?, ?, ?, ?)`,
      ts,
      requireString(kind, 'kind', false),
      requireString(actor, 'actor', false),
      requireString(ref, 'ref', false),
      requireString(summary, 'summary'),
      payloadJson,
    )
    return {
      id: Number(info.lastInsertRowid),
      ts,
      kind,
      actor,
      ref_id: ref,
      summary,
      payload_json: payloadJson,
    }
  }

  private reindexSource(
    sourceKind: 'page' | 'ticket' | 'comment',
    sourceId: string,
    sourceRef: string,
    title: string,
    text: string,
  ): void {
    this.run('DELETE FROM backlinks WHERE source_kind = ? AND source_id = ?', sourceKind, sourceId)
    const refs = new Set<string>()
    if (typeof text === 'string' && text.length > 0) {
      for (const link of parseLinks(text)) {
        const ref = typeof link?.ref === 'string' ? link.ref.trim() : ''
        if (ref.length > 0) refs.add(ref)
      }
    }
    for (const ref of refs) {
      this.run(
        `INSERT OR IGNORE INTO backlinks(ref, source_kind, source_id, source_ref, title)
         VALUES(?, ?, ?, ?, ?)`,
        ref,
        sourceKind,
        sourceId,
        sourceRef,
        title,
      )
    }
  }

  // ---------------------------------------------------------------- pages

  writePage(input: PageInput): Page {
    if (!isPageInput(input)) {
      throw new InvalidInput({ message: 'Invalid page: use a relative slash-separated slug, a title and a supported page kind', field: 'page' })
    }
    const { slug, body } = input
    return this.tx(() => {
      const existing = this.get<PageRow>('SELECT * FROM pages WHERE slug = ?', slug)
      if (existing) {
        if (input.expected_rev !== undefined && input.expected_rev !== existing.rev) {
          throw new PageRevisionConflict({
            message: `Revision conflict for page '${slug}': expected ${input.expected_rev}, current ${existing.rev}`,
            slug,
            expected: input.expected_rev,
            current: existing.rev,
          })
        }
      } else if (input.expected_rev !== undefined && input.expected_rev !== 0) {
        throw new PageRevisionConflict({
          message: `Revision conflict for page '${slug}': expected ${input.expected_rev}, current 0`,
          slug,
          expected: input.expected_rev,
          current: 0,
        })
      }
      const now = Date.now()
      const rev = existing ? existing.rev + 1 : 1
      const title = input.title ?? existing?.title ?? titleFromSlug(slug)
      const kind = input.kind ?? existing?.kind ?? 'markdown'
      const pinned = input.pinned ?? existing?.pinned ?? 0
      let pageId: number
      if (existing) {
        this.run(
          'UPDATE pages SET title = ?, kind = ?, body = ?, rev = ?, pinned = ?, updated_at = ? WHERE id = ?',
          title,
          kind,
          body,
          rev,
          pinned,
          now,
          existing.id,
        )
        pageId = existing.id
      } else {
        const info = this.run(
          `INSERT INTO pages(slug, title, kind, body, rev, pinned, updated_at)
           VALUES(?, ?, ?, ?, ?, ?, ?)`,
          slug,
          title,
          kind,
          body,
          rev,
          pinned,
          now,
        )
        pageId = Number(info.lastInsertRowid)
      }
      const author = input.author ?? 'human'
      const summary = input.summary ?? ''
      this.run(
        `INSERT INTO page_revisions(page_id, rev, author, summary, body, created_at)
         VALUES(?, ?, ?, ?, ?, ?)`,
        pageId,
        rev,
        author,
        summary,
        body,
        now,
      )
      this.reindexSource('page', slug, `[[${slug}]]`, title, body)
      this.insertTimeline(
        'page_edit',
        author,
        `[[${slug}]]`,
        summary.length > 0 ? `Edited ${slug}: ${summary}` : `Edited ${slug} (rev ${rev})`,
        { slug, rev, summary },
      )
      return { id: pageId, slug, title, kind, body, rev, pinned, updated_at: now }
    })
  }

  page(slug: string): Page | null {
    const row = this.get<PageRow>('SELECT * FROM pages WHERE slug = ?', slug)
    return row ? this.toPage(row) : null
  }

  pages(): Page[] {
    return this.all<PageRow>('SELECT * FROM pages ORDER BY pinned DESC, slug ASC').map((row) => this.toPage(row))
  }

  revisions(slug: string): Revision[] {
    return this.all<RevisionRow>(
      `SELECT r.* FROM page_revisions r
       JOIN pages p ON p.id = r.page_id
       WHERE p.slug = ?
       ORDER BY r.rev ASC`,
      slug,
    ).map((row) => this.toRevision(row))
  }

  // --------------------------------------------------------------- assets

  saveAsset(input: Asset): Asset {
    if (!input || typeof input !== 'object') {
      throw new InvalidInput({ message: 'Asset input is required', field: 'input' })
    }
    const id = requireString(input.id, 'id', false)
    const filename = requireString(input.filename, 'filename', false)
    const mime = requireString(input.mime, 'mime', false)
    const createdBy = requireString(input.created_by, 'created_by', false)
    const createdAt = input.created_at !== undefined ? integerNumber(input.created_at, 'created_at') : Date.now()
    const width = input.width === null || input.width === undefined ? null : integerNumber(input.width, 'width')
    const height = input.height === null || input.height === undefined ? null : integerNumber(input.height, 'height')
    return this.tx(() => {
      this.run(
        `INSERT INTO assets(id, sha256, filename, mime, width, height, created_by, created_at, transcript)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           sha256 = excluded.sha256,
           transcript = excluded.transcript,
           filename = excluded.filename,
           mime = excluded.mime,
           width = excluded.width,
           height = excluded.height,
           created_by = excluded.created_by,
           created_at = excluded.created_at`,
        id,
        hexToBytes(input.sha256),
        filename,
        mime,
        width,
        height,
        createdBy,
        createdAt,
        input.transcript ? 1 : 0,
      )
      if (!this.get('SELECT 1 FROM artifacts WHERE id = ? AND asset_id IS NOT NULL', id)) {
        catalogAsset(this.db, { id, filename, created_at: createdAt })
      }
      this.insertTimeline('artifact', createdBy, `art://${id}`, `Saved asset ${filename}`, {
        id,
        filename,
        mime,
        width,
        height,
      })
      return this.assetRow(id)!
    })
  }

  private assetRow(id: string): Asset | null {
    const row = this.get<AssetRow>('SELECT * FROM assets WHERE id = ?', id)
    return row ? this.toAsset(row) : null
  }

  asset(id: string): Asset | null {
    return this.assetRow(id)
  }

  assets(): Asset[] {
    return this.all<AssetRow>('SELECT * FROM assets ORDER BY created_at ASC, id ASC').map((row) => this.toAsset(row))
  }

  private toArtifact(row: ArtifactRow): ArtifactEntry {
    return {
      id: row.id,
      name: row.name,
      parent_id: row.parent_id,
      asset: row.sha256 === null ? null : this.toAsset(row),
      created_at: row.artifact_created_at,
    }
  }

  artifacts(): ArtifactEntry[] {
    return this.all<ArtifactRow>(`${selectArtifacts} ORDER BY a.asset_id IS NOT NULL, a.name, a.id`)
      .map((row) => this.toArtifact(row))
  }

  appendTranscript(id: string, sha256: string, text: string) {
    this.tx(() => {
      const updated = this.run('UPDATE assets SET sha256 = ? WHERE id = ? AND transcript = 1', hexToBytes(sha256), id)
      if (!updated.changes) throw new InvalidInput({ message: 'Transcript not found', field: 'id' })
      this.run('UPDATE artifacts SET excerpt = substr(excerpt || ?, -131072) WHERE id = ?', text, id)
    })
  }

  indexArtifactText(id: string, text: string): void {
    const limit = 128 * 1024
    if (text.length > limit / 3) {
      const { read } = new TextEncoder().encodeInto(text, new Uint8Array(limit))
      text = text.slice(0, read)
    }
    const result = this.run('UPDATE artifacts SET excerpt = ? WHERE id = ? AND asset_id IS NOT NULL', text, id)
    if (!result.changes) throw new InvalidInput({ message: 'Artifact file not found', field: 'id' })
  }

  private artifactName(name: string, parentId: string | null, id: string): string {
    const leaf = requireString(name, 'name', false).trim()
    if (leaf === '.' || leaf === '..' || /[\/\\\p{Cc}]/u.test(name)) {
      throw new InvalidInput({ message: 'Use a single file or folder name, not a path', field: 'name' })
    }
    if (parentId !== null) {
      requireString(parentId, 'parent_id', false)
      if (!this.get('SELECT 1 FROM artifacts WHERE id = ? AND asset_id IS NULL', parentId)) {
        throw new InvalidInput({ message: 'Destination folder not found', field: 'parent_id' })
      }
      const cycle = this.get(
        `WITH RECURSIVE ancestors(id) AS (
           SELECT ?
           UNION ALL
           SELECT a.parent_id FROM artifacts a JOIN ancestors ON a.id = ancestors.id
         )
         SELECT 1 FROM ancestors WHERE id = ?`,
        parentId,
        id,
      )
      if (cycle) throw new InvalidInput({ message: 'Cannot move a folder into itself', field: 'parent_id' })
    }
    if (this.get('SELECT 1 FROM artifacts WHERE parent_id IS ? AND name = ? AND id != ?', parentId, leaf, id)) {
      throw new InvalidInput({ message: 'A file or folder with that name already exists here', field: 'name' })
    }
    return leaf
  }

  createFolder(name: string, parentId: string | null): ArtifactEntry {
    return this.tx(() => {
      const id = `folder-${crypto.randomUUID()}`
      const leaf = this.artifactName(name, parentId, id)
      const createdAt = Date.now()
      this.run('INSERT INTO artifacts(id, name, parent_id, created_at) VALUES(?, ?, ?, ?)', id, leaf, parentId, createdAt)
      return { id, name: leaf, parent_id: parentId, asset: null, created_at: createdAt }
    })
  }

  moveArtifact(id: string, name: string, parentId: string | null): ArtifactEntry {
    requireString(id, 'id', false)
    return this.tx(() => {
      const leaf = this.artifactName(name, parentId, id)
      this.run('UPDATE artifacts SET name = ?, parent_id = ? WHERE id = ?', leaf, parentId, id)
      const row = this.get<ArtifactRow>(`${selectArtifacts} WHERE a.id = ?`, id)
      if (!row) throw new InvalidInput({ message: 'Artifact not found', field: 'id' })
      return this.toArtifact(row)
    })
  }

  removeFolder(id: string): void {
    requireString(id, 'id', false)
    this.tx(() => {
      if (this.get('SELECT 1 FROM artifacts WHERE parent_id = ?', id)) {
        throw new InvalidInput({ message: 'Only empty folders can be deleted', field: 'id' })
      }
      const result = this.run('DELETE FROM artifacts WHERE id = ? AND asset_id IS NULL', id)
      if (!result.changes) throw new InvalidInput({ message: 'Folder not found', field: 'id' })
    })
  }

  // -------------------------------------------------------------- tickets

  private readTicket(id: number): Ticket | null {
    const row = this.get<TicketRow>('SELECT * FROM tickets WHERE id = ?', id)
    if (!row) return null
    const deps = this.all<{ depends_on: number }>(
      'SELECT depends_on FROM ticket_deps WHERE ticket_id = ? ORDER BY depends_on ASC',
      id,
    ).map((dep) => dep.depends_on)
    return this.toTicket(row, deps)
  }

  private requireTicketRow(id: number): TicketRow {
    const row = this.get<TicketRow>('SELECT * FROM tickets WHERE id = ?', id)
    if (!row) throw new TicketNotFound({ message: `Ticket #${id} not found`, id })
    return row
  }

  private ensureTicketExists(id: number): void {
    const row = this.get<{ id: number }>('SELECT id FROM tickets WHERE id = ?', id)
    if (!row) throw new TicketNotFound({ message: `Ticket #${id} not found`, id })
  }

  createTicket(input: TicketInput, actor = 'human'): Ticket {
    if (!isTicketInput(input)) {
      throw new InvalidInput({ message: 'Invalid ticket: provide a title, priority 0–3 and valid dependency ids', field: 'input' })
    }
    const { title, body = '', priority = 2, acceptance = '' } = input
    const labels = input.labels?.map(label => requireString(label, 'labels', false)) ?? []
    const deps = Array.from(new Set(input.deps)).sort((a, b) => a - b)
    const author = requireString(actor, 'actor', false)
    return this.tx(() => {
      const now = Date.now()
      const info = this.run(
        `INSERT INTO tickets(title, body, status, priority, labels_json, claimed_by, checkout_id, acceptance, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        title,
        body,
        'open',
        priority,
        JSON.stringify(labels),
        null,
        null,
        acceptance,
        now,
        now,
      )
      const id = Number(info.lastInsertRowid)
      for (const dep of deps) {
        const exists = this.get<{ id: number }>('SELECT id FROM tickets WHERE id = ?', dep)
        if (!exists) {
          throw new DependencyNotFound({
            message: `Dependency #${dep} for ticket #${id} does not exist`,
            ticket: id,
            dependency: dep,
          })
        }
        this.run('INSERT OR IGNORE INTO ticket_deps(ticket_id, depends_on) VALUES(?, ?)', id, dep)
      }
      this.reindexSource('ticket', String(id), `#${id}`, title, body)
      this.insertTimeline('ticket_change', author, `#${id}`, `Created ticket #${id}: ${title}`, {
        action: 'create',
        status: 'open',
        priority,
        labels,
        deps,
      })
      return {
        id,
        title,
        body,
        status: 'open',
        priority,
        labels,
        claimed_by: null,
        checkout_id: null,
        acceptance,
        created_at: now,
        updated_at: now,
        deps,
      }
    })
  }

  ticket(id: number): Ticket | null {
    return this.readTicket(id)
  }

  tickets(): Ticket[] {
    const rows = this.all<TicketRow>('SELECT * FROM tickets ORDER BY id ASC')
    const depsMap = new Map<number, number[]>()
    for (const dep of this.all<DependencyRow>(
      'SELECT ticket_id, depends_on FROM ticket_deps ORDER BY ticket_id ASC, depends_on ASC',
    )) {
      const list = depsMap.get(dep.ticket_id)
      if (list) list.push(dep.depends_on)
      else depsMap.set(dep.ticket_id, [dep.depends_on])
    }
    return rows.map((row) => this.toTicket(row, depsMap.get(row.id) ?? []))
  }

  readyTickets(): Ticket[] {
    return this.all<TicketRow & { deps_json: string }>(`
      SELECT t.*, (SELECT json_group_array(depends_on ORDER BY depends_on)
                   FROM ticket_deps WHERE ticket_id = t.id) AS deps_json
      FROM tickets t
      WHERE t.status = 'open' AND NOT EXISTS (
        SELECT 1 FROM ticket_deps d JOIN tickets p ON d.depends_on = p.id
        WHERE d.ticket_id = t.id AND p.status NOT IN ('done', 'dropped')
      )
      ORDER BY t.priority, t.id
    `).map(row => this.toTicket(row, JSON.parse(row.deps_json)))
  }

  updateTicket(id: number, patch: TicketPatch, actor = 'human'): Ticket {
    if (!isTicketPatch(patch)) {
      throw new InvalidInput({ message: 'Invalid ticket update: check title, status and priority (0–3)', field: 'patch' })
    }
    const author = requireString(actor, 'actor', false)
    if (patch.status === 'claimed' && Object.keys(patch).length === 1) return this.claimTicket(id, author)
    return this.tx(() => {
      const row = this.requireTicketRow(id)
      const now = Date.now()
      let title = row.title
      let body = row.body
      let status = row.status as TicketStatus
      let priority = row.priority
      let labelsJson = row.labels_json
      let acceptance = row.acceptance
      const changes: Record<string, unknown> = {}
      if (patch.title !== undefined) {
        title = requireString(patch.title, 'title', false)
        changes.title = title
      }
      if (patch.body !== undefined) {
        body = requireString(patch.body, 'body')
        changes.body = body
      }
      if (patch.status !== undefined) {
        if (patch.status === 'claimed' && row.status !== 'claimed') {
          throw new InvalidInput({ message: 'Claim the ticket separately before editing it', field: 'status' })
        }
        status = patch.status
        changes.status = status
      }
      if (patch.priority !== undefined) {
        priority = integerNumber(patch.priority, 'priority')
        changes.priority = priority
      }
      if (patch.labels !== undefined) {
        if (!Array.isArray(patch.labels)) {
          throw new InvalidInput({ message: 'labels must be an array of strings', field: 'labels' })
        }
        const labels = patch.labels.map((label) => requireString(label, 'labels', false))
        labelsJson = JSON.stringify(labels)
        changes.labels = labels
      }
      if (patch.acceptance !== undefined) {
        acceptance = requireString(patch.acceptance, 'acceptance')
        changes.acceptance = acceptance
      }
      this.run(
        `UPDATE tickets
         SET title = ?, body = ?, status = ?, priority = ?, labels_json = ?, acceptance = ?, updated_at = ?,
             claimed_by = ?, checkout_id = ?
         WHERE id = ?`,
        title,
        body,
        status,
        priority,
        labelsJson,
        acceptance,
        now,
        status === 'open' ? null : row.claimed_by,
        status === 'open' ? null : row.checkout_id,
        id,
      )
      this.reindexSource('ticket', String(id), `#${id}`, title, body)
      this.insertTimeline('ticket_change', author, `#${id}`, `Updated ticket #${id}`, {
        action: 'update',
        changes,
        status,
      })
      return this.readTicket(id)!
    })
  }

  claimTicket(id: number, worker: string, checkout?: string): Ticket {
    const workerId = requireString(worker, 'worker', false)
    return this.tx(() => {
      const row = this.requireTicketRow(id)
      if (row.status !== 'open') {
        throw new TicketNotReady({
          message: `Ticket #${id} is not ready: status is ${row.status}`,
          id,
          status: row.status,
          blockedBy: [],
        })
      }
      const blocked = this.all<{ depends_on: number; status: string }>(
        `SELECT d.depends_on AS depends_on, dep.status AS status
         FROM ticket_deps d
         LEFT JOIN tickets dep ON dep.id = d.depends_on
         WHERE d.ticket_id = ?
         ORDER BY d.depends_on ASC`,
        id,
      )
        .filter((dep) => dep.status === null || !CLOSED_STATUSES.has(dep.status as TicketStatus))
        .map((dep) => dep.depends_on)
      if (blocked.length > 0) {
        throw new TicketNotReady({
          message: `Ticket #${id} is blocked by ${blocked.map((dep) => `#${dep}`).join(', ')}`,
          id,
          status: row.status,
          blockedBy: blocked,
        })
      }
      const now = Date.now()
      this.run(
        `UPDATE tickets SET status = 'claimed', claimed_by = ?, checkout_id = ?, updated_at = ? WHERE id = ?`,
        workerId,
        checkout ?? null,
        now,
        id,
      )
      this.insertTimeline('ticket_change', workerId, `#${id}`, `Claimed ticket #${id} by ${workerId}`, {
        action: 'claim',
        worker: workerId,
        checkout: checkout ?? null,
      })
      return this.readTicket(id)!
    })
  }

  releaseTicket(id: number, owner: string): void {
    this.tx(() => {
      const changed = this.run(
        `UPDATE tickets SET status = 'open', claimed_by = NULL, checkout_id = NULL, updated_at = ?
          WHERE id = ? AND claimed_by = ? AND status = 'claimed'`,
        Date.now(), id, owner,
      )
      if (changed.changes) {
        this.insertTimeline('ticket_change', owner, `#${id}`, `Released ticket #${id}`, { action: 'release' })
      }
    })
  }

  private reaches(from: number, target: number): boolean {
    const found = this.get<{ found: number }>(
      `WITH RECURSIVE reach(id) AS (
         SELECT ?
         UNION
         SELECT d.depends_on FROM ticket_deps d JOIN reach r ON d.ticket_id = r.id
       )
       SELECT 1 AS found FROM reach WHERE id = ? LIMIT 1`,
      from,
      target,
    )
    return found !== null
  }

  addDependency(id: number, dependsOn: number): void {
    const ticketId = integerNumber(id, 'id')
    const dependency = integerNumber(dependsOn, 'dependsOn')
    this.tx(() => {
      if (ticketId === dependency) {
        throw new DependencyCycle({
          message: `Ticket #${ticketId} cannot depend on itself`,
          ticket: ticketId,
          dependsOn: dependency,
        })
      }
      this.ensureTicketExists(ticketId)
      this.ensureTicketExists(dependency)
      if (this.reaches(dependency, ticketId)) {
        throw new DependencyCycle({
          message: `Adding dependency #${ticketId} -> #${dependency} would create a cycle`,
          ticket: ticketId,
          dependsOn: dependency,
        })
      }
      const info = this.run(
        'INSERT OR IGNORE INTO ticket_deps(ticket_id, depends_on) VALUES(?, ?)',
        ticketId,
        dependency,
      )
      if (info.changes > 0) {
        const now = Date.now()
        this.run('UPDATE tickets SET updated_at = ? WHERE id = ?', now, ticketId)
        this.insertTimeline(
          'ticket_change',
          'human',
          `#${ticketId}`,
          `Ticket #${ticketId} now depends on #${dependency}`,
          { action: 'dependency_add', ticket_id: ticketId, depends_on: dependency },
        )
      }
    })
  }

  removeDependency(id: number, dependsOn: number): void {
    const ticketId = integerNumber(id, 'id')
    const dependency = integerNumber(dependsOn, 'dependsOn')
    this.tx(() => {
      this.ensureTicketExists(ticketId)
      this.ensureTicketExists(dependency)
      const info = this.run(
        'DELETE FROM ticket_deps WHERE ticket_id = ? AND depends_on = ?',
        ticketId,
        dependency,
      )
      if (info.changes > 0) {
        const now = Date.now()
        this.run('UPDATE tickets SET updated_at = ? WHERE id = ?', now, ticketId)
        this.insertTimeline(
          'ticket_change',
          'human',
          `#${ticketId}`,
          `Ticket #${ticketId} no longer depends on #${dependency}`,
          { action: 'dependency_remove', ticket_id: ticketId, depends_on: dependency },
        )
      }
    })
  }

  commentTicket(id: number, body: string, author = 'human'): TicketComment {
    const text = requireString(body, 'body')
    const commentAuthor = requireString(author, 'author', false)
    return this.tx(() => {
      this.requireTicketRow(id)
      const now = Date.now()
      const info = this.run(
        'INSERT INTO ticket_comments(ticket_id, author, body, created_at) VALUES(?, ?, ?, ?)',
        id,
        commentAuthor,
        text,
        now,
      )
      const commentId = Number(info.lastInsertRowid)
      this.run('UPDATE tickets SET updated_at = ? WHERE id = ?', now, id)
      this.reindexSource(
        'comment',
        String(commentId),
        `#${id}`,
        `Comment on #${id} by ${commentAuthor}`,
        text,
      )
      this.insertTimeline('ticket_change', commentAuthor, `#${id}`, `Commented on ticket #${id}`, {
        action: 'comment',
        comment_id: commentId,
      })
      return { id: commentId, ticket_id: id, author: commentAuthor, body: text, created_at: now }
    })
  }

  comments(id: number): TicketComment[] {
    return this.all<TicketCommentRow>(
      'SELECT * FROM ticket_comments WHERE ticket_id = ? ORDER BY id ASC',
      id,
    ).map((row) => this.toComment(row))
  }

  // ----------------------------------------------------------- workstreams

  saveWorkstream(ws: Workstream): Workstream {
    if (!ws || typeof ws !== 'object') {
      throw new InvalidInput({ message: 'Workstream is required', field: 'input' })
    }
    const id = requireString(ws.id, 'id', false)
    const name = requireString(ws.name, 'name', false)
    if (!['git-worktree', 'jj', 'ovnfs'].includes(ws.backend)) {
      throw new InvalidInput({ message: `Unknown workstream backend: ${String(ws.backend)}`, field: 'backend' })
    }
    if (!['active', 'ready', 'merged', 'archived'].includes(ws.status)) {
      throw new InvalidInput({ message: `Unknown workstream status: ${String(ws.status)}`, field: 'status' })
    }
    const path = requireString(ws.path, 'path', false)
    const branch = requireString(ws.branch, 'branch')
    const baseRev = requireString(ws.base_rev, 'base_rev')
    const ticketId = ws.ticket_id === null || ws.ticket_id === undefined ? null : integerNumber(ws.ticket_id, 'ticket_id')
    const harnessCmd = ws.harness_cmd === null || ws.harness_cmd === undefined ? null : requireString(ws.harness_cmd, 'harness_cmd')
    return this.tx(() => {
      if (ticketId !== null) this.ensureTicketExists(ticketId)
      const existing = this.get<WorkstreamRow>('SELECT * FROM workstreams WHERE id = ?', id)
      const createdAt = existing ? existing.created_at : (ws.created_at ?? Date.now())
      this.run(
        `INSERT INTO workstreams(id, name, backend, path, branch, base_rev, ticket_id, harness_cmd, status, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           backend = excluded.backend,
           path = excluded.path,
           branch = excluded.branch,
           base_rev = excluded.base_rev,
           ticket_id = excluded.ticket_id,
           harness_cmd = excluded.harness_cmd,
           status = excluded.status`,
        id,
        name,
        ws.backend,
        path,
        branch,
        baseRev,
        ticketId,
        harnessCmd,
        ws.status,
        createdAt,
      )
      if (existing) {
        this.insertTimeline('workstream', 'human', `@${id}`, `Updated workstream ${name} (${ws.status})`, {
          action: 'update',
          id,
          status: ws.status,
          backend: ws.backend,
          ticket_id: ticketId,
        })
      } else {
        this.insertTimeline('workstream', 'human', `@${id}`, `Created workstream ${name}`, {
          action: 'create',
          id,
          status: ws.status,
          backend: ws.backend,
          ticket_id: ticketId,
        })
      }
      return this.readWorkstream(id)!
    })
  }

  private readWorkstream(id: string): Workstream | null {
    const row = this.get<WorkstreamRow>('SELECT * FROM workstreams WHERE id = ?', id)
    return row ? this.toWorkstream(row) : null
  }

  workstream(id: string): Workstream | null {
    return this.readWorkstream(id)
  }

  workstreams(): Workstream[] {
    return this.all<WorkstreamRow>('SELECT * FROM workstreams ORDER BY created_at ASC, id ASC').map((row) =>
      this.toWorkstream(row),
    )
  }

  // -------------------------------------------------------------- messages

  sendMessage(from: string, to: string, body: string, kind: AgentMessage['kind'] = 'msg'): AgentMessage {
    const fromWs = requireString(from, 'from', false)
    const toTarget = requireString(to, 'to', false)
    const text = requireString(body, 'body')
    if (!MESSAGE_KINDS.includes(kind)) {
      throw new InvalidInput({ message: `Unknown message kind: ${String(kind)}`, field: 'kind' })
    }
    const ts = Date.now()
    const info = this.run(
      `INSERT INTO agent_messages(ts, from_ws, to_target, kind, body, read_at)
       VALUES(?, ?, ?, ?, ?, ?)`,
      ts,
      fromWs,
      toTarget,
      kind,
      text,
      null,
    )
    return {
      id: Number(info.lastInsertRowid),
      ts,
      from_ws: fromWs,
      to_target: toTarget,
      kind,
      body: text,
      read_at: null,
    }
  }

  messages(target?: string, after = 0): AgentMessage[] {
    const rows = target === undefined
      ? this.all<MessageRow>('SELECT * FROM agent_messages WHERE id > ? ORDER BY id ASC', after)
      : this.all<MessageRow>('SELECT * FROM agent_messages WHERE to_target = ? AND id > ? ORDER BY id ASC', target, after)
    return rows.map(row => this.toMessage(row))
  }

  ack(id: number, target: string): void {
    const messageId = integerNumber(id, 'id')
    const targetName = requireString(target, 'target', false)
    this.tx(() => {
      const row = this.get<MessageRow>('SELECT * FROM agent_messages WHERE id = ?', messageId)
      if (!row) throw new MessageNotFound({ message: `Message ${messageId} not found`, id: messageId })
      if (row.to_target !== targetName) {
        throw new MessageTargetMismatch({
          message: `Message ${messageId} is addressed to ${row.to_target}, not ${targetName}`,
          id: messageId,
          target: targetName,
          actual: row.to_target,
        })
      }
      if (row.read_at === null) {
        this.run('UPDATE agent_messages SET read_at = ? WHERE id = ?', Date.now(), messageId)
      }
    })
  }

  // -------------------------------------------------------------- timeline

  log(kind: string, actor: string, ref: string, summary: string, payload?: unknown): TimelineEvent {
    return this.tx(() => this.insertTimeline(kind, actor, ref, summary, payload))
  }

  timeline(limit?: number): TimelineEvent[] {
    if (limit !== undefined) {
      if (typeof limit !== 'number' || !Number.isFinite(limit)) {
        throw new InvalidInput({ message: 'limit must be a finite number', field: 'limit' })
      }
      const bounded = Math.floor(limit)
      if (bounded <= 0) return []
      return this.all<TimelineRow>(
        'SELECT * FROM timeline_events ORDER BY ts DESC, id DESC LIMIT ?',
        bounded,
      ).map((row) => this.toTimeline(row))
    }
    return this.all<TimelineRow>('SELECT * FROM timeline_events ORDER BY ts DESC, id DESC').map((row) =>
      this.toTimeline(row),
    )
  }

  // ----------------------------------------------------------- canvas/tiles

  private ensureCanvas(id: string): CanvasRow {
    const existing = this.get<CanvasRow>('SELECT * FROM canvases WHERE id = ?', id)
    if (existing) return existing
    const canvasId = requireString(id, 'id', false)
    this.run('INSERT INTO canvases(id, name) VALUES(?, ?)', canvasId, canvasId)
    return this.get<CanvasRow>('SELECT * FROM canvases WHERE id = ?', canvasId)!
  }

  canvas(id = 'default'): Canvas {
    const canvasId = requireString(id, 'id', false)
    return this.tx(() => {
      const row = this.ensureCanvas(canvasId)
      const tiles = this.all<TileRow>(
        'SELECT * FROM tiles WHERE canvas_id = ? ORDER BY z_index ASC, id ASC',
        canvasId,
      ).map((tile) => this.toTile(tile))
      const groups = this.all<GroupRow>(
        'SELECT * FROM canvas_groups WHERE canvas_id = ? ORDER BY id ASC',
        canvasId,
      ).map((group) => this.toGroup(group))
      return { id: row.id, name: row.name, viewport: parseViewport(row.viewport_json), tiles, groups }
    })
  }

  saveViewport(id: string, viewport: Viewport): void {
    const canvasId = requireString(id, 'id', false)
    if (!viewport || typeof viewport !== 'object') {
      throw new InvalidInput({ message: 'Viewport is required', field: 'viewport' })
    }
    const x = finiteNumber(viewport.x, 'x')
    const y = finiteNumber(viewport.y, 'y')
    const zoom = finiteNumber(viewport.zoom, 'zoom')
    if (zoom <= 0) throw new InvalidInput({ message: 'viewport.zoom must be positive', field: 'zoom' })
    this.tx(() => {
      this.ensureCanvas(canvasId)
      this.run(
        'UPDATE canvases SET viewport_json = ? WHERE id = ?',
        JSON.stringify({ x, y, zoom }),
        canvasId,
      )
    })
  }

  saveTile(tile: Tile): Tile {
    if (!tile || typeof tile !== 'object') {
      throw new InvalidInput({ message: 'Tile is required', field: 'tile' })
    }
    const id = requireString(tile.id, 'id', false)
    const canvasId = requireString(tile.canvas_id, 'canvas_id', false)
    if (!TILE_KINDS.includes(tile.kind)) {
      throw new InvalidInput({ message: `Unknown tile kind: ${String(tile.kind)}`, field: 'kind' })
    }
    const targetRef = requireString(tile.target_ref, 'target_ref')
    const x = finiteNumber(tile.x, 'x')
    const y = finiteNumber(tile.y, 'y')
    const w = finiteNumber(tile.w, 'w')
    const h = finiteNumber(tile.h, 'h')
    if (w <= 0 || h <= 0) {
      throw new InvalidInput({ message: 'Tile width and height must be positive', field: 'w' })
    }
    const zIndex = integerNumber(tile.z_index ?? 0, 'z_index')
    const minimized = integerNumber(tile.minimized ?? 0, 'minimized')
    if (minimized !== 0 && minimized !== 1) {
      throw new InvalidInput({ message: 'Tile minimized must be 0 or 1', field: 'minimized' })
    }
    return this.tx(() => {
      this.ensureCanvas(canvasId)
      this.run(
        `INSERT INTO tiles(id, canvas_id, kind, target_ref, x, y, w, h, z_index, minimized)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           canvas_id = excluded.canvas_id,
           kind = excluded.kind,
           target_ref = excluded.target_ref,
           x = excluded.x,
           y = excluded.y,
           w = excluded.w,
           h = excluded.h,
           z_index = excluded.z_index,
           minimized = excluded.minimized`,
        id,
        canvasId,
        tile.kind,
        targetRef,
        x,
        y,
        w,
        h,
        zIndex,
        minimized,
      )
      const row = this.get<TileRow>('SELECT * FROM tiles WHERE id = ?', id)!
      return this.toTile(row)
    })
  }

  deleteTile(id: string): void {
    this.run('DELETE FROM tiles WHERE id = ?', id)
  }

  saveGroup(group: CanvasGroup, tileIds?: readonly string[]): CanvasGroup {
    if (!group || typeof group !== 'object') {
      throw new InvalidInput({ message: 'Group is required', field: 'group' })
    }
    const id = requireString(group.id, 'id', false)
    const canvasId = requireString(group.canvas_id, 'canvas_id', false)
    const title = requireString(group.title, 'title')
    const color = requireString(group.color, 'color', false)
    if (!GROUP_COLORS.includes(color as CanvasGroup['color'])) {
      throw new InvalidInput({ message: `Unknown group color: ${color}`, field: 'color' })
    }
    const x = finiteNumber(group.x, 'x')
    const y = finiteNumber(group.y, 'y')
    const w = finiteNumber(group.w, 'w')
    const h = finiteNumber(group.h, 'h')
    if (w <= 0 || h <= 0) {
      throw new InvalidInput({ message: 'Group width and height must be positive', field: 'w' })
    }
    let ids: string[] | null = null
    if (tileIds !== undefined) {
      if (!Array.isArray(tileIds)) {
        throw new InvalidInput({ message: 'tileIds must be an array', field: 'tileIds' })
      }
      ids = Array.from(new Set(tileIds.map((tileId) => requireString(tileId, 'tileIds'))))
    }
    return this.tx(() => {
      this.ensureCanvas(canvasId)
      const previous = this.get<GroupRow>('SELECT * FROM canvas_groups WHERE id = ?', id)
      let dx = 0
      let dy = 0
      if (previous && previous.canvas_id === canvasId) {
        dx = x - previous.x
        dy = y - previous.y
      }
      this.run(
        `INSERT INTO canvas_groups(id, canvas_id, title, color, x, y, w, h)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           canvas_id = excluded.canvas_id,
           title = excluded.title,
           color = excluded.color,
           x = excluded.x,
           y = excluded.y,
           w = excluded.w,
           h = excluded.h`,
        id,
        canvasId,
        title,
        color,
        x,
        y,
        w,
        h,
      )
      if (ids && (dx !== 0 || dy !== 0)) {
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
          throw new InvalidInput({ message: 'Group offset must be finite', field: 'x' })
        }
        for (const tileId of ids) {
          const tile = this.get<{ x: number; y: number }>(
            'SELECT x, y FROM tiles WHERE id = ? AND canvas_id = ?',
            tileId,
            canvasId,
          )
          if (!tile) continue
          const nextX = tile.x + dx
          const nextY = tile.y + dy
          if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) {
            throw new InvalidInput({ message: 'Tile position must remain finite', field: 'x' })
          }
          this.run(
            'UPDATE tiles SET x = ?, y = ? WHERE id = ? AND canvas_id = ?',
            nextX,
            nextY,
            tileId,
            canvasId,
          )
        }
      }
      return this.toGroup(this.get<GroupRow>('SELECT * FROM canvas_groups WHERE id = ?', id)!)
    })
  }

  deleteGroup(id: string): void {
    const groupId = requireString(id, 'id', false)
    this.run('DELETE FROM canvas_groups WHERE id = ?', groupId)
  }

  // ---------------------------------------------------------------- search

  search(q: string): SearchHit[] {
    const query = typeof q === 'string' ? q.trim() : ''
    if (query.length === 0) return []
    const tokens = query.match(/[\p{L}\p{N}_]+/gu) ?? []
    let rows: SearchRow[] = []
    if (tokens.length > 0) {
      const match = tokens.map((token) => `"${token}"*`).join(' AND ')
      try {
        rows = this.all<SearchRow>(
          `SELECT kind, ref, title, body FROM search_fts
           WHERE search_fts MATCH ?
           ORDER BY bm25(search_fts) ASC, kind ASC, ref ASC
           LIMIT 50`,
          match,
        )
      } catch {
        rows = []
      }
    }
    if (rows.length === 0) {
      const pattern = `%${sqlEscapeLike(query)}%`
      rows = this.all<SearchRow>(
        `SELECT kind, ref, title, body FROM search_fts
         WHERE body LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\'
         ORDER BY kind ASC, ref ASC
         LIMIT 50`,
        pattern,
        pattern,
      )
    }
    return rows.map((row) => {
      const kind = row.kind as SearchHit['kind']
      let ref = row.ref
      if (kind === 'page') ref = `[[${row.ref}]]`
      else if (kind === 'commit' && !row.ref.startsWith('commit:')) ref = `commit:${row.ref}`
      return {
        kind,
        ref,
        title: row.title,
        snippet: this.makeSnippet(row.body, row.title, tokens, query),
      }
    })
  }

  private makeSnippet(body: string, title: string, tokens: readonly string[], query: string): string {
    const text = body.replace(/\s+/g, ' ').trim()
    if (text.length === 0) return title
    const lower = text.toLowerCase()
    let index = -1
    for (const token of tokens) {
      const found = lower.indexOf(token.toLowerCase())
      if (found >= 0 && (index < 0 || found < index)) index = found
    }
    if (index < 0) {
      const found = lower.indexOf(query.toLowerCase())
      if (found >= 0) index = found
    }
    if (index < 0) return text.length > 160 ? `${text.slice(0, 157)}…` : text
    const start = Math.max(0, index - 60)
    const end = Math.min(text.length, index + 100)
    return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
  }

  // ------------------------------------------------------------- backlinks

  backlinks(ref: string): Backlink[] {
    const key = requireString(ref, 'ref', false)
    let rows = this.all<{ ref: string; title: string }>(
      `SELECT source_ref AS ref, title FROM backlinks
       WHERE ref = ?
       ORDER BY source_kind ASC, source_id ASC`,
      key,
    )
    if (rows.length === 0 && !/^(#|\[\[|@|art:\/\/|commit:)/.test(key)) {
      rows = this.all<{ ref: string; title: string }>(
        `SELECT source_ref AS ref, title FROM backlinks
         WHERE ref = ?
         ORDER BY source_kind ASC, source_id ASC`,
        `[[${key}]]`,
      )
    }
    return rows
  }

  // ---------------------------------------------------------------- state

  state(): ProjectState {
    return {
      canvas: this.canvas('default'),
      pages: this.pages(),
      tickets: this.tickets(),
      workstreams: this.workstreams(),
      messages: this.messages(),
      timeline: this.timeline(),
    }
  }
}

export class HubService extends Context.Service<HubService, Hub>()('cairn/HubService') {}

export const hubLayer = (root: string): Layer.Layer<HubService> =>
  Layer.effect(
    HubService,
    Effect.acquireRelease(
      Effect.sync(() => new Hub(root)),
      (hub) => Effect.sync(() => hub.close()),
    ),
  )
