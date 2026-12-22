<script lang="ts">
  import type { MarkdownSession } from './liveMarkdown'

  interface Props {
    source: string
    html: string
    change: (read: () => string) => void
    enhance: (node: HTMLElement) => (() => void) | undefined
  }

  let { source, html, change, enhance }: Props = $props()
  let host: HTMLDivElement
  let session = $state.raw<MarkdownSession>()

  $effect(() => {
    const body = source
    const preview = html
    let destroyed = false
    void import('./liveMarkdown').then(({ createMarkdownEditor }) => {
      if (destroyed) return
      session = createMarkdownEditor(host, body, preview, enhance, change)
    })
    return () => {
      destroyed = true
      session?.editor.destroy()
      session = undefined
    }
  })

  export function value() {
    return session?.value() ?? source
  }
</script>

{#if !session}
  <div {@attach enhance}>{@html html}</div>
{/if}
<div class="editor-host" bind:this={host}></div>

<style>
  .editor-host {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    cursor: text;
  }

  .editor-host :global(.md-document) {
    flex: 1;
    min-height: 4lh;
    outline: none;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    font-variant-ligatures: none;
    caret-color: var(--text);
  }

  .editor-host :global(.md-document > :first-child) { margin-top: 0; }
  .editor-host :global(.md-document > p:only-child:has(> br:only-child))::before {
    content: 'Start writing…';
    color: var(--muted);
    pointer-events: none;
    position: absolute;
  }
  .editor-host :global(.md-document li > p) { margin: 0; }
  .editor-host :global(ul[data-type=taskList]) { list-style: none; padding-left: .25em; }
  .editor-host :global(li[data-type=taskItem]) { display: flex; gap: .5em; align-items: baseline; }
  .editor-host :global(li[data-type=taskItem] > div) { flex: 1; }
  .editor-host :global(.md-document a) { cursor: pointer; }
  .editor-host :global(.md-delimiter) { font-size: 0; }
  .editor-host :global(.md-embedded-source) { display: none; }
  .editor-host :global(.md-embed) { cursor: default; }
  .editor-host :global(.md-document pre) { white-space: pre-wrap; }
  .editor-host :global(.md-document pre:has(code)) { font-family: ui-monospace, monospace; }
  .editor-host :global(.ProseMirror-separator) { display: inline; width: 0; border: 0; }
</style>
