import path from "node:path";
import { Effect } from "effect";
import type {
  Backend,
  CheckResult,
  Diff,
  Workstream,
} from "../shared";
import {
  failResult,
  okResult,
  resolveRoot,
} from "./common";
import { commandFailure, VcsCommandError } from "./errors";
import { ensureWorktreeClean } from "./git";
import { parseUnifiedPatch } from "./patch";
import { combinedOutput, exec, type ExecResult } from "./process";

const READ_ENV = { GIT_OPTIONAL_LOCKS: "0" } as const;

function ovnfsRun(
  args: readonly string[],
  cwd: string,
  allowFailure = false,
): Effect.Effect<ExecResult, VcsCommandError> {
  return exec(["ovnfs", "--color", "never", ...args], {
    cwd,
    allowFailure,
  });
}

function gitRead(
  cwd: string,
  args: readonly string[],
  allowFailure = true,
): Effect.Effect<ExecResult, VcsCommandError> {
  return exec(["git", "-C", cwd, ...args], {
    allowFailure,
    env: READ_ENV,
  });
}

function gitWrite(
  cwd: string,
  args: readonly string[],
  allowFailure = true,
): Effect.Effect<ExecResult, VcsCommandError> {
  return exec(
    [
      "git",
      "-C",
      cwd,
      "-c",
      "user.name=Cairn",
      "-c",
      "user.email=cairn@localhost",
      ...args,
    ],
    { allowFailure },
  );
}

function parseJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function hasConflicts(value: Record<string, unknown> | null): boolean {
  if (!value) return false;
  const conflicts = value.conflicts;
  return Array.isArray(conflicts) && conflicts.length > 0;
}

function parseCount(result: ExecResult): number {
  if (result.code !== 0) return 0;
  const value = Number(result.stdout.trim());
  return Number.isFinite(value) ? value : 0;
}

export function createOvnfsCheckout(
  root: string,
  id: string,
): Effect.Effect<Workstream, VcsCommandError> {
  return Effect.gen(function* () {
    const resolved = resolveRoot(root);
    const res = yield* ovnfsRun(
      ["new", resolved, "--name", id, "--json"],
      resolved,
    );
    const parsed = parseJson(res.stdout);
    const checkout =
      parsed && typeof parsed.checkout === "object" && parsed.checkout
        ? (parsed.checkout as Record<string, unknown>)
        : null;
    const wsPath =
      checkout && typeof checkout.path === "string" ? checkout.path : null;
    if (!checkout || !wsPath) {
      return yield* Effect.fail(
        commandFailure(
          ["ovnfs", "new"],
          resolved,
          res.code || 1,
          res.stderr || res.stdout,
          "ovnfs new did not return checkout metadata",
        ),
      );
    }
    const absolutePath = path.resolve(resolved, wsPath);
    const [headRes, branchRes] = yield* Effect.all(
      [
        gitRead(resolved, ["rev-parse", "--verify", "HEAD"]),
        gitRead(resolved, ["symbolic-ref", "--short", "HEAD"]),
      ],
      { concurrency: "unbounded" },
    );
    const baseRev =
      headRes.code === 0 && headRes.stdout.trim()
        ? headRes.stdout.trim()
        : typeof checkout.base === "string"
          ? checkout.base
          : "";
    const branch =
      branchRes.code === 0 && branchRes.stdout.trim()
        ? branchRes.stdout.trim()
        : `ovnfs/${id}`;
    const ws: Workstream = {
      id,
      name:
        typeof checkout.name === "string" && checkout.name
          ? checkout.name
          : id,
      backend: "ovnfs" satisfies Backend,
      path: absolutePath,
      branch,
      base_rev: baseRev,
      ticket_id: null,
      harness_cmd: null,
      status: "active",
      created_at: Date.now(),
    };
    return ws;
  });
}

