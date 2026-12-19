<script lang="ts">
  import { Terminal } from '@xterm/xterm'
  import { FitAddon } from '@xterm/addon-fit'
  import { WebglAddon } from '@xterm/addon-webgl'
  import '@xterm/xterm/css/xterm.css'
  import { untrack } from 'svelte'
  import type { Tile } from '../../../../packages/shared'
  import { onAgent, sendAgent } from '../store'

  interface Props {
    tile: Tile
    focused?: boolean
    zoom?: number
  }

  let { tile, focused = false, zoom = 1 }: Props = $props()

  interface ActiveTerminal {
    setHot(hot: boolean): void
    resize(): void
  }

  const TERMINAL_THEME = {
    background: '#101018',
    foreground: '#e8e8f0',
    cursor: '#78e0c0',
    cursorAccent: '#101018',
    selectionBackground: '#36504a',
    black: '#101018',
    red: '#ff8a8a',
    green: '#78e0c0',
    yellow: '#f0dc8a',
    blue: '#9cc8ff',
    magenta: '#ff9fd0',
    cyan: '#78e0c0',
    white: '#e8e8f0',
    brightBlack: '#9898a8',
    brightRed: '#ffadad',
    brightGreen: '#96f0d2',
    brightYellow: '#ffe9a8',
    brightBlue: '#b7d8ff',
    brightMagenta: '#ffb8df',
    brightCyan: '#96f0d2',
    brightWhite: '#ffffff',
  }

  let host = $state<HTMLDivElement | null>(null)
  let active: ActiveTerminal | null = null

  $effect(() => {
    const el = host
    const id = tile.target_ref
    if (!el || !id) return

    const initialHot = untrack(() => focused || zoom >= 0.75)
    let disposed = false
    let currentHot = false
    let webgl: WebglAddon | null = null
    let writeRaf: number | null = null
    let fitRaf: number | null = null
    let flushTimer: number | null = null
    const pending: string[] = []

    const term = new Terminal({
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
      fontSize: 12.5,
      lineHeight: 1.25,
      cursorBlink: false,
      cursorStyle: 'bar',
      scrollback: 5000,
      convertEol: false,
      allowProposedApi: true,
      theme: TERMINAL_THEME,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)

    const flush = (): void => {
      if (writeRaf !== null) {
        cancelAnimationFrame(writeRaf)
        writeRaf = null
      }
      if (flushTimer !== null) {
        clearTimeout(flushTimer)
        flushTimer = null
      }
      if (disposed || pending.length === 0) return
      const chunk = pending.join('')
      pending.length = 0
      term.write(chunk)
    }

    const enqueue = (data: string): void => {
      if (disposed || !data) return
      pending.push(data)
      if (pending.length > 512) {
        const merged = pending.join('')
        pending.length = 0
        pending.push(merged)
      }
      if (currentHot) {
        if (writeRaf === null) {
          writeRaf = requestAnimationFrame(() => {
            writeRaf = null
            flush()
          })
        }
      } else if (flushTimer === null) {
        // Cold/zoomed-out terminals batch output instead of repainting per chunk.
        flushTimer = window.setTimeout(() => {
          flushTimer = null
          flush()
        }, 120)
      }
    }

    const applyHot = (hot: boolean): void => {
      if (disposed) return
      try {
        if (hot && !webgl) {
          const addon = new WebglAddon()
          addon.onContextLoss(() => {
            if (disposed) return
            if (webgl === addon) webgl = null
            try {
              addon.dispose()
            } catch {
              // context already lost
            }
            try {
              term.options.cursorBlink = false
            } catch {
              // terminal disposed
            }
          })
          term.loadAddon(addon)
          webgl = addon
        } else if (!hot && webgl) {
          const stale = webgl
          webgl = null
          try {
            stale.dispose()
          } catch {
            // already disposed
          }
        }
      } catch {
        webgl = null
      }
      currentHot = hot
      try {
        term.options.cursorBlink = hot
        if (hot) term.refresh(0, Math.max(0, term.rows - 1))
      } catch {
        // terminal disposed
      }
      flush()
    }

    const resizeNow = (): void => {
      if (disposed || !el || el.clientWidth === 0 || el.clientHeight === 0) return
      try {
        fit.fit()
      } catch {
        // container not measurable yet
      }
    }

    const scheduleFit = (): void => {
      if (disposed) return
      if (fitRaf !== null) cancelAnimationFrame(fitRaf)
      fitRaf = requestAnimationFrame(() => {
        fitRaf = null
        resizeNow()
      })
    }

    const dataSub = term.onData((data) => {
      if (!disposed) sendAgent(id, { type: 'input', text: data })
    })
    const resizeSub = term.onResize(({ cols, rows }) => {
      if (!disposed) sendAgent(id, { type: 'resize', cols, rows })
    })

    const observer = new ResizeObserver(() => scheduleFit())
    observer.observe(el)

    currentHot = initialHot
    try {
      term.options.cursorBlink = initialHot
    } catch {
      // ignore
    }

    const initialFrame = requestAnimationFrame(() => {
      if (disposed) return
      resizeNow()
      applyHot(untrack(() => focused || zoom >= 0.75))
      sendAgent(id, { type: 'resize', cols: term.cols, rows: term.rows })
    })

    const unsubscribe = onAgent(id, (event) => {
      if (event.type === 'TerminalOutput') enqueue(event.data)
    })

    const handle: ActiveTerminal = {
      setHot: applyHot,
      resize: scheduleFit,
    }
    active = handle

    return () => {
      disposed = true
      unsubscribe()
      observer.disconnect()
      cancelAnimationFrame(initialFrame)
      if (writeRaf !== null) cancelAnimationFrame(writeRaf)
      if (fitRaf !== null) cancelAnimationFrame(fitRaf)
      if (flushTimer !== null) clearTimeout(flushTimer)
      dataSub.dispose()
      resizeSub.dispose()
      if (webgl) {
        const stale = webgl
        webgl = null
        try {
          stale.dispose()
        } catch {
          // ignore
        }
      }
      try {
        term.dispose()
      } catch {
        // ignore
      }
      if (active === handle) active = null
      try {
        el.replaceChildren()
      } catch {
        // ignore
      }
    }
  })

  $effect(() => {
    const hot = focused || zoom >= 0.75
    active?.setHot(hot)
  })
</script>

<div class="terminal-tile {focused ? 'is-focused' : ''}">
  <div class="terminal-host" bind:this={host} role="group" aria-label={tile.target_ref ? `Terminal session ${tile.target_ref}` : 'Terminal'}></div>
  {#if !tile.target_ref}
    <div class="terminal-empty">No terminal session attached.</div>
  {/if}
</div>

<style>
  .terminal-tile {
    position: relative;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    display: flex;
    overflow: hidden;
    background: #101018;
  }

  .terminal-host {
    flex: 1;
    min-width: 0;
    min-height: 0;
    height: 100%;
    padding: 6px 4px 4px 8px;
    overflow: hidden;
  }

  .terminal-host :global(.xterm) {
    height: 100%;
    width: 100%;
    background: #101018;
  }

  .terminal-host :global(.xterm-viewport) {
    background-color: #101018 !important;
    scrollbar-width: thin;
    scrollbar-color: #3a3a50 transparent;
  }

  .terminal-host :global(.xterm-screen canvas) {
    image-rendering: auto;
  }

  .terminal-tile:not(.is-focused) .terminal-host :global(.xterm-cursor-layer),
  .terminal-tile:not(.is-focused) .terminal-host :global(.xterm-cursor) {
    animation: none !important;
  }

  .terminal-empty {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #9898a8;
    pointer-events: none;
  }
</style>
