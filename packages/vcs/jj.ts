import { rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { Effect } from "effect";
import type {
  Backend,
  CheckResult,
  Diff,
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
import { commandFailure, fsFailure, VcsCommandError } from "./errors";
import { parseUnifiedPatch } from "./patch";
import { combinedOutput, exec, type ExecResult } from "./process";

const COMMIT_TEMPLATE = 'commit_id ++ "\\n"';

interface JjOptions {
  readonly cwd?: string;
  readonly allowFailure?: boolean;
  readonly ignoreWorkingCopy?: boolean;
}

function jjExec(
  repo: string,
  args: readonly string[],
  opts: JjOptions,
): Effect.Effect<ExecResult, VcsCommandError> {
  const argv = [
    "jj",
    "--config",
    "signing.behavior=keep",
    "--color",
    "never",
    "-R",
    repo,
    ...(opts.ignoreWorkingCopy ? ["--ignore-working-copy"] : []),
    ...args,
  ];
  return exec(argv, {
    cwd: opts.cwd ?? repo,
    allowFailure: true,
  });
}

function jjRun(
  repo: string,
  args: readonly string[],
  opts: JjOptions = {},
): Effect.Effect<ExecResult, VcsCommandError> {
  const cwd = opts.cwd ?? repo;
  return Effect.gen(function* () {
    let res = yield* jjExec(repo, args, opts);
    if (
      res.code !== 0 &&
      /working copy is stale/i.test(`${res.stderr}\n${res.stdout}`)
    ) {
      yield* jjExec(repo, ["workspace", "update-stale"], {
        cwd,
        allowFailure: true,
      });
      res = yield* jjExec(repo, args, opts);
    }
    if (res.code !== 0 && !opts.allowFailure) {
      return yield* Effect.fail(
        commandFailure(
          ["jj", ...args],
          cwd,
          res.code,
          res.stderr || res.stdout,
        ),
      );
    }
    return res;
  });
}

function countCommitLines(result: ExecResult): number {
  if (result.code !== 0) return 0;
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0).length;
}

export function createJjCheckout(
  root: string,
  id: string,
): Effect.Effect<Workstream, VcsCommandError> {
  return Effect.gen(function* () {
    const resolved = resolveRoot(root);
    const baseRes = yield* jjRun(resolved, [
      "log",
      "-r",
      "@",
      "--no-graph",
      "-T",
      COMMIT_TEMPLATE,
    ]);
    const base = baseRes.stdout.trim();
    const wsPath = checkoutPath(resolved, id);
    yield* ensureParentDir(wsPath);
    const added = yield* jjRun(
      resolved,
      [
        "workspace",
        "add",
        "--name",
        id,
        "--revision",
        "@",
        wsPath,
      ],
      { allowFailure: true },
    );
    if (added.code !== 0) {
      return yield* Effect.fail(
        commandFailure(
          ["jj", "workspace", "add"],
          resolved,
          added.code,
          added.stderr || added.stdout,
        ),
      );
    }
    const ws: Workstream = {
      id,
      name: id,
      backend: "jj" satisfies Backend,
      path: wsPath,
      branch: `cairn/${sanitizeBranchPart(id)}`,
      base_rev: base,
      ticket_id: null,
      harness_cmd: null,
      status: "active",
      created_at: Date.now(),
    };
    return ws;
  });
}

export function listJjCheckouts(
  root: string,
): Effect.Effect<string[], VcsCommandError> {
  return Effect.gen(function* () {
    const resolved = resolveRoot(root);
    const [listRes, rootRes] = yield* Effect.all(
      [
        jjRun(resolved, ["workspace", "list", "-T", 'name ++ "\\n"']),
        jjRun(
          resolved,
          ["log", "-r", "@", "--no-graph", "-T", "working_copies"],
          { allowFailure: true, ignoreWorkingCopy: true },
        ),
      ],
      { concurrency: "unbounded" },
    );
    const rootNames = new Set<string>();
    if (rootRes.code === 0) {
      for (const token of rootRes.stdout.trim().split(/[\s,]+/)) {
        if (token.endsWith("@")) rootNames.add(token.slice(0, -1));
      }
    }
    if (rootNames.size === 0) rootNames.add("default");
    return listRes.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !rootNames.has(line))
      .sort();
  });
}

export function cleanJjCheckout(
  root: string,
  ws: Workstream,
): Effect.Effect<void, VcsCommandError> {
  return Effect.gen(function* () {
    const resolved = resolveRoot(root);
    const removed = yield* jjRun(
      resolved,
      ["workspace", "remove", ws.name],
      { allowFailure: true },
    );
    if (removed.code !== 0 && existsSync(ws.path)) {
      yield* jjRun(resolved, ["workspace", "forget", ws.name], {
        allowFailure: true,
      });
      yield* Effect.tryPromise({
        try: () => rm(ws.path, { recursive: true, force: true }),
        catch: (cause) => fsFailure("rm", ws.path, cause),
      });
    }
  });
}

export function diffJj(ws: Workstream): Effect.Effect<Diff, VcsCommandError> {
  return Effect.gen(function* () {
    const patchRes = yield* jjRun(ws.path, [
      "diff",
      "--from",
      ws.base_rev,
      "--to",
      "@",
      "--git",
    ]);
    const [aheadRes, behindRes] = yield* Effect.all(
      [
        jjRun(
          ws.path,
          [
            "log",
            "-r",
            "default@..@ & ~empty()",
            "--no-graph",
            "-T",
            COMMIT_TEMPLATE,
          ],
          { allowFailure: true, ignoreWorkingCopy: true },
        ),
        jjRun(
          ws.path,
          [
            "log",
            "-r",
            "@..default@ & ~empty()",
            "--no-graph",
            "-T",
            COMMIT_TEMPLATE,
          ],
          { allowFailure: true, ignoreWorkingCopy: true },
        ),
      ],
      { concurrency: "unbounded" },
    );
    return {
      ahead: countCommitLines(aheadRes),
      behind: countCommitLines(behindRes),
      files: parseUnifiedPatch(patchRes.stdout),
    };
  });
}

