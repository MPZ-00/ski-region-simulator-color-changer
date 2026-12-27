import { unzipSync } from "fflate";
import { ModError } from "./errors";

/** Anything that serves a mod's files by path. */
export interface Files {
  has(path: string): boolean;
  get(path: string): Uint8Array;
}

/** A mod's files by path. The game ignores upper and lower case, so lookups do too. */
export class ModFiles implements Files {
  private readonly byLower = new Map<string, string>();

  constructor(readonly entries: Map<string, Uint8Array>) {
    for (const name of entries.keys()) this.byLower.set(name.toLowerCase(), name);
  }

  has(path: string): boolean {
    return this.byLower.has(path.toLowerCase());
  }

  get(path: string): Uint8Array {
    const data = this.entries.get(this.byLower.get(path.toLowerCase()) ?? "");
    if (!data) throw new ModError("bad-model", `missing ${path}`);
    return data;
  }

  set(path: string, data: Uint8Array): void {
    this.entries.set(path, data);
    this.byLower.set(path.toLowerCase(), path);
  }

  clone(): ModFiles {
    return new ModFiles(new Map(this.entries));
  }
}

export const MAX_BYTES = 1024 ** 3;
export const MAX_FILES = 5000;

/** The finished zip gets unpacked by others, so it must not carry escaping paths. */
export function checkPath(name: string): string {
  const path = name.replaceAll("\\", "/");
  // empty parts count too: "mod//x" would turn into "/x" once the mod's folder is cut off
  if (/[:\0]/.test(path) || path.split("/").some((p) => p === "" || p === "." || p === "..")) {
    throw new ModError("bad-model", `path not allowed: ${name}`);
  }
  return path;
}

export function unzip(zip: Uint8Array, maxBytes = MAX_BYTES): Map<string, Uint8Array> {
  let total = 0;
  let count = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zip, {
      filter: (f) => {
        // the declared size can lie, uncompressed entries take up their stored size
        total += Math.max(f.size, f.originalSize);
        if (total > maxBytes || ++count > MAX_FILES) throw new ModError("too-large");
        return !f.name.endsWith("/");
      },
    });
  } catch (e) {
    if (e instanceof ModError) throw e;
    throw new ModError("not-a-zip", String(e));
  }
  const out = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(files)) {
    out.set(checkPath(name), data);
  }
  return out;
}

/** Turns a path from a model file into one inside the mod. */
export function resolvePath(fromDir: string, name: string): string {
  const path = name.replaceAll("\\", "/");
  if (path.startsWith("/") || path.includes(":")) throw new ModError("bad-model", `path not allowed: ${name}`);
  const parts = fromDir ? fromDir.split("/") : [];
  for (const p of path.split("/")) {
    if (p === "..") {
      if (!parts.length) throw new ModError("bad-model", `path outside the mod: ${name}`);
      parts.pop();
    } else if (p && p !== ".") parts.push(p);
  }
  return parts.join("/");
}
