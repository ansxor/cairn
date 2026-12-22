<script lang="ts">
  import { onMount } from 'svelte'
  import type { Asset } from '../../../../packages/shared'
  import ArtifactText from '../ArtifactText.svelte'
  import { isChatFile } from './chatHistory'
  import Icon from '../canvas/Icon.svelte'
  import { mediaTitles } from '../canvas/model'
  import { api } from '../store'

  let { tileId, assetId }: { tileId: string; assetId: string } = $props()
  const src = $derived(`/api/assets/${encodeURIComponent(assetId)}`)
  let asset = $state.raw<Asset>()
  let failed = $state(false)

  function fileSize(bytes: number): string {
    if (bytes < 1000) return `${bytes} B`
    if (bytes < 1e6) return `${+(bytes / 1e3).toFixed(1)} KB`
    if (bytes < 1e9) return `${+(bytes / 1e6).toFixed(1)} MB`
    return `${+(bytes / 1e9).toFixed(1)} GB`
  }

  onMount(() => {
    let mounted = true
    api<Asset & { size: number }>(`${src}?metadata`).then((file) => {
      if (!mounted) return
      asset = file
      mediaTitles.set(tileId, {
        label: file.filename,
        sub: fileSize(file.size),
        mediaIcon: file.mime.startsWith('image/') ? 'artboard'
          : file.mime.startsWith('audio/') ? 'activity'
          : file.mime.startsWith('video/') ? 'play' : 'page',
      })
    }, () => { failed = true })
    return () => {
      mounted = false
      mediaTitles.delete(tileId)
    }
  })

  function previewFailed() {
    failed = true
  }
</script>

<div class="media-pane">
  {#if !asset && !failed}
    <span role="status">Loading file…</span>
  {:else if asset && isChatFile(asset)}
    <div class="saved-chat"><ArtifactText {asset} /></div>
  {:else if !failed && asset?.mime.startsWith('image/')}
    <img {src} alt={asset.filename} draggable="false" decoding="async" onerror={previewFailed} />
  {:else if !failed && asset?.mime.startsWith('video/')}
    <!-- svelte-ignore a11y_media_has_caption (Uploaded videos may contain embedded captions but have no separate track.) -->
    <video {src} aria-label={asset.filename} controls playsinline preload="metadata" onerror={previewFailed}></video>
  {:else if !failed && asset?.mime.startsWith('audio/')}
    <audio {src} aria-label={asset.filename} controls preload="metadata" onerror={previewFailed}></audio>
  {:else}
    <div class="file">
      <Icon name={failed ? 'alert' : 'page'} size={22} />
      <span role="status">{!asset ? 'File unavailable' : failed ? 'This browser can’t preview the file' : 'No preview available'}</span>
      <div class="actions">
        <a href={src} target="_blank" rel="noopener noreferrer">Open</a>
        <a href={src} download={asset?.filename ?? true}>Download</a>
      </div>
    </div>
  {/if}
</div>

<style>
  .media-pane {
    display: grid;
    place-items: center;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    flex: 1;
    min-height: 0;
    background: var(--surface-sunken);
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .saved-chat { display: flex; flex-direction: column; width: 100%; height: 100%; color: var(--text); }
  img, video {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    outline-offset: -3px;
  }

  video { background: #000; }
  audio { width: min(calc(100% - 24px), 680px); }

  .file {
    display: grid;
    justify-items: center;
    gap: 8px;
    text-align: center;
  }

  .actions { display: flex; gap: 6px; }

  a {
    padding: 4px 10px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--surface);
    color: var(--text);
    text-decoration: none;
    font-weight: 500;
  }

  a:hover { background: var(--surface-2); }
</style>
