import DOMPurify from 'dompurify'

interface Resource {
  url: string
  text?: string
  alt?: string
}

interface Markup2 {
  langs: { parse(text: string, lang: string): unknown }
  renderer: {
    create: Record<string, (args: Resource) => HTMLElement>
    render(tree: unknown, root: HTMLElement): void
  }
}

function resourceUrl(raw: string, origin: string): string | undefined {
  let url: URL
  try {
    const bare = /^(?:\/\/|[\w-]+(?:\.[\w-]+)+(?=[:/?#]|$))/.test(raw)
    url = new URL(bare ? `https://${raw.replace(/^\/\//, '')}` : raw)
    if (url.protocol === 'sbs:') {
      const file = /^(?:image|file)\/([\w-]+)$/.exec(url.pathname)
      if (file) url = new URL(`/api/File/raw/${file[1]}${url.search}${url.hash}`, origin)
      else if (origin === 'https://qcs.shsbs.xyz') {
        return `https://oboy.smilebasicsource.com/12/#${url.pathname}${url.search}${url.hash}`
      }
    }
  } catch {
    return
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return
  if (url.username || url.password || url.origin === location.origin) return
  if (url.origin === 'https://new.smilebasicsource.com' && url.pathname.startsWith('/api/File/raw/')) {
    url.host = 'qcs.shsbs.xyz'
  }
  return url.href
}

// Defer all URL assignment: even a detached image can issue a request.
function resource(tag: 'a' | 'img' | 'audio' | 'video') {
  return ({ url, text, alt }: Resource) => {
    const node = document.createElement(tag)
    node.dataset.url = url
    if (node instanceof HTMLImageElement) node.alt = alt ?? ''
    else if (node instanceof HTMLAnchorElement) node.textContent = text ?? url
    return node
  }
}

function activate(node: HTMLAnchorElement | HTMLImageElement | HTMLMediaElement, origin: string) {
  const raw = node.dataset.url!
  delete node.dataset.url
  const url = resourceUrl(raw, origin)
  if (!url) {
    if (!(node instanceof HTMLAnchorElement)) node.replaceWith(raw)
    return
  }
  if (node instanceof HTMLAnchorElement) {
    node.target = '_blank'
    node.rel = 'noopener noreferrer'
    node.href = url
    return
  }
  if (node instanceof HTMLImageElement) {
    node.loading = 'lazy'
    node.referrerPolicy = 'no-referrer'
  } else {
    node.controls = true
    node.preload = 'none'
  }
  node.src = url
}

const entry = '/api/qcs-markup/helpers.js'

export async function loadQcsMarkup() {
  // The server resolves the user's optional markup2 checkout at runtime, outside Vite's module graph.
  const { default: markup }: { default: Markup2 } = await import(/* @vite-ignore */ entry)
  const { langs, renderer } = markup
  const link = resource('a')
  Object.assign(renderer.create, {
    simple_link: link,
    youtube: link,
    link: ({ url }: Resource) => link({ url, text: '' }),
    image: resource('img'),
    audio: resource('audio'),
    video: resource('video'),
  })

  return (node: HTMLElement, text: string, lang: string, origin: string) => {
    const root = document.createElement('div')
    renderer.render(langs.parse(text, lang.toLowerCase()), root)
    DOMPurify.sanitize(root, {
      IN_PLACE: true,
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'form', 'input', 'button'],
      FORBID_ATTR: ['id', 'name', 'src', 'srcset', 'href'],
    })
    for (const el of root.querySelectorAll<HTMLAnchorElement | HTMLImageElement | HTMLMediaElement>(
      'a[data-url], img[data-url], audio[data-url], video[data-url]',
    )) activate(el, origin)
    node.replaceChildren(...root.childNodes)
  }
}
