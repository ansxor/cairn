import type { FileDiff } from "../shared";

function unquoteGitPath(raw: string): string {
  if (!(raw.startsWith('"') && raw.endsWith('"'))) return raw;
  const inner = raw.slice(1, -1);
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = inner[++i];
    if (next === undefined) break;
    if (next === "n") out += "\n";
    else if (next === "t") out += "\t";
    else if (next === "r") out += "\r";
    else if (next === "\\") out += "\\";
    else if (next === '"') out += '"';
    else if (next >= "0" && next <= "7") {
      let oct = next;
      for (let j = 0; j < 2; j++) {
        const digit = inner[i + 1];
        if (digit !== undefined && digit >= "0" && digit <= "7") {
          oct += digit;
          i++;
        } else break;
      }
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

function parsePathValue(raw: string): string {
  let value = raw.trim();
  if (value.startsWith('"')) return unquoteGitPath(value);
  const tab = value.indexOf("\t");
  if (tab >= 0) value = value.slice(0, tab);
  if (value === "/dev/null") return value;
  if (value.startsWith("a/") || value.startsWith("b/")) {
    return value.slice(2);
  }
  return unquoteGitPath(value);
}

function parseDiffGitHeader(line: string): { oldPath?: string; newPath?: string } {
  const rest = line.slice("diff --git ".length).trim();
  if (rest.startsWith('"')) return {};
  const marker = rest.lastIndexOf(" b/");
  if (marker < 0) return {};
  const oldRaw = rest.slice(0, marker);
  const newRaw = rest.slice(marker + 1);
  return {
    oldPath: oldRaw.startsWith("a/") ? oldRaw.slice(2) : oldRaw,
    newPath: newRaw.startsWith("b/") ? newRaw.slice(2) : newRaw,
  };
}

interface HunkBuilder {
  readonly header: string;
  readonly lines: string[];
  oldRemain: number;
  newRemain: number;
}

interface FileBuilder {
  oldPath?: string;
  newPath?: string;
  renamedFrom?: string;
  renamedTo?: string;
  explicitStatus?: string;
  additions: number;
  deletions: number;
  readonly hunks: HunkBuilder[];
  hunk: HunkBuilder | null;
}

function createBuilder(line: string): FileBuilder {
  const { oldPath, newPath } = parseDiffGitHeader(line);
  return {
    oldPath,
    newPath,
    additions: 0,
    deletions: 0,
    hunks: [],
    hunk: null,
  };
}

export function parseUnifiedPatch(patch: string): FileDiff[] {
  const files: FileDiff[] = [];
  let current: FileBuilder | null = null;

  const closeHunk = (builder: FileBuilder) => {
    if (builder.hunk) {
      builder.hunks.push(builder.hunk);
      builder.hunk = null;
    }
  };

  const finishFile = (builder: FileBuilder | null) => {
    if (!builder) return;
    closeHunk(builder);
    const oldPath = builder.renamedFrom ?? builder.oldPath;
    const newPath = builder.renamedTo ?? builder.newPath;
    const pathValue =
      newPath && newPath !== "/dev/null"
        ? newPath
        : oldPath && oldPath !== "/dev/null"
          ? oldPath
          : "";
    if (!pathValue) return;
    let status = builder.explicitStatus;
    if (!status) {
      if (oldPath === "/dev/null") status = "A";
      else if (newPath === "/dev/null") status = "D";
      else if (builder.renamedFrom || builder.renamedTo) status = "R";
      else status = "M";
    }
    files.push({
      path: pathValue,
      status,
      additions: builder.additions,
      deletions: builder.deletions,
      hunks: builder.hunks.map((hunk) => ({
        header: hunk.header,
        lines: hunk.lines,
      })),
    });
  };

  const lines = patch.split("\n");
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      finishFile(current);
      current = createBuilder(line);
      continue;
    }
    if (!current) continue;

    if (current.hunk) {
      const hunk = current.hunk;
      if (line.startsWith("\\")) {
        hunk.lines.push(line);
        continue;
      }
      if (hunk.oldRemain > 0 || hunk.newRemain > 0) {
        if (line.startsWith("+")) {
          hunk.lines.push(line);
          current.additions++;
          hunk.newRemain--;
          continue;
        }
        if (line.startsWith("-")) {
          hunk.lines.push(line);
          current.deletions++;
          hunk.oldRemain--;
          continue;
        }
        if (line.startsWith(" ")) {
          hunk.lines.push(line);
          hunk.oldRemain--;
          hunk.newRemain--;
          continue;
        }
      }
      closeHunk(current);
    }

    if (line.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (match) {
        current.hunk = {
          header: line,
          lines: [],
          oldRemain: Number(match[2] ?? 1),
          newRemain: Number(match[4] ?? 1),
        };
        continue;
      }
    }
    if (line.startsWith("new file mode")) {
      current.explicitStatus = "A";
      continue;
    }
    if (line.startsWith("deleted file mode")) {
      current.explicitStatus = "D";
      continue;
    }
    if (line.startsWith("rename from ")) {
      current.renamedFrom = parsePathValue(line.slice("rename from ".length));
      current.explicitStatus ??= "R";
      continue;
    }
    if (line.startsWith("rename to ")) {
      current.renamedTo = parsePathValue(line.slice("rename to ".length));
      current.explicitStatus ??= "R";
      continue;
    }
    if (line.startsWith("copy from ")) {
      current.renamedFrom = parsePathValue(line.slice("copy from ".length));
      current.explicitStatus ??= "C";
      continue;
    }
    if (line.startsWith("copy to ")) {
      current.renamedTo = parsePathValue(line.slice("copy to ".length));
      current.explicitStatus ??= "C";
      continue;
    }
    if (line.startsWith("--- ")) {
      current.oldPath = parsePathValue(line.slice(4));
      continue;
    }
    if (line.startsWith("+++ ")) {
      current.newPath = parsePathValue(line.slice(4));
      continue;
    }
  }
  finishFile(current);
  return files;
}

export function diffFromUntracked(
  filePath: string,
  bytes: Uint8Array,
): FileDiff {
  if (bytes.includes(0)) {
    return { path: filePath, status: "A", additions: 0, deletions: 0, hunks: [] };
  }
  const text = new TextDecoder().decode(bytes);
  if (text.length === 0) {
    return { path: filePath, status: "A", additions: 0, deletions: 0, hunks: [] };
  }
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  const contentLines = body.split("\n");
  return {
    path: filePath,
    status: "A",
    additions: contentLines.length,
    deletions: 0,
    hunks: [
      {
        header: `@@ -0,0 +1,${contentLines.length} @@`,
        lines: contentLines.map((entry) => `+${entry}`),
      },
    ],
  };
}
