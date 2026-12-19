import type { SearchHit, Tile, TileKind } from '../../../../packages/shared'

export interface RefTarget {
  kind: TileKind
  targetRef: string
}

export function ticketNumber(ref: string): string {
  return String(ref ?? '')
    .trim()
    .replace(/^#/, '')
    .replace(/^ticket:/i, '')
    .trim()
}

export function pageSlug(ref: string): string {
  return String(ref ?? '')
    .trim()
    .replace(/^\[\[/, '')
    .replace(/\]\]$/, '')
    .replace(/^page:/i, '')
    .trim()
}

export function resolveRef(raw: string): RefTarget | null {
  const ref = String(raw ?? '').trim()
  if (!ref) return null

  const ticket = /^(?:ticket:|#)(\d+)$/i.exec(ref)
  if (ticket) return { kind: 'ticket', targetRef: ticket[1] }

  if (/^#[A-Za-z][\w./-]*$/.test(ref)) return { kind: 'board', targetRef: ref }

  const wiki = /^\[\[([^\]]+)\]\]$/.exec(ref)
  if (wiki) {
    const slug = wiki[1].trim()
    return slug ? { kind: 'page', targetRef: slug } : null
  }

  const page = /^page:([^\s]+)$/i.exec(ref)
  if (page) return { kind: 'page', targetRef: page[1] }

  const ws = /^(?:ws:|workstream:)([\w.-]+)$/i.exec(ref)
  if (ws) return { kind: 'agent', targetRef: ws[1] }

  if (/^@[\w.-]+$/.test(ref)) return { kind: 'agent', targetRef: ref.slice(1) }

  if (ref.startsWith('art://')) {
    const id = ref.slice('art://'.length).trim()
    return id ? { kind: 'artboard', targetRef: `art://${id}` } : null
  }

  if (ref.startsWith('commit:')) {
    const sha = ref.slice('commit:'.length).trim()
    return sha ? { kind: 'timeline', targetRef: `commit:${sha}` } : null
  }

  if (/^\d+$/.test(ref)) return { kind: 'ticket', targetRef: ref }

  const slug = pageSlug(ref)
  return slug ? { kind: 'page', targetRef: slug } : null
}

export function findTileForTarget(tiles: Tile[], target: RefTarget): Tile | undefined {
  switch (target.kind) {
    case 'ticket':
      return tiles.find(
        (tile) => tile.kind === 'ticket' && ticketNumber(tile.target_ref) === target.targetRef,
      )
    case 'page':
      return tiles.find(
        (tile) => tile.kind === 'page' && pageSlug(tile.target_ref) === target.targetRef,
      )
    case 'artboard':
      return tiles.find(
        (tile) =>
          tile.kind === 'artboard' &&
          (tile.target_ref === target.targetRef ||
            pageSlug(tile.target_ref) === pageSlug(target.targetRef)),
      )
    case 'agent':
      return tiles.find(
        (tile) => tile.kind === 'agent' && tile.target_ref === target.targetRef,
      )
    case 'board': {
      const wanted = target.targetRef.replace(/^#/, '')
      return tiles.find(
        (tile) => tile.kind === 'board' && tile.target_ref.replace(/^#/, '') === wanted,
      )
    }
    case 'timeline':
      return (
        tiles.find(
          (tile) => tile.kind === 'timeline' && tile.target_ref === target.targetRef,
        ) ?? tiles.find((tile) => tile.kind === 'timeline')
      )
    case 'diff':
      return tiles.find(
        (tile) => tile.kind === 'diff' && tile.target_ref === target.targetRef,
      )
    default:
      return tiles.find(
        (tile) => tile.kind === target.kind && tile.target_ref === target.targetRef,
      )
  }
}

export type SearchHitTarget =
  | { open: 'tile'; id: string }
  | { open: 'ref'; ref: string }

export function searchHitTarget(hit: SearchHit): SearchHitTarget | null {
  const ref = String(hit.ref ?? '').trim()
  if (hit.kind === 'tile') return ref ? { open: 'tile', id: ref } : null
  if (hit.kind === 'page') {
    const slug = pageSlug(ref)
    return slug ? { open: 'ref', ref: `[[${slug}]]` } : null
  }
  if (hit.kind === 'ticket') {
    const num = ticketNumber(ref)
    return /^\d+$/.test(num) ? { open: 'ref', ref: `#${num}` } : null
  }
  if (hit.kind === 'commit') {
    const raw = ref.startsWith('commit:') ? ref.slice('commit:'.length) : ref
    const sha = raw.trim()
    return sha ? { open: 'ref', ref: `commit:${sha}` } : null
  }
  if (!ref) return null
  const resolved = resolveRef(ref)
  if (!resolved) return null
  return { open: 'ref', ref }
}
