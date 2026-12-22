<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { Tile } from '../../../../packages/shared'
  import AgentTile from './AgentTile.svelte'
  import ArtboardTile from './ArtboardTile.svelte'
  import BoardTile from './BoardTile.svelte'
  import QcsTile from './QcsTile.svelte'
  import DiffTile from './DiffTile.svelte'
  import MediaTile from './MediaTile.svelte'
  import PageTile from './PageTile.svelte'
  import TerminalTile from './TerminalTile.svelte'
  import TicketBoardTile from './TicketBoardTile.svelte'
  import TimelineTile from './TimelineTile.svelte'

  interface Props {
    tile: Tile
    focused: boolean
    zoom: number
    agentHeader?: Snippet
  }

  let { tile, focused, zoom, agentHeader = $bindable() }: Props = $props()
</script>

<div class={['tile-content', focused && 'is-focused']} data-kind={tile.kind} data-tile-id={tile.id}>
  {#if tile.kind === 'agent'}
    <AgentTile {tile} {focused} {zoom} bind:agentHeader />
  {:else if tile.kind === 'terminal'}
    <TerminalTile {tile} />
  {:else if tile.kind === 'page'}
    <PageTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'artboard' && tile.target_ref.startsWith('art://')}
    {#key tile.target_ref}
      <MediaTile tileId={tile.id} assetId={tile.target_ref.slice(6)} />
    {/key}
  {:else if tile.kind === 'artboard'}
    <ArtboardTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'ticket' || tile.kind === 'ticket_board'}
    <TicketBoardTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'diff'}
    <DiffTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'timeline'}
    <TimelineTile {tile} {focused} {zoom} />
  {:else if tile.kind === 'qcs'}
    <QcsTile {tile} {focused} {zoom} />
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
    font-family: var(--sans);
    font-size: var(--fs-md);
    line-height: 1.45;
    text-align: left;
  }

  .tile-content *,
  .tile-content *::before,
  .tile-content *::after {
    box-sizing: border-box;
  }

  /* On the canvas the frame titlebar already names the tile: inner heads become toolbars. */
  .tile-content:not(.is-focused) :global(.tile-head) {
    min-height: 34px;
    padding-block: 4px;
    background: transparent;
    border-bottom-color: var(--border-faint);
  }

  .tile-content.is-focused :global(.tile-head) {
    background: transparent;
    border-bottom-color: var(--border-faint);
  }

  .tile-content:not(.is-focused) :global(.tile-head .title-wrap > .icon),
  .tile-content:not(.is-focused) :global(.tile-head .page-title),
  .tile-content:not(.is-focused) :global(.tile-head .tile-title),
  .tile-content:not(.is-focused) :global(.tile-head .ws-name) {
    display: none;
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
