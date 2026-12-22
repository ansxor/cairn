import { Editor, type JSONContent } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { MarkdownManager } from '@tiptap/markdown'
import type { Node } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import StarterKit from '@tiptap/starter-kit'
import { marked } from 'marked'
import { scanLinks, type ParsedLink } from '../../../../packages/wiki/links'

const extensions = [
  StarterKit.configure({
    link: { openOnClick: false, autolink: false },
    trailingNode: false,
  }),
  Image.extend({
    renderHTML({ HTMLAttributes }) {
      const src = String(HTMLAttributes.src ?? '')
      const url = src.startsWith('art://') ? `/api/assets/${encodeURIComponent(src.slice(6))}`
        : /^(https?:\/\/|\/api\/assets\/)/i.test(src) ? src : null
      return ['img', { ...HTMLAttributes, src: url, loading: 'lazy', decoding: 'async' }]
    },
  }).configure({ inline: true }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false } }),
]
const markdown = new MarkdownManager({ extensions })

export interface MarkdownSession {
  editor: Editor
  value: () => string
}

interface BlockRange {
  start: number
  end: number
  index: number
  count: number
}

// Keep the original spelling and separators of untouched blocks, including references and CRLF.
function readDocument(source: string) {
  const content: JSONContent[] = []
  const ranges: BlockRange[] = []
  const tokens = marked.lexer(source)
  const definitions = tokens.filter(t => t.type === 'def').map(t => t.raw).join('\n')
  let cursor = 0
  for (const token of tokens) {
    const start = cursor
    for (let i = token.raw.indexOf('\n'); i >= 0; i = token.raw.indexOf('\n', i + 1)) {
      const next = source.indexOf('\n', cursor)
      cursor = next < 0 ? source.length : next + 1
    }
    if (!token.raw.endsWith('\n')) {
      const newline = source.indexOf('\n', cursor)
      cursor = newline < 0 ? source.length : newline
    }
    if (token.type === 'space' || token.type === 'def') continue
    let end = cursor
    while (end > start && (source[end - 1] === '\n' || source[end - 1] === '\r')) end--
    const raw = source.slice(start, end)
    const nodes = markdown.parse(definitions ? `${raw}\n\n${definitions}` : raw).content ?? []
    if (!nodes.length) continue
    ranges.push({ start, end, index: content.length, count: nodes.length })
    for (const node of nodes) content.push(node.type === 'image' ? { type: 'paragraph', content: [node] } : node)
  }
  if (!content.length) content.push({ type: 'paragraph' })
  return { content, ranges }
}

function preserveSource(source: string, ranges: BlockRange[], original: Node) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const byNode = new Map(ranges.map(range => [original.child(range.index), range]))
  const byIndex = new Map(ranges.map(range => [range.index, range]))
  return (doc: Node) => {
    if (doc.eq(original)) return source
    let result = source.slice(0, ranges[0]?.start ?? source.length)
    let previous: BlockRange | undefined
    const gaps = new Set<number>()
    for (let index = 0; index < doc.childCount; index++) {
      const node = doc.child(index)
      const range = byNode.get(node)
      const position = range ?? (doc.childCount === original.childCount ? byIndex.get(index) : undefined)
      if (index) {
        if (previous && position && position.index === previous.index + previous.count) {
          const gap = source.slice(previous.end, position.start)
          const sameStructure = node.type === original.child(position.index).type && doc.child(index - 1).type === original.child(previous.index).type
          result += sameStructure || gap.trim() || gap.includes(newline + newline) ? gap : newline + newline
          gaps.add(position.index)
        } else result += newline + newline
      }
      previous = position
      let unchanged = Boolean(range)
      for (let i = 1; range && unchanged && i < range.count; i++) {
        unchanged = doc.maybeChild(index + i) === original.child(range.index + i)
      }
      if (range && unchanged) {
        result += source.slice(range.start, range.end)
        index += range.count - 1
      } else {
        let rendered = markdown.serialize(node.toJSON())
        if (!node.type.spec.code) rendered = rendered.replace(/\\\[\\\[(.*?)\\\]\\\]/g, (_, slug: string) => `[[${slug.replace(/\\([_*])/g, '$1')}]]`)
        result += rendered.replaceAll('\n', newline)
      }
    }
    for (let i = 1; i < ranges.length; i++) {
      if (gaps.has(ranges[i].index)) continue
      const gap = source.slice(ranges[i - 1].end, ranges[i].start)
      if (gap.trim()) result += newline + newline + gap.trim()
    }
    return result + source.slice(ranges.at(-1)?.end ?? source.length)
  }
}

