<script lang="ts">
  import Icon from '../canvas/Icon.svelte'
  import type { DraftFile } from './attachments'
  let { files = $bindable(), disabled }: { files: DraftFile[]; disabled: boolean } = $props()

  function preview(img: HTMLImageElement, file: File) {
    const url = URL.createObjectURL(file)
    img.src = url
    return () => URL.revokeObjectURL(url)
  }
</script>

{#if files.length}
  <div class="draft-files" aria-label="Attachments" role="group">
    {#each files as item (item)}
      <button type="button" {disabled} title="Remove {item.file.name}" aria-label="Remove {item.file.name}" onclick={() => files = files.filter(f => f !== item)}>
        {#if item.file.type.startsWith('image/')}<img {@attach img => preview(img, item.file)} alt="" />{:else}<Icon name="page" />{/if}
        <span>{item.file.name}</span><Icon name="close" size={13} />
      </button>
    {/each}
  </div>
{/if}

<style>
  .draft-files { display: flex; flex: none; overflow: auto; gap: 6px; padding: 6px 8px 0; }
  button { display: flex; align-items: center; gap: 7px; border: 1px solid var(--border); background: var(--surface); border-radius: 9px; font-size: var(--fs-sm); height: 40px; padding: 3px 7px; color: var(--text-2); flex: none; max-width: min(200px, 96%); }
  img { height: 32px; width: 40px; object-fit: cover; border-radius: 6px; margin-left: -4px; }
  span { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
  button:hover { background: var(--hover); color: var(--danger); }
</style>
