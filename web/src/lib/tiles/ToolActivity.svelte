<script module lang="ts">
  import type { Call, Child } from './subagent'
  import { SvelteSet } from 'svelte/reactivity'
  import ToolResult from './ToolResult.svelte'

  const actions: Record<string, string> = {
    read: 'Read', glob: 'List', grep: 'Search', find: 'Find', web_search: 'Search web',
    edit: 'Edit', write: 'Write', bash: 'Run', run_command: 'Run', task: 'Delegate',
    lsp: 'Inspect', eval: 'Evaluate', ask: 'Ask', wait: 'Wait',
  }
  const paths: Record<string, string> = {
    file: 'M3 1.5h6l4 4v9H3z M9 1.5v4h4M5.5 8h5m-5 2.5h5',
    search: 'M11.5 6.5a5 5 0 1 1-10 0 5 5 0 1 1 10 0Zm-1.4 3.6 4.2 4.2',
    command: 'm2 4 4 4-4 4m6 0h6',
    edit: 'm2 14 1-4L11.5 1.5l3 3L6 13Zm7.5-10.5 3 3',
    tool: 'm6 4-4 4 4 4m4-8 4 4-4 4',
    task: 'M8 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM1 14v-1a4.5 3.5 0 0 1 9 0v1M10 3a2.5 2.5 0 0 1 0 5m1 2a4 4 0 0 1 4 4',
    wait: 'M13.5 9.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 1 1 11 0ZM6 1h4m-2 3V1m0 9 2-3',
  }
  function describe(call: Call) {
    let args: Record<string, unknown> = {}
    if (call.input?.startsWith('{')) {
      try { args = JSON.parse(call.input) } catch { /* Non-JSON tool arguments remain available in details. */ }
    }
    const name = call.name.replace(/^functions\./, '')
    const intent = typeof args.i === 'string' ? args.i : ''
    const path = String(args.path ?? args.file_path ?? args.filePath ?? '')
    const read = name === 'read' && !!path
    const hint = String(args.command ?? args.cmd ?? args.pattern ?? args.query ?? args.url ?? path).replace(/\s+/g, ' ').slice(0, 200)
    const icon = read ? 'file' : /grep|glob|find|search/.test(name) ? 'search' : /bash|command/.test(name) ? 'command' : /write|edit/.test(name) ? 'edit' : name === 'task' || name === 'wait' ? name : 'tool'
    const label = read ? 'Read' : intent || actions[name] || name.replaceAll('_', ' ')
    return { label, icon, hint, reveal: !!intent && !read, file: read ? path.split(/:(?=\d|raw\b|-\d)/)[0] : '' }
  }
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`
</script>

<script lang="ts">
  let { calls, agents = [], onopen, reveal = false }: { calls: Call[]; agents?: Child[]; onopen?: (id: string) => void; reveal?: boolean } = $props()
  let expanded = $state(false)
  const opened = new SvelteSet<string>()
  const rows = $derived.by(() => {
    const result: (ReturnType<typeof describe> & { calls: Call[] })[] = []
    const reads = new Map<string, typeof result[number]>()
    for (const call of calls) {
      const info = describe(call)
      const prior = info.file && reads.get(info.file)
      if (prior) {
        prior.calls.push(call)
        const suffix = info.hint.slice(info.file.length).replace(/^:/, '')
        if (suffix) prior.hint += `, ${suffix}`
      } else {
        const row = { ...info, calls: [call] }
        if (info.file) reads.set(info.file, row)
        result.push(row)
      }
    }
    return result
  })
  const running = $derived(calls.some(c => !c.done))
  const started = $derived(calls[0]?.started)
  const ended = $derived(calls.reduce((end, c) => Math.max(end, c.time ?? 0), 0))
  const hidden = $derived(Math.max(0, rows.length - 5))
  const visible = $derived(reveal || expanded || !hidden ? rows : rows.slice(hidden))
</script>

<div class="activity">
  <button type="button" class="work" aria-expanded={expanded} onclick={() => expanded = !expanded}>
    {running ? 'Working' : started && ended >= started ? `Worked for ${seconds(ended - started)}` : `${calls.length} tool ${calls.length === 1 ? 'call' : 'calls'}`}
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>
  </button>
  {#if !reveal && !expanded && hidden}
    <button type="button" class="show-more" aria-label="Show {hidden} earlier tool calls" onclick={() => expanded = true}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d={paths[rows[0].icon]}/></svg>+{hidden}
    </button>
  {/if}
  {#each visible as row (row.calls[0].id)}
    <details class="tool-call" data-failed={row.calls.some(c => c.failed)}
      open={reveal || opened.has(row.calls[0].id)}
      ontoggle={event => {
        const id = row.calls[0].id
        if (reveal) return
        if (event.currentTarget.open) opened.add(id)
        else opened.delete(id)
      }}>
      <summary title={row.hint}>
        <svg viewBox="0 0 16 16" aria-hidden="true" class={row.calls.some(c => !c.done) ? 'busy' : ''}><path d={paths[row.icon]}/></svg>
        <span>{row.label}</span>
        {#if row.hint}<code class={row.reveal && !expanded ? 'subtle' : ''}>{row.hint}</code>{/if}
        {#if row.calls.some(c => c.failed)}<small>Failed</small>{/if}
        <span class={expanded ? 'tail' : 'tail subtle'}>
          {#if row.calls.length > 1}{row.calls.length} reads
          {:else if row.calls[0].started && row.calls[0].time && row.calls[0].done}{seconds(row.calls[0].time - row.calls[0].started)}{/if}
          <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>
        </span>
      </summary>
      {#each reveal || opened.has(row.calls[0].id) ? row.calls : [] as call (call.id)}
        <ToolResult {call} {agents} {onopen} />
      {/each}
    </details>
  {/each}
</div>

<style>
  .activity { color: var(--muted); font-size: 13px; min-width: 0; }
  button, summary { display: flex; align-items: center; gap: 8px; padding: 0; background: none; color: inherit; border: 0; min-height: 26px; cursor: pointer; list-style: none; }
  .work { min-height: 24px; font-weight: 500; color: var(--text-2); gap: 5px; }
  button:hover, summary:hover { color: var(--text); }
  svg { flex: none; fill: none; stroke: currentColor; stroke-linejoin: round; stroke-linecap: round; stroke-width: 1.5; }
  summary > svg, .show-more svg { width: 14px; height: 14px; }
  .work[aria-expanded=true] svg, .tool-call[open] .tail svg { transform: rotate(90deg); }
  .subtle { opacity: 0; transition: opacity var(--dur-fast); }
  summary:is(:hover,:focus-visible) .subtle, details[open] .subtle { opacity: 1; }
  code, summary > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  code { color: var(--muted); flex: 0 4 auto; }
  .tail { margin-left: auto; display: flex; align-items: center; gap: 5px; flex: none; }
  .tail, code { font: 11.5px/1.55 var(--mono); }
  .busy { color: var(--accent); animation: pulse 1.2s ease-in-out infinite; }
  [data-failed=true] > summary { color: var(--danger); }
  @keyframes pulse { 50% { opacity: .35; } }
</style>
