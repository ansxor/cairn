import { resolve } from 'node:path'
import { Effect, Stream } from 'effect'
import type { AgentOptions } from '../shared'

export interface AgentProcess {
  stdin: {
    write(chunk: string | Uint8Array): unknown
    flush(): unknown
    end?: () => unknown
  }
  stdout: ReadableStream<Uint8Array>
  stderr: ReadableStream<Uint8Array>
  exited: Promise<number>
  kill(signal?: number | string): void
  pid: number
}

export function parseCommand(cmd: string | undefined, fallback: string[]): { program: string; args: string[] } {
  if (!cmd || !cmd.trim()) {
    if (fallback.length === 0) throw new Error('empty command')
    return { program: fallback[0], args: fallback.slice(1) }
  }
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  for (const ch of cmd) {
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (escaped) current += '\\'
  if (current) tokens.push(current)
  if (tokens.length === 0) return { program: fallback[0] ?? cmd, args: fallback.slice(1) }
  return { program: tokens[0], args: tokens.slice(1) }
}

export function resolveCairnInvocation(): { command: string; args: string[] } {
  if (!Bun.isStandaloneExecutable) {
    return { command: process.execPath, args: [resolve(import.meta.dir, '../cli/index.ts'), 'mcp'] }
  }
  return { command: process.execPath, args: ['mcp'] }
}

export function baseEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  return env
}

export function cairnEnv(options: AgentOptions): Record<string, string> {
  return {
    CAIRN_ROOT: options.root,
    CAIRN_URL: options.url,
    CAIRN_WORKSTREAM_ID: options.workstream.id,
    CAIRN_TICKET_ID: options.workstream.ticket_id == null ? '' : String(options.workstream.ticket_id),
    CAIRN_ROLE: options.role,
  }
}

export function agentEnv(options: AgentOptions, extra: Record<string, string> = {}): Record<string, string> {
  return { ...baseEnv(), ...cairnEnv(options), ...extra }
}

export function writeLine(proc: { stdin: AgentProcess['stdin'] }, value: string): void {
  try {
    proc.stdin.write(`${value}\n`)
    const flushed = proc.stdin.flush()
    if (flushed instanceof Promise) void flushed.catch(() => {})
  } catch {
    // The process closed its stdin; exit handling reports the lifecycle event.
  }
}

export function writeJsonLine(proc: { stdin: AgentProcess['stdin'] }, value: unknown): void {
  writeLine(proc, JSON.stringify(value))
}

export function closeStdin(proc: { stdin: AgentProcess['stdin'] }): void {
  try {
    const result = proc.stdin.end?.()
    if (result instanceof Promise) void result.catch(() => {})
  } catch {
    // Already closed.
  }
}

export function killProc(proc: { kill(signal?: number | string): void }): void {
  try {
    proc.kill()
  } catch {
    // Already exited.
  }
}

export function scheduleKill(proc: AgentProcess, delayMs = 500): void {
  const timer = setTimeout(() => killProc(proc), delayMs)
  const maybeUnref = timer as unknown as { unref?: () => void }
  maybeUnref.unref?.()
  void proc.exited.finally(() => clearTimeout(timer))
}

/** Pump newline-delimited text over an Effect Stream, splitting frames across chunks. */
export function pumpLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): void {
  const program = Stream.fromReadableStream({
    evaluate: () => stream,
    onError: (error: unknown) => error,
  }).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) => Effect.sync(() => onLine(line))),
    Effect.catchCause(() => Effect.void),
  )
  void Effect.runPromise(program).catch(() => {})
}

export function drainStream(stream: ReadableStream<Uint8Array>, onChunk?: (text: string) => void): void {
  const program = Stream.fromReadableStream({
    evaluate: () => stream,
    onError: (error: unknown) => error,
  }).pipe(
    Stream.decodeText(),
    Stream.runForEach((text) => Effect.sync(() => onChunk?.(text))),
    Effect.catchCause(() => Effect.void),
  )
  void Effect.runPromise(program).catch(() => {})
}

function stringifyUnknown(value: unknown): string | undefined {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function stringifyInput(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return value
  return stringifyUnknown(value)
}

function extractTextInner(value: unknown, depth: number): string | undefined {
  if (value === undefined || value === null || depth > 6) return undefined
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    const parts = value.map((item) => extractTextInner(item, depth + 1)).filter((part): part is string => part !== undefined && part.length > 0)
    return parts.length > 0 ? parts.join('\n') : undefined
  }
  if (typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  if (typeof record.text === 'string') return record.text
  if (typeof record.content === 'string') return record.content
  if (record.content !== undefined) {
    const fromContent = extractTextInner(record.content, depth + 1)
    if (fromContent !== undefined) return fromContent
  }
  if (typeof record.type === 'string' && record.text === undefined && record.content === undefined) {
    return undefined
  }
  if (typeof record.output === 'string') return record.output
  if (typeof record.error === 'string') return record.error
  if (typeof record.result === 'string') return record.result
  if (record.result !== undefined) {
    const fromResult = extractTextInner(record.result, depth + 1)
    if (fromResult !== undefined) return fromResult
  }
  if (typeof record.message === 'string') return record.message
  return stringifyUnknown(record)
}

export function extractText(value: unknown): string | undefined {
  return extractTextInner(value, 0)
}

function extractDiffInner(value: unknown, depth: number): string | undefined {
  if (value === undefined || value === null || depth > 6) return undefined
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) {
      const diff = extractDiffInner(item, depth + 1)
      if (diff) parts.push(diff)
    }
    return parts.length > 0 ? parts.join('\n') : undefined
  }
  if (typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  if (typeof record.diff === 'string' && record.diff.length > 0) return record.diff
  if (typeof record.patch === 'string' && record.patch.length > 0) return record.patch
  if (record.type === 'diff' && typeof record.path === 'string') {
    const oldText = typeof record.oldText === 'string' ? record.oldText : ''
    const newText = typeof record.newText === 'string' ? record.newText : ''
    const lines = [`--- a/${record.path}`, `+++ b/${record.path}`]
    for (const line of oldText.split('\n')) if (line.length > 0) lines.push(`-${line}`)
    for (const line of newText.split('\n')) if (line.length > 0) lines.push(`+${line}`)
    return lines.join('\n')
  }
  for (const key of ['content', 'details', 'result', 'output', 'items']) {
    if (record[key] !== undefined) {
      const diff = extractDiffInner(record[key], depth + 1)
      if (diff) return diff
    }
  }
  return undefined
}

export function extractDiff(value: unknown): string | undefined {
  return extractDiffInner(value, 0)
}

export function errorDetail(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return stringifyUnknown(error) ?? 'unknown error'
}


export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}
