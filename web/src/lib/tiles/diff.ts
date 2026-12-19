import type { FileDiff } from '../../../../packages/shared'

export interface SideLine {
  num: number
  text: string
  kind: 'context' | 'add' | 'del'
}

export interface SideRow {
  left: SideLine | null
  right: SideLine | null
  kind: 'context' | 'add' | 'del' | 'change'
}

export interface DiffBlock {
  header: string
  rows: SideRow[]
}

const HUNK_RANGE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

function parseHunkHeader(line: string, fallbackOld: number, fallbackNew: number): { old: number; next: number } {
  const match = HUNK_RANGE.exec(line)
  if (!match) return { old: fallbackOld, next: fallbackNew }
  return { old: Number(match[1]), next: Number(match[2]) }
}

export function buildDiffBlocks(hunks: FileDiff['hunks']): DiffBlock[] {
  return hunks.map((hunk) => {
    const rawLines = hunk.lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
    let header = hunk.header.trim()
    if (!header) {
      const firstHeader = rawLines.find((line) => line.startsWith('@@'))
      if (firstHeader) header = firstHeader.trim()
    }
    let oldLine = 1
    let newLine = 1
    const parsedHeader = parseHunkHeader(header, oldLine, newLine)
    oldLine = parsedHeader.old
    newLine = parsedHeader.next
    const rows: SideRow[] = []
    let index = 0
    while (index < rawLines.length) {
      const line = rawLines[index]!
      if (line.startsWith('@@')) {
        const parsed = parseHunkHeader(line, oldLine, newLine)
        oldLine = parsed.old
        newLine = parsed.next
        index++
        continue
      }
      if (line.startsWith('\\')) {
        index++
        continue
      }
      if (line.startsWith('-') || line.startsWith('+')) {
        const minus: string[] = []
        const plus: string[] = []
        while (index < rawLines.length) {
          const current = rawLines[index]!
          if (current.startsWith('-')) {
            minus.push(current.slice(1))
            index++
          } else if (current.startsWith('+')) {
            plus.push(current.slice(1))
            index++
          } else if (current.startsWith('\\')) {
            index++
          } else {
            break
          }
        }
        const count = Math.max(minus.length, plus.length)
        for (let pair = 0; pair < count; pair++) {
          const left: SideLine | null =
            pair < minus.length ? { num: oldLine++, text: minus[pair]!, kind: 'del' } : null
          const right: SideLine | null =
            pair < plus.length ? { num: newLine++, text: plus[pair]!, kind: 'add' } : null
          rows.push({
            left,
            right,
            kind: left && right ? 'change' : left ? 'del' : 'add',
          })
        }
        continue
      }
      const text = line.startsWith(' ') ? line.slice(1) : line
      rows.push({
        left: { num: oldLine++, text, kind: 'context' },
        right: { num: newLine++, text, kind: 'context' },
        kind: 'context',
      })
      index++
    }
    return { header, rows }
  })
}

export interface InlineDiffLine {
  kind: 'add' | 'del' | 'hunk' | 'meta' | 'context'
  text: string
}

export function parseInlineDiff(diff: string): InlineDiffLine[] {
  return diff.split('\n').map((rawLine) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line.startsWith('@@')) return { kind: 'hunk', text: line }
    if (
      line.startsWith('+++') ||
      line.startsWith('---') ||
      line.startsWith('diff ') ||
      line.startsWith('index ') ||
      line.startsWith('new file') ||
      line.startsWith('deleted file') ||
      line.startsWith('rename ')
    ) {
      return { kind: 'meta', text: line }
    }
    if (line.startsWith('+')) return { kind: 'add', text: line }
    if (line.startsWith('-')) return { kind: 'del', text: line }
    return { kind: 'context', text: line }
  })
}

export function fileStatusLetter(status: string): string {
  switch (status.toLowerCase()) {
    case 'added':
    case 'add':
      return 'A'
    case 'modified':
    case 'modify':
    case 'm':
      return 'M'
    case 'deleted':
    case 'delete':
    case 'd':
      return 'D'
    case 'renamed':
    case 'rename':
      return 'R'
    case 'copied':
      return 'C'
    case 'untracked':
      return '?'
    default:
      return status ? status.charAt(0).toUpperCase() : '?'
  }
}
