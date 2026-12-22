<script module lang="ts">
  import DOMPurify from 'dompurify'
  import { mount, unmount } from 'svelte'
  import CopyAction from './CopyAction.svelte'
  import { linkify } from './links'
  import { replyBlocks } from './replyMarkdown'

  const PURIFY_CONFIG = {
    ALLOWED_TAGS: [
      'a',
      'img',
      'span',
      'p',
      'br',
      'strong',
      'em',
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
      'hr',
    ],
    ALLOWED_ATTR: ['href', 'title', 'start', 'src', 'alt', 'loading', 'download', 'class'],
    ADD_URI_SAFE_ATTR: ['loading', 'download'],
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|#|\/)/i,
  }

  function linkifyProse(root: HTMLElement | DocumentFragment): void {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement
        if (!parent) return NodeFilter.FILTER_REJECT
        if (parent.closest('code, pre, a, button, span')) return NodeFilter.FILTER_REJECT
        return NodeFilter.FILTER_ACCEPT
      },
    })
    const textNodes: Text[] = []
    while (walker.nextNode()) textNodes.push(walker.currentNode as Text)

    for (const node of textNodes) {
      const tokens = linkify(node.data)
      if (!tokens.some((token) => token.kind === 'chip')) continue
      const fragment = document.createDocumentFragment()
      for (const token of tokens) {
        if (token.kind === 'text') {
          fragment.append(document.createTextNode(token.text))
          continue
        }
        const chip = document.createElement('button')
        chip.type = 'button'
        chip.className = `ref-chip ref-${token.type}`
        chip.dataset.ref = token.ref
        chip.title = token.ref
        chip.textContent = token.label
        fragment.append(chip)
      }
      node.replaceWith(fragment)
    }
  }

  async function typeset(formulas: NodeListOf<HTMLElement>) {
    const [{ default: katex }] = await Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ])
    for (const node of formulas) {
      if (!node.isConnected) continue
      const raw = node.textContent
      const displayMode = node.classList.contains('math-display')
      const delimiter = displayMode || raw.startsWith('\\') ? 2 : 1
      try {
        katex.render(raw.slice(delimiter, -delimiter), node, {
          displayMode,
          trust: false,
          strict: 'ignore',
          maxSize: 20,
          maxExpand: 500,
        })
      } catch (error) {
        if (!(error instanceof katex.ParseError || error instanceof RangeError)) throw error
        node.textContent = raw
      }
    }
  }

  function renderBlock(root: HTMLElement, html: string, images: string[]) {
    const content = DOMPurify.sanitize(html, { ...PURIFY_CONFIG, RETURN_DOM_FRAGMENT: true })
    if (!content) {
      root.replaceChildren()
      return
    }
    for (const tag of content.querySelectorAll<HTMLElement>('.omp-ref')) {
      const number = Number(tag.textContent)
      const kind = tag.classList.item(1)
      const label = kind === 'IMG' ? 'Image' : kind === 'VID' ? 'Video' : kind === 'MDL' ? 'Model' : kind === 'SEC' ? 'Secret' : 'Attachment'
      tag.textContent = `${label} ${number}`
      const id = kind === 'IMG' ? images[number - 1] : undefined
      if (id) {
        const image = document.createElement('img')
        image.src = `/api/assets/${id}`
        image.alt = tag.textContent
        image.className = 'inline-image'
        image.loading = 'lazy'
        tag.replaceWith(image)
      }
    }
    linkifyProse(content)
    for (const link of content.querySelectorAll('a:has(img)')) {
      link.setAttribute('target', '_blank')
      link.setAttribute('rel', 'noopener')
    }

    const copies: ReturnType<typeof mount>[] = []
    for (const code of content.querySelectorAll<HTMLElement>('pre > code')) {
      const language = code.className.replace(/^language-/, '')
      const text = code.textContent
      const frame = document.createElement('div')
      frame.className = 'reply-code'
      const bar = document.createElement('div')
      bar.className = 'code-bar'
      const label = document.createElement('span')
      label.textContent = language || 'text'
      bar.append(label)
      copies.push(mount(CopyAction, { target: bar, props: { text, label: 'Copy code' } }))
      const pre = code.parentElement!
      pre.replaceWith(frame)
      frame.append(bar, pre)
      if (language && language !== 'text' && text.length <= 50_000) {
        void import('highlight.js/lib/common').then(
          ({ default: hljs }) => {
            if (code.isConnected && hljs.getLanguage(language)) hljs.highlightElement(code)
          },
          (error) => console.warn('Could not load syntax highlighting', error),
        )
      }
    }
    root.replaceChildren(content)
    const formulas = root.querySelectorAll<HTMLElement>('.math-inline, .math-display')
    if (formulas.length) {
      void typeset(formulas).catch((error) => console.warn('Could not typeset math', error))
    }
    if (copies.length) return () => {
      for (const copy of copies) void unmount(copy)
    }
  }
