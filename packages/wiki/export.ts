import { Effect, FileSystem, Path } from 'effect'
import type { Hub } from '../core'
import type { ArtifactEntry, Asset, Page } from '../shared'
import { assetPath, runWikiEffect } from './assets'
import { WikiIOError } from './errors'
import { escapeHtml } from './links'
import { renderPage } from './render'

function slugSegments(slug: string): string[] {
  const parts = slug.replace(/\\/g, '/').split('/').filter((part) => part.length > 0 && part !== '.' && part !== '..')
  const safe = parts.map((part) => part.replace(/[^A-Za-z0-9._-]/g, '_'))
  return safe.length > 0 ? safe : ['page']
}

function pageRelativePath(page: Page, extension: string): string {
  return `${slugSegments(page.slug).join('/')}.${extension}`
}

function rawExtension(page: Page): string {
  switch (page.kind) {
    case 'artboard':
      return 'json'
    case 'html_widget':
      return 'html'
    case 'diagram':
      return 'mmd'
    default:
      return 'md'
  }
}

function mapIo<A, E>(operation: string, target: string, effect: Effect.Effect<A, E>) {
  return Effect.mapError(effect, (cause) => {
    const detail = cause instanceof Error ? cause.message : String(cause)
    return new WikiIOError({
      message: `${operation} failed for ${target}: ${detail}`,
      operation,
      path: target,
      cause,
    })
  })
}

function exportedAssetName(source: string, asset: Asset): string {
  return `${asset.id}.${source.slice(source.lastIndexOf('.') + 1)}`
}

function artifactTree(hub: Hub, entries: ArtifactEntry[]): string {
  const children = Map.groupBy(entries, (entry) => entry.parent_id)
  function render(parentId: string | null): string {
    const items = children.get(parentId)
    if (!items) return ''
    return '<ul>' + items.map(({ id, name, asset }) => {
      const label = escapeHtml(name)
      if (!asset) return `<li>${label}/${render(id)}`
      const file = exportedAssetName(assetPath(hub, asset), asset)
      return `<li><a href=assets/${encodeURIComponent(file)} download="${label}">${label}</a> <code>art://${escapeHtml(id)}</code>`
    }).join('\n') + '</ul>'
  }
  return render(null)
}

function exportIndexHtml(hub: Hub, artifacts: ArtifactEntry[]): string {
  const pages = hub.pages()
    .map((page) => {
      const href = `rendered/${slugSegments(page.slug).join('/')}.html`
      return `<li><a href="${escapeHtml(encodeURI(href))}">${escapeHtml(page.title)}</a> <code>${escapeHtml(page.slug)}</code></li>`
    })
    .join('\n')
  const tickets = hub.tickets()
    .map(
      (ticket) =>
        `<tr><td>#${ticket.id}</td><td>${escapeHtml(ticket.status)}</td><td>${escapeHtml(ticket.title)}</td></tr>`,
    )
    .join('\n')
  return (
    '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    `<title>${escapeHtml(hub.root.split('/').pop() ?? 'cairn')} export</title>\n` +
    '<style>body{font-family:system-ui,sans-serif;background:#101018;color:#e8e8f0;max-width:64rem;margin:2rem auto;padding:0 1rem}a{color:#78e0c0}table{border-collapse:collapse;width:100%}td,th{border:1px solid #303040;padding:.35rem .5rem;text-align:left}code{color:#9898a8}</style>\n' +
    '</head>\n<body>\n' +
    '<h1>Cairn project export</h1>\n' +
    `<h2>Pages</h2>\n<ul>\n${pages}\n</ul>\n` +
    `<h2>Artifacts</h2>\n${artifactTree(hub, artifacts)}\n` +
    `<h2>Tickets</h2>\n<table><thead><tr><th>ID</th><th>Status</th><th>Title</th></tr></thead><tbody>\n${tickets}\n</tbody></table>\n` +
    '</body>\n</html>\n'
  )
}

