/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { get } from 'svelte/store'
import type { ProjectState, Tile } from '../../../../packages/shared'
import {
  api,
  connection,
  createTile,
  deleteTile,
  focusRequest,
  getLiveViewport,
  getTile,
  notice,
  openRef,
  refresh,
  saveTile,
  saveViewport,
  setLiveViewport,
  state,
} from './index'

const originalFetch = globalThis.fetch

function baseState(tiles: Tile[] = []): ProjectState {
  return {
    canvas: {
      id: 'default',
      name: 'default',
      viewport: { x: 12, y: -8, zoom: 1.25 },
      tiles,
      groups: [],
    },
    pages: [
      {
        id: 1,
        slug: 'home',
        title: 'Home',
        kind: 'markdown',
        body: '# Home',
        rev: 1,
        pinned: 1,
        updated_at: 1,
      },
    ],
    tickets: [],
    workstreams: [],
    messages: [],
    timeline: [],
  }
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 16; i++) await Promise.resolve()
}

beforeEach(() => {
  state.set(null)
  focusRequest.set(null)
  notice.set(null)
  connection.set('connecting')
  setLiveViewport({ x: 0, y: 0, zoom: 1 })
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('api', () => {
  test('sends JSON and parses JSON responses', async () => {
    let captured: { url: string; init?: RequestInit } | null = null
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(input), init }
      return jsonResponse({ ok: true })
    }) as unknown as typeof fetch

    const result = await api<{ ok: boolean }>('/api/thing', 'POST', { value: 3 })
    expect(result).toEqual({ ok: true })
    expect(captured!.url).toBe('/api/thing')
    expect(captured!.init?.method).toBe('POST')
    expect((captured!.init?.headers as Record<string, string>)['Content-Type']).toBe(
      'application/json',
    )
    expect(captured!.init?.body).toBe(JSON.stringify({ value: 3 }))
  })

  test('passes FormData through without forcing a JSON content type', async () => {
    let captured: RequestInit | undefined
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      captured = init
      return jsonResponse({ id: 'asset-1' })
    }) as unknown as typeof fetch

    const form = new FormData()
    form.append('file', new Blob(['hello']), 'hello.txt')
    const result = await api<{ id: string }>('/api/assets', 'POST', form)
    expect(result).toEqual({ id: 'asset-1' })
    expect(captured?.body).toBe(form)
    expect((captured?.headers as Record<string, string>)['Content-Type']).toBeUndefined()
  })

  test('surfaces server error messages from JSON responses', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'ticket is not ready' }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch

    await expect(api('/api/tickets/1/claim', 'POST', { worker: 'w' })).rejects.toThrow(
      'ticket is not ready',
    )
  })

  test('handles empty successful responses', async () => {
    globalThis.fetch = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch
    await expect(api<void>('/api/tiles/x', 'DELETE')).resolves.toBeUndefined()
  })
})

describe('refresh and state decoding', () => {
  test('decodes and normalizes project state from /api/state', async () => {
    globalThis.fetch = (async () => jsonResponse(baseState())) as unknown as typeof fetch
    await refresh()
    const loaded = get(state)
    expect(loaded?.canvas.viewport).toEqual({ x: 12, y: -8, zoom: 1.25 })
    expect(loaded?.pages[0].slug).toBe('home')
    expect(getLiveViewport()).toEqual({ x: 12, y: -8, zoom: 1.25 })
  })

  test('rejects invalid project state instead of corrupting the store', async () => {
    const invalid = {
      canvas: { id: 'default', name: 'x', viewport: { x: 0, y: 0, zoom: 1 }, tiles: 'nope', groups: [] },
    }
    globalThis.fetch = (async () => jsonResponse(invalid)) as unknown as typeof fetch
    await expect(refresh()).rejects.toThrow('invalid project state')
    expect(get(state)).toBeNull()
  })
})

