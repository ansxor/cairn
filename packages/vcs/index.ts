import { existsSync } from "node:fs";
import path from "node:path";
import { Context, Effect, Layer } from "effect";
import type { Backend, CheckResult, Diff, Workstream } from "../shared";
import { failResult, resolveRoot } from "./common";
import {
  VcsCommandError,
  VcsUnsupportedError,
  type VcsError,
} from "./errors";
import {
  cleanGitCheckout,
  createGitCheckout,
  diffGit,
  listGitCheckouts,
  mergeGit,
} from "./git";
import {
  cleanJjCheckout,
  createJjCheckout,
  diffJj,
  listJjCheckouts,
  mergeJj,
} from "./jj";
import {
  cleanOvnfsCheckout,
  createOvnfsCheckout,
  diffOvnfs,
  listOvnfsCheckouts,
  mergeOvnfs,
} from "./ovnfs";
import { combinedOutput, exec, type ExecResult } from "./process";

export { VcsCommandError, VcsUnsupportedError };
export type { VcsError };
export {
  parseUnifiedPatch,
  diffFromUntracked,
} from "./patch";

export type MergeAction = "merge" | "cherry-pick" | "rebase";

export interface VcsShape {
  readonly createCheckout: (
    root: string,
    id: string,
    backend?: Backend,
  ) => Effect.Effect<Workstream, VcsError>;
  readonly listCheckouts: (
    root: string,
  ) => Effect.Effect<string[], VcsError>;
  readonly cleanCheckout: (
    root: string,
    ws: Workstream,
  ) => Effect.Effect<void, VcsError>;
  readonly diff: (ws: Workstream) => Effect.Effect<Diff, VcsError>;
  readonly runCheck: (
    ws: Workstream,
    check: string[],
  ) => Effect.Effect<CheckResult>;
  readonly merge: (
    root: string,
    ws: Workstream,
    check: string[],
    action?: MergeAction,
  ) => Effect.Effect<CheckResult, VcsError>;
}

export class VcsService extends Context.Service<VcsService, VcsShape>()(
  "cairn/VcsService",
) {}

function ensureTool(backend: Backend): Effect.Effect<void, VcsError> {
  const binary =
    backend === "git-worktree" ? "git" : backend === "jj" ? "jj" : "ovnfs";
  if (Bun.which(binary)) return Effect.void;
  return Effect.fail(
    new VcsUnsupportedError({
      message: `${binary} is required for the ${backend} backend`,
    }),
  );
}

function orderedBackends(
  root: string,
): Effect.Effect<Backend[], VcsError> {
  return Effect.gen(function* () {
    const resolved = resolveRoot(root);
    const candidates: Backend[] = [];
    if (Bun.which("ovnfs")) candidates.push("ovnfs");
    if (existsSync(path.join(resolved, ".jj")) && Bun.which("jj")) {
      candidates.push("jj");
    }
    if (Bun.which("git")) {
      const res = yield* exec(
        ["git", "-C", resolved, "rev-parse", "--is-inside-work-tree"],
        { allowFailure: true },
      );
      if (res.code === 0 && res.stdout.trim() === "true") {
        candidates.push("git-worktree");
      }
    }
    return candidates;
  });
}

function probeOvnfs(root: string): Effect.Effect<boolean, VcsError> {
  const resolved = resolveRoot(root);
  return exec(["ovnfs", "--color", "never", "ls", resolved, "--json"], {
    cwd: resolved,
    allowFailure: true,
  }).pipe(
    Effect.map((res) => {
      if (res.code !== 0) return false;
      try {
        const parsed: unknown = JSON.parse(res.stdout);
        return Boolean(parsed) && typeof parsed === "object";
      } catch {
        return false;
      }
    }),
    Effect.catchTag("VcsCommandError", () => Effect.succeed(false)),
  );
}

function createWithBackend(
  root: string,
  id: string,
  backend: Backend,
): Effect.Effect<Workstream, VcsError> {
  if (backend === "ovnfs") return createOvnfsCheckout(root, id);
  if (backend === "jj") return createJjCheckout(root, id);
  return createGitCheckout(root, id);
}

function createAutoCheckout(
  root: string,
  id: string,
  candidates: readonly Backend[],
  index: number,
): Effect.Effect<Workstream, VcsError> {
  return Effect.gen(function* () {
    if (index >= candidates.length) {
      return yield* Effect.fail(
        new VcsUnsupportedError({
          message: `no usable VCS backend available for ${resolveRoot(root)}`,
        }),
      );
    }
    const candidate = candidates[index]!;
    if (candidate === "ovnfs" && !(yield* probeOvnfs(root))) {
      return yield* createAutoCheckout(root, id, candidates, index + 1);
    }
    const attempt = yield* createWithBackend(root, id, candidate).pipe(
      Effect.map((ws) => ({ ok: true as const, ws })),
      Effect.catchTag("VcsCommandError", (error) =>
        Effect.succeed({ ok: false as const, error }),
      ),
      Effect.catchTag("VcsUnsupportedError", (error) =>
        Effect.succeed({ ok: false as const, error }),
      ),
    );
    if (attempt.ok) return attempt.ws;
    if (index + 1 < candidates.length) {
      return yield* createAutoCheckout(root, id, candidates, index + 1);
    }
    return yield* Effect.fail(attempt.error);
  });
}