/**
 * Writes a static snapshot of the project: Markdown/raw page bodies, rendered
 * HTML pages, a standalone index, ticket/timeline JSON, CAS assets, and a full
 * `index.json` dump. Page and asset writes run with bounded concurrency.
 */
export async function exportProject(hub: Hub, directory: string): Promise<void> {
  const program = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = path.join(directory)
    const pagesDir = path.join(root, 'pages')
    const renderedDir = path.join(root, 'rendered')
    const assetsDir = path.join(root, 'assets')

    yield* mapIo('exportProject', root, fs.makeDirectory(root, { recursive: true }))
    yield* mapIo('exportProject', pagesDir, fs.makeDirectory(pagesDir, { recursive: true }))
    yield* mapIo('exportProject', renderedDir, fs.makeDirectory(renderedDir, { recursive: true }))
    yield* mapIo('exportProject', assetsDir, fs.makeDirectory(assetsDir, { recursive: true }))

    const pages = hub.pages()
    yield* Effect.forEach(
      pages,
      (page) =>
        Effect.gen(function* () {
          const rawRelative = pageRelativePath(page, rawExtension(page))
          const rawTarget = path.join(pagesDir, rawRelative)
          const renderedRelative = pageRelativePath(page, 'html')
          const renderedTarget = path.join(renderedDir, renderedRelative)
          const rendered = yield* Effect.tryPromise({
            try: () => renderPage(hub, page),
            catch: (cause) =>
              new WikiIOError({
                message: `render failed for ${page.slug}: ${cause instanceof Error ? cause.message : String(cause)}`,
                operation: 'exportProject',
                path: rawTarget,
                cause,
              }),
          })
          yield* mapIo('exportProject', rawTarget, fs.makeDirectory(path.dirname(rawTarget), { recursive: true }))
          yield* mapIo('exportProject', renderedTarget, fs.makeDirectory(path.dirname(renderedTarget), { recursive: true }))
          yield* mapIo('exportProject', rawTarget, fs.writeFileString(rawTarget, page.body))
          const document =
            '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
            `<title>${escapeHtml(page.title)}</title>\n` +
            '</head>\n<body>\n' +
            rendered +
            '\n</body>\n</html>\n'
          yield* mapIo('exportProject', renderedTarget, fs.writeFileString(renderedTarget, document))
        }),
      { concurrency: 4 },
    )

    const artifacts = hub.artifacts()
    const assets: Asset[] = []
    for (const entry of artifacts) if (entry.asset) assets.push(entry.asset)
    yield* Effect.forEach(
      assets,
      (asset) =>
        Effect.gen(function* () {
          const source = assetPath(hub, asset)
          const target = path.join(assetsDir, exportedAssetName(source, asset))
          yield* mapIo('exportProject', target, fs.copyFile(source, target))
        }),
      { concurrency: 4 },
    )

    const exportedAt = Date.now()
    const snapshot = {
      version: 1,
      exported_at: exportedAt,
      pages,
      tickets: hub.tickets(),
      timeline: hub.timeline(),
      assets,
      artifacts,
      workstreams: hub.workstreams(),
    }
    const indexPath = path.join(root, 'index.json')
    yield* mapIo('exportProject', indexPath, fs.writeFileString(indexPath, JSON.stringify(snapshot, null, 2) + '\n'))
    yield* mapIo(
      'exportProject',
      path.join(root, 'tickets.json'),
      fs.writeFileString(path.join(root, 'tickets.json'), JSON.stringify(snapshot.tickets, null, 2) + '\n'),
    )
    yield* mapIo(
      'exportProject',
      path.join(root, 'timeline.json'),
      fs.writeFileString(path.join(root, 'timeline.json'), JSON.stringify(snapshot.timeline, null, 2) + '\n'),
    )
    const indexHtmlPath = path.join(root, 'index.html')
    yield* mapIo('exportProject', indexHtmlPath, fs.writeFileString(indexHtmlPath, exportIndexHtml(hub, artifacts)))
  })
  await runWikiEffect(program)
}
