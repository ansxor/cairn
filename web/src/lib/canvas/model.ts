import { SvelteMap } from 'svelte/reactivity'
import type { ProjectState, Tile, TileKind } from '../../../../packages/shared'
import type { IconName } from './icons'
import type { Rect } from './math'
import { TILE_HEADER_H } from './math'
import { ticketNumber } from './refs'

export interface TileKindInfo {
  kind: TileKind
  label: string
  description: string
}

export const TILE_KINDS: readonly TileKindInfo[] = [
  { kind: 'agent', label: 'Agent', description: 'Spawn a structured coding agent in an isolated checkout' },
  { kind: 'terminal', label: 'Terminal', description: 'Spawn a raw PTY terminal (shell or custom command)' },
  { kind: 'page', label: 'Page', description: 'Markdown, diagram, or custom wiki page' },
  { kind: 'ticket', label: 'Ticket', description: 'Single ticket detail with dependencies and comments' },
  { kind: 'ticket_board', label: 'Ticket board', description: 'Kanban board across the ticket DAG' },
  { kind: 'diff', label: 'Diff', description: 'Live workstream diff with review and merge actions' },
  { kind: 'timeline', label: 'Timeline', description: 'Unified fossil-style project history' },
  { kind: 'artboard', label: 'Artboard', description: 'Visual pinboard for reference art and screenshots' },
  { kind: 'board', label: 'Board', description: 'Shared inter-agent message channel' },
  { kind: 'qcs', label: 'QCS chat', description: 'Follow a live SBS2 discussion from ContentAPI' },
]

const DEFAULT_SIZES: Record<TileKind, { w: number; h: number }> = {
  agent: { w: 620, h: 440 },
  terminal: { w: 640, h: 420 },
  page: { w: 720, h: 560 },
  ticket: { w: 520, h: 440 },
  ticket_board: { w: 920, h: 600 },
  diff: { w: 760, h: 540 },
  timeline: { w: 680, h: 520 },
  artboard: { w: 720, h: 540 },
  board: { w: 560, h: 480 },
  qcs: { w: 520, h: 540 },
}

export function defaultTileSize(kind: TileKind): { w: number; h: number } {
  const size = DEFAULT_SIZES[kind] ?? { w: 480, h: 360 }
  return { w: size.w, h: size.h }
}

export function tileKindLabel(kind: TileKind): string {
  return TILE_KINDS.find((entry) => entry.kind === kind)?.label ?? kind
}

export function tileRect(tile: Tile): Rect {
  return {
    x: tile.x,
    y: tile.y,
    w: tile.w,
    h: tile.minimized ? TILE_HEADER_H : tile.h,
  }
}

export interface TileMeta {
  label: string
  sub: string
  mediaIcon?: IconName
}

export const mediaTitles = new SvelteMap<string, TileMeta>()

export function tileMeta(tile: Tile, state: ProjectState): TileMeta {
  const ref = tile.target_ref
  switch (tile.kind) {
    case 'page': {
      const page = state.pages.find((p) => p.slug === ref)
      return {
        label: page?.title || ref || 'Page',
        sub: ref ? `page · ${ref}` : 'page',
      }
    }
    case 'artboard': {
      if (ref.startsWith('art://')) {
        return mediaTitles.get(tile.id) ?? { label: 'File', sub: '', mediaIcon: 'page' }
      }
      const page = state.pages.find((p) => p.slug === ref)
      return {
        label: page?.title || ref || 'Artboard',
        sub: ref ? `artboard · ${ref}` : 'artboard',
      }
    }
    case 'ticket': {
      const num = ticketNumber(ref)
      const ticket = state.tickets.find((t) => String(t.id) === num)
      if (ticket) {
        return {
          label: `#${ticket.id} ${ticket.title}`,
          sub: `ticket · ${ticket.status}${ticket.claimed_by ? ` · ${ticket.claimed_by}` : ''}`,
        }
      }
      return { label: num ? `Ticket #${num}` : 'Ticket', sub: 'ticket' }
    }
    case 'agent': {
      const ws = state.workstreams.find((w) => w.id === ref)
      if (ws) {
        return {
          label: ws.name || ws.id,
          sub: `agent · ${ws.status}`,
        }
      }
      return { label: ref || 'Agent', sub: 'agent' }
    }
    case 'terminal': {
      const ws = state.workstreams.find((w) => w.id === ref)
      if (ws) {
        return {
          label: `${ws.name || ws.id} · terminal`,
          sub: `pty · ${ws.status}${ws.branch ? ` · ${ws.branch}` : ''}`,
        }
      }
      return { label: ref || 'Terminal', sub: 'pty' }
    }
    case 'diff': {
      const ws = state.workstreams.find((w) => w.id === ref)
      if (ws) {
        return {
          label: `Diff · ${ws.name || ws.id}`,
          sub: `diff · ${ws.branch || ws.id}`,
        }
      }
      return { label: ref ? `Diff · ${ref}` : 'Diff', sub: 'diff' }
    }
    case 'ticket_board':
      return {
        label: 'Ticket board',
        sub: `${state.tickets.length} ticket${state.tickets.length === 1 ? '' : 's'}`,
      }
    case 'timeline':
      return {
        label: 'Timeline',
        sub: `${state.timeline.length} event${state.timeline.length === 1 ? '' : 's'}`,
      }
    case 'qcs':
      return { label: `QCS · #${ref.split('/').at(-1)}`, sub: URL.canParse(ref) ? new URL(ref).host : '' }
    case 'board':
      return {
        label: ref ? `Board · ${ref}` : 'Board',
        sub: 'channel',
      }
    default:
      return { label: tileKindLabel(tile.kind), sub: ref }
  }
}

