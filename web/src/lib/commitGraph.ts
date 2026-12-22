import type { GraphCommit } from '../../../packages/shared'

export interface GraphPoint {
  lane: number
  y: number
}

export interface GraphNode {
  hash: string
  lane: number
}

export interface GraphPath {
  lane: number
  kind: 'through' | 'incoming' | 'outgoing' | 'dangling'
  from: GraphPoint
  to: GraphPoint
}

export interface CommitGraphLayout {
  lanes: number
  nodes: GraphNode[]
  paths: GraphPath[]
}

const EMPTY_SKIP: ReadonlySet<number> = new Set()

export function layoutCommitGraph(commits: readonly GraphCommit[]): CommitGraphLayout {
  if (commits.length === 0) return { lanes: 0, nodes: [], paths: [] }

  const positions = new Map<string, number>()
  for (let i = 0; i < commits.length; i++) positions.set(commits[i]!.hash, i)

  const active: (string | null)[] = []
  const nodes: GraphNode[] = []
  const paths: GraphPath[] = []
  let lanes = 0

  const allocate = (skip: ReadonlySet<number> = EMPTY_SKIP): number => {
    for (let i = 0; i < active.length; i++) {
      if (!skip.has(i) && active[i] === null) return i
    }
    active.push(null)
    return active.length - 1
  }
  const trackLanes = (): void => {
    if (active.length > lanes) lanes = active.length
  }

  for (let row = 0; row < commits.length; row++) {
    const commit = commits[row]!
    const incoming: number[] = []
    for (let lane = 0; lane < active.length; lane++) {
      const expected = active[lane]
      if (expected == null) continue
      if (expected === commit.hash) incoming.push(lane)
      else {
        paths.push({
          lane,
          kind: 'through',
          from: { lane, y: row },
          to: { lane, y: row + 1 },
        })
      }
    }

    let lane: number
    if (incoming.length > 0) {
      lane = incoming[0]!
      for (const other of incoming.slice(1)) {
        active[other] = null
        paths.push({
          lane: other,
          kind: 'incoming',
          from: { lane: other, y: row },
          to: { lane, y: row + 0.5 },
        })
      }
      active[lane] = null
      paths.push({
        lane,
        kind: 'incoming',
        from: { lane, y: row },
        to: { lane, y: row + 0.5 },
      })
    } else {
      lane = allocate()
      active[lane] = null
    }
    nodes.push({ hash: commit.hash, lane })
    trackLanes()

    const reserved = new Set<number>([lane])
    for (let p = 0; p < commit.parents.length; p++) {
      const parent = commit.parents[p]!
      const parentLane = p === 0 ? lane : allocate(reserved)
      reserved.add(parentLane)
      const known = (positions.get(parent) ?? -1) > row
      if (known) active[parentLane] = parent
      trackLanes()
      paths.push({
        lane: parentLane,
        kind: known ? 'outgoing' : 'dangling',
        from: { lane, y: row + 0.5 },
        to: { lane: parentLane, y: known ? row + 1 : row + 0.85 },
      })
    }
    trackLanes()
  }

  return { lanes, nodes, paths }
}
