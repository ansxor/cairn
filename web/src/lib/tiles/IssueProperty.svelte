<script lang="ts">
  import { tick } from 'svelte'
  import Icon from '../canvas/Icon.svelte'

  type Field = 'Status' | 'Priority' | 'Assignee' | 'Labels'
  type Choice = { value: string; label: string }
  interface Props {
    field: Field
    options: Choice[]
    selected: string[]
    onselect: (value: string) => void
  }
  let { field, options, selected, onselect }: Props = $props()
  const id = $props.id()
  const prompts = { Status: 'Change status…', Priority: 'Set priority to…', Assignee: 'Assign to…', Labels: 'Add labels…' }
  const multi = $derived(field === 'Labels')
  const value = $derived(selected[0] ?? '')
  const text = $derived(multi ? selected.join(', ') || field : value ? options.find(o => o.value === value)?.label || value : field)
  let trigger: HTMLButtonElement
  let popover: HTMLDivElement
  let search: HTMLInputElement
  let query = $state('')
  let open = $state(false)
  let index = $state(0)
  const filtered = $derived.by(() => {
    const term = query.trim().toLowerCase()
    if (!term) return options
    const matches = options.filter(o => o.label.toLowerCase().includes(term))
    if (multi && !matches.some(o => o.value.toLowerCase() === term)) {
      matches.push({ value: query.trim(), label: `Create “${query.trim()}”` })
    }
    return matches
  })

  function shortcut(row: Choice): string {
    if (multi) return ''
    const key = options.indexOf(row) + (field === 'Status' ? 1 : 0)
    return key < 10 ? String(key) : ''
  }

  function labelColor(name: string) {
    switch (name.toLowerCase()) {
      case 'bug': return '#ef5350'
      case 'feature': return '#bb82ef'
      case 'improvement': return '#3782db'
    }
    let hash = 0
    for (const c of name) hash = (hash * 31 + c.charCodeAt(0)) | 0
    return `oklch(68% 0.15 ${Math.abs(hash) % 360})`
  }

  function place() {
    const rect = trigger.getBoundingClientRect()
    const above = rect.top - 13
    const below = innerHeight - rect.bottom - 13
    const flip = below < popover.scrollHeight && above > below
    popover.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - popover.offsetWidth - 8))}px`
    popover.style.maxHeight = `${Math.max(0, flip ? above : below)}px`
    popover.style.top = flip ? 'auto' : `${rect.bottom + 5}px`
    popover.style.bottom = flip ? `${innerHeight - rect.top + 5}px` : 'auto'
  }

  $effect(() => {
    if (!open) return
    const observer = new ResizeObserver(place)
    observer.observe(trigger)
    observer.observe(popover)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  })

  function move(next: number) {
    index = next
    void tick().then(() => popover.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' }))
  }

  function choose(row: Choice) {
    onselect(row.value)
    if (multi) {
      query = ''
      search.focus()
      move(index)
    } else {
      popover.hidePopover()
      trigger.focus()
    }
  }

  function keys(event: KeyboardEvent) {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
    const key = event.key
    const row = !query && /^\d$/.test(key) ? filtered.find(o => shortcut(o) === key) : undefined
    if (key === 'Tab') {
      popover.hidePopover()
      trigger.focus()
      return
    }
    if (row) choose(row)
    else if (key === 'Enter') {
      if (filtered[index]) choose(filtered[index])
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      const n = filtered.length
      if (n) move((index + n + (key === 'ArrowDown' ? 1 : -1)) % n)
    } else return
    event.preventDefault()
    event.stopPropagation()
  }
</script>

{#snippet mark(key: string, label: string, button: boolean)}
  {#if field === 'Status'}
    <svg viewBox="0 0 16 16" fill="none" stroke-width="1.6" stroke="currentColor" data-status={key} aria-hidden="true">
      <circle cx="8" cy="8" r="6.4" stroke-dasharray={key === 'open' ? '1.7 1.7' : undefined} fill={key === 'done' || key === 'dropped' ? 'currentColor' : 'none'} />
      {#if key === 'claimed'}<path fill="currentColor" stroke="none" d="M8 3.7a4.3 4.3 0 0 1 0 8.6Z"/>
      {:else if key === 'review'}<circle cx="8" cy="8" r="3.8" fill="currentColor" stroke="none"/>
      {:else if key === 'done'}<path d="m4.6 8 2.1 2.2 4.8-4.9" stroke="white"/>
      {:else if key === 'dropped'}<path d="m5.4 5.4 5.2 5.2m-5.2 0 5.2-5.2" stroke="white"/>{/if}
    </svg>
  {:else if field === 'Priority'}
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      {#if !key}<path d="M1 8h3m2.5 0h3M12 8h3" stroke="currentColor" stroke-width="1.7"/>
      {:else if key === '0'}<rect x="1" y="1" width="14" height="14" rx="2"/><path stroke="var(--surface-raised)" stroke-width="2" d="M8 4v5m0 1.5V12"/>
      {:else}{#each [6,9,12] as h, j (h)}<rect x={1.5+j*5} y={14-h} width="3" height={h} rx="1" opacity={j < 4-Number(key) ? 1 : .38} />{/each}{/if}
    </svg>
  {:else if field === 'Assignee'}
    {#if key}<span class="avatar" style:background={labelColor(key)}>{label.slice(0,1).toUpperCase()}</span>
    {:else}<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6.9" stroke-dasharray="2 2"/><circle cx="8" cy="6" r="2"/><path d="M3.5 13c.6-4.5 8.4-4.5 9 0"/></svg>{/if}
  {:else if button && !key}
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M1 8 5 3h8a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H5Z"/><circle cx="6.5" cy="8" r=".7"/></svg>
  {:else}
    <span class="dot" style:background={labelColor(key)}></span>
  {/if}
{/snippet}

<button bind:this={trigger} type="button" class="property" aria-label={field} aria-haspopup="listbox" aria-expanded={open} popovertarget={id} title={text} data-shortcut={field[0]}>
  {@render mark(value, text, true)}<span class="label">{text}</span>
</button>
<div bind:this={popover} {id} popover="auto" class="menu" ontoggle={() => {
  open = popover.matches(':popover-open')
  query = ''
  if (open) {
    place()
    search.focus({ preventScroll: true })
    move(Math.max(0, options.findIndex(o => o.value === value)))
  }
}}>
  <div class="search">
    <input type="text" role="combobox" aria-label={prompts[field]} aria-controls="{id}-choices" aria-expanded={open} aria-activedescendant={filtered[index] ? `${id}-${index}` : undefined} placeholder={prompts[field]} autocomplete="off" bind:this={search} bind:value={query} oninput={() => move(0)} onkeydown={keys} />
    <kbd>{field[0]}</kbd>
  </div>
  <div id="{id}-choices" role="listbox" aria-label={field} aria-multiselectable={multi}>
    {#if multi && !query}<div class="caption">Workspace labels</div>{/if}
    {#each filtered as row, i (row.value)}
      <button type="button" role="option" tabindex="-1" data-index={i} id="{id}-{i}" aria-selected={selected.includes(row.value)} data-active={index === i} onpointermove={() => index = i} onclick={() => choose(row)}>
        {@render mark(row.value, row.label, false)}
        <span class="label">{row.label}</span>
        {#if selected.includes(row.value)}<Icon name="check" size={15} />{/if}
        {#if shortcut(row)}<span class="shortcut">{shortcut(row)}</span>{/if}
      </button>
    {:else}
      <div class="caption">No matches</div>
    {/each}
  </div>
</div>

<style>
  button, .search { display: flex; align-items: center; background: none; border: 0; color: var(--text-2); gap: 9px; }
  .property { gap: 6px; height: 28px; border-radius: var(--r-pill); padding: 0 10px; max-width: min(100%, 26ch); font-size: var(--fs-md); box-shadow: 0 1px 2px rgb(0 0 0 / .04); border: 1px solid var(--border); }
  .property:hover, .property[aria-expanded=true] { background: var(--surface-2); border-color: var(--border-strong); }
  .label { text-overflow: ellipsis; white-space: nowrap; overflow: hidden; text-align: left; flex: 1; }
  svg, .avatar { width: 15px; height: 15px; flex: none; }
  .avatar, .dot { border-radius: 50%; display: grid; place-items: center; color: white; font-size: 10px; font-weight: 650; }
  .dot { width: 9px; height: 9px; margin-inline: 3px; }
  [data-status=open], [data-status=dropped] { color: var(--faint); }
  [data-status=claimed] { color: #e8ac16; }
  [data-status=review] { color: var(--info); }
  [data-status=done] { color: #6569da; }
  .menu { position: fixed; inset: auto; width: min(244px, 100vw - 16px); padding: 0; margin: 0; border: 1px solid var(--border); border-radius: 13px; background: var(--surface-raised); color: var(--text); box-shadow: var(--shadow-pop); font-size: 13px; overflow: hidden; }
  .menu:popover-open { display: flex; flex-direction: column; }
  .search { padding: 0 12px 0 14px; min-height: 38px; border-bottom: 1px solid var(--border-faint); }
  input { flex: 1; min-width: 0; background: none; border: none; outline: none; color: var(--text); padding: 0; caret-color: var(--accent); }
  input::placeholder, .caption, .shortcut { color: var(--muted); }
  kbd { font: 11px var(--sans); padding: 1px 5px; border: 1px solid var(--border); border-radius: 5px; background: transparent; box-shadow: none; }
  [role=listbox] { padding: 6px; overflow: auto; max-height: 290px; overscroll-behavior: contain; }
  .caption { padding: 2px 8px 7px; font-size: 12px; }
  .menu button { height: 33px; width: 100%; border-radius: 8px; padding: 0 10px 0 9px; color: var(--text); }
  .menu button[data-active=true] { background: var(--surface-2); }
  .shortcut { font: 11px var(--mono); margin-left: 2px; }
  @media (max-width: 500px) { .property { font-size: var(--fs-sm); } }
</style>
