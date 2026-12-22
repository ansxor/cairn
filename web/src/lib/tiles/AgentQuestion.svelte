<script lang="ts">
  import type { AgentCommand, AgentEvent } from '../../../../packages/shared'
  import Button from '../design/Button.svelte'
  import { mountQuestionForm } from './questionForm'

  type Question = Extract<AgentEvent, { type: 'Question' }>
  type Answer = Extract<AgentCommand, { type: 'answer' }>
  interface Props {
    question: Question
    onanswer: (command: Answer) => void
    disabled?: boolean
  }

  let { question, onanswer, disabled = false }: Props = $props()
  const prefix = $props.id()
  let host = $state<HTMLDivElement>()
  let readData: (() => Extract<Answer['response'], { data: unknown }>['data']) | undefined
  let seconds = $state(0)
  let error = $state('')

  $effect(() => {
    if (question.method !== 'form' || !host) return
    readData = mountQuestionForm(host, question.html, prefix)
    if (!readData) answer({ cancelled: true })
    return () => { readData = undefined }
  })

  $effect(() => {
    const deadline = question.expiresAt
    if (!deadline) return
    const update = () => { seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) }
    update()
    const interval = window.setInterval(update, 1000)
    return () => window.clearInterval(interval)
  })

  function answer(response: Answer['response']) {
    if (!disabled) onanswer({ type: 'answer', id: question.id, response })
  }

  function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault()
    if (disabled) return
    const form = event.currentTarget
    error = ''
    if (question.method === 'form') {
      if (!readData) return
      const data = readData()
      if (form.reportValidity()) answer({ data })
      return
    }
    if (question.method === 'select') return
    const values = new FormData(form)
    if (question.method === 'ask') {
      const { questions } = question
      const answers = questions.map((item, index) => {
        const picks = values.getAll(`pick-${index}`)
        const customInput = String(values.get(`other-${index}`) ?? '').trim()
        const selectedOptions = [...new Set(item.options.filter((_, i) => picks.includes(String(i))).map(option => option.label))]
        return {
          id: item.id,
          selectedOptions,
          ...((item.multi || picks.includes('other')) && customInput ? { customInput } : {}),
        }
      })
      const missing = answers.findIndex((entry, index) => !questions[index].multi && !entry.selectedOptions.length && !entry.customInput)
      if (missing !== -1) {
        error = 'Choose an option or enter your own answer.'
        form.querySelector<HTMLInputElement>(`[name="other-${missing}"]`)?.focus()
        return
      }
      answer({ answers })
    } else {
      answer({ value: String(values.get('value') ?? '') })
    }
  }
</script>

