import { Data } from "effect";

export class VcsCommandError extends Data.TaggedError("VcsCommandError")<{
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string | null;
  readonly exitCode: number;
  readonly stderr: string;
  readonly message: string;
}> {}

export class VcsUnsupportedError extends Data.TaggedError("VcsUnsupportedError")<{
  readonly message: string;
}> {}

export type VcsError = VcsCommandError | VcsUnsupportedError;

export function commandFailure(
  argv: readonly string[],
  cwd: string | undefined,
  exitCode: number,
  stderr: string,
  message?: string,
): VcsCommandError {
  const command = argv[0] ?? "";
  const detail = stderr.trim();
  return new VcsCommandError({
    command,
    args: argv.slice(1),
    cwd: cwd ?? null,
    exitCode,
    stderr,
    message:
      message ??
      `${command} exited with code ${exitCode}${detail ? `: ${detail}` : ""}`,
  });
}

export function fsFailure(
  operation: string,
  target: string,
  cause: unknown,
): VcsCommandError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new VcsCommandError({
    command: operation,
    args: [target],
    cwd: null,
    exitCode: -1,
    stderr: detail,
    message: `${operation} failed for ${target}: ${detail}`,
  });
}
