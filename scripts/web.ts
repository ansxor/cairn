import { existsSync } from 'node:fs'
import { join } from 'node:path'

const dist = join(import.meta.dir, '../web/dist')

export function webAsset(pathname: string): Response | undefined {
  const index = pathname === '/' || pathname === '/index.html'
  if (!index && !/^\/assets\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(pathname)) return
  const file = join(dist, index ? 'index.html' : pathname)
  if (!existsSync(file)) return
  return new Response(Bun.file(file), {
    headers: {
      'Cache-Control': index ? 'no-cache' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    },
  })
}
