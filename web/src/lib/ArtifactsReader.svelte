<script lang="ts">
  import ArtifactText from './ArtifactText.svelte'
  import type { ArtifactEntry } from '../../../packages/shared'
  import Icon from './canvas/Icon.svelte'
  import Button from './design/Button.svelte'
  import Modal from './design/Modal.svelte'
  import { openRef } from './store'
  import CopyAction from './tiles/CopyAction.svelte'

  let { entry, onclose }: { entry: ArtifactEntry; onclose: () => void } = $props()
  const src = $derived(`/api/assets/${encodeURIComponent(entry.id)}`)
  const ref = $derived(`art://${entry.id}`)
</script>

<Modal label={entry.name} {onclose}>
  <div class=reader>
    <header>
      <strong title={entry.name}>{entry.name}</strong>
      <CopyAction text={ref} label="Copy reference" />
      <a href={src} download={entry.name}>Download</a>
      <Button variant=ghost onclick={() => openRef(ref)} title="Open in workspace"><Icon name=workspace size={15} />Workspace</Button>
      <Button variant=ghost size=compact aria-label="Close reader" onclick={onclose}><Icon name=close /></Button>
    </header>
    {#if entry.asset}<ArtifactText asset={entry.asset} />{/if}
  </div>
</Modal>

<style>
  .reader { display: flex; flex-direction: column; width: min(860px, 100vw - 32px); height: min(88dvh, 100dvh - 32px); }
  header { display: flex; align-items: center; gap: 6px; padding: 9px 14px; border-bottom: 1px solid var(--border); }
  header { flex-wrap: wrap; }
  strong { flex: 1 1 100px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  a { color: var(--text-2); text-decoration: none; font-weight: 550; padding: 6px; }
  a:hover { color: var(--text-bright); }
</style>
