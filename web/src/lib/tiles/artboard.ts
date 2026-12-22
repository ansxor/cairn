import { Option, Schema } from 'effect'
import type { Asset } from '../../../../packages/shared'

export interface ArtItem {
  id: string
  asset_id?: string
  ref?: string
  src?: string
  x: number
  y: number
  w: number
  h: number
  caption?: string
  note?: string
}

export interface ArtStroke {
  id: string
  shape?: 'rectangle' | 'filled'
  color: string
  width: number
  points: number[]
}

export interface ArtboardDoc {
  version: 1
  items: ArtItem[]
  strokes: ArtStroke[]
}

const ArtItemSchema = Schema.Struct({
  id: Schema.String,
  asset_id: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(Schema.String),
  src: Schema.optionalKey(Schema.String),
  x: Schema.Number,
  y: Schema.Number,
  w: Schema.Number,
  h: Schema.Number,
  caption: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
})

const ArtStrokeSchema = Schema.Struct({
  id: Schema.String,
  shape: Schema.optionalKey(Schema.Literals(['rectangle', 'filled'])),
  color: Schema.String,
  width: Schema.Number,
  points: Schema.Array(Schema.Number),
})

const ArtboardSchema = Schema.Struct({
  version: Schema.Literal(1),
  items: Schema.Array(ArtItemSchema),
  strokes: Schema.optionalKey(Schema.Array(ArtStrokeSchema)),
})

type DecodedArtItem = (typeof ArtItemSchema)['Type']
type DecodedArtStroke = (typeof ArtStrokeSchema)['Type']
type DecodedArtboard = (typeof ArtboardSchema)['Type']

const decodeArtboard = Schema.decodeUnknownOption(ArtboardSchema)
const decodeStrokes = Schema.decodeUnknownOption(Schema.Array(ArtStrokeSchema))

export function emptyArtboard(): ArtboardDoc {
  return { version: 1, items: [], strokes: [] }
}

export function newArtItemId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `art-${globalThis.crypto.randomUUID()}`
  }
  return `art-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function newStrokeId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `stroke-${globalThis.crypto.randomUUID()}`
  }
  return `stroke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pickString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

function pickNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function pickArray(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null
}

function cloneDecodedItem(item: DecodedArtItem): ArtItem {
  const out: ArtItem = { id: item.id, x: item.x, y: item.y, w: item.w, h: item.h }
  if (item.asset_id !== undefined) out.asset_id = item.asset_id
  if (item.ref !== undefined) out.ref = item.ref
  if (item.src !== undefined) out.src = item.src
  if (item.caption !== undefined) out.caption = item.caption
  if (item.note !== undefined) out.note = item.note
  return out
}

function cloneDecodedStroke(stroke: DecodedArtStroke): ArtStroke {
  return {
    id: stroke.id,
    ...(stroke.shape && { shape: stroke.shape }),
    color: stroke.color,
    width: stroke.width,
    points: [...stroke.points],
  }
}

function toMutable(doc: DecodedArtboard): ArtboardDoc {
  const seen = new Set<string>()
  const items = doc.items.map((item) => {
    const copy = cloneDecodedItem(item)
    if (!copy.id || seen.has(copy.id)) copy.id = newArtItemId()
    seen.add(copy.id)
    return copy
  })
  const seenStrokes = new Set<string>()
  const strokes = (doc.strokes ?? []).map((stroke) => {
    const copy = cloneDecodedStroke(stroke)
    if (!copy.id || seenStrokes.has(copy.id)) copy.id = newStrokeId()
    seenStrokes.add(copy.id)
    return copy
  })
  return { version: 1, items, strokes }
}

function normalizeCandidate(candidate: unknown, index: number): ArtItem | null {
  if (!isRecord(candidate)) return null
  let assetId = pickString(candidate['asset_id']) ?? pickString(candidate['assetId']) ?? pickString(candidate['asset'])
  const ref = pickString(candidate['ref'])
  const src = pickString(candidate['src']) ?? pickString(candidate['url'])
  const x = pickNumber(candidate['x'])
  const y = pickNumber(candidate['y'])
  const w = pickNumber(candidate['w']) ?? pickNumber(candidate['width'])
  const h = pickNumber(candidate['h']) ?? pickNumber(candidate['height'])
  if (x === undefined || y === undefined || w === undefined || h === undefined) return null
  if (!assetId && ref?.startsWith('art://')) assetId = ref.slice('art://'.length)
  if (!assetId && src?.startsWith('art://')) assetId = src.slice('art://'.length)
  if (!assetId && !ref && !src) return null
  const item: ArtItem = {
    id: pickString(candidate['id']) ?? `art-${index + 1}`,
    x,
    y,
    w: Math.max(24, w),
    h: Math.max(24, h),
  }
  if (assetId) item.asset_id = assetId
  if (ref) item.ref = ref
  if (src) item.src = src
  const caption = pickString(candidate['caption']) ?? pickString(candidate['title']) ?? pickString(candidate['label'])
  const note = pickString(candidate['note']) ?? pickString(candidate['annotation'])
  if (caption) item.caption = caption
  if (note) item.note = note
  return item
}

export interface ParsedArtboard {
  doc: ArtboardDoc
  error: string
}

