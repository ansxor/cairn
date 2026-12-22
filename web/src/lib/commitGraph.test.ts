/// <reference types="bun" />
import { describe, expect, test } from 'bun:test'
import type { GraphCommit } from '../../../packages/shared'
import { layoutCommitGraph } from './commitGraph'

function hash(name: string): string {
  return name.padEnd(40, '0')
}

function commit(name: string, parents: string[] = []): GraphCommit {
  const full = hash(name)
  return {
    hash: full,
    short: full.slice(0, 7),
    parents: parents.map(hash),
    author: 'Author',
    date: 1700000000000,
    subject: name,
    labels: [],
  }
}

describe('commit graph layout', () => {
  test('keeps linear history in one lane and links each parent', () => {
    const layout = layoutCommitGraph([commit('c', ['b']), commit('b', ['a']), commit('a')])
    expect(layout.lanes).toBe(1)
    expect(layout.nodes.map(node => node.lane)).toEqual([0, 0, 0])
    expect(layout.paths.filter(path => path.kind === 'outgoing')).toHaveLength(2)
    expect(layout.paths.filter(path => path.kind === 'incoming')).toHaveLength(2)
    expect(layout.paths.some(path => path.kind === 'dangling')).toBe(false)
  })

  test('branches a merge and joins both lines at the shared ancestor', () => {
    const layout = layoutCommitGraph([
      commit('m', ['a', 'b']),
      commit('a', ['c']),
      commit('b', ['c']),
      commit('c'),
    ])
    expect(layout.lanes).toBe(2)
    expect(layout.nodes.map(node => node.lane)).toEqual([0, 0, 1, 0])
    const join = layout.paths.find(
      path => path.kind === 'incoming' && path.from.lane === 1 && path.to.lane === 0,
    )
    expect(join).toBeDefined()
    expect(join?.from.y).toBe(3)
    expect(join?.to.y).toBe(3.5)
  })

  test('allocates a lane for every parent of an octopus merge', () => {
    const layout = layoutCommitGraph([
      commit('m', ['a', 'b', 'c']),
      commit('a'),
      commit('b'),
      commit('c'),
    ])
    expect(layout.lanes).toBe(3)
    expect(layout.nodes.map(node => node.lane)).toEqual([0, 0, 1, 2])
    const outgoing = layout.paths.filter(path => path.kind === 'outgoing')
    expect(outgoing).toHaveLength(3)
    expect(new Set(outgoing.map(path => path.to.lane))).toEqual(new Set([0, 1, 2]))
  })

  test('ends a lane with a dangling stub when a parent falls outside bounded history', () => {
    const layout = layoutCommitGraph([commit('b', ['a']), commit('a', ['z'])])
    expect(layout.lanes).toBe(1)
    expect(layout.paths.filter(path => path.kind === 'outgoing')).toHaveLength(1)
    const dangling = layout.paths.filter(path => path.kind === 'dangling')
    expect(dangling).toHaveLength(1)
    expect(dangling[0]).toMatchObject({
      lane: 0,
      from: { lane: 0, y: 1.5 },
      to: { lane: 0, y: 1.85 },
    })
    expect(layout.nodes.map(node => node.lane)).toEqual([0, 0])
  })

  test('keeps an in-page parent while stubbing a second parent outside the page', () => {
    const layout = layoutCommitGraph([commit('m', ['a', 'z']), commit('a')])
    expect(layout.lanes).toBe(2)
    expect(layout.nodes.map(node => node.lane)).toEqual([0, 0])
    const outgoing = layout.paths.filter(path => path.kind === 'outgoing')
    expect(outgoing).toHaveLength(1)
    expect(outgoing[0]).toMatchObject({
      lane: 0,
      from: { lane: 0, y: 0.5 },
      to: { lane: 0, y: 1 },
    })
    const dangling = layout.paths.filter(path => path.kind === 'dangling')
    expect(dangling).toHaveLength(1)
    expect(dangling[0]).toMatchObject({
      lane: 1,
      from: { lane: 0, y: 0.5 },
      to: { lane: 1, y: 0.85 },
    })
  })

  test('keeps independent branch lines separate without connecting them', () => {
    const layout = layoutCommitGraph([
      commit('a1', ['a0']),
      commit('b1', ['b0']),
      commit('a0'),
      commit('b0'),
    ])
    expect(layout.lanes).toBe(2)
    expect(layout.nodes.map(node => node.lane)).toEqual([0, 1, 0, 1])
    expect(layout.paths.some(path => path.from.lane !== path.to.lane)).toBe(false)
    expect(layout.paths.some(path => path.kind === 'dangling')).toBe(false)
  })
})
