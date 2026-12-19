import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Schema } from 'effect'

export interface CairnConfig {
  check: string[]
  mcpServers?: Record<string, unknown>
}

export class ConfigError extends Schema.TaggedError<ConfigError>()('CairnConfigError', {
  message: Schema.String,
}) {}

const ConfigSchema = Schema.Struct({
  check: Schema.Array(Schema.String),
  mcpServers: Schema.optional(Schema.Unknown),
})

const DEFAULT_GIT_CHECK = ['git', 'diff', '--check', 'HEAD']

export function loadConfig(root: string): CairnConfig {
  const file = join(root, '.cairn', 'config.json')
  if (!existsSync(file)) {
    return { check: existsSync(join(root, '.git')) ? [...DEFAULT_GIT_CHECK] : [] }
  }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new ConfigError({ message: 'invalid .cairn/config.json: malformed JSON' })
  }
  let parsed
  try {
    parsed = Schema.decodeUnknownSync(ConfigSchema)(raw)
  } catch {
    throw new ConfigError({ message: 'invalid .cairn/config.json: expected { check: string[] }' })
  }
  const servers = parsed.mcpServers
  let mcpServers: Record<string, unknown> | undefined
  if (servers !== undefined) {
    if (servers === null || typeof servers !== 'object' || Array.isArray(servers)) {
      throw new ConfigError({ message: 'invalid .cairn/config.json: mcpServers must be an object' })
    }
    mcpServers = servers as Record<string, unknown>
  }
  return { check: [...parsed.check], mcpServers }
}

export function checkCommand(root: string): string[] {
  const config = loadConfig(root)
  if (config.check.length === 0) {
    throw new ConfigError({
      message: 'no project check configured: add {"check": [...]} to .cairn/config.json',
    })
  }
  return config.check
}
