# Cairn UI design decisions

Tokens live in `src/lib/design/tokens.css` (imported once from `main.ts`). System default follows the OS color scheme; the light theme applies behind `:root[data-theme='light']` in the same file. Ghostty and Mermaid read the computed tokens through `src/lib/design/palette.ts`; change tokens in one place.

Terminal tiles use [T3 Code's Ghostty web terminal](https://github.com/pingdotgg/t3code/tree/f3ea8dfc145133bd32e988c01f7900970e4f092f/packages/terminal-ghostty), including its libghostty-vt WASM, Canvas 2D renderer, bundled symbol font and keyboard handling. The vendored source and licenses are under `src/lib/ghostty/`. Mouse coordinates account for the workspace zoom.

## Themes

- The top-bar Theme picker offers System default, Light and Dark through a labelled native select over a monitor/sun/moon icon; it stays visible at narrow widths and has a keyboard focus ring.
- System default follows OS changes live. Explicit Light and Dark choices persist locally and ignore OS changes; choosing System default clears the saved override.
- Theme changes apply before first paint and update open terminals and Mermaid diagrams live without remounting tiles.

## Palette

- Dark surfaces step from the ink canvas to graphite tiles and raised controls. Light mode puts white tiles on an off-white canvas with soft contact shadows. Both share `--bg` (canvas), `--surface` (tile), `--surface-2/3` (raised/hover) and `--surface-sunken` (inputs, code).
- Text has four levels: `--text #e6e6eb`, `--text-2`, `--muted`, `--faint`.
- Pink `--accent #ec4899` marks one thing at a time: the selected tile, the keyboard focus ring, the active palette row, a working agent, the brand mark. Primary buttons are white-on-black, not pink, so a canvas of twenty tiles stays calm.
- Status hues (`--ok`, `--warn`, `--danger`, `--info`) are desaturated and come with `*-soft` 12% tints for backgrounds.

## Canvas chrome

- Project navigation stays at the top; the canvas zoom and fit controls live in the bottom dock.
- No persistent hint bar. The empty canvas carries the key hints; `?` opens the full sheet.
- Compact tile title bars pair the kind icon with the title, secondary context and window controls. Agent tiles show the harness name and status here instead of repeating a speaker heading for every reply. Branch, usage and model controls stay with the composer.
- Holding Alt lets you move or resize windows directly over their contents.
- Below 45% zoom tiles dim and show a counter-scaled label (semantic zoom), so the overview stays readable.

## Spatial groups

- ComfyUI-style tinted frames sit behind tiles with a semantic accent/info/ok/warn tint, an inline editable label, a color picker and a remove button that keeps every card.
- Dragging a frame header moves every tile fully enclosed in the frame at drag start by the same snapped delta; minimized tiles count by their visible header rect. Tiles remain independently draggable in and out of frames, and frame resize handles adjust the bounds without resizing cards.
- The top-bar Group action, palette and `Ctrl/⌘+G` wrap the selected tiles in a frame, or create an empty frame centred in the viewport when nothing is selected. `Shift`-click on tile title bars toggles multi-selection.
- Frame movement, resizing and header edits save through `/api/groups`; moving a frame sends its captured tile ids so the hub shifts them atomically. Delete removes only the frame.
- Groups hide in focus-zoom and are included in Fit all. Live frame and tile previews update connectors without remounting tiles; Escape cancels a drag or resize.

## Project views

- Tabs switch between Workspace (the canvas, default), Issues, Commits and Activity. The palette stays global and switches back to Workspace before opening a canvas item.
- Workspace stays mounted while another view is active so canvas selection, focus and open terminals survive. Issues mounts on first visit and keeps its filters, selection and unsaved drafts while away; Commit graph and Activity mount on demand.
- Issues keeps the list above a resizable reading pane. Drag the horizontal divider or use the arrow keys on it. Short screens switch to a single pane with a Back to issues control. The list and reading pane scroll independently.
- Ticket-board columns render 20 cards initially and add a per-column Show more control when needed, keeping hidden Kanban boards bounded in large projects.
- Canvas keyboard shortcuts apply only in Workspace; the palette (`Ctrl/⌘+K`) works everywhere.

## Focus-zoom

- Enter, double-click on a titlebar, a palette pick or Ctrl+Shift+F zooms one tile to the full viewport with no canvas chrome. Esc returns to the overview.
- Zooming in reveals the full-size tile through a clip that grows out of its on-canvas rect, so text is never stretched and the terminal fits once. Zooming out is a FLIP from full screen back to the tile's rect (`src/lib/design/focusZoom.ts`). Reduced motion disables both.
- The only control in focus mode is an "Overview · Esc" pill that stays hidden until the pointer reaches the top-centre edge.
- Text-heavy tiles (page, agent, board, timeline) centre a reading column in focus mode; terminals get extra padding.

## Keyboard

`Ctrl/⌘+K` palette (tiles, commands, FTS hits; `>` prefix = commands only; `Shift+Enter` shows a tile on the canvas without focusing it) · `N` new tile (then `1–9` / `↑↓` choose the kind) · `F` fit all (tiles and groups) · `+`/`−`/`0` zoom · `Alt`+drag move / right-drag resize · `Enter`/`Esc` focus in/out · `Shift`-click title multi-select · `Ctrl/⌘+G` group selected / new frame · `Space`+drag pan · `?` shortcut sheet.
