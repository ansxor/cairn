import { closeSync, openSync, unlinkSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pumpLines } from '../agents/util'

export interface PiEndpoint {
  baseUrl: string
  apiKey: string
  id: string
}

function spawnModel(model: string, apiKey: string) {
  const server = Bun.which('llama-server')
  if (!server) throw new Error('Install llama-server to run local handoffs.')
  const setpriv = process.platform === 'linux' && Bun.which('setpriv')
  const env = process.env

  // An unlinked descriptor keeps the key out of argv, the environment and the filesystem namespace.
  const path = join(tmpdir(), `cairn-${crypto.randomUUID()}`)
  const fd = openSync(path, 'wx+', 0o600)
  try {
    unlinkSync(path)
    writeSync(fd, `${apiKey}\n`, 0)
    return Bun.spawn([
      ...(setpriv ? [setpriv, '--pdeathsig', 'KILL', '--'] : []),
      server, '--offline', '--hf-repo', model, '--no-mmproj',
      '--alias', 'cairn-handoff', '--reasoning', 'off', '--ctx-size', '8192', '--parallel', '1',
      '--host', '127.0.0.1', '--port', '0', '--api-key-file', '/dev/stdin',
      '--no-ui', '--no-ui-mcp-proxy', '--no-agent', '--no-slots', '--poll', '0', '--log-jsonl',
    ], {
      env: {
        HOME: env.HOME,
        PATH: env.PATH,
        LLAMA_CACHE: env.LLAMA_CACHE,
        XDG_CACHE_HOME: env.XDG_CACHE_HOME,
        XDG_DATA_DIRS: env.XDG_DATA_DIRS,
        XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR,
        LD_LIBRARY_PATH: env.LD_LIBRARY_PATH,
        VK_DRIVER_FILES: env.VK_DRIVER_FILES,
        VK_ICD_FILENAMES: env.VK_ICD_FILENAMES,
      },
      stdin: fd, stdout: 'pipe', stderr: 'ignore',
    })
  } finally {
    closeSync(fd)
  }
}

interface RunningModel {
  proc: Bun.Subprocess
  ready: Promise<PiEndpoint>
}

function startModel(model: string): RunningModel {
  const apiKey = crypto.randomUUID()
  const proc = spawnModel(model, apiKey)
  const ready = Promise.withResolvers<PiEndpoint>()
  const kill = () => proc.kill('SIGKILL')
  process.once('exit', kill)
  const timeout = setTimeout(() => {
    ready.reject(new Error('Timed out starting the local handoff model.'))
    kill()
  }, 90_000)
  pumpLines(proc.stdout, (line) => {
    const address = /listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)/.exec(line)
    if (!address) return
    clearTimeout(timeout)
    ready.resolve({ baseUrl: `${address[1]}/v1`, apiKey, id: 'cairn-handoff' })
  })
  void proc.exited.then((code) => {
    process.off('exit', kill)
    clearTimeout(timeout)
    ready.reject(new Error(`llama-server exited (${code}). Check that ${model} is cached locally.`))
  })
  return { proc, ready: ready.promise }
}

export class HandoffModel {
  private running?: RunningModel
  private closed = false

  async get(model: string, signal?: AbortSignal): Promise<PiEndpoint> {
    signal?.throwIfAborted()
    if (this.closed) throw new Error('The handoff model has been closed.')
    if (!this.running) {
      this.running = startModel(model)
      void this.running.proc.exited.then(() => { this.running = undefined })
    }
    if (!signal) return this.running.ready
    const aborted = Promise.withResolvers<never>()
    const abort = () => aborted.reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    try {
      return await Promise.race([this.running.ready, aborted.promise])
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  async close(): Promise<void> {
    this.closed = true
    if (!this.running) return
    const { proc } = this.running
    proc.kill()
    const timeout = setTimeout(() => proc.kill('SIGKILL'), 2_000)
    await proc.exited
    clearTimeout(timeout)
  }
}
