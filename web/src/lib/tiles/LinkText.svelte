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
    display: inline-flex;
    align-items: center;
    margin: 0 1px;
    padding: 0 5px;
    border: 1px solid #3b3b4f;
    border-radius: 4px;
    background: #20202c;
    color: #78e0c0;
    font: inherit;
    font-size: 0.92em;
    line-height: 1.45;
    cursor: pointer;
    vertical-align: baseline;
  }

  .ref-chip:hover {
    border-color: #78e0c0;
    background: #263a3a;
  }

  .ref-chip:focus-visible {
    outline: 2px solid #78e0c0;
    outline-offset: 1px;
  }

  .ref-page {
    color: #9cc8ff;
  }

  .ref-page:hover {
    border-color: #9cc8ff;
    background: #23303e;
  }

  .ref-workstream {
    color: #ffc27a;
  }

  .ref-workstream:hover {
    border-color: #ffc27a;
    background: #3a3024;
  }

  .ref-asset {
    color: #ff9fd0;
  }

  .ref-asset:hover {
    border-color: #ff9fd0;
    background: #3a2634;
  }

  .ref-commit {
    color: #f0dc8a;
  }

  .ref-commit:hover {
    border-color: #f0dc8a;
    background: #343024;
  }
</style>