export function listOvnfsCheckouts(
  root: string,
): Effect.Effect<string[], VcsCommandError> {
  return Effect.gen(function* () {
    const resolved = resolveRoot(root);
    const res = yield* ovnfsRun(["ls", resolved, "--json"], resolved);
    const parsed = parseJson(res.stdout);
    const list =
      parsed && Array.isArray(parsed.checkouts) ? parsed.checkouts : null;
    if (!list) {
      return yield* Effect.fail(
        commandFailure(
          ["ovnfs", "ls"],
          resolved,
          res.code || 1,
          res.stderr || res.stdout,
          "ovnfs ls did not return checkout metadata",
        ),
      );
    }
    const names: string[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const name = typeof record.name === "string" ? record.name : null;
      if (!name) continue;
      if (typeof record.source === "string") {
        if (path.resolve(record.source) !== resolved) continue;
      }
      names.push(name);
    }
    return names.sort();
  });
}

export function cleanOvnfsCheckout(
  root: string,
  ws: Workstream,
): Effect.Effect<void, VcsCommandError> {
  return Effect.gen(function* () {
    const resolved = resolveRoot(root);
    yield* ovnfsRun(["rm", ws.name, "--force", "--json"], resolved);
  });
}

function findOvnfsSource(
  meta: Record<string, unknown> | null,
  ws: Workstream,
): string | null {
  if (!meta || !Array.isArray(meta.checkouts)) return null;
  for (const entry of meta.checkouts) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (record.name !== ws.name && record.path !== ws.path) continue;
    if (typeof record.source === "string") return record.source;
  }
  return null;
}

export function diffOvnfs(
  ws: Workstream,
): Effect.Effect<Diff, VcsCommandError> {
  return Effect.gen(function* () {
    const canCount = /^[0-9a-f]{7,64}$/i.test(ws.base_rev);
    const [patchRes, metaRes, aheadRes] = yield* Effect.all(
      [
        ovnfsRun(["diff", ws.name, "-p"], ws.path),
        ovnfsRun(["ls", ws.name, "--json"], ws.path, true),
        canCount
          ? gitRead(ws.path, [
              "rev-list",
              "--count",
              `${ws.base_rev}..HEAD`,
            ]).pipe(
              Effect.catchTag("VcsCommandError", () =>
                Effect.succeed({ code: 1, stdout: "", stderr: "" }),
              ),
            )
          : Effect.succeed({ code: 0, stdout: "0\n", stderr: "" }),
      ],
      { concurrency: "unbounded" },
    );
    const meta = metaRes.code === 0 ? parseJson(metaRes.stdout) : null;
    const source = findOvnfsSource(meta, ws);
    let behind = 0;
    if (canCount && source) {
      const behindRes = yield* gitRead(source, [
        "rev-list",
        "--count",
        `${ws.base_rev}..HEAD`,
      ]).pipe(
        Effect.catchTag("VcsCommandError", () =>
          Effect.succeed({ code: 1, stdout: "0\n", stderr: "" }),
        ),
      );
      behind = parseCount(behindRes);
    }
    return {
      ahead: parseCount(aheadRes),
      behind,
      files: parseUnifiedPatch(patchRes.stdout),
    };
  });
}

function applyOvnfs(
  root: string,
  ws: Workstream,
): Effect.Effect<CheckResult, VcsCommandError> {
  return Effect.gen(function* () {
    const preflight = yield* ovnfsRun(
      ["apply", ws.name, "--atomic", "--dry-run", "--json"],
      root,
      true,
    );
    const preflightJson = parseJson(preflight.stdout);
    if (
      preflight.code !== 0 ||
      !preflightJson ||
      hasConflicts(preflightJson)
    ) {
      return failResult(
        combinedOutput(preflight) || preflight.stdout.trim() || "ovnfs apply rejected",
      );
    }
    const applied = yield* ovnfsRun(
      ["apply", ws.name, "--atomic", "--json"],
      root,
      true,
    );
    const appliedJson = parseJson(applied.stdout);
    if (applied.code !== 0 || !appliedJson || hasConflicts(appliedJson)) {
      return failResult(
        combinedOutput(applied) || applied.stdout.trim() || "ovnfs apply failed",
      );
    }
    return okResult(combinedOutput(applied));
  });
}

