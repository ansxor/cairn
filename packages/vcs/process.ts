import { Effect } from "effect";
import { commandFailure, VcsCommandError } from "./errors";

export interface ExecResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ExecOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
  readonly allowFailure?: boolean;
}

export function exec(
  argv: readonly string[],
  opts: ExecOptions = {},
): Effect.Effect<ExecResult, VcsCommandError> {
  const command = argv[0] ?? "";
  return Effect.tryPromise({
    try: async () => {
      const proc = Bun.spawn([...argv], {
        cwd: opts.cwd,
        env: opts.env ? { ...process.env, ...opts.env } : process.env,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { code, stdout, stderr };
    },
    catch: (cause) => {
      const detail = cause instanceof Error ? cause.message : String(cause);
      return commandFailure(
        argv,
        opts.cwd,
        -1,
        detail,
        `failed to run ${command}: ${detail}`,
      );
    },
  }).pipe(
    Effect.flatMap((result) =>
      result.code !== 0 && !opts.allowFailure
        ? Effect.fail(commandFailure(argv, opts.cwd, result.code, result.stderr))
        : Effect.succeed(result),
    ),
  );
}

export function combinedOutput(result: ExecResult): string {
  const parts: string[] = [];
  if (result.stdout.trim()) parts.push(result.stdout.trim());
  if (result.stderr.trim()) parts.push(result.stderr.trim());
  return parts.join("\n");
}
