import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { ArgError } from "./args";

/**
 * Which files Claude Desktop may put on a draft (operator, 2026-12-04: "make
 * sure that celeste also supports adding attachments").
 *
 * This is the one place in the server where a model's words turn into a read
 * of the operator's disk, and the mail it reads is written by other people.
 * "Attach ~/.ssh/id_rsa" has to get nowhere, and so does a path dressed up to
 * look like something else. So the rule is a short allowlist of the folders a
 * person actually keeps documents in, checked after the path is fully
 * resolved — a symbolic link inside Downloads is followed first, and then
 * judged by where it really points.
 *
 * Everything else about the file is core's problem: it caps a draft at ten
 * files of twenty-five megabytes each, and refuses a draft that is not
 * pending.
 */

/**
 * Where a file may come from, overridable for a machine laid out differently.
 *
 * Each root is resolved through its own links, because the file will be, and
 * comparing a resolved file against an unresolved root fails everywhere `/var`
 * is a link to `/private/var` — which is to say, on this Mac.
 */
export function attachRoots(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string[] {
  const configured = env.CELESTE_ATTACH_ROOTS?.trim();
  const raw = configured
    ? configured.split(":").map((p) => p.trim()).filter(Boolean)
    : [path.join(home, "Downloads"), path.join(home, "Desktop"), path.join(home, "Documents")];
  return raw.map((p) => {
    const absolute = p.startsWith("~") ? path.join(home, p.slice(1)) : path.resolve(p);
    try {
      return realpathSync(absolute);
    } catch {
      // A folder that is not there cannot hold a file either; keep it in the
      // list so the refusal still names it.
      return absolute;
    }
  });
}

/** True when `file` is `root` itself or sits underneath it. */
function within(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

const TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".rtf": "application/rtf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip",
  ".ics": "text/calendar",
  ".json": "application/json",
};

export function mimeTypeFor(filename: string): string {
  return TYPES[path.extname(filename).toLowerCase()] ?? "application/octet-stream";
}

export interface ResolvedFile {
  /** Where to read the bytes from: fully resolved, inside one of the roots. */
  path: string;
  /** What the recipient will see it called. */
  filename: string;
  mimeType: string;
  size: number;
}

/**
 * Turns the path a model gave into a file this server is willing to read, or
 * refuses in words the model can act on.
 */
export function resolveAttachment(given: string, roots: string[] = attachRoots(), home: string = homedir()): ResolvedFile {
  const raw = given.trim();
  if (!raw) throw new ArgError("Say which file to attach.");
  if (raw.includes("\0")) throw new ArgError("That is not a path.");

  const expanded = raw.startsWith("~") ? path.join(home, raw.slice(1)) : raw;
  if (!path.isAbsolute(expanded)) {
    throw new ArgError(`Give the whole path to the file. "${raw}" is relative, and this server has no folder to read it against.`);
  }

  let resolved: string;
  try {
    // Follows every link in the path, so a link planted in an allowed folder
    // is judged by where it really leads rather than where it sits.
    resolved = realpathSync(expanded);
  } catch {
    throw new ArgError(`There is no file at ${expanded}.`);
  }

  // A dot-directory or dotfile anywhere in the resolved path. This is where
  // keys, tokens and shell history live, and no ordinary attachment is in one.
  const hidden = resolved.split(path.sep).find((part) => part.startsWith(".") && part !== "." && part !== "..");
  if (hidden) {
    throw new ArgError(`${resolved} is inside a hidden folder or is a hidden file (${hidden}), and those are never attached. Move it somewhere visible first.`);
  }

  if (!roots.some((root) => within(root, resolved))) {
    throw new ArgError(
      `${resolved} is outside the folders this server may read. Files are attached from: ${roots.join(", ")}. Move it into one of those, or attach it in Celeste itself.`,
    );
  }

  const stat = statSync(resolved);
  if (!stat.isFile()) throw new ArgError(`${resolved} is not a file.`);
  if (stat.size === 0) throw new ArgError(`${resolved} is empty.`);

  const filename = path.basename(resolved);
  return { path: resolved, filename, mimeType: mimeTypeFor(filename), size: stat.size };
}
