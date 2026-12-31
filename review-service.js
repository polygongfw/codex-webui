import { spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { resolve, sep } from "node:path";
import { isSensitivePath, isWindowsUnsafePath, realPath, resolveAllowTempRoots } from "./security-paths.js";

const GIT_TIMEOUT_MS = 15_000;
const GIT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\..*)?$/i;
const ALLOWED_ENV_EXAMPLES = new Set([".env.example", ".env.sample", ".env.template"]);

const inside = (path, root) => {
  const a = process.platform === "win32" ? path.toLowerCase() : path;
  const b = process.platform === "win32" ? root.toLowerCase() : root;
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
};

function killGitChild(child) {
  if (process.platform === "win32" && child.pid) {
    try {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
      killer.on("error", () => { try { child.kill("SIGKILL"); } catch {} });
      return;
    } catch {}
  }
  try { child.kill("SIGKILL"); } catch {}
}

function runGit(cwd, args, input) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", args, { cwd, stdio: ["pipe", "pipe", "pipe"], shell: false, windowsHide: true });
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    let killed = false;
    const abortChild = () => {
      if (killed) return;
      killed = true;
      killGitChild(child);
    };
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolvePromise(value);
    };
    const timer = setTimeout(() => {
      abortChild();
      finish(new Error(`git ${args.join(" ")} timed out`));
    }, GIT_TIMEOUT_MS);
    child.on("error", (err) => finish(err));
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk) => {
      if (settled) return;
      outBytes += chunk.length;
      if (outBytes > GIT_MAX_OUTPUT_BYTES) {
        abortChild();
        child.stdout.destroy();
        finish(new Error(`git ${args.join(" ")} output exceeded limit`));
        return;
      }
      stdout = Buffer.concat([stdout, chunk]);
    });
    child.stderr.on("data", (chunk) => {
      errBytes += chunk.length;
      if (errBytes <= 65536) stderr = Buffer.concat([stderr, chunk]);
    });
    child.on("close", (code) => {
      if (code !== 0) finish(new Error(stderr.toString("utf8").trim() || `git ${args.join(" ")} failed`));
      else finish(null, stdout.toString("utf8").trim());
    });
    if (input != null) child.stdin.end(input, "utf8");
    else child.stdin.end();
  });
}

function validateReviewDiffShape(diff) {
  const normalized = diff.replace(/\r\n/g, "\n");
  const modes = [...normalized.matchAll(/^(?:(?:new|old|deleted) file )?mode (\d+)$/gm), ...normalized.matchAll(/^index [0-9a-f]+\.\.[0-9a-f]+ (\d+)$/gm)].map(match => match[1]);
  if (modes.includes("120000")) throw new Error("Review diff may not create or modify symbolic links");
  if (modes.some(mode => mode !== "100644" && mode !== "100755")) throw new Error("Review diff contains an unsupported file mode");
  if (/^(?:rename|copy) (?:from|to) /m.test(normalized)) throw new Error("Review diff renames and copies are not supported");
}

async function parsedDiffPaths(cwd, diff) {
  const output = await runGit(cwd, ["apply", "--numstat", "-z"], diff);
  const paths = output.split("\0").filter(Boolean).map(record => {
    const first = record.indexOf("\t");
    const second = first < 0 ? -1 : record.indexOf("\t", first + 1);
    if (second < 0) throw new Error("Review diff has invalid path metadata");
    return record.slice(second + 1);
  });
  if (!paths.length) throw new Error("Review diff contains no file paths");
  return paths;
}

function validateReviewDiffPaths(root, paths, allowTempRoots = []) {
  const canonicalAllowTempRoots = resolveAllowTempRoots(allowTempRoots);
  for (const path of paths) {
    if (!path || isWindowsUnsafePath(path) || path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:/.test(path)) {
      throw new Error("Review diff contains an unsafe path");
    }
    const parts = path.split(/[\\/]+/).filter(Boolean);
    if (!parts.length || parts.includes("..")) throw new Error("Review diff contains an unsafe path");
    for (const part of parts) {
      const low = part.toLowerCase();
      if (
        low === ".git" || low === ".gitmodules" || low === ".git-credentials" || low === ".gitconfig" ||
        low === "node_modules" ||
        low === ".env" || (low.startsWith(".env.") && !ALLOWED_ENV_EXAMPLES.has(low)) ||
        WINDOWS_RESERVED_RE.test(part) ||
        part.endsWith(".") || part.endsWith(" ")
      ) {
        throw new Error(`Review diff targets a protected or sensitive path: ${path}`);
      }
    }
    if (isSensitivePath(resolve(root, path), { canonicalAllowTempRoots })) {
      throw new Error(`Review diff targets a protected or sensitive path: ${path}`);
    }
    let current = root;
    for (const part of parts) {
      current = resolve(current, part);
      let stat;
      try { stat = lstatSync(current); }
      catch (err) {
        if (err?.code === "ENOENT") continue;
        throw err;
      }
      if (stat.isSymbolicLink()) {
        throw new Error(`Review diff may not modify a symbolic link: ${path}`);
      }
      if (process.platform === "win32") {
        let canon = current;
        try { canon = realPath(current); } catch {}
        if (!inside(canon, root) || isSensitivePath(canon, { canonicalAllowTempRoots })) {
          throw new Error(`Review diff targets a protected or sensitive path: ${path}`);
        }
        current = canon;
      }
    }
  }
}

export async function applyReviewPatch({ cwd, diff, action }, allowedRoots, { allowTempRoots = [] } = {}) {
  if (action !== "undo" && action !== "reapply") throw new Error("Unsupported review action");
  if (typeof diff !== "string" || !diff.trim()) throw new Error("Missing unified diff");
  validateReviewDiffShape(diff);
  if (isWindowsUnsafePath(String(cwd || ""))) throw new Error("outside allowed roots");
  const directory = realPath(resolve(cwd));
  const roots = [];
  for (const root of allowedRoots) {
    try {
      const canon = realPath(resolve(root));
      if (!roots.includes(canon)) roots.push(canon);
    } catch { /* Skip unavailable roots. */ }
  }
  if (!roots.length || !roots.some(root => inside(directory, root))) throw new Error("outside allowed roots");
  let root;
  try { root = await runGit(directory, ["rev-parse", "--show-toplevel"]); }
  catch { throw new Error("Directory is not inside a Git repository"); }
  const canonicalRoot = realPath(root);
  const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (!samePath(directory, canonicalRoot)) throw new Error("Review patch cwd must be the Git repository root");
  if (!roots.some(allowed => inside(canonicalRoot, allowed))) throw new Error("Git repository outside allowed roots");
  validateReviewDiffPaths(canonicalRoot, await parsedDiffPaths(canonicalRoot, diff), allowTempRoots);
  const args = ["apply", "--whitespace=nowarn"];
  if (action === "undo") args.push("--reverse");
  await runGit(canonicalRoot, [...args, "--check"], diff);
  await runGit(canonicalRoot, args, diff);
  return { ok: true, action, root: canonicalRoot };
}
