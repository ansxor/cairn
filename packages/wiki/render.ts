import hljs from 'highlight.js'
import { Marked, type Tokens } from 'marked'
import sanitizeHtml from 'sanitize-html'
import { z } from 'zod'
import type { Hub } from '../core'
import type { Page, Ticket } from '../shared'
import { escapeHtml, markdownCodeMask, renderLinkChip, scanLinks } from './links'

const markdown = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    code(token: Tokens.Code): string {
      const lang = (token.lang ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''
      if (lang === 'mermaid' || lang === 'statechart') {
        const diagram = lang === 'statechart' ? ' data-diagram="statechart"' : ''
        return `<pre class="mermaid"${diagram}>${escapeHtml(token.text)}</pre>\n`
      }
      if (lang.length > 0 && hljs.getLanguage(lang)) {
        const rendered = hljs.highlight(token.text, { language: lang, ignoreIllegals: true }).value
        return `<pre><code class="hljs language-${escapeHtml(lang)}">${rendered}</code></pre>\n`
      }
      const cls = lang.length > 0 ? ` class="language-${escapeHtml(lang)}"` : ''
      return `<pre><code${cls}>${escapeHtml(token.text)}</code></pre>\n`
    },
    image(token: Tokens.Image): string {
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : ''
      if (token.href.startsWith('art://')) {
        const id = token.href.slice('art://'.length)
        return `<img src="/api/assets/${encodeURIComponent(id)}" alt="${escapeHtml(token.text)}"${title} loading="lazy">`
      }
      return `<img src="${escapeHtml(token.href)}" alt="${escapeHtml(token.text)}"${title} loading="lazy">`
    },
  },
})

interface QueryArgs {
  statuses: string[]
  labels: string[]
  priority: number | null
  limit: number | null
}

function parseQueryArgs(raw: string): QueryArgs {
  const statuses: string[] = []
  const labels: string[] = []
  let priority: number | null = null
  let limit: number | null = null
  const args = raw.trim()
  if (args.length > 0) {
    for (const part of args.matchAll(/([A-Za-z_][\w-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g)) {
      const key = part[1]!.toLowerCase()
      const value = part[2] ?? part[3] ?? part[4] ?? ''
      if (key === 'status' || key === 'statuses') {
        for (const item of value.split(',')) if (item.trim().length > 0) statuses.push(item.trim())
      } else if (key === 'label' || key === 'labels') {
        for (const item of value.split(',')) if (item.trim().length > 0) labels.push(item.trim())
      } else if (key === 'priority') {
        const parsed = Number(value)
        if (Number.isFinite(parsed)) priority = parsed
      } else if (key === 'limit') {
        const parsed = Number.parseInt(value, 10)
        if (Number.isFinite(parsed) && parsed >= 0) limit = parsed
      }
    }
  }
  return { statuses, labels, priority, limit }
}

function filterTickets(tickets: Ticket[], query: QueryArgs): Ticket[] {
  let filtered = tickets.filter((ticket) => {
    if (query.statuses.length > 0 && !query.statuses.includes(ticket.status)) return false
    if (query.priority !== null && ticket.priority !== query.priority) return false
    return query.labels.every((label) => ticket.labels.includes(label))
  })
  filtered = [...filtered].sort((a, b) => a.priority - b.priority || a.id - b.id)
  if (query.limit !== null) filtered = filtered.slice(0, query.limit)
  return filtered
}

function renderTicketQuery(hub: Hub, rawArgs: string, rawSource: string): string {
  const query = parseQueryArgs(rawArgs)
  const rows = filterTickets(hub.tickets(), query)
    .map((ticket) => {
      const labels = ticket.labels.map((label) => `<span class="label">${escapeHtml(label)}</span>`).join(' ')
      return (
        `<tr data-ticket="${ticket.id}">` +
        `<td>${renderLinkChip(`#${ticket.id}`)}</td>` +
        `<td>${escapeHtml(ticket.status)}</td>` +
        `<td>${ticket.priority}</td>` +
        `<td>${escapeHtml(ticket.title)}</td>` +
        `<td>${labels}</td>` +
        `</tr>`
      )
    })
    .join('')
  const body = rows.length > 0 ? rows : '<tr><td colspan="5">No tickets</td></tr>'
  return (
    `<section class="ticket-query" data-query="${escapeHtml(rawSource)}">` +
    `<table class="tickets"><thead><tr><th>ID</th><th>Status</th><th>Priority</th><th>Title</th><th>Labels</th></tr></thead>` +
    `<tbody>${body}</tbody></table></section>`
  )
}

function preprocessMarkdown(hub: Hub, source: string): string {
  const mask = markdownCodeMask(source)
  const destinations: Array<{ start: number; end: number }> = []
  for (const match of source.matchAll(/\]\([^)\n]*\)/g)) {
    const start = match.index ?? 0
    destinations.push({ start: start + 1, end: start + match[0].length })
  }
  for (const match of source.matchAll(/<[^>\n]*>/g)) {
    const start = match.index ?? 0
    destinations.push({ start, end: start + match[0].length })
  }
  const inDestination = (start: number, end: number): boolean =>
    destinations.some((range) => start >= range.start && end <= range.end)

  const queries: Array<{ start: number; end: number; html: string }> = []
  for (const match of source.matchAll(/\{\{\s*tickets\b([^}]*)\}\}/g)) {
    const start = match.index ?? 0
    const end = start + match[0].length
    let masked = false
    for (let i = start; i < end; i++) {
      if (mask[i]) {
        masked = true
        break
      }
    }
    if (!masked) queries.push({ start, end, html: renderTicketQuery(hub, match[1] ?? '', match[0]) })
  }
  const events: Array<{ start: number; end: number; html: string }> = []
  for (const query of queries) events.push(query)
  for (const link of scanLinks(source)) {
    if (!inDestination(link.start, link.end)) {
      events.push({ start: link.start, end: link.end, html: renderLinkChip(link.ref) })
    }
  }
  events.sort((a, b) => a.start - b.start || b.end - a.end)

  let output = ''
  let cursor = 0
  for (const event of events) {
    if (event.start < cursor) continue
    output += source.slice(cursor, event.start)
    output += event.html
    cursor = event.end
  }
  output += source.slice(cursor)
  return output
}

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'a',
    'p',
    'br',
    'hr',
    'em',
    'strong',
    'del',
    'code',
    'pre',
    'blockquote',
    'ul',
    'ol',
    'li',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
    'img',
    'span',
    'sup',
    'sub',
    'input',
    'section',
  ],
  allowedAttributes: {
    a: ['href', 'data-ref', 'class', 'title', 'rel', 'target'],
    img: ['src', 'alt', 'title', 'width', 'height', 'class', 'loading'],
    pre: ['class', 'data-diagram'],
    code: ['class'],
    span: ['class'],
    th: ['align'],
    td: ['align'],
    input: ['type', 'checked', 'disabled', 'class'],
    ol: ['start'],
    li: ['class'],
    section: ['class', 'data-query'],
    table: ['class'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['http', 'https'] },
  allowProtocolRelative: false,
  transformTags: {
    img(tagName, attribs) {
      const raw = attribs.src ?? ''
      let src = ''
      if (raw.startsWith('art://')) src = `/api/assets/${encodeURIComponent(raw.slice('art://'.length))}`
      else if (raw.startsWith('/api/assets/') || raw.startsWith('https://') || raw.startsWith('http://')) src = raw
      return { tagName, attribs: { ...attribs, src } }
    },
    a(tagName, attribs) {
      const next = { ...attribs }
      if (next.href !== undefined && /^\s*javascript:/i.test(next.href)) delete next.href
      return { tagName, attribs: next }
    },
  },
  exclusiveFilter(frame) {
    if (frame.tag === 'img' && !(frame.attribs.src ?? '').trim()) return true
    return false
  },
}

