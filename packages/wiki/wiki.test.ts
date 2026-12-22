import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hub } from '../core'
import { attachAsset, assetPath, exportProject, renderPage } from './index'

const ONE_PIXEL_PNG = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
)

async function withHub<T>(run: (hub: Hub, root: string) => Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'cairn-wiki-'))
  const hub = new Hub(root)
  try {
    return await run(hub, root)
  } finally {
    hub.close()
    rmSync(root, { recursive: true, force: true })
  }
}

describe('CAS assets', () => {
  test('attachAsset stores content-addressed bytes, dimensions and dedupes', async () => {
    await withHub(async (hub, root) => {
      const asset = await attachAsset(hub, 'pixel.png', ONE_PIXEL_PNG, 'agent:tester')
      expect(asset.mime).toBe('image/png')
      expect(asset.width).toBe(1)
      expect(asset.height).toBe(1)
      expect(asset.created_by).toBe('agent:tester')
      expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(asset.id.length).toBeGreaterThanOrEqual(8)
      expect(hub.asset(asset.id)).toEqual(asset)

      const where = assetPath(hub, asset)
      expect(where).toBe(join(root, '.cairn', 'assets', `${asset.sha256}.png`))
      expect(existsSync(where)).toBe(true)
      expect(new Uint8Array(readFileSync(where))).toEqual(ONE_PIXEL_PNG)

      const again = await attachAsset(hub, 'renamed.png', ONE_PIXEL_PNG, 'human')
      expect(again.id).toBe(asset.id)
      expect(hub.assets().length).toBe(1)

      const text = await attachAsset(hub, 'notes.txt', new TextEncoder().encode('hello'), 'human')
      expect(text.mime).toBe('text/plain')
      expect(text.width).toBeNull()
      expect(text.height).toBeNull()
      expect(text.sha256).not.toBe(asset.sha256)
      expect(new TextDecoder().decode(new Uint8Array(readFileSync(assetPath(hub, text))))).toBe('hello')
    })
  })
})

describe('renderPage', () => {
  test('renders markdown links, mermaid, highlighting, art images, ticket queries and sanitizes HTML', async () => {
    await withHub(async (hub) => {
      const openTicket = hub.createTicket({ title: 'Open UI bug', labels: ['ui'], priority: 1 })
      const closedTicket = hub.createTicket({ title: 'Closed UI bug', labels: ['ui'] })
      hub.updateTicket(closedTicket.id, { status: 'done' }, 'tester')
      const asset = await attachAsset(hub, 'pixel.png', ONE_PIXEL_PNG)

      const body = [
        `# Guide`,
        '',
        `See #${openTicket.id}, [[design/audio]], @ws-parser, art://abc123 and commit:A1B2C3D4.`,
        '',
        `![pixel](art://${asset.id})`,
        '',
        'Inline code `#999` must not become a chip.',
        '',
        '```mermaid',
        'graph TD',
        '  A --> B',
        '```',
        '',
        '```statechart',
        'stateDiagram-v2',
        '  idle --> done',
        '```',
        '',
        '```ts',
        'const answer: number = 42',
        '```',
        '',
        '{{tickets status=open label=ui}}',
        '',
        '<script>window.__pwned = true</script>',
        '<img src="x" onerror="alert(1)">',
        '[bad](javascript:alert(1))',
      ].join('\n')
      hub.writePage({ slug: 'guide', title: 'Guide', body })
      const html = await renderPage(hub, hub.page('guide')!)

      expect(html).toContain('class="chip chip-ticket"')
      expect(html).toContain(`data-ref="#${openTicket.id}"`)
      expect(html).toContain(`href="#${openTicket.id}"`)
      expect(html).toContain('class="chip chip-page"')
      expect(html).toContain('data-ref="[[design/audio]]"')
      expect(html).toContain('href="#design/audio"')
      expect(html).toContain('class="chip chip-workstream"')
      expect(html).toContain('data-ref="@ws-parser"')
      expect(html).toContain('class="chip chip-art"')
      expect(html).toContain('data-ref="art://abc123"')
      expect(html).toContain('class="chip chip-commit"')
      expect(html).toContain('data-ref="commit:a1b2c3d4"')
      expect(html).toContain(`src="/api/assets/${asset.id}"`)
      expect(html).toContain('<pre class="mermaid">')
      expect(html).toContain('<pre class="mermaid" data-diagram="statechart">')
      expect(html).toContain('class="hljs language-ts"')
      expect(html).toContain('hljs-keyword')
      expect(html).toContain('class="ticket-query"')
      expect(html).toContain('Open UI bug')
      expect(html).not.toContain('Closed UI bug')
      expect(html).toContain('Inline code <code>#999</code> must not become a chip.')
      expect(html).not.toContain('data-ref="#999"')
      expect(html).not.toContain('<script')
      expect(html).not.toContain('onerror')
      expect(html).not.toContain('href="javascript')
    })
  })

  test('renders diagram, sandboxed html widget and artboard pages', async () => {
    await withHub(async (hub) => {
      hub.writePage({ slug: 'flow', title: 'Flow', kind: 'diagram', body: 'stateDiagram-v2\nA-->B' })
      const diagramHtml = await renderPage(hub, hub.page('flow')!)
      expect(diagramHtml).toContain('<pre class="mermaid">')
      expect(diagramHtml).toContain('A--&gt;B')

      hub.writePage({
        slug: 'widget',
        title: 'Widget',
        kind: 'html_widget',
        body: `<script>parent.document.body.innerHTML = 'x'</script><h1>Hi</h1>`,
      })
      const widgetHtml = await renderPage(hub, hub.page('widget')!)
      expect(widgetHtml).toContain('<iframe')
      expect(widgetHtml).toContain('sandbox="allow-scripts"')
      expect(widgetHtml).not.toContain('allow-same-origin')
      expect(widgetHtml).toContain('srcdoc="')
      expect(widgetHtml).toContain('&lt;script&gt;')
      expect(widgetHtml).toContain('&lt;h1&gt;Hi&lt;/h1&gt;')

      const board = {
        items: [
          { x: 10, y: 20, w: 300, h: 180, art: 'art://asset-1', caption: 'cap <b>' },
          { x: 5, y: 6, text: 'annotation' },
        ],
      }
      hub.writePage({ slug: 'board', title: 'Board', kind: 'artboard', body: JSON.stringify(board) })
      const boardHtml = await renderPage(hub, hub.page('board')!)
      expect(boardHtml).toContain('class="artboard"')
      expect(boardHtml).toContain('class="art-pin"')
      expect(boardHtml).toContain('src="/api/assets/asset-1"')
      expect(boardHtml).toContain('cap &lt;b&gt;')
      expect(boardHtml).toContain('left:10px;top:20px;width:300px;')
      expect(boardHtml).toContain('annotation')

      hub.writePage({ slug: 'broken-board', title: 'Broken', kind: 'artboard', body: '{not json<script>' })
      const brokenHtml = await renderPage(hub, hub.page('broken-board')!)
      expect(brokenHtml).toContain('artboard-invalid')
      expect(brokenHtml).toContain('&lt;script&gt;')
    })
  })
})

