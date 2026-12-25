import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";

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
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function isWithin(candidate, root) {
  const a = process.platform === "win32" ? candidate.toLowerCase() : candidate;
  const b = process.platform === "win32" ? root.toLowerCase() : root;
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
}

export function isWindowsUnsafePath(raw) {
  if (typeof raw !== "string" || !raw) return true;
  if (/[\x00-\x1f\x7f]/.test(raw)) return true;
  if (/^\\\\[?.]\\/.test(raw)) return true;
  // Block NTFS alternate data streams (allow a single drive letter prefix like C:).
  const withoutDrive = /^[A-Za-z]:/.test(raw) ? raw.slice(2) : raw;
  if (withoutDrive.includes(":")) return true;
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
  const low = String(name || "").toLowerCase();
  if (!low) return true;
  if (SENSITIVE_FILENAMES.has(low)) return true;
  if (low.startsWith(".env.")) return true;
  if (DOT_SECRET_RE.test(low)) return true;
  for (const ext of SENSITIVE_EXTS) {
    if (low.endsWith(ext)) return true;
  }
  return false;
}

export function isSensitivePath(candidate, { allowTempRoots = [] } = {}) {
  if (typeof candidate !== "string" || !candidate) return true;
  const parts = candidate.split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return true;

  const resolvedCandidate = resolve(candidate);
  const inAllowedTemp = allowTempRoots.some((root) => {
    if (!root) return false;
    let canonRoot = resolve(root);
    try { canonRoot = realPath(canonRoot); } catch {}
    return isWithin(resolvedCandidate, canonRoot);
  });

  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i].toLowerCase();
    if (SENSITIVE_DIRS.has(seg)) return true;
    if (seg === "appdata" && !inAllowedTemp) return true;
    if (i === parts.length - 1 && isSensitiveBasename(seg)) return true;
  }
  return false;
}
