import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hub } from '../core'
import { syncHistory } from './index'

test('history preserves commit dates, is searchable, and never duplicates on refresh', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-history-'))
  const hub = new Hub(root)
  try {
    const run = (argv: string[], input?: string) => {
      const proc = Bun.spawnSync(['git', ...argv], { cwd: root, stdin: input ? Buffer.from(input) : 'ignore' })
      if (proc.exitCode !== 0) throw new Error(proc.stderr.toString())
    }
    run(['init', '-q', '-b', 'main'])
    expect(await syncHistory(hub)).toBe(0)
    run(['fast-import', '--quiet'], 'commit refs/heads/main\ncommitter Builder <build@example.test> 1700000000 +0000\ndata 12\nPaint aurora\n\ndone\n')
    expect(await syncHistory(hub)).toBe(1)
    expect(await syncHistory(hub)).toBe(0)
    const commits = hub.timeline().filter(event => event.kind === 'commit')
    expect(commits).toHaveLength(1)
    expect(commits[0]).toMatchObject({ actor: 'Builder', summary: 'Paint aurora', ts: 1700000000000 })
    expect(hub.search('aurora').some(hit => hit.kind === 'commit')).toBe(true)
  } finally {
    hub.close()
    rmSync(root, { recursive: true, force: true })
  }
})
