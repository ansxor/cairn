import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as SqliteClient from '@effect/sql-sqlite-bun/SqliteClient'
import * as Effect from 'effect/Effect'
import type { Hub } from '../core'
import type { CommitGraph, CommitGraphState, GraphCommit } from '../shared'

export const COMMIT_GRAPH_LIMIT = 150
export const MAX_COMMIT_GRAPH_LIMIT = 500

export interface CommitGraphOptions {
  limit?: number
  skip?: number
}

interface GitResult {
  code: number
  stdout: string
  stderr: string
}

async function runGit(cwd: string, args: string[]): Promise<GitResult> {
  const proc = Bun.spawn(['git', '--no-pager', ...args], {
    cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, stdout, stderr }
}

function gitError(result: GitResult, action: string): Error {
  const detail = result.stderr.trim() || result.stdout.trim()
  return new Error(detail ? `${action}: ${detail}` : action)
}

function isUnbornHistoryError(stderr: string): boolean {
  return /does not have any commits yet|bad default revision|bad revision '?HEAD'?|ambiguous argument '?HEAD'?|not a valid object name/i.test(stderr)
}

function emptyGraph(state: CommitGraphState, limit: number, skip: number): CommitGraph {
  return { state, limit, skip, hasOlder: false, commits: [] }
}

function parseLabels(raw: string): string[] {
  const labels: string[] = []
  const add = (label: string): void => {
    const value = label.trim()
    if (value && !labels.includes(value)) labels.push(value)
  }
  for (const part of raw.split(', ')) {
    const token = part.trim()
    if (!token) continue
    if (token.startsWith('HEAD -> ')) {
      add('HEAD')
      add(token.slice('HEAD -> '.length))
    } else {
      add(token)
    }
  }
  return labels
}

/** Import a bounded slice of HEAD. Never walk up into a parent project's history. */
export async function syncHistory(hub: Hub): Promise<number> {
  if (!existsSync(join(hub.root, '.git')) || !Bun.which('git')) return 0
  const git = await runGit(hub.root, ['log', '-100', '-z', '--format=%H%x00%ct%x00%an%x00%s'])
  if (git.code !== 0) return 0
  const fields = git.stdout.split('\0')
  const commits: { ref: string; ts: number; author: string; subject: string }[] = []
  for (let i = fields.length - 5; i >= 0; i -= 4) {
    commits.push({
      ref: `commit:${fields[i]}`,
      ts: Number(fields[i + 1]) * 1000,
      author: fields[i + 2],
      subject: fields[i + 3],
    })
  }
  const ingest = Effect.gen(function* () {
    const sql = yield* SqliteClient.SqliteClient
    const inserted = yield* sql<{ id: number }>`
      INSERT INTO timeline_events (kind, ts, actor, ref_id, summary)
      SELECT 'commit', value->>'ts', value->>'author', value->>'ref', value->>'subject'
      FROM json_each(${JSON.stringify(commits)})
      WHERE NOT EXISTS (
        SELECT 1 FROM timeline_events WHERE kind = 'commit' AND ref_id = value->>'ref'
      )
      RETURNING id
    `
    return inserted.length
  })
  return Effect.runPromise(Effect.provide(ingest, SqliteClient.layer({ filename: hub.db.filename, create: false })))
}

/**
 * Read a bounded topological commit graph from the project's own .git directory.
 * The timeline table is not involved: this stays read-only and on demand.
 */
export async function readCommitGraph(root: string, options: CommitGraphOptions = {}): Promise<CommitGraph> {
  const requestedLimit = options.limit ?? COMMIT_GRAPH_LIMIT
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(MAX_COMMIT_GRAPH_LIMIT, Math.max(1, Math.floor(requestedLimit)))
    : COMMIT_GRAPH_LIMIT
  const requestedSkip = options.skip ?? 0
  const skip = Number.isFinite(requestedSkip) ? Math.max(0, Math.floor(requestedSkip)) : 0
  if (!existsSync(join(root, '.git'))) return emptyGraph('not-git', limit, skip)
  if (!Bun.which('git')) return emptyGraph('unavailable', limit, skip)

  const logBase = [
    'log',
    '--topo-order',
    '--decorate=short',
    `--skip=${skip}`,
    `--max-count=${limit + 1}`,
    '-z',
    '--format=%H%x00%P%x00%ct%x00%an%x00%s%x00%D',
  ]
  let log = await runGit(root, [...logBase, '--all'])
  if (log.code !== 0 && isUnbornHistoryError(log.stderr)) {
    const fallback = await runGit(root, [...logBase, '--branches', '--remotes', '--tags'])
    if (fallback.code === 0) log = fallback
    else if (isUnbornHistoryError(fallback.stderr)) return emptyGraph('empty', limit, skip)
    else throw gitError(fallback, 'could not read commit history')
  } else if (log.code !== 0) {
    throw gitError(log, 'could not read commit history')
  }

  const width = 6
  const fields = log.stdout.split('\0')
  const total = Math.floor((fields.length - 1) / width)
  const hasOlder = total > limit
  const take = Math.min(total, limit)
  const commits: GraphCommit[] = []
  for (let record = 0; record < take; record++) {
    const i = record * width
    const hash = fields[i] ?? ''
    if (!hash) continue
    const seconds = Number(fields[i + 2])
    commits.push({
      hash,
      short: hash.slice(0, 7),
      parents: (fields[i + 1] ?? '').split(' ').filter(Boolean),
      author: fields[i + 3] ?? '',
      date: Number.isFinite(seconds) ? seconds * 1000 : 0,
      subject: fields[i + 4] ?? '',
      labels: parseLabels(fields[i + 5] ?? ''),
    })
  }
  if (commits.length === 0 && skip === 0) return emptyGraph('empty', limit, skip)
  return { state: 'ok', limit, skip, hasOlder, commits }
}
