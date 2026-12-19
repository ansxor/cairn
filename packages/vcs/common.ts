import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Effect } from "effect";
import type { CheckResult } from "../shared";
import { fsFailure, VcsCommandError } from "./errors";

export const resolveRoot = (root: string): string => path.resolve(root);

export const checkoutPath = (root: string, id: string): string =>
  path.join(
    path.dirname(root),
    `.${path.basename(root)}.cairn-checkouts`,
    id,
  );

export const sanitizeBranchPart = (id: string): string =>
  id.replace(/[^A-Za-z0-9._-]/g, "-");

export const okResult = (output = ""): CheckResult => ({ ok: true, output });

export const failResult = (output: string): CheckResult => ({
  ok: false,
  output,
});

export const ensureParentDir = (
  target: string,
): Effect.Effect<void, VcsCommandError> =>
  Effect.tryPromise({
    try: () => mkdir(path.dirname(target), { recursive: true }).then(() => {}),
    catch: (cause) => fsFailure("mkdir", path.dirname(target), cause),
  });

