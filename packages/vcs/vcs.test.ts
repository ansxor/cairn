import { afterAll, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import type { Workstream } from "../shared";
import {
  VcsCommandError,
  VcsLive,
  VcsService,
  cleanCheckout,
  createCheckout,
  diff,
  listCheckouts,
  merge,
  runCheck,
} from "./index";

const tempDirs: string[] = [];

async function makeTemp(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function spawn(
  argv: string[],
  cwd: string,
  env?: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(argv, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await spawn(["git", ...args], cwd);
  if (res.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

async function initGitRepo(prefix: string): Promise<{
  base: string;
  repo: string;
  root: string;
}> {
  const base = await makeTemp(prefix);
  const root = path.join(base, "repo");
  await mkdir(root, { recursive: true });
  await git(root, "init", "-b", "main");
  await git(root, "config", "user.email", "tester@example.com");
  await git(root, "config", "user.name", "Tester");
  await writeFile(path.join(root, "a.txt"), "base\n");
  await git(root, "add", ".");
  await git(root, "commit", "--no-gpg-sign", "-m", "init");
  return { base, repo: root, root };
}

async function commitWork(cwd: string, message: string): Promise<void> {
  await git(cwd, "add", "-A");
  await git(
    cwd,
    "-c",
    "user.name=Tester",
    "-c",
    "user.email=tester@example.com",
    "commit",
    "--no-gpg-sign",
    "-m",
    message,
  );
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

afterAll(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("git-worktree backend", () => {
  test("creates, diffs, rejects unsafe merges and cleans up", async () => {
    const { root } = await initGitRepo("cairn-git-ws-");
    const ws = await createCheckout(root, "ws-git", "git-worktree");
    expect(ws.backend).toBe("git-worktree");
    expect(ws.id).toBe("ws-git");
    expect(ws.name).toBe("ws-git");
    expect(ws.ticket_id).toBeNull();
    expect(ws.status).toBe("active");
    expect(ws.base_rev).toBe((await git(root, "rev-parse", "HEAD")).trim());
    expect(ws.path.startsWith(root)).toBe(false);
    expect(await exists(ws.path)).toBe(true);
    expect(await listCheckouts(root)).toEqual(["ws-git"]);

    const initial = await diff(ws);
    expect(initial.ahead).toBe(0);
    expect(initial.behind).toBe(0);
    expect(initial.files).toEqual([]);

    const checkOk = await runCheck(ws, [
      "bun",
      "-e",
      "console.log('check-saw-ok'); process.exit(0)",
    ]);
    expect(checkOk.ok).toBe(true);
    expect(checkOk.output).toContain("check-saw-ok");
    const checkBad = await runCheck(ws, [
      "bun",
      "-e",
      "console.error('check-saw-fail'); process.exit(3)",
    ]);
    expect(checkBad.ok).toBe(false);
    expect(checkBad.output).toContain("check-saw-fail");

    await writeFile(path.join(ws.path, "a.txt"), "changed\nline2\n");
    await writeFile(path.join(ws.path, "untracked.txt"), "new file\n");
    const work = await diff(ws);
    const modified = work.files.find((file) => file.path === "a.txt");
    expect(modified).toBeDefined();
    expect(modified?.status).toBe("M");
    expect(modified?.additions).toBe(2);
    expect(modified?.deletions).toBe(1);
    expect(modified?.hunks.length).toBeGreaterThan(0);
    expect(modified?.hunks[0]?.header.startsWith("@@")).toBe(true);
    expect(modified?.hunks[0]?.lines).toContain("-base");
    expect(modified?.hunks[0]?.lines).toContain("+changed");
    const added = work.files.find((file) => file.path === "untracked.txt");
    expect(added?.status).toBe("A");
    expect(added?.additions).toBe(1);

    const rootHeadBefore = (await git(root, "rev-parse", "HEAD")).trim();
    const wsHeadBefore = (await git(ws.path, "rev-parse", "HEAD")).trim();

    const emptyCheck = await runCheck(ws, []);
    expect(emptyCheck.ok).toBe(false);
    const rejectedEmpty = await merge(root, ws, []);
    expect(rejectedEmpty.ok).toBe(false);
    expect(rejectedEmpty.output).toContain("check");
    expect((await git(root, "rev-parse", "HEAD")).trim()).toBe(rootHeadBefore);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("base\n");
    expect(await exists(path.join(root, "untracked.txt"))).toBe(false);
    expect((await git(ws.path, "rev-parse", "HEAD")).trim()).toBe(wsHeadBefore);

    const rejectedCheck = await merge(root, ws, ["false"]);
    expect(rejectedCheck.ok).toBe(false);
    expect(rejectedCheck.output).toContain("check failed");
    expect((await git(root, "rev-parse", "HEAD")).trim()).toBe(rootHeadBefore);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("base\n");
    expect(await exists(path.join(root, "untracked.txt"))).toBe(false);
    expect((await git(ws.path, "rev-parse", "HEAD")).trim()).toBe(wsHeadBefore);

    const rejectedDirtyWs = await merge(root, ws, ["true"]);
    expect(rejectedDirtyWs.ok).toBe(false);
    expect(rejectedDirtyWs.output).toContain("uncommitted changes");
    expect((await git(root, "rev-parse", "HEAD")).trim()).toBe(rootHeadBefore);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("base\n");
    expect(await exists(path.join(root, "untracked.txt"))).toBe(false);
    expect((await git(ws.path, "rev-parse", "HEAD")).trim()).toBe(wsHeadBefore);
    expect((await git(ws.path, "status", "--porcelain")).trim().length).toBeGreaterThan(0);

    await commitWork(ws.path, "ws work");
    const wsHeadCommitted = (await git(ws.path, "rev-parse", "HEAD")).trim();

    await writeFile(path.join(root, "a.txt"), "dirty\n");
    const rejectedDirty = await merge(root, ws, ["true"]);
    expect(rejectedDirty.ok).toBe(false);
    expect(rejectedDirty.output).toContain("uncommitted changes");
    expect((await git(root, "rev-parse", "HEAD")).trim()).toBe(rootHeadBefore);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("dirty\n");
    expect(await exists(path.join(root, "untracked.txt"))).toBe(false);
    expect((await git(ws.path, "rev-parse", "HEAD")).trim()).toBe(
      wsHeadCommitted,
    );
    expect((await git(root, "status", "--porcelain")).trim()).toBe("M a.txt");
    await writeFile(path.join(root, "a.txt"), "base\n");

    const merged = await merge(root, ws, ["true"]);
    expect(merged.ok).toBe(true);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe(
      "changed\nline2\n",
    );
    expect(await readFile(path.join(root, "untracked.txt"), "utf8")).toBe(
      "new file\n",
    );
    expect((await git(root, "rev-parse", "HEAD")).trim()).not.toBe(
      rootHeadBefore,
    );
    expect((await git(root, "status", "--porcelain")).trim()).toBe("");
    expect((await git(ws.path, "status", "--porcelain")).trim()).toBe("");

    await cleanCheckout(root, ws);
    expect(await exists(ws.path)).toBe(false);
    expect(await listCheckouts(root)).toEqual([]);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe(
      "changed\nline2\n",
    );
  });

  test("cherry-pick and rebase integrate diverged work and conflicts roll back", async () => {
    const { root } = await initGitRepo("cairn-git-actions-");

    const wsPick = await createCheckout(root, "ws-pick", "git-worktree");
    await git(root, "config", "user.email", "tester@example.com");
    await writeFile(path.join(root, "root.txt"), "root advance\n");
    await git(root, "add", "root.txt");
    await git(root, "commit", "--no-gpg-sign", "-m", "root advance");
    await writeFile(path.join(wsPick.path, "a.txt"), "picked\n");
    await commitWork(wsPick.path, "ws pick");
    const pickHead = (await git(root, "rev-parse", "HEAD")).trim();
    const picked = await merge(root, wsPick, ["true"], "cherry-pick");
    expect(picked.ok).toBe(true);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("picked\n");
    expect(await readFile(path.join(root, "root.txt"), "utf8")).toBe(
      "root advance\n",
    );
    const log = await git(root, "log", "--format=%s", "-3");
    expect(log).toContain("ws pick");
    expect((await git(root, "rev-parse", "HEAD")).trim()).not.toBe(pickHead);
    expect((await git(root, "status", "--porcelain")).trim()).toBe("");

    const wsRebase = await createCheckout(root, "ws-rebase", "git-worktree");
    await writeFile(path.join(root, "root2.txt"), "root advance 2\n");
    await git(root, "add", "root2.txt");
    await git(root, "commit", "--no-gpg-sign", "-m", "root advance 2");
    await writeFile(path.join(wsRebase.path, "a.txt"), "rebased\n");
    await commitWork(wsRebase.path, "ws rebase");
    const rebased = await merge(root, wsRebase, ["true"], "rebase");
    expect(rebased.ok).toBe(true);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("rebased\n");
    expect(await readFile(path.join(root, "root2.txt"), "utf8")).toBe(
      "root advance 2\n",
    );
    expect((await git(root, "status", "--porcelain")).trim()).toBe("");

    const wsConflict = await createCheckout(root, "ws-conflict", "git-worktree");
    await writeFile(path.join(root, "a.txt"), "root conflict\n");
    await git(root, "add", "a.txt");
    await git(root, "commit", "--no-gpg-sign", "-m", "root conflict");
    const conflictHead = (await git(root, "rev-parse", "HEAD")).trim();
    await writeFile(path.join(wsConflict.path, "a.txt"), "ws conflict\n");
    await commitWork(wsConflict.path, "ws conflict");
    const conflict = await merge(
      root,
      wsConflict,
      ["true"],
      "cherry-pick",
    );
    expect(conflict.ok).toBe(false);
    expect((await git(root, "rev-parse", "HEAD")).trim()).toBe(conflictHead);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe(
      "root conflict\n",
    );
    expect((await git(root, "status", "--porcelain")).trim()).toBe("");
    expect(await exists(path.join(root, ".git", "CHERRY_PICK_HEAD"))).toBe(
      false,
    );

    await cleanCheckout(root, wsPick);
    await cleanCheckout(root, wsRebase);
    await cleanCheckout(root, wsConflict);
  });

  test("auto backend falls back when installed ovnfs is unavailable", async () => {
    const { root } = await initGitRepo("cairn-git-fallback-");
    const fakeBin = await makeTemp("cairn-fake-bin-");
    const fake = path.join(fakeBin, "ovnfs");
    await writeFile(fake, "#!/bin/sh\nexit 1\n");
    await chmod(fake, 0o755);
    const previousPath = process.env.PATH;
    process.env.PATH = `${fakeBin}${path.delimiter}${previousPath ?? ""}`;
    try {
      const ws = await createCheckout(root, "ws-auto");
      expect(ws.backend).toBe("git-worktree");
      expect(await listCheckouts(root)).toEqual(["ws-auto"]);
      await cleanCheckout(root, ws);
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });

  test("typed subprocess failures through the Effect service", async () => {
    const notRepo = await makeTemp("cairn-git-invalid-");
    let caught: unknown;
    try {
      await createCheckout(notRepo, "bad", "git-worktree");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(VcsCommandError);
    expect((caught as VcsCommandError)._tag).toBe("VcsCommandError");

    const { root } = await initGitRepo("cairn-git-service-");
    const ws = await createCheckout(root, "ws-service", "git-worktree");
    const program = VcsService.use((vcs) =>
      vcs.runCheck(ws, ["true"]),
    ).pipe(Effect.provide(VcsLive));
    const result = await Effect.runPromise(program);
    expect(result.ok).toBe(true);
    await cleanCheckout(root, ws);
  });
});

describe("jj backend", () => {
  test.if(!!Bun.which("jj"))("creates, diffs, gates merges and cleans up", async () => {
    const baseDir = await makeTemp("cairn-jj-");
    const root = path.join(baseDir, "repo");
    await mkdir(root, { recursive: true });
    const jj = async (...args: string[]) => {
      const res = await spawn(
        [
          "jj",
          "--config",
          "signing.behavior=keep",
          "--color",
          "never",
          ...args,
        ],
        root,
      );
      if (res.code !== 0) {
        throw new Error(`jj ${args.join(" ")} failed: ${res.stderr}`);
      }
      return res.stdout;
    };
    await jj("git", "init", "--colocate", ".");
    await jj("config", "set", "--repo", "user.name", "Tester");
    await jj("config", "set", "--repo", "user.email", "tester@example.com");
    await writeFile(path.join(root, "a.txt"), "base\n");
    await jj("commit", "-m", "base");

    const ws = await createCheckout(root, "ws-jj", "jj");
    expect(ws.backend).toBe("jj");
    expect(await exists(ws.path)).toBe(true);
    expect(await listCheckouts(root)).toEqual(["ws-jj"]);

    const empty = await diff(ws);
    expect(empty.files).toEqual([]);

    await writeFile(path.join(ws.path, "a.txt"), "jj change\n");
    await writeFile(path.join(ws.path, "b.txt"), "jj new\n");
    const changes = await diff(ws);
    expect(changes.files.some((file) => file.path === "a.txt")).toBe(true);
    expect(changes.files.some((file) => file.path === "b.txt")).toBe(true);
    expect(
      changes.files.find((file) => file.path === "a.txt")?.additions,
    ).toBe(1);

    const rootBefore = await jj("log", "-r", "@", "--no-graph", "-T", "commit_id");
    const rejected = await merge(root, ws, ["false"]);
    expect(rejected.ok).toBe(false);
    expect(rejected.output).toContain("check failed");
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("base\n");
    expect(
      await jj("log", "-r", "@", "--no-graph", "-T", "commit_id"),
    ).toBe(rootBefore);

    await writeFile(path.join(root, "a.txt"), "dirty\n");
    const dirty = await merge(root, ws, ["true"]);
    expect(dirty.ok).toBe(false);
    expect(dirty.output).toContain("uncommitted changes");
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("dirty\n");
    await writeFile(path.join(root, "a.txt"), "base\n");

    const merged = await merge(root, ws, ["true"]);
    expect(merged.ok).toBe(true);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("jj change\n");
    expect(await readFile(path.join(root, "b.txt"), "utf8")).toBe("jj new\n");

    const wsPick = await createCheckout(root, "ws-jj-pick", "jj");
    await writeFile(path.join(wsPick.path, "a.txt"), "jj picked\n");
    const picked = await merge(root, wsPick, ["true"], "cherry-pick");
    expect(picked.ok).toBe(true);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("jj picked\n");

    await cleanCheckout(root, wsPick);
    expect(await exists(wsPick.path)).toBe(false);
    await cleanCheckout(root, ws);
    expect(await exists(ws.path)).toBe(false);
    expect(await listCheckouts(root)).toEqual([]);
  }, 20_000);
});

describe("ovnfs backend", () => {
  const available = !!Bun.which("ovnfs") && Bun.spawnSync(
    ["ovnfs", "--color", "never", "ls", "--json"],
    { stdout: "ignore", stderr: "ignore" },
  ).success;
  test.if(available)("uses ovnfs checkouts with check gates and dirty-root rejection", async () => {
    const { root } = await initGitRepo("cairn-ovnfs-");
    const id = `ws-ovnfs-${process.pid}-${Date.now()}`;
    let ws: Workstream | null = null;
    try {
      ws = await createCheckout(root, id, "ovnfs");
      expect(ws.backend).toBe("ovnfs");
      expect(ws.id).toBe(id);
      expect(ws.ticket_id).toBeNull();
      expect(await exists(ws.path)).toBe(true);
      expect(await listCheckouts(root)).toEqual([id]);

      const initial = await diff(ws);
      expect(initial.files).toEqual([]);

      await writeFile(path.join(ws.path, "a.txt"), "ovnfs change\n");
      await writeFile(path.join(ws.path, "b.txt"), "ovnfs new\n");
      const changes = await diff(ws);
      expect(
        changes.files.find((file) => file.path === "a.txt")?.status,
      ).toBe("M");
      expect(
        changes.files.find((file) => file.path === "b.txt")?.status,
      ).toBe("A");

      const rootHeadBefore = (await git(root, "rev-parse", "HEAD")).trim();
      const rejected = await merge(root, ws, ["false"]);
      expect(rejected.ok).toBe(false);
      expect(rejected.output).toContain("check failed");
      expect((await git(root, "rev-parse", "HEAD")).trim()).toBe(rootHeadBefore);
      expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("base\n");
      expect(await exists(path.join(root, "b.txt"))).toBe(false);

      const dirtyWs = await merge(root, ws, ["true"]);
      expect(dirtyWs.ok).toBe(false);
      expect(dirtyWs.output).toContain("uncommitted changes");
      expect((await git(root, "rev-parse", "HEAD")).trim()).toBe(rootHeadBefore);
      expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("base\n");
      expect(await exists(path.join(root, "b.txt"))).toBe(false);

      await commitWork(ws.path, "ovnfs work");

      await writeFile(path.join(root, "a.txt"), "dirty\n");
      const dirty = await merge(root, ws, ["true"]);
      expect(dirty.ok).toBe(false);
      expect(dirty.output).toContain("uncommitted changes");
      expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("dirty\n");
      expect((await git(root, "rev-parse", "HEAD")).trim()).toBe(rootHeadBefore);
      expect(await exists(path.join(root, "b.txt"))).toBe(false);
      await writeFile(path.join(root, "a.txt"), "base\n");

      const merged = await merge(root, ws, ["true"]);
      expect(merged.ok).toBe(true);
      expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe(
        "ovnfs change\n",
      );
      expect(await readFile(path.join(root, "b.txt"), "utf8")).toBe(
        "ovnfs new\n",
      );
      expect((await git(root, "rev-parse", "HEAD")).trim()).not.toBe(
        rootHeadBefore,
      );

      await cleanCheckout(root, ws);
      ws = null;
      expect(await listCheckouts(root)).toEqual([]);
      expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe(
        "ovnfs change\n",
      );
    } finally {
      if (ws) {
        const cleanup = ws;
        await cleanCheckout(root, cleanup).catch(() => {});
      }
    }
  }, 20_000);
});
