# Cairn

Cairn puts a project wiki, ticket graph, local checkouts and agent sessions on one zoomable canvas. It does not run a model or require an account. The `ui` process hosts the workspace on **http://127.0.0.1:7750**. Start it from a trusted project root, not a parent directory.

## Install

```sh
nix build
export PATH="$PWD/result/bin:$PATH"
cd /path/to/project
cairn init
cairn ui
```

Alternatively, import `homeManagerModules.default` from this flake and enable `programs.cairn.enable`. The flake targets x86-64 Linux. The binary embeds the Svelte application and native PTY addon; agent harnesses, shells, Git and optional checkout tools are external programs on your PATH.

`cairn init` opens or creates `.cairn/cairn.db` (SQLite WAL, FTS5); files live under `.cairn/assets/`. Keep the whole directory local. To move an active project, stop writers before copying the directory, including any WAL. Use `cairn export` for a reviewable snapshot instead of committing the database.

## Move around

Wheel to zoom around the pointer; middle-drag or Space-drag to pan. Drag a title bar to move a tile and its corner to resize it. Anywhere inside a tile, Alt-drag moves it and Alt-right-drag resizes it from the nearest corner. Double-click the title bar or use Enter or Ctrl+Shift+F to focus one tile. Escape returns to the canvas. Ctrl+K searches the workspace. Shift-click tile title bars to multi-select, then Ctrl+G (or the top-bar Group button) to wrap the selection in a tinted group frame; with nothing selected, Group creates an empty frame. Drag a frame header to move its enclosed tiles together, drag its edges to resize, edit its label or color in the header, and remove the frame to keep the cards.

Switch between Workspace (the canvas), Issues, Commits and Activity without losing the canvas or issue drafts. Use Issues to search, filter and page through tickets. New issue and New ticket open the same composer: use the property menus to set status, priority, assignee and labels. Ctrl/⌘+Enter submits. Create more keeps the properties for the next issue. Commits loads Git history on demand.

Board channels support Markdown notes, math, replies and per-channel drafts. Enter sends, Shift+Enter adds a line, and Up in an empty draft recalls your last note. Use the paperclip, paste or drop files into Board, agent and issue composers.

The command palette toggles grid snapping for moving and resizing tiles (`Disable grid snapping` / `Enable grid snapping`). Snapping is on by default for the current session; toggling it does not reposition existing tiles.

Right-click blank canvas to open the radial menu, or hold the right button and drag toward an action. New panes open where you clicked. For a terminal or agent, choose a worktree and optionally link an issue before starting.

Drop images, audio, video or other files onto the workspace to copy them into `.cairn/assets/`. Each opens in its own tile. Moving or deleting the original doesn't affect the workspace copy.

Use **Artifacts** to upload files without adding tiles, browse folders, rename and move files, or copy an `art://` reference. References survive moves. Removing a tile doesn't remove its file. Ctrl+K searches file names and the beginning of uploaded text files.

**Artifacts → Transcripts** opens saved conversations as read-only chats, with searchable messages, expandable tool results, subagent threads, attachments and inline widgets. Each coding-agent session updates one `.chat.jsonl` file as you chat. Older Cairn Markdown transcripts still open as conversations. The `art://` link stays the same after a rename or move. Terminal output is not recorded. **Save transcript to Artifacts** takes a separate snapshot of the displayed conversation or the open subagent thread. These files aren't resumable sessions.

In a shared Board, click **You** to set a display name for new notes from this browser. These names help identify speakers in handoffs; they aren't authenticated accounts.

Choose **QCS chat** from the radial menu to follow a room by number or SBS2 `#page/123` link. The server defaults to `https://qcs.shsbs.xyz`; enter another ContentAPI origin to use your own. Use **Connect to send** to enter a session-only ContentAPI token. Enter sends, Shift+Enter adds a line. Choose 12y2, 12y, BBCode or plain text in the composer. For rendering, Cairn loads markup2 from `~/Workspace/sbs2/markup2` or `CAIRN_MARKUP2_DIR`. Without it, messages appear as plain text.

Type `/` in an OMP composer to browse the commands offered by that agent.

Click the link icon on a source tile, then click anywhere on an agent window to connect. Already-linked windows show **Disconnect**. Escape or a click on the background cancels. You can also drag the icon directly onto an agent. Hover over the bot for its status or click for the handoff log and coding agent's live output. The card on the line previews the exact message. Click the text to edit it or include attachments. **Approve** sends it and **Reject** discards it. The speech bubble lets you add a reason before rejecting. Connections and review positions are saved in this browser.

