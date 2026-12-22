<script module lang="ts">
  import type { Candidate } from '../../../packages/shared/discussion'

  interface Draft {
    prompt: string
    snippets: { start: number; end: number; removed: string }[]
    selected: string[]
  }

  const drafts = new WeakMap<Candidate, Draft>()

  function compose(candidates: Candidate[]): Draft {
    let prompt = ''
    const snippets = candidates.map(({ text }) => {
      if (prompt && text) prompt += '\n\n'
      const start = prompt.length
      prompt += text.replace(/\r\n?/g, '\n')
      return { start, end: prompt.length, removed: '' }
    })
    return { prompt, snippets, selected: [] }
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import Icon from './canvas/Icon.svelte'
  import Button from './design/Button.svelte'
  import Modal from './design/Modal.svelte'

  interface Props {
    source: string
    agent: string
    candidates: Candidate[]
    onapprove: (text: string, files: Candidate['files']) => void
    saving: boolean
    onclose: (text: string, files: Candidate['files']) => void
    onreject: (reason: string) => void
  }

  let { source, agent, candidates, saving, onapprove, onclose, onreject }: Props = $props()
  let reason = $state('')
  const draft = $state(untrack(() => drafts.get(candidates[0]) ?? compose(candidates)))
  const files = $derived.by(() => {
    const unique = new Map<string, Candidate['files'][number]>()
    for (const candidate of candidates) for (const file of candidate.files) unique.set(file.id, file)
    return [...unique.values()]
  })
  const attachments = $derived(files.filter(file => draft.selected.includes(file.id)))
  const sensitive = $derived(
    /-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:password|passwd|secret|token|api[-_ ]?key|authorization)\b["']?\s*[:=]\s*\S|\bbearer\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{12,}|\$\$SEC\d+\$\$/i.test(draft.prompt)
    || attachments.some(file => /(?:^|\.)env(?:\.|$)|credentials|secrets?|id_(?:rsa|ed25519)|\.(?:pem|key|p12|pfx)$/i.test(file.name)),
  )

  function close() {
    drafts.set(candidates[0], draft)
    onclose(draft.prompt, attachments)
  }

  function edit(next: string) {
    const previous = draft.prompt
    let left = 0
    while (left < previous.length && previous[left] === next[left]) left++
    let right = previous.length
    const delta = next.length - previous.length
    while (right > left && right + delta > left && previous[right - 1] === next[right + delta - 1]) right--

    replaceRange(left, right, next)
  }

  function replaceRange(left: number, right: number, next: string) {
    const delta = next.length - draft.prompt.length
    for (const part of draft.snippets) {
      const { start, end } = part
      if (part.removed || end < left || start === end) continue
      if (start > right || (start === right && left < right)) {
        part.start += delta
        part.end += delta
      } else if (start <= left && right <= end) {
        part.end += delta
      } else {
        if (start >= left) part.start = right + delta
        part.end = end <= right ? left : end + delta
      }
      if (part.start >= part.end) part.removed = draft.prompt.slice(start, end)
    }
    draft.prompt = next
  }

  function toggle(index: number) {
    const part = draft.snippets[index]
    if (part.removed) {
      if (draft.prompt) draft.prompt += '\n\n'
      part.start = draft.prompt.length
      draft.prompt += part.removed
      part.end = draft.prompt.length
      part.removed = ''
      return
    }
    let { start, end } = part
    if (draft.prompt.startsWith('\n\n', end)) end += 2
    else if (draft.prompt.endsWith('\n\n', start)) start -= 2
    replaceRange(start, end, draft.prompt.slice(0, start) + draft.prompt.slice(end))
  }
</script>

<Modal label="Review handoff" onclose={close}>
  <div class=review>
    <header>
      <div class=route>
        <Icon name=link size={15} />
        <span title={source}>{source}</span>
        <svg width=16 height=16 viewBox="0 0 16 16" fill=none stroke=currentColor stroke-width=1.4 stroke-linecap=round stroke-linejoin=round aria-hidden=true>
          <path d="M2 8h12m-5-5 5 5-5 5" />
        </svg>
        <Icon name=agent size={16} />
        <strong title={agent}>{agent}</strong>
      </div>
      <Button size=compact variant=ghost aria-label=Close title="Close and keep draft" onclick={close}><Icon name=close size={18} /></Button>
    </header>

    <div class=body>
      <h2>Review handoff</h2>
      <section>
        <div class=heading>
          <label for=handoff-prompt>Prompt</label>
          <span>Sent exactly as written</span>
        </div>
        <textarea id=handoff-prompt value={draft.prompt} rows=5 placeholder="Write a prompt…" oninput={event => edit(event.currentTarget.value)}></textarea>
      </section>

      {#if candidates.some(candidate => candidate.text)}
        <section>
          <div class=heading>Suggested snippets <span>{candidates.some(c => c.sources) ? 'Drafted by Pi' : 'Connected content'}</span></div>
          {#each candidates as candidate, i (candidate.id)}
            {const part = $derived(draft.snippets[i])}
            {const text = $derived(part.removed || draft.prompt.slice(part.start, part.end))}
            {#if text}
              <label class=snippet>
                <input type=checkbox checked={!part.removed} onchange={() => toggle(i)} />
                <span class=copy>
                  <span class=excerpt title={text}>{text}</span>
                  <span class=reason>{candidate.reason}</span>
                </span>
              </label>
              {#if candidate.sources}
                <details>
                  <summary>Original discussion ({candidate.sources.length})</summary>
                  {#each candidate.sources as note}<p>{note}</p>{/each}
                </details>
              {/if}
            {/if}
          {/each}
        </section>
      {/if}

      {#if files.length}
        <section>
          <div class=heading>Attachments <span>{attachments.length} of {files.length} included</span></div>
          <div class=files>
            {#each files as file (file.id)}
              <label class=file title={file.name}>
                <input type=checkbox value={file.id} bind:group={draft.selected} />
                <span class=thumb>
                  {#if file.image}
                    <img src={`/api/assets/${encodeURIComponent(file.id)}`} loading=lazy alt="" />
                  {:else}
                    <Icon name=page size={19} />
                  {/if}
                </span>
                <span class=filename>{file.name}</span>
              </label>
            {/each}
          </div>
        </section>
      {/if}
    </div>

    {#if sensitive}
      <div class=warning role=alert>
        <Icon name=alert /> Possible credentials or private data. Review before sending.
      </div>
    {/if}
    <footer>
      <input class="reason-input" aria-label="Reason for rejecting handoff" placeholder="Why reject? (optional)" maxlength="300" bind:value={reason} />
      <Button variant=ghost disabled={saving} onclick={() => onreject(reason.trim())}>Reject</Button>
      <Button variant=primary disabled={saving || !draft.prompt.trim() || !!reason.trim()} onclick={() => onapprove(draft.prompt, attachments)}>Send to agent</Button>
    </footer>
  </div>
</Modal>

<style>
  .review {
    --inset: clamp(14px, 3vw, 22px);
    display: flex;
    flex-direction: column;
    width: min(640px, calc(100vw - 32px));
    max-height: calc(100dvh - 36px);
    color: var(--text);
  }
  header, footer, .route, .heading, .snippet, .file, .warning { display: flex; align-items: center; gap: 8px; }
  header, footer { flex: none; padding: 12px var(--inset); }
  header { justify-content: space-between; border-bottom: 1px solid var(--border-faint); }
  .route { min-width: 0; color: var(--muted); }
  .route svg { flex: none; margin-inline: 2px; color: var(--faint); }
  .route strong { color: var(--text); font-weight: 550; }
  .route span, .route strong, .excerpt, .filename { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .body { padding: 18px var(--inset) 20px; overflow-y: auto; overscroll-behavior: contain; }
  h2 { margin: 0; font-size: 21px; font-weight: 620; letter-spacing: -.03em; }
  section { margin-top: 18px; }
  .heading { justify-content: space-between; margin-bottom: 8px; font-weight: 570; }
  .heading span, .reason { font-size: var(--fs-sm); font-weight: 400; color: var(--muted); }
  textarea {
    display: block;
    width: 100%;
    field-sizing: content;
    min-height: 112px;
    max-height: max(150px, 34dvh);
    resize: vertical;
    padding: 11px 13px;
    font-size: var(--fs-lg);
    line-height: 1.55;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--surface-sunken);
    outline: none;
  }
  textarea:focus { border-color: var(--accent-line); box-shadow: 0 0 0 2px var(--accent-soft); }
  .snippet, .file, input { cursor: pointer; }
  input { flex: none; width: 15px; height: 15px; margin: 0; accent-color: var(--accent); }
  .snippet { align-items: flex-start; gap: 10px; padding: 7px 8px; margin: 0 -8px; border-radius: var(--r-sm); }
  .snippet:hover, .file:hover { background: var(--hover); }
  .snippet input { margin-top: 2px; }
  .copy { display: grid; min-width: 0; gap: 2px; line-height: 1.45; }
  .reason { overflow-wrap: anywhere; }
  details { margin: 0 0 8px 25px; color: var(--muted); font-size: 12px; }
  summary { cursor: pointer; }
  details p { margin: 6px 0; padding-left: 10px; border-left: 2px solid var(--border); white-space: pre-wrap; overflow-wrap: anywhere; }
  input:not(:checked) + .copy .excerpt { color: var(--muted); text-decoration: line-through; }
  .files { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(235px, 100%), 1fr)); gap: 8px; }
  .file { border: 1px solid var(--border); border-radius: var(--r-md); padding: 7px 10px; gap: 10px; }
  .file:has(:checked) { border-color: var(--accent-line); background: var(--accent-soft); }
  .thumb { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: var(--r-xs); overflow: hidden; color: var(--muted); background: var(--surface-2); }
  img { width: 100%; height: 100%; object-fit: contain; }
  .warning { padding: 10px var(--inset); background: var(--warn-soft); color: var(--warn); line-height: 1.45; }
  footer { justify-content: flex-end; border-top: 1px solid var(--border-faint); }
  footer .reason-input { flex: 1; min-width: 125px; height: 32px; padding: 0 8px; font: inherit; color: var(--text); border: 1px solid var(--border-faint); border-radius: 7px; background: var(--surface-sunken); cursor: text; }
  footer :global(.primary) { border-radius: var(--r-pill); padding-inline: 16px; }
  @media (max-width: 480px) {
    .review { width: calc(100vw - 20px); max-height: calc(100dvh - 20px); }
    footer { gap: 5px; flex-wrap: wrap; }
    footer :global(.btn) { padding-inline: 9px; }
    .heading span { font-size: var(--fs-xs); }
  }
</style>