describe('exportProject', () => {
  test('writes markdown, rendered HTML, JSON snapshot and CAS assets', async () => {
    await withHub(async (hub, root) => {
      const asset = await attachAsset(hub, 'pixel.png', ONE_PIXEL_PNG)
      const folder = hub.createFolder('Sprites & icons', null)
      const moved = hub.moveArtifact(asset.id, 'Sprite <one>.png', folder.id)
      const ticket = hub.createTicket({ title: 'Export <me>', body: 'Track #1' })
      const markdownBody = `# Architecture\n\nSee #${ticket.id} and [[art/sprites]].`
      hub.writePage({ slug: 'architecture', title: 'Architecture', body: markdownBody })
      const boardBody = JSON.stringify({ items: [{ x: 1, y: 2, art: `art://${asset.id}`, caption: 'sprite' }] })
      hub.writePage({ slug: 'art/sprites', title: 'Sprites', kind: 'artboard', body: boardBody })

      const out = join(root, 'export-out')
      await exportProject(hub, out)

      expect(existsSync(join(out, 'index.json'))).toBe(true)
      const snapshot = JSON.parse(readFileSync(join(out, 'index.json'), 'utf8')) as {
        pages: Array<{ slug: string }>
        tickets: Array<{ id: number; title: string }>
        assets: Array<{ id: string }>
        artifacts: Array<{ id: string; name: string; parent_id: string | null }>
      }
      expect(snapshot.pages.length).toBeGreaterThanOrEqual(2)
      expect(snapshot.pages.some((page) => page.slug === 'architecture')).toBe(true)
      expect(snapshot.tickets[0]!.title).toBe('Export <me>')
      expect(snapshot.assets[0]!.id).toBe(asset.id)
      expect(snapshot.artifacts).toContainEqual(folder)
      expect(snapshot.artifacts).toContainEqual(moved)

      expect(readFileSync(join(out, 'pages', 'architecture.md'), 'utf8')).toBe(markdownBody)
      expect(readFileSync(join(out, 'pages', 'art', 'sprites.json'), 'utf8')).toBe(boardBody)
      const rendered = readFileSync(join(out, 'rendered', 'architecture.html'), 'utf8')
      expect(rendered).toContain('<title>Architecture</title>')
      expect(rendered).toContain(`data-ref="#${ticket.id}"`)
      expect(readFileSync(join(out, 'assets', `${asset.id}.png`))).toEqual(Buffer.from(ONE_PIXEL_PNG))
      expect(statSync(join(out, 'index.html')).size).toBeGreaterThan(0)
      const indexHtml = readFileSync(join(out, 'index.html'), 'utf8')
      expect(indexHtml).toContain('Export &lt;me&gt;')
      expect(indexHtml).toContain('rendered/architecture.html')
      expect(indexHtml).toContain('Sprites &amp; icons/')
      expect(indexHtml).toContain('Sprite &lt;one&gt;.png')
      expect(indexHtml).toContain(`assets/${asset.id}.png`)
      expect(JSON.parse(readFileSync(join(out, 'tickets.json'), 'utf8'))).toHaveLength(1)
      expect(Array.isArray(JSON.parse(readFileSync(join(out, 'timeline.json'), 'utf8')))).toBe(true)
    })
  })
})
