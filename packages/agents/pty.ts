import { basename } from 'node:path'
import type { AgentCommand, AgentDriver, AgentEvent, AgentOptions } from '../shared'
import { buildMcpServers, injectOmpMcpConfig, injectProjectMcpConfig, type McpInjection } from './mcp'
import { loadNativePty, type NativeExitInfo, type NativePtySession } from './native'
import { cairnEnv, errorDetail, parseCommand } from './util'

export interface PtyDriverExtras {
  scrollback(): string
  pid(): number | null
  alive(): boolean
}

export type PtyAgentDriver = AgentDriver & PtyDriverExtras

const DEFAULT_COLS = 120
const DEFAULT_ROWS = 32
const SCROLLBACK_BYTES = 1024 * 1024

export async function startPtyDriver(options: AgentOptions, emit: (event: AgentEvent) => void): Promise<PtyAgentDriver> {
  const native = loadNativePty()
  const base = parseCommand(options.cmd, [process.env.SHELL || '/bin/bash'])
  const programName = basename(base.program)

  let injection: McpInjection | undefined
  try {
    if (programName === 'omp' || programName === 'oh-my-pi') {
      injection = injectOmpMcpConfig(options.workstream.path, buildMcpServers(options))
    } else if (programName === 'claude' || programName === 'claude-code') {
      injection = injectProjectMcpConfig(options.workstream.path, buildMcpServers(options))
    }
  } catch (error) {
    throw new Error(`failed to inject MCP config: ${errorDetail(error)}`, { cause: error })
  }

  const envOverrides = {
    ...cairnEnv(options),
    TERM: 'xterm-256color',
    TERM_PROGRAM: 'ghostty',
    COLORTERM: 'truecolor',
  }
  const env = Object.entries(envOverrides).map(([key, value]) => ({ key, value }))

  let closed = false
  let exited = false
  let injectionRestored = false
  let session: NativePtySession

  const restoreOnce = (): void => {
    if (injectionRestored) return
    injectionRestored = true
    try {
      injection?.restore()
    } catch {
      // Restoring project config is best effort.
    }
  }

  const onOutput = (chunk: string): void => {
    if (closed || chunk.length === 0) return
    emit({ type: 'TerminalOutput', data: chunk })
  }

  const onExit = (info: NativeExitInfo): void => {
    if (exited) return
    exited = true
    closed = true
    restoreOnce()
    const detail = exitDetail(info)
    emit(detail === undefined ? { type: 'StatusChange', status: 'exited' } : { type: 'StatusChange', status: 'exited', detail })
  }

  try {
    session = native.PtySession.spawn(
      {
        program: base.program,
        args: base.args,
        cwd: options.workstream.path,
        env,
        cols: DEFAULT_COLS,
        rows: DEFAULT_ROWS,
        scrollback: SCROLLBACK_BYTES,
      },
      onOutput,
      onExit,
    )
  } catch (error) {
    restoreOnce()
    throw new Error(`failed to spawn PTY ${base.program}: ${errorDetail(error)}`, { cause: error })
  }

  emit({ type: 'StatusChange', status: 'working' })

  if (options.prompt !== undefined && options.prompt.length > 0) {
    try {
      const suffix = options.prompt.endsWith('\r') || options.prompt.endsWith('\n') ? '' : '\r'
      session.write(`${options.prompt}${suffix}`)
    } catch {
      // Process may have already exited.
    }
  }

  return {
    send(command: AgentCommand) {
      if (closed) return
      switch (command.type) {
        case 'input':
          if (command.text.length > 0) {
            try {
              session.write(command.binary ? Buffer.from(command.text, 'latin1') : command.text)
            } catch {
              // Process exited; exit callback reports lifecycle.
            }
          }
          break
        case 'resize': {
          const cols = Math.max(1, Math.trunc(command.cols))
          const rows = Math.max(1, Math.trunc(command.rows))
          if (!Number.isFinite(cols) || !Number.isFinite(rows)) break
          try {
            session.resize(cols, rows)
          } catch {
            // Ignore resize after exit.
          }
          break
        }
        case 'approval':
          break
        case 'stop':
          try {
            if (session.alive()) session.write('\u0003')
          } catch {
            // Ignore stop after exit.
          }
          break
      }
    },
    close() {
      if (closed) return
      closed = true
      restoreOnce()
      try {
        session.kill()
      } catch {
        // Already exited.
      }
    },
    scrollback() {
      try {
        return session.scrollback()
      } catch {
        return ''
      }
    },
    pid() {
      try {
        return session.pid()
      } catch {
        return null
      }
    },
    alive() {
      try {
        return session.alive()
      } catch {
        return false
      }
    },
  }
}

export function isPtyDriver(driver: AgentDriver): driver is PtyAgentDriver {
  return (
    'scrollback' in driver &&
    typeof driver.scrollback === 'function' &&
    'pid' in driver &&
    typeof driver.pid === 'function' &&
    'alive' in driver &&
    typeof driver.alive === 'function'
  )
}

function exitDetail(info: NativeExitInfo): string | undefined {
  if (typeof info.signal === 'string' && info.signal.length > 0) return `signal ${info.signal}`
  if (typeof info.code === 'number' && info.code !== 0) return `exit ${info.code}`
  return undefined
}
