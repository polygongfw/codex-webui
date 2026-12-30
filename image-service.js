import { lstatSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isSensitivePath, isWindowsUnsafePath, realPath, resolveAllowTempRoots } from "./security-paths.js";

export const LOCAL_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

const IMAGE_TYPES = new Map([
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".gif", "image/gif"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
]);

function inside(candidate, root) {
  const a = process.platform === "win32" ? candidate.toLowerCase() : candidate;
  const b = process.platform === "win32" ? root.toLowerCase() : root;
  return a === b || a.startsWith(b.endsWith(sep) ? b : `${b}${sep}`);
}

function canonicalRoots(roots) {
  const result = [];
  for (const root of roots || []) {
    try {
      const canonical = realPath(resolve(root));
      if (!result.includes(canonical)) result.push(canonical);
    } catch { /* Ignore unavailable roots. */ }
  }
  return result;
}

function decodePath(value) {
  try { return decodeURIComponent(value); }
  catch { return value; }
}

function safeFileUrlToPath(input) {
  const parsed = new URL(input);
  if (parsed.hostname && parsed.hostname.toLowerCase() !== "localhost") {
    throw new Error("Invalid image path");
  }
  return fileURLToPath(parsed);
}

export function expandImagePath(value, home) {
  const input = String(value || "").trim();
  if (!input || input.length > 8192 || input.includes("\0")) throw new Error("Invalid image path");
  if (/^file:/i.test(input)) return safeFileUrlToPath(input);
  if (/^sandbox:/i.test(input)) return decodePath(input.replace(/^sandbox:/i, ""));
  if (input === "~") return home;
  if (input.startsWith("~/") || input.startsWith("~\\")) return resolve(home, input.slice(2));
  return input;
}

export function resolveLocalImage(input, {
  cwd = process.cwd(),
  home = process.env.HOME || homedir(),
  allowedRoots = [home],
  allowedExactPaths = null,
  allowTempRoots = [],
  maxBytes = LOCAL_IMAGE_MAX_BYTES,
} = {}) {
  const expanded = expandImagePath(input, home);
  if (isWindowsUnsafePath(expanded) || isWindowsUnsafePath(String(cwd || ""))) throw new Error("Invalid image path");
  const candidate = resolve(isAbsolute(expanded) ? expanded : resolve(cwd, expanded));
  const lexicalRoots = (allowedRoots || []).map(root => resolve(root));
  const roots = canonicalRoots(allowedRoots);
  if (!roots.length && !(allowedExactPaths && allowedExactPaths.size)) throw new Error("No image roots are available");
  const inLexicalRoot = lexicalRoots.some(root => inside(candidate, root)) || roots.some(root => inside(candidate, root));
  const exactKey = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  const preAllowedExact = Boolean(allowedExactPaths && allowedExactPaths.has(exactKey(candidate)));
  // Always reject leaf symlinks and non-files before calling realPath (and skip realPath for unapproved UNC/device paths).
  if (!inLexicalRoot && !preAllowedExact && !(allowedExactPaths && allowedExactPaths.size && IMAGE_TYPES.has(extname(candidate).toLowerCase()))) {
    throw new Error("Image is outside allowed roots");
  }
  const metadata = lstatSync(candidate);
  if (metadata.isSymbolicLink() || !metadata.isFile()) throw new Error("Image not found");
  const path = realPath(candidate);
  const inAllowedRoot = roots.some(root => inside(path, root));
  const isAllowedExact = Boolean(allowedExactPaths && allowedExactPaths.has(exactKey(path)));
  if (!inAllowedRoot && !isAllowedExact) throw new Error("Image is outside allowed roots");
  if (isSensitivePath(path, { canonicalAllowTempRoots: resolveAllowTempRoots(allowTempRoots) })) throw new Error("Image access denied");

  const contentType = IMAGE_TYPES.get(extname(path).toLowerCase());
  if (!contentType) throw new Error("Unsupported image type");
  const size = statSync(path).size;
  if (size > maxBytes) throw new Error("Image is too large");

  return { path, contentType, size, filename: basename(path) };
}
