# Cairn UI design decisions

Tokens live in `src/lib/design/tokens.css` (imported once from `main.ts`). Renderers that cannot read CSS variables (xterm WebGL, Mermaid) use the literal mirror in `src/lib/design/palette.ts`; change both together.

## Palette

- Surfaces step up ~3% in lightness: `--bg #0a0a0c` (canvas), `--surface #111114` (tile), `--surface-2/3` (raised/hover), `--surface-sunken` (inputs, code).
- Text has four levels: `--text #e6e6eb`, `--text-2`, `--muted`, `--faint`.
- Pink `--accent #ec4899` marks one thing at a time: the selected tile, the keyboard focus ring, the active palette row, a working agent, the brand mark. Primary buttons are white-on-black, not pink, so a canvas of twenty tiles stays calm.
- Status hues (`--ok`, `--warn`, `--danger`, `--info`) are desaturated and come with `*-soft` 12% tints for backgrounds.

## Canvas chrome

- 44px top bar: brand, palette trigger, zoom readout, shortcuts, New tile. The connection indicator is a dot while live and only becomes a labelled pill when syncing or reconnecting.
- No persistent hint bar. The empty canvas carries the key hints; `?` opens the full sheet.
- Tile titlebars show only kind icon, title and a mono subtitle; actions appear on hover or selection. On the canvas, each tile's own header turns into a toolbar so the title is not shown twice; in focus-zoom it is the only header.
- Holding Alt shows the 1–9 jump numbers on tile titlebars.
- Below 45% zoom tiles dim and show a counter-scaled label (semantic zoom), so the overview stays readable.

## Focus-zoom

- Enter, double-click on a titlebar, a palette pick or Ctrl+Shift+F zooms one tile to the full viewport with no canvas chrome. Esc returns to the overview.
- Zooming in reveals the full-size tile through a clip that grows out of its on-canvas rect, so text is never stretched and xterm fits once. Zooming out is a FLIP from full screen back to the tile's rect (`src/lib/design/focusZoom.ts`). Reduced motion disables both.
- The only control in focus mode is an "Overview · Esc" pill that stays hidden until the pointer reaches the top-centre edge.
- Text-heavy tiles (page, agent, board, timeline) centre a reading column in focus mode; terminals get extra padding.

## Keyboard

`Ctrl/⌘+K` palette (tiles, commands, FTS hits; `>` prefix = commands only; `Shift+Enter` shows a tile on the canvas without focusing it) · `N` new tile (then `1–9` / `↑↓` choose the kind) · `F` fit all · `+`/`−`/`0` zoom · `Alt+1–9` jump · `Enter`/`Esc` focus in/out · `Space`+drag pan · `?` shortcut sheet.
