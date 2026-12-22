<script lang="ts" module>
  const star = 'M12 2 14 10 22 12 14 14 12 22 10 14 2 12 10 10Z'
  const bulb = 'M9 17c0-3-4-3.5-4-8a7 7 0 0 1 14 0c0 4.5-4 5-4 8m-6 1h6m-5 3h4'
  const folder = 'M2 7V5a1 1 0 0 1 1-1h6l3 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-2'
  const gauge = 'M3.4 18a10 10 0 1 1 17.2 0M12 14l5-6'
  const icons: Record<string, string> = {
    model: star, modelpreset: star, switch: star, advisor: star,
    wt: `${folder}M2 12h9m-3-3 3 3-3 3`, move: `${folder}M2 12h9m-3-3 3 3-3 3`,
    dirs: `${folder}M2 7v10`, 'add-dir': `${folder}M2 12h8m-4-4v8`, 'remove-dir': `${folder}M2 12h8`,
    effort: 'M4 19v-3m5 3v-7m5 7V8m5 11V4', usage: gauge, stats: gauge, perf: gauge, context: gauge,
    plan: 'M9 5h12M9 12h12M9 19h12M3 5h1m-1 7h1m-1 7h1',
    compact: 'M3 8h5V3M3 3l5 5m13 8h-5v5m5 0-5-5M3 16h5v5m-5 0 5-5M21 8h-5V3m5 0-5 5',
    memory: 'M12 5a4 4 0 0 0-8 1v1a4 4 0 0 0 0 7v2a4 4 0 0 0 8 1V5a4 4 0 0 1 8 1v1a4 4 0 0 1 0 7v2a4 4 0 0 1-8 1M8 9c3 0 4-2 4-4m0 12c0-3 1-5 4-5',
    fast: 'm14 2-11 12h8l-1 8 11-12h-8Z',
    relay: 'M3 8h17l-4-4m5 12H4l4 4',
    reload: 'M3 12a9 9 0 1 0 3-6L3 9m0-6v6h6',
    computer: 'M3 4h18v13H3zM12 17v4m-4 0h8',
    session: 'M4 4h16v13H9l-5 4z',
    commit: 'M2 12h5a5 5 0 1 1 10 0h5m-15 0a5 5 0 0 0 10 0',
  }
</script>

<script lang="ts">
  import type { CommandMenu, CommandState } from './commands'

  let { id, editor, menu, agentState, active = $bindable(), onpick }: {
    id: string
    editor: HTMLDivElement
    menu: CommandMenu
    agentState: CommandState | null
    active: number
    onpick: (index: number) => void
  } = $props()

  let list: HTMLDivElement
  const argumentsOnly = $derived(menu.prefix !== '/')
  const effort = $derived(agentState?.configuredThinkingLevel ?? agentState?.thinkingLevel)

  function current(name: string) {
    if (argumentsOnly) return menu.prefix === '/effort ' && effort === name ? 'current' : ''
    if (name === 'model' && agentState?.model) return `${agentState.model.provider}/${agentState.model.id}`
    if (name === 'effort') return effort
    if (name === 'compact' && agentState?.contextUsage) return `context ${Math.round(agentState.contextUsage.percent)}% used`
    return ''
  }

  function position() {
    const tile = editor.closest<HTMLElement>('.agent-tile')
    if (!tile) return
    const frame = tile.getBoundingClientRect()
    const box = editor.getBoundingClientRect()
    const scale = frame.width / tile.offsetWidth
    if (!scale) return
    const selection = window.getSelection()
    const caret = selection?.rangeCount && editor.contains(selection.focusNode) ? selection.getRangeAt(0).getBoundingClientRect() : null
    const line = caret?.height ? caret : box
    const below = (frame.bottom - line.bottom) / scale - 10
    const above = (line.top - frame.top) / scale - 10
    const up = below < 238 && above > below
    const left = (line.left - box.left) / scale - 10
    list.style.left = `${Math.max(0, Math.min(left, editor.offsetWidth - list.offsetWidth))}px`
    list.style.maxHeight = `${Math.min(238, up ? above : below)}px`
    list.style.top = up ? 'auto' : `${(line.bottom - box.top) / scale + 4}px`
    list.style.bottom = up ? `${(box.bottom - line.top) / scale + 4}px` : 'auto'
  }

  $effect(() => {
    const observer = new ResizeObserver(position)
    observer.observe(editor)
    const tile = editor.closest('.agent-tile')
    if (tile) observer.observe(tile)
    return () => observer.disconnect()
  })

  $effect(() => {
    menu.query
    position()
  })

  $effect(() => {
    const option = list.children[active] as HTMLElement | undefined
    if (!option) return
    const bottom = option.offsetTop + option.offsetHeight + 5
    if (option.offsetTop - 5 < list.scrollTop) list.scrollTop = option.offsetTop - 5
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
  })
</script>

<div {id} bind:this={list} class={['command-menu', argumentsOnly && 'arguments-only']} role="listbox" aria-label={argumentsOnly ? `${menu.prefix.trim()} arguments` : 'Slash commands'}>
  {#each menu.rows as row, i (row.name)}
    {const status = $derived(current(row.name))}
    {const label = $derived(menu.prefix + row.name)}
    <button type="button" role="option" tabindex="-1" id={`${id}-${i}`} aria-selected={active === i}
      aria-label={label} aria-describedby={`${id}-description-${i}`} data-command={row.name}
      title={`${label}${row.argumentHint ? ` ${row.argumentHint}` : ''}\n${row.description}`}
      onpointermove={event => { if (event.pointerType === 'mouse') active = i }}
      onmousedown={event => event.preventDefault()} onclick={() => onpick(i)}>
      {#if !argumentsOnly}
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d={row.source === 'skill' ? bulb : icons[row.name] ?? 'm5 6 6 6-6 6m8 0h7'} />
        </svg>
      {/if}
      <span class="name">{#if menu.query && row.name.toLowerCase().startsWith(menu.query)}<mark>{row.name.slice(0, menu.query.length)}</mark>{row.name.slice(menu.query.length)}{:else}{row.name}{/if}</span>
      <span class="description" id={`${id}-description-${i}`}>{row.description || row.argumentHint || ''}</span>
      {#if status}<span class="current">{status}</span>{/if}
    </button>
  {/each}
</div>

<style>
  .command-menu {
    position: absolute;
    z-index: 12;
    width: min(680px, 100%);
    padding: 5px;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    border: 1px solid var(--border-strong);
    border-radius: 17px;
    background: color-mix(in oklab, var(--surface-raised) 89%, transparent);
    backdrop-filter: blur(24px) saturate(125%);
    box-shadow: var(--shadow-pop);
    font: 400 13px/1.3 var(--sans);
  }
  .arguments-only { width: min(420px, 100%); }
  button {
    display: flex;
    width: 100%;
    align-items: center;
    height: 32px;
    gap: 10px;
    padding: 0 10px;
    border: 0;
    border-radius: 10px;
    background: none;
    color: var(--text);
    font: inherit;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
  }
  button[aria-selected=true] { background: color-mix(in oklab, var(--text) 10%, transparent); }
  svg { flex: none; color: var(--text-2); }
  span { overflow: hidden; text-overflow: ellipsis; }
  .name { flex: none; max-width: 58%; }
  .description { flex: 1; color: var(--text-2); }
  .current { max-width: 36%; color: var(--muted); font-size: 12px; }
  mark { background: color-mix(in oklab, var(--accent) 20%, transparent); color: inherit; }
  @container agent (max-width: 500px) {
    button { gap: 7px; padding: 0 7px; }
    .current { display: none; }
  }
</style>
