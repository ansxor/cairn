import * as S from 'effect/Schema'

type Editable<T> = { -readonly [Key in keyof T]: T[Key] }
const id = S.Int.check(S.isGreaterThan(0))
const rev = S.Int.check(S.isGreaterThanOrEqualTo(0))
const bit = S.Int.check(S.isBetween({ minimum: 0, maximum: 1 }))
const size = S.Finite.check(S.isGreaterThan(0))
const priority = S.Int.check(S.isBetween({ minimum: 0, maximum: 3 }))
const labels = S.mutable(S.Array(S.String))
const deps = S.mutable(S.Array(id))
const title = S.String.check(S.isPattern(/\S/))
const slug = S.String.check(S.isPattern(/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*(?:\/[\p{L}\p{N}_-][\p{L}\p{N}_.-]*)*$/u))

export const PageKindSchema = S.Literals(['markdown', 'artboard', 'html_widget', 'diagram'])
export type PageKind = typeof PageKindSchema.Type
export const PageSchema = S.Struct({
  id, slug, title, kind: PageKindSchema, body: S.String, rev: id, pinned: bit, updated_at: S.Int,
})
export type Page = Editable<typeof PageSchema.Type>
export const PageInputSchema = S.Struct({
  slug, body: S.String, title: S.optional(title), kind: S.optional(PageKindSchema), pinned: S.optional(bit),
  author: S.optional(S.String), summary: S.optional(S.String), expected_rev: S.optional(rev),
})
export type PageInput = Editable<typeof PageInputSchema.Type>
export const RevisionSchema = S.Struct({
  id, page_id: id, rev: id, author: S.String, summary: S.String, body: S.String, created_at: S.Int,
})
export type Revision = Editable<typeof RevisionSchema.Type>
export const AssetSchema = S.Struct({
  id: S.NonEmptyString, sha256: S.String.check(S.isPattern(/^[a-f0-9]{64}$/)), filename: S.String,
  mime: S.String, width: S.NullOr(S.Int), height: S.NullOr(S.Int), created_by: S.String, created_at: S.Int,
})
export type Asset = Editable<typeof AssetSchema.Type>

export const TicketStatusSchema = S.Literals(['open', 'claimed', 'review', 'done', 'dropped'])
export type TicketStatus = typeof TicketStatusSchema.Type
export const TicketSchema = S.Struct({
  id, title, body: S.String, status: TicketStatusSchema, priority, labels, claimed_by: S.NullOr(S.String),
  checkout_id: S.NullOr(S.String), acceptance: S.String, created_at: S.Int, updated_at: S.Int, deps,
})
export type Ticket = Editable<typeof TicketSchema.Type>
const ticketFields = {
  body: S.optional(S.String), priority: S.optional(priority), labels: S.optional(labels), acceptance: S.optional(S.String),
}
export const TicketInputSchema = S.Struct({ title, ...ticketFields, deps: S.optional(deps) })
export type TicketInput = Editable<typeof TicketInputSchema.Type>
export const TicketPatchSchema = S.Struct({ ...ticketFields, title: S.optional(title), status: S.optional(TicketStatusSchema) })
export type TicketPatch = Editable<typeof TicketPatchSchema.Type>
export const TicketCommentSchema = S.Struct({ id, ticket_id: id, author: S.String, body: S.String, created_at: S.Int })
export type TicketComment = Editable<typeof TicketCommentSchema.Type>

export const BackendSchema = S.Literals(['git-worktree', 'jj', 'ovnfs'])
export type Backend = typeof BackendSchema.Type
export const WorkstreamSchema = S.Struct({
  id: S.NonEmptyString, name: S.String, backend: BackendSchema, path: S.String, branch: S.String, base_rev: S.String,
  ticket_id: S.NullOr(id), harness_cmd: S.NullOr(S.String), status: S.Literals(['active', 'ready', 'merged', 'archived']), created_at: S.Int,
})
export type Workstream = Editable<typeof WorkstreamSchema.Type>
export const MessageSchema = S.Struct({ to: S.NonEmptyString, body: S.NonEmptyString })
export const AgentMessageSchema = S.Struct({
  id, ts: S.Int, from_ws: S.String, to_target: S.String, kind: S.Literals(['msg', 'handoff', 'blocker', 'artifact']),
  body: S.String, read_at: S.NullOr(S.Int),
})
export type AgentMessage = Editable<typeof AgentMessageSchema.Type>
export const TimelineEventSchema = S.Struct({
  id, ts: S.Int, kind: S.String, actor: S.String, ref_id: S.String, summary: S.String, payload_json: S.String,
})
export type TimelineEvent = Editable<typeof TimelineEventSchema.Type>