describe('tile persistence helpers', () => {
  test('saveTile optimistically updates state and confirms with the server response', async () => {
    const existing: Tile = {
      id: 'tile-a',
      canvas_id: 'default',
      kind: 'page',
      target_ref: 'home',
      x: 20,
      y: 40,
      w: 400,
      h: 300,
      z_index: 1,
      minimized: 0,
    }
    state.set(baseState([existing]))

    let puts = 0
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      puts++
      const body = JSON.parse(String(init?.body)) as Tile
      return jsonResponse({ ...body, minimized: 1 })
    }) as unknown as typeof fetch

    const promise = saveTile({ ...existing, minimized: 1 })
    expect(getTile('tile-a')?.minimized).toBe(1)
    const saved = await promise
    expect(puts).toBe(1)
    expect(saved.minimized).toBe(1)
    expect(getTile('tile-a')?.minimized).toBe(1)
  })

  test('saveTile reverts the optimistic tile when the request fails', async () => {
    const existing: Tile = {
      id: 'tile-b',
      canvas_id: 'default',
      kind: 'page',
      target_ref: 'home',
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      z_index: 1,
      minimized: 0,
    }
    state.set(baseState([existing]))
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'disk full' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch

    await expect(saveTile({ ...existing, x: 200 })).rejects.toThrow('disk full')
    expect(getTile('tile-b')?.x).toBe(0)
  })

  test('createTile places a fresh snapped tile and deleteTile removes it', async () => {
    state.set(baseState())
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'PUT') return jsonResponse(JSON.parse(String(init.body)))
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
      return jsonResponse({ error: 'unexpected' }, { status: 500 })
    }) as unknown as typeof fetch

    const tile = await createTile('page', 'home')
    expect(tile.kind).toBe('page')
    expect(tile.target_ref).toBe('home')
    expect(tile.x % 20).toBe(0)
    expect(tile.y % 20).toBe(0)
    expect(get(state)?.canvas.tiles.length).toBe(1)

    await deleteTile(tile.id)
    expect(get(state)?.canvas.tiles.length).toBe(0)
  })

  test('saveViewport updates live viewport and PUTs normalized viewport', async () => {
    let sent: unknown = null
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body))
      return jsonResponse(sent)
    }) as unknown as typeof fetch

    await saveViewport({ x: 10, y: 20, zoom: 100 })
    expect(sent).toEqual({ x: 10, y: 20, zoom: 3 })
    expect(getLiveViewport()).toEqual({ x: 10, y: 20, zoom: 3 })
  })
})

describe('openRef', () => {
  test('creates missing target tiles once and focuses the existing tile afterwards', async () => {
    state.set(baseState())
    const saved: Tile[] = []
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Tile
      saved.push(body)
      return jsonResponse(body)
    }) as unknown as typeof fetch

    openRef('#7')
    const afterTicket = get(state)!
    expect(afterTicket.canvas.tiles.length).toBe(1)
    const ticketTile = afterTicket.canvas.tiles[0]
    expect(ticketTile.kind).toBe('ticket')
    expect(ticketTile.target_ref).toBe('7')
    expect(get(focusRequest)).toMatchObject({ id: ticketTile.id, nonce: 1 })

    openRef('#7')
    expect(get(state)!.canvas.tiles.length).toBe(1)
    expect(get(focusRequest)).toMatchObject({ id: ticketTile.id, nonce: 2 })

    openRef('[[home]]')
    expect(get(state)!.canvas.tiles.length).toBe(2)
    const pageTile = get(state)!.canvas.tiles.find((tile) => tile.kind === 'page')
    expect(pageTile?.target_ref).toBe('home')

    openRef('@ws-parser')
    const agentTile = get(state)!.canvas.tiles.find((tile) => tile.kind === 'agent')
    expect(agentTile?.target_ref).toBe('ws-parser')

    openRef('#general')
    const boardTile = get(state)!.canvas.tiles.find((tile) => tile.kind === 'board')
    expect(boardTile?.target_ref).toBe('#general')

    openRef('commit:abcdef')
    const timelineTile = get(state)!.canvas.tiles.find((tile) => tile.kind === 'timeline')
    expect(timelineTile?.target_ref).toBe('commit:abcdef')

    await flushMicrotasks()
    expect(saved.length).toBe(5)
    for (const tile of saved) {
      expect(tile.id.startsWith('tile-')).toBe(true)
      expect(tile.canvas_id).toBe('default')
    }
  })

  test('focuses a tile addressed by raw id and ignores empty refs', async () => {
    const existing: Tile = {
      id: 'tile-direct',
      canvas_id: 'default',
      kind: 'page',
      target_ref: 'home',
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      z_index: 0,
      minimized: 0,
    }
    state.set(baseState([existing]))
    globalThis.fetch = (async () => jsonResponse(existing)) as unknown as typeof fetch

    openRef('tile-direct')
    expect(get(state)!.canvas.tiles.length).toBe(1)
    expect(get(focusRequest)?.id).toBe('tile-direct')

    const before = get(focusRequest)
    openRef('   ')
    expect(get(focusRequest)).toBe(before)
    await flushMicrotasks()
  })
})
