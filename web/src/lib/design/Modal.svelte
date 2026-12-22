<script lang="ts">
  import { onMount, type Snippet } from 'svelte'

  interface Props {
    label: string
    placement?: 'center' | 'top'
    onclose: () => void
    children: Snippet
  }

  let { label, placement = 'center', onclose, children }: Props = $props()
  let dialog: HTMLDialogElement

  onMount(() => {
    const opener = document.activeElement
    const surface = dialog
    surface.showModal()
    return () => {
      surface.close()
      if (document.activeElement === document.body && opener instanceof HTMLElement) {
        opener.focus({ preventScroll: true })
      }
    }
  })
</script>

<dialog
  bind:this={dialog}
  class={placement === 'top' ? 'top' : undefined}
  aria-label={label}
  oncancel={(event) => {
    event.preventDefault()
    onclose()
  }}
  onpointerdown={(event) => {
    if (event.target === dialog) {
      event.preventDefault()
      onclose()
    }
  }}
>
  {@render children()}
</dialog>

<style>
  dialog {
    width: max-content;
    max-width: calc(100vw - 32px);
    max-height: calc(100dvh - 32px);
    padding: 0;
    border: 0;
    border-radius: var(--r-xl);
    background: var(--surface-raised);
    color: var(--text);
    box-shadow: var(--shadow-pop);
    overflow: hidden;
    animation: rise var(--dur-slow) var(--ease-out);
  }

  dialog.top {
    margin-top: 12dvh;
    transform-origin: top;
  }

  dialog::backdrop {
    background: var(--scrim);
    backdrop-filter: blur(3px);
    animation: fade var(--dur) var(--ease-out);
  }

  @media (max-width: 620px) {
    dialog {
      max-width: calc(100vw - 20px);
      max-height: calc(100dvh - 20px);
    }

    dialog.top {
      margin-top: max(10px, env(safe-area-inset-top));
    }
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(6px) scale(0.985);
    }
  }

  @keyframes fade {
    from { opacity: 0; }
  }
</style>
