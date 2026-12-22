<script lang="ts">
  import { onDestroy } from 'svelte'
  import type { Snippet } from 'svelte'

  let { text, label, children }: { text: string; label: string; children?: Snippet } = $props()
  let result = $state('')
  let timer: ReturnType<typeof setTimeout>
  onDestroy(() => clearTimeout(timer))

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      result = 'Copied'
    } catch {
      result = 'Copy failed'
    }
    clearTimeout(timer)
    timer = setTimeout(() => result = '', 1800)
  }
</script>

<button type="button" class={children ? 'checkout-button' : 'copy-reply'} aria-label={result || label}
  title={result || (children ? text : label)} onclick={copy}>
  {#if result}
    <span role="status">{result}</span>
  {:else}
    {@render children?.()}
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="2" />
      <path d="M3 10H2.5V4a1.5 1.5 0 0 1 1.5-1.5h6V3" stroke-linecap="round" />
    </svg>
  {/if}
</button>

<style>
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 24px;
    max-width: 100%;
    white-space: nowrap;
    height: 25px;
    padding: 0 5px;
    border: none;
    border-radius: var(--r-sm);
    color: var(--muted);
    background: none;
    font-size: var(--fs-xs);
    transition: background var(--dur-fast), color var(--dur-fast);
  }
  button:hover, button:focus-visible { background: var(--hover); color: var(--text); }
  svg { flex: none; }
</style>