function rootHasConflict(
  root: string,
): Effect.Effect<{ conflict: boolean; files: string }, VcsCommandError> {
  return Effect.gen(function* () {
    const res = yield* jjRun(
      root,
      ["log", "-r", "@", "--no-graph", "-T", 'if(conflict, "1", "0")'],
      { allowFailure: true, ignoreWorkingCopy: true },
    );
    if (res.code !== 0 || res.stdout.trim() !== "1") {
      return { conflict: false, files: "" };
    }
    const filesRes = yield* jjRun(
      root,
      [
        "log",
        "-r",
        "@",
        "--no-graph",
        "-T",
        'conflicted_files.map(|f| f.path()).join(",")',
      ],
      { allowFailure: true, ignoreWorkingCopy: true },
    );
    return { conflict: true, files: filesRes.stdout.trim() };
  });
}

function restoreOperation(
  root: string,
  opId: string | null,
): Effect.Effect<void, VcsCommandError> {
  if (!opId) return Effect.void;
  return jjRun(root, ["op", "restore", opId], {
    allowFailure: true,
    ignoreWorkingCopy: true,
  }).pipe(Effect.asVoid);
}

export function mergeJj(
  root: string,
  ws: Workstream,
  action: "merge" | "cherry-pick" | "rebase",
): Effect.Effect<CheckResult, VcsCommandError> {
  return Effect.gen(function* () {
    const resolved = resolveRoot(root);
    const dirty = yield* jjRun(resolved, ["diff", "--summary"], {
      allowFailure: true,
    });
    if (dirty.code !== 0) return failResult(combinedOutput(dirty));
    if (dirty.stdout.trim()) {
      return failResult(
        `refusing to merge: ${resolved} has uncommitted changes\n${dirty.stdout.trim()}`,
      );
    }

    const snapshot = yield* jjRun(ws.path, [
      "log",
      "-r",
      "@",
      "--no-graph",
      "-T",
      COMMIT_TEMPLATE,
    ]);
    if (snapshot.code !== 0) return failResult(combinedOutput(snapshot));
    const wsCommit = snapshot.stdout.trim();
    if (!wsCommit) return failResult("unable to resolve workstream revision");

    const wsConflict = yield* jjRun(
      ws.path,
      ["log", "-r", "@", "--no-graph", "-T", 'if(conflict, "1", "0")'],
      { allowFailure: true, ignoreWorkingCopy: true },
    );
    if (wsConflict.stdout.trim() === "1") {
      return failResult("workstream has unresolved conflicts");
    }

    const opRes = yield* jjRun(
      resolved,
      ["op", "log", "--limit", "1", "--no-graph", "-T", "id"],
      { allowFailure: true, ignoreWorkingCopy: true },
    );
    const opId = opRes.code === 0 ? opRes.stdout.trim() : null;

    const integration = yield* (action === "merge"
      ? jjRun(resolved, ["new", "@", wsCommit], { allowFailure: true })
      : Effect.gen(function* () {
          const childrenRevset = "children(@) & ~working_copies()";
          const before = yield* jjRun(
            resolved,
            [
              "log",
              "-r",
              childrenRevset,
              "--no-graph",
              "-T",
              COMMIT_TEMPLATE,
            ],
            { allowFailure: true, ignoreWorkingCopy: true },
          );
          const beforeCommits = new Set(
            before.stdout
              .split("\n")
              .map((line) => line.trim())
              .filter((line) => line.length > 0),
          );
          const dup = yield* jjRun(
            resolved,
            ["duplicate", wsCommit, "--onto", "@"],
            { allowFailure: true },
          );
          if (dup.code !== 0) return dup;
          const after = yield* jjRun(
            resolved,
            [
              "log",
              "-r",
              childrenRevset,
              "--no-graph",
              "-T",
              COMMIT_TEMPLATE,
            ],
            { allowFailure: true, ignoreWorkingCopy: true },
          );
          const afterCommits = after.stdout
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.length > 0 && !beforeCommits.has(line));
          let duplicatedCommit: string | undefined =
            afterCommits[afterCommits.length - 1];
          if (!duplicatedCommit) {
            const match = /Duplicated \S+ as \S+ ([0-9a-f]+)/.exec(
              `${dup.stdout}\n${dup.stderr}`,
            );
            duplicatedCommit = match?.[1];
          }
          if (!duplicatedCommit) {
            return {
              ...dup,
              code: 1,
              stderr: `${dup.stderr}\nunable to resolve duplicated revision`,
            } satisfies ExecResult;
          }
          const edit = yield* jjRun(resolved, ["edit", duplicatedCommit], {
            allowFailure: true,
          });
          if (edit.code !== 0) return edit;
          return {
            code: 0,
            stdout: `${dup.stdout}${edit.stdout}`,
            stderr: `${dup.stderr}${edit.stderr}`,
          } satisfies ExecResult;
        }));
    const conflict = yield* rootHasConflict(resolved);
    if (integration.code !== 0 || conflict.conflict) {
      yield* restoreOperation(resolved, opId);
      const details = conflict.conflict
        ? `${combinedOutput(integration)}\nconflicts: ${conflict.files}`.trim()
        : combinedOutput(integration);
      return failResult(details || "jj integration failed");
    }
    return okResult(combinedOutput(integration));
  });
}
