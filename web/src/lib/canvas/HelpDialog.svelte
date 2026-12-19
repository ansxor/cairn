<script lang="ts">
  import { onMount } from 'svelte'
  import Icon from './Icon.svelte'

  interface Props {
    onclose: () => void
  }

  let { onclose }: Props = $props()
  let dialogEl = $state<HTMLDivElement | null>(null)

  const groups = [
    {
      title: 'Navigation',
      items: [
        { keys: ['Wheel'], action: 'Zoom to cursor' },
        { keys: ['Space', 'Drag'], action: 'Pan the canvas' },
        { keys: ['Middle drag'], action: 'Pan the canvas' },
        { keys: ['Alt', '1–9'], action: 'Jump to a tile' },
        { keys: ['Ctrl', 'K'], action: 'Search pages, tickets, tiles, commits' },
        { keys: ['?'], action: 'Show this shortcut guide' },
      ],
    },
    {
      title: 'Focus zoom',
      items: [
        { keys: ['Enter'], action: 'Focus the selected tile fullscreen' },
        { keys: ['Double-click'], action: 'Focus a tile from its titlebar' },
        { keys: ['Ctrl', 'Shift', 'F'], action: 'Toggle focus zoom' },
        { keys: ['Esc'], action: 'Return to the spatial overview' },
      ],
    },
    {
      title: 'Tiles',
      items: [
        { keys: ['Titlebar drag'], action: 'Move a tile (snaps to the 20px grid)' },
        { keys: ['Edge drag'], action: 'Resize a tile' },
        { keys: ['Minimize'], action: 'Collapse a tile to its titlebar' },
        { keys: ['×'], action: 'Remove a tile from the canvas' },
      ],
    },
  ]

  onMount(() => {
    dialogEl?.focus()
  })
</script>

<button
  type="button"
  class="modal-backdrop"
  aria-label="Close keyboard shortcuts"
  onclick={onclose}
></button>

<div class="modal-shell">
  <div
    class="dialog"
    role="dialog"
    aria-modal="true"
    aria-labelledby="shortcuts-heading"
    tabindex="-1"
    bind:this={dialogEl}
  >
    <header class="dialog-head">
      <div>
        <h2 id="shortcuts-heading" class="dialog-title">Keyboard &amp; canvas shortcuts</h2>
        <p class="dialog-sub">Move quickly across the spatial workspace.</p>
      </div>
      <button
        type="button"
        class="close-btn"
        aria-label="Close keyboard shortcuts"
        onclick={onclose}
      >
        <Icon name="close" size={15} />
      </button>
    </header>

    <div class="dialog-body">
      {#each groups as group (group.title)}
        <section class="group" aria-label={group.title}>
          <h3 class="group-title">{group.title}</h3>
          <dl class="shortcut-list">
            {#each group.items as item (item.action)}
              <div class="shortcut">
                <dt class="keys">
                  {#each item.keys as key, index (key + index)}
                    {#if index > 0}<span class="plus">+</span>{/if}
                    <kbd>{key}</kbd>
                  {/each}
                </dt>
                <dd class="action">{item.action}</dd>
              </div>
            {/each}
          </dl>
        </section>
      {/each}
    </div>

    <footer class="dialog-foot">
      <span class="hint"><kbd>Esc</kbd> closes this guide</span>
      <button type="button" class="close-action" onclick={onclose}>Done</button>
    </footer>
  </div>
</div>

<style>
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 1550;
    padding: 0;
    border: 0;
    background: rgba(6, 6, 12, 0.68);
    backdrop-filter: blur(5px);
    cursor: default;
  }

  .modal-shell {
    position: fixed;
    inset: 0;
    z-index: 1560;
    display: grid;
    place-items: center;
    padding: 16px;
    pointer-events: none;
  }

  .dialog {
    pointer-events: auto;
    width: min(620px, 100%);
    max-height: calc(100dvh - 32px);
    display: flex;
    flex-direction: column;
    background: var(--surface-raised, #1b1b26);
    border: 1px solid var(--border, #303040);
    border-radius: 16px;
    box-shadow: 0 34px 80px -28px rgba(0, 0, 0, 0.86);
    color: var(--text, #e8e8f0);
    overflow: hidden;
    outline: none;
  }

  .dialog-head {
    flex: none;
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    padding: 16px 18px 13px;
    border-bottom: 1px solid var(--border, #303040);
  }

  .dialog-title {
    margin: 0;
    font-size: 15px;
    font-weight: 650;
  }

  .dialog-sub {
    margin: 3px 0 0;
    font-size: 12px;
    color: var(--muted, #9898a8);
  }

  .close-btn {
    flex: none;
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted, #9898a8);
    cursor: pointer;
  }

  .close-btn:hover {
    background: rgba(48, 48, 64, 0.55);
    color: var(--text, #e8e8f0);
  }

  .dialog-body {
    overflow-y: auto;
    padding: 6px 18px 14px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .group {
    padding-top: 10px;
  }

  .group-title {
    margin: 0 0 7px;
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--accent, #78e0c0);
    font-weight: 600;
  }

  .shortcut-list {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .shortcut {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 6px 9px;
    border-radius: 8px;
    background: rgba(16, 16, 24, 0.42);
    border: 1px solid rgba(48, 48, 64, 0.55);
  }

  .keys {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: none;
    flex-wrap: wrap;
  }

  .plus {
    color: var(--muted, #9898a8);
    font-size: 10px;
  }

  .action {
    margin: 0;
    font-size: 12px;
    color: #c8c8d8;
    text-align: right;
    line-height: 1.35;
  }

  .dialog-foot {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 11px 18px;
    border-top: 1px solid var(--border, #303040);
    background: rgba(16, 16, 24, 0.32);
  }

  .hint {
    font-size: 11.5px;
    color: var(--muted, #9898a8);
  }

  .hint kbd {
    margin-right: 4px;
  }

  .close-action {
    padding: 7px 14px;
    border-radius: 8px;
    border: 1px solid rgba(120, 224, 192, 0.36);
    background: rgba(120, 224, 192, 0.12);
    color: var(--accent, #78e0c0);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }

  .close-action:hover {
    background: rgba(120, 224, 192, 0.18);
  }

  @media (max-width: 480px) {
    .shortcut {
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
    }

    .action {
      text-align: left;
    }
  }
</style>
