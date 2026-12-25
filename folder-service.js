import { readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import { isSensitiveBasename, isSensitivePath, realPath } from "./security-paths.js";

const inside = (path, root) => {
  const a = process.platform === "win32" ? path.toLowerCase() : path;
  const b = process.platform === "win32" ? root.toLowerCase() : root;
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
};

export function resolveBrowsePath(input = "~", allowedRoots = [homedir()], home = homedir()) {
  const expanded = input === "~" ? home : input.startsWith("~/") ? resolve(home, input.slice(2)) : resolve(input);
  const roots = allowedRoots.map((root) => resolve(root));
  if (!roots.some((root) => inside(expanded, root))) throw new Error("outside allowed roots");
  try {
    const canonical = realPath(expanded);
    const canonicalRoots = roots.map((root) => realPath(root));
    if (!canonicalRoots.some((root) => inside(canonical, root))) throw new Error("outside allowed roots");
    if (isSensitivePath(canonical)) throw new Error("restricted path");
  } catch (error) {
    if (error instanceof Error && (error.message === "outside allowed roots" || error.message === "restricted path")) throw error;
    // Non-existent paths are handled by the caller's directory check.
  }
  return expanded;
}

export function listFolders(input, allowedRoots = [resolve(input)], { includeFiles = false } = {}) {
  const path = resolveBrowsePath(input, allowedRoots);
  const roots = allowedRoots.map((root) => resolve(root));
  const entries = readdirSync(path, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith(".") && !isSensitivePath(resolve(path, entry.name)) && (!entry.isFile() || !isSensitiveBasename(entry.name)))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const toRow = (entry) => ({ name: entry.name, path: resolve(path, entry.name) });
  const folders = entries.filter((entry) => entry.isDirectory()).map(toRow);
  const candidate = resolve(path, "..");
  const parent = candidate !== path && roots.some((root) => inside(candidate, root)) ? candidate : null;
  return { path, parent, folders, ...(includeFiles && { files: entries.filter((entry) => entry.isFile()).map(toRow) }) };
}

export function defaultBrowseRoots(home = homedir()) {
  return [resolve(home)];
}

export function isDirectory(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}
