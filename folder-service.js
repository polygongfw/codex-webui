import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";
import { isSensitiveBasename, isSensitivePath, isWindowsUnsafePath, realPath, resolveAllowTempRoots } from "./security-paths.js";

const MAX_FOLDER_ENTRIES = 2000;

const inside = (path, root) => {
  const a = process.platform === "win32" ? path.toLowerCase() : path;
  const b = process.platform === "win32" ? root.toLowerCase() : root;
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
};

function expandBrowseInput(input, home) {
  const raw = String(input ?? "~");
  if (raw === "~") return home;
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return resolve(home, raw.slice(2));
  if (isWindowsUnsafePath(raw)) throw new Error("restricted path");
  return isAbsolute(raw) ? resolve(raw) : resolve(home, raw);
}

function canonicalizeRoots(roots) {
  const out = [];
  for (const root of roots) {
    try {
      const canon = realPath(root);
      if (!out.includes(canon)) out.push(canon);
    } catch { /* Skip unavailable roots individually. */ }
  }
  return out;
}

export function resolveBrowsePath(input = "~", allowedRoots = [homedir()], home = homedir(), { allowTempRoots = [] } = {}) {
  const expanded = expandBrowseInput(input, home);
  const roots = allowedRoots.map((root) => resolve(root));
  if (!roots.some((root) => inside(expanded, root))) throw new Error("outside allowed roots");
  const canonicalRoots = canonicalizeRoots(roots);
  const canonicalAllowTempRoots = resolveAllowTempRoots(allowTempRoots);
  if (isSensitivePath(expanded, { canonicalAllowTempRoots })) throw new Error("restricted path");
  if (!canonicalRoots.length) throw new Error("outside allowed roots");
  let canonical;
  try {
    canonical = realPath(expanded);
  } catch (error) {
    if (error && error.code === "ENOENT") return expanded;
    throw new Error("restricted path");
  }
  if (!canonicalRoots.some((root) => inside(canonical, root))) throw new Error("outside allowed roots");
  if (isSensitivePath(canonical, { canonicalAllowTempRoots })) throw new Error("restricted path");
  return canonical;
}

export function listFolders(input, allowedRoots = [resolve(input)], { includeFiles = false, allowTempRoots = [] } = {}) {
  const canonicalAllowTempRoots = resolveAllowTempRoots(allowTempRoots);
  const path = resolveBrowsePath(input, allowedRoots, homedir(), { allowTempRoots: canonicalAllowTempRoots });
  const roots = canonicalizeRoots(allowedRoots.map((root) => resolve(root)));
  const rawEntries = readdirSync(path, { withFileTypes: true });
  const entries = rawEntries
    .filter((entry) => !entry.name.startsWith(".") && !isSensitivePath(resolve(path, entry.name), { canonicalAllowTempRoots }) && (!entry.isFile() || !isSensitiveBasename(entry.name)))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const toRow = (entry) => ({ name: entry.name, path: resolve(path, entry.name) });
  const folders = entries.filter((entry) => entry.isDirectory()).slice(0, MAX_FOLDER_ENTRIES).map(toRow);
  const candidate = resolve(path, "..");
  const parent = candidate !== path && roots.some((root) => inside(candidate, root)) ? candidate : null;
  return {
    path,
    parent,
    folders,
    ...(includeFiles && { files: entries.filter((entry) => entry.isFile()).slice(0, MAX_FOLDER_ENTRIES).map(toRow) }),
  };
}

export function defaultBrowseRoots(home = homedir()) {
  return [resolve(home)];
}

export function isDirectory(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}
