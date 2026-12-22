import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readCommitGraph } from './index'

function runGit(root: string, argv: string[], input?: string): void {
  const proc = Bun.spawnSync(['git', ...argv], {
    cwd: root,
    stdin: input ? Buffer.from(input) : 'ignore',
  })
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString())
}

function commitChunk(
  ref: string,
  mark: number,
  committer: string,
  ts: number,
  message: string,
  parents: number[] = [],
): string {
  return [
    `commit ${ref}`,
    `mark :${mark}`,
    `committer ${committer} ${ts} +0000`,
    `data ${Buffer.byteLength(message)}`,
    message,
    ...parents.map((parent, index) => `${index === 0 ? 'from' : 'merge'} :${parent}`),
  ].join('\n')
}

function importHistory(root: string, chunks: string[]): void {
  runGit(root, ['fast-import', '--quiet'], `${chunks.join('\n\n')}\n\ndone\n`)
}

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

test('readCommitGraph reads ancestry across branches with HEAD, branch and tag labels', async () => {
  const root = tempDir('cairn-graph-')
  try {
    runGit(root, ['init', '-q', '-b', 'main'])
    importHistory(root, [
      commitChunk('refs/heads/main', 1, 'Main <main@example.test>', 1700000000, 'root'),
      commitChunk('refs/heads/feature', 2, 'Feature <feature@example.test>', 1700000010, 'feature', [1]),
      commitChunk('refs/heads/main', 3, 'Merge <merge@example.test>', 1700000020, 'merge', [1, 2]),
    ])
    runGit(root, ['-c', 'tag.gpgsign=false', 'tag', 'v1', 'main'])

    const graph = await readCommitGraph(root)
    expect(graph.state).toBe('ok')
    expect(graph.commits).toHaveLength(3)

    const bySubject = new Map(graph.commits.map(commit => [commit.subject, commit] as const))
    const rootCommit = bySubject.get('root')!
    const featureCommit = bySubject.get('feature')!
    const mergeCommit = bySubject.get('merge')!

    expect(mergeCommit.author).toBe('Merge')
    expect(mergeCommit.date).toBe(1700000020000)
    expect(mergeCommit.short).toBe(mergeCommit.hash.slice(0, 7))
    expect(mergeCommit.parents).toEqual([rootCommit.hash, featureCommit.hash])
    expect(mergeCommit.labels).toContain('HEAD')
    expect(mergeCommit.labels).toContain('main')
    expect(mergeCommit.labels).toContain('tag: v1')
    expect(featureCommit.parents).toEqual([rootCommit.hash])
    expect(featureCommit.labels).toContain('feature')
    expect(featureCommit.author).toBe('Feature')
    expect(rootCommit.parents).toEqual([])
    expect(graph.commits.indexOf(mergeCommit)).toBeLessThan(graph.commits.indexOf(featureCommit))
    expect(graph.commits.indexOf(featureCommit)).toBeLessThan(graph.commits.indexOf(rootCommit))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readCommitGraph includes detached HEAD commits and labels them HEAD', async () => {
  const root = tempDir('cairn-graph-detached-')
  try {
    runGit(root, ['init', '-q', '-b', 'main'])
    importHistory(root, [
      commitChunk('refs/heads/main', 1, 'A <a@example.test>', 1700000000, 'root'),
      commitChunk('refs/heads/feature', 2, 'A <a@example.test>', 1700000010, 'detached work', [1]),
    ])
    runGit(root, ['checkout', '-q', '--detach', 'feature'])
    runGit(root, ['branch', '-D', 'feature'])

    const graph = await readCommitGraph(root)
    expect(graph.state).toBe('ok')
    const detached = graph.commits.find(commit => commit.subject === 'detached work')
    expect(detached).toBeDefined()
    expect(detached?.labels).toEqual(['HEAD'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readCommitGraph pages recent history with skip and hasOlder', async () => {
  const root = tempDir('cairn-graph-pages-')
  try {
    runGit(root, ['init', '-q', '-b', 'main'])
    importHistory(root, [
      commitChunk('refs/heads/main', 1, 'A <a@example.test>', 1700000000, 'one'),
      commitChunk('refs/heads/main', 2, 'A <a@example.test>', 1700000010, 'two', [1]),
      commitChunk('refs/heads/main', 3, 'A <a@example.test>', 1700000020, 'three', [2]),
    ])

    const first = await readCommitGraph(root, { limit: 2 })
    expect(first.state).toBe('ok')
    expect(first.limit).toBe(2)
    expect(first.skip).toBe(0)
    expect(first.hasOlder).toBe(true)
    expect(first.commits.map(commit => commit.subject)).toEqual(['three', 'two'])
    expect(first.commits[0]!.parents).toEqual([first.commits[1]!.hash])

    const older = await readCommitGraph(root, { limit: 2, skip: 2 })
    expect(older.state).toBe('ok')
    expect(older.skip).toBe(2)
    expect(older.hasOlder).toBe(false)
    expect(older.commits.map(commit => commit.subject)).toEqual(['one'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readCommitGraph treats unborn repositories as empty and never reads a parent repository', async () => {
  const outer = tempDir('cairn-graph-outer-')
  try {
    runGit(outer, ['init', '-q', '-b', 'main'])
    const unborn = await readCommitGraph(outer)
    expect(unborn.state).toBe('empty')
    expect(unborn.commits).toEqual([])

    importHistory(outer, [
      commitChunk('refs/heads/main', 1, 'A <a@example.test>', 1700000000, 'outer'),
    ])
    const nested = join(outer, 'nested', 'project')
    mkdirSync(nested, { recursive: true })
    const nestedGraph = await readCommitGraph(nested)
    expect(nestedGraph.state).toBe('not-git')
    expect(nestedGraph.commits).toEqual([])
  } finally {
    rmSync(outer, { recursive: true, force: true })
  }
})
