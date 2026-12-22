import { errorDetail } from './util'

export interface NativeSpawnOptions {
  program: string
  args: string[]
  cwd: string
  env: Array<{ key: string; value: string }>
  cols: number
  rows: number
  scrollback: number
}

export interface NativeExitInfo {
  code?: number | null
  signal?: string | null
  success: boolean
}

export interface NativePtySession {
  write(data: string | Buffer): void
  resize(cols: number, rows: number): void
  scrollback(): string
  clear(): void
  kill(): void
  alive(): boolean
  pid(): number | null
}

export interface NativeAddon {
  PtySession: {
    spawn(
      options: NativeSpawnOptions,
      onOutput: (chunk: string) => void,
      onExit: (info: NativeExitInfo) => void,
    ): NativePtySession
  }
}

let cached: NativeAddon | undefined

function isNativeAddon(value: unknown): value is NativeAddon {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return false
  if (!('PtySession' in value)) return false
  const session = value.PtySession
  if (!session || (typeof session !== 'object' && typeof session !== 'function')) return false
  return 'spawn' in session && typeof session.spawn === 'function'
}

export function loadNativePty(): NativeAddon {
  if (cached) return cached
  try {
    // Bun embeds literal `.node` requires in both local runs and compiled executables.
    const loaded: unknown = require('../../native/cairn-pty/cairn-pty.node')
    if (!isNativeAddon(loaded)) throw new Error('native PTY addon has an unexpected export shape')
    cached = loaded
    return loaded
  } catch (error) {
    throw new Error(`native PTY addon unavailable (build with \`bun run native\`): ${errorDetail(error)}`, { cause: error })
  }
}

export function nativePtyAvailable(): boolean {
  try {
    loadNativePty()
    return true
  } catch {
    return false
  }
}
