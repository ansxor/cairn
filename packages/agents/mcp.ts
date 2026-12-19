import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AgentOptions } from '../shared'
import { asRecord, cairnEnv, resolveCairnInvocation } from './util'

export type McpServerMap = Record<string, unknown>

export interface McpInjection {
  readonly file: string | null
  restore(): void
}

export function buildMcpServers(options: AgentOptions): McpServerMap {
  const invocation = resolveCairnInvocation()
  const passthrough = options.mcpServers ?? {}
  return {
    ...passthrough,
    cairn: {
      type: 'stdio',
      command: invocation.command,
      args: invocation.args,
      env: cairnEnv(options),
    },
  }
}

/**
 * Write or merge an MCP JSON config file, restoring the original file when the
 * driver closes. Project-local files are the supported per-workstream injection
 * seam for OMP/Claude-style harnesses.
 */
export function injectMcpJsonFile(workstreamPath: string, relativePath: string, servers: McpServerMap): McpInjection {
  const file = join(workstreamPath, relativePath)
  const dir = dirname(file)
  const existedFile = existsSync(file)
  const existedDir = existsSync(dir)
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink() ||
      lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error('MCP configuration cannot be a symbolic link')
  }
  const original = existedFile ? readFileSync(file) : null
  let existing: Record<string, unknown> = {}
  if (original) {
    try {
      const parsed = asRecord(JSON.parse(original.toString('utf8')))
      if (!parsed) throw new Error('Expected an object')
      existing = parsed
    } catch {
      throw new Error(`Invalid JSON object in ${relativePath}`)
    }
  }
  const existingServers = asRecord(existing.mcpServers) ?? {}
  const merged = { ...existing, mcpServers: { ...existingServers, ...servers } }
  const contents = `${JSON.stringify(merged, null, 2)}\n`
  const temporary = `${file}.${crypto.randomUUID()}`
  if (!existedDir) mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    writeFileSync(temporary, contents, { mode: 0o600, flag: 'wx' })
    renameSync(temporary, file)
  } finally {
    rmSync(temporary, { force: true })
  }
  let restored = false
  return {
    file,
    restore() {
      if (restored) return
      restored = true
      try {
        if (lstatSync(dir).isSymbolicLink() || lstatSync(file).isSymbolicLink() || readFileSync(file, 'utf8') !== contents) return
        if (original) writeFileSync(file, original)
        else if (existsSync(file)) rmSync(file, { force: true })
        if (!existedDir && existsSync(dir)) {
          try {
            if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true })
          } catch {
            // Directory removal is best effort.
          }
        }
      } catch {
        // Restoring the config must not mask the driver lifecycle.
      }
    },
  }
}

export function injectOmpMcpConfig(workstreamPath: string, servers: McpServerMap): McpInjection {
  return injectMcpJsonFile(workstreamPath, '.omp/mcp.json', servers)
}

export function injectProjectMcpConfig(workstreamPath: string, servers: McpServerMap): McpInjection {
  return injectMcpJsonFile(workstreamPath, '.mcp.json', servers)
}

function envEntries(env: unknown): Array<{ name: string; value: string }> {
  if (Array.isArray(env)) {
    const entries: Array<{ name: string; value: string }> = []
    for (const item of env) {
      const record = asRecord(item)
      if (!record) continue
      if (typeof record.name === 'string') entries.push({ name: record.name, value: String(record.value ?? '') })
    }
    return entries
  }
  const record = asRecord(env)
  if (!record) return []
  return Object.entries(record).map(([name, value]) => ({ name, value: String(value ?? '') }))
}

/** Convert OMP-style MCP server configs into ACP `session/new.mcpServers`. */
export function toAcpMcpServers(servers: McpServerMap): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = []
  for (const [name, raw] of Object.entries(servers)) {
    const config = asRecord(raw)
    if (!config) continue
    if (typeof config.url === 'string') {
      const type = config.type === 'sse' ? 'sse' : 'http'
      result.push({ name, type, url: config.url, headers: envEntries(config.headers) })
      continue
    }
    if (typeof config.command === 'string') {
      const args = Array.isArray(config.args) ? config.args.map((arg) => String(arg)) : []
      result.push({
        name,
        type: 'stdio',
        command: config.command,
        args,
        env: envEntries(config.env),
      })
    }
  }
  return result
}

export function restoreInjection(injection: McpInjection | undefined): void {
  injection?.restore()
}
