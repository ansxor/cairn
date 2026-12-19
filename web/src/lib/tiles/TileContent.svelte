<script lang="ts">
  import type { Tile } from '../../../../packages/shared'
  import AgentTile from './AgentTile.svelte'
  import ArtboardTile from './ArtboardTile.svelte'
  import BoardTile from './BoardTile.svelte'
  import DiffTile from './DiffTile.svelte'
  import PageTile from './PageTile.svelte'
  import TerminalTile from './TerminalTile.svelte'
  import TicketBoardTile from './TicketBoardTile.svelte'
  import TimelineTile from './TimelineTile.svelte'

  interface Props {
    tile: Tile
    focused: boolean
    zoom: number
  }

  let { tile, focused, zoom }: Props = $props()
</script>

<div class="tile-content" data-kind={tile.kind} data-tile-id={tile.id}>
  {#if tile.kind === 'agent'}
    <AgentTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'terminal'}
    <TerminalTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'page'}
    <PageTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'artboard'}
    <ArtboardTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'ticket' || tile.kind === 'ticket_board'}
    <TicketBoardTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'diff'}
    <DiffTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'timeline'}
    <TimelineTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'board'}
    <BoardTile {tile} {focused} {zoom} />
  {:else}
    <div class="unknown-tile">
      <span>Unsupported tile kind: {String(tile.kind)}</span>
    </div>
  {/if}
</div>

<style>
  .tile-content {
    --bg: #101018;
    --surface: #181820;
    --surface-2: #1e1e28;
    --surface-3: #242432;
    --text: #e8e8f0;
    --accent: #78e0c0;
    --accent-soft: rgba(120, 224, 192, 0.14);
    --muted: #9898a8;
    --border: #303040;
    --danger: #ff8a8a;
    --warn: #ffd479;
    --info: #9cc8ff;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-sizing: border-box;
    background: var(--surface);
    color: var(--text);
    font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
    font-size: 13px;
    line-height: 1.42;
    text-align: left;
    color-scheme: dark;
  }

  .tile-content *,
  .tile-content *::before,
  .tile-content *::after {
    box-sizing: border-box;
  }

  .unknown-tile {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    color: var(--muted);
  }
</style>