export interface TileLink {
  key: string
  d: string
  kind: 'dep' | 'msg'
}

export type TileLinkPreviews = Readonly<Record<string, Rect>>

function roundCoord(value: number): number {
  return Math.round(value * 10) / 10
}

export function computeTileLinks(
  state: ProjectState,
  previews?: TileLinkPreviews | null,
): TileLink[] {
  const tiles = state.canvas.tiles
  if (!tiles.length) return []

  const rectOf = (tile: Tile): Rect => previews?.[tile.id] ?? tileRect(tile)
  const center = (tile: Tile): { x: number; y: number } => {
    const r = rectOf(tile)
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 }
  }

  const links: TileLink[] = []
  const seen = new Set<string>()

  const add = (kind: 'dep' | 'msg', a: Tile, b: Tile): void => {
    if (a.id === b.id) return
    const key = `${kind}:${[a.id, b.id].sort().join('|')}`
    if (seen.has(key)) return
    seen.add(key)
    const ca = center(a)
    const cb = center(b)
    const dir = cb.x >= ca.x ? 1 : -1
    const bend = Math.max(60, Math.abs(cb.x - ca.x) * 0.45)
    const d =
      `M ${roundCoord(ca.x)} ${roundCoord(ca.y)} ` +
      `C ${roundCoord(ca.x + bend * dir)} ${roundCoord(ca.y)}, ` +
      `${roundCoord(cb.x - bend * dir)} ${roundCoord(cb.y)}, ` +
      `${roundCoord(cb.x)} ${roundCoord(cb.y)}`
    links.push({ key, d, kind })
  }

  const ticketTiles = new Map<string, Tile>()
  for (const tile of tiles) {
    if (tile.kind !== 'ticket') continue
    const num = ticketNumber(tile.target_ref)
    if (num && !ticketTiles.has(num)) ticketTiles.set(num, tile)
  }

  for (const ws of state.workstreams) {
    if (ws.ticket_id == null) continue
    const ticketTile = ticketTiles.get(String(ws.ticket_id))
    if (!ticketTile) continue
    const agentTile = tiles.find((t) => t.kind === 'agent' && t.target_ref === ws.id)
    if (agentTile) add('dep', agentTile, ticketTile)
    const diffTile = tiles.find((t) => t.kind === 'diff' && t.target_ref === ws.id)
    if (diffTile) add('dep', diffTile, ticketTile)
  }

  const recentMessages = state.messages.slice(-24)
  for (const msg of recentMessages) {
    const from = tiles.find(
      (t) => (t.kind === 'agent' || t.kind === 'terminal') && t.target_ref === msg.from_ws,
    )
    if (!from) continue
    let to: Tile | undefined
    if (msg.to_target.startsWith('#')) {
      to =
        tiles.find((t) => t.kind === 'board' && t.target_ref === msg.to_target) ??
        tiles.find((t) => t.kind === 'board')
    } else {
      to = tiles.find(
        (t) => (t.kind === 'agent' || t.kind === 'terminal') && t.target_ref === msg.to_target,
      )
    }
    if (to) add('msg', from, to)
  }

  return links.slice(0, 40)
}

export function orderedTiles(tiles: Tile[]): Tile[] {
  return tiles
    .slice()
    .sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))
}
