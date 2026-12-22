import DOMPurify from 'dompurify'

const allowed = {
  ALLOWED_TAGS: [
    'style', 'div', 'section', 'article', 'header', 'footer', 'aside', 'main', 'figure', 'figcaption',
    'span', 'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'small', 'mark', 'sub', 'sup', 'code', 'pre',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ol', 'ul', 'li', 'dl', 'dt', 'dd', 'blockquote',
    'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'details', 'summary',
    'label', 'input', 'select', 'option', 'fieldset', 'legend', 'progress', 'meter', 'output',
    'svg', 'title', 'desc', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon',
    'text', 'tspan', 'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath',
  ],
  ALLOWED_ATTR: [
    'class', 'id', 'style', 'title', 'role', 'lang', 'dir', 'hidden', 'open', 'name', 'type', 'for',
    'value', 'min', 'max', 'step', 'checked', 'disabled', 'selected', 'label', 'low', 'high', 'optimum',
    'colspan', 'rowspan', 'scope', 'start', 'width', 'height', 'viewbox', 'preserveaspectratio',
    'x', 'y', 'dx', 'dy', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points',
    'fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
    'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'opacity', 'transform', 'text-anchor',
    'dominant-baseline', 'font-size', 'font-weight', 'offset', 'stop-color', 'stop-opacity', 'clip-path',
  ],
  ALLOW_DATA_ATTR: false,
  RETURN_DOM_FRAGMENT: true as const,
}

const head = `<!doctype html>
<html lang=en>
<meta charset=utf-8>
<meta http-equiv=Content-Security-Policy content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Widget</title>
<style>
:root {
  color-scheme: light dark;
  --text: light-dark(#181820, #e8e8f0);
  --muted: light-dark(#585868, #a0a0a8);
  --surface: light-dark(#f8f8f8, #181818);
  --border: light-dark(#e0e0e8, #303038);
  --accent: light-dark(#c01860, #e84898);
  font: 13px/1.5 system-ui, sans-serif;
  color: var(--text);
  accent-color: var(--accent);
  overflow-wrap: anywhere;
}
* { box-sizing: border-box }
body { margin: 0; display: flow-root }
body > :first-child { margin-top: 0 }
body > :last-child { margin-bottom: 0 }
h1, h2, h3, p { margin: 0 0 .65em }
h1 { font-size: 1.45em }
h2 { font-size: 1.25em }
h3 { font-size: 1.1em }
small, figcaption, dt, th { color: var(--muted) }
summary, label, select, input { cursor: pointer }
input { vertical-align: middle }
select, fieldset, details { font: inherit; border: 1px solid var(--border); border-radius: 6px; padding: 6px 9px }
summary { font-weight: 600 }
summary::marker { color: var(--accent) }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums }
th, td { text-align: start; padding: 5px; border-bottom: 1px solid var(--border) }
svg, progress, meter, input, select { max-width: 100% }
svg:not([fill]) { fill: currentColor }
</style><body>`

// Only local SVG paint/clip references need URLs. CSP independently denies resource loads.
const unsafeCss = /\\|\/\*|@(?!media\b|container\b|keyframes\b|supports\b)|image-set\s*\(|url\s*\((?!\s*#[\w-]+\s*\))/i

export function widgetDocument(html: string): string | null {
  if (html.length > 65_536 || !DOMPurify.isSupported) return null
  const template = document.createElement('template')
  template.innerHTML = html
  const content = DOMPurify.sanitize(template.content, allowed)
  if (!content) return null
  for (const input of content.querySelectorAll('input')) {
    if (!['checkbox', 'radio', 'range'].includes(input.type)) input.remove()
  }
  for (const style of content.querySelectorAll('style')) {
    if (style.children.length || style.textContent.includes('<') || unsafeCss.test(style.textContent)) style.remove()
  }
  for (const element of content.querySelectorAll('[style], [fill], [stroke], [clip-path]')) {
    for (const attr of ['style', 'fill', 'stroke', 'clip-path']) {
      const value = element.getAttribute(attr)
      if (value && unsafeCss.test(value)) element.removeAttribute(attr)
    }
  }
  template.content.replaceChildren(content)
  for (const node of template.content.childNodes) {
    if (node.nodeName !== 'STYLE' && (node.nodeType === Node.ELEMENT_NODE || node.textContent?.trim())) {
      return head + template.innerHTML
    }
  }
  return null
}
