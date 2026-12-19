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

Wheel to zoom around the pointer; middle-drag or Space-drag to pan. Drag a title bar to move a tile and its corner to resize it. Double-click the title bar or use Enter or Ctrl+Shift+F to focus one tile. Escape returns to the canvas. Ctrl+K searches the workspace; Alt+1 through Alt+9 jump between tiles.

Pages, ticket descriptions and comments can refer to `[[design/audio]]`, `#14`, `@ws-parser`, `art://…` and `commit:a1b2c3`. A page can show a live ticket report with `{{tickets status=open label=ui}}`. Edits create new revisions. Only unblocked open tickets are eligible to claim.

## Local agents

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