<form class=question autocomplete=off novalidate onsubmit={submit}>
  <header>
    <svg width=14 height=14 viewBox="0 0 16 16" fill=none stroke=currentColor stroke-width=1.4 stroke-linecap=round stroke-linejoin=round aria-hidden=true>
      <path d="M3 2h10a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H7l-4 2.5V12a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z"/>
      <path d="M6.5 5.5a1.5 1.5 0 1 1 2.25 1.3Q8 7.2 8 8m0 1.65v.05"/>
    </svg>
    {question.method === 'ask' && question.questions.length > 1 ? `${question.questions.length} questions` : 'Question'}
    {#if question.expiresAt}<span class=timer>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>{/if}
  </header>
  <div class=body>
    {#if question.method === 'form'}
      <div class=html-form bind:this={host}></div>
    {:else if question.method === 'ask'}
      {#each question.questions as item, index}
        <fieldset>
          <legend>
            {#if item.header}<small>{item.header}</small>{/if}
            {item.question}
            {#if item.multi}<small>Choose all that apply</small>{/if}
          </legend>
          {#each item.options as option, i}
            <label class=option>
              <input type={item.multi ? 'checkbox' : 'radio'} name="pick-{index}" value={i} checked={item.recommended === i}>
              <span>
                {option.label}
                {#if item.recommended === i}<span class=badge>Recommended</span>{/if}
                {#if option.description}<small>{option.description}</small>{/if}
                {#if option.preview}<pre>{option.preview}</pre>{/if}
              </span>
            </label>
          {/each}
          <div class=other>
            {#if !item.multi}
              <label class=option><input type=radio name="pick-{index}" value=other>Other</label>
            {/if}
            <input name="other-{index}" placeholder={item.multi ? 'Other…' : 'Your answer'} aria-label="Other answer"
              oninput={(event) => {
                const other = event.currentTarget.parentElement?.querySelector<HTMLInputElement>('input[type=radio]')
                if (other) other.checked = true
              }}>
          </div>
        </fieldset>
      {/each}
    {:else if question.method === 'select'}
      <div class=title>{question.title}</div>
      {const select = $derived(question)}
      {#each select.options as option, index}
        {const marked = $derived(select.selectionMarker && index < (select.markableCount ?? select.options.length))}
        {const current = $derived(select.initialIndex === index)}
        {const checked = $derived(select.selectionMarker === 'checkbox' ? select.checkedIndices?.includes(index) : current)}
        {const description = $derived(select.optionDetails?.[index]?.description)}
        <button type=button class={['choice', { current }]} {disabled} onclick={() => answer({ value: option })}>
          {#if marked}
            <span class={['mark', { round: select.selectionMarker === 'radio', checked }]}>
              {#if checked}<svg viewBox="0 0 12 12" aria-label=Selected><path d="m2 6 3 3 5-6" fill=none stroke=currentColor stroke-width=1.6 /></svg>{/if}
            </span>
          {/if}
          <span>{option}{#if description}<small>{description}</small>{/if}</span>
          <svg class=arrow width=14 height=14 viewBox="0 0 16 16" aria-hidden=true><path d="m6 4 4 4-4 4" fill=none stroke=currentColor stroke-width=1.5 stroke-linecap=round /></svg>
        </button>
      {/each}
    {:else}
      <label class=title for={prefix}>{question.title}</label>
      {#if question.method === 'editor'}
        <textarea id={prefix} name=value rows=5 value={question.prefill ?? ''}></textarea>
      {:else}
        <input id={prefix} type={question.secret ? 'password' : 'text'} autocomplete={question.secret ? 'new-password' : 'off'} name=value placeholder={question.placeholder}>
      {/if}
    {/if}
  </div>
  <footer>
    {#if error}<span role=alert>{error}</span>{/if}
    <Button variant=ghost {disabled} onclick={() => answer({ cancelled: true })}>Cancel</Button>
    {#if question.method !== 'select'}
      <Button type=submit variant=primary {disabled}>Submit</Button>
    {/if}
  </footer>
</form>

<style>
  .question {
    --button-height: 27px;
    min-width: 0;
    flex: none;
    border: 1px solid var(--border-strong);
    background: var(--surface-raised);
    border-radius: var(--r-lg);
    overflow: hidden;
    font-size: var(--fs-sm);
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  header, footer, .choice, .option, .question :global(.other) {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  header {
    padding: 10px 12px 0;
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: 550;
  }
  header svg { color: var(--accent); }
  .timer { margin-left: auto; font-variant-numeric: tabular-nums; }
  .body {
    max-height: clamp(144px, 48cqh, 460px);
    padding: 9px 12px 12px;
    overflow: auto;
    overscroll-behavior: contain;
  }
  .title, .question :global(legend), .html-form :global(:is(h1,h2,h3,h4,h5,h6)) {
    display: block;
    margin: 0 0 7px;
    padding: 0;
    font-size: var(--fs-md);
    font-weight: 600;
    line-height: 1.45;
    white-space: pre-wrap;
  }
  .question :global(fieldset), .html-form :global(card) {
    display: block;
    min-width: 0;
    padding: 0;
    border: none;
    margin: 0;
  }
  .question :global(fieldset + fieldset), .html-form :global(card + card) {
    margin-top: 14px;
    padding-top: 5px;
  }
  .html-form :global(p) { margin: 0 0 7px; }
  .html-form :global(:is(ol,ul)) { padding-inline-start: 20px; }
  .html-form :global(img) { display: block; max-width: 100%; max-height: 200px; object-fit: contain; margin-bottom: 8px; }
  .question :global(pre), .html-form :global(table) {
    overflow: auto;
    margin: 6px 0;
    padding: 7px;
    border-radius: var(--r-sm);
    background: var(--surface-sunken);
    font-size: var(--fs-xs);
  }
  .question :global(pre) { white-space: pre-wrap; font-family: var(--mono); }
  .html-form :global(:is(th,td)) { padding: 3px 6px; text-align: left; }
  .question :global(small) {
    display: block;
    font-size: var(--fs-xs);
    color: var(--muted);
    font-weight: 400;
    white-space: pre-wrap;
  }
  .badge { margin-left: 4px; font-weight: 500; color: var(--muted); font-size: var(--fs-xs); }
  .choice, .option, .html-form :global(label:has(input:is([type=checkbox],[type=radio]))) {
    display: flex;
    gap: 8px;
    width: 100%;
    text-align: left;
    cursor: pointer;
    margin: 3px 0;
    padding: 6px 8px;
    border: 1px solid var(--border-faint);
    border-radius: var(--r-sm);
    background: var(--surface);
  }
  .choice:hover:enabled, .option:hover, .html-form :global(label:hover:has(input:is([type=checkbox],[type=radio]))) {
    background: var(--surface-2);
    border-color: var(--border-strong);
  }
  .choice.current, .option:has(:checked), .html-form :global(label:has(:checked)) {
    border-color: var(--accent-line);
    background: var(--accent-soft);
  }
  .option { align-items: flex-start; }
  .choice:disabled, .html-form :global(label:has(:disabled)) { opacity: .55; cursor: not-allowed; }
  .choice span, .option span { min-width: 0; }
  .arrow { flex: none; margin-left: auto; color: var(--faint); }
  .mark {
    flex: none;
    width: 13px;
    height: 13px;
    border: 1px solid var(--border-strong);
    border-radius: 3px;
  }
  .mark.round { border-radius: 50%; }
  .mark.checked { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
  .mark svg { display: block; }
  .question :global(input) { accent-color: var(--accent); }
  .question :global(input:is([type=checkbox], [type=radio])) {
    cursor: pointer;
    flex: none;
    margin: 2px 0 0;
    width: 13px;
    height: 13px;
  }
  .question :global(:is(textarea, select, input:not([type=radio],[type=checkbox],[type=range],[type=hidden]))) {
    display: block;
    width: 100%;
    min-width: 0;
    margin: 4px 0;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-sm);
    padding: 6px 8px;
    color: var(--text);
    background: var(--surface-sunken);
  }
  .question :global(textarea) { resize: vertical; min-height: 58px; }
  .question :global(select) { cursor: pointer; }
  .question :global(.other label) { flex: none; width: auto; }
  .html-form :global(.verdict) { display: flex; gap: 5px; flex-wrap: wrap; }
  .html-form :global(.verdict label) { flex: 1; justify-content: center; }
  footer {
    justify-content: flex-end;
    padding: 7px 10px;
    border-top: 1px solid var(--border-faint);
  }
  footer :global(button) { font-size: var(--fs-sm); border-radius: var(--r-sm); }
  footer span { margin-right: auto; font-size: var(--fs-xs); color: var(--danger); }
</style>
