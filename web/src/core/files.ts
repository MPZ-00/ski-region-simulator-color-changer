import { ModError } from "./errors";

/** Anything that serves a mod's files by path. */
export interface Files {
  has(path: string): boolean;
  get(path: string): Uint8Array;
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
