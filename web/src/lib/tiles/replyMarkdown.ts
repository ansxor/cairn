import { Marked } from 'marked'

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char)
}

function formula(source: string, previous = '') {
  if (/^\$\$(?:IMG|ATT|VID|MDL|SEC)\d+\$\$/.test(source)) return
  const dollars = source.startsWith('$')
  const display = source.startsWith('$$') || source.startsWith('\\[')
  if (!dollars && !display && !source.startsWith('\\(')) return
  if (dollars && /[\w/$]$/.test(previous)) return
  if (dollars && !display && /^\$\s/.test(source)) return

  const end = dollars ? (display ? '$$' : '$') : (display ? '\\]' : '\\)')
  for (let i = end.length; i < source.length; i++) {
    const char = source[i]
    if (char === '`' || (char === '\n' && (!display || source[i + 1] === '\n'))) return
    if (source.startsWith(end, i)) {
      if (dollars && !display && (/\s/.test(source[i - 1]) || /[\w$]/.test(source[i + 1] ?? ''))) return
      if (!source.slice(end.length, i).trim()) return
      return { type: 'formula', raw: source.slice(0, i + end.length), display }
    }
    if (char === '\\') i++
  }
}

function renderFormula(raw: string, display: boolean): string {
  return `<span class=${display ? 'math-display' : 'math-inline'}>${escapeHtml(raw)}</span>`
}

const markdown = new Marked({
  gfm: true,
  breaks: true,
  extensions: [
    {
      name: 'attachmentRef',
      level: 'inline',
      start: source => source.indexOf('$$'),
      tokenizer(source) {
        const match = /^\$\$(IMG|ATT|VID|MDL|SEC)(\d+)\$\$/.exec(source)
        if (match) return { type: 'attachmentRef', raw: match[0], kind: match[1], number: match[2] }
      },
      renderer: ({ kind, number }) => `<span class="omp-ref ${kind}">${number}</span>`,
    },
    {
      name: 'formula',
      level: 'inline',
      start: (source) => source.search(/\$|\\[([]/),
      tokenizer(source, tokens) {
        if (this.lexer.state.inLink || this.lexer.state.inRawBlock) return
        return formula(source, tokens.at(-1)?.raw)
      },
      renderer: ({ raw, display }) => renderFormula(raw, display),
    },
    {
      name: 'displayFormula',
      level: 'block',
      start(source) {
        const index = source.search(/\n {0,3}(?:\$\$|\\\[)/)
        if (index >= 0) return index + 1
      },
      tokenizer(source) {
        const prefix = /^ {0,3}(?=\$\$|\\\[)/.exec(source)
        if (!prefix) return
        const token = formula(source.slice(prefix[0].length))
        if (!token) return
        const raw = prefix[0] + token.raw
        const tail = /^[ \t]*(?:\n|$)/.exec(source.slice(raw.length))
        if (tail) return { type: 'displayFormula', raw: raw + tail[0], text: token.raw }
      },
      renderer: ({ text }) => renderFormula(text, true),
    },
  ],
  renderer: {
    html({ text }) {
      return `<span>${escapeHtml(text)}</span>`
    },
    code({ raw, lang, text }) {
      const language = lang?.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? ''
      if (language === 'math') {
        const open = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1]
        const close = /\n {0,3}(`{3,}|~{3,})[ \t]*\n*$/.exec(raw)?.[1]
        if (open && close?.startsWith(open)) return renderFormula(`\\[${text}\\]`, true)
      }
      const attr = /^[\w.+#-]+$/.test(language) ? ` class="language-${language}"` : ''
      return `<pre><code${attr}>${escapeHtml(text)}</code></pre>`
    },
    image({ href, text }) {
      const id = /^art:\/\/([a-f0-9]{16,64})$/.exec(href)?.[1]
      if (!id) return escapeHtml(text)
      const src = `/api/assets/${id}`
      return `<a href="${src}"><img src="${src}" alt="${escapeHtml(text)}" loading=lazy></a>`
    },
    link({ href, text }) {
      const id = /^art:\/\/([a-f0-9]{16,64})$/.exec(href)?.[1]
      if (!id) return false
      return `<a href="/api/assets/${id}" download="${escapeHtml(text)}">${escapeHtml(text)}</a>`
    },
  },
})

export function replyBlocks(source: string): string[] {
  const blocks: string[] = []
  for (const token of markdown.lexer(source)) {
    if (token.type === 'space' || token.type === 'def') continue
    const html = markdown.parser([token])
    if (html) blocks.push(html)
  }
  return blocks
}