function landOvnfs(
  root: string,
  ws: Workstream,
  action: "merge" | "rebase",
): Effect.Effect<CheckResult, VcsCommandError> {
  return Effect.gen(function* () {
    let useRebase = action === "rebase";
    const flagArgs = (): string[] => (useRebase ? ["--rebase"] : []);
    let preflight = yield* ovnfsRun(
      ["land", ws.name, ...flagArgs(), "--dry-run", "--json"],
      root,
      true,
    );
    let preflightJson = parseJson(preflight.stdout);
    if (
      action === "merge" &&
      (preflight.code !== 0 || !preflightJson) &&
      /not based on/.test(combinedOutput(preflight))
    ) {
      useRebase = true;
      preflight = yield* ovnfsRun(
        ["land", ws.name, "--rebase", "--dry-run", "--json"],
        root,
        true,
      );
      preflightJson = parseJson(preflight.stdout);
    }
    if (
      preflight.code !== 0 ||
      !preflightJson ||
      hasConflicts(preflightJson)
    ) {
      return failResult(
        combinedOutput(preflight) || preflight.stdout.trim() || "ovnfs land rejected",
      );
    }
    const landed = yield* ovnfsRun(
      ["land", ws.name, ...flagArgs(), "--json"],
      root,
      true,
    );
    const landedJson = parseJson(landed.stdout);
    if (landed.code !== 0 || !landedJson || hasConflicts(landedJson)) {
      return failResult(
        combinedOutput(landed) || landed.stdout.trim() || "ovnfs land failed",
      );
    }
    return okResult(combinedOutput(landed));
  });
}

function cherryPickOvnfs(
  root: string,
  ws: Workstream,
): Effect.Effect<CheckResult, VcsCommandError> {
  return Effect.gen(function* () {
    const rootHeadRes = yield* gitRead(root, ["rev-parse", "--verify", "HEAD"]);
    const rootHead = rootHeadRes.stdout.trim();
    const fetch = yield* gitRead(root, ["fetch", ws.path, ws.branch]);
    if (fetch.code !== 0) return failResult(combinedOutput(fetch));
    const range = yield* gitRead(root, [
      "rev-list",
      "--reverse",
      `HEAD..FETCH_HEAD`,
    ]);
    const commits = range.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (commits.length === 0) return okResult();
    const picked = yield* gitWrite(root, [
      "cherry-pick",
      "--no-gpg-sign",
      ...commits,
    ]);
    if (picked.code === 0) return okResult(combinedOutput(picked));
    const abort = yield* gitWrite(root, ["cherry-pick", "--abort"]);
    if (abort.code !== 0) {
      yield* gitWrite(root, ["reset", "--hard", rootHead]);
    }
    return failResult(combinedOutput(picked));
  });
}

export function mergeOvnfs(
  root: string,
  ws: Workstream,
  action: "merge" | "cherry-pick" | "rebase",
): Effect.Effect<CheckResult, VcsCommandError> {
  return Effect.gen(function* () {
    const resolved = resolveRoot(root);
    const isGitRes = yield* gitRead(resolved, [
      "rev-parse",
      "--is-inside-work-tree",
    ]);
    const isGitRoot =
      isGitRes.code === 0 && isGitRes.stdout.trim() === "true";
    if (!isGitRoot) {
      return yield* applyOvnfs(resolved, ws);
    }
    const wsGitRes = yield* gitRead(ws.path, [
      "rev-parse",
      "--is-inside-work-tree",
    ]);
    const wsIsGit =
      wsGitRes.code === 0 && wsGitRes.stdout.trim() === "true";
    if (!wsIsGit) {
      return yield* applyOvnfs(resolved, ws);
    }
    const dirty = yield* gitRead(resolved, [
      "status",
      "--porcelain",
      "--untracked-files=no",
    ]);
    if (dirty.stdout.trim()) {
      return failResult(
        `refusing to merge: ${resolved} has uncommitted changes\n${dirty.stdout.trim()}`,
      );
    }
    const clean = yield* ensureWorktreeClean(ws.path, ws.id, action);
    if (!clean.ok) return failResult(clean.output);
    const wsHeadRes = yield* gitRead(ws.path, ["rev-parse", "--verify", "HEAD"]);
    const wsHead = wsHeadRes.stdout.trim();
    if (wsHead && wsHead === ws.base_rev) {
      return okResult();
    }
    if (action === "cherry-pick") {
      return yield* cherryPickOvnfs(resolved, ws);
    }
    return yield* landOvnfs(resolved, ws, action);
  });
}
