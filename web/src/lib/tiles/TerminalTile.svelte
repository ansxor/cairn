<script lang="ts" module>
  import { trackKeyboardLayout } from '../ghostty/keyboardLayout'
  let mounted = 0
  let stopKeyboardTracking: () => void
</script>

<script lang="ts">
  import { get } from 'svelte/store'
  import type { Tile } from '../../../../packages/shared'
  import type { GhosttyTerminalSurface } from '../ghostty/surface'
  import { readTerminalTheme } from '../design/palette'
  import { theme } from '../design/theme'
  import { notify, onAgent, sendAgent } from '../store'

  let { tile }: { tile: Tile } = $props()
  const sessionId = $derived(tile.target_ref)
  let host: HTMLDivElement
  let failure = $state('')

  $effect(() => {
    const id = sessionId
    if (!id) return
    if (mounted++ === 0) stopKeyboardTracking = trackKeyboardLayout()
    const mount = host
    let disposed = false
    let surface: GhosttyTerminalSurface | undefined
    let unsubscribe: (() => void) | undefined
    let unsubscribeTheme: (() => void) | undefined
    let observer: IntersectionObserver | undefined
    const input = (text: string) => sendAgent(id, { type: 'input', text })
    failure = ''

    async function start() {
      const [{ GhosttyTerminalSurface }, { isTerminalUrl }] = await Promise.all([
        import('../ghostty/surface'), import('../ghostty/links'),
      ])
      if (disposed) return
      const initial = get(theme)
      let replaying = true
      const term = await GhosttyTerminalSurface.create(mount, {
        theme: readTerminalTheme(initial),
        font: { size: 13, family: 'JetBrains Mono, Iosevka Term, SFMono-Regular, Menlo, Consolas, Liberation Mono' },
        onData: input,
        onBinary: text => sendAgent(id, { type: 'input', text, binary: true }),
        onReply: data => { if (!replaying) input(data) },
        onResize: (cols, rows) => { if (!disposed) sendAgent(id, { type: 'resize', cols, rows }) },
        onSelectionChange: () => mount.toggleAttribute('data-selection', !!surface?.hasSelection()),
        beforeKey: e => !e.defaultPrevented,
        canActivateLink: isTerminalUrl,
        onLinkActivate: url => { if (isTerminalUrl(url)) window.open(url, '_blank', 'noopener,noreferrer') },
        onContextMenu: e => {
          e.preventDefault()
          if (!surface) return
          if (surface.hasSelection()) {
            void navigator.clipboard.writeText(surface.getSelection()).catch(() => notify('Could not copy selection'))
          } else {
            void surface.pasteFromClipboard(() => navigator.clipboard.readText()).catch(() => notify('Clipboard access denied'))
          }
        },
      })
      if (disposed) { term.dispose(); return }
      surface = term
      unsubscribe = onAgent(id, event => {
        if (event.type === 'TerminalOutput') term.write(event.data)
      })
      replaying = false
      let mode = initial
      unsubscribeTheme = theme.subscribe(next => {
        if (next !== mode) {
          mode = next
          term.setTheme(readTerminalTheme(mode))
        }
      })
      observer = new IntersectionObserver(([entry]) => term.setVisible(entry.isIntersecting))
      observer.observe(mount)
    }
    void start().catch(error => {
      if (!disposed) failure = `Could not open terminal: ${error instanceof Error ? error.message : error}`
    })
    return () => {
      disposed = true
      observer?.disconnect()
      unsubscribe?.()
      unsubscribeTheme?.()
      surface?.dispose()
      if (--mounted === 0) stopKeyboardTracking()
    }
  })
</script>

<div class="terminal-tile">
  <div class="terminal-host" bind:this={host} role="group" aria-label={sessionId ? `Terminal session ${sessionId}` : 'Terminal'}></div>
  {#if failure || !sessionId}
    <div class="terminal-empty">{failure || 'No terminal session attached'}</div>
  {/if}
</div>

<style>
  .terminal-tile { position: relative; width: 100%; height: 100%; background: var(--bg); overflow: hidden; }
  .terminal-host { position: relative; width: 100%; height: 100%; overflow: hidden; }
  .terminal-host :global(canvas) { display: block; width: 100%; height: 100%; cursor: text; }
  .terminal-host :global(.sr-only) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); margin: -1px; }
  .terminal-host :global([role=scrollbar]) { position: absolute; inset: 4px 1px 4px auto; width: 9px; touch-action: none; }
  .terminal-host :global([role=scrollbar] > div) { position: absolute; inset: 0 1px auto; border-radius: 5px; background: var(--border-strong); }
  .terminal-host :global([role=scrollbar]:hover > div) { background: var(--muted); }
  .terminal-empty { position: absolute; inset: 0; display: grid; place-items: center; padding: 12px; color: var(--muted); font: var(--fs-sm) var(--mono); overflow-wrap: anywhere; }
</style>
