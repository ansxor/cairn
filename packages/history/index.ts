import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as SqliteClient from '@effect/sql-sqlite-bun/SqliteClient'
import * as Effect from 'effect/Effect'
import type { Hub } from '../core'

/** Import a bounded slice of HEAD. Never walk up into a parent project's history. */
export async function syncHistory(hub: Hub): Promise<number> {
  if (!existsSync(join(hub.root, '.git')) || !Bun.which('git')) return 0
  const git = Bun.spawn(['git', '--no-pager', 'log', '-100', '-z', '--format=%H%x00%ct%x00%an%x00%s'], {
    cwd: hub.root,
    stdout: 'pipe',
    stderr: 'ignore',
  })
  const output = await new Response(git.stdout).text()
  if (await git.exited !== 0) return 0
  const fields = output.split('\0')
  const commits: { ref: string; ts: number; author: string; subject: string }[] = []
  for (let i = fields.length - 5; i >= 0; i -= 4) {
    commits.push({ ref: `commit:${fields[i]}`, ts: Number(fields[i + 1]) * 1000, author: fields[i + 2], subject: fields[i + 3] })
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
