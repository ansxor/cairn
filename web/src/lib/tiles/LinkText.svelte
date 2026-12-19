<script lang="ts">
  import { openRef } from '../store'
  import { linkify } from './links'

  interface Props {
    text: string
  }

  let { text }: Props = $props()

  const tokens = $derived(linkify(text ?? ''))
</script>

<span class="link-text">{#each tokens as token, index (index)}{#if token.kind === 'text'}{token.text}{:else}<button type="button" class="ref-chip ref-{token.type}" data-ref={token.ref} title={token.ref} onclick={(event) => { event.stopPropagation(); openRef(token.ref) }}>{token.label}</button>{/if}{/each}</span>

<style>
  .link-text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .ref-chip {
    --chip: var(--text-2);
    display: inline-flex;
    align-items: center;
    margin: 0 1px;
    padding: 0 5px;
    border: 1px solid var(--border);
    border-radius: var(--r-xs);
    background: var(--surface-sunken);
    color: var(--chip);
    font: inherit;
    font-family: var(--mono);
    font-size: 0.88em;
    line-height: 1.5;
    cursor: pointer;
    vertical-align: baseline;
    transition:
      border-color var(--dur-fast) var(--ease-out),
      background var(--dur-fast) var(--ease-out);
  }

  .ref-chip:hover {
    border-color: color-mix(in oklab, var(--chip) 45%, transparent);
    background: color-mix(in oklab, var(--chip) 9%, transparent);
  }

  .ref-chip:focus-visible {
    outline: 1.5px solid var(--accent);
    outline-offset: 1px;
  }

  .ref-page {
    --chip: color-mix(in oklab, var(--info) 80%, var(--text));
  }

  .ref-workstream {
    --chip: color-mix(in oklab, var(--warn) 80%, var(--text));
  }

  .ref-asset {
    --chip: color-mix(in oklab, var(--accent) 75%, var(--text));
  }

  .ref-commit {
    --chip: var(--muted);
  }
</style>
