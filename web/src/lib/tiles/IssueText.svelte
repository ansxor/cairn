<script lang="ts">
  import type { Asset } from '../../../../packages/shared'
  import { api } from '../store'
  import AgentReply from './AgentReply.svelte'

  let { text }: { text: string } = $props()
  const blocks = $derived(text.split(/(?:^|\n)(art:\/\/[a-f0-9]{16,64})(?=\n|$)/))
</script>

{#each blocks as block, i (i)}
  {#if i % 2}
    {const path = $derived(`/api/assets/${block.slice(6)}`)}
    {#await api<Asset>(`${path}?metadata`)}
      <span>Loading attachment…</span>
    {:then asset}
      {#if asset.mime.startsWith('image/')}
        <a href={path} target="_blank" rel="noreferrer"><img src={path} alt={asset.filename} loading="lazy" /></a>
      {:else}
        <a class="file" href={path} download={asset.filename}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="M8 1v9m-4-4 4 4 4-4M2 10v4h12v-4"/></svg>
          {asset.filename}
        </a>
      {/if}
    {:catch}
      <a href={path} download>Download attachment</a>
    {/await}
  {:else if block.trim()}
    <AgentReply text={block} />
  {/if}
{/each}

<style>
  img { display: block; max-width: 100%; max-height: 280px; margin-block: 7px; border-radius: 8px; object-fit: contain; }
  .file { display: flex; align-items: center; width: fit-content; max-width: 100%; overflow-wrap: anywhere; gap: 6px; border: 1px solid var(--border); border-radius: 8px; margin-block: 6px; padding: 4px 8px; color: var(--info); text-decoration: none; }
  .file:hover { background: var(--hover); }
</style>