export const ViewportSchema = S.Struct({ x: S.Finite, y: S.Finite, zoom: size })
export type Viewport = Editable<typeof ViewportSchema.Type>
export const TileKindSchema = S.Literals(['agent', 'terminal', 'page', 'ticket', 'ticket_board', 'diff', 'timeline', 'artboard', 'board'])
export type TileKind = typeof TileKindSchema.Type
export const TileSchema = S.Struct({
  id: S.NonEmptyString, canvas_id: S.NonEmptyString, kind: TileKindSchema, target_ref: S.String,
  x: S.Finite, y: S.Finite, w: size, h: size, z_index: S.Int, minimized: bit,
})
export type Tile = Editable<typeof TileSchema.Type>
export const CanvasSchema = S.Struct({ id: S.NonEmptyString, name: S.String, viewport: ViewportSchema, tiles: S.mutable(S.Array(TileSchema)) })
export type Canvas = Editable<typeof CanvasSchema.Type>
export const SearchHitSchema = S.Struct({ kind: S.Literals(['page', 'ticket', 'tile', 'commit']), ref: S.String, title: S.String, snippet: S.String })
export type SearchHit = typeof SearchHitSchema.Type
export const BacklinkSchema = S.Struct({ ref: S.String, title: S.String })
export type Backlink = typeof BacklinkSchema.Type
export const PageViewSchema = S.Struct({ page: PageSchema, html: S.String, backlinks: S.mutable(S.Array(BacklinkSchema)) })
export type PageView = typeof PageViewSchema.Type
export const ProjectStateSchema = S.Struct({
  canvas: CanvasSchema, pages: S.mutable(S.Array(PageSchema)), tickets: S.mutable(S.Array(TicketSchema)),
  workstreams: S.mutable(S.Array(WorkstreamSchema)), messages: S.mutable(S.Array(AgentMessageSchema)), timeline: S.mutable(S.Array(TimelineEventSchema)),
})
export type ProjectState = Editable<typeof ProjectStateSchema.Type>

export const FileDiffSchema = S.Struct({
  path: S.String, status: S.String, additions: S.Int, deletions: S.Int,
  hunks: S.mutable(S.Array(S.Struct({ header: S.String, lines: S.mutable(S.Array(S.String)) }))),
})
export type FileDiff = Editable<typeof FileDiffSchema.Type>
export const DiffSchema = S.Struct({ ahead: S.Int, behind: S.Int, files: S.mutable(S.Array(FileDiffSchema)) })
export type Diff = Editable<typeof DiffSchema.Type>
export const CheckResultSchema = S.Struct({ ok: S.Boolean, output: S.String })
export type CheckResult = typeof CheckResultSchema.Type
export const DriverSchema = S.Literals(['omp-rpc', 'omp-rpc-ui', 'acp', 'pty'])
export type Driver = typeof DriverSchema.Type
export const RoleSchema = S.Literals(['director', 'worker'])
export type Role = typeof RoleSchema.Type
export const SpawnSchema = S.Struct({
  driver: DriverSchema, cmd: S.optional(S.String), role: S.optional(RoleSchema), prompt: S.optional(S.String),
  ticket_id: S.optional(id), backend: S.optional(BackendSchema), workstream_id: S.optional(S.NonEmptyString),
})
export type Spawn = Editable<typeof SpawnSchema.Type>
export const AgentEventSchema = S.Union([
  S.Struct({ type: S.Literal('AssistantDelta'), text: S.String }),
  S.Struct({ type: S.Literal('ToolCall'), id: S.String, name: S.String, input: S.optional(S.String), output: S.optional(S.String), diff: S.optional(S.String), done: S.optional(S.Boolean) }),
  S.Struct({ type: S.Literal('ApprovalRequest'), id: S.String, text: S.String }),
  S.Struct({ type: S.Literal('StatusChange'), status: S.Literals(['working', 'blocked', 'waiting-approval', 'idle', 'exited']), detail: S.optional(S.String) }),
  S.Struct({ type: S.Literal('CostUpdate'), cost: S.Finite, tokens: S.Finite }),
  S.Struct({ type: S.Literal('TerminalOutput'), data: S.String }),
])
export type AgentEvent = Editable<typeof AgentEventSchema.Type>
const dimension = S.Int.check(S.isBetween({ minimum: 1, maximum: 65535 }))
export const AgentCommandSchema = S.Union([
  S.Struct({ type: S.Literal('input'), text: S.String }),
  S.Struct({ type: S.Literal('resize'), cols: dimension, rows: dimension }),
  S.Struct({ type: S.Literal('approval'), id: S.String, approve: S.Boolean }),
  S.Struct({ type: S.Literal('stop') }),
])
export type AgentCommand = typeof AgentCommandSchema.Type
export interface AgentOptions { root: string; url: string; workstream: Workstream; driver: Driver; cmd?: string; prompt?: string; role: Role; mcpServers?: Record<string, unknown> }
export interface AgentDriver { send(command: AgentCommand): void; close(): void }
export const ServerEventSchema = S.Union([
  S.Struct({ type: S.Literal('refresh') }),
  S.Struct({ type: S.Literal('agent'), id: S.NonEmptyString, event: AgentEventSchema }),
])
export type ServerEvent = typeof ServerEventSchema.Type
export const ClientEventSchema = S.Struct({ type: S.Literal('agent'), id: S.NonEmptyString, command: AgentCommandSchema })
export type ClientEvent = typeof ClientEventSchema.Type