const createCheckoutEffect = (
  root: string,
  id: string,
  backend?: Backend,
): Effect.Effect<Workstream, VcsError> =>
  Effect.gen(function* () {
    if (backend) {
      yield* ensureTool(backend);
      return yield* createWithBackend(root, id, backend);
    }
    const candidates = yield* orderedBackends(root);
    if (candidates.length === 0) {
      return yield* Effect.fail(
        new VcsUnsupportedError({
          message: `no supported VCS backend available for ${resolveRoot(root)}`,
        }),
      );
    }
    return yield* createAutoCheckout(root, id, candidates, 0);
  });

const listCheckoutsEffect = (
  root: string,
): Effect.Effect<string[], VcsError> =>
  Effect.gen(function* () {
    const candidates = yield* orderedBackends(root);
    if (candidates.length === 0) {
      return yield* Effect.fail(
        new VcsUnsupportedError({
          message: `no supported VCS backend available for ${resolveRoot(root)}`,
        }),
      );
    }
    const names = new Set<string>();
    for (const candidate of candidates) {
      if (candidate === "ovnfs") {
        if (!(yield* probeOvnfs(root))) continue;
        const listed = yield* listOvnfsCheckouts(root).pipe(
          Effect.catchTag("VcsCommandError", () => Effect.succeed([])),
        );
        for (const name of listed) names.add(name);
        continue;
      }
      if (candidate === "jj") {
        const listed = yield* listJjCheckouts(root).pipe(
          Effect.catchTag("VcsCommandError", () => Effect.succeed([])),
        );
        for (const name of listed) names.add(name);
        continue;
      }
      const listed = yield* listGitCheckouts(root).pipe(
        Effect.catchTag("VcsCommandError", () => Effect.succeed([])),
      );
      for (const name of listed) names.add(name);
    }
    return [...names].sort();
  });

const cleanCheckoutEffect = (
  root: string,
  ws: Workstream,
): Effect.Effect<void, VcsError> => {
  if (ws.backend === "ovnfs") return cleanOvnfsCheckout(root, ws);
  if (ws.backend === "jj") return cleanJjCheckout(root, ws);
  return cleanGitCheckout(root, ws);
};

const diffEffect = (ws: Workstream): Effect.Effect<Diff, VcsError> => {
  if (ws.backend === "ovnfs") return diffOvnfs(ws);
  if (ws.backend === "jj") return diffJj(ws);
  return diffGit(ws);
};

const runCheckEffect = (
  ws: Workstream,
  check: string[],
): Effect.Effect<CheckResult> =>
  Effect.gen(function* () {
    if (check.length === 0 || !check[0]?.trim()) {
      return { ok: false, output: "no check command configured" };
    }
    const result = yield* exec(check, {
      cwd: ws.path,
      allowFailure: true,
    }).pipe(
      Effect.catchTag("VcsCommandError", (error) =>
        Effect.succeed({
          code: error.exitCode === 0 ? -1 : error.exitCode,
          stdout: "",
          stderr: error.message,
        } satisfies ExecResult),
      ),
    );
    return {
      ok: result.code === 0,
      output: combinedOutput(result),
    };
  });

const mergeEffect = (
  root: string,
  ws: Workstream,
  check: string[],
  action?: MergeAction,
): Effect.Effect<CheckResult, VcsError> =>
  Effect.gen(function* () {
    const checkResult = yield* runCheckEffect(ws, check);
    if (!checkResult.ok) {
      return failResult(
        ["check failed", checkResult.output]
          .filter((part) => part.length > 0)
          .join("\n"),
      );
    }
    const chosen = action ?? "merge";
    if (ws.backend === "ovnfs") return yield* mergeOvnfs(root, ws, chosen);
    if (ws.backend === "jj") return yield* mergeJj(root, ws, chosen);
    return yield* mergeGit(root, ws, chosen);
  });

const methods: VcsShape = {
  createCheckout: createCheckoutEffect,
  listCheckouts: listCheckoutsEffect,
  cleanCheckout: cleanCheckoutEffect,
  diff: diffEffect,
  runCheck: runCheckEffect,
  merge: mergeEffect,
};

export const VcsLive = Layer.succeed(VcsService, methods);

function run<A, E>(
  use: (service: VcsShape) => Effect.Effect<A, E>,
): Promise<A> {
  return Effect.runPromise(
    VcsService.use(use).pipe(Effect.provide(VcsLive)),
  );
}

export function createCheckout(
  root: string,
  id: string,
  backend?: Backend,
): Promise<Workstream> {
  return run((vcs) => vcs.createCheckout(root, id, backend));
}

export function listCheckouts(root: string): Promise<string[]> {
  return run((vcs) => vcs.listCheckouts(root));
}

export function cleanCheckout(
  root: string,
  ws: Workstream,
): Promise<void> {
  return run((vcs) => vcs.cleanCheckout(root, ws));
}

export function diff(ws: Workstream): Promise<Diff> {
  return run((vcs) => vcs.diff(ws));
}

export function runCheck(
  ws: Workstream,
  check: string[],
): Promise<CheckResult> {
  return run((vcs) => vcs.runCheck(ws, check));
}

export function merge(
  root: string,
  ws: Workstream,
  check: string[],
  action: MergeAction = "merge",
): Promise<CheckResult> {
  return run((vcs) => vcs.merge(root, ws, check, action));
}
