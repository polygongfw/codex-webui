import { chmodSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSensitivePath, isWindowsUnsafePath, realPath, resolveAllowTempRoots } from './security-paths.js';

const require = createRequire(import.meta.url);
let helperPrepared = false;
const inside = (path, root) => {
  const a = process.platform === 'win32' ? path.toLowerCase() : path;
  const b = process.platform === 'win32' ? root.toLowerCase() : root;
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
};

export function normalizeTerminalResize(message) {
  if (!message || message.type !== 'resize') return null;
  const cols = Number(message.cols);
  const rows = Number(message.rows);
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 20 || cols > 500 || rows < 5 || rows > 200) return null;
  return { cols, rows };
}

export function resolveTerminalCwd(requested, allowedRoots, fallback, options = {}) {
  let canonicalFallback;
  try { canonicalFallback = realPath(resolve(fallback)); }
  catch { canonicalFallback = resolve(fallback); }
  if (typeof requested !== 'string' || !requested.trim() || isWindowsUnsafePath(requested)) return canonicalFallback;
  try {
    const candidate = realPath(resolve(requested));
    const canonicalAllowTempRoots = resolveAllowTempRoots(options.allowTempRoots || []);
    if (!statSync(candidate).isDirectory() || isSensitivePath(candidate, { canonicalAllowTempRoots })) return canonicalFallback;
    const roots = [];
    for (const root of allowedRoots || []) {
      try { roots.push(realPath(resolve(root))); } catch { /* Skip unavailable roots. */ }
    }
    return roots.some(root => inside(candidate, root)) ? candidate : canonicalFallback;
  } catch { return canonicalFallback; }
}

function ensureNodePtySpawnHelper() {
  if (helperPrepared || process.platform === 'win32') return;
  helperPrepared = true;
  try {
    const entry = require.resolve('node-pty');
    const packageRoot = resolve(dirname(entry), '..');
    const helper = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
    chmodSync(helper, 0o755);
  } catch { /* Source builds use build/Release and already carry executable permissions. */ }
}

export function createTerminalSession({ cwd, cols = 100, rows = 24, onData, onExit }) {
  ensureNodePtySpawnHelper();
  const worker = fileURLToPath(new URL('./terminal-worker.js', import.meta.url));
  let session;
  let finished = false;
  const finish = (exitCode, signal = null, error = null) => {
    if (finished) return;
    finished = true;
    if (error) onData(`\r\n[Terminal failed: ${error.message}]\r\n`);
    onExit({ exitCode, signal, error });
  };
  try {
    session = spawn(process.env.CODEX_WEBUI_NODE || 'node', [worker, cwd, String(cols), String(rows)], {
      cwd,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
  } catch (error) {
    queueMicrotask(() => finish(1, null, error));
    return { pid: undefined, write: () => false, resize: () => false, kill: () => {} };
  }
  session.stdout.setEncoding('utf8');
  session.stderr.setEncoding('utf8');
  session.stdout.on('data', onData);
  session.stderr.on('data', onData);
  session.stdin.on('error', () => {});
  session.stdout.on('error', () => {});
  session.stderr.on('error', () => {});
  session.on('error', error => finish(1, null, error));
  session.on('exit', (exitCode, signal) => finish(exitCode ?? 0, signal));
  return {
    pid: session.pid,
    write: data => {
      try { return !session.stdin.destroyed && session.stdin.write(data); }
      catch { return false; }
    },
    resize: (nextCols, nextRows) => {
      if (!session.connected || typeof session.send !== 'function') return false;
      try { return session.send({ type: 'resize', cols: nextCols, rows: nextRows }); }
      catch { return false; }
    },
    kill: () => {
      try { session.stdin.end(); } catch { /* Session already exited. */ }
      try { session.kill(); } catch { /* Session already exited. */ }
    },
  };
}
