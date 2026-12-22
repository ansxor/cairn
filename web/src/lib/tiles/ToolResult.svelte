<script lang="ts">
  import type { Call, Child } from './subagent'
  import AgentReply from './AgentReply.svelte'
  import { parseInlineDiff } from './diff'
  import { prettyMaybe } from './util'
  import CopyAction from './CopyAction.svelte'
  import Icon from '../canvas/Icon.svelte'

  let { call, agents, onopen }: { call: Call; agents: Child[]; onopen?: (id: string) => void } = $props()
  let rawCommand = $state(false)
  const name = $derived(call.name.replace(/^functions\./, ''))
  const args = $derived.by((): Record<string, unknown> => {
    if (!call.input?.startsWith('{')) return {}
    try { return JSON.parse(call.input) } catch { return {} }
  })
  const path = $derived(String(args.path ?? args.filePath ?? args.file_path ?? '').replace(/:(?:raw|[-\d]).*$/, ''))
  const command = $derived(String(args.command ?? args.cmd ?? ''))
  const pseudo = $derived.by(() => {
    const print = /^(?:echo|printf) '([^']*)'$/.exec(command)
    if (print && !print[1].includes('%')) return `print(${JSON.stringify(print[1])})`
    return `shell(${JSON.stringify(command)})`
  })
  const jobs = $derived.by(() => {
    if (name === 'task' && Array.isArray(args.tasks)) return args.tasks.map((row, i) => {
      const worker = agents.find(c => c.id === row.name) ?? agents.filter(c => c.parent === call.id)[i]
      return { worker, title: String(worker?.id ?? row.name ?? row.agent ?? 'Task'), body: String(row.task ?? '') }
    })
    if (name === 'wait') return agents.filter(c => !call.started || !c.ended || c.ended >= call.started)
      .filter(c => !call.done || !call.time || c.started <= call.time)
      .map(worker => ({ worker, title: worker.id, body: worker.output || worker.intent || worker.task || worker.status }))
    return []
  })
  const code = $derived(String(args.content ?? args.code ?? ''))
  const output = $derived(call.output?.replace(/\x1b\[[\d;]*[a-zA-Z]/g, '') ?? '')
  const fileOutput = $derived(['read', 'grep', 'ast_grep', 'lsp'].includes(name))
  const diff = $derived.by(() => {
    let before = 0, after = 0
    if (!call.diff || name === 'write') return []
    return parseInlineDiff(call.diff).map(line => {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line.text)
      if (hunk) { before = Number(hunk[1]); after = Number(hunk[2]) }
      if (line.kind === 'meta' || line.kind === 'hunk') return { ...line, number: '', sign: '' }
      const numbered = /^([+ -])\s*(\d+)[|:](.*)$/.exec(line.text)
      const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '
      const number = numbered?.[2] ?? ((line.kind === 'del' ? before : after) || '')
      if (before && line.kind !== 'add') before++
      if (after && line.kind !== 'del') after++
      return { ...line, sign, number, text: numbered?.[3] ?? line.text.replace(/^[+ -]/, '') }
    })
  })
  const file = $derived(path || diff.find(l => l.text.startsWith('+++ '))?.text.replace(/^\+\+\+ (b\/)?/, '') || call.input?.match(/^@@:open (.+)$/m)?.[1] || '')
  const folder = $derived(name === 'glob' && !call.failed)
  const language = (file: string) => file.split('.').at(-1)?.toLowerCase() ?? ''

  type Source = { path: string; lines: { number: string; text: string; match: boolean }[]; matches: number }
  const sources = $derived.by(() => {
    if (!fileOutput || !output) return []
    const sections: Source[] = []
    let current: Source = { path, lines: [], matches: 0 }
    const parents: string[] = []
    for (const raw of output.split('\n')) {
      const header = name !== 'read' && /^(#+) (.+)$/.exec(raw)
      if (header) {
        const depth = header[1].length - 1
        parents.length = depth
        if (header[2].endsWith('/')) { parents.push(header[2]); continue }
        if (current.lines.length) sections.push(current)
        current = { path: parents.join('') + header[2], lines: [], matches: 0 }
        continue
      }
      const line = /^([* >]?)(\d+)(?:[|:]|\s│\s)(.*)$/.exec(raw)
      const match = line?.[1] === '*' || line?.[1] === '>'
      if (match) current.matches++
      current.lines.push({ number: line?.[2] ?? '', text: line?.[3] ?? raw, match })
    }
    if (current.lines.length) sections.push(current)
    return sections
  })

  function highlight(el: HTMLElement, text: string, lang: string) {
    el.textContent = text
    if (!text.trim() || !lang || text.length > 50000) return
    let active = true
    void import('highlight.js/lib/common').then(({ default: hljs }) => {
      if (!active || !hljs.getLanguage(lang)) return
      el.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value
    })
    return () => { active = false }
  }
</script>

{#snippet label(title: string, count: number, text: string)}
  <div class="file">
    <Icon name="page" size={13} /><strong title={title}>{title}</strong>
    {#if count}<small>{count}</small>{/if}
    <CopyAction {text} label="Copy output" />
  </div>
{/snippet}

<div class={['result', { shell: !!command, failure: call.failed }]}>
  {#if jobs.length}
    {#if typeof args.context === 'string' && args.context}<details><summary>Shared context</summary><AgentReply text={args.context} /></details>{/if}
    <div class="jobs">
      {#each jobs as job, i (i)}
        <div class="job">
          <strong>{job.title}</strong> {job.worker?.agent ?? ''}
          <AgentReply text={job.body} />
          {#if job.worker && onopen}<button type="button" onclick={() => onopen?.(job.title)}>Open its chat ↗</button>{/if}
        </div>
      {/each}
    </div>
  {:else if command}
    <div class="command">
      <code {@attach node => highlight(node, rawCommand ? command : pseudo, rawCommand ? 'bash' : 'python')}></code>
      <CopyAction text={command} label="Copy command" />
      <button type="button" class="toggle" title={rawCommand ? 'Show pseudocode' : 'Show raw command'} onclick={() => rawCommand = !rawCommand}>{rawCommand ? 'Raw' : 'Pseudo'}</button>
    </div>
  {:else if code && !diff.length}
    <pre class="source">{#each code.split('\n') as line, i (i)}<span><b>{i + 1}</b><code {@attach node => highlight(node, line, name === 'eval' ? String(args.language || '') : language(file))}></code></span>{/each}</pre>
  {:else if !fileOutput && !folder && !diff.length && call.input}
    <pre {@attach node => highlight(node, prettyMaybe(call.input), 'json')}></pre>
  {/if}
  {#if diff.length}
    {@render label(file || 'Changes', 0, call.diff!)}
    <pre class="patch">{#each diff as line, i (i)}<span class={line.kind}><b>{line.number}</b><em>{line.sign}</em><code {@attach node => highlight(node, line.text, line.kind === 'meta' || line.kind === 'hunk' ? '' : language(file))}></code></span>{/each}</pre>
  {/if}
  {#if folder && output}
    <div class="paths">
      {#each output.split('\n').filter(Boolean) as entry, i (i)}
        <span><Icon name="page" size={12} />{entry}</span>
      {/each}
    </div>
  {:else if sources.length}
    {#each sources as source, index (index)}
      {#if source.path}{@render label(source.path, source.matches, source.lines.map(l => l.text).join('\n'))}{/if}
      <pre class="source">{#each source.lines as line, i (i)}<span class={line.match ? 'match' : ''}>{#if line.number}<b>{line.number}</b>{/if}<code {@attach node => highlight(node, line.text, source.lines.length > 500 ? '' : language(source.path))}></code></span>{/each}</pre>
    {/each}
  {:else if output && (call.failed || (!jobs.length && output !== call.diff && !diff.length && name !== 'write'))}
    <pre class={call.failed ? 'error' : 'stdout'}>{output}</pre>
  {:else if !call.done}
    <span>Running…</span>
  {:else if !diff.length && !code && !jobs.length && !command}
    <span>No output</span>
  {/if}
</div>

<style>
  .result { margin: 1px 0 5px 6px; border-left: 1px solid var(--border-strong); padding: 3px 0 3px 15px; max-height: min(45cqh, 420px); overflow: auto; font-size: var(--fs-sm); color: var(--muted); }
  .file, .command, .paths, .paths span { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .file, .paths span { padding: 0 8px; min-height: 24px; border-radius: 12px; border: 1px solid var(--border-faint); background: var(--surface-2); color: var(--text-2); }
  .file strong { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 550; }
  .file small { font-size: 10px; padding-inline: 5px; line-height: 16px; border-radius: 9px; background: var(--active); }
  .file :global(button), .command :global(button:not(.toggle)) { margin-left: auto; height: 22px; opacity: 0; flex: none; }
  .shell { background: var(--surface-2); border-left: 2px solid var(--ok); padding: 0; }
  .shell.failure { border-color: var(--danger); }
  .shell .command, .shell pre { padding: 8px 13px; }
  .shell .command { border-bottom: 1px solid var(--border); }
  .toggle, .job button { font: 11px var(--sans); border-radius: 4px; background: var(--surface); border: 1px solid var(--border); color: var(--muted); }
  .jobs { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(225px,100%),1fr)); gap: 8px; }
  .job { padding: 10px; border-radius: 10px; background: var(--surface-2); min-width: 0; }
  .job button { margin-top: 8px; padding: 4px 8px; }
  .job button:hover, .toggle:hover { background: var(--hover); color: var(--text); }
  .file:hover :global(button), .command:hover :global(button), .result :global(button:focus-visible) { opacity: 1; }
  .paths { flex-wrap: wrap; gap: 4px; overflow-wrap: anywhere; }
  .paths span { color: var(--info); max-width: 100%; }
  .command, pre { margin: 0; padding: 3px 2px; font: 12px/1.55 var(--mono); tab-size: 2; color: var(--text-2); overflow: auto; }
  .command { align-items: baseline; color: var(--text); }
  code { font: inherit; }
  .command code { white-space: pre-wrap; overflow-wrap: anywhere; }
  pre > span { display: block; width: max-content; min-width: 100%; min-height: 1lh; }
  pre b { user-select: none; display: inline-block; min-width: 3ch; text-align: right; margin-right: 14px; color: var(--faint); font-weight: 400; }
  .patch b { margin-right: 5px; }
  .patch em { font-style: normal; padding-right: 7px; }
  .source, .patch { background: color-mix(in oklab, var(--text) 2%, transparent); }
  .match b { color: var(--ok); }
  .match { color: var(--text); }
  .del { background: var(--danger-soft); color: var(--danger); }
  .add { background: var(--ok-soft); color: var(--ok); }
  .hunk { color: var(--info); }
  .meta { color: var(--muted); }
  .error { color: var(--danger); }
</style>
