<script lang="ts">
  import { onMount } from 'svelte'

  interface Props {
    onclose: () => void
  }

  let { onclose }: Props = $props()
  let dialogEl = $state<HTMLDivElement | null>(null)

  const mod =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent ?? '') ? '⌘' : 'Ctrl'

  const groups = [
    {
      title: 'Canvas',
      items: [
        { keys: [mod, 'K'], action: 'Command palette' },
        { keys: ['N'], action: 'New tile' },
        { keys: ['Alt', 'Drag'], action: 'Move tile from anywhere' },
        { keys: ['Alt', 'Right drag'], action: 'Resize from nearest corner' },
        { keys: ['F'], action: 'Fit all tiles and groups' },
        { keys: ['+', '−'], action: 'Zoom in / out' },
        { keys: ['0'], action: 'Reset zoom' },
        { keys: ['Space', 'drag'], action: 'Pan' },
        { keys: ['Wheel'], action: 'Zoom to cursor' },
      ],
    },
    {
      title: 'Focus-zoom',
      items: [
        { keys: ['Enter'], action: 'Focus selected tile' },
        { keys: ['Esc'], action: 'Back to overview' },
        { keys: [mod, '⇧', 'F'], action: 'Toggle focus' },
        { keys: ['dbl-click'], action: 'Focus from titlebar' },
      ],
    },
    {
      title: 'Palette',
      items: [
        { keys: ['↑', '↓'], action: 'Move' },
        { keys: ['↵'], action: 'Open / focus' },
        { keys: ['⇧', '↵'], action: 'Show tile on canvas' },
        { keys: ['>'], action: 'Commands only' },
      ],
    },
    {
      title: 'Tiles',
      items: [
        { keys: ['drag title'], action: 'Move (20px grid)' },
        { keys: ['drag edge'], action: 'Resize' },
        { keys: ['Shift', 'click title'], action: 'Toggle multi-select' },
        { keys: ['Esc'], action: 'Deselect' },
        { keys: ['?'], action: 'This sheet' },
      ],
    },
    {
      title: 'Groups',
      items: [
        { keys: [mod, 'G'], action: 'Group selected / new frame' },
        { keys: ['drag header'], action: 'Move frame and enclosed tiles' },
        { keys: ['drag edge'], action: 'Resize frame' },
        { keys: ['Del'], action: 'Remove selected frame, keep cards' },
      ],
    },
  ]

  onMount(() => {
    dialogEl?.focus()
  })
</script>

<button type="button" class="scrim" aria-label="Close keyboard shortcuts" tabindex="-1" onclick={onclose}></button>

<div class="shell">
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" tabindex="-1" bind:this={dialogEl}>
    {#each groups as group (group.title)}
      <section class="group">
        <h3 class="group-title">{group.title}</h3>
        <dl>
          {#each group.items as item (item.action)}
            <div class="row">
              <dt>{#each item.keys as key, index (key + index)}<kbd>{key}</kbd>{/each}</dt>
              <dd>{item.action}</dd>
            </div>
          {/each}
        </dl>
      </section>
    {/each}
  </div>
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: var(--z-overlay);
    padding: 0;
    border: 0;
    background: var(--scrim);
    cursor: default;
    animation: fade var(--dur) var(--ease-out);
  }

  .shell {
    position: fixed;
    inset: 0;
    z-index: calc(var(--z-overlay) + 10);
    display: grid;
    place-items: center;
    padding: 16px;
    pointer-events: none;
  }

  .sheet {
    pointer-events: auto;
    width: min(600px, 100%);
    max-height: calc(100dvh - 32px);
    overflow-y: auto;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 22px 32px;
    padding: 22px 24px 24px;
    background: var(--surface-raised);
    border-radius: var(--r-xl);
    box-shadow: var(--shadow-pop);
    color: var(--text);
    outline: none;
    animation: rise var(--dur-slow) var(--ease-out);
  }

  .group-title {
    margin: 0 0 8px;
    font-size: var(--fs-2xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.09em;
    color: var(--faint);
  }

  dl {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 26px;
  }

  dt {
    display: inline-flex;
    gap: 3px;
    flex: none;
    order: 2;
  }

  dd {
    margin: 0;
    font-size: var(--fs-sm);
    color: var(--text-2);
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(4px) scale(0.99);
    }
  }

  @keyframes fade {
    from {
      opacity: 0;
    }
  }

  @media (max-width: 560px) {
    .sheet {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
