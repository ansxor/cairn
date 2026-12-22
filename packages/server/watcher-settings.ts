import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { JudgeOptions, WatcherSettings } from '../shared/discussion'

const modelId = z.string().trim().min(1).max(240).regex(/^[\w][\w.:/+@-]*$/)
const endpoint = z.string().trim().max(1024).pipe(z.url()).refine(raw => {
  const url = new URL(raw)
  return !url.search && !url.hash && !url.username && !url.password &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
}).transform(raw => new URL(raw).href.replace(/\/+$/, ''))
const judge = z.object({
  enabled: z.boolean().default(true),
  instructions: z.string().trim().max(4000).default(''),
  debounceMs: z.number().int().min(0).max(3600000).default(0),
  maxWaitMs: z.number().int().min(1).max(3600000).default(30000),
  maxInputTokens: z.number().int().min(4000).max(90000).default(6000),
  effort: z.enum(['off', 'low', 'medium', 'high']).default('off'),
  cache: z.enum(['short', 'long']).default('short'),
  onError: z.enum(['draft', 'wait']).default('draft'),
  includeSession: z.boolean().default(false),
})
const defaults: JudgeOptions = judge.parse({})

const configuration = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('local'), model: modelId }),
  z.object({ mode: z.literal('pi'), model: modelId, provider: z.string().regex(/^[\w.-]+$/) }),
  z.object({ mode: z.literal('remote'), model: modelId, baseUrl: endpoint, apiKey: z.string().trim().max(4096).regex(/^[!-~]*$/) }),
]).and(z.object({ judge: judge.default(defaults) }))
export type WatcherModel = z.infer<typeof configuration>
export const defaultWatcher: WatcherModel = { mode: 'local', model: process.env.CAIRN_HANDOFF_MODEL?.trim() || 'unsloth/Qwen3.5-4B-GGUF:Q6_K', judge: { ...defaults, includeSession: true } }

async function listPiModels() {
  const pi = Bun.which('pi')
  if (!pi) return []
  const proc = Bun.spawn([pi, '--offline', '--no-session', '--no-extensions', '--no-mcp', '--no-context-files',
    '--no-skills', '--no-approve', '--list-models'], {
    cwd: tmpdir(), stdout: 'pipe', stderr: 'ignore', signal: AbortSignal.timeout(8000),
  })
  const output = await new Response(proc.stdout).text()
  const models: WatcherSettings['models'] = []
  for (const line of output.split('\n')) {
    const [provider, id, context, maxOut] = line.trim().split(/\s+/)
    if (/^\d/.test(maxOut) && /^\d/.test(context) && modelId.safeParse(id).success) models.push({ provider, id, context })
  }
  return models
}

export class WatcherPreferences {
  private readonly file: string
  model: WatcherModel

  constructor(root: string) {
    const dir = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
    const id = createHash('sha256').update(root).digest('hex')
    this.file = join(dir, 'cairn', 'watchers', `${id}.json`)
    this.model = existsSync(this.file) ? configuration.parse(JSON.parse(readFileSync(this.file, 'utf8'))) : defaultWatcher
  }

  async handle(request: Request, apply: (model: WatcherModel) => void) {
    if (request.method === 'PUT') {
      if (!request.headers.get('content-type')?.startsWith('application/json')) return Response.json({ error: 'Expected JSON' }, { status: 415 })
      const body = await request.json().catch(() => null)
      const parsed = configuration.safeParse(body)
      if (!parsed.success) return Response.json({ error: 'Check the model ID and base URL. Use HTTPS or a loopback server without credentials or query parameters in its URL.' }, { status: 400 })
      const next = parsed.data
      if (next.mode === 'local' && next.judge.maxInputTokens > 6000) return Response.json({ error: 'Local watcher models support an input budget up to 6,000 tokens.' }, { status: 400 })
      if (next.mode !== 'local' && body.consent !== true) return Response.json({ error: 'Confirm sharing discussion context with the provider.' }, { status: 400 })
      if (next.mode === 'pi' && !(await listPiModels()).some(row => row.provider === next.provider && row.id === next.model)) {
        return Response.json({ error: 'Model unavailable. Check your Pi provider settings.' }, { status: 400 })
      }
      if (next.mode === 'remote') {
        if (body.keepKey === true) {
          if (this.model.mode !== 'remote' || this.model.baseUrl !== next.baseUrl) return Response.json({ error: 'Enter a new key for this endpoint.' }, { status: 409 })
          next.apiKey = this.model.apiKey
        }
      }
      try {
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
        const temp = `${this.file}.${crypto.randomUUID()}`
        writeFileSync(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
        renameSync(temp, this.file)
      } catch {
        return Response.json({ error: 'Cannot save watcher settings in the Cairn config directory.' }, { status: 500 })
      }
      this.model = next
      apply(next)
      return Response.json({ ok: true })
    } else if (request.method !== 'GET') return new Response(null, { status: 405 })

    const models = listPiModels()
    const cli = Bun.which('llama-cli')
    const cached: string[] = []
    if (cli) {
      const proc = Bun.spawn([cli, '--cache-list'], { stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(3000) })
      const output = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
      for (const match of output.join('\n').matchAll(/^\s*\d+\.\s+(\S+)/gm)) cached.push(match[1])
    }
    const { mode, model } = this.model
    return Response.json({ mode, model, cached, defaultLocal: defaultWatcher.model, judge: this.model.judge,
      provider: this.model.mode === 'pi' ? this.model.provider : '', models: await models,
      baseUrl: this.model.mode === 'remote' ? this.model.baseUrl : '',
      hasKey: this.model.mode === 'remote' && !!this.model.apiKey,
    } satisfies WatcherSettings, { headers: { 'cache-control': 'no-store' } })
  }
}
