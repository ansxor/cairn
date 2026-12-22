<script lang="ts">
  import type { HTMLButtonAttributes } from 'svelte/elements'

  type Props = HTMLButtonAttributes & {
    variant?: 'primary' | 'outline' | 'ghost' | 'destructive'
    size?: 'default' | 'icon' | 'compact'
  }

  let {
    variant = 'outline',
    size = 'default',
    type = 'button',
    class: className,
    children,
    ...attributes
  }: Props = $props()
</script>

<button {...attributes} {type} class={['btn', variant, size, className]}>
  {@render children?.()}
</button>

<style>
  .btn {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    height: var(--button-height, 34px);
    padding: 0 12px;
    border: 1px solid transparent;
    border-radius: var(--r-md);
    background: transparent;
    color: var(--text-2);
    font-size: var(--fs-md);
    font-weight: 550;
    line-height: 1;
    white-space: nowrap;
    touch-action: manipulation;
    user-select: none;
    transition:
      background-color var(--dur-fast) var(--ease-out),
      border-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out),
      box-shadow var(--dur) var(--ease-out),
      transform var(--dur-fast) var(--ease-out);
  }

  .icon,
  .compact {
    width: var(--button-height, 34px);
    padding: 0;
    color: var(--muted);
  }

  .compact {
    --button-height: 28px;
    border-radius: var(--r-sm);
  }

  .outline {
    color: var(--text);
    border-color: var(--border);
    background: var(--surface-raised);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.05);
  }

  .outline:hover:enabled {
    border-color: var(--border-strong);
    background: var(--surface-2);
  }

  .primary {
    background: var(--accent);
    color: var(--on-accent);
    border-color: color-mix(in oklab, var(--accent) 88%, black);
    box-shadow: inset 0 1px rgb(248 248 248 / 0.16), 0 1px 2px rgb(0 0 0 / 0.1);
  }

  .primary:hover:enabled {
    background: var(--accent-hover);
    box-shadow: inset 0 1px rgb(248 248 248 / 0.14), 0 2px 5px var(--accent-soft);
  }

  .ghost:hover:enabled {
    background: var(--hover);
    color: var(--text);
  }

  .ghost[aria-pressed='true'] {
    color: var(--accent);
    background: var(--accent-soft);
  }

  .destructive:hover:enabled {
    color: var(--danger);
    background: var(--danger-soft);
  }

  .btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .btn:active:enabled {
    transform: scale(0.965);
    box-shadow: none;
  }

  .btn:disabled {
    opacity: 0.55;
  }
</style>
