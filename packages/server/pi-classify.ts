import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PiEndpoint } from './local-model'
import type { WatcherModel } from './watcher-settings'
import type { JudgeOptions } from '../shared/discussion'

export async function classifyWithPi(
  model: PiEndpoint | Extract<WatcherModel, { mode: 'pi' }>,
  system: string,
  input: string,
  signal: AbortSignal,
  options?: JudgeOptions,
) {
  signal.throwIfAborted()

  const registered = 'provider' in model
  const provider = registered ? null : {
    baseUrl: model.baseUrl,
    api: 'openai-completions',
    apiKey: '$CAIRN_PI_API_KEY',
    models: [{
      id: model.id,
      maxTokens: options ? 256 : 1024,
      compat: { maxTokensField: 'max_tokens' },
      samplingParams: model.id === 'cairn-handoff' ? { temperature: 0, chat_template_kwargs: { enable_thinking: false } } : { temperature: 0 },
    }],
  }
  const dir = await mkdtemp(join(tmpdir(), 'cairn-pi-'))
  try {
    if (provider) {
      await writeFile(join(dir, 'models.json'), JSON.stringify({ providers: { cairn: provider } }))
      await writeFile(join(dir, 'settings.json'), JSON.stringify({ retry: { enabled: false } }))
    }
    signal.throwIfAborted()
    const proc = Bun.spawn([
      'pi', '--print', '--mode', 'json', '--offline', '--system-prompt', system,
      ...registered ? [] : ['--agent-dir', dir],
      '--no-session', '--no-approve', '--no-context-files',
      '--no-tools', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes',
      '--provider', registered ? model.provider : 'cairn', '--model', registered ? model.model : model.id,
      '--thinking', registered && options ? options.effort : 'off',
    ], {
      cwd: dir,
      env: {
        ...registered ? process.env : { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, CAIRN_PI_API_KEY: model.apiKey || 'no-key' },
        PI_CACHE_RETENTION: options?.cache ?? 'short',
      },
      stdin: new Blob([input]),
      stdout: 'pipe',
      stderr: 'ignore',
      signal,
      killSignal: 'SIGKILL',
    })
    const [output, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    signal.throwIfAborted()
    if (code !== 0) throw new Error(`Pi classification failed (exit ${code})`)
    for (const line of output.split('\n').reverse()) {
      if (!line.startsWith('{"type":"message_end"')) continue
      const { message } = JSON.parse(line)
      if (message.role !== 'assistant') continue
      const text = message.content.filter((part: { type: string }) => part.type === 'text')
        .map((part: { text: string }) => part.text).join('').trim()
      if (text) return { text: String(text), tokens: Number(message.usage?.totalTokens ?? 0), cost: Number(message.usage?.cost?.total ?? 0) }
      break
    }
    throw new Error('Pi returned no assistant text.')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
