import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { BunFileSystem, BunPath } from '@effect/platform-bun'
import { Effect, FileSystem, Layer, Path } from 'effect'
import type { Asset } from '../shared'
import type { Hub } from '../core'
import { WikiIOError } from './errors'

export const wikiPlatformLayer = Layer.merge(BunFileSystem.layer, BunPath.layer)

export function runWikiEffect<A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Promise<A> {
  return Effect.runPromise(Effect.provide(effect, wikiPlatformLayer))
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  json: 'application/json',
  jsonl: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  ts: 'text/typescript',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mov: 'video/quicktime',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  opus: 'audio/ogg',
  oga: 'audio/ogg',
  weba: 'audio/webm',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  wasm: 'application/wasm',
}

const EXT_BY_MIME: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'application/pdf': 'pdf',
  'application/json': 'json',
  'text/markdown': 'md',
  'text/plain': 'txt',
  'text/html': 'html',
  'text/css': 'css',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'application/zip': 'zip',
  'application/wasm': 'wasm',
}

function extensionFor(filename: string, mime: string): string {
  const base = filename.toLowerCase().split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot > 0 && dot < base.length - 1) {
    const ext = base.slice(dot + 1).replace(/[^a-z0-9]/g, '')
    if (ext.length > 0 && ext.length <= 10) return ext
  }
  const mapped = EXT_BY_MIME[mime.toLowerCase()]
  if (mapped !== undefined) return mapped
  return 'bin'
}

function startsWithBytes(bytes: Uint8Array, signature: ReadonlyArray<number>, offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature[i]) return false
  }
  return true
}

function detectMime(filename: string, bytes: Uint8Array): string {
  const base = filename.toLowerCase().split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot > 0) {
    const mapped = MIME_BY_EXT[base.slice(dot + 1)]
    if (mapped !== undefined) return mapped
  }
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38])) return 'image/gif'
  if (
    startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWithBytes(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return 'image/webp'
  }
  if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46])) return 'application/pdf'
  if (startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04])) return 'application/zip'
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 256)).trimStart().toLowerCase()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml'
  if (head.startsWith('{') || head.startsWith('[')) return 'application/json'
  return 'application/octet-stream'
}

function imageDimensions(mime: string, bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (mime === 'image/png' && startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47]) && bytes.length >= 24) {
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (mime === 'image/gif' && startsWithBytes(bytes, [0x47, 0x49, 0x46]) && bytes.length >= 10) {
    const width = view.getUint16(6, true)
    const height = view.getUint16(8, true)
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (mime === 'image/jpeg' && startsWithBytes(bytes, [0xff, 0xd8]) && bytes.length >= 4) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++
        continue
      }
      let marker = bytes[offset + 1]!
      while (marker === 0xff && offset + 2 < bytes.length) {
        offset++
        marker = bytes[offset + 1]!
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2
        continue
      }
      if (marker === 0xd9 || marker === 0xda) break
      const length = view.getUint16(offset + 2, false)
      if (length < 2) break
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = view.getUint16(offset + 5, false)
        const width = view.getUint16(offset + 7, false)
        return width > 0 && height > 0 ? { width, height } : null
      }
      offset += 2 + length
    }
    return null
  }
  if (
    mime === 'image/webp' &&
    startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWithBytes(bytes, [0x57, 0x45, 0x42, 0x50], 8) &&
    bytes.length >= 30 &&
    startsWithBytes(bytes, [0x56, 0x50, 0x38, 0x58], 12)
  ) {
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
    return width > 0 && height > 0 ? { width, height } : null
  }
  return null
}

function assetIo<A, E>(operation: string, target: string, effect: Effect.Effect<A, E>) {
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

export function assetPath(hub: Hub, asset: Asset): string {
  if (asset.transcript) {
    if (!/^[a-f0-9]{32}$/.test(asset.id)) throw new Error('Invalid transcript ID')
    const extension = asset.mime === 'text/markdown' ? 'md' : 'jsonl'
    return join(hub.root, '.cairn', 'transcripts', `${asset.id}.${extension}`)
  }
  const sha = asset.sha256.toLowerCase()
  return join(hub.root, '.cairn', 'assets', `${sha}.${extensionFor(asset.filename, asset.mime)}`)
}

/**
 * Stores bytes in the content-addressed `.cairn/assets/` store and records the
 * asset via the hub. Re-attaching identical bytes returns the existing asset.
 */
export async function attachAsset(
  hub: Hub,
  filename: string,
  bytes: Uint8Array,
  actor = 'human',
): Promise<Asset> {
  const creator = actor.trim().length > 0 ? actor : 'human'
  const program = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const sha256 = yield* Effect.sync(() => createHash('sha256').update(bytes).digest('hex'))
    const existing = hub.assets().find((asset) => asset.sha256.toLowerCase() === sha256)
    if (existing?.transcript) return existing
    const mime = existing?.mime ?? detectMime(filename, bytes)
    const ext = extensionFor(existing?.filename ?? filename, mime)
    const directory = path.join(hub.root, '.cairn', 'assets')
    const destination = path.join(directory, `${sha256}.${ext}`)

    yield* assetIo('attachAsset', directory, fs.makeDirectory(directory, { recursive: true }))
    const present = yield* assetIo('attachAsset', destination, fs.exists(destination))
    if (!present) {
      const temporary = `${destination}.tmp-${crypto.randomUUID()}`
      yield* assetIo('attachAsset', temporary, fs.writeFile(temporary, bytes))
      yield* assetIo('attachAsset', destination, fs.rename(temporary, destination))
    }

    function indexText(asset: Asset) {
      if (mime.startsWith('text/') || mime === 'application/json') {
        hub.indexArtifactText(asset.id, new TextDecoder().decode(bytes.subarray(0, 128 * 1024)))
      }
      return asset
    }
    if (existing !== undefined) return indexText(existing)

    const dimensions = imageDimensions(mime, bytes)
    let id = sha256
    for (const length of [16, 24, 32, 64]) {
      const candidate = sha256.slice(0, length)
      const occupant = hub.asset(candidate)
      if (occupant === null || occupant.sha256.toLowerCase() === sha256) {
        id = candidate
        break
      }
    }
    const asset: Asset = {
      id,
      sha256,
      filename,
      mime,
      width: dimensions?.width ?? null,
      height: dimensions?.height ?? null,
      created_by: creator,
      created_at: Date.now(),
    }
    return yield* Effect.sync(() => indexText(hub.saveAsset(asset)))
  })
  return runWikiEffect(program)
}
