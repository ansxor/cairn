<script lang="ts">
  import { onMount, tick } from 'svelte'
  import Icon from '../canvas/Icon.svelte'
  import Modal from '../design/Modal.svelte'
  import type { Child } from './subagent'
  import { formatCost } from './util'

  let { agents, onopen, onclose }: {
    agents: Child[]
    onopen: (id: string) => void
    onclose: () => void
  } = $props()

  type Step = Child['steps'][number]
  const kinds = ['Explore', 'Edit', 'Run', 'Agents', 'Other'] as const
  type Kind = typeof kinds[number]
  const colors = { Explore: '#0d8eab', Edit: '#848a05', Run: '#795fb5', Agents: '#a74c91', Other: '#737373' }
  const intervals = [100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 900000, 1800000, 3600000]
  const hints = [
    ['←', '→', 'scrub'], ['↑', '↓', 'lane'], [',', '.', 'step to step'], ['W', 'S', 'zoom'],
    ['A', 'D', 'pan'], ['F', 'focus'], ['0', 'fit'], ['↵', 'open'], ['Esc', 'glance'],
  ]

  function kind(step: Step): Kind {
    const name = step.name.toLowerCase().replace(/^functions\./, '')
    if (/read|glob|grep|find|search|fetch|lsp|inspect|list/.test(name)) return 'Explore'
    if (/edit|write|patch/.test(name)) return 'Edit'
    if (/bash|command|run|eval|exec|shell/.test(name)) return 'Run'
    if (/agent|task|delegate/.test(name)) return 'Agents'
    return 'Other'
  }

  const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
  const pad = (n: number) => String(n).padStart(2, '0')
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

  function duration(ms: number) {
    const seconds = Math.max(0, Math.round(ms / 100)) / 10
    if (seconds < 60) return ms > 0 && !seconds ? '<0.1s' : `${seconds}s`
    return `${Math.floor(seconds / 60)}m ${pad(Math.floor(seconds % 60))}s`
  }

  let root: HTMLDivElement
  let rows = $state<HTMLDivElement>()
  let list = $state<HTMLDivElement>()
  let width = $state(0)
  let now = $state(Date.now())
  let laneId = $state('')
  let picked = $state<number | null>(null)
  let paused = $state<number | null>(null)
  let view = $state<{ from: number; span: number } | null>(null)

  const origin = $derived(agents.length ? agents.reduce((t, a) => Math.min(t, a.started), Infinity) : now)
  const elapsed = $derived(Math.max(0, now - origin))
  const total = $derived(Math.max(1, elapsed))
  const cursor = $derived(paused ?? now)
  const span = $derived(view?.span ?? total)
  const from = $derived(view ? paused === null ? now - span : view.from : origin)
  const to = $derived(from + span)
  const lane = $derived(agents.find(a => a.id === laneId) ?? agents[0])
  const index = $derived.by(() => {
    if (!lane?.steps.length) return -1
    if (picked !== null && lane.steps[picked]) return picked
    for (let i = lane.steps.length - 1; i > 0; i--) {
      if (lane.steps[i].started <= cursor) return i
    }
    return 0
  })
  const moment = $derived(lane?.steps[index])
  const interval = $derived.by(() => {
    const min = span / Math.max(1, width / 94)
    return intervals.find(n => n >= min) ?? Math.ceil(min / 3600000) * 3600000
  })
  const ticks = $derived.by(() => {
    const times: number[] = []
    const first = origin + Math.ceil((from - origin) / interval) * interval
    for (let t = first; t < to; t += interval) times.push(t)
    return times
  })
  const breakdown = $derived.by(() => {
    const times = new Map<Kind, number>()
    let sum = 0
    if (lane) for (const step of lane.steps) {
      const ms = Math.max(0, end(lane, step) - step.started)
      const group = kind(step)
      times.set(group, (times.get(group) ?? 0) + ms)
      sum += ms
    }
    return kinds.flatMap(group => {
      const ms = times.get(group)
      return ms ? [{ group, percent: ms * 100 / sum }] : []
    })
  })

  onMount(() => {
    const surface = root
    const timer = setInterval(() => { now = Date.now() }, 500)
    surface.addEventListener('keydown', keydown)
    void tick().then(() => surface.focus({ preventScroll: true }))
    return () => {
      clearInterval(timer)
      surface.removeEventListener('keydown', keydown)
    }
  })

  $effect(() => {
    const row = agents.indexOf(lane)
    rows?.children[row]?.scrollIntoView({ block: 'nearest' })
  })
  $effect(() => {
    list?.children[index]?.scrollIntoView({ block: 'nearest' })
  })

  function clock(time: number, precise = false) {
    const ms = Math.max(0, time - origin)
    const seconds = Math.floor(ms / 1000)
    return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}${precise ? `.${Math.floor(ms % 1000 / 100)}` : ''}`
  }

  function end(agent: Child, step: Step) {
    return step.ended ?? agent.ended ?? now
  }

  function position(time: number) {
    return clamp((time - from) / span, 0, 1) * 100
  }

  function seek(time: number, step: number | null = null) {
    picked = step
    paused = time >= now ? null : Math.max(origin, time)
    if (view && (cursor < from || cursor > to)) view.from = clamp(cursor - span / 2, origin, now - span)
    root.focus({ preventScroll: true })
  }

  function select(agent: Child, i?: number) {
    laneId = agent.id
    const step = i === undefined ? undefined : agent.steps[i]
    seek(step ? (step.started + end(agent, step)) / 2 : cursor, i ?? null)
  }

  function jump(event: MouseEvent, start: number, length: number, agent?: Child) {
    if (agent) laneId = agent.id
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const fraction = event.detail ? clamp((event.clientX - bounds.left) / bounds.width, 0, 1) : 0.5
    seek(start + fraction * length)
  }

  function zoom(length: number, center = cursor) {
    const size = Math.max(500, length)
    view = size >= total ? null : { from: clamp(center - size / 2, origin, now - size), span: size }
  }

  function focusMoment() {
    if (!lane) return
    const start = moment?.started ?? lane.started
    const finish = moment ? end(lane, moment) : lane.ended ?? now
    seek((start + finish) / 2, moment ? index : null)
    zoom((finish - start) * 1.4)
  }

  function pan(by: number) {
    if (!view) return
    const left = clamp(from + by, origin, now - span)
    const time = cursor + left - from
    view.from = left
    seek(time)
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !lane) return
    const key = event.key.toLowerCase()
    switch (key) {
      case 'arrowleft': case 'arrowright': seek(cursor + (key === 'arrowleft' ? -1 : 1) * span / 100); break
      case 'arrowup': case 'arrowdown': select(agents[clamp(agents.indexOf(lane) + (key === 'arrowup' ? -1 : 1), 0, agents.length - 1)]); break
      case ',': case '.': if (moment) select(lane, clamp(index + (key === ',' ? -1 : 1), 0, lane.steps.length - 1)); break
      case 'w': zoom(span / 2); break
      case 's': zoom(span * 2); break
      case 'a': pan(-span / 4); break
      case 'd': pan(span / 4); break
      case 'f': focusMoment(); break
      case '0': case 'o': view = null; break
      case 'end': seek(now); break
      case 'enter':
        if (event.target !== root) return
        onopen(lane.id)
        break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    root.focus({ preventScroll: true })
  }
</script>

{#snippet swatch(group: Kind)}
  <i class="swatch" style:background={colors[group]}></i>{group}
{/snippet}

{#snippet status(value: string)}
  <span class={['status', { bad: value === 'failed' || value === 'aborted' }]} title={value}>
    {#if value === 'completed'}<Icon name="check" size={13} />
    {:else if value === 'failed' || value === 'aborted'}<Icon name="close" size={13} />
    {:else}<i class="dot"></i>{/if}
  </span>
{/snippet}

<Modal label="Work Tape" {onclose}>
  <div class="tape" bind:this={root} tabindex="-1">
    <header>
      <div class="title">
        <h2>Work Tape</h2>
        <button class={['live', { following: paused === null }]} title="Follow live edge (End)" onclick={() => seek(now)}><i class="dot"></i>Live</button>
      </div>
      <button class="close" aria-label="Close Work Tape" title="Close (Esc)" onclick={onclose}><Icon name="close" size={18} /></button>
      <span class="elapsed">{count(agents.length, 'lane')} · {duration(elapsed)} elapsed</span>
      <div class="controls">
        <button aria-label="Zoom out" title="Zoom out (S)" disabled={!view} onclick={() => zoom(span * 2)}><Icon name="minus" size={14} /></button>
        <button aria-label="Zoom in" title="Zoom in (W)" disabled={span <= 500} onclick={() => zoom(span / 2)}><Icon name="plus" size={14} /></button>
        <button title="Fit timeline (0)" disabled={!view} onclick={() => { view = null }}>Fit</button>
        <button title="Focus selection (F)" disabled={!lane} onclick={focusMoment}><Icon name="focus" size={13} /> Focus</button>
      </div>
    </header>

    <div class="chart">
      <div class="overview row">
        <div class="legend">{#each kinds as group}<span>{@render swatch(group)}</span>{/each}</div>
        <button class="map" aria-label="Jump to time in overview" onclick={event => jump(event, origin, total)}>
          {#each agents as agent (agent.id)}
            {#each agent.steps as step}
              {const group = $derived(kind(step))}
              <i style:background={colors[group]} style:top="{kinds.indexOf(group) * 20}%" style:left="{(step.started - origin) / total * 100}%" style:width="{(end(agent, step) - step.started) / total * 100}%"></i>
            {/each}
          {/each}
          {#if view}<span class="window" style:left="{(from - origin) / total * 100}%" style:width="{span / total * 100}%"></span>{/if}
        </button>
      </div>
      <div class="axis row">
        <strong>Thread / job</strong>
        <button class="ruler" aria-label="Move time cursor" bind:clientWidth={width} onclick={event => jump(event, from, span)}>
          {#each ticks as time (time)}
            {const x = $derived(position(time))}
            <span style:left="{x}%" class={{ first: x < 5 }}>{#if (100 - x) * width / 100 > 84}{clock(time, interval < 1000)}{/if}</span>
          {/each}
          <b>{clock(to, interval < 1000)}{to >= now ? ' now' : ''}</b>
        </button>
      </div>
      <div class="rows" bind:this={rows}>
        {#each agents as agent (agent.id)}
          <div class={['lane row', { selected: agent === lane }]}>
            <button class="job" aria-pressed={agent === lane} onclick={() => select(agent)} title={agent.intent || agent.task || agent.id}>
              {@render status(agent.status)}<strong>{agent.id}</strong>
              <span>{duration((agent.ended ?? now) - agent.started)}{agent.cost != null ? ` · ${formatCost(agent.cost)}` : ''}</span>
            </button>
            <div class="track">
              <button class="scrub" aria-label="Scrub {agent.id}" tabindex="-1" onclick={event => jump(event, from, span, agent)}></button>
              {#each ticks as time (time)}<i class="gridline" style:left="{position(time)}%"></i>{/each}
              {#each agent.steps as step, i}
                {const finish = $derived(end(agent, step))}
                {#if finish >= from && step.started <= to}
                  {const x = $derived(position(step.started))}
                  <button class="bar" style:left="min({x}%, 100% - 4px)" style:width="{position(finish) - x}%" style:background={colors[kind(step)]}
                    aria-pressed={agent === lane && index === i} title="{step.label} · {duration(finish - step.started)}" aria-label="{agent.id}: {step.label}"
                    onclick={() => select(agent, i)}></button>
                {/if}
              {/each}
              <i class="cursor" style:left="{position(cursor)}%"></i>
            </div>
          </div>
        {/each}
      </div>
    </div>

    {#if lane}
      {const state = $derived(moment?.failed ? 'failed' : moment?.ended != null ? 'completed' : lane.status)}
      <div class="workspace">
        <section>
          <div class="strip"><strong>Steps · {lane.id}</strong><span>{count(lane.steps.length, 'step')}</span></div>
          <div class="steps" bind:this={list}>
            {#each lane.steps as step, i}
              <button aria-pressed={index === i} onclick={() => select(lane, i)} title={step.label}>
                <span>{clock(step.started)}</span><i class="swatch" style:background={colors[kind(step)]}></i>
                <span class="label">{step.label}</span>
                {@render status(step.failed ? 'failed' : step.ended != null ? 'completed' : lane.status)}
                <span>{duration(end(lane, step) - step.started)}</span>
              </button>
            {:else}
              <p>{lane.ended != null ? 'No steps recorded.' : 'Waiting for the first step…'}</p>
            {/each}
          </div>
        </section>
        <aside>
          <div class="details">
            <strong>Moment</strong>
            <div class="badges">
              <span class={{ done: state === 'completed', bad: state === 'failed' || state === 'aborted' }}>
                {@render status(state)}{state === 'completed' ? 'done' : state}
              </span>
              {#if moment}<span>{@render swatch(kind(moment))}</span>{/if}
            </div>
            {#if moment}
              {const finish = $derived(end(lane, moment))}
              <h3>{moment.label}</h3>
              <span>{lane.id} · {clock(moment.started)} → {clock(finish)} · {duration(finish - moment.started)}</span>
            {:else}
              <h3>{lane.intent || lane.task || lane.id}</h3>
            {/if}
            <div class="summary"><strong>{lane.id}</strong>{count(lane.steps.length, 'step')}</div>
            {#if breakdown.length}
              <div class="mix">
                {#each breakdown as part}<i style:background={colors[part.group]} style:flex={part.percent}></i>{/each}
              </div>
              <div class="legend">{#each breakdown as part}<span>{@render swatch(part.group)} {Math.round(part.percent)}%</span>{/each}</div>
            {/if}
            {#if moment?.output && !moment.label.includes(moment.output)}
              {#key moment}<details><summary>Output</summary><pre>{moment.output}</pre></details>{/key}
            {/if}
          </div>
          <button class="open" onclick={() => onopen(lane.id)}>Open agent thread <span>↵</span></button>
        </aside>
      </div>
    {:else}
      <p class="empty">No subagents yet</p>
    {/if}
    <footer>
      <strong>Time cursor · {clock(cursor, interval < 1000)}</strong>
      <span>{paused === null ? 'Following live edge' : 'Paused'}</span>
      <div class="hints">
        {#each hints as keys}<span>{#each keys.slice(0, -1) as key}<kbd>{key}</kbd>{/each}{keys.at(-1)}</span>{/each}
      </div>
    </footer>
  </div>
</Modal>

<style>
  .tape {
    --teal: light-dark(#087175, #5cd2cb);
    --green: light-dark(#466d4b, var(--ok));
    --paper: light-dark(#f2f2f2, var(--surface-raised));
    --shade: color-mix(in srgb, var(--text) 3%, var(--paper));
    --line: color-mix(in srgb, var(--text) 7%, transparent);
    --selected: color-mix(in srgb, var(--text) 8%, var(--paper));
    --ink: light-dark(#363636, var(--text));
    --subtle: light-dark(#5c5c5c, var(--text-2));
    --pad: clamp(12px, 1.8vw, 28px);
    --names: clamp(155px, 14vw, 220px);
    width: calc(100vw - 32px);
    height: calc(100dvh - 32px);
    display: grid;
    grid-template-rows: auto auto minmax(0, 1fr) auto;
    background: var(--paper);
    color: var(--subtle);
    font: 12px/1.4 var(--sans);
    font-variant-numeric: tabular-nums;
    text-align: left;
    outline: none;
    overflow: hidden;
  }
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 0;
    background: transparent;
    border: 0;
    border-radius: 5px;
    min-width: 0;
    font: inherit;
    color: inherit;
  }
  button:focus-visible { outline: 2px solid var(--teal); outline-offset: -2px; }
  button:disabled { opacity: .45; }
  button:enabled:hover { background: var(--hover); color: var(--ink); }
  strong, b { font-weight: 600; }
  h2, h3 { margin: 0; font-weight: 600; color: var(--ink); }
  h2 { font-size: 18px; letter-spacing: -.03em; }
  h3 { margin: 9px 0 5px; font-size: 15px; }
  header {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 6px;
    padding: 14px var(--pad) 16px;
  }
  .title, .controls, .legend, .legend span, .badges, .badges span, footer, .hints, .hints span { display: flex; align-items: center; }
  .title { gap: 10px; }
  .live { padding: 1px 7px; font-size: 11px; font-weight: 600; text-transform: uppercase; border: 1px solid var(--line); border-radius: 99px; }
  .following, .live:hover, .window { color: var(--teal); background: color-mix(in srgb, var(--teal) 8%, transparent); border-color: color-mix(in srgb, var(--teal) 26%, transparent); }
  .dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
  .close, .controls { justify-self: end; }
  .close { width: 26px; height: 26px; }
  .controls { gap: 4px; }
  .controls button { padding: 0 8px; height: 24px; background: var(--line); font-weight: 500; }
  .chart { display: flex; flex-direction: column; max-height: 42dvh; padding: 0 var(--pad) 9px; }
  .row { display: grid; grid-template-columns: var(--names) minmax(0, 1fr); }
  .overview { flex: none; align-items: stretch; margin-bottom: 7px; }
  .legend { flex-wrap: wrap; gap: 3px 13px; font-size: 11px; }
  .overview .legend { display: grid; grid-template-columns: auto auto; justify-content: start; padding: 0 10px; gap: 2px 12px; }
  .legend span, .badges span { gap: 6px; white-space: nowrap; }
  .swatch { display: inline-block; flex: none; width: 8px; height: 8px; border-radius: 2px; }
  .map, .ruler, .track { position: relative; cursor: crosshair; }
  .map { background: var(--shade); box-shadow: inset 0 0 0 1px var(--line); overflow: hidden; }
  .map i, .window { position: absolute; min-width: 2px; height: 17%; }
  .window { top: 0; height: 100%; border: 1px solid var(--teal); box-shadow: 0 0 0 100vw var(--line); }
  .axis { height: 28px; flex: none; align-items: center; }
  .axis strong { padding-left: 10px; }
  .ruler { height: 100%; font-size: 11px; }
  .ruler span, .ruler b { position: absolute; white-space: nowrap; }
  .ruler span:not(.first) { transform: translateX(-50%); }
  .ruler b { right: 0; color: var(--teal); }
  .rows, .steps, .details { min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .lane { height: 45px; border-radius: 6px 0 0 6px; border-top: 1px solid var(--line); }
  .lane:last-child { border-bottom: 1px solid var(--line); }
  .selected, .steps [aria-pressed=true] { background: var(--selected); color: var(--ink); }
  .job { display: grid; grid-template-columns: auto minmax(0, 1fr); align-content: center; gap: 0 3px; text-align: left; padding: 0 8px; }
  .job strong, .job > span:last-child, .strip strong, .label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .job strong { font-size: 13px; color: var(--ink); }
  .job > span:last-child { grid-column: 2; font-size: 11px; color: var(--subtle); padding-left: 3px; }
  .status { display: inline-grid; place-items: center; width: 13px; color: var(--green); }
  .status .dot { color: var(--teal); }
  .bad { color: var(--danger); }
  .track { overflow: hidden; }
  .scrub, .gridline, .cursor, .bar { position: absolute; }
  .scrub { inset: 0; width: 100%; border-radius: 0; cursor: crosshair; }
  .gridline, .cursor { top: 0; height: 100%; width: 1px; background: var(--line); pointer-events: none; }
  .cursor { background: var(--teal); opacity: .65; transform: translateX(-1px); }
  .bar { top: 23%; height: 54%; min-width: 4px; border-radius: 2px; box-shadow: inset 0 0 0 1px rgb(0 0 0 / 10%); }
  .bar:hover { filter: brightness(1.15); z-index: 2; }
  .bar[aria-pressed=true], .bar:focus-visible { z-index: 1; outline: 3px solid var(--teal); outline-offset: 0; }
  .workspace { display: grid; min-height: 0; grid-template-columns: minmax(0, 1fr) clamp(270px, 28vw, 440px); border-top: 1px solid var(--line); }
  section, aside { display: flex; flex-direction: column; min-height: 0; min-width: 0; padding-top: 12px; }
  section { padding-left: var(--pad); padding-right: 8px; }
  .strip { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 5px 6px 10px; }
  .strip span { flex: none; font-size: 11px; }
  .steps button { width: 100%; display: grid; grid-template-columns: 44px auto minmax(0, 1fr) auto 46px; gap: 8px; padding: 4px 10px; text-align: left; }
  .steps .status:not(.bad) { color: inherit; }
  .steps button > span:last-child { text-align: right; white-space: nowrap; }
  .steps p { margin: 6px 10px; }
  aside { border-left: 1px solid var(--line); background: var(--shade); padding-bottom: 12px; gap: 10px; }
  .details { flex: 1; padding: 0 20px; overflow-wrap: anywhere; }
  .badges { gap: 6px; margin-top: 10px; }
  .badges > span { border: 1px solid transparent; background: var(--hover); border-radius: 5px; font-size: 11px; font-weight: 600; padding: 1px 6px; }
  .badges .done { color: var(--green); border-color: color-mix(in srgb, var(--green) 23%, transparent); background: color-mix(in srgb, var(--green) 12%, transparent); }
  .summary { display: grid; gap: 4px; margin: 14px 0 9px; }
  .mix { display: flex; height: 8px; gap: 2px; margin-bottom: 10px; border-radius: 3px; overflow: hidden; }
  details { margin-top: 14px; }
  summary { cursor: pointer; font-weight: 500; }
  pre { white-space: pre-wrap; font: 11px/1.5 var(--mono); }
  .open { flex: none; align-self: flex-end; margin-right: 20px; color: white; background: #067175; font-weight: 500; padding: 4px 12px; border-radius: 6px; }
  .open:enabled:hover { background: #085f62; color: white; }
  .open:focus-visible { outline-offset: 2px; }
  .open span { opacity: .8; }
  .empty { margin: auto; }
  footer { padding: 10px var(--pad); gap: 10px; background: var(--shade); border-top: 1px solid var(--line); white-space: nowrap; }
  footer strong { color: var(--ink); }
  .hints { gap: 12px; margin-left: auto; font-size: 11px; }
  .hints span { gap: 4px; }
  kbd { background: var(--line); font: inherit; padding: 0 4px; min-width: 16px; border: 0; color: inherit; }
  @media (max-width: 1040px) {
    .hints { gap: 7px; }
    .hints span:nth-child(4), .hints span:nth-child(5), .hints span:nth-child(6), .hints span:nth-child(7) { display: none; }
  }
  @media (max-width: 760px) {
    .hints { display: none; }
    .tape { --names: 132px; }
    .workspace { grid-template-columns: minmax(0, 1fr) 235px; }
    .overview .legend { padding-left: 4px; gap: 1px 7px; font-size: 10px; }
    .details { padding: 0 12px; }
    .steps button { padding: 5px; gap: 5px; grid-template-columns: 37px auto minmax(0, 1fr) auto 42px; }
  }
  @media (max-width: 620px) {
    .tape { width: calc(100vw - 20px); height: calc(100dvh - 20px); --names: 112px; }
    header { padding-block: 8px; gap: 3px; }
    h2 { font-size: 16px; }
    .controls button { padding: 0 5px; }
    .elapsed { font-size: 11px; }
    .overview { grid-template-columns: 1fr; gap: 6px; margin: 0; }
    .overview .legend { display: flex; gap: 5px 10px; }
    .map { height: 22px; }
    .chart { max-height: 35dvh; }
    .lane { height: 38px; }
    .job { padding: 0 3px; }
    .job strong { font-size: 12px; }
    .job > span:last-child { padding: 0; font-size: 10px; }
    .workspace { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) minmax(0, 1.25fr); }
    section, aside { padding-block: 6px; }
    aside { border-top: 1px solid var(--line); border-left: 0; gap: 4px; }
    .details > strong, .badges { display: inline-flex; margin: 0 6px 0 0; vertical-align: middle; }
    .summary { display: flex; gap: 8px; margin: 8px 0; }
    .open { margin-right: 12px; }
    footer { padding-block: 6px; font-size: 11px; }
  }
  @media (max-height: 560px) {
    .overview, footer { display: none; }
    header { padding-block: 6px; gap: 2px; }
    .chart { max-height: 32dvh; padding-bottom: 4px; }
    .lane { height: 36px; }
    section, aside { padding-block: 5px; }
    .workspace { grid-template-columns: minmax(0, 1fr) min(45vw, 260px); grid-template-rows: minmax(0, 1fr); }
    .open { margin-right: 6px; padding: 4px 6px; }
    .steps button { grid-template-columns: auto minmax(0, 1fr) auto; }
    .steps button > span:first-child, .steps .status { display: none; }
  }
</style>
