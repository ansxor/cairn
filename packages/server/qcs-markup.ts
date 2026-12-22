import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const scripts = ['helpers.js', 'langs.js', 'parse.js', 'legacy.js', 'render.js']

export function qcsMarkupAsset(name: string): Response {
  if (!scripts.includes(name)) return new Response(null, { status: 404 })
  const dir = process.env.CAIRN_MARKUP2_DIR || join(homedir(), 'Workspace/sbs2/markup2')
  const path = join(dir, name)
  if (!existsSync(path)) return new Response('markup2 not found. Set CAIRN_MARKUP2_DIR.', { status: 404 })
  return new Response(Bun.file(path), {
    headers: {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'private, no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  })
}