export function parseArtboard(body: string): ParsedArtboard {
  if (!body.trim()) return { doc: emptyArtboard(), error: '' }
  let raw: unknown
  try {
    raw = JSON.parse(body)
  } catch {
    return { doc: emptyArtboard(), error: 'Artboard body is not valid JSON.' }
  }
  const direct = decodeArtboard(raw)
  if (Option.isSome(direct)) return { doc: toMutable(direct.value), error: '' }

  let rawItems: unknown[] | null = null
  let rawStrokes: unknown
  if (Array.isArray(raw)) {
    rawItems = raw
  } else if (isRecord(raw)) {
    rawItems =
      pickArray(raw['items']) ??
      pickArray(raw['images']) ??
      pickArray(raw['art']) ??
      pickArray(raw['assets'])
    if ('strokes' in raw) rawStrokes = raw['strokes']
  }
  if (rawItems) {
    const normalized = rawItems.map((candidate, index) => normalizeCandidate(candidate, index))
    if (normalized.every((item): item is ArtItem => item !== null)) {
      let strokes: ArtStroke[] | undefined
      if (rawStrokes !== undefined) {
        if (!Array.isArray(rawStrokes)) {
          return { doc: emptyArtboard(), error: 'Artboard strokes must be an array.' }
        }
        const decodedStrokes = decodeStrokes(rawStrokes)
        if (Option.isNone(decodedStrokes)) {
          return { doc: emptyArtboard(), error: 'Artboard strokes do not match the schema.' }
        }
        strokes = decodedStrokes.value.map(cloneDecodedStroke)
      }
      const wrapped = decodeArtboard({
        version: 1,
        items: normalized,
        ...(strokes ? { strokes } : {}),
      })
      if (Option.isSome(wrapped)) return { doc: toMutable(wrapped.value), error: '' }
    }
  }
  return {
    doc: emptyArtboard(),
    error: 'Artboard body does not match the schema (expected { "version": 1, "items": [...], "strokes"?: [...] }).',
  }
}

function cleanStroke(stroke: ArtStroke, index: number): ArtStroke {
  const color = /^#[0-9a-f]{3,8}$/i.test(stroke.color) ? stroke.color : '#f97316'
  const width = Number.isFinite(stroke.width) ? Math.min(64, Math.max(0.5, stroke.width)) : 3
  return {
    id: stroke.id || `stroke-${index + 1}`,
    ...(stroke.shape && { shape: stroke.shape }),
    color,
    width,
    points: stroke.points.map((value) => (Number.isFinite(value) ? value : 0)),
  }
}

export function serializeArtboard(doc: ArtboardDoc): string {
  const items = doc.items.map((item) => {
    const clean: ArtItem = {
      id: item.id,
      x: Number.isFinite(item.x) ? item.x : 0,
      y: Number.isFinite(item.y) ? item.y : 0,
      w: Number.isFinite(item.w) ? item.w : 200,
      h: Number.isFinite(item.h) ? item.h : 160,
    }
    if (item.asset_id) clean.asset_id = item.asset_id
    if (item.ref) clean.ref = item.ref
    if (item.src) clean.src = item.src
    if (item.caption !== undefined) clean.caption = item.caption
    if (item.note !== undefined) clean.note = item.note
    return clean
  })
  const strokes = (doc.strokes ?? []).map(cleanStroke)
  const itemLines = JSON.stringify(items, null, 2).split('\n')
  const lines = ['{', '  "version": 1,', `  "items": ${itemLines[0]}`]
  for (const line of itemLines.slice(1)) lines.push(`  ${line}`)
  if (strokes.length > 0) {
    lines[lines.length - 1] += ','
    lines.push(`  "strokes": ${JSON.stringify(strokes)}`)
  }
  lines.push('}')
  return `${lines.join('\n')}\n`
}

export function makeArtboardItem(
  asset: Asset,
  x: number,
  y: number,
  size: { w: number; h: number },
): ArtItem {
  return {
    id: newArtItemId(),
    asset_id: asset.id,
    x: Math.max(0, Math.round(x)),
    y: Math.max(0, Math.round(y)),
    w: Math.max(24, Math.round(size.w)),
    h: Math.max(24, Math.round(size.h)),
    caption: asset.filename || '',
    note: '',
  }
}

export function fitArtSize(width: number | null, height: number | null): { w: number; h: number } {
  const maxW = 300
  const maxH = 220
  if (!width || !height || width <= 0 || height <= 0) return { w: 240, h: 180 }
  const scale = Math.min(maxW / width, maxH / height, 4)
  return {
    w: Math.max(48, Math.round(width * scale)),
    h: Math.max(48, Math.round(height * scale)),
  }
}

export function assetIdOf(item: ArtItem): string | undefined {
  if (item.asset_id) return item.asset_id
  if (item.ref?.startsWith('art://')) return item.ref.slice('art://'.length)
  if (item.src?.startsWith('art://')) return item.src.slice('art://'.length)
  return undefined
}

export function assetRef(item: ArtItem): string | null {
  const id = assetIdOf(item)
  return id ? `art://${id}` : null
}

export function assetSrc(item: ArtItem): string | null {
  const id = assetIdOf(item)
  if (id) return `/api/assets/${encodeURIComponent(id)}`
  const raw = item.src
  if (!raw) return null
  if (raw.startsWith('/api/assets/')) return raw
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw
  if (/^https?:\/\//i.test(raw)) return raw
  return null
}
