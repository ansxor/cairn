import { readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { Effect } from "effect";
import type {
  Backend,
  CheckResult,
  Diff,
  FileDiff,
  Workstream,
} from "../shared";
import {
  checkoutPath,
  ensureParentDir,
  failResult,
  okResult,
  resolveRoot,
  sanitizeBranchPart,
} from "./common";
import { fsFailure, VcsCommandError } from "./errors";
import { diffFromUntracked, parseUnifiedPatch } from "./patch";
import { combinedOutput, exec, type ExecResult } from "./process";

const GIT_IDENTITY = [
  "-c",
  "user.name=Cairn",
  "-c",
  "user.email=cairn@localhost",
] as const;

const READ_ENV = { GIT_OPTIONAL_LOCKS: "0" } as const;

function gitRun(
  cwd: string,
  args: readonly string[],
  opts: { allowFailure?: boolean; identity?: boolean } = {},
): Effect.Effect<ExecResult, VcsCommandError> {
  const argv = [
    "git",
    "-C",
    cwd,
    ...(opts.identity ? GIT_IDENTITY : []),
    ...args,
  ];
  return exec(argv, { allowFailure: opts.allowFailure });
}

function gitRead(
  cwd: string,
  args: readonly string[],
  opts: { allowFailure?: boolean } = {},
): Effect.Effect<ExecResult, VcsCommandError> {
  const argv = ["git", "-C", cwd, "-c", "core.quotepath=false", ...args];
  return exec(argv, { allowFailure: opts.allowFailure, env: READ_ENV });
}

function resolveGitRoot(
  root: string,
): Effect.Effect<string, VcsCommandError> {
  return Effect.gen(function* () {
    const res = yield* gitRun(root, ["rev-parse", "--show-toplevel"]);
    return path.resolve(res.stdout.trim());
  });
}

function revParse(
  cwd: string,
  rev: string,
): Effect.Effect<string | null, VcsCommandError> {
  return Effect.gen(function* () {
    const res = yield* gitRead(
      cwd,
      ["rev-parse", "--verify", "--quiet", rev],
      { allowFailure: true },
    );
    const value = res.stdout.trim();
    return res.code === 0 && value ? value : null;
  });
}

export function ensureWorktreeClean(
  wsPath: string,
  id: string,
  action: string,
): Effect.Effect<CheckResult, VcsCommandError> {
  return Effect.gen(function* () {
    const status = yield* gitRead(
      wsPath,
      ["status", "--porcelain", "-uall"],
      { allowFailure: true },
    );
    if (status.code !== 0) {
      return failResult(combinedOutput(status));
    }
    if (!status.stdout.trim()) return okResult();
    return failResult(
      `refusing to ${action}: workstream ${id} has uncommitted changes; commit or discard them first\n${status.stdout.trim()}`,
    );
  });
}

function readUntracked(
  wsPath: string,
  names: readonly string[],
): Effect.Effect<FileDiff[], VcsCommandError> {
  return Effect.all(
    names.map((name) =>
      Effect.tryPromise({
        try: () => readFile(path.join(wsPath, name)),
        catch: (cause) => fsFailure("readFile", path.join(wsPath, name), cause),
      }).pipe(Effect.map((bytes) => diffFromUntracked(name, bytes))),
    ),
    { concurrency: "unbounded" },
  );
}

function parseAheadBehind(result: ExecResult): {
  ahead: number;
  behind: number;
} {
  if (result.code !== 0) return { ahead: 0, behind: 0 };
  const [aheadRaw, behindRaw] = result.stdout.trim().split(/\s+/);
  const ahead = Number(aheadRaw);
  const behind = Number(behindRaw);
  return {
    ahead: Number.isFinite(ahead) ? ahead : 0,
    behind: Number.isFinite(behind) ? behind : 0,
  };
}

export function createGitCheckout(
  root: string,
  id: string,
): Effect.Effect<Workstream, VcsCommandError> {
  return Effect.gen(function* () {
    const resolved = resolveRoot(root);
    const repoRoot = yield* resolveGitRoot(resolved);
    const baseRev = yield* gitRun(repoRoot, ["rev-parse", "--verify", "HEAD"]);
    const base = baseRev.stdout.trim();
    const branch = `cairn/${sanitizeBranchPart(id)}`;
    const wsPath = checkoutPath(repoRoot, id);
    yield* ensureParentDir(wsPath);
    yield* gitRun(repoRoot, [
      "worktree",
      "add",
      "-b",
      branch,
      wsPath,
      base,
    ]);
    const ws: Workstream = {
      id,
      name: id,
      backend: "git-worktree" satisfies Backend,
      path: wsPath,
      branch,
      base_rev: base,
      ticket_id: null,
      harness_cmd: null,
      status: "active",
      created_at: Date.now(),
    };
    return ws;
  });
}

export function listGitCheckouts(
  root: string,
): Effect.Effect<string[], VcsCommandError> {
  return Effect.gen(function* () {
    const repoRoot = yield* resolveGitRoot(resolveRoot(root));
    const res = yield* gitRead(repoRoot, ["worktree", "list", "--porcelain"]);
    const ids: string[] = [];
    for (const block of res.stdout.split(/\n\n+/)) {
      const branchLine = block
        .split("\n")
        .find((line) => line.startsWith("branch "));
      if (!branchLine) continue;
      const ref = branchLine.slice("branch ".length).trim();
      const prefix = "refs/heads/cairn/";
      if (ref.startsWith(prefix)) ids.push(ref.slice(prefix.length));
    }
    return ids.sort();
  });
}

export function cleanGitCheckout(
  root: string,
  ws: Workstream,
): Effect.Effect<void, VcsCommandError> {
  return Effect.gen(function* () {
    const repoRoot = yield* resolveGitRoot(resolveRoot(root));
    if (existsSync(ws.path)) {
      const remove = yield* gitRun(
        repoRoot,
        ["worktree", "remove", "--force", ws.path],
        { allowFailure: true },
      );
      if (remove.code !== 0 && existsSync(ws.path)) {
        yield* Effect.tryPromise({
          try: () => rm(ws.path, { recursive: true, force: true }),
          catch: (cause) => fsFailure("rm", ws.path, cause),
        });
      }
    }
    yield* gitRun(repoRoot, ["worktree", "prune"], { allowFailure: true });
    yield* gitRun(repoRoot, ["branch", "-D", ws.branch], {
      allowFailure: true,
    });
  });
}

export function diffGit(ws: Workstream): Effect.Effect<Diff, VcsCommandError> {
  return Effect.gen(function* () {
    const worktrees = yield* gitRead(ws.path, [
      "worktree",
      "list",
      "--porcelain",
    ]);
    const mainLine = worktrees.stdout
      .split("\n")
      .find((line) => line.startsWith("worktree "));
    const mainRoot = mainLine
      ? path.resolve(mainLine.slice("worktree ".length).trim())
      : ws.path;
    const rootHead = yield* revParse(mainRoot, "HEAD");
    const wsHead = yield* revParse(ws.path, "HEAD");
    const mergeBase = yield* Effect.gen(function* () {
      if (!wsHead || !rootHead) return ws.base_rev;
      const res = yield* gitRead(
        ws.path,
        ["merge-base", "HEAD", rootHead],
        { allowFailure: true },
      );
      const value = res.stdout.trim();
      return res.code === 0 && value ? value : ws.base_rev;
    });

    const [patchRes, untrackedRes, countsRes] = yield* Effect.all(
      [
        gitRead(ws.path, [
          "diff",
          "--no-color",
          "--no-ext-diff",
          "-M",
          mergeBase,
        ]),
        gitRead(ws.path, ["ls-files", "--others", "--exclude-standard", "-z"]),
        wsHead && rootHead
          ? gitRead(
              ws.path,
              ["rev-list", "--left-right", "--count", `HEAD...${rootHead}`],
              { allowFailure: true },
            )
          : Effect.succeed({ code: 0, stdout: "0\t0\n", stderr: "" }),
      ],
      { concurrency: "unbounded" },
    );

    const untrackedNames = untrackedRes.stdout
      .split("\0")
      .filter((name) => name.length > 0);
    const untrackedDiffs = yield* readUntracked(ws.path, untrackedNames);
    const files = [...parseUnifiedPatch(patchRes.stdout), ...untrackedDiffs].sort(
      (a, b) => a.path.localeCompare(b.path),
    );
    const counts = parseAheadBehind(countsRes);
    return { ahead: counts.ahead, behind: counts.behind, files };
  });
}

function cleanFailure(
  rootHead: string,
  repoRoot: string,
): Effect.Effect<void, VcsCommandError> {
  return Effect.gen(function* () {
    const abort = yield* gitRun(repoRoot, ["cherry-pick", "--abort"], {
      allowFailure: true,
    });
    if (abort.code !== 0) {
      yield* gitRun(repoRoot, ["reset", "--hard", rootHead], {
        allowFailure: true,
      });
    }
  });
}

export function mergeGit(
  root: string,
  ws: Workstream,
  action: "merge" | "cherry-pick" | "rebase",
): Effect.Effect<CheckResult, VcsCommandError> {
  return Effect.gen(function* () {
    const repoRoot = yield* resolveGitRoot(resolveRoot(root));
    const rootHead = yield* Effect.gen(function* () {
      const res = yield* gitRun(repoRoot, ["rev-parse", "--verify", "HEAD"]);
      return res.stdout.trim();
    });
    const dirty = yield* gitRead(repoRoot, [
      "status",
      "--porcelain",
      "--untracked-files=no",
    ]);
    if (dirty.stdout.trim()) {
      return failResult(
        `refusing to merge: ${repoRoot} has uncommitted changes\n${dirty.stdout.trim()}`,
      );
    }
    const clean = yield* ensureWorktreeClean(ws.path, ws.id, action);
    if (!clean.ok) {
      return failResult(clean.output);
    }

    if (action === "merge") {
      const res = yield* gitRun(
        repoRoot,
        ["merge", "--no-edit", "--no-gpg-sign", ws.branch],
        { allowFailure: true, identity: true },
      );
      if (res.code === 0) return okResult(combinedOutput(res));
      const abort = yield* gitRun(repoRoot, ["merge", "--abort"], {
        allowFailure: true,
      });
      if (abort.code !== 0) {
        yield* gitRun(repoRoot, ["reset", "--hard", rootHead], {
          allowFailure: true,
        });
      }
      return failResult(combinedOutput(res));
    }

    if (action === "cherry-pick") {
      const range = yield* gitRead(
        ws.path,
        ["rev-list", "--reverse", `${rootHead}..HEAD`],
        { allowFailure: true },
      );
      const commits = range.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (commits.length === 0) return okResult();
      const res = yield* gitRun(
        repoRoot,
        ["cherry-pick", "--no-gpg-sign", ...commits],
        {
          allowFailure: true,
          identity: true,
        },
      );
      if (res.code === 0) return okResult(combinedOutput(res));
      yield* cleanFailure(rootHead, repoRoot);
      return failResult(combinedOutput(res));
    }

    const wsHeadBefore = yield* revParse(ws.path, "HEAD");
    const rebase = yield* gitRun(
      ws.path,
      ["rebase", "--no-gpg-sign", rootHead],
      {
        allowFailure: true,
        identity: true,
      },
    );
    if (rebase.code !== 0) {
      const abort = yield* gitRun(ws.path, ["rebase", "--abort"], {
        allowFailure: true,
      });
      if (abort.code !== 0 && wsHeadBefore) {
        yield* gitRun(ws.path, ["reset", "--hard", wsHeadBefore], {
          allowFailure: true,
        });
      }
      return failResult(combinedOutput(rebase));
    }
    const ff = yield* gitRun(repoRoot, ["merge", "--ff-only", ws.branch], {
      allowFailure: true,
      identity: true,
    });
    if (ff.code === 0) return okResult(combinedOutput(ff));
    return failResult(combinedOutput(ff));
  });
}

