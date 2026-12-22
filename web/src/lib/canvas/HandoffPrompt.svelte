<script lang="ts">
  import type { Candidate } from '../../../../packages/shared/discussion'
  import Icon from './Icon.svelte'

  interface Props {
    agent: string
    text: string
    files: Candidate['files']
    index: number
    total: number
    online: boolean
    saving: boolean
    anchor: HTMLElement
    onmove: (index: number) => void
    onapprove: () => void
    onreject: (reason: string) => void
    onedit: () => void
    onhide: () => void
  }
  let { agent, text, files, index, total, online, saving, anchor, onmove, onapprove, onreject, onedit, onhide }: Props = $props()
  let reason = $state('')
  let feedback = $state(false)
  let card: HTMLDivElement
  let above = $state(false)
  let shift = $state(0)

  $effect(() => {
    const viewport = anchor.closest('.canvas-viewport')!
    function place() {
      const bounds = viewport.getBoundingClientRect()
      const button = anchor.getBoundingClientRect()
      const center = (button.left + button.right) / 2
      const inset = card.offsetWidth / 2 + 10
      shift = Math.max(bounds.left + inset - center, Math.min(0, bounds.right - inset - center))
      above = bounds.bottom - button.bottom < card.offsetHeight + 16 && button.top - bounds.top > bounds.bottom - button.bottom
    }
    const observer = new ResizeObserver(place)
    observer.observe(card)
    observer.observe(viewport)
    const movement = new MutationObserver(place)
    movement.observe(anchor, { attributes: true, attributeFilter: ['style'] })
    movement.observe(anchor.closest('.world')!, { attributes: true, attributeFilter: ['style'] })
    return () => { observer.disconnect(); movement.disconnect() }
  })
</script>

<div class={['proposal', { above }]} role="group" aria-label="Proposed handoff" bind:this={card} style:margin-left="{shift}px">
  <div class="suggestion">
    <button type="button" class="hide" aria-label="Hide handoff suggestion" onclick={onhide}><Icon name="close" size={11}/></button>
    <button type="button" class="preview" title={`Edit handoff for ${agent}`} onclick={onedit}>{text || 'Write a message…'}</button>
    {#if files.length}<div class="files">{files.map(file => file.name).join(', ')}</div>{/if}
    <footer>
      <button type="button" aria-label="Add rejection reason" title="Add rejection reason" aria-expanded={feedback}
        onclick={() => feedback = !feedback} disabled={!!reason}>
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true"><path d="M3 2.5h10a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H7l-4 2.5v-2.5a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1Z"/></svg>
      </button>
      {#if total > 1}
        <button type="button" aria-label="Previous handoff" onclick={() => onmove((index + total - 1) % total)}><Icon name="back" size={11}/></button>
        <small>{index + 1} / {total}</small>
        <button type="button" class="next" aria-label="Next handoff" onclick={() => onmove((index + 1) % total)}><Icon name="back" size={11}/></button>
      {/if}
      <button type="button" class="reject" disabled={saving} onclick={() => onreject(reason.trim())}>Reject</button>
      <button type="button" class="approve" title={online ? `Send to ${agent}` : `${agent} is offline`} disabled={saving || !online || !text.trim() || !!reason.trim()} onclick={onapprove}>Approve</button>
    </footer>
  </div>
  {#if feedback}
    <textarea rows="4" aria-label="Reason for rejecting handoff" placeholder="Why reject? (optional)" maxlength="300" bind:value={reason}
      {@attach node => { node.focus({ preventScroll: true }) }}
      onkeydown={event => {
        if (event.isComposing) return
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          if (!saving) onreject(reason.trim())
        }
        if (event.key === 'Escape') { feedback = false; reason = '' }
      }}></textarea>
  {/if}
</div>

<style>
  .proposal {
    position: absolute; top: 38px; left: 50%; transform: translateX(-50%);
    width: min(246px, 100vw - 36px); max-height: calc(100dvh - 112px);
    display: flex; flex-direction: column; gap: 8px; font-size: 11px; cursor: default;
  }
  .suggestion, textarea {
    background: var(--surface-raised); color: var(--text-2);
    border: 1px solid var(--border-faint); border-radius: 10px; box-shadow: 0 2px 6px #0001, 0 6px 22px #0001;
    overflow: auto; overscroll-behavior: contain;
  }
  .suggestion { position: relative; padding: 9px 9px 6px; }
  .above { top: auto; bottom: 38px; }
  footer, button { display: flex; align-items: center; gap: 1px; color: var(--muted); }
  small { font-size: 10px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  button { background: transparent; font: inherit; border: 0; border-radius: 5px; min-height: 21px; padding: 3px 4px; }
  button:hover { background: var(--hover); color: var(--text); }
  button:disabled { opacity: .5; cursor: default; }
  .hide { position: absolute; right: 5px; top: 6px; }
  .next { transform: rotate(180deg); }
  .preview { display: block; text-align: left; font-size: 12px; color: inherit; line-height: 1.45; margin: -2px 0 5px; width: calc(100% - 14px); padding: 2px; white-space: pre-wrap; user-select: text; }
  .preview, .files { overflow-wrap: anywhere; max-height: 9em; overflow-y: auto; overscroll-behavior: contain; }
  .files { color: var(--muted); margin-bottom: 6px; }
  textarea { width: 100%; padding: 10px 11px; resize: none; font: inherit; font-size: 12px; line-height: 1.5; }
  textarea:focus { outline: none; border-color: color-mix(in srgb, var(--accent) 42%, var(--border)); }
  textarea::placeholder { color: var(--muted); }
  footer [aria-expanded] { margin-right: 4px; }
  footer [aria-expanded=true] { background: var(--hover); color: var(--text); }
  .reject { margin-left: auto; }
  .reject:hover { color: var(--danger); }
  .approve { color: var(--accent); background: var(--accent-soft); padding-inline: 6px; font-weight: 550; margin-left: 3px; }
  .approve:hover:enabled { background: var(--accent); color: var(--on-accent); }
</style>
