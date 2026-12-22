<script lang="ts">
  import { widgetDocument } from './widget'

  let { title, html }: { title: string; html: string } = $props()
  const srcdoc = $derived(widgetDocument(html))

  function fit(frame: HTMLIFrameElement) {
    const observer = new ResizeObserver(([entry]) => {
      frame.style.height = `${Math.ceil(entry.borderBoxSize[0].blockSize)}px`
    })
    function watchBody() {
      observer.disconnect()
      const body = frame.contentDocument?.body
      if (body) observer.observe(body, { box: 'border-box' })
    }
    frame.addEventListener('load', watchBody)
    return () => {
      observer.disconnect()
      frame.removeEventListener('load', watchBody)
    }
  }
</script>

{#if srcdoc}
  <iframe {title} sandbox="allow-same-origin" referrerpolicy="no-referrer" {srcdoc} {@attach fit}></iframe>
{:else}
  <p>No supported widget content.</p>
{/if}

<style>
  iframe { display: block; flex: none; width: 100%; height: 0; max-height: 16384px; border: 0; }
  p { color: var(--muted); }
</style>