</script>

<script lang="ts">
  import { openRef } from '../store'

  let { text, images = [] }: { text: string; images?: string[] } = $props()
  let container = $state<HTMLDivElement | null>(null)
  const blocks = $derived(replyBlocks(text))

  function handleClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target.closest('button.ref-chip') : null
    if (!(target instanceof HTMLButtonElement)) return
    event.stopPropagation()
    const ref = target.dataset.ref
    if (ref) openRef(ref)
  }

  $effect(() => {
    const root = container
    if (!root) return
    root.addEventListener('click', handleClick)
    return () => root.removeEventListener('click', handleClick)
  })
</script>

<div class=agent-reply bind:this={container}>
  {#each blocks as html}
    <div class=reply-block {@attach (node) => renderBlock(node, html, html.includes('omp-ref') ? images : [])}></div>
  {/each}
</div>

<style>
  .agent-reply {
    min-width: 0;
    max-width: 100%;
    color: var(--text);
    line-height: 1.58;
    overflow-wrap: anywhere;
  }

  .agent-reply :global(img.inline-image) { display: inline-block; max-width: min(12em, 100%); max-height: 8em; vertical-align: middle; margin: 0 .2em; }
  .agent-reply :global(p > img.inline-image:only-child) { max-width: min(100%, 380px); max-height: 280px; margin: .2em 0; }
  .agent-reply :global(.omp-ref) { color: var(--info); background: var(--surface-2); border-radius: 6px; padding: 2px 6px; white-space: nowrap; font-size: .88em; }
  .reply-block + .reply-block {
    margin-top: 0.72em;
  }

  .reply-block + .reply-block:has(> :global(:is(h1, h2, h3, h4, h5, h6))) {
    margin-top: 1.05em;
  }

  .agent-reply :global(.math-display) {
    display: block;
    overflow-x: auto;
    padding: 2px 0;
    overflow-wrap: normal;
    white-space: pre;
  }

  .agent-reply :global(.katex-display) {
    width: max-content;
    min-width: 100%;
    margin: 0.35em 0;
  }

  .agent-reply :global(.math-inline .katex) {
    font-size: 1.09em;
  }

  .agent-reply :global(img) {
    display: inline-block;
    max-width: min(100%, 380px);
    max-height: 240px;
    border-radius: var(--r-md);
    vertical-align: middle;
    cursor: zoom-in;
  }
  .agent-reply :global(a[download]) {
    display: inline-flex;
    max-width: 100%;
    overflow-wrap: anywhere;
    padding: 5px 10px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--surface-raised);
  }

  .agent-reply :global(p),
  .agent-reply :global(ul),
  .agent-reply :global(ol),
  .agent-reply :global(blockquote),
  .agent-reply :global(.reply-code),
  .agent-reply :global(table) {
    margin: 0 0 0.72em;
  }

  .agent-reply :global(p:last-child),
  .agent-reply :global(ul:last-child),
  .agent-reply :global(ol:last-child),
  .agent-reply :global(blockquote:last-child),
  .agent-reply :global(.reply-code:last-child),
  .agent-reply :global(table:last-child) {
    margin-bottom: 0;
  }

  .agent-reply :global(h1),
  .agent-reply :global(h2),
  .agent-reply :global(h3),
  .agent-reply :global(h4),
  .agent-reply :global(h5),
  .agent-reply :global(h6) {
    margin: 1.05em 0 0.42em;
    color: var(--text);
    font-weight: 650;
    line-height: 1.25;
    letter-spacing: -0.01em;
  }

  .agent-reply :global(h1:first-child),
  .agent-reply :global(h2:first-child),
  .agent-reply :global(h3:first-child),
  .agent-reply :global(h4:first-child),
  .agent-reply :global(h5:first-child),
  .agent-reply :global(h6:first-child) {
    margin-top: 0;
  }

  .agent-reply :global(h1) {
    font-size: 1.25em;
  }

  .agent-reply :global(h2) {
    font-size: 1.12em;
  }

  .agent-reply :global(h3) {
    font-size: 1.02em;
  }

  .agent-reply :global(h4),
  .agent-reply :global(h5),
  .agent-reply :global(h6) {
    font-size: 0.95em;
    color: var(--text-2);
  }

  .agent-reply :global(ul),
  .agent-reply :global(ol) {
    padding-left: 1.25em;
  }

  .agent-reply :global(li) {
    margin: 0.18em 0;
    padding-left: 0.15em;
  }

  .agent-reply :global(li > p) {
    margin-bottom: 0.35em;
  }

  .agent-reply :global(li > ul),
  .agent-reply :global(li > ol) {
    margin-top: 0.18em;
    margin-bottom: 0.18em;
  }

  .agent-reply :global(strong) {
    font-weight: 650;
    color: var(--text);
  }

  .agent-reply :global(em) {
    font-style: italic;
  }

  .agent-reply :global(del) {
    color: var(--muted);
  }

  .agent-reply :global(a) {
    color: var(--text-2);
    text-decoration: underline;
    text-decoration-color: color-mix(in oklab, var(--text-2) 45%, transparent);
    text-underline-offset: 2px;
  }

  .agent-reply :global(a:hover) {
    color: var(--text);
    text-decoration-color: var(--text);
  }

  .agent-reply :global(a:focus-visible) {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
    border-radius: 2px;
  }

  .agent-reply :global(blockquote) {
    border-left: 2px solid var(--border-strong);
    border-radius: 0 4px 4px 0;
    background: color-mix(in oklab, var(--text) 4%, transparent);
    padding: 4px 10px;
    color: var(--text-2);
  }

  .agent-reply :global(blockquote > :last-child) {
    margin-bottom: 0;
  }

  .agent-reply :global(code) {
    padding: 1px 4px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--surface-sunken);
    color: var(--text);
    font-family: var(--mono);
    font-size: 0.86em;
  }

  .agent-reply :global(.reply-code) {
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--surface-sunken);
    overflow: hidden;
  }

  .agent-reply :global(.code-bar) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 28px;
    padding: 0 4px 0 10px;
    border-bottom: 1px solid var(--border);
    background: var(--surface-raised);
    color: var(--muted);
    font: 500 var(--fs-xs) var(--mono);
    user-select: none;
  }

  .agent-reply :global(.code-bar > span) {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .agent-reply :global(pre) {
    max-width: 100%;
    margin: 0;
    padding: 8px 10px;
    overflow: auto;
    color: var(--text);
    font-family: var(--mono);
    font-size: 0.82em;
    line-height: 1.5;
    tab-size: 2;
    white-space: pre;
    overflow-wrap: normal;
    word-break: normal;
  }

  .agent-reply :global(pre code) {
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: inherit;
    font-size: inherit;
    white-space: inherit;
  }

  .agent-reply :global(table) {
    display: block;
    width: 100%;
    max-width: 100%;
    border-collapse: collapse;
    overflow-x: auto;
    font-size: 0.92em;
  }

  .agent-reply :global(th),
  .agent-reply :global(td) {
    padding: 4px 8px;
    border: 1px solid var(--border);
    text-align: left;
    vertical-align: top;
  }

  .agent-reply :global(th) {
    background: var(--surface-2);
    color: var(--text-2);
    font-weight: 600;
  }

  .agent-reply :global(hr) {
    margin: 1em 0;
    border: 0;
    border-top: 1px solid var(--border);
  }

  .agent-reply :global(.ref-chip) {
    --chip: var(--text-2);
    display: inline-flex;
    align-items: center;
    margin: 0 1px;
    padding: 0 5px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--surface-sunken);
    color: var(--chip);
    font-family: var(--mono);
    font-size: 0.86em;
    line-height: 1.45;
    cursor: pointer;
    vertical-align: baseline;
    transition:
      border-color var(--dur-fast) var(--ease-out),
      background var(--dur-fast) var(--ease-out);
  }

  .agent-reply :global(.ref-chip:hover) {
    border-color: color-mix(in oklab, var(--chip) 45%, transparent);
    background: color-mix(in oklab, var(--chip) 9%, transparent);
  }

  .agent-reply :global(.ref-chip:focus-visible) {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  .agent-reply :global(.ref-page) {
    --chip: color-mix(in oklab, var(--info) 80%, var(--text));
  }

  .agent-reply :global(.ref-workstream) {
    --chip: color-mix(in oklab, var(--warn) 80%, var(--text));
  }

  .agent-reply :global(.ref-asset) {
    --chip: color-mix(in oklab, var(--accent) 75%, var(--text));
  }

  .agent-reply :global(.ref-commit) {
    --chip: var(--muted);
  }
</style>
