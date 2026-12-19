export type LinkKind = 'ticket' | 'page' | 'workstream' | 'art' | 'commit'

export interface ParsedLink {
  /** Canonical form: '#1', '[[slug]]', '@ws', 'art://id' or 'commit:sha'. */
  readonly ref: string
  readonly kind: LinkKind
  readonly raw: string
  readonly start: number
  readonly end: number
}

/**
 * Marks the characters of `text` that belong to Markdown code spans or
 * fenced code blocks. Cross-links inside code are not links.
 */
export function markdownCodeMask(text: string): boolean[] {
  const mask = new Array<boolean>(text.length).fill(false)
  const lines = text.split('\n')
  let offset = 0
  let fence: { char: string; length: number } | null = null

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex] ?? ''
    const lineStart = offset
    const lineEnd = lineStart + line.length
    offset = lineEnd + 1

    if (fence !== null) {
      for (let i = lineStart; i < lineEnd; i++) mask[i] = true
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (close && close[1] && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null
      }
      continue
    }

    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (open && open[1]) {
      fence = { char: open[1][0]!, length: open[1].length }
      for (let i = lineStart; i < lineEnd; i++) mask[i] = true
      continue
    }

    let i = 0
    while (i < line.length) {
      if (line[i] !== '`') {
        i++
        continue
      }
      let run = 1
      while (line[i + run] === '`') run++
      let j = i + run
      let found = -1
      while (j < line.length) {
        if (line[j] !== '`') {
          j++
          continue
        }
        let closeRun = 1
        while (line[j + closeRun] === '`') closeRun++
        if (closeRun === run) {
          found = j + closeRun
          break
        }
        j += closeRun
      }
      const markEnd = found === -1 ? line.length : found
      for (let k = lineStart + i; k < lineStart + markEnd; k++) mask[k] = true
      i = markEnd
    }
  }
  return mask
}

const LINK_RE =
  /\[\[([^[\]\n]+)\]\]|art:\/\/([A-Za-z0-9][A-Za-z0-9_-]*)|commit:([0-9a-fA-F]{4,64})(?![0-9a-fA-F])|#(\d+)\b|@([A-Za-z0-9](?:[A-Za-z0-9_-]|\.[A-Za-z0-9_-])*)/g

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}

function canonicalPageSlug(inner: string): string | null {
  const target = inner.split('|', 1)[0]!.split('#', 1)[0]!.trim()
  if (target.length === 0 || /[[\]\n]/.test(target)) return null
  return target
}

/**
 * Finds every cross-link in `text`, in source order. Cross-links inside
 * Markdown code fences and code spans are ignored.
 */
export function scanLinks(text: string): ParsedLink[] {
  const mask = markdownCodeMask(text)
  const links: ParsedLink[] = []
  LINK_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = LINK_RE.exec(text)) !== null) {
    const raw = match[0]
    const start = match.index
    const end = start + raw.length
    let masked = false
    for (let i = start; i < end; i++) {
      if (mask[i]) {
        masked = true
        break
      }
    }
    if (masked || isEscaped(text, start)) continue

    const prev = start > 0 ? text[start - 1]! : ''
    const next = end < text.length ? text[end]! : ''

    if (match[1] !== undefined) {
      const slug = canonicalPageSlug(match[1])
      if (slug === null) continue
      links.push({ ref: `[[${slug}]]`, kind: 'page', raw, start, end })
    } else if (match[2] !== undefined) {
      if (/[\w/.-]/.test(prev)) continue
      links.push({ ref: `art://${match[2]}`, kind: 'art', raw, start, end })
    } else if (match[3] !== undefined) {
      if (/[\w/.-]/.test(prev)) continue
      links.push({ ref: `commit:${match[3].toLowerCase()}`, kind: 'commit', raw, start, end })
    } else if (match[4] !== undefined) {
      if (/[\w&/#]/.test(prev)) continue
      links.push({ ref: `#${match[4].replace(/^0+(?=\d)/, '')}`, kind: 'ticket', raw, start, end })
    } else if (match[5] !== undefined) {
      if (/[\w@./-]/.test(prev) || next === '/') continue
      links.push({ ref: `@${match[5]}`, kind: 'workstream', raw, start, end })
    }
  }
  return links
}

/**
 * Returns the distinct canonical cross-links referenced by `text`, in order of
 * first appearance. This is what the backlinks index consumes.
 */
export function parseLinks(text: string): ParsedLink[] {
  const seen = new Set<string>()
  const unique: ParsedLink[] = []
  for (const link of scanLinks(text)) {
    if (seen.has(link.ref)) continue
    seen.add(link.ref)
    unique.push(link)
  }
  return unique
}

export function linkKindForRef(ref: string): LinkKind {
  if (ref.startsWith('#')) return 'ticket'
  if (ref.startsWith('[[')) return 'page'
  if (ref.startsWith('@')) return 'workstream'
  if (ref.startsWith('art://')) return 'art'
  return 'commit'
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function renderLinkChip(ref: string): string {
  const kind = linkKindForRef(ref)
  const href = ref.startsWith('#')
    ? ref
    : ref.startsWith('[[') && ref.endsWith(']]')
      ? `#${ref.slice(2, -2).trim()}`
      : `#${ref}`
  return `<a class="chip chip-${kind}" data-ref="${escapeHtml(ref)}" href="${escapeHtml(href)}">${escapeHtml(ref)}</a>`
}