function renderMarkdown(hub: Hub, source: string): string {
  const expanded = preprocessMarkdown(hub, source)
  const raw = markdown.parse(expanded, { async: false })
  return sanitizeHtml(raw, SANITIZE_OPTIONS)
}

const ArtboardPin = z.record(z.string(), z.unknown())
const ArtboardDocument = z.union([
  z.array(z.unknown()),
  z.object({ items: z.array(z.unknown()).optional(), pins: z.array(z.unknown()).optional() }),
])

function artboardItems(parsed: unknown): unknown[] {
  const document = ArtboardDocument.safeParse(parsed)
  if (!document.success) return []
  if (Array.isArray(document.data)) return document.data
  return document.data.items ?? document.data.pins ?? []
}

function renderArtboard(body: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return `<div class="artboard artboard-invalid"><pre>${escapeHtml(body)}</pre></div>`
  }
  const items = artboardItems(parsed)

  const pins = items
    .map((item, index) => {
      const pin = ArtboardPin.safeParse(item)
      if (!pin.success) return ''
      const record = pin.data
      const x = Number.isFinite(Number(record.x)) ? Number(record.x) : 24
      const y = Number.isFinite(Number(record.y)) ? Number(record.y) : 24
      const w = Number.isFinite(Number(record.w)) ? Math.max(40, Number(record.w)) : 260
      const captionValue = record.caption ?? record.text ?? record.note
      const caption = typeof captionValue === 'string' && captionValue.length > 0
        ? `<figcaption>${escapeHtml(captionValue)}</figcaption>`
        : ''
      const rawRef = record.art ?? record.artId ?? record.asset ?? record.src ?? record.image
      let src = ''
      if (typeof rawRef === 'string') {
        if (rawRef.startsWith('art://')) src = `/api/assets/${encodeURIComponent(rawRef.slice('art://'.length))}`
        else if (rawRef.startsWith('/api/assets/')) src = rawRef
        else if (/^[A-Za-z0-9_-]+$/.test(rawRef)) src = `/api/assets/${encodeURIComponent(rawRef)}`
      }
      const altValue = record.alt ?? record.label ?? ''
      const alt = typeof altValue === 'string' ? altValue : ''
      const media = src.length > 0
        ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy">`
        : ''
      const h = Number.isFinite(Number(record.h)) ? `min-height:${Math.max(40, Number(record.h))}px;` : ''
      return (
        `<figure class="art-pin" data-index="${index}" style="left:${x}px;top:${y}px;width:${w}px;${h}">` +
        media +
        caption +
        `</figure>`
      )
    })
    .join('')
  return `<div class="artboard">${pins}</div>`
}

function renderHtmlWidget(body: string): string {
  const srcdoc = body
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\r/g, '&#13;')
    .replace(/\n/g, '&#10;')
  return `<iframe class="widget-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${srcdoc}"></iframe>`
}

export async function renderPage(hub: Hub, page: Page): Promise<string> {
  switch (page.kind) {
    case 'markdown':
      return renderMarkdown(hub, page.body)
    case 'diagram':
      return `<pre class="mermaid">${escapeHtml(page.body)}</pre>`
    case 'html_widget':
      return renderHtmlWidget(page.body)
    case 'artboard':
      return renderArtboard(page.body)
    default:
      return renderMarkdown(hub, page.body)
  }
}
