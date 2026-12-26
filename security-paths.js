import { realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export function realPath(p) {
  return typeof realpathSync.native === "function" ? realpathSync.native(p) : realpathSync(p);
}

const SENSITIVE_DIRS = new Set([
  ".codex",
  ".ssh",
  ".aws",
  ".azure",
  ".gcloud",
  ".gnupg",
  ".kube",
  ".docker",
  ".pki",
  ".password-store",
  "codex-webui-tunnel",
  ".git",
  ".hg",
  ".svn",
]);

const SENSITIVE_FILENAMES = new Set([
  ".env",
  ".git-credentials",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".pgpass",
  ".my.cnf",
  ".htpasswd",
  "auth.json",
  "credentials.json",
  "credentials",
  "tunnel_token",
  "webui_access_token",
  "codex-webui-auth.json",
  "passwd.line",
  "authorized_keys",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "secrets.json",
  "cookies",
  "login data",
  "web data",
  "local state",
]);

const SENSITIVE_EXTS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".ppk",
  ".kdbx",
  ".jks",
  ".keystore",
  ".ovpn",
]);

const DOT_SECRET_RE = /^\.[^\\/]*(?:auth|token|secret|cred|cookie|passwd|password)/i;
const ALLOWED_ENV_EXAMPLES = new Set([".env.example", ".env.sample", ".env.template"]);
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\..*)?$/i;

function isWithin(candidate, root) {
  const a = process.platform === "win32" ? candidate.toLowerCase() : candidate;
  const b = process.platform === "win32" ? root.toLowerCase() : root;
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
}

function dynamicSensitiveRoots() {
  const roots = [];
  for (const raw of [process.env.CODEX_HOME, process.env.CODEX_AUTH_PATH, process.env.CODEX_WEBUI_AUTH_STORE]) {
    if (!raw || typeof raw !== "string") continue;
    const resolved = resolve(raw);
    roots.push(resolved);
    try {
      const canon = realPath(resolved);
      if (canon !== resolved) roots.push(canon);
    } catch {}
  }
  return roots;
}

export function resolveAllowTempRoots(allowTempRoots = []) {
  const out = [];
  for (const root of allowTempRoots || []) {
    if (!root) continue;
    let canonRoot = resolve(root);
    try { canonRoot = realPath(canonRoot); } catch {}
    out.push(canonRoot);
  }
  return out;
}

export function isWindowsUnsafePath(raw) {
  if (typeof raw !== "string" || !raw) return true;
  if (/[\x00-\x1f\x7f]/.test(raw)) return true;
  const normalizedSlashes = raw.replace(/\//g, "\\");
  // Block device namespace paths (\\.\, \\?\, //./, //?/) and UNC paths (\\server\share, //server/share).
  if (/^\\\\/.test(normalizedSlashes)) return true;
  // Block NTFS alternate data streams (allow a single drive letter prefix like C:).
  const withoutDrive = /^[A-Za-z]:/.test(raw) ? raw.slice(2) : raw;
  if (withoutDrive.includes(":")) return true;
  // Block Windows reserved DOS/device names in any path segment.
  for (const seg of normalizedSlashes.split("\\")) {
    const trimmed = seg.replace(/[. ]+$/, "");
    if (trimmed && WINDOWS_RESERVED_RE.test(trimmed)) return true;
  }
  return false;
}

export function isSafeUploadFilename(name) {
  if (typeof name !== "string" || !name || name === "." || name === "..") return false;
  if (Buffer.byteLength(name) > 255) return false;
  if (/[\\/:*?"<>|\x00-\x1f\x7f]/.test(name)) return false;
  if (name.endsWith(".") || name.endsWith(" ")) return false;
  if (WINDOWS_RESERVED_RE.test(name)) return false;
  if (isSensitiveBasename(name)) return false;
  return true;
}

export function isSensitiveBasename(name) {
  const low = String(name || "").replace(/[. ]+$/, "").toLowerCase();
  if (!low) return true;
  if (SENSITIVE_FILENAMES.has(low)) return true;
  if (low.startsWith(".env.") && !ALLOWED_ENV_EXAMPLES.has(low)) return true;
  if (DOT_SECRET_RE.test(low)) return true;
  for (const ext of SENSITIVE_EXTS) {
    if (low.endsWith(ext)) return true;
  }
  return false;
}

function resolveWithExistingAncestor(candidate) {
  let current = resolve(candidate);
  const tail = [];
  for (;;) {
    try {
      const canon = realPath(current);
      return tail.length ? join(canon, ...tail) : canon;
    } catch (error) {
      if (!error || (error.code !== "ENOENT" && error.code !== "ENOTDIR")) return resolve(candidate);
      const parent = dirname(current);
      if (parent === current) return resolve(candidate);
      tail.unshift(current.slice(parent.length).replace(/^[\\/]+/, ""));
      current = parent;
    }
  }
}

export function isSensitivePath(candidate, { allowTempRoots = [], canonicalAllowTempRoots = null } = {}) {
  if (typeof candidate !== "string" || !candidate) return true;
  const parts = candidate.split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return true;

  const resolvedCandidate = resolveWithExistingAncestor(candidate);
  const canonTempRoots = Array.isArray(canonicalAllowTempRoots)
    ? canonicalAllowTempRoots
    : resolveAllowTempRoots(allowTempRoots);
  const inAllowedTemp = canonTempRoots.some((canonRoot) => isWithin(resolvedCandidate, canonRoot));

  for (const sensitiveRoot of dynamicSensitiveRoots()) {
    if (isWithin(resolvedCandidate, sensitiveRoot)) return true;
  }

  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i].toLowerCase();
    if (SENSITIVE_DIRS.has(seg)) return true;
    if (seg === "appdata" && !inAllowedTemp) return true;
    if (i === parts.length - 1 && isSensitiveBasename(seg)) return true;
  }
  return false;
}