**Settings → Watcher** lists models from `pi --list-models` alongside your llama.cpp cache. Pick one for all connected Boards in this project. The default is local `unsloth/Qwen3.5-4B-GGUF:Q6_K`; `CAIRN_HANDOFF_MODEL` changes it. Pi providers use your Pi credentials. **Custom API** accepts an OpenAI-compatible HTTPS or loopback endpoint. Both require confirmation before sharing discussion context and feedback. Settings, including any custom API key, are saved in a private file under `$XDG_CONFIG_HOME/cairn/watchers` (normally `~/.config/cairn/watchers`), outside the repository.

Connect a Board or QCS room to an agent to watch new messages. Board watching runs on the server, even with the tab closed. QCS streams from the open workspace so its access token stays in the browser. Your configured watcher model sees discussion text and participant names, not the room token. Use **Check recent notes** to include the last 20 messages. Only approved drafts reach the agent.

**Settings → Watcher → Reply judge** controls when Pi should prepare a draft. `WAIT` keeps the discussion as watcher context without contacting the coding agent. `REPLY` asks Pi to draft a handoff for review. Click a bot to see verdicts, reasons and usage, or choose **Watch rule** to override the project instructions for that connection. A quiet period of zero checks immediately; a maximum wait keeps a busy room from postponing a check indefinitely. Disabling the judge sends eligible notes straight to drafting. Neither path bypasses approval.

The watcher keeps reading while drafts wait for review and considers the last six rejections on each connection until disconnect or restart. Session context, when enabled, includes recent visible agent messages and tool names, not tool payloads. Local models unload after five idle minutes. After a server restart, reopen the workspace to register saved connections.

Click directly into a Markdown page to edit. Formatting stays visible as you type and edits save automatically.

Drawing cards are ready for ink as soon as they open. Use the top strip for freehand strokes, straight lines, outlined or filled rectangles, erasing, undo/redo, color and brush size. Drawings save with the page. Drop in an image and use the pointer tool to move, annotate or compare it.

Pages, ticket descriptions and comments can refer to `[[design/audio]]`, `#14`, `@ws-parser`, `art://…` and `commit:a1b2c3`. A page can show a live ticket report with `{{tickets status=open label=ui}}`. Edits create new revisions. Only unblocked open tickets are eligible to claim.

The Theme picker in the top bar offers System default (follows the OS color scheme live), Light and Dark. Explicit Light or Dark choices are saved in this browser's local storage and apply before the page paints; choosing System default clears that saved choice.

## Local agents

In an OMP tile, the composer shows the branch, usage, model, effort and context when available. Click a tool row to inspect its output, or the `+N` above the latest five rows to see earlier calls. When OMP delegates work, open **Subagents** in the title bar to inspect, steer or stop individual workers. Choose `omp-rpc-ui` for interactive questions.

After a server restart, the agent tile shows its saved conversation. Choose **Resume session** to reopen the same OMP session in its original checkout. ACP agents that support `session/load` can resume too. Resuming does not resend prompts, rerun interrupted tools or revive approvals. Keep the checkout and the agent’s own session storage: an Artifacts snapshot alone cannot restore model context. Sessions started with `--no-session` are read-only after exit.

Agents can use the injected `render_widget` tool to display self-contained HTML inline in the conversation. Widgets resize to fit their content. Native controls, CSS and inline SVG work inside a sandbox; scripts, form submission and network access are disabled.

Start the UI in one terminal. From another terminal in the same directory:

```sh
cairn page write plan 'Read [[home]] and check #1.'
cairn ticket create 'Review the plan' --body 'See [[plan]]'
cairn ticket ready
cairn spawn --ticket 1 --driver omp-rpc
cairn spawn --driver acp --cmd codex-acp
cairn spawn --driver pty --cmd bash
```

Use a real open ticket number. A checkout needs a repository with a first commit. Prefer `ovnfs` for copy-on-write; Git worktrees and Jujutsu workspaces are also supported. Review the diff and commit your changes in the checkout before merging. Configure the trusted check command and optional additional agent MCP servers in `.cairn/config.json`, for example:

```json
{
  "check": ["bun", "test"],
  "mcpServers": { "beads": { "command": "beads-mcp", "args": [] } }
}
```

`cairn mcp` speaks MCP over stdio. A workstream receives `CAIRN_ROOT`, `CAIRN_URL`, `CAIRN_WORKSTREAM_ID`, `CAIRN_TICKET_ID` and `CAIRN_ROLE`. Workers can coordinate via inbox and board messages; a director can manage workstreams and merge changes. These roles restrict the MCP tool surface, **not the operating system**. An agent runs as your user. Only run trusted commands and harnesses, keep the server on loopback and don't forward its port. Review project configuration before using a checkout from someone else.

## Local automation

Use `cairn hook register review ticket_change review.js` to install a trusted local script. While the UI is running, committed timeline events trigger matching hooks. For example:

```js
const ticket = await cairn.tickets.get(Number(event.payload.ref_id.slice(1)))
if (ticket.status === "review") {
  await cairn.pages.write({ slug: "review", body: `Review #${ticket.id}: ${ticket.title}` })
}
```

`cairn hook list` shows registrations; `cairn hook remove review` removes a hook. `cairn hook fire review` invokes it manually with a null payload. Hooks have only Psychoscript's explicit `cairn` namespace, not host file, network or timer access. `await cairn.durable.waitFor("gate")` suspends execution; `cairn hook signal gate '"approved"'` supplies JSON and resumes it, including after a UI restart. Signals are named and persisted: use a distinct name for each independent gate. Event delivery is live, not a replay of changes made while the UI was stopped.

## Develop

```sh
nix develop
bun install --frozen-lockfile --ignore-scripts
bun run native
bun run web
bun check
bun lint
bun test
bun run test:tear
bun compile
bun run smoke
bun run smoke:ui
nix flake check
```

For source development use `bun run cairn ui` after building the addon and web app. `bun compile` rebuilds both and writes `dist/cairn`. To also test a real OMP RPC launch, run `CAIRN_SMOKE_OMP=1 bun run smoke:ui` with `omp` on PATH. This checks readiness, claiming, canvas placement and diff visibility without submitting a prompt.

The Nix build uses the same lockfile, compiles the Rust addon with Cargo.lock and embeds both into the AOT executable. The npm dependency derivation is fixed-output; after changing dependencies, update `outputHash` in `flake.nix` from `nix hash path node_modules` on a clean Linux x86-64 install. The Nix shell provides a patched `TEAR_BIN` so the upstream Linux build runs without a system ELF loader.

## Decisions

- One package manifest and Bun lockfile cover the TypeScript packages and Svelte app. **Effect 4.2.1** defines the domain and REST/WebSocket wire format with `effect/Schema`; types are inferred from validators. Context services and layers define acquisition and disposal boundaries for the hub, checkout engine and agent sessions.
- From the [v4 API index](https://effect.website/docs/v4/api), Cairn uses `@effect/platform-bun` and `@effect/sql-sqlite-bun` 4.2.1. The SQL layer ingests Git history in one parameterized statement into the same WAL database, preserving the project FTS triggers. The synchronous Hub keeps `bun:sqlite` immediate transactions for atomic claims, dependency edits and revision checks. The Bun adapter supplies platform capabilities without replacing `Bun.serve`.
- A single loopback process needs neither distributed cluster sharding nor a second RPC protocol: the wire contracts are MCP, ACP, OMP and browser HTTP/WebSocket. Psychoscript snapshots already own durable guest execution, so there is no second workflow engine. Standalone `@effect/{cluster,rpc,workflow}` releases target v3; the corresponding v4 modules are unnecessary here. No model SDK, telemetry exporter, alternative database/server runtime, browser storage layer, UI atom adapter or Vitest adapter: model calls belong to the harness, state belongs in SQLite, the UI uses Svelte stores, and tests run under Bun and tear.
- Nixpkgs on the pinned revision packages Bun 1.4.5. The flake imports Bun 1.5.0 from the integrity-pinned upstream npm archive and patches its loader. `ovnfs` is pinned separately. No substitute for `@anomaly/tear` or Psychoscript is needed.
- The ticket graph stays in SQLite. Beads and other repo-specific tools can be supplied as additional MCP servers; they are not automatically synchronized with the graph.
- Git timeline import is bounded to the latest 100 commits on HEAD per refresh. Previously seen commits remain in the local timeline.