type Enhance = (node: HTMLElement) => (() => void) | undefined

function previews(html: string, enhance: Enhance) {
  const template = document.createElement('template')
  template.innerHTML = html
  const queries = new Map(Array.from(template.content.querySelectorAll<HTMLElement>('[data-query]'), el => [el.dataset.query, el]))
  const cleanup = new WeakMap<HTMLElement, () => void>()
  const links = new WeakMap<Node, ParsedLink[]>()
  return (doc: Node, selected: Node | null) => {
    const items: Decoration[] = []
    doc.descendants((node, pos, parent) => {
      if (node.isText && node.text && /\[\[|[#@]|art:\/\/|commit:/.test(node.text)
        && !parent?.type.spec.code && !node.marks.some(mark => ['link', 'code'].includes(mark.type.name))) {
        let refs = links.get(node)
        if (!refs) {
          refs = scanLinks(node.text)
          links.set(node, refs)
        }
        for (const link of refs) {
          const start = pos + link.start
          const end = pos + link.end
          const inset = link.kind === 'page' ? 2 : 0
          items.push(Decoration.inline(start + inset, end - inset, { nodeName: 'a', 'data-ref': link.ref, href: '#', class: 'crosslink-chip' }))
          if (inset) {
            items.push(Decoration.inline(start, start + inset, { class: 'md-delimiter' }))
            items.push(Decoration.inline(end - inset, end, { class: 'md-delimiter' }))
          }
        }
      }
      const diagram = node.type.name === 'codeBlock' && /^(mermaid|statechart)$/i.test(node.attrs.language)
      const query = node.type.name === 'paragraph' ? queries.get(node.textContent.trim()) : null
      if (!diagram && !query) return
      if (node === selected) return false
      items.push(Decoration.node(pos, pos + node.nodeSize, { class: 'md-embedded-source' }))
      items.push(Decoration.widget(pos, (view, getPos) => {
        const container = document.createElement('div')
        container.className = 'md-embed'
        container.addEventListener('click', event => {
          if (event.target instanceof Element && event.target.closest('a, [data-ref]')) return
          const start = getPos()
          if (start === undefined || !view.editable) return
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start + 1)))
          view.focus()
        })
        if (query) container.append(query.cloneNode(true))
        else {
          const pre = document.createElement('pre')
          pre.className = 'mermaid'
          pre.textContent = node.textContent
          container.append(pre)
        }
        const destroy = enhance(container)
        if (destroy) cleanup.set(container, destroy)
        return container
      }, { key: node.type.name + node.textContent, side: -1, destroy: el => {
        if (el instanceof HTMLElement) cleanup.get(el)?.()
      } }))
      return false
    })
    return DecorationSet.create(doc, items)
  }
}

export function createMarkdownEditor(element: HTMLElement, source: string, html: string, enhance: Enhance, change: (read: () => string) => void) {
  const { content, ranges } = readDocument(source)
  const decorate = previews(html, enhance)
  let cached: DecorationSet | undefined
  let previous: Node | undefined
  let selected: Node | null = null
  let focused = false
  const editor = new Editor({
    element,
    extensions,
    content: { type: 'doc', content },
    injectCSS: false,
    editorProps: {
      attributes: { class: 'md-document', role: 'textbox', 'aria-label': 'Markdown page', 'aria-multiline': 'true', spellcheck: 'true' },
      handleDOMEvents: {
        focus(view) {
          focused = true
          view.updateState(view.state)
          return false
        },
        blur(view) {
          focused = false
          view.updateState(view.state)
          return false
        },
      },
      decorations({ doc, selection }) {
        const parent = selection.$from.parent
        const active = focused && (parent.type.spec.code || parent.textContent.includes('{{tickets')) ? parent : null
        if (previous !== doc || active !== selected) {
          previous = doc
          selected = active
          cached = decorate(doc, active)
        }
        return cached
      },
    },
    onUpdate({ editor }) {
      const doc = editor.state.doc
      change(() => serialize(doc))
    },
  })
  const serialize = preserveSource(source, ranges, editor.state.doc)
  return { editor, value: () => serialize(editor.state.doc) }
}
