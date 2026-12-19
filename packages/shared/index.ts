export type PageKind = 'markdown' | 'artboard' | 'html_widget' | 'diagram'
export interface Page { id: number; slug: string; title: string; kind: PageKind; body: string; rev: number; pinned: number; updated_at: number }
export interface PageInput { slug: string; body: string; title?: string; kind?: PageKind; pinned?: number; author?: string; summary?: string; expected_rev?: number }
export interface Revision { id: number; page_id: number; rev: number; author: string; summary: string; body: string; created_at: number }
export interface Asset { id: string; sha256: string; filename: string; mime: string; width: number | null; height: number | null; created_by: string; created_at: number }
export type TicketStatus = 'open' | 'claimed' | 'review' | 'done' | 'dropped'
export interface Ticket { id: number; title: string; body: string; status: TicketStatus; priority: number; labels: string[]; claimed_by: string | null; checkout_id: string | null; acceptance: string; created_at: number; updated_at: number; deps: number[] }
export type TicketInput = Pick<Ticket, 'title'> & Partial<Pick<Ticket, 'body' | 'priority' | 'labels' | 'acceptance' | 'deps'>>
export type TicketPatch = Partial<Omit<TicketInput, 'deps'> & Pick<Ticket, 'status'>>
export interface TicketComment { id: number; ticket_id: number; author: string; body: string; created_at: number }
export type Backend = 'git-worktree' | 'jj' | 'ovnfs'
export interface Workstream { id: string; name: string; backend: Backend; path: string; branch: string; base_rev: string; ticket_id: number | null; harness_cmd: string | null; status: 'active' | 'ready' | 'merged' | 'archived'; created_at: number }
export interface AgentMessage { id: number; ts: number; from_ws: string; to_target: string; kind: 'msg' | 'handoff' | 'blocker' | 'artifact'; body: string; read_at: number | null }
export interface TimelineEvent { id: number; ts: number; kind: string; actor: string; ref_id: string; summary: string; payload_json: string }
export interface Viewport { x: number; y: number; zoom: number }
export interface Canvas { id: string; name: string; viewport: Viewport; tiles: Tile[] }
export type TileKind = 'agent' | 'terminal' | 'page' | 'ticket' | 'ticket_board' | 'diff' | 'timeline' | 'artboard' | 'board'
export interface Tile { id: string; canvas_id: string; kind: TileKind; target_ref: string; x: number; y: number; w: number; h: number; z_index: number; minimized: number }
export interface SearchHit { kind: 'page' | 'ticket' | 'tile' | 'commit'; ref: string; title: string; snippet: string }
export interface Backlink { ref: string; title: string }
export interface PageView { page: Page; html: string; backlinks: Backlink[] }
export interface ProjectState { canvas: Canvas; pages: Page[]; tickets: Ticket[]; workstreams: Workstream[]; messages: AgentMessage[]; timeline: TimelineEvent[] }
export interface FileDiff { path: string; status: string; additions: number; deletions: number; hunks: { header: string; lines: string[] }[] }
export interface Diff { ahead: number; behind: number; files: FileDiff[] }
export interface CheckResult { ok: boolean; output: string }
export type Driver = 'omp-rpc' | 'omp-rpc-ui' | 'acp' | 'pty'
export type Role = 'director' | 'worker'
export type AgentEvent =
  | { type: 'AssistantDelta'; text: string }
  | { type: 'ToolCall'; id: string; name: string; input?: string; output?: string; diff?: string; done?: boolean }
  | { type: 'ApprovalRequest'; id: string; text: string }
  | { type: 'StatusChange'; status: 'working' | 'blocked' | 'waiting-approval' | 'idle' | 'exited'; detail?: string }
  | { type: 'CostUpdate'; cost: number; tokens: number }
  | { type: 'TerminalOutput'; data: string }
export type AgentCommand = { type: 'input'; text: string } | { type: 'resize'; cols: number; rows: number } | { type: 'approval'; id: string; approve: boolean } | { type: 'stop' }
export interface AgentOptions { root: string; url: string; workstream: Workstream; driver: Driver; cmd?: string; prompt?: string; role: Role; mcpServers?: Record<string, unknown> }
export interface AgentDriver { send(command: AgentCommand): void; close(): void }
export type ServerEvent = { type: 'refresh' } | { type: 'agent'; id: string; event: AgentEvent }
export interface ClientEvent { type: 'agent'; id: string; command: AgentCommand }
